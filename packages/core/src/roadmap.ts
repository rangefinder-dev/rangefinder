import { z } from 'zod';
import { type Modules, TrackerProblemSchema } from './contract.js';
import { compareRank } from './rank.js';
import { mdText } from './report.js';
import { type Feature, LinkUrlSchema } from './slice.js';
import { roughSizedWords } from './slicing.js';
import { isClaimed, isReleased, type Stage, stageIndex } from './stage.js';

/**
 * The roadmap (the book's chapter 5): "not a separate document. It is the ordered list and the
 * upstream board, redrawn for people who do not read boards." Three bands, drawn from the tracker
 * each time and never stored. A date appears only where something outside fixes it, or as a
 * forecast range; nothing here names a stage, a column, a person or a count of tasks.
 */

/** The most slices one band carries, and the most features. Past it the band is cut and says so. */
export const MAX_ROADMAP_ITEMS = 500;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Title = z.string().max(300);
const Key = z.string().min(1).max(100);

/**
 * The longest why line a roadmap carries: a whole why (240 characters), the sentence that says
 * what it was written ahead of, and that slice's title (100). Past it the line ends in an ellipsis.
 */
export const MAX_ROADMAP_WHY = 500;

export const RoadmapSliceSchema = z.strictObject({
  key: Key,
  /** Untrusted: a ticket's title. */
  title: Title,
  url: LinkUrlSchema.nullable(),
  /** The feature the slice is a version of, named beside it. Null for a slice with none. */
  feature: z.strictObject({ key: Key, title: Title }).nullable(),
  /**
   * Whether the tracker gave this slice a place in its order of priority. Those with one come first
   * in their band and are numbered; those without come last, with no number.
   */
  ranked: z.boolean(),
  /**
   * Only in Now, and only where Reporting's forecast gave this slice one: the day half of the
   * trials had released it by, and the day 85 in a hundred had. Always shown together.
   */
  forecast: z.strictObject({ likelyBy: Day.nullable(), safelyBy: Day.nullable() }).optional(),
  /**
   * Only on the roadmap of every team, on a row with a forecast: whose forecast it is. The name
   * of the slice's own team, or null for every team's (a slice with no team). The row uses this
   * one forecast everywhere, its needed-by line included. Absent on one team's roadmap, where
   * every range is that team's.
   */
  forecastOf: z.string().min(1).max(200).nullable().optional(),
  /** Only in Now, on a slice with no forecast in a band where others have one: why, in one line. */
  undated: z.string().min(1).max(200).optional(),
  /** A point outside the program that fixes a date: the needed-by point of the slice's card, where a person wrote one. */
  neededBy: z
    .strictObject({
      name: z.string().min(1).max(200),
      date: Day,
      /** `release`: the release that holds the slice says it. `card`: the slice's own card. Absent: an earlier server. */
      source: z.enum(['release', 'card']).optional(),
    })
    .optional(),
  /** Set when the slice's card is needed earlier than its release: advice only. */
  neededByException: z.string().min(1).max(600).optional(),
  /**
   * Where the slice stands against its needed-by point, in plain words: "late: ..." where it is
   * needed before its likely date, "at risk: ..." between likely and safely, that the date has
   * passed, or that there is no forecast to compare it with. Held against the forecast of the
   * slice's own team. Absent with no needed-by point, and where there is nothing to point out.
   */
  neededBySaid: z.string().min(1).max(400).optional(),
  /**
   * Only in Now and Next, on a slice with a feature: how far the feature has got. `total` is how
   * many slices it has in all, or null where the tracker cannot say (then `released` is a count of
   * those released within the last `withinDays` days, the only ones read).
   */
  ofFeature: z
    .strictObject({
      released: z.number().int().min(0),
      total: z.number().int().min(1).nullable(),
      withinDays: z.number().int().min(1).optional(),
      /** True where the slices read were cut, so the count may be low. */
      mayBeLow: z.literal(true).optional(),
    })
    .optional(),
  /** Why the slice sits where it does, where a person has written it: the position-why note, read for Now and Next. */
  why: z.string().min(1).max(MAX_ROADMAP_WHY).optional(),
});
export type RoadmapSlice = z.infer<typeof RoadmapSliceSchema>;

