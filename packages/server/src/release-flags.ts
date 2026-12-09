import type { Deps } from '@rangefinder-dev/compose';
import {
  type FlagStep,
  flagStageMismatch,
  flagState,
  offersReleased,
  offersReleasedByRelease,
  releaseFlagStageMismatch,
  type Stage,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { releaseNeededByOf } from './release-records.js';

/** The most release flags read for one page: each is a read of a release's own issue. */
export const MAX_RELEASE_FLAG_READS = 30;

/** Which release holds a slice and where that release's flag stands: what a slice's stage is held against. */
export interface HeldBy {
  key: string;
  name: string;
  state: FlagStep | null;
}

export interface FlagView {
  /**
   * The release that holds this slice, where exactly one does and its flag was read. A slice in
   * two releases is held by neither (nothing says which flag releases it); one in none is held
   * by none, and is held against its own flag as before.
   */
  heldBy(sliceKey: string): HeldBy | null;
  /** Where a release's flag stands: undefined where it was not read, null where nothing is recorded. */
  releaseState(releaseKey: string): FlagStep | null | undefined;
  /** Whether the slice is in a release at all, so its own flag does not decide its stage. */
  inRelease(sliceKey: string): boolean;
  /** What could not be read, in plain words. */
  problems: string[];
}

const NO_VIEW: FlagView = {
  heldBy: () => null,
  releaseState: () => undefined,
  inRelease: () => false,
  problems: [],
};

/**
 * Where the release flags stand, for the slices asked about: the releases that hold them, read
 * once, and the flag of each of those releases, one read apiece up to MAX_RELEASE_FLAG_READS.
 * Nothing at all is read where a fix version still means a release, where there is no release
 * issue type, or where no release has a flag record to read: the slice's own flag decides, as it
 * always did. A reading that fails says so and leaves the slice held against its own flag.
 */
export async function readFlagView(
  deps: Pick<Deps, 'releaseRecords' | 'releaseFlags' | 'config'>,
  sliceKeys: readonly string[],
): Promise<FlagView> {
  if (!deps.releaseFlags) return NO_VIEW;
  const releases = await releaseNeededByOf(deps);
  const problems = releases.problem === null ? [] : [releases.problem];
  if (releases.records.length === 0) return { ...NO_VIEW, problems };
  const asked = new Set(sliceKeys);
  const wanted = new Set<string>();
  for (const key of asked) {
    const held = releases.held.get(key) ?? [];
    for (const releaseKey of held) wanted.add(releaseKey);
  }
  const keys = [...wanted].sort().slice(0, MAX_RELEASE_FLAG_READS);
  if (wanted.size > keys.length) {
    problems.push(
      `The flags of ${wanted.size - keys.length} releases were not read, so their slices are held against their own flags.`,
    );
  }
  const states = new Map<string, FlagStep | null>();
  for (const key of keys) {
    try {
      const reading = await deps.releaseFlags.read(key);
      if (reading.unreadable === true) {
        problems.push(
          `The record of the flag of release ${key} could not be read, so where it stands is not known and its slices are not checked against it.`,
        );
        states.set(key, null);
      } else {
        states.set(key, flagState(reading.steps));
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      problems.push(
        `The flag of release ${key} could not be read, so its slices are not checked against it.`,
      );
      states.set(key, null);
    }
  }
  const names = new Map(releases.records.map((record) => [record.key, record.name]));
  return {
    heldBy(sliceKey) {
      const held = releases.held.get(sliceKey) ?? [];
      const key = held.length === 1 ? held[0] : undefined;
      if (key === undefined || !states.has(key)) return null;
      return { key, name: names.get(key) ?? key, state: states.get(key) ?? null };
    },
    releaseState: (releaseKey) => states.get(releaseKey),
    inRelease: (sliceKey) => (releases.held.get(sliceKey) ?? []).length > 0,
    problems,
  };
}

/** What a slice's stage is checked against: its release's flag where one holds it, otherwise its own. */
export function stageAgainstFlag(
  view: FlagView,
  sliceKey: string,
  stage: Stage,
  own: Pick<FlagStep, 'rung'> | null,
): { mismatch: string | null; offerReleased: boolean; heldBy: HeldBy | null } {
  const heldBy = view.heldBy(sliceKey);
  // In a release, its own flag says nothing of whether customers have it. In two, nothing says which.
  if (heldBy === null && view.inRelease(sliceKey)) {
    return { mismatch: null, offerReleased: false, heldBy: null };
  }
  if (heldBy === null) {
    return { mismatch: flagStageMismatch(stage, own), offerReleased: offersReleased(stage, own), heldBy };
  }
  return {
    mismatch: releaseFlagStageMismatch(stage, heldBy.state, heldBy.name),
    offerReleased: offersReleasedByRelease(stage, heldBy.state),
    heldBy,
  };
}

/** Where the flag a slice is held against stands: its release's where one holds it, otherwise its own. Null: nothing is known. */
export function rungHeldAgainst(
  view: FlagView,
  sliceKey: string,
  own: Pick<FlagStep, 'rung'> | null,
): FlagStep['rung'] | null {
  const heldBy = view.heldBy(sliceKey);
  if (heldBy !== null) return heldBy.state?.rung ?? null;
  return view.inRelease(sliceKey) ? null : (own?.rung ?? null);
}
