import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  isReleased,
  isTeamDone,
  MAX_FEATURE_NOTES_READ,
  MAX_ROADMAP_ITEMS,
  MAX_ROADMAP_WHY,
  MAX_SLICE_CARDS_READ,
  neededByAgainstForecast,
  neededByOfSlice,
  ROADMAP_NEEDED_BY_NOTE,
  ROADMAP_WEEKS_NOTE,
  ROADMAP_WEEKS_PER_TEAM,
  type RoadmapFeature,
  type RoadmapResponse,
  type RoadmapSlice,
  roadmapBands,
  roadmapSmallSample,
  roughSizing,
  roughWeeks,
  SMALL_SAMPLE_SLICES,
  type TrackerProblem,
  workKind,
} from '@rangefinder-dev/core';
import type { FeatureList } from '@rangefinder-dev/ports';
import { tenantConsole } from '@rangefinder-dev/ports';
import { roadmapWhys } from './position-why.js';
import { forecastReleases, releaseNeededByOf } from './release-records.js';
import { FORECAST_SLICES, type Reporting } from './reporting.js';
import { readFlightWithReleased, uniqueProblems } from './slices.js';
import { roughCountsOf, sliceCardNotesOf, weeklyReleased, withCardNotesOnce } from './slicing.js';

type RoadmapDeps = Pick<Deps, 'tracker' | 'config' | 'clock'> &
  Pick<Partial<Deps>, 'releases' | 'flags' | 'deployments' | 'releaseRecords'>;

const MAX_RELEASE_LINES = 100;

