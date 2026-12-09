import type { Deps } from '@rangefinder-dev/compose';
import {
  compareRank,
  MAX_SHAPED_READ,
  readyConditions,
  type ShapedAhead,
  type Slice,
  workKind,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { readSpecification } from '@rangefinder-dev/specify';
import { shapeForReady } from './shape.js';
import { compareSliceKeys } from './slices.js';

/*
 * The book: shaping far ahead is waste, so no more than two slices shaped and not started.
 *
 * Shaping runs beside the upstream columns, one slice ahead of the team. A slice is shaped and not
 * started when it is Committed (not yet claimed by a team) and meets every ready condition: it is
 * shaped and specified. They are counted for each team, and a team with more than
 * `board.shapedLimit` is pointed out on the Upstream board and in the walk of the board.
 *
 * A claimed slice is never counted: it has started. An open question for the owner: should a
 * claimed slice still in Specifying that meets every ready condition count too? It does not now
 * (docs/shape.md). Meeting the ready conditions needs the Specify module's notes, so with Specify
 * off nothing is known to be shaped and nothing is counted.
 *
 * It advises. It is not a gate: no move is asked for a comment because of it, and nothing is
 * refused. With the limit set to null nothing is counted and nothing is read.
 */

const AT_ONCE = 4;
const MAX_NAMED = 20;

/**
 * Counted from the slices given (the slices in flight of the team shown, or of every team). With
 * `specify` (the module is on), the notes of at most MAX_SHAPED_READ committed slices are read,
 * first in the order of Committed first; the rest are counted in `notLookedAt`. Without it
 * nothing is read and nothing is counted. A tracker that fails part way costs the rest of this
 * reading, never the board.
 */
export async function shapedAhead(
  deps: Pick<Deps, 'tracker' | 'config'>,
  slices: readonly Slice[],
  options: {
    specify: boolean;
    /** Told what was read of each slice before Planning, for a view that shows it by slice. */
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
  const counted: Slice[] = [];
  const before = options.specify
    ? own
        // Committed only: a claimed slice has started, wherever it is in Specifying.
        .filter((slice) => slice.stage === 'committed')
        .sort((a, b) => compareRank(a.rank, b.rank) || compareSliceKeys(a.key, b.key))
    : [];
  const looked = before.slice(0, MAX_SHAPED_READ);
  let read = 0;
  try {
    for (let i = 0; i < looked.length; i += AT_ONCE) {
      const batch = looked.slice(i, i + AT_ONCE);
      const ready = await Promise.all(
        batch.map(async (slice) => {
          const kept = await readSpecification(deps.tracker, slice.key);
          if (kept.state !== 'kept') {
            options.onRead?.(slice, { shaping: 'no-specification' });
            return false;
          }
          const shape = await shapeForReady(deps, slice.key);
          const conditions = readyConditions(kept.spec, shape);
          const unmet = conditions.find((condition) => !condition.met);
          options.onRead?.(slice, unmet ? { shaping: 'not-ready', why: unmet.reason } : { shaping: 'ready' });
          return conditions.every((condition) => condition.met);
        }),
      );
      batch.forEach((slice, index) => {
        read += 1;
        if (ready[index]) counted.push(slice);
      });
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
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
      // In the order of Committed: the first is the next to be claimed.
      keys: held
        .sort((a, b) => compareRank(a.rank, b.rank) || compareSliceKeys(a.key, b.key))
        .slice(0, MAX_NAMED)
        .map((slice) => slice.key),
      over: held.length > limit,
    }));
  return { limit, teams, notLookedAt: before.length - read };
}

/** For the walk: only the teams over the limit, and nothing at all when none is. */
export function shapedOver(all: ShapedAhead): ShapedAhead | undefined {
  const teams = all.teams.filter((one) => one.over);
  return teams.length > 0 ? { ...all, teams } : undefined;
}