/** A release as the roadmap's Now band shows it. */
export const RoadmapReleaseSchema = z.strictObject({
  key: Key,
  name: z.string().min(1).max(255),
  url: LinkUrlSchema.nullable(),
  neededBy: Day.nullable(),
  /** How many of its slices are proved, and how many it holds. */
  proved: z.number().int().min(0),
  total: z.number().int().min(0),
  /** How many of its slices were not among those read, so are in neither count. Left out when none. */
  notCounted: z.number().int().min(1).optional(),
  /** The forecast in one sentence, whose rate it is made from named in it. */
  forecast: z.string().min(1).max(600),
  /** Where it stands against its needed-by point, in the existing words. Absent when nothing is to be pointed out. */
  against: z.string().min(1).max(400).optional(),
  /** For the sponsor, when the release is late, at risk or past its date. */
  question: z.string().min(1).max(400).optional(),
});
export type RoadmapRelease = z.infer<typeof RoadmapReleaseSchema>;

export const RoadmapFeatureSchema = z.strictObject({
  key: Key,
  title: Title,
  url: LinkUrlSchema.nullable(),
  /** The slices that exist for it and are not out, whichever team has them: its only size. Never a guess. */
  slices: z.number().int().min(0),
  /** True when other slices of it are already out: its slices are then those still to do. */
  othersReleased: z.boolean(),
  /** Its best-ranked slice. Null is a bare noun: the page points it out. */
  firstSlice: z.strictObject({ key: Key, title: Title }).nullable(),
  /** The rough count of slices a person wrote on the feature from a rough slicing, as a range. */
  rough: z.strictObject({ low: z.number().int().min(1), high: z.number().int().min(1) }).optional(),
  /**
   * Weeks of work the rough count would take at the team's own weekly rate, as a range: the 50%
   * figure for the low count to the 85% figure for the high. Never a date. Only with a rough
   * count, and only where Reporting has the history for it.
   */
  weeks: z.strictObject({ low: z.number().int().min(1), high: z.number().int().min(1) }).optional(),
  /** With `rough`: how many slices of the feature exist, where that is more than the rough count says. Pointed out. */
  existing: z.number().int().min(1).optional(),
  /** With `rough`: how many are released, where none is open and the rough count has been met. No size and no weeks are shown. */
  passed: z.number().int().min(1).optional(),
  /** With `rough`: the slices still to do (never those released), where that is not the rough count itself. What weeks are for. */
  toDo: z.strictObject({ low: z.number().int().min(1), high: z.number().int().min(1) }).optional(),
  /** With `weeks`: the team whose own weekly rate they were worked out from. Weeks are never shown without it. */
  weeksTeam: z.string().min(1).max(200).optional(),
  /** Why a roughly sliced feature carries no weeks on a team's roadmap: its slices belong to several teams. */
  noWeeks: z.enum(['several-teams']).optional(),
});
export type RoadmapFeature = z.infer<typeof RoadmapFeatureSchema>;

export const RoadmapResponseSchema = z.strictObject({
  /** When this was drawn from the tracker. Nothing is kept: the next one is drawn again. */
  drawnAt: z.iso.datetime(),
  /** The team it was drawn for, or null for every team. */
  team: z.string().max(200).nullable(),
  /** `rank`: the tracker's order of priority. `key`: the tracker gave none, and the note says so. */
  order: z.strictObject({ by: z.enum(['rank', 'key']), note: z.string().max(400).nullable() }),
  now: z.strictObject({
    slices: z.array(RoadmapSliceSchema).max(MAX_ROADMAP_ITEMS),
    /** Why some or all of the slices carry no dates, in one line. Null when every one has them. */
    datesNote: z.string().max(400).nullable(),
    /**
     * The releases that hold slices in this band, each with where it stands against its
     * needed-by point: from the pooled weekly proved rate of the teams that own its slices.
     * Absent where no release issues are read. A release is a name and counts here, never the
     * titles of another team's slices.
     */
    releases: z.array(RoadmapReleaseSchema).max(100).optional(),
  }),
  next: z.strictObject({ slices: z.array(RoadmapSliceSchema).max(MAX_ROADMAP_ITEMS) }),
  later: z.strictObject({
    /** Slices that are sliced and not yet committed: named, in order, none promised. No dates, no needed-by points. */
    slices: z.array(RoadmapSliceSchema).max(MAX_ROADMAP_ITEMS),
    /** Features selected or proposed: asked for, with nothing promised. */
    features: z.array(RoadmapFeatureSchema).max(MAX_ROADMAP_ITEMS),
    notes: z.array(z.string().max(400)).max(10),
  }),
  /** Says that needed-by points are not recorded. Null once any slice carries one. */
  neededByNote: z.string().max(400).nullable(),
  problems: z.array(TrackerProblemSchema).max(50),
});
export type RoadmapResponse = z.infer<typeof RoadmapResponseSchema>;

