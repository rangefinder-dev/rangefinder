import type { Deps } from '@rangefinder-dev/compose';
import { releaseSettings } from '@rangefinder-dev/compose';
import {
  brief,
  isTeamDone,
  RELEASE_RECORDS_DRAWN_FROM,
  type ReleaseRecord,
  type ReleaseRecordShown,
  type ReleaseRecordsResponse,
  type ReleaseSliceLine,
  readReleases,
  type Slice,
} from '@rangefinder-dev/core';

/** What a release read from the tracker comes to, before it is drawn: shared by every view of releases. */
export interface ReleasesReading {
  records: ReleaseRecord[];
  /** What cannot be read, in plain sentences. */
  notes: string[];
  slices: Map<string, Slice>;
  read: ReturnType<typeof readReleases>;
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
    deps.releaseRecords.list(),
    deps.tracker.listSlices({ released: { withinDays: deps.config.board.releasedWithinDays } }),
  ]);
  const notes = list.notes.map((note) => brief(note, 600));
  return {
    records: list.releases,
    notes,
    slices: new Map(slices.slices.map((slice) => [slice.key, slice])),
    read: readReleases(list.releases),
    typeSet: !list.notes.some((note) => note.startsWith(NO_TYPE_NOTE)),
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

const unreadNote = (count: number): string =>
  `${count} slice${count === 1 ? '' : 's'} linked to a release ${count === 1 ? 'is' : 'are'} not among the slices read (out of scope, or finished long ago): ${count === 1 ? 'it is' : 'they are'} named and shown with no title or stage.`;

/** The releases page: every release with its slices, and what is out of order, said plainly. */
export async function buildReleaseRecords(
  deps: Pick<Deps, 'releaseRecords' | 'tracker' | 'config' | 'clock'>,
): Promise<ReleaseRecordsResponse | null> {
  const reading = await readReleasesOnce(deps);
  if (reading === null) return null;
  const releases = reading.records.map((record) => releaseShown(record, reading));
  const unread = new Set(
    releases.flatMap((release) => release.slices.filter((slice) => !slice.read).map((slice) => slice.key)),
  );
  return {
    drawn: { at: deps.clock.now().toISOString(), from: RELEASE_RECORDS_DRAWN_FROM },
    deploymentMeaning: releaseSettings(deps.config).deploymentMeaning,
    typeSet: reading.typeSet,
    releases,
    said: reading.read.said.map((line) => brief(line, 600)),
    notes: [...reading.notes, ...(unread.size > 0 ? [unreadNote(unread.size)] : [])].slice(0, 20),
  };
}
