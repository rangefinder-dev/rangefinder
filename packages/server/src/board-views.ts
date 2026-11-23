import type { Deps } from '@rangefinder-dev/compose';
import {
  type BoardBlocker,
  type BoardCard,
  type BoardColumn,
  type BoardColumnsResponse,
  type BoardTask,
  MAX_BOARD_TASKS,
  MAX_CARD_BLOCKERS,
  MAX_CARD_TASKS,
  MAX_FLAG_DESCRIPTION,
  type ReleasePlan,
  type ReleaseResponse,
  type ReleaseSlice,
  type Slice,
  STAGES,
  type Stage,
  sliceProgress,
  stageIndex,
  type Task,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { storedPlan } from './plan-page.js';
import { compareSliceKeys, type FlightData, inBatches, readFlight } from './slices.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Backlog has not started, and the others are done for the team: nothing there can be stuck. */
const NEVER_STUCK: readonly Stage[] = ['backlog', 'ready-for-release', 'in-release-testing', 'released'];
/** Released slices are not in the tracker's list of work in flight, so there is no column for them. */
const COLUMN_STAGES = STAGES.filter((stage) => stage !== 'released');

/** Nearest to release first: the order the release view is read in, and the order plans are read in. */
const RELEASE_STAGES = ['in-release-testing', 'ready-for-release', 'in-testing', 'handover'] as const;
type ReleaseStage = (typeof RELEASE_STAGES)[number];
const isReleaseStage = (stage: Stage): stage is ReleaseStage =>
  (RELEASE_STAGES as readonly Stage[]).includes(stage);

/** Reading a plan is one tracker read per slice. Past this many the view says the rest were not read. */
export const MAX_PLAN_READS = 30;
const PLAN_READS_AT_ONCE = 4;

/**
 * What is in the way of a slice: its own blockers first, then its tasks', the task nearest to done
 * first, then by key so the order never depends on the tracker's. A few are listed; all are counted.
 */
function blockersOf(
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
function staleDays(slice: Slice, nowMs: number, staleAfterDays: number): number | null {
  if (NEVER_STUCK.includes(slice.stage) || slice.updatedAt === null) return null;
  const updatedMs = Date.parse(slice.updatedAt);
  // A time that cannot be read is not evidence of anything.
  if (Number.isNaN(updatedMs)) return null;
  const days = Math.floor(Math.max(0, nowMs - updatedMs) / DAY_MS);
  return days >= staleAfterDays ? days : null;
}

const featureOf = (slice: Slice, flight: FlightData) =>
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

  const problems = [...flight.problems];
  if (leftOut.tasks > 0) {
    const count = (n: number, noun: string) => `${n.toLocaleString('en')} ${noun}${n === 1 ? '' : 's'}`;
    problems.push({
      code: 'too_many_tasks',
      message: `Only ${MAX_BOARD_TASKS.toLocaleString('en')} tasks are listed on the board, for the slices nearest to done first: ${count(leftOut.tasks, 'task')} of ${count(leftOut.slices, 'slice')} are counted but not listed.`,
    });
  }

  return { asOf: now.toISOString(), countBy, staleAfterDays, columns, cards, problems };
}

/** What the plan kept on one slice says about releasing it. Never rejects: a failed read is an answer. */
async function releasePlan(
  deps: Pick<Deps, 'tracker'>,
  sliceKey: string,
  outage: { seen: boolean },
): Promise<ReleasePlan> {
  // Once the tracker has stopped answering, the rest are not asked: thirty timeouts one after
  // another would keep the page waiting minutes for detail it is not going to get.
  if (outage.seen) return { state: 'unreadable' };
  try {
    const stored = await storedPlan(deps, { key: sliceKey });
    if (!stored) return { state: 'none' };
    const { flag, tasks } = stored.plan;
    return {
      state: 'kept',
      flag: flag ? { name: flag.name, description: cut(flag.description, MAX_FLAG_DESCRIPTION) } : null,
      tasks: tasks.length,
      mergeDark: tasks.filter((task) => task.mergesDark).length,
    };
  } catch (error) {
    // The flag is detail on a row. Whatever went wrong reading it costs that detail, never the page.
    if (error instanceof PortUnavailableError) outage.seen = true;
    return { state: 'unreadable' };
  }
}

/** Cut between characters, never through one made of two halves. */
const cut = (text: string, max: number): string =>
  text.length <= max
    ? text
    : `${Array.from(text.slice(0, max))
        .slice(0, -1)
        .join('')
        .replace(/[\uD800-\uDBFF]$/, '')}…`;

/** A slice's tasks by repo, in repo order, each repo's tasks by key. Tasks that name no repo come last. */
function byRepo(tasks: readonly Task[]): ReleaseSlice['repos'] {
  const groups = new Map<string | null, Task[]>();
  for (const task of tasks) {
    const held = groups.get(task.repo);
    if (held) held.push(task);
    else groups.set(task.repo, [task]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en')))
    .map(([repo, held]) => ({
      repo,
      tasks: held
        .sort((a, b) => compareSliceKeys(a.key, b.key))
        .map(({ key, title, stage, url }) => ({ key, title, stage, url })),
    }));
}

/**
 * What is on its way out, for one team or for all when `team` is null: the slices in release testing,
 * ready for release, in testing and handed over, with what each would deploy and what keeps it dark. It releases nothing.
 */
export async function buildReleaseView(
  { tracker, config }: Pick<Deps, 'tracker' | 'config'>,
  team: string | null,
): Promise<ReleaseResponse> {
  const flight = await readFlight({ tracker }, team);
  const found = flight.slices
    .flatMap((slice) => (isReleaseStage(slice.stage) ? [{ slice, stage: slice.stage }] : []))
    .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.slice.key, b.slice.key));

  const readPlans = config.modules.plan;
  const toRead = readPlans ? found.slice(0, MAX_PLAN_READS) : [];
  const outage = { seen: false };
  const plans = await inBatches(toRead, PLAN_READS_AT_ONCE, ({ slice }) =>
    releasePlan({ tracker }, slice.key, outage),
  );

  const slices: ReleaseSlice[] = found.map(({ slice, stage }, index) => {
    const tasks = flight.tasksBySlice.get(slice.key) ?? [];
    return {
      key: slice.key,
      title: slice.title,
      stage,
      url: slice.url,
      featureKey: slice.featureKey,
      feature: featureOf(slice, flight),
      repos: byRepo(tasks),
      ...blockersOf(slice, tasks),
      plan: readPlans ? (plans[index] ?? { state: 'not-read' }) : null,
    };
  });

  return {
    slices,
    plans: { read: readPlans, notRead: readPlans ? found.length - toRead.length : 0 },
    problems: flight.problems,
  };
}