/** On with the boards unless `modules.roadmap` says otherwise. */
export function roadmapOn(modules: Modules): boolean {
  return modules.roadmap ?? modules.boardSummary;
}

export const ROADMAP_SHARE_LINE = 'Check with whoever owns priority before sharing.';
export const ROADMAP_BARE_NOUN =
  'Nothing goes on the roadmap as a bare noun: this feature has no first slice';
export const ROADMAP_NEEDED_BY_NOTE =
  'No needed-by point is recorded on these slices, so no date here is fixed by anything outside the program.';
/** Words as a line of their own: the first letter a capital. */
export const asLine = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
export const ROADMAP_NO_ORDER =
  'The tracker gave no order of priority, so this list is in the order the Upstream board falls back to, which is not an order of priority.';

/** What stands in place of a feature's name when the feature could not be read. Never its key. */
export const ROADMAP_UNREAD_FEATURE = 'a feature that could not be read';

export type RoadmapBandName = 'now' | 'next' | 'later';

/**
 * A feature's size in words: what exists ("2 slices so far", "not sliced yet"), and its rough
 * count with the weeks where a person has written one. With a rough count and no slice yet, the
 * rough count is its size.
 */
export function roadmapFeatureSized(
  feature: Pick<
    RoadmapFeature,
    'slices' | 'othersReleased' | 'rough' | 'existing' | 'toDo' | 'passed' | 'weeks' | 'weeksTeam' | 'noWeeks'
  >,
): string {
  const rough = roughSizedWords(feature);
  if (rough === null) return roadmapSized(feature.slices, feature.othersReleased);
  const sized =
    feature.slices === 0 ? rough : `${roadmapSized(feature.slices, feature.othersReleased)}; ${rough}`;
  return feature.noWeeks === 'several-teams'
    ? `${sized}; its slices belong to several teams, so no weeks are shown`
    : sized;
}

/** Said once under Later on the roadmap of every team, where a feature there has a rough count and Reporting is on. */
export const ROADMAP_WEEKS_PER_TEAM =
  'A rough count is sized in weeks on one team’s roadmap, at that team’s own rate: choose a team to see weeks. All teams together release more in a week than any one of them.';

/** Said once under Later when any feature there carries weeks. */
export const ROADMAP_WEEKS_NOTE =
  'The weeks beside a rough count are weeks of work at the rate this team’s slices have gone out lately. They are not dates, and not a promise: the low end is when half of the forecast trials had released the low count of the slices still to do, the high end when 85 in a hundred had released the high count, if the team did nothing else.';

/**
 * Said under Later beside weeks, when the team's rate rests on few slices: how few, and to read the
 * weeks as wider than they look. `released` is the slices released in the weeks the rate is made from.
 */
export const roadmapSmallSample = (released: number, weeks: number): string =>
  `Small sample: only ${released} ${released === 1 ? 'slice was' : 'slices were'} released in the ${weeks} whole weeks this team’s rate is made from, which is too few to read a narrow range from: read the weeks as wider than they look.`;

/** The three bands' plain headings, in the order they are read. */
export const ROADMAP_HEADINGS: Record<RoadmapBandName, string> = { now: 'Now', next: 'Next', later: 'Later' };
export const ROADMAP_EMPTY = {
  now: 'Nothing is being built now.',
  next: 'Nothing is agreed and waiting.',
  later: 'Nothing else has been cut into slices or asked for.',
} as const;

type RoadmapDrawn = Pick<RoadmapResponse, 'now' | 'next' | 'later'>;

/**
 * The one line under a band's heading, true of what the band holds: it says "most important first"
 * only where its slices have a place in the tracker's order, and speaks of dates only where the
 * band has some. The dates are Reporting's, which takes the slices furthest along first, so the
 * line says that a slice lower down can be due sooner.
 */
