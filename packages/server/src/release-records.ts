import type { Deps } from '@rangefinder-dev/compose';
import { releaseSettings } from '@rangefinder-dev/compose';
import {
  brief,
  isTeamDone,
  RELEASE_RECORDS_DRAWN_FROM,
  type ReleaseForecastShown,
  type ReleaseRecord,
  type ReleaseRecordShown,
  type ReleaseRecordsResponse,
  type ReleaseSliceLine,
  readReleases,
  releaseForecast,
  type Slice,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import type { Reporting } from './reporting.js';

/** What a release read from the tracker comes to, before it is drawn: shared by every view of releases. */
export interface ReleasesReading {
  records: ReleaseRecord[];
  /** What cannot be read, in plain sentences. */
  notes: string[];
  slices: Map<string, Slice>;
  read: ReturnType<typeof readReleases>;
  /** Where the search leaves some releases out by design, in a sentence. */
  omitted?: string;
  /** Whether the config says which issue type a release is. */
  typeSet: boolean;
}

const NO_TYPE_NOTE = 'No release issue type is set';

/**
 * The releases and the slices they hold, in two reads and no more: the release issues (one
 * search) and the tracker's own list of slices (one list). Nothing is read once for each
 * release. A slice a release is linked to that is not in that list is not looked up one by one:
 * it is shown as not read.
 */
export async function readReleasesOnce(
  deps: Pick<Deps, 'releaseRecords' | 'tracker' | 'config'>,
): Promise<ReleasesReading | null> {
  if (!deps.releaseRecords) return null;
  const [list, slices] = await Promise.all([
    listReleasesOnce(deps),
    deps.tracker.listSlices({ released: { withinDays: deps.config.board.releasedWithinDays } }),
  ]);
  const notes = list.notes.map((note) => brief(note, 600));
  return {
    records: list.releases,
    notes,
    slices: new Map(slices.slices.map((slice) => [slice.key, slice])),
    read: readReleases(list.releases),
    typeSet: !list.notes.some((note) => note.startsWith(NO_TYPE_NOTE)),
    ...(list.omitted ? { omitted: brief(list.omitted, 600) } : {}),
  };
}

/** One release as a page shows it: its slices with where each stands. */
export function releaseShown(
  record: ReleaseRecord,
  reading: Pick<ReleasesReading, 'slices'>,
): ReleaseRecordShown {
  const slices = [...new Set(record.sliceKeys)].map((key): ReleaseSliceLine => {
    const slice = reading.slices.get(key);
    return slice
      ? {
          key,
          title: brief(slice.title, 500),
          url: slice.url,
          stage: slice.stage,
          team: slice.owningTeam ?? null,
          read: true,
        }
      : { key, title: '', url: null, stage: null, team: null, read: false };
  });
  const { sliceKeys: _held, ...rest } = record;
  return {
    ...rest,
    slices,
    proved: slices.filter((slice) => slice.stage !== null && isTeamDone(slice.stage)).length,
  };
}

/** What a slice's needed-by point is, from the release that holds it: by the slice's key. */
export interface ReleaseNeededBy {
  byKey: Map<string, { release: string; name: string; date: string }>;
  /** The releases themselves, as read: empty where none is read. */
  records: ReleaseRecord[];
  /** By slice key: the keys of the releases that hold it. A slice in two is named under both. */
  held: Map<string, string[]>;
  /** Why the release dates could not be read, where they could not: the card's are then used. */
  problem: string | null;
}

type Listed = Awaited<ReturnType<NonNullable<Deps['releaseRecords']>['list']>>;

/**
 * The release issues are searched once for a few seconds, however many views of them a request
 * makes (a slice card, the roadmap, the proof page, a pack: each asked for its own search before).
 * Dropped the moment anything is recorded through Rangefinder, and when a reading fails.
 */
const LIST_HELD_MS = 3000;
const listed = new WeakMap<object, { at: number; list: Promise<Listed> }>();

export function listReleasesOnce(deps: Pick<Deps, 'releaseRecords'>): Promise<Listed> {
  const port = deps.releaseRecords;
  if (!port) return Promise.reject(new Error('releases are not read here'));
  const held = listed.get(port);
  const now = Date.now();
  if (held && now - held.at < LIST_HELD_MS) return held.list;
  const list = port.list();
  listed.set(port, { at: now, list });
  list.catch(() => {
    if (listed.get(port)?.list === list) listed.delete(port);
  });
  return list;
}

/** Forgets the held search: after a write, so the next view reads what was written. */
export function forgetReleaseList(deps: Partial<Pick<Deps, 'releaseRecords'>>): void {
  if (deps.releaseRecords) listed.delete(deps.releaseRecords);
}

const NO_RELEASE_DATES: ReleaseNeededBy = { byKey: new Map(), records: [], held: new Map(), problem: null };

/**
 * The needed-by point each slice takes from its release: one search for the release issues, or
 * nothing at all where releases are not issues here (`release.deploymentMeaning` is `release`,
 * or none are configured). A reading that fails says so and leaves each slice with its card's.
 */
export async function releaseNeededByOf(
  deps: Pick<Deps, 'releaseRecords' | 'config'>,
): Promise<ReleaseNeededBy> {
  if (!deps.releaseRecords || releaseSettings(deps.config).deploymentMeaning === 'release') {
    return NO_RELEASE_DATES;
  }
  try {
    const list = await listReleasesOnce(deps);
    const read = readReleases(list.releases);
    return { byKey: read.neededBy, records: list.releases, held: read.holding, problem: null };
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return {
      byKey: new Map(),
      records: [],
      held: new Map(),
      problem:
        'The needed-by dates of releases could not be read, so slices are held against the dates on their own cards.',
    };
  }
}

/** The slices a team proved in each whole week of its history: the figures its forecast is made from. Null when Reporting cannot say. */
async function weeklyProvedOf(
  deps: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string,
  reporting: Reporting,
): Promise<number[] | null> {
  try {
    const flow = await reporting.flow(deps as Parameters<Reporting['flow']>[0], team);
    if (flow.flow === null) return null;
    return flow.flow.throughput.teamDone.weeks.filter((n): n is number => n !== null);
  } catch {
    return null;
  }
}

/**
 * Each release's forecast: the slices not yet proved against the pooled weekly proved rate of the
 * teams that own them. One reading of Reporting for each team among them, however many releases
 * there are; each held by Reporting for a few minutes. Nothing is decided here.
 */
export async function forecastReleases(
  deps: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  reporting: Reporting | null,
  releases: ReadonlyArray<{
    record: ReleaseRecord;
    slices: ReadonlyArray<Pick<Slice, 'key' | 'stage' | 'owningTeam'>>;
  }>,
): Promise<Map<string, ReleaseForecastShown>> {
  const made = new Map<string, ReleaseForecastShown>();
  const now = deps.clock.now();
  const teams = [
    ...new Set(
      releases.flatMap(({ slices }) =>
        slices.flatMap((slice) => (!isTeamDone(slice.stage) && slice.owningTeam ? [slice.owningTeam] : [])),
      ),
    ),
  ].sort();
  const weekly: Array<{ team: string; weeks: number[] }> = [];
  const missing: string[] = [];
  if (reporting !== null) {
    for (const team of teams) {
      const weeks = await weeklyProvedOf(deps, team, reporting);
      if (weeks === null) missing.push(team);
      else weekly.push({ team, weeks });
    }
  }
  for (const { record, slices } of releases) {
    if (reporting === null) {
      made.set(
        record.key,
        noForecast(record, slices, 'it comes from Reporting, which is switched off here.', now),
      );
      continue;
    }
    const open = slices.filter((slice) => !isTeamDone(slice.stage));
    const lacking = [
      ...new Set(
        open.flatMap((slice) =>
          slice.owningTeam && missing.includes(slice.owningTeam) ? [slice.owningTeam] : [],
        ),
      ),
    ];
    if (lacking.length > 0) {
      made.set(
        record.key,
        noForecast(
          record,
          slices,
          `Reporting has no history for the ${lacking.join(' and ')} team${lacking.length === 1 ? '' : 's'}, so there is no rate to count against.`,
          now,
        ),
      );
      continue;
    }
    made.set(
      record.key,
      releaseForecast({
        releaseName: record.name,
        neededBy: record.neededBy,
        slices: slices.map((slice) => ({ stage: slice.stage, team: slice.owningTeam ?? null })),
        weekly,
        now,
      }),
    );
  }
  return made;
}

function noForecast(
  record: ReleaseRecord,
  slices: ReadonlyArray<Pick<Slice, 'stage'>>,
  why: string,
  now: Date,
): ReleaseForecastShown {
  const remaining = slices.filter((slice) => !isTeamDone(slice.stage)).length;
  return {
    total: slices.length,
    remaining,
    whose: [],
    unowned: 0,
    provedInWindow: 0,
    weeksOfHistory: 0,
    smallSample: false,
    range: null,
    words: `No forecast: ${why}`,
    against: null,
    question: null,
    ...(record.neededBy !== null && record.neededBy < now.toISOString().slice(0, 10) && remaining > 0
      ? {
          against: {
            state: 'passed' as const,
            words: `needed by ${record.neededBy} for ${record.name}, which has passed`,
          },
        }
      : {}),
  };
}

const unreadNote = (count: number): string =>
  `${count} slice${count === 1 ? '' : 's'} linked to a release ${count === 1 ? 'is' : 'are'} not among the slices read (out of scope, or finished long ago): ${count === 1 ? 'it is' : 'they are'} named and shown with no title or stage.`;

/** The releases page: every release with its slices, and what is out of order, said plainly. */
export async function buildReleaseRecords(
  deps: Pick<Deps, 'releaseRecords' | 'tracker' | 'config' | 'clock'>,
  reporting: Reporting | null = null,
): Promise<ReleaseRecordsResponse | null> {
  const reading = await readReleasesOnce(deps);
  if (reading === null) return null;
  const forecasts = await forecastReleases(
    deps,
    reporting,
    reading.records.map((record) => ({
      record,
      slices: record.sliceKeys.flatMap((key) => {
        const slice = reading.slices.get(key);
        return slice ? [slice] : [];
      }),
    })),
  );
  const releases = reading.records.map((record) => {
    const forecast = forecasts.get(record.key);
    return { ...releaseShown(record, reading), ...(forecast ? { forecast } : {}) };
  });
  const unread = new Set(
    releases.flatMap((release) => release.slices.filter((slice) => !slice.read).map((slice) => slice.key)),
  );
  return {
    drawn: { at: deps.clock.now().toISOString(), from: RELEASE_RECORDS_DRAWN_FROM },
    deploymentMeaning: releaseSettings(deps.config).deploymentMeaning,
    typeSet: reading.typeSet,
    releases,
    said: reading.read.said.map((line) => brief(line, 600)),
    notes: [
      ...reading.notes,
      ...(unread.size > 0 ? [unreadNote(unread.size)] : []),
      // The search leaves out releases done and not changed for 90 days: said, though not counted (counting costs a request).
      ...(reading.omitted ? [reading.omitted] : []),
    ].slice(0, 20),
  };
}
