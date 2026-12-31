import { SUGGESTED_LIMITS } from '@rangefinder-dev/board-summary';
import type { Deps } from '@rangefinder-dev/compose';
import {
  activeSlices,
  type BoardBlocker,
  type BoardCard,
  type BoardColumn,
  type BoardColumnsResponse,
  type BoardDefect,
  type BoardTask,
  cardChangesWords,
  compareRank,
  countAgainstLimits,
  defectShareAdvice,
  isActiveSlice,
  isNotStarted,
  isReleased,
  isTeamDone,
  limitColumn,
  MAX_BOARD_DEFECTS,
  MAX_BOARD_TASKS,
  MAX_CARD_BLOCKERS,
  MAX_CARD_TASKS,
  repoOwners,
  resolveSliceLimit,
  type Slice,
  STAGES,
  type Stage,
  sliceChangesOf,
  sliceColumnOf,
  sliceProgress,
  stageIndex,
  suggestTeam,
  type Task,
  TEAM_BOARD_COLUMNS,
  usesShapingSlot,
  usesSliceSlot,
} from '@rangefinder-dev/core';
import { defectCard, type ReadDefectsOptions, readBoardDefects, urgentFirst } from './defects.js';
import { type Movable, sliceMovable, taskMovable } from './movable.js';
import { compareSliceKeys, type FlightData, readFlight, uniqueProblems } from './slices.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Work before specifying has not started, and the rest is done for the team: nothing there can be stuck. */
const neverStuck = (stage: Stage): boolean => isNotStarted(stage) || isTeamDone(stage);
/**
 * Released and closed slices are not in the tracker's list of work in flight, so there is no column
 * for them. Planning has none of its own: it is counted, limited and shown in the column that Ready
 * was (see `limitColumn`), which the Team board calls Planning.
 */
const COLUMN_STAGES = STAGES.filter((stage) => !isReleased(stage) && limitColumn(stage) === stage);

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
function tasksOf(
  tasks: readonly Task[],
  room: number,
  movable: (taskKey: string) => Movable,
): { tasks: BoardTask[]; tasksMore: number } {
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
      // Only a task of a slice shown from several stories has one: the story it is, or is under.
      ...(task.platform !== undefined ? { platform: task.platform } : {}),
      ...(task.risk !== undefined ? { risk: task.risk } : {}),
      ...movable(task.key),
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
  if (neverStuck(slice.stage) || slice.updatedAt === null) return null;
  const updatedMs = Date.parse(slice.updatedAt);
  // A time that cannot be read is not evidence of anything.
  if (Number.isNaN(updatedMs)) return null;
  const days = Math.floor(Math.max(0, nowMs - updatedMs) / DAY_MS);
  return days >= staleAfterDays ? days : null;
}

/**
 * What one team's slice board is made from: the slices it owns, and those at Committed that no team
 * owns yet. Nothing of another team's is kept, so no other team's title can reach the page.
 */
function ownFlight(flight: FlightData, team: string): FlightData {
  const slices = flight.slices.filter(
    (slice) => slice.owningTeam === team || (slice.owningTeam === null && slice.stage === 'committed'),
  );
  const keys = new Set(slices.map((slice) => slice.key));
  return {
    ...flight,
    slices,
    tasks: flight.tasks.filter((task) => keys.has(task.sliceKey)),
    tasksBySlice: new Map([...flight.tasksBySlice].filter(([key]) => keys.has(key))),
  };
}