export function roadmapBandSays(roadmap: RoadmapDrawn, name: RoadmapBandName): string {
  if (name === 'later') {
    return 'Cut into slices but not yet agreed, and features chosen or asked for. Nothing has been promised, and there are no dates.';
  }
  const slices = roadmap[name].slices;
  const ordered = slices.some((slice) => slice.ranked);
  const order =
    slices.length === 0
      ? '.'
      : ordered
        ? ', most important first.'
        : '. The order of importance is not known here.';
  if (name === 'next') return `Agreed, and next in line when there is room${order} No dates.`;
  const dated = slices.some((slice) => slice.forecast !== undefined);
  const dates = !dated
    ? ''
    : ` The dates depend on how far along each slice is${ordered ? ', so a slice lower down can be due sooner' : ''}. Each pair of dates is a range worked out from how fast work has gone out lately. It is not a promise.`;
  return `Being built, or deployed and waiting to be switched on${order}${dates}`;
}

/**
 * A feature's progress in one line under a slice: "2 of 5 slices released", or, where the tracker
 * cannot say how many there are in all, "n released so far" with the window it counted over.
 * Nothing where none is released and the total is not known: that would read as none.
 */
export function roadmapProgressWords(progress: NonNullable<RoadmapSlice['ofFeature']>): string | null {
  const low = 'may be low: not every slice was read';
  if (progress.total !== null) {
    const said = `${progress.released} of ${progress.total} ${progress.total === 1 ? 'slice' : 'slices'} released`;
    return progress.mayBeLow ? `${said} (${low})` : said;
  }
  if (progress.released === 0) return null;
  const notes = [
    ...(progress.withinDays === undefined ? [] : [`counting the last ${progress.withinDays} days`]),
    ...(progress.mayBeLow ? [low] : []),
  ];
  return `${progress.released} released so far${notes.length === 0 ? '' : ` (${notes.join('; ')})`}`;
}

/** What weakens a band, each in one line: its own slices with no place in the order, and why it has no dates. */
export function roadmapBandNotes(roadmap: RoadmapDrawn, name: RoadmapBandName): string[] {
  if (name === 'later') {
    const unranked = roadmap.later.slices.filter((slice) => !slice.ranked).length;
    return [
      ...(unranked > 0 && unranked < roadmap.later.slices.length
        ? [
            `${unranked} of the slices here ${unranked === 1 ? 'has' : 'have'} no place in the order of importance and ${unranked === 1 ? 'comes' : 'come'} last, without a number.`,
          ]
        : []),
      ...roadmap.later.notes,
    ];
  }
  const slices = roadmap[name].slices;
  const unranked = slices.filter((slice) => !slice.ranked).length;
  const notes: string[] = [];
  if (unranked > 0 && unranked < slices.length) {
    notes.push(
      `${unranked} of these ${unranked === 1 ? 'has' : 'have'} no place in the order of importance and ${unranked === 1 ? 'comes' : 'come'} last, without a number.`,
    );
  }
  if (name === 'now' && roadmap.now.datesNote !== null) notes.push(roadmap.now.datesNote);
  return notes;
}

/** What stands beside a slice's title: its range, or why it has none where others in the band have one. */
export function roadmapDatesWords(slice: RoadmapSlice, drawnAt: string): string | null {
  const range = roadmapRangeWords(slice.forecast, drawnAt);
  if (range === null) return slice.undated ?? null;
  if (slice.forecastOf === undefined) return range;
  return `${range} (${slice.forecastOf === null ? 'every team’s forecast' : `the ${slice.forecastOf} team’s forecast`})`;
}

/**
 * "3 slices so far", or "not sliced yet": the only size the roadmap gives a feature. Where other
 * slices of it are already out, the ones left are "still to do".
 */
