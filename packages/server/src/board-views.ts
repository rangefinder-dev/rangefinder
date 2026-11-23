import type { Deps } from '@rangefinder-dev/compose';
import {
  type BoardBlocker,
  type BoardCard,
  type BoardColumn,
  type BoardColumnsResponse,
  type BoardDefect,
  type BoardTask,
  type Defect,
  MAX_BOARD_DEFECTS,
  MAX_BOARD_TASKS,
  MAX_CARD_BLOCKERS,
  MAX_CARD_TASKS,
  type Slice,
  STAGES,
  type Stage,
  sliceProgress,
  stageIndex,
  type Task,
  type TrackerProblem,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { compareSliceKeys, type FlightData, readFlight, uniqueProblems } from './slices.js';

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
 * A slice's tasks for its card, by key, from the tasks already read for its progress: no more is
 * asked of the tracker. Bounded, so one slice with hundreds of tasks cannot swell the answer, and by
 * `room`, what the whole answer may still list.
 */
function tasksOf(tasks: readonly Task[], room: number): { tasks: BoardTask[]; tasksMore: number } {
  const ordered = [...tasks].sort((a, b) => compareSliceKeys(a.key, b.key));
  const listed = ordered.slice(0, Math.max(0, Math.min(MAX_CARD_TASKS, room))).map((task) => {
    const blockers = task.blockers ?? [];
    return {
      key: task.key,
      title: task.title,
      stage: task.stage,
      repo: task.repo,
      url: task.url,
      blockers: blockers
        .slice(0, MAX_CARD_BLOCKERS)
        .map((blocker) => ({ on: task.key, key: blocker.key, title: blocker.title })),
      blockerCount: blockers.length,
    };
  });
  return { tasks: listed, tasksMore: ordered.length - listed.length };
}

/**
 * Whole days since the last recorded change, rounded down, when that is the threshold or more: the
 * same rule the morning summary uses for "stuck", so the two never disagree about one slice.
 */
export function staleDays(
  slice: Pick<Slice, 'stage' | 'updatedAt'>,
  nowMs: number,
  staleAfterDays: number,
): number | null {
  if (NEVER_STUCK.includes(slice.stage) || slice.updatedAt === null) return null;
  const updatedMs = Date.parse(slice.updatedAt);
  // A time that cannot be read is not evidence of anything.
  if (Number.isNaN(updatedMs)) return null;
  const days = Math.floor(Math.max(0, nowMs - updatedMs) / DAY_MS);
  return days >= staleAfterDays ? days : null;
}

export const featureOf = (slice: Slice, flight: FlightData) =>
  (slice.featureKey && flight.featureByKey.get(slice.featureKey)) || null;

/** The Team board's own stages and backlog: a defect anywhere past them is the release owner's. */
const onTeamBoard = (stage: Stage): boolean => stageIndex(stage) <= stageIndex('ready-for-release');
const MAX_CAUSE = 300;

/**
 * The defects for the Team board: none from a tracker that reads none. Their failing to be read
 * costs the board its defects and nothing else, and the board says so: a board that silently showed
 * no defects would be the vanishing the rows are there to prevent.
 */
async function readDefects(
  tracker: Deps['tracker'],
  team: string | null,
): Promise<{ defects: Defect[]; problems: TrackerProblem[] }> {
  if (!tracker.listDefects) return { defects: [], problems: [] };
  try {
    const list = await tracker.listDefects(team === null ? {} : { owningTeam: team });
    return { defects: list.defects.filter((defect) => onTeamBoard(defect.stage)), problems: list.problems };
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    // The adapter's own short cause, which holds no secret; on one line and cut.
    const cause =
      error.cause instanceof Error ? error.cause.message.replace(/\s+/g, ' ').slice(0, MAX_CAUSE) : '';
    return {
      defects: [],
      problems: [
        {
          code: 'defects_unavailable',
          message: `The defects could not be read, so the board is shown without them${cause ? `: ${cause}` : ''}. The slices and tasks are whole.`,
        },
      ],
    };
  }
}

const updatedMs = (defect: Defect): number => {
  const at = defect.updatedAt === null ? Number.NaN : Date.parse(defect.updatedAt);
  return Number.isNaN(at) ? 0 : at;
};

/**
 * The board to look across, for one team or for all when `team` is null. Read-only: it shows where
 * the work is and what is in its way, and moves nothing. As large as the tracker's own limits allow.
 */
export async function buildBoardColumns(
  { tracker, config, clock }: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
): Promise<BoardColumnsResponse> {
  const flight = await readFlight({ tracker }, team);
  const read = await readDefects(tracker, team);
  const now = clock.now();
  const { limits, staleAfterDays, countBy } = config.board;

  const counted: readonly { stage: Stage }[] = countBy === 'task' ? flight.tasks : flight.slices;
  const counts = new Map<Stage, number>();
  for (const item of counted) counts.set(item.stage, (counts.get(item.stage) ?? 0) + 1);
  // A defect is work in the column like any other, so it counts against the limit: once, at its own
  // stage, whatever else the limit counts. Every defect on the board counts, listed below or not.
  const defectCounts = new Map<Stage, number>();
  for (const defect of read.defects)
    defectCounts.set(defect.stage, (defectCounts.get(defect.stage) ?? 0) + 1);
  const columns: BoardColumn[] = COLUMN_STAGES.map((stage) => {
    const defects = defectCounts.get(stage) ?? 0;
    const count = (counts.get(stage) ?? 0) + defects;
    // Only the columns a team works in can be limited; backlog, "ready for release" and "in release
    // testing" never are.
    const limit = (limits as Partial<Record<Stage, number | null>>)[stage] ?? null;
    const state = limit === null || count < limit ? 'under' : count === limit ? 'at' : 'over';
    return { stage, count, defects, limit, state };
  });

  // The whole answer is bounded, not only each card: the slices nearest to done list their tasks
  // first, then by key, and a slice the bound reaches has the rest of its tasks counted, not listed.
  const nearestDoneFirst = flight.slices
    .filter((slice) => slice.stage !== 'released')
    .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key));
  let room = MAX_BOARD_TASKS;
  const leftOut = { tasks: 0, slices: 0 };
  const cards: BoardCard[] = nearestDoneFirst.map((slice) => {
    const tasks = flight.tasksBySlice.get(slice.key) ?? [];
    const listed = tasksOf(tasks, room);
    const cut = Math.min(MAX_CARD_TASKS, tasks.length) - listed.tasks.length;
    if (cut > 0) {
      leftOut.tasks += cut;
      leftOut.slices += 1;
    }
    room -= listed.tasks.length;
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
      ...listed,
    };
  });
  cards.sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage) || compareSliceKeys(a.key, b.key));

  // Urgent first, so that a cut never loses what is to be fixed first; then the latest touched.
  const ordered = [...read.defects].sort(
    (a, b) =>
      Number(b.urgent) - Number(a.urgent) || updatedMs(b) - updatedMs(a) || compareSliceKeys(a.key, b.key),
  );
  const defects: BoardDefect[] = ordered.slice(0, MAX_BOARD_DEFECTS).map((defect) => {
    const blockers = defect.blockers ?? [];
    return {
      key: defect.key,
      title: defect.title,
      stage: defect.stage,
      url: defect.url,
      priority: defect.priority,
      urgent: defect.urgent,
      owningTeam: defect.owningTeam,
      featureKey: defect.featureKey,
      blockers: blockers
        .slice(0, MAX_CARD_BLOCKERS)
        .map((blocker) => ({ on: defect.key, key: blocker.key, title: blocker.title })),
      blockerCount: blockers.length,
      staleDays: staleDays(defect, now.getTime(), staleAfterDays),
    };
  });

  const problems = uniqueProblems([...flight.problems, ...read.problems]);
  if (ordered.length > defects.length) {
    const more = ordered.length - defects.length;
    problems.push({
      code: 'too_many_defects',
      message: `Only ${MAX_BOARD_DEFECTS} defects are listed on the board, urgent first: ${more.toLocaleString('en')} more ${more === 1 ? 'is' : 'are'} counted but not listed.`,
    });
  }
  if (leftOut.tasks > 0) {
    const count = (n: number, noun: string) => `${n.toLocaleString('en')} ${noun}${n === 1 ? '' : 's'}`;
    problems.push({
      code: 'too_many_tasks',
      message: `Only ${MAX_BOARD_TASKS.toLocaleString('en')} tasks are listed on the board, for the slices nearest to done first: ${count(leftOut.tasks, 'task')} of ${count(leftOut.slices, 'slice')} are counted but not listed.`,
    });
  }

  return { asOf: now.toISOString(), countBy, staleAfterDays, columns, cards, defects, problems };
}
