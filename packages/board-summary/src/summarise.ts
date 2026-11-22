import {
  type Slice,
  type Stage,
  StageSchema,
  sliceProgress,
  stageIndex,
  type Task,
} from '@rangefinder-dev/core';
import { z } from 'zod';
import {
  BOARD_COLUMNS,
  type BoardColumn,
  BoardColumnSchema,
  type BoardSummaryConfigInput,
  BoardSummaryConfigSchema,
} from './config.js';
import { safeText } from './safe-text.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Keys are short in every tracker; anything longer is cut before it reaches a sentence. */
const MAX_KEY = 40;

/** The stages where a slice is close enough to done that finishing it comes before starting anything. */
const NEARLY_DONE: readonly Stage[] = ['in-testing', 'handover', 'in-review'];
/** Backlog has not started, and the other two are done for the team: nothing there can be stuck. */
const NEVER_STUCK: readonly Stage[] = ['backlog', 'ready-for-release', 'released'];

export const ColumnSummarySchema = z.object({
  stage: BoardColumnSchema,
  count: z.number().int().min(0),
  /** null when the column has no limit. */
  limit: z.number().int().min(1).nullable(),
  /** An unlimited column is always 'under'. */
  state: z.enum(['under', 'at', 'over']),
});
export type ColumnSummary = z.infer<typeof ColumnSummarySchema>;

export const StuckSliceSchema = z.object({
  key: z.string().min(1),
  /** As the tracker gave it: untrusted until it has been through `safeText`. */
  title: z.string(),
  stage: StageSchema,
  daysSinceUpdate: z.number().int().min(0),
});
export type StuckSlice = z.infer<typeof StuckSliceSchema>;

export const NearlyDoneSliceSchema = z.object({
  key: z.string().min(1),
  /** As the tracker gave it: untrusted until it has been through `safeText`. */
  title: z.string(),
  stage: StageSchema,
  progress: z.object({ total: z.number().int().min(0), teamDone: z.number().int().min(0) }),
});
export type NearlyDoneSlice = z.infer<typeof NearlyDoneSliceSchema>;

/**
 * What the stand-up needs to walk the board. It is about the work, never about who holds it:
 * there is no person's name in here and nothing that ranks people.
 */
export const BoardSummarySchema = z.object({
  asOf: z.iso.datetime(),
  countBy: z.enum(['task', 'slice']),
  staleAfterDays: z.number().int().min(1),
  /** In board order, left to right. */
  columns: z.array(ColumnSummarySchema),
  /** Oldest first. */
  stuck: z.array(StuckSliceSchema),
  /** Nearest to done first. */
  nearlyDone: z.array(NearlyDoneSliceSchema),
  /** True when any limited column is at or over its limit. */
  startNothingNew: z.boolean(),
  /** Why, as plain sentences, reading the board from the right. Empty when `startNothingNew` is false. */
  startNothingNewReasons: z.array(z.string()),
  /** One sentence: the most useful thing to do first today. Safe to post as it stands. */
  headline: z.string(),
});
export type BoardSummary = z.infer<typeof BoardSummarySchema>;

export interface SummariseBoardInput {
  slices: readonly Slice[];
  tasks: readonly Task[];
  /** Passed in, never read from a clock, so the same board always gives the same summary. */
  now: Date;
  config?: BoardSummaryConfigInput;
}

/**
 * Reads a board the way the morning stand-up should: what is at a limit, what has not moved,
 * and what is closest to done. It points things out; people move their own work.
 *
 * Limits count the tasks (or slices, by `countBy`) given, each by its own stage. Tasks are counted
 * whether or not their slice is among `slices`: the caller decides what is on the board.
 */
