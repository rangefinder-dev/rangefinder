import type { Deps } from '@rangefinder-dev/compose';
import {
  MAX_SHAPED_READ,
  readyConditions,
  type ShapedAhead,
  type Slice,
  stageIndex,
  workKind,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { readSpecification } from '@rangefinder-dev/specify';
import { shapeForReady } from './shape.js';
import { compareSliceKeys } from './slices.js';

/*
 * The book: shaping far ahead is waste, so no more than two slices shaped and not started.
 *
 * A slice is shaped and not started when it has not reached In build and either sits in Planning
 * or, before Planning, meets every ready condition (it is shaped and specified). They are counted
 * for each team, and a team with more than `board.shapedLimit` is pointed out on the Upstream
 * board and in the walk of the board.
 *
 * It advises. It is not a gate: no move is asked for a comment because of it, and nothing is
 * refused. With the limit set to null nothing is counted and nothing is read.
 */

const AT_ONCE = 4;
const MAX_NAMED = 20;

/**
 * Counted from the slices given (the slices in flight of the team shown, or of every team).
 * Slices in Planning are counted without reading anything. With `specify` (the module is on), the
 * notes of at most MAX_SHAPED_READ slices before Ready are read, nearest to Ready first; the
 * rest are counted in `notLookedAt`. A tracker that fails part way costs the rest of this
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
  const counted = own.filter((slice) => slice.stage === 'planning');
  const before = options.specify
    ? own
        // Before Planning: not started, or claimed and still being specified.
        .filter((slice) => stageIndex(slice.stage) < stageIndex('planning'))
        .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key))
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
      // Nearest to build first: those are the ones to start.
      keys: held
        .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key))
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