export function roadmapSized(slices: number, othersReleased = false): string {
  if (slices === 0) return 'not sliced yet';
  const some = `${slices} ${slices === 1 ? 'slice' : 'slices'}`;
  return othersReleased ? `${some} still to do (others already released)` : `${some} so far`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "12 Dec", with the year only where it is not the year of `inYear`. Days are days in UTC. */
export function roadmapDay(day: string, inYear?: string): string {
  const [year, month, date] = day.slice(0, 10).split('-');
  const words = `${Number(date)} ${MONTHS[Number(month) - 1] ?? '?'}`;
  return inYear !== undefined && inYear.slice(0, 4) === year ? words : `${words} ${year}`;
}

/**
 * A forecast as words: the two dates together. The forecast works in whole weeks, so where both
 * fall in the same week it says "by" once and says so, and never prints one date twice as if it
 * were a range. Null when there
 * is no date to give.
 */
export function roadmapRangeWords(
  forecast: { likelyBy: string | null; safelyBy: string | null } | undefined,
  drawnAt: string,
): string | null {
  if (!forecast || forecast.likelyBy === null) return null;
  const likely = roadmapDay(forecast.likelyBy, drawnAt);
  if (forecast.safelyBy === null) return `likely by ${likely}, with no safe date within two years`;
  if (forecast.safelyBy === forecast.likelyBy) {
    return `by ${likely} (both dates fall in the same week)`;
  }
  return `likely by ${likely}, safely by ${roadmapDay(forecast.safelyBy, drawnAt)}`;
}

/** What the roadmap is drawn from, said in its copy under the day it was drawn. */
export const ROADMAP_DRAWN_FROM =
  'Drawn from the tracker: the ordered list of slices, their stages and the history of their status changes. Nobody writes this by hand, and no copy is kept: a copy is as old as the day above.';

/** "Drawn on 26 Nov 2026 UTC. Team: claims." */
export function roadmapDrawnLine(
  roadmap: Pick<RoadmapResponse, 'drawnAt' | 'team'>,
  team = roadmap.team,
): string {
  return `Drawn on ${roadmapDay(roadmap.drawnAt)} UTC. ${team === null ? 'All teams.' : `Team: ${team}.`}`;
}

/** What a slice needs to be placed: nothing of who works on it or what its tasks are. */
export interface RoadmapSliceInput {
  key: string;
  title: string;
  stage: Stage;
  rank: string | null;
  featureKey: string | null;
  url: string | null;
}

export interface RoadmapBandsInput {
  /** The slices read for the team shown. Released and closed ones may be among them: they are left out. */
  slices: readonly RoadmapSliceInput[];
  /**
   * The slices of every team, where `slices` is one team's. Whether a feature is under way, how
   * many slices it has and which is its first are facts about the feature, so they are decided
   * from these; the team only chooses what is shown. Left out, `slices` is every team's.
   */
  all?: readonly RoadmapSliceInput[];
  featureByKey: ReadonlyMap<string, Feature>;
  /**
   * The features the tracker lists as not finished, each with how many slices it has in all (at any
   * stage, for any team) and, where the tracker can say, how many of those are out. Null for a
   * tracker that lists none: a feature with no slice is then not known of.
   */
  listed: ReadonlyArray<{ feature: Feature; slices: number; released?: number | undefined }> | null;
}

export interface RoadmapBands {
  order: RoadmapResponse['order'];
  now: RoadmapSlice[];
  next: RoadmapSlice[];
  /** Slices sliced and not committed, in rank order: the slices of Later. */
  sliced: RoadmapSlice[];
  later: RoadmapFeature[];
  /** Proposed slices that are under no feature of Later: their feature is already under way, or they have none. */
  proposedElsewhere: number;
}

const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

const MAX_TITLE = 300;
/** A title as the shape can carry it: one too long is cut, and says so with an ellipsis. */
const fitted = (title: string): string => {
  // Counted as the shape counts it, so that what is sent is always what can be read.
  if (title.length <= MAX_TITLE) return title;
  // Cut between characters, never through one.
  let kept = '';
  for (const letter of title) {
    if (kept.length + letter.length > MAX_TITLE - 1) break;
    kept += letter;
  }
  return `${kept}\u2026`;
};
const named = (feature: Feature | undefined): string => fitted(feature?.title || ROADMAP_UNREAD_FEATURE);

/**
 * Where everything sits. Now: the slices claimed by a team. Next: those committed (Committed
 * holds Ready too). Each in the tracker's rank across every feature, those with no rank last.
 * Later: the slices that are sliced and not committed, in the same order, and the features no team
 * has under way whose open slices are all still proposed or selected, by their best-ranked
 * slice, then those with no slice at all. A slice shown is in one band, or counted under one
 * feature of Later, or counted in `proposedElsewhere`: never two of these.
 */
export function roadmapBands(input: RoadmapBandsInput): RoadmapBands {
  const open = input.slices.filter((slice) => !isReleased(slice.stage));
  const everyTeam = input.all ?? input.slices;
  const everyOpen = everyTeam.filter((slice) => !isReleased(slice.stage));
  const ranked = open.some((slice) => slice.rank !== null);
  const inOrder = (a: RoadmapSliceInput, b: RoadmapSliceInput): number =>
    (ranked ? compareRank(a.rank, b.rank) : 0) || byKey(a.key, b.key);
  const shown = (slice: RoadmapSliceInput): RoadmapSlice => ({
    key: slice.key,
    title: fitted(slice.title),
    url: slice.url,
    feature:
      slice.featureKey === null
        ? null
        : { key: slice.featureKey, title: named(input.featureByKey.get(slice.featureKey)) },
    ranked: slice.rank !== null,
  });
  // A slice is its own card from Sliced on; before that it is a request, and its feature stands for it.
  const from = stageIndex('sliced');
  const committedFrom = stageIndex('committed');
  const begun = (slice: RoadmapSliceInput): boolean => stageIndex(slice.stage) >= from;
  // Deployed is no longer claimed (the team is done), but it is not out: it stays under now until released.
  const underDelivery = (slice: RoadmapSliceInput): boolean =>
    isClaimed(slice.stage) || slice.stage === 'deployed';
  const delivering = open.filter(underDelivery).sort(inOrder);
  const waiting = open
    .filter((slice) => !underDelivery(slice) && stageIndex(slice.stage) >= committedFrom)
    .sort(inOrder);
  const notCommitted = open.filter((slice) => slice.stage === 'sliced').sort(inOrder);

  // A feature any team is building or has agreed to is under way, whoever is looking.
  const underWay = new Set(everyOpen.filter(begun).flatMap((slice) => slice.featureKey ?? []));
  const sliced = new Set(everyTeam.flatMap((slice) => slice.featureKey ?? []));
  const out = new Set(
    everyTeam.filter((slice) => isReleased(slice.stage)).flatMap((slice) => slice.featureKey ?? []),
  );
  for (const one of input.listed ?? []) if ((one.released ?? 0) > 0) out.add(one.feature.key);
  const asked = new Set<string>();
  let proposedElsewhere = 0;
  for (const slice of open.filter((one) => !begun(one))) {
    if (slice.featureKey === null || underWay.has(slice.featureKey)) proposedElsewhere += 1;
    else asked.add(slice.featureKey);
  }
  const everyRanked = everyOpen.some((slice) => slice.rank !== null);
  const featureOrder = (a: RoadmapSliceInput, b: RoadmapSliceInput): number =>
    (everyRanked ? compareRank(a.rank, b.rank) : 0) || byKey(a.key, b.key);
  const later = [...asked]
    .map((key) => {
      // Every team's proposed slices of it: the feature's size is the feature's.
      const slices = everyOpen.filter((slice) => slice.featureKey === key).sort(featureOrder);
      return { key, first: slices[0] as RoadmapSliceInput, slices };
    })
    .sort((a, b) => (everyRanked ? compareRank(a.first.rank, b.first.rank) : 0) || byKey(a.key, b.key))
    .map(({ key, first, slices }): RoadmapFeature => {
      const feature = input.featureByKey.get(key);
      return {
        key,
        title: named(feature),
        url: feature?.url ?? null,
        slices: slices.length,
        othersReleased: out.has(key),
        firstSlice: { key: first.key, title: fitted(first.title) },
      };
    });
  // A feature with no slice at all has no rank to stand on: after the others, in key order.
  const bare = (input.listed ?? [])
    .filter(({ feature, slices }) => slices === 0 && !sliced.has(feature.key))
    .sort((a, b) => byKey(a.feature.key, b.feature.key))
    .map(
      ({ feature }): RoadmapFeature => ({
        key: feature.key,
        title: named(feature),
        url: feature.url ?? null,
        slices: 0,
        othersReleased: false,
        firstSlice: null,
      }),
    );

  return {
    order: ranked
      ? { by: 'rank', note: null }
      : { by: 'key', note: open.length === 0 ? null : ROADMAP_NO_ORDER },
    now: delivering.map(shown),
    next: waiting.map(shown),
    sliced: notCommitted.map(shown),
    later: [...later, ...bare],
    proposedElsewhere,
  };
}

/** What a copy to share may show beyond the page's own default. */
export interface RoadmapCopyOptions {
  /** Ticket keys beside each title. Off unless asked for: the roadmap is for people who do not read boards. */
  keys?: boolean;
}

/** The lines under a slice's title: its needed-by point and its why, each only when it has one. */
function sliceExtras(slice: RoadmapSlice): string[] {
  const progress = slice.ofFeature ? roadmapProgressWords(slice.ofFeature) : null;
  return [
    ...(progress === null ? [] : [progress]),
    ...(slice.neededBy ? [`Needed by ${roadmapDay(slice.neededBy.date)}: ${slice.neededBy.name}`] : []),
    ...(slice.neededBySaid ? [asLine(slice.neededBySaid)] : []),
    ...(slice.why ? [`Why here: ${slice.why}`] : []),
  ];
}

/** What stands above the bands, after the date and the line about sharing. */
function roadmapNotes(roadmap: RoadmapResponse): string[] {
  return [
    ...(roadmap.order.note === null ? [] : [roadmap.order.note]),
    ...(roadmap.neededByNote === null ? [] : [roadmap.neededByNote]),
  ];
}

/** A feature of Later in one line after its name: its size, and its first slice or that it has none. */
export function roadmapFeatureWords(feature: RoadmapFeature): string {
  return `${roadmapFeatureSized(feature)}. ${
    feature.firstSlice === null ? `${ROADMAP_BARE_NOUN}.` : `First slice: ${feature.firstSlice.title}`
  }`;
}

/**
 * The roadmap as Markdown, to copy and share. Every piece of text from a ticket is escaped so that
 * it is only ever text, by the report's own rule. It carries no link at all. Only a slice with a
 * place in the order is numbered.
 */
export function roadmapMarkdown(roadmap: RoadmapResponse, options: RoadmapCopyOptions = {}): string {
  const key = (value: string): string => (options.keys === true ? `${mdText(value)} ` : '');
  const out = [
    '# Roadmap',
    '',
    roadmapDrawnLine(roadmap, roadmap.team === null ? null : mdText(roadmap.team)),
    ROADMAP_DRAWN_FROM,
    ROADMAP_SHARE_LINE,
    '',
  ];
  for (const note of roadmapNotes(roadmap)) out.push(mdText(note), '');
  if (roadmap.problems.length > 0) {
    out.push('This roadmap is incomplete:', '', ...roadmap.problems.map((p) => `- ${mdText(p.message)}`), '');
  }
  const slices = (list: readonly RoadmapSlice[]): void => {
    let place = 0;
    for (const slice of list) {
      if (slice.ranked) place += 1;
      const dates = roadmapDatesWords(slice, roadmap.drawnAt);
      out.push(
        `${slice.ranked ? `${place}.` : '-'} ${key(slice.key)}**${mdText(slice.title)}**${slice.feature ? ` (${mdText(slice.feature.title)})` : ''}${dates === null ? '' : `: ${mdText(dates)}`}`,
        ...sliceExtras(slice).map((line) => `   - ${mdText(line)}`),
      );
    }
    if (list.length > 0) out.push('');
  };
  const band = (name: RoadmapBandName, empty: boolean): void => {
    out.push(`## ${ROADMAP_HEADINGS[name]}`, '', roadmapBandSays(roadmap, name), '');
    for (const note of roadmapBandNotes(roadmap, name)) out.push(mdText(note), '');
    if (empty) out.push(ROADMAP_EMPTY[name], '');
  };
  band('now', roadmap.now.slices.length === 0);
  slices(roadmap.now.slices);
  band('next', roadmap.next.slices.length === 0);
  slices(roadmap.next.slices);
  band('later', roadmap.later.slices.length === 0 && roadmap.later.features.length === 0);
  slices(roadmap.later.slices);
  for (const feature of roadmap.later.features) {
    out.push(
      `- ${key(feature.key)}**${mdText(feature.title)}** (${roadmapFeatureSized(feature)}). ${
        feature.firstSlice === null
          ? `${ROADMAP_BARE_NOUN}.`
          : `First slice: ${mdText(feature.firstSlice.title)}`
      }`,
    );
  }
  return `${out.join('\n').trimEnd()}\n`;
}

const xml = (text: string): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Breaks a line of words to at most `width` characters a line. A word longer than that is cut. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.replace(/\s+/g, ' ').trim().split(' ')) {
    let rest = word;
    while (Array.from(rest).length > width) {
      if (line !== '') lines.push(line);
      line = '';
      lines.push(Array.from(rest).slice(0, width).join(''));
      rest = Array.from(rest).slice(width).join('');
    }
    if (line === '') line = rest;
    else if (Array.from(line).length + 1 + Array.from(rest).length <= width) line += ` ${rest}`;
    else {
      lines.push(line);
      line = rest;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

const SVG_WIDTH = 720;
const SVG_PAD = 28;

/**
 * The roadmap as a picture: one SVG, made from the same answer as the page, with the same words.
 * It holds only shapes and text. Nothing in it links anywhere or fetches anything, and every piece
 * of text from a ticket is escaped so that it is only ever text. Light on purpose: it is for
 * pasting into a document or a slide.
 */
export function roadmapSvg(roadmap: RoadmapResponse, options: RoadmapCopyOptions = {}): string {
  const body: string[] = [];
  let y = SVG_PAD;
  /** One paragraph: wrapped, drawn, and the pen moved below it. */
  const say = (
    text: string,
    style: { size: number; weight?: number; fill?: string; indent?: number; after?: number },
  ): void => {
    const indent = style.indent ?? 0;
    // A rough width for a proportional face: wide enough that no line runs off the picture.
    const chars = Math.max(12, Math.floor((SVG_WIDTH - 2 * SVG_PAD - indent) / (style.size * 0.56)));
    for (const line of wrap(text, chars)) {
      y += Math.round(style.size * 1.4);
      body.push(
        `<text x="${SVG_PAD + indent}" y="${y}" font-size="${style.size}" font-weight="${style.weight ?? 400}" fill="${style.fill ?? '#1c2530'}">${xml(line)}</text>`,
      );
    }
    y += style.after ?? 4;
  };
  const muted = '#51606f';
  const key = (value: string): string => (options.keys === true ? `${value} ` : '');
  const heading = (name: RoadmapBandName, empty: boolean): void => {
    y += 14;
    body.push(`<rect x="${SVG_PAD}" y="${y}" width="${SVG_WIDTH - 2 * SVG_PAD}" height="2" fill="#1c2530"/>`);
    y += 4;
    say(ROADMAP_HEADINGS[name], { size: 20, weight: 700 });
    say(roadmapBandSays(roadmap, name), { size: 13, fill: muted, after: 8 });
    for (const note of roadmapBandNotes(roadmap, name)) say(note, { size: 13, fill: muted, after: 8 });
    if (empty) say(ROADMAP_EMPTY[name], { size: 14 });
  };
  const slices = (list: readonly RoadmapSlice[]): void => {
    let place = 0;
    for (const slice of list) {
      if (slice.ranked) place += 1;
      say(`${slice.ranked ? `${place}. ` : ''}${key(slice.key)}${slice.title}`, {
        size: 15,
        weight: 600,
        after: 0,
      });
      const dates = roadmapDatesWords(slice, roadmap.drawnAt);
      const under = [...(slice.feature ? [slice.feature.title] : []), ...(dates === null ? [] : [dates])];
      if (under.length > 0) say(under.join(': '), { size: 13, fill: muted, indent: 22, after: 0 });
      for (const line of sliceExtras(slice)) say(line, { size: 13, indent: 22, after: 0 });
      y += 8;
    }
  };

  say('Roadmap', { size: 26, weight: 700, after: 2 });
  say(roadmapDrawnLine(roadmap), { size: 13, fill: muted, after: 0 });
  say(ROADMAP_SHARE_LINE, { size: 13, weight: 600, after: 6 });
  for (const note of roadmapNotes(roadmap)) say(note, { size: 13, fill: muted });
  if (roadmap.problems.length > 0) {
    say('This roadmap is incomplete:', { size: 13, weight: 600, after: 0 });
    for (const problem of roadmap.problems) say(problem.message, { size: 13, indent: 12, after: 0 });
  }
  heading('now', roadmap.now.slices.length === 0);
  slices(roadmap.now.slices);
  heading('next', roadmap.next.slices.length === 0);
  slices(roadmap.next.slices);
  heading('later', roadmap.later.slices.length === 0 && roadmap.later.features.length === 0);
  slices(roadmap.later.slices);
  for (const feature of roadmap.later.features) {
    say(`${key(feature.key)}${feature.title}`, { size: 15, weight: 600, after: 0 });
    say(roadmapFeatureWords(feature), { size: 13, fill: muted, indent: 22, after: 8 });
  }
  const height = y + SVG_PAD;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${height}" viewBox="0 0 ${SVG_WIDTH} ${height}" font-family="system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif" role="img" aria-label="Roadmap">`,
    `<rect width="${SVG_WIDTH}" height="${height}" fill="#ffffff"/>`,
    ...body,
    '</svg>',
    '',
  ].join('\n');
}