export function summariseBoard(input: SummariseBoardInput): BoardSummary {
  const config = BoardSummaryConfigSchema.parse(input.config ?? {});
  const nowMs = input.now.getTime();
  if (Number.isNaN(nowMs)) throw new RangeError('now must be a valid date');

  const counted: readonly { stage: Stage }[] = config.countBy === 'task' ? input.tasks : input.slices;
  const counts = new Map<Stage, number>();
  for (const item of counted) counts.set(item.stage, (counts.get(item.stage) ?? 0) + 1);

  const columns: ColumnSummary[] = BOARD_COLUMNS.map((stage) => {
    const count = counts.get(stage) ?? 0;
    const limit = config.limits[stage];
    const state = limit === null || count < limit ? 'under' : count === limit ? 'at' : 'over';
    return { stage, count, limit, state };
  });

  const stuck: StuckSlice[] = [];
  const stuckSince = new Map<string, number>();
  for (const slice of input.slices) {
    if (NEVER_STUCK.includes(slice.stage)) continue;
    // "Updated" is the tracker's last-updated time. It is the best signal available today, and a
    // blunt one: any edit resets it (a comment, a label), so a slice can look fresh without moving.
    const updatedMs = slice.updatedAt === null ? Number.NaN : Date.parse(slice.updatedAt);
    // A time we cannot read is not evidence of anything, so it is not reported as stuck.
    if (Number.isNaN(updatedMs)) continue;
    // Whole days, rounded down: 2 days 23 hours is 2 days. A slice is stuck from the moment a full
    // `staleAfterDays` have passed, so with the default it appears at exactly 72 hours. A time in
    // the future (a clock disagreement) counts as no time at all.
    const days = Math.floor(Math.max(0, nowMs - updatedMs) / DAY_MS);
    if (days < config.staleAfterDays) continue;
    stuck.push({ key: slice.key, title: slice.title, stage: slice.stage, daysSinceUpdate: days });
    stuckSince.set(slice.key, updatedMs);
  }
  // Oldest first by the exact time, then by key so the order never depends on the input order.
  stuck.sort(
    (a, b) => (stuckSince.get(a.key) ?? 0) - (stuckSince.get(b.key) ?? 0) || compareKeys(a.key, b.key),
  );

  const tasksBySlice = new Map<string, Task[]>();
  for (const task of input.tasks) {
    const list = tasksBySlice.get(task.sliceKey);
    if (list) list.push(task);
    else tasksBySlice.set(task.sliceKey, [task]);
  }
  const nearlyDone: NearlyDoneSlice[] = input.slices
    .filter((slice) => NEARLY_DONE.includes(slice.stage))
    .map((slice) => ({
      key: slice.key,
      title: slice.title,
      stage: slice.stage,
      progress: sliceProgress(tasksBySlice.get(slice.key) ?? []),
    }));
  // The board is read from the right: the later stage first, then the fewest tasks left to finish.
  nearlyDone.sort(
    (a, b) =>
      stageIndex(b.stage) - stageIndex(a.stage) || remaining(a) - remaining(b) || compareKeys(a.key, b.key),
  );

  const noun = config.countBy;
  const full = [...columns].reverse().filter((column) => column.state !== 'under');
  const startNothingNewReasons = full.map((column) =>
    column.state === 'over'
      ? `${capital(stageLabel(column.stage))} is over its limit: ${plural(column.count, noun)} against a limit of ${column.limit}.`
      : `${capital(stageLabel(column.stage))} is at its limit of ${plural(column.count, noun)}.`,
  );

  return {
    asOf: input.now.toISOString(),
    countBy: config.countBy,
    staleAfterDays: config.staleAfterDays,
    columns,
    stuck,
    nearlyDone,
    startNothingNew: full.length > 0,
    startNothingNewReasons,
    headline: headline(full, stuck, nearlyDone, noun),
  };
}

/**
 * The one thing to do first today. The first rule that applies wins:
 *
 * 1. A column is OVER its limit: clear the one nearest to done. The limit is how the board says no.
 * 2. Something is stuck: look at the slice that has gone longest without an update.
 * 3. Something is nearly done: finish the slice nearest to done, because finishing comes before starting.
 * 4. Nothing to report. If a column is exactly AT its limit that is said here, so the calm
 *    sentence never hides that nothing new should start.
 *
 * Only keys appear, never titles, and keys go through `safeText`: the sentence can be posted as it is.
 */
function headline(
  full: readonly ColumnSummary[],
  stuck: readonly StuckSlice[],
  nearlyDone: readonly NearlyDoneSlice[],
  noun: 'task' | 'slice',
): string {
  const over = full.find((column) => column.state === 'over');
  if (over) {
    return `${capital(stageLabel(over.stage))} is over its limit (${plural(over.count, noun)}, limit ${over.limit}): start nothing new and help clear it.`;
  }
  const oldest = stuck[0];
  if (oldest) {
    return `${safeText(oldest.key, MAX_KEY)} has not been updated in ${plural(oldest.daysSinceUpdate, 'day')} (${stageLabel(oldest.stage)}): find out what is holding it up.`;
  }
  const nearest = nearlyDone[0];
  if (nearest) {
    return `Finish ${safeText(nearest.key, MAX_KEY)} first: it is ${stageLabel(nearest.stage)}, ${progressLabel(nearest.progress)}.`;
  }
  const at = full[0];
  if (at) {
    return `Nothing is stuck, but ${stageLabel(at.stage)} is at its limit: start nothing new until it clears.`;
  }
  return 'Nothing needs attention today: nothing is stuck and no column is at its limit.';
}

const STAGE_LABELS: Record<Stage, string> = {
  backlog: 'backlog',
  ready: 'ready',
  'in-build': 'in build',
  'in-review': 'in review',
  handover: 'handover',
  'in-testing': 'in testing',
  'ready-for-release': 'ready for release',
  released: 'released',
};

export function stageLabel(stage: Stage | BoardColumn): string {
  return STAGE_LABELS[stage];
}

export function progressLabel(progress: { total: number; teamDone: number }): string {
  if (progress.total === 0) return 'no tasks recorded';
  return `${progress.teamDone} of ${plural(progress.total, 'task')} done`;
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const remaining = (slice: NearlyDoneSlice): number => slice.progress.total - slice.progress.teamDone;
/** Plain code-unit order: the same on every machine, whatever its locale. */
const compareKeys = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