export interface RoadmapOptions {
  /** Reporting's own readings, where `modules.reporting` is on: the forecast is its, never a second one. */
  reporting: Reporting | null;
  logError?: ((error: unknown) => void) | undefined;
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The most that is said of the tracker's own trouble on one roadmap. */
const MAX_PROBLEMS = 50;

/**
 * The roadmap, for one team or for all when `team` is null: the ordered list and the Upstream
 * board, redrawn for people who do not read boards. Read-only, and nothing is kept: it is drawn
 * from the tracker each time, through the readings the Upstream board makes, and one list of
 * features. The dates in Now are Reporting's forecast for the same slices, matched by key.
 */
export async function buildRoadmap(
  deps: RoadmapDeps,
  team: string | null,
  options: RoadmapOptions,
): Promise<RoadmapResponse> {
  const { tracker, config, clock } = deps;
  const logError = options.logError ?? ((error: unknown) => tenantConsole.error(error));
  const flight = await readFlightWithReleased({ tracker, config }, team);
  const now = clock.now();

  const laterNotes: string[] = [];
  let listed: FeatureList['features'] | null = null;
  const featureProblems: TrackerProblem[] = [];
  if (!tracker.listFeatures) {
    laterNotes.push('This tracker does not list features, so a feature that has no slices yet is not shown.');
  } else {
    try {
      const list = await tracker.listFeatures();
      listed = list.features;
      featureProblems.push(...list.problems);
    } catch (error) {
      // The rest of the roadmap is still worth drawing. The cause is for the log, never the page.
      logError(error);
      laterNotes.push('The features could not be listed, so a feature that has no slices yet is not shown.');
    }
  }

  // Whether a feature is under way, and how big it is, is the same whichever team is looking: for
  // one team, every team's slices are read as well, in one more list. No tasks, no features.
  const everyTeam =
    team === null
      ? null
      : await tracker.listSlices({ released: { withinDays: config.board.releasedWithinDays } });
  // Slices only: a spike or enabling work delivers nothing a user can do, so the roadmap, which is
  // for people who do not read boards, does not list one and does not count one.
  const onRoadmap = <T extends { kind?: 'spike' | 'enabling' | undefined }>(work: readonly T[]): T[] =>
    work.filter((one) => workKind(one) === 'slice');
  const bands = roadmapBands({
    slices: onRoadmap(flight.slices),
    ...(everyTeam === null ? {} : { all: onRoadmap(everyTeam.slices) }),
    featureByKey: flight.featureByKey,
    listed,
  });
  const problems = [
    ...flight.problems,
    ...flight.rankProblems,
    // What cut or hid the list of every team's slices weakens what is said of features here.
    ...(everyTeam?.problems.filter((problem) => problem.code !== 'rank_unavailable') ?? []),
    ...featureProblems,
  ];
  const cut = <T>(list: T[], what: string): T[] => {
    if (list.length <= MAX_ROADMAP_ITEMS) return list;
    problems.push({
      code: 'too_many_slices',
      message: `Only the first ${MAX_ROADMAP_ITEMS} ${what} are on the roadmap: ${list.length - MAX_ROADMAP_ITEMS} more are not shown.`,
    });
    return list.slice(0, MAX_ROADMAP_ITEMS);
  };
  const delivering = cut(bands.now, 'slices being built');
  const waiting = cut(bands.next, 'slices that are next');
  const notCommitted = cut(bands.sliced, 'slices that are sliced and not committed');
  const later = cut(bands.later, 'features asked for');

  if (bands.proposedElsewhere > 0) {
    laterNotes.unshift(
      `${count(bands.proposedElsewhere, 'more slice has', 'more slices have')} been asked for or chosen under features that are already under way, or under no feature. Nothing has been promised about them.`,
    );
  }
  if (team !== null && later.some((feature) => feature.slices === 0)) {
    laterNotes.push('A feature with no slices has no team yet, so it is shown for every team.');
  }

  // Why each slice in Now and Next is where it is, where a person has written it: one note read
  // for each, no more than the bound on such readings. A reading that fails leaves the why out.
  // The needed-by point of each of those slices comes from its slice card, which is read from
  // the same listing of the ticket as the why: `once` reads each ticket once for both.
  const once = withCardNotesOnce({ tracker });
  const inBands = [...delivering, ...waiting].map((slice) => slice.key);
  // A slice's needed-by point belongs to the release that holds it, where one does; the card's
  // is used otherwise, and a card's earlier one is said as an exception.
  const releaseDates = await releaseNeededByOf(deps);
  if (releaseDates.problem !== null) {
    problems.push({ code: 'notes_not_read', message: releaseDates.problem });
  }
  const neededBy = new Map<string, { name: string; date: string; source: 'release' | 'card' }>();
  const exceptions = new Map<string, string>();
  const cardOf = new Map<string, { name: string; date: string }>();
  try {
    const cards = await sliceCardNotesOf(once, inBands.slice(0, MAX_SLICE_CARDS_READ));
    for (const [key, card] of cards) if (card.neededBy) cardOf.set(key, card.neededBy);
  } catch (error) {
    logError(error);
  }
  for (const key of inBands) {
    const point = neededByOfSlice({
      card: cardOf.get(key) ?? null,
      release: releaseDates.byKey.get(key) ?? null,
    });
    if (point.effective) neededBy.set(key, point.effective);
    if (point.exception) exceptions.set(key, point.exception);
  }
  if (inBands.length > MAX_SLICE_CARDS_READ) {
    const more = inBands.length - MAX_SLICE_CARDS_READ;
    problems.push({
      code: 'notes_not_read',
      message: `Needed-by points and whys were read for the first ${MAX_SLICE_CARDS_READ} slices: ${more} more ${more === 1 ? 'was' : 'were'} not read, so ${more === 1 ? 'it shows' : 'they show'} none.`,
    });
  }
  let whys = new Map<string, string>();
  try {
    // Only a slice shown on this roadmap is named in "written when this was ahead of ...": on a
    // team's roadmap another team's slice is "another slice", never its title.
    const titles = new Map([...delivering, ...waiting].map((slice) => [slice.key, slice.title]));
    whys = await roadmapWhys(
      once,
      [...delivering, ...waiting].map((slice) => slice.key),
      (key) => titles.get(key),
    );
  } catch (error) {
    logError(error);
  }
  // Later: a feature a person has roughly sliced carries its rough count, and, where Reporting
  // has the history, the weeks that count would take at the team's own weekly rate. One note
  // read from each feature's ticket, no more than the bound; a reading that fails says nothing.
  let sized = later;
  try {
    const rough = await roughCountsOf(
      { tracker },
      later.map((feature) => feature.key),
    );
    if (rough.notRead > 0) {
      laterNotes.push(
        `Rough counts were read for the first ${MAX_FEATURE_NOTES_READ} features: ${count(rough.notRead, 'more was', 'more were')} not read.`,
      );
    }
    // Every team's slices: what exists of a feature, and whose it is, is the feature's own.
    const every = everyTeam?.slices ?? flight.slices;
    const outOf = new Map((listed ?? []).map((one) => [one.feature.key, one.released ?? 0]));
    /** The rough count as it is sized: held against what exists, less what is released. */
    const sizing = (feature: RoadmapFeature, held: { low: number; high: number }) =>
      roughSizing(held, {
        open: feature.slices,
        released: Math.max(
          every.filter((slice) => slice.featureKey === feature.key && isReleased(slice.stage)).length,
          outOf.get(feature.key) ?? 0,
        ),
      });
    if (rough.counts.size > 0 && team === null) {
      // Every team together: their combined output is no one team's rate, so weeks would not be
      // true as read. The count alone is shown, and the band says where weeks are.
      sized = later.map((feature): RoadmapFeature => {
        const held = rough.counts.get(feature.key);
        return held ? { ...feature, rough: held, ...sizing(feature, held) } : feature;
      });
      if (options.reporting !== null) laterNotes.push(ROADMAP_WEEKS_PER_TEAM);
    } else if (rough.counts.size > 0 && team !== null) {
      // One team's roadmap: weeks at that team's own rate, said as that team's. A feature whose
      // slices belong to more than this team is nobody's alone: it says so and shows no weeks.
      const weekly = await weeklyReleased(deps, team, options.reporting);
      const teamsOf = (featureKey: string): Set<string | null> =>
        new Set(
          every
            .filter((slice) => slice.featureKey === featureKey && !isReleased(slice.stage))
            .map((slice) => slice.owningTeam ?? null),
        );
      let weeksSaid = false;
      let whyNot: string | null = null;
      sized = later.map((feature): RoadmapFeature => {
        const held = rough.counts.get(feature.key);
        if (!held) return feature;
        const as = sizing(feature, held);
        // The rough count has been passed: nothing is known to be still to do, so no weeks.
        if (as.passed !== undefined) return { ...feature, rough: held, ...as };
        const owners = teamsOf(feature.key);
        if ([...owners].some((owner) => owner !== team)) {
          return { ...feature, rough: held, ...as, noWeeks: 'several-teams' };
        }
        // Weeks are for the slices still to do: what is released is done.
        const basis = as.toDo ?? held;
        const made = weekly === null ? null : roughWeeks({ weekly, low: basis.low, high: basis.high });
        if (made?.weeks) weeksSaid = true;
        else if (made) whyNot = made.why;
        return {
          ...feature,
          rough: held,
          ...as,
          ...(made?.weeks ? { weeks: made.weeks, weeksTeam: team.slice(0, 200) } : {}),
        };
      });
      if (weeksSaid) laterNotes.push(ROADMAP_WEEKS_NOTE);
      const released = (weekly ?? []).reduce((sum, n) => sum + n, 0);
      if (weeksSaid && released < SMALL_SAMPLE_SLICES) {
        laterNotes.push(roadmapSmallSample(released, weekly?.length ?? 0));
      }
      if (whyNot !== null) laterNotes.push(`No weeks beside a rough count: ${whyNot}`.slice(0, 400));
    }
  } catch (error) {
    logError(error);
  }

  // How far each feature has got, said on its rows in Now and Next: from every team's slices
  // already read (no more reads), and the tracker's own count where it gives one. Where it cannot
  // say how many slices a feature has, only the released ones read within the window are counted,
  // and the row says so.
  const releasedBy = new Map<string, number>();
  for (const one of onRoadmap(everyTeam?.slices ?? flight.slices)) {
    if (one.featureKey !== null && isReleased(one.stage)) {
      releasedBy.set(one.featureKey, (releasedBy.get(one.featureKey) ?? 0) + 1);
    }
  }
  // A cut list of slices (too many released, say) may have left some out: the count may be low.
  const cutRead = (everyTeam?.problems ?? flight.problems).some((problem) =>
    problem.code.startsWith('too_many'),
  );
  const listedBy = new Map((listed ?? []).map((one) => [one.feature.key, one]));
  const progressOf = (slice: RoadmapSlice): RoadmapSlice['ofFeature'] => {
    if (slice.feature === null) return undefined;
    const held = listedBy.get(slice.feature.key);
    const counted = releasedBy.get(slice.feature.key) ?? 0;
    if (held && held.released !== undefined) {
      return {
        released: Math.min(Math.max(counted, held.released), held.slices),
        total: Math.max(held.slices, 1),
        ...(cutRead ? { mayBeLow: true as const } : {}),
      };
    }
    return {
      released: counted,
      total: null,
      withinDays: config.board.releasedWithinDays,
      ...(cutRead ? { mayBeLow: true as const } : {}),
    };
  };
  const withWhy = (slice: RoadmapSlice): RoadmapSlice => {
    const why = whys.get(slice.key);
    const point = neededBy.get(slice.key);
    const progress = progressOf(slice);
    return {
      ...slice,
      ...(progress ? { ofFeature: progress } : {}),
      ...(point
        ? {
            neededBy: {
              name: brief(point.name, 200),
              date: point.date,
              ...(point.source === 'release' ? { source: 'release' as const } : {}),
            },
          }
        : {}),
      ...(exceptions.has(slice.key)
        ? { neededByException: brief(exceptions.get(slice.key) ?? '', 600) }
        : {}),
      ...(why === undefined ? {} : { why: brief(why, MAX_ROADMAP_WHY) }),
    };
  };
  // Where each slice stands against its needed-by point, in plain words: late, at risk, past,
  // or not to be compared. Held against the forecast the row itself shows.
  const today = now.toISOString().slice(0, 10);
  const teamOf = new Map(flight.slices.map((slice) => [slice.key, slice.owningTeam ?? null]));
  // One forecast for a row. One team's roadmap shows that team's forecast. On the roadmap of
  // every team each slice in Now takes the forecast of its OWN team, the one that team's
  // roadmap shows, and the row says whose it is; a slice with no team takes every team's and
  // says so. One reading of Reporting for each team among them, each held by Reporting for
  // five minutes.
  let ranged: RoadmapResponse['now'];
  const inBuild = delivering.map(withWhy);
  if (team !== null || options.reporting === null || inBuild.length === 0) {
    ranged = await withDates(deps, team, inBuild, options, logError);
  } else {
    const owners = [...new Set(inBuild.map((slice) => teamOf.get(slice.key) ?? null))];
    const made = new Map<string, RoadmapSlice>();
    const notes: string[] = [];
    const drawn: Array<{ owner: string | null; now: RoadmapResponse['now'] }> = [];
    for (const owner of owners) {
      const theirs = inBuild.filter((slice) => (teamOf.get(slice.key) ?? null) === owner);
      const now = await withDates(deps, owner, theirs, options, logError);
      if (now.datesNote !== null) notes.push(now.datesNote);
      drawn.push({ owner, now });
    }
    // Where no forecast gave a date the band says so once: the one reason they all give, or,
    // where they differ, that none has any and one of the reasons, saying whose.
    const none = drawn.every((one) => one.now.datesNote !== null);
    const first = drawn[0];
    const bandNote = !none
      ? null
      : new Set(notes).size === 1 || !first
        ? (notes[0] ?? null)
        : brief(
            `No dates: none of the teams’ forecasts has any. For example, ${
              first.owner === null ? 'every team’s' : `the ${first.owner} team’s`
            }: ${(first.now.datesNote ?? '').replace(/^No dates: /, '')}`,
            400,
          );
    for (const { owner, now } of drawn) {
      const whose = owner === null ? 'every team’s forecast' : `the ${owner} team’s forecast`;
      for (const slice of now.slices) {
        made.set(
          slice.key,
          slice.forecast
            ? { ...slice, forecastOf: owner === null ? null : brief(owner, 200) }
            : now.datesNote !== null && !none
              ? { ...slice, undated: brief(`no forecast: ${whose} has no dates`, 200) }
              : slice,
        );
      }
    }
    ranged = {
      slices: inBuild.map((slice) => made.get(slice.key) ?? slice),
      datesNote: bandNote,
    };
  }
  const against = (slice: RoadmapSlice, building: boolean): RoadmapSlice => {
    if (!slice.neededBy) return slice;
    const owner = team === null ? (teamOf.get(slice.key) ?? null) : null;
    const said = neededByAgainstForecast(
      slice.neededBy,
      building ? slice.forecast : null,
      today,
      owner ?? undefined,
    );
    return said === null ? slice : { ...slice, neededBySaid: brief(said.words, 400) };
  };
  // The releases that hold a slice being built, each with its forecast: one line apiece, so the
  // sponsor sees the date that matters, which is the release's. Advice only.
  const building = new Set(delivering.map((slice) => slice.key));
  // Every team's slices where they were read: a release can hold slices of teams other than this one.
  const sliceByKey = new Map((everyTeam?.slices ?? flight.slices).map((slice) => [slice.key, slice]));
  const holding = releaseDates.records.filter((record) => record.sliceKeys.some((key) => building.has(key)));
  const forecasts =
    holding.length === 0
      ? new Map()
      : await forecastReleases(
          deps,
          options.reporting,
          holding.map((record) => ({
            record,
            slices: record.sliceKeys.flatMap((key) => {
              const slice = sliceByKey.get(key);
              return slice ? [slice] : [];
            }),
          })),
        );
  const releases = holding.slice(0, MAX_RELEASE_LINES).map((record) => {
    const forecast = forecasts.get(record.key);
    const held = record.sliceKeys.flatMap((key) => {
      const slice = sliceByKey.get(key);
      return slice ? [slice] : [];
    });
    return {
      key: record.key,
      name: brief(record.name, 255),
      url: record.url,
      neededBy: record.neededBy,
      proved: held.filter((slice) => isTeamDone(slice.stage)).length,
      total: held.length,
      ...(held.length < new Set(record.sliceKeys).size
        ? { notCounted: new Set(record.sliceKeys).size - held.length }
        : {}),
      forecast: brief(forecast?.words ?? 'No forecast.', 600),
      ...(forecast?.against ? { against: brief(forecast.against.words, 400) } : {}),
      ...(forecast?.question ? { question: brief(forecast.question, 400) } : {}),
    };
  });
  if (holding.length > MAX_RELEASE_LINES) {
    problems.push({
      code: 'too_many_slices',
      message: `${holding.length - MAX_RELEASE_LINES} more releases hold slices being built and are not listed here.`,
    });
  }
  const dated = {
    ...ranged,
    slices: ranged.slices.map((slice) => against(slice, true)),
    ...(releases.length > 0 ? { releases } : {}),
  };
  const next = waiting.map(withWhy).map((slice) => against(slice, false));
  const shown = [...dated.slices, ...next];
  return {
    drawnAt: now.toISOString(),
    team: team === null ? null : team.slice(0, 200),
    order: bands.order,
    now: dated,
    next: { slices: next },
    later: { slices: notCommitted, features: sized, notes: laterNotes.slice(0, 10) },
    neededByNote: shown.some((slice) => slice.neededBy !== undefined) ? null : ROADMAP_NEEDED_BY_NOTE,
    problems: uniqueProblems(problems).slice(0, MAX_PROBLEMS),
  };
}

/**
 * The slices in delivery with Reporting's range beside each, where it gave one, and one line
 * saying why any has none. Nothing is simulated here: the dates are those the Reporting page
 * shows for the same slice.
 */
async function withDates(
  deps: RoadmapDeps,
  team: string | null,
  slices: RoadmapSlice[],
  options: RoadmapOptions,
  logError: (error: unknown) => void,
): Promise<RoadmapResponse['now']> {
  if (slices.length === 0) return { slices, datesNote: null };
  if (options.reporting === null) {
    return { slices, datesNote: 'No dates: they come from Reporting, which is switched off here.' };
  }
  let flow: Awaited<ReturnType<Reporting['flow']>>;
  try {
    flow = await options.reporting.flow(deps, team);
  } catch (error) {
    logError(error);
    return { slices, datesNote: 'No dates: the forecast could not be worked out.' };
  }
  const made = flow.forecast;
  if (made === null) {
    return {
      slices,
      datesNote: 'No dates: there is no history to forecast from. The Reporting page says what is missing.',
    };
  }
  if (made.why !== null) {
    return { slices, datesNote: `No dates: ${made.why.replace(/^n\/a:\s*/, '')}`.slice(0, 400) };
  }
  const rangeOf = new Map(flow.queue.map((slice, at) => [slice.key, made.items[at]]));
  // Reporting takes the slices furthest along first, and only so many of them: a slice it did not
  // reach says so in its own line, in words that are true of it.
  const reach = FORECAST_SLICES === 10 ? 'ten' : String(FORECAST_SLICES);
  const dated = slices.map((slice): RoadmapSlice => {
    const item = rangeOf.get(slice.key);
    if (item && item.p50 !== null) return { ...slice, forecast: { likelyBy: item.p50, safelyBy: item.p85 } };
    const why = item
      ? `no forecast: ${(item.why ?? 'Reporting gave no date').replace(/\.$/, '')}`
      : flow.queue.length >= FORECAST_SLICES
        ? `no forecast yet: only the ${reach} slices furthest along are forecast`
        : 'no forecast yet: Reporting has not reached this slice';
    return { ...slice, undated: why.slice(0, 200) };
  });
  // Every slice says of itself whether it has dates, so the band has nothing to add.
  return { slices: dated, datesNote: null };
}