/** How many slices another team has claimed and so are not on this team's Committed list. */
function claimedElsewhere(slices: readonly Slice[], team: string): number {
  return slices.filter(
    (slice) => slice.stage === 'committed' && slice.owningTeam !== null && slice.owningTeam !== team,
  ).length;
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
  options: ReadDefectsOptions & {
    /** Told the slices the board was made from, so that whoever asked need not read them again. */
    onSlices?: (slices: readonly Slice[]) => void;
  } = {},
): Promise<BoardColumnsResponse> {
  // Side by side: the defects are one more search, and need not wait for the slices and their tasks.
  const bySlice = config.board.countBy === 'slice';
  // The slice board reads every team's slices in the one request it always made, because the
  // Committed list is shared: a slice nobody has claimed is on every team's list. What another
  // team owns is dropped here, before anything is sent, and only counted.
  const [whole, read] = await Promise.all([
    readFlight({ tracker }, bySlice ? null : team),
    readBoardDefects(tracker, team, options),
  ]);
  const flight = bySlice && team !== null ? ownFlight(whole, team) : whole;
  const claimedByOthers = bySlice && team !== null ? claimedElsewhere(whole.slices, team) : 0;
  options.onSlices?.(flight.slices);
  const now = clock.now();
  const { limits, staleAfterDays, countBy, suggestedLimits } = config.board;

  // What a limit is held against is decided in one place, which the morning summary asks too.
  const countAt = countAgainstLimits({
    countBy,
    tasks: flight.tasks,
    slices: flight.slices,
    defects: { byStage: read.byStage, team, teamsKnown: read.teamsKnown },
  });
  // Of every defect at the stage, listed or not and counted or not: the page's "urgent" is from here.
  const urgentAt = new Map(read.byStage.map((at) => [at.stage, Math.min(at.urgent, at.count)]));
  const columns: BoardColumn[] = (bySlice ? TEAM_BOARD_COLUMNS : COLUMN_STAGES).map((stage) => {
    const { count, defects, defectsNotCounted } = countAt(stage);
    // Only the columns a team works in can be limited; work that has not started, proved and
    // deployed work never are.
    const limit = (limits as Partial<Record<Stage, number | null>>)[stage] ?? null;
    const state = limit === null || count < limit ? 'under' : count === limit ? 'at' : 'over';
    return {
      stage,
      count,
      defects,
      defectsNotCounted,
      defectsUrgent: urgentAt.get(stage) ?? 0,
      limit,
      // Said only where it is so: a limit nobody set, which is the book's suggestion.
      // Checked against the number too: a limit that is not the book's is never called its suggestion.
      ...((suggestedLimits as readonly Stage[]).includes(stage) &&
      limit !== null &&
      limit === (SUGGESTED_LIMITS as Partial<Record<Stage, number | null>>)[stage]
        ? { limitSuggested: true as const }
        : {}),
      state,
    };
  });

  // The whole answer is bounded, not only each card: the slices nearest to done list their tasks
  // first, then by key, and a slice the bound reaches has the rest of its tasks counted, not listed.
  const nearestDoneFirst = flight.slices
    .filter((slice) => !isReleased(slice.stage) && (!bySlice || sliceColumnOf(slice.stage) !== null))
    .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key));
  let room = MAX_BOARD_TASKS;
  const leftOut = { tasks: 0, slices: 0 };
  const cards: BoardCard[] = nearestDoneFirst.map((slice) => {
    const tasks = flight.tasksBySlice.get(slice.key) ?? [];
    const listed = tasksOf(tasks, room, (taskKey) => taskMovable({ config }, slice, taskKey));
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
      ...sliceMovable({ config }, slice),
      // A spike or enabling work says so; a slice says nothing.
      ...(slice.kind ? { kind: slice.kind } : {}),
      ...(bySlice ? { changes: cardChangesWords(sliceChangesOf(tasks)), owningTeam: slice.owningTeam } : {}),
    };
  });
  if (bySlice) {
    const rankOf = new Map(flight.slices.map((slice) => [slice.key, slice.rank ?? null]));
    const columnIndex = (stage: Stage) =>
      TEAM_BOARD_COLUMNS.indexOf((sliceColumnOf(stage) ?? 'proved') as never);
    cards.sort(
      (a, b) =>
        columnIndex(a.stage) - columnIndex(b.stage) ||
        // Committed is one list in one order on every team: by rank, then by key.
        compareRank(rankOf.get(a.key) ?? null, rankOf.get(b.key) ?? null) ||
        compareSliceKeys(a.key, b.key),
    );
  } else {
    cards.sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage) || compareSliceKeys(a.key, b.key));
  }

  const ordered = urgentFirst(read.listed);
  // A defect no team owns is offered the one team whose slices have tasks in a repo its title names:
  // from the slices and tasks already read, so it costs the tracker nothing. Names a team, never a title.
  // Only on the slice board, which reads every team's slices: on the task view the viewed team alone is
  // read, and "only one team works in the repo" could not be told.
  const owners = repoOwners(bySlice ? whole.slices : [], bySlice ? whole.tasks : []);
  const defects: BoardDefect[] = ordered.slice(0, MAX_BOARD_DEFECTS).map((defect) => {
    const offer = defect.owningTeam === null ? suggestTeam(defect.title, owners) : null;
    return {
      ...defectCard(defect),
      staleDays: staleDays(defect, now.getTime(), staleAfterDays),
      ...(offer === null ? {} : { suggestedTeam: offer }),
    };
  });

  // Only what concerns this board: a cut of the Release board's list is that board's to say.
  const problems = uniqueProblems([...flight.problems, ...read.problems.team]);
  if (ordered.length > defects.length) {
    const more = ordered.length - defects.length;
    problems.push({
      code: 'too_many_defects',
      cut: 'listed',
      count: more,
      message: `Only ${MAX_BOARD_DEFECTS} of the ${ordered.length.toLocaleString('en')} defects are listed on the Team board, urgent ones first and then the most recently updated: the other ${more.toLocaleString('en')} ${more === 1 ? 'is' : 'are'} counted but not listed.`,
    });
  }
  if (leftOut.tasks > 0) {
    const count = (n: number, noun: string) => `${n.toLocaleString('en')} ${noun}${n === 1 ? '' : 's'}`;
    problems.push({
      code: 'too_many_tasks',
      message: `Only ${MAX_BOARD_TASKS.toLocaleString('en')} tasks are listed on the board, for the slices nearest to done first: ${count(leftOut.tasks, 'task')} of ${count(leftOut.slices, 'slice')} are counted but not listed.`,
    });
  }

  const active = activeSlices(flight.slices, (owner) => resolveSliceLimit(owner, config.board).limit);
  const slot = resolveSliceLimit(team, config.board);
  // The gate's own definition: a slice (never a spike or enabling work) from Planning to In testing, the team's.
  const used = flight.slices.filter(
    (slice) => isActiveSlice(slice) && (team === null || slice.owningTeam === team),
  ).length;
  // Changes waiting for review, counted from the tasks of the team's slices that are not out: by
  // change, never by person.
  const waitingForReview = flight.slices
    .filter((slice) => !isReleased(slice.stage) && (team === null || slice.owningTeam === team))
    .reduce((sum, slice) => sum + sliceChangesOf(flight.tasksBySlice.get(slice.key) ?? []).waiting, 0);
  return {
    asOf: now.toISOString(),
    countBy,
    staleAfterDays,
    columns,
    cards,
    defects,
    defectsPastBoard: read.pastBoard,
    teamsKnown: read.teamsKnown,
    // A team with more slices in build than the limit is pointed out: counted from the slices
    // this answer was made from, so nothing more is read.
    ...(active ? { activeSlices: active } : {}),
    ...(bySlice
      ? {
          defectShare: defectShareAdvice({
            defects: columns
              .filter((column) => usesSliceSlot(column.stage) || usesShapingSlot(column.stage))
              .reduce((sum, column) => sum + column.defects, 0),
            slices: used,
          }),
          sliceLimit: { limit: slot.limit, used, suggested: slot.suggested },
          reviewLimit: { limit: config.board.reviewLimit, waiting: waitingForReview },
          committed: { ranked: flight.slices.some((slice) => slice.rank != null), claimedByOthers },
        }
      : {}),
    problems,
  };
}
