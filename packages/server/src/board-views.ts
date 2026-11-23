import type { Deps } from '@rangefinder-dev/compose';
import {
  type BoardBlocker,
  type BoardCard,
  type BoardColumn,
  type BoardColumnsResponse,
  MAX_CARD_BLOCKERS,
  type Slice,
  STAGES,
  type Stage,
  sliceProgress,
  stageIndex,
  type Task,
} from '@rangefinder-dev/core';
import { compareSliceKeys, type FlightData, readFlight } from './slices.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Backlog has not started, and the others are done for the team: nothing there can be stuck. */
const NEVER_STUCK: readonly Stage[] = ['backlog', 'ready-for-release', 'in-release-testing', 'released'];
/** Released slices are not in the tracker's list of work in flight, so there is no column for them. */
const COLUMN_STAGES = STAGES.filter((stage) => stage !== 'released');

/**
 * What is in the way of a slice: its own blockers first, then its tasks', the task nearest to done
 * first, then by key so the order never depends on the tracker's. A few are listed; all are counted.
 */
export function blockersOf(
  slice: Slice,
  tasks: readonly Task[],
): { blockers: BoardBlocker[]; blockerCount: number } {
  const blockers: BoardBlocker[] = [];
  let blockerCount = 0;
  const add = (on: string, from: Slice['blockers'] | undefined): void => {
    for (const blocker of from ?? []) {
      blockerCount += 1;
      if (blockers.length < MAX_CARD_BLOCKERS) blockers.push({ on, key: blocker.key, title: blocker.title });
    }
  };
  add(slice.key, slice.blockers);
  const ordered = [...tasks].sort(
    (a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key),
  );
  for (const task of ordered) add(task.key, task.blockers);
  return { blockers, blockerCount };
}

/**
 * Whole days since the last recorded change, rounded down, when that is the threshold or more: the
 * same rule the morning summary uses for "stuck", so the two never disagree about one slice.
 */
export function staleDays(slice: Slice, nowMs: number, staleAfterDays: number): number | null {
  if (NEVER_STUCK.includes(slice.stage) || slice.updatedAt === null) return null;
  const updatedMs = Date.parse(slice.updatedAt);
  // A time that cannot be read is not evidence of anything.
  if (Number.isNaN(updatedMs)) return null;
  const days = Math.floor(Math.max(0, nowMs - updatedMs) / DAY_MS);
  return days >= staleAfterDays ? days : null;
}

export const featureOf = (slice: Slice, flight: FlightData) =>
  (slice.featureKey && flight.featureByKey.get(slice.featureKey)) || null;

/**
 * The board to look across, for one team or for all when `team` is null. Read-only: it shows where
 * the work is and what is in its way, and moves nothing. As large as the tracker's own limits allow.
 */
export async function buildBoardColumns(
  { tracker, config, clock }: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
): Promise<BoardColumnsResponse> {
  const flight = await readFlight({ tracker }, team);
  const now = clock.now();
  const { limits, staleAfterDays, countBy } = config.board;

  const counted: readonly { stage: Stage }[] = countBy === 'task' ? flight.tasks : flight.slices;
  const counts = new Map<Stage, number>();
  for (const item of counted) counts.set(item.stage, (counts.get(item.stage) ?? 0) + 1);
  const columns: BoardColumn[] = COLUMN_STAGES.map((stage) => {
    const count = counts.get(stage) ?? 0;
    // Only the columns a team works in can be limited; backlog, "ready for release" and "in release
    // testing" never are.
    const limit = (limits as Partial<Record<Stage, number | null>>)[stage] ?? null;
    const state = limit === null || count < limit ? 'under' : count === limit ? 'at' : 'over';
    return { stage, count, limit, state };
  });

  const cards: BoardCard[] = flight.slices
    .filter((slice) => slice.stage !== 'released')
    .map((slice) => {
      const tasks = flight.tasksBySlice.get(slice.key) ?? [];
      return {
        key: slice.key,
        title: slice.title,
        stage: slice.stage,
        url: slice.url,
        featureKey: slice.featureKey,
        feature: featureOf(slice, flight),
        progress: sliceProgress(tasks),
        ...blockersOf(slice, tasks),
        staleDays: staleDays(slice, now.getTime(), staleAfterDays),
      };
    });
  cards.sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage) || compareSliceKeys(a.key, b.key));

  return { asOf: now.toISOString(), countBy, staleAfterDays, columns, cards, problems: flight.problems };
}
