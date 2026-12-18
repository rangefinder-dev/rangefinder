import {
  countAgainstLimits,
  type Defect,
  type DefectStageCount,
  defectOnTeamBoard,
  isNotStarted,
  isReleased,
  isTeamDone,
  LinkUrlSchema,
  type Slice,
  type Stage,
  StageSchema,
  sliceChangesOf,
  sliceProgress,
  stageIndex,
  type Task,
  tallyDefects,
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
/** Work before specifying has not started, and the rest is done for the team: nothing there can be stuck. */
const neverStuck = (stage: Stage): boolean => isNotStarted(stage) || isTeamDone(stage);

/**
 * On an entry of a list that is a defect and not a slice. Absent on a slice, so a summary of a board
 * with no defects is what it always was.
 */
export const DefectMarkSchema = z.object({
  /** Fix first. */
  urgent: z.boolean(),
  /** The defect's ticket in the tracker: a defect has no page of its own here. */
  url: LinkUrlSchema.nullable(),
});
export type DefectMark = z.infer<typeof DefectMarkSchema>;

export const ColumnSummarySchema = z.object({
  stage: BoardColumnSchema,
  /** What the limit is held against: the tasks or slices at the stage and the defects counted there. */
  count: z.number().int().min(0),
  /** How many of `count` are defects. Absent when none are. */
  defects: z.number().int().min(1).optional(),
  /**
   * Defects at the stage that are not in `count`: those with no team, on one team's board. Absent
   * when there are none.
   */
  defectsNotCounted: z.number().int().min(1).optional(),
  /** null when the column has no limit. */
  limit: z.number().int().min(1).nullable(),
  /** True when the limit is the book's suggestion, in use because none was set. Absent otherwise. */
  limitSuggested: z.literal(true).optional(),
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
  /** Present when this is a defect. */
  defect: DefectMarkSchema.optional(),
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

/** After this many blocked slices the summary counts the rest instead of listing them. */
const MAX_BLOCKED = 10;
/** The most blockers listed for one blocked slice; the rest are counted. */
const MAX_BLOCKERS_SHOWN = 10;
const MAX_MISMATCHES = 20;
const MAX_PULL_REQUESTS = 5;
/** How many of a task's pull requests are looked at before giving up on finding readable ones. */
const MAX_PULL_REQUESTS_READ = 50;
const MAX_REPO = 200;

export const BlockedBySchema = z.object({
  /** What is blocked: the slice's own key, or the key of one of its tasks. */
  on: z.string().min(1),
  /** The ticket in the way, or null when the tracker only says "blocked". */
  key: z.string().min(1).nullable(),
  /** As the tracker gave it: untrusted until it has been through `safeText`. */
  title: z.string(),
});
export type BlockedBy = z.infer<typeof BlockedBySchema>;

export const BlockedSliceSchema = z.object({
  key: z.string().min(1),
  /** As the tracker gave it: untrusted until it has been through `safeText`. */
  title: z.string(),
  stage: StageSchema,
  /** The slice's own blockers first, then its tasks', the task nearest to done first. */
  blockers: z.array(BlockedBySchema).min(1).max(MAX_BLOCKERS_SHOWN),
  /** How many more blockers this slice has than are listed. */
  blockersMore: z.number().int().min(0).default(0),
  /** Present when this is a defect. */
  defect: DefectMarkSchema.optional(),
});
export type BlockedSlice = z.infer<typeof BlockedSliceSchema>;

export const PullRequestRefSchema = z.object({
  repo: z.string().min(1).max(MAX_REPO),
  number: z.number().int().min(1),
});
export type PullRequestRef = z.infer<typeof PullRequestRefSchema>;

/** A task whose pull requests are all merged while its ticket still says the work is not handed over. */
export const StatusMismatchSchema = z.object({
  taskKey: z.string().min(1),
  sliceKey: z.string().min(1),
  /** As the tracker gave it: untrusted until it has been through `safeText`. */
  title: z.string(),
  stage: StageSchema,
  pullRequests: z.array(PullRequestRefSchema).min(1).max(MAX_PULL_REQUESTS),
});
export type StatusMismatch = z.infer<typeof StatusMismatchSchema>;

/** The most slices listed whose status and flag disagree. */
export const MAX_FLAG_MISMATCHES = 20;

/** A slice whose stage says one thing and whose flag says another. */
export const FlagMismatchSchema = z.object({
  key: z.string().min(1),
  /** As the tracker gave it: untrusted until it has been through `safeText`. */
  title: z.string(),
  stage: StageSchema,
  /** One sentence, written by Rangefinder's own rule. */
  message: z.string().min(1).max(300),
});
export type FlagMismatch = z.infer<typeof FlagMismatchSchema>;

/**
 * What the stand-up needs to walk the board. It is about the work, never about who holds it:
 * there is no person's name in here and nothing that ranks people.
 */
/**
 * A slice-level hygiene line: a slice still in build whose changes are all merged, or with a change
 * waiting for review. A count of changes and days, never a person. `daysSinceUpdate` is how long
 * since the slice's ticket was last updated: not when review was asked for, which is not read.
 */
export const SliceHygieneSchema = z.object({
  key: z.string().min(1).max(100),
  title: z.string().max(500),
  kind: z.enum(['all-merged', 'waiting-for-review']),
  changes: z.number().int().min(1),
  daysSinceUpdate: z.number().int().min(0).optional(),
});
export type SliceHygiene = z.infer<typeof SliceHygieneSchema>;
const MAX_HYGIENE = 20;

export const BoardSummarySchema = z.object({
  asOf: z.iso.datetime(),
  countBy: z.enum(['task', 'slice']),
  staleAfterDays: z.number().int().min(1),
  /** In board order, left to right. */
  columns: z.array(ColumnSummarySchema),
  /** Urgent defects first, then the oldest first. */
  stuck: z.array(StuckSliceSchema),
  /** Nearest to done first. */
  nearlyDone: z.array(NearlyDoneSliceSchema),
  /** Slice-level hygiene, in the walk's order. Defaults to none, so a summary made before this existed still reads. */
  sliceHygiene: z.array(SliceHygieneSchema).max(MAX_HYGIENE).default([]),
  /** True when any limited column is at or over its limit. */
  startNothingNew: z.boolean(),
  /** Why, as plain sentences, reading the board from the right. Empty when `startNothingNew` is false. */
  startNothingNewReasons: z.array(z.string()),
  /** One sentence: the most useful thing to do first today. Safe to post as it stands. */
  headline: z.string(),
  /**
   * Slices not yet released with something in the way, of their own or of one of their tasks, and
   * the defects on the board with something in theirs. Urgent defects first, then the most advanced
   * stage first. Defaults to none, so a summary made before this existed still reads.
   */
  blocked: z.array(BlockedSliceSchema).max(MAX_BLOCKED).default([]),
  /** How many more slices are blocked than are listed. */
  blockedMore: z.number().int().min(0).default(0),
  /**
   * Tasks whose ticket says one thing and whose merged pull requests say another.
   * Absent when source control was not looked at: that is not the same as none found.
   */
  statusDisagrees: z.array(StatusMismatchSchema).max(MAX_MISMATCHES).optional(),
  /**
   * Slices whose stage and flag disagree: on for everyone and not Released. Absent when no flag
   * was looked at (the release module is off): that is not the same as none found.
   */
  flagDisagrees: z.array(FlagMismatchSchema).max(MAX_FLAG_MISMATCHES).optional(),
});
export type BoardSummary = z.infer<typeof BoardSummarySchema>;

export interface SummariseBoardInput {
  slices: readonly Slice[];
  tasks: readonly Task[];
  /** Passed in, never read from a clock, so the same board always gives the same summary. */
  now: Date;
  config?: BoardSummaryConfigInput;
  /**
   * The columns whose limit is the book's suggestion and not one that was set, where the caller
   * holds the config in use and knows. Left out, no column is called that.
   */
  suggestedLimits?: readonly BoardColumn[];
  /**
   * The result of `findStatusMismatches`, when the caller has looked at source control.
   * Leave it out when it has not: the summary then says nothing about evidence at all.
   */
  mismatches?: readonly StatusMismatch[];
  /**
   * Slices whose stage and flag disagree, when the caller has looked at their flags. Left out,
   * the summary says nothing about flags at all.
   */
  flagMismatches?: readonly FlagMismatch[];
  /**
   * The defects on the team's board, from a tracker that reads them. Left out, or with none, the
   * summary is exactly what it is without defects.
   */
  defects?: SummaryDefects;
}

export interface SummaryDefects {
  /** The defects the board lists: what the lists of blocked and stale work are made from. */
  listed: readonly Defect[];
  /** Every defect by stage, when the list may not name them all. Left out, `listed` is every one. */
  byStage?: readonly DefectStageCount[];
  /** The team the board is for, or null for every team: it decides whether an unrouted defect counts. */
  team: string | null;
  /** False when the tracker cannot say who owns a defect. Left out, it can. */
  teamsKnown?: boolean;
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

  // Only what is on the team's board: a defect past proved is the release owner's.
  const defects = (input.defects?.listed ?? []).filter((defect) => defectOnTeamBoard(defect.stage));
  // The same rule the Team board counts by, asked of the same function: the two cannot disagree.
  const countAt = countAgainstLimits({
    countBy: config.countBy,
    tasks: input.tasks,
    slices: input.slices,
    ...(input.defects
      ? {
          defects: {
            byStage: input.defects.byStage ?? tallyDefects(defects).byStage,
            team: input.defects.team,
            teamsKnown: input.defects.teamsKnown ?? true,
          },
        }
      : {}),
  });

  // The slice board has no In review or Handover column: a slice there is read as In build or In
  // testing, and the walk follows the board it is walking.
  const walked =
    config.countBy === 'slice'
      ? BOARD_COLUMNS.filter((column) => column !== 'in-review' && column !== 'handover')
      : BOARD_COLUMNS;
  const columns: ColumnSummary[] = walked.map((stage) => {
    const at = countAt(stage);
    const limit = config.limits[stage];
    const state = limit === null || at.count < limit ? 'under' : at.count === limit ? 'at' : 'over';
    return {
      stage,
      count: at.count,
      // Said only where there are some, so that a board with no defects reads as it always did.
      ...(at.defects > 0 ? { defects: at.defects } : {}),
      ...(at.defectsNotCounted > 0 ? { defectsNotCounted: at.defectsNotCounted } : {}),
      limit,
      ...(limit !== null && input.suggestedLimits?.includes(stage) ? { limitSuggested: true as const } : {}),
      state,
    };
  });

  const stuck: StuckSlice[] = [];
  const stuckSince = new Map<string, number>();
  const urgentKeys = new Set<string>();
  const consider = (work: Slice | Defect, mark: DefectMark | null): void => {
    if (neverStuck(work.stage)) return;
    // "Updated" is the tracker's last-updated time. It is the best signal available today, and a
    // blunt one: any edit resets it (a comment, a label), so a slice can look fresh without moving.
    const updatedMs = work.updatedAt === null ? Number.NaN : Date.parse(work.updatedAt);
    // A time we cannot read is not evidence of anything, so it is not reported as stuck.
    if (Number.isNaN(updatedMs)) return;
    // Whole days, rounded down: 2 days 23 hours is 2 days. A slice is stuck from the moment a full
    // `staleAfterDays` have passed, so with the default it appears at exactly 72 hours. A time in
    // the future (a clock disagreement) counts as no time at all.
    const days = Math.floor(Math.max(0, nowMs - updatedMs) / DAY_MS);
    if (days < config.staleAfterDays) return;
    stuck.push({
      key: work.key,
      title: work.title,
      stage: work.stage,
      daysSinceUpdate: days,
      ...(mark ? { defect: mark } : {}),
    });
    stuckSince.set(work.key, updatedMs);
    if (mark?.urgent) urgentKeys.add(work.key);
  };
  for (const slice of input.slices) consider(slice, null);
  // A defect goes stale by the rule for a slice, as it does on the Team board.
  for (const defect of defects) consider(defect, markOf(defect));
  // The book's order: the urgent row first, then the board from the right (Proved back to
  // Specifying), and within each column the oldest wait first by the exact time, then by key so
  // the order never depends on the input order.
  stuck.sort(
    (a, b) =>
      Number(urgentKeys.has(b.key)) - Number(urgentKeys.has(a.key)) ||
      stageIndex(b.stage) - stageIndex(a.stage) ||
      (stuckSince.get(a.key) ?? 0) - (stuckSince.get(b.key) ?? 0) ||
      compareKeys(a.key, b.key),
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

  const blockedAll: BlockedSlice[] = [];
  for (const slice of input.slices) {
    // Released work, closed or not, has nothing left in its way that the team can act on.
    if (isReleased(slice.stage)) continue;
    const blockers: BlockedBy[] = [];
    let total = 0;
    const add = (on: string, from: readonly { key: string | null; title: string }[]): void => {
      total += from.length;
      for (const blocker of from) {
        if (blockers.length === MAX_BLOCKERS_SHOWN) return;
        blockers.push({ on, key: blocker.key, title: blocker.title });
      }
    };
    add(slice.key, blockersOf(slice));
    // From the right of the board, like everything else here; then by key so input order never shows.
    const blockedTasks = (tasksBySlice.get(slice.key) ?? [])
      .filter((task) => blockersOf(task).length > 0)
      .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareKeys(a.key, b.key));
    for (const task of blockedTasks) add(task.key, blockersOf(task));
    if (total === 0) continue;
    blockedAll.push({
      key: slice.key,
      title: slice.title,
      stage: slice.stage,
      blockers,
      blockersMore: total - blockers.length,
    });
  }
  for (const defect of defects) {
    const all = blockersOf(defect);
    if (all.length === 0) continue;
    const blockers = all
      .slice(0, MAX_BLOCKERS_SHOWN)
      .map((blocker) => ({ on: defect.key, key: blocker.key, title: blocker.title }));
    blockedAll.push({
      key: defect.key,
      title: defect.title,
      stage: defect.stage,
      blockers,
      blockersMore: all.length - blockers.length,
      defect: markOf(defect),
    });
  }
  // Urgent defects first, so that a cut of the list never loses one; then from the right of the board.
  blockedAll.sort(
    (a, b) =>
      Number(b.defect?.urgent ?? false) - Number(a.defect?.urgent ?? false) ||
      stageIndex(b.stage) - stageIndex(a.stage) ||
      compareKeys(a.key, b.key),
  );
  const blocked = blockedAll.slice(0, MAX_BLOCKED);

  // What the caller hands over is checked like anything else that crosses into this package.
  const statusDisagrees =
    input.mismatches === undefined
      ? undefined
      : z.array(StatusMismatchSchema).parse(input.mismatches.slice(0, MAX_MISMATCHES));

  // Slice-level hygiene, read from the tasks already read: nothing more is asked of anything.
  const hygiene: SliceHygiene[] = [];
  for (const one of input.slices) {
    if (one.stage !== 'in-build') continue;
    const mine = tasksBySlice.get(one.key) ?? [];
    const changes = sliceChangesOf(mine);
    const updated = one.updatedAt === null ? Number.NaN : Date.parse(one.updatedAt);
    const days = Number.isNaN(updated) ? undefined : Math.floor(Math.max(0, nowMs - updated) / DAY_MS);
    const base = { key: one.key, title: one.title };
    if (changes.total > 0 && changes.merged === changes.total) {
      hygiene.push({ ...base, kind: 'all-merged', changes: changes.total });
    } else if (changes.waiting > 0) {
      hygiene.push({
        ...base,
        kind: 'waiting-for-review',
        changes: changes.waiting,
        ...(days === undefined ? {} : { daysSinceUpdate: days }),
      });
    }
  }
  hygiene.sort((a, b) => compareKeys(a.key, b.key));

  const noun = config.countBy;
  const full = [...columns].reverse().filter((column) => column.state !== 'under');
  const startNothingNewReasons = full.map((column) =>
    column.state === 'over'
      ? `${capital(stageLabel(column.stage))} is over its limit: ${countedText(column, noun)} against a limit of ${column.limit}.`
      : `${capital(stageLabel(column.stage))} is at its limit of ${countedText(column, noun)}.`,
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
    headline: headline(full, blocked, stuck, nearlyDone, statusDisagrees ?? [], noun),
    blocked,
    blockedMore: blockedAll.length - blocked.length,
    sliceHygiene: hygiene.slice(0, MAX_HYGIENE),
    // The key is left out entirely, not set to nothing: absent means nobody looked.
    ...(statusDisagrees === undefined ? {} : { statusDisagrees }),
    ...(input.flagMismatches === undefined
      ? {}
      : {
          flagDisagrees: z
            .array(FlagMismatchSchema)
            .parse(input.flagMismatches.slice(0, MAX_FLAG_MISMATCHES)),
        }),
  };
}

export interface FindStatusMismatchesInput {
  tasks: readonly Task[];
  /**
   * For each task key, its pull requests, given ONLY when every one of them is merged. The caller
   * works that out from source control; a task with any pull request still open has no entry.
   */
  merged: ReadonlyMap<string, ReadonlyArray<{ repo: string; number: number }>>;
}

/**
 * Tasks whose code is merged while the ticket still sits before handover (backlog, ready, in build,
 * in review). The ticket is probably just behind; either way a person should look, and a person
 * moves it. At most 20 are returned, the stage nearest to handover first, then by key.
 */
export function findStatusMismatches(input: FindStatusMismatchesInput): StatusMismatch[] {
  const handover = stageIndex('handover');
  const found: StatusMismatch[] = [];
  const seen = new Set<string>();
  for (const task of input.tasks) {
    if (stageIndex(task.stage) >= handover || seen.has(task.key)) continue;
    const given = input.merged.get(task.key);
    if (!Array.isArray(given)) continue;
    seen.add(task.key);
    const pullRequests: PullRequestRef[] = [];
    for (const candidate of given.slice(0, MAX_PULL_REQUESTS_READ)) {
      if (pullRequests.length === MAX_PULL_REQUESTS) break;
      // One that cannot be read is passed over: it is not evidence of anything.
      const read = PullRequestRefSchema.safeParse(candidate);
      if (read.success) pullRequests.push({ repo: read.data.repo, number: read.data.number });
    }
    if (pullRequests.length === 0) continue;
    found.push({
      taskKey: task.key,
      sliceKey: task.sliceKey,
      title: task.title,
      stage: task.stage,
      pullRequests,
    });
  }
  found.sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareKeys(a.taskKey, b.taskKey));
  return found.slice(0, MAX_MISMATCHES);
}

/**
 * The one thing to do first today. The first rule that applies wins:
 *
 * 1. A column is OVER its limit: clear the one nearest to done. The limit is how the board says no,
 *    and defects are counted in it.
 * 1a. An urgent defect is blocked, or failing that has gone stale: it is what is fixed first, so it
 *    is named before any slice, whatever is in the slice's way.
 * 2. Something is blocked: name the blocked slice nearest to done and the ticket in its way.
 *    This sits below the limit because an over-full column is the whole team's problem and a
 *    blocker is one slice's. It sits above "stuck" because it is the same trouble with the cause
 *    already known: a stuck slice needs someone to find out why, a blocked one says why, so there
 *    is something to do about it this morning. And a blocked slice near done is the most useful
 *    thing on the board to free.
 * 3. Something is stuck: look at the slice that has gone longest without an update.
 * 4. Something is nearly done: finish the slice nearest to done, because finishing comes before starting.
 * 5. A ticket's status disagrees with its evidence. Last of the things to do, because it is
 *    housekeeping: the work is merged and only the ticket is behind.
 * 6. Nothing to report. If a column is exactly AT its limit that is said here, so the calm
 *    sentence never hides that nothing new should start.
 *
 * Only keys appear, never titles, and keys go through `safeText`: the sentence can be posted as it is.
 * No person is named or counted: a blocker is a ticket, not whoever holds it.
 */
function headline(
  full: readonly ColumnSummary[],
  blocked: readonly BlockedSlice[],
  stuck: readonly StuckSlice[],
  nearlyDone: readonly NearlyDoneSlice[],
  mismatches: readonly StatusMismatch[],
  noun: 'task' | 'slice',
): string {
  const over = full.find((column) => column.state === 'over');
  if (over) {
    return `${capital(stageLabel(over.stage))} is over its limit (${countedText(over, noun)}, limit ${over.limit}): start nothing new and help clear it.`;
  }
  // Both lists put urgent defects first, so the first of each is one when there is any.
  const urgentStuck = stuck[0]?.defect?.urgent ? stuck[0] : undefined;
  const inTheWay = blocked[0];
  if (inTheWay && (inTheWay.defect?.urgent || !urgentStuck)) {
    const subject = `${subjectOf(inTheWay)} (${stageLabel(inTheWay.stage)}) is blocked`;
    // A flag has no ticket to name, so the first blocker that has one is named.
    const ticket = inTheWay.blockers.find((blocker) => blocker.key !== null)?.key;
    if (!ticket) return `${subject}: find out what is in its way before starting anything new.`;
    const others = inTheWay.blockers.length + inTheWay.blockersMore - 1;
    const more = others > 0 ? ` and ${others} more` : '';
    return `${subject} by ${safeText(ticket, MAX_KEY)}${more}: clear what is in its way before starting anything new.`;
  }
  const oldest = stuck[0];
  if (oldest) {
    return `${subjectOf(oldest)} has not been updated in ${plural(oldest.daysSinceUpdate, 'day')} (${stageLabel(oldest.stage)}): find out what is holding it up.`;
  }
  const nearest = nearlyDone[0];
  if (nearest) {
    return `Finish ${safeText(nearest.key, MAX_KEY)} first: it is ${stageLabel(nearest.stage)}, ${progressLabel(nearest.progress)}.`;
  }
  const behind = mismatches[0];
  if (behind) {
    const merged = behind.pullRequests.length === 1 ? 'pull request is' : 'pull requests are';
    return `${safeText(behind.taskKey, MAX_KEY)} is ${stageLabel(behind.stage)}, but its ${merged} merged: check where it really is.`;
  }
  const at = full[0];
  if (at) {
    return `Nothing is stuck, but ${stageLabel(at.stage)} is at its limit: start nothing new until it clears.`;
  }
  return 'Nothing needs attention today: nothing is stuck and no column is at its limit.';
}

const STAGE_LABELS: Record<Stage, string> = {
  backlog: 'backlog',
  proposed: 'proposed',
  'being-sliced': 'selected',
  sliced: 'sliced',
  committed: 'committed',
  shaping: 'shaping',
  specifying: 'specifying',
  planning: 'planning',
  // The column that Ready was is Planning (see `limitColumn`): that is what it is called to a person.
  ready: 'planning',
  'in-build': 'in build',
  'in-review': 'in review',
  handover: 'handover',
  'in-testing': 'in testing',
  proved: 'proved',
  deployed: 'deployed',
  released: 'released',
  closed: 'closed',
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

/**
 * Work built by hand (a fixture, an older caller) may have no list at all, whatever the type says.
 * No list means nothing is known to be in the way.
 */
const blockersOf = (work: { blockers?: readonly { key: string | null; title: string }[] }) =>
  Array.isArray(work.blockers) ? work.blockers : [];
const markOf = (defect: Defect): DefectMark => ({ urgent: defect.urgent, url: defect.url ?? null });
/** What was counted, in words that stay true when defects are among it: "5 tasks and defects". */
const countedText = (column: ColumnSummary, noun: 'task' | 'slice'): string =>
  (column.defects ?? 0) > 0 ? `${column.count} ${noun}s and defects` : plural(column.count, noun);
/** A key as the subject of a sentence, saying when it is a defect and not a slice. */
const subjectOf = (work: { key: string; defect?: DefectMark | undefined }): string => {
  const key = safeText(work.key, MAX_KEY);
  if (!work.defect) return key;
  return work.defect.urgent ? `Urgent defect ${key}` : `Defect ${key}`;
};
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const remaining = (slice: NearlyDoneSlice): number => slice.progress.total - slice.progress.teamDone;
/** Plain code-unit order: the same on every machine, whatever its locale. */
const compareKeys = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
