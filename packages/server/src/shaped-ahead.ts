import type { Deps } from '@rangefinder-dev/compose';
import {
  compareRank,
  MAX_SHAPED_READ,
  readyConditions,
  type ShapedAhead,
  type Slice,
  stageIndex,
  usesShapingSlot,
  workKind,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { readSpecification } from '@rangefinder-dev/specify';
import { shapeForReady } from './shape.js';
import { compareSliceKeys } from './slices.js';

/*
 * The book: shaping far ahead is waste, so a team limits the slices it is preparing.
 *
 * The shaping limit is the number of slices a team has in Shaping and Specifying together: one, to
 * start with, so that one slice is prepared while another is built. They are counted for each team
 * from the slices' stages alone, and a team with more than `board.shapedLimit` is pointed out on the
 * Upstream board and in the walk of the board. A slice in Committed has not been claimed and is not
 * counted; one in Planning or later has been shaped and specified, and is counted by the slice limit.
 *
 * It advises. It is not a gate: no move is asked for a comment because of it, and nothing is
 * refused. With the limit set to null nothing is counted and nothing is read.
 *
 * Beside the count, and only when a caller asks to be told (`onRead`) with Specify on, the notes of
 * at most MAX_SHAPED_READ committed slices are read, first in the order of Committed, so that the
 * replenishment view can say which are already specified. That reading counts for nothing.
 */

const AT_ONCE = 4;
const MAX_NAMED = 20;

export async function shapedAhead(
  deps: Pick<Deps, 'tracker' | 'config'>,
  slices: readonly Slice[],
  options: {
    specify: boolean;
    /** Told what was read of each committed slice, for a view that shows it by slice. */
    onRead?: (
      slice: Slice,
      state: { shaping: 'ready' | 'not-ready' | 'no-specification'; why?: string },
    ) => void;
  },
): Promise<ShapedAhead> {
  const limit = deps.config.board.shapedLimit ?? null;
  if (limit === null) return { limit: null, teams: [], notLookedAt: 0 };
  // Only slices: a spike or enabling work is not held to the ready conditions and is never "shaped".
  const own = slices.filter((slice) => workKind(slice) === 'slice');
  const counted = own.filter((slice) => usesShapingSlot(slice.stage));
  let notLookedAt = 0;
  if (options.specify && options.onRead) {
    const before = own
      .filter((slice) => slice.stage === 'committed')
      .sort((a, b) => compareRank(a.rank, b.rank) || compareSliceKeys(a.key, b.key));
    const looked = before.slice(0, MAX_SHAPED_READ);
    let read = 0;
    try {
      for (let i = 0; i < looked.length; i += AT_ONCE) {
        const batch = looked.slice(i, i + AT_ONCE);
        await Promise.all(
          batch.map(async (slice) => {
            const kept = await readSpecification(deps.tracker, slice.key);
            if (kept.state !== 'kept') {
              options.onRead?.(slice, { shaping: 'no-specification' });
              return;
            }
            const shape = await shapeForReady(deps, slice.key);
            const unmet = readyConditions(kept.spec, shape).find((condition) => !condition.met);
            options.onRead?.(
              slice,
              unmet ? { shaping: 'not-ready', why: unmet.reason } : { shaping: 'ready' },
            );
          }),
        );
        read += batch.length;
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
    }
    notLookedAt = before.length - read;
  }
  const byTeam = new Map<string | null, Slice[]>();
  for (const slice of counted) {
    byTeam.set(slice.owningTeam, [...(byTeam.get(slice.owningTeam) ?? []), slice]);
  }
  const teams = [...byTeam]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en')))
    .slice(0, 200)
    .map(([team, held]) => ({
      team,
      count: held.length,
      // Furthest along first: the slice nearest to leaving Specifying is the one to finish.
      keys: held
        .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key))
        .slice(0, MAX_NAMED)
        .map((slice) => slice.key),
      over: held.length > limit,
    }));
  return { limit, teams, notLookedAt };
}

/** For the walk: only the teams over the limit, and nothing at all when none is. */
export function shapedOver(all: ShapedAhead): ShapedAhead | undefined {
  const teams = all.teams.filter((one) => one.over);
  return teams.length > 0 ? { ...all, teams } : undefined;
}
