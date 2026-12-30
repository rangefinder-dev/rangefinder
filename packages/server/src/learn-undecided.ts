import type { Deps } from '@rangefinder-dev/compose';
import {
  type BoardLearn,
  type ExpectationLine,
  type ReleasedNotDecided,
  releasedNotDecided,
  type Slice,
  stageIndex,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { learnNotesOnce, readDecisionNote, readExpectationNote, today } from './learn.js';
import { inBatches } from './slices.js';

/*
 * Released and not decided. Work that is released and never looked at again is the commonest
 * waste, so it is counted: per team, the slices in Released with no Learn decision, split by
 * whether their review date is still to come, is today or past, or was never written. It is a
 * count of the team's system and names nobody. Nothing here writes anything.
 */

/** How far back released slices are asked for: long enough that one never looked at stays in view. */
export const LEARN_RELEASED_DAYS = 180;
/** How many released slices' notes one answer reads, the longest released first. */
export const MAX_LEARN_READ = 60;
const AT_ONCE = 4;

type UndecidedDeps = Pick<Deps, 'tracker' | 'clock' | 'config'>;

/** One reading of the released slices and their Learn notes. */
export interface ReleasedReading {
  read: ReleasedLearn[];
  notRead: number;
}

export interface ReleasedLearn {
  slice: Slice;
  reviewOn: string | null;
  /** What it is expected to show: empty where no expectation is written. */
  lines: ExpectationLine[];
  /** When the expectation was last written. Null where there is none. */
  writtenAt: string | null;
  /**
   * The name the expectation was written under. Used only to give a person their own reminders:
   * it is in no answer that lists many slices.
   */
  writtenBy: string | null;
  decided: boolean;
  /** True where a note is there and could not be read: what it holds is not known. */
  unreadable: boolean;
}

/**
 * The slices in Released that were released within the window, each with what its Learn notes say. At most MAX_LEARN_READ are read; the rest are counted.
 */
export async function readReleasedLearn(
  deps: UndecidedDeps,
  team: string | null,
  /** Also the slices from in testing onward that are not yet released: where a review date is first written. */
  options: { nearRelease?: boolean } = {},
): Promise<{ read: ReleasedLearn[]; notRead: number }> {
  const found = await deps.tracker.listSlices({
    ...(team === null ? {} : { owningTeam: team }),
    released: { withinDays: LEARN_RELEASED_DAYS },
  });
  const wanted = found.slices
    .filter(
      (slice) =>
        slice.stage === 'released' ||
        (options.nearRelease === true &&
          slice.stage !== 'closed' &&
          stageIndex(slice.stage) >= stageIndex('in-testing')),
    )
    // The longest untouched first: it is the old ones that were never looked at.
    .sort((a, b) => ((a.updatedAt ?? '') < (b.updatedAt ?? '') ? -1 : 1));
  const looked = wanted.slice(0, MAX_LEARN_READ);
  // One reading of each ticket's comments serves both kinds of note.
  const notes = { tracker: learnNotesOnce(deps.tracker) };
  const read = await inBatches(looked, AT_ONCE, async (slice): Promise<ReleasedLearn> => {
    try {
      const [expected, decided] = await Promise.all([
        readExpectationNote(notes, slice.key),
        readDecisionNote(notes, slice.key),
      ]);
      return {
        slice,
        reviewOn: expected.note?.reviewOn ?? null,
        lines: expected.note?.lines ?? [],
        writtenAt: expected.note?.at ?? null,
        writtenBy: expected.note?.by ?? null,
        decided: decided.note !== null,
        unreadable: expected.problem !== null || decided.problem !== null,
      };
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      return {
        slice,
        reviewOn: null,
        lines: [],
        writtenAt: null,
        writtenBy: null,
        decided: false,
        unreadable: true,
      };
    }
  });
  return { read, notRead: wanted.length - looked.length };
}

function notesOf(read: readonly ReleasedLearn[], notRead: number): string[] {
  const notes: string[] = [];
  const unreadable = read.filter((one) => one.unreadable).length;
  if (unreadable > 0) {
    notes.push(
      `The Learn notes of ${unreadable} released slice${unreadable === 1 ? '' : 's'} could not be read, so ${unreadable === 1 ? 'it is' : 'they are'} left out of these counts: what ${unreadable === 1 ? 'it holds' : 'they hold'} is not known.`,
    );
  }
  if (notRead > 0) {
    notes.push(
      `Only the ${read.length} slices released longest had their notes read: ${notRead} more ${notRead === 1 ? 'was' : 'were'} not, so the counts may be short.`,
    );
  }
  return notes;
}

function counted(deps: UndecidedDeps, read: readonly ReleasedLearn[]) {
  return releasedNotDecided(
    read
      .filter((one) => !one.unreadable && one.slice.stage === 'released')
      .map((one) => ({
        key: one.slice.key,
        title: one.slice.title,
        team: one.slice.owningTeam ?? null,
        reviewOn: one.reviewOn,
        decided: one.decided,
      })),
    today(deps),
  );
}

/** Released and not decided for one team, or for all with each team apart. */
export async function releasedNotDecidedFor(
  deps: UndecidedDeps,
  team: string | null,
  /** A reading made already for the same answer: nothing is then read again. */
  reading?: ReleasedReading,
): Promise<ReleasedNotDecided> {
  const { read, notRead } = reading ?? (await readReleasedLearn(deps, team));
  const { teams, passed } = counted(deps, read);
  return {
    team,
    generatedAt: deps.clock.now().toISOString(),
    teams,
    passed: passed.slice(0, 20),
    more: Math.max(0, passed.length - 20),
    notRead,
    notes: [
      `Counted from the slices in Released that were released in the last ${LEARN_RELEASED_DAYS} days. A review date of today counts as passed.`,
      ...notesOf(read, notRead),
    ].slice(0, 10),
  };
}

/** For the walk of the board: those past their review date, oldest first, and the counts for the team shown. */
export async function boardLearn(
  deps: UndecidedDeps,
  team: string | null,
  reading?: ReleasedReading,
): Promise<BoardLearn> {
  const { read, notRead } = reading ?? (await readReleasedLearn(deps, team));
  const { teams, passed } = counted(deps, read);
  const sum = (field: 'notReached' | 'passed' | 'noDate') => teams.reduce((all, one) => all + one[field], 0);
  return {
    passed: passed.slice(0, 10),
    more: Math.max(0, passed.length - 10),
    counts: { notReached: sum('notReached'), passed: sum('passed'), noDate: sum('noDate') },
    notRead,
  };
}
