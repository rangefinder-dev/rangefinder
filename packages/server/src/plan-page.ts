import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  checkPlanRules,
  MAX_NO_REVIEWER_WHY,
  MAX_PLAN_TEXT_CHARS,
  MAX_REVIEWER_NAME,
  type Plan,
  type PlanCheckResponse,
  type PlanDraftAvailability,
  type PlanPageResponse,
  type PlanReviewerSuggestions,
  planHash,
  type Slice,
  taskTier,
  type User,
} from '@rangefinder-dev/core';
import { parsePlanText } from '@rangefinder-dev/plan';
import {
  everyNote,
  GROUPED_TASKS_REFUSED,
  MAX_NOTE_CHARS,
  MAX_TASKS_PER_CALL,
  type NewTask,
  NewTasksSchema,
  newestReadable,
  type PlacedRefKey,
  PortUnavailableError,
  placeTasks,
  plainText,
  type ReadNote,
  recordedFor,
  SliceStoriesRefusedError,
  type StoryPlatforms,
  type TaskPlacement,
  type TaskRefKey,
  unplacedWords,
  wasKeptAs,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { readGateLog, recordGate, sayBeside } from './gate-log.js';
import { draftAvailability } from './plan-draft.js';
import {
  type NamedReviewer,
  ReviewersRefused,
  type ReviewersSaid,
  readReviewers,
  readTicketsThatDiffer,
  reviewerLogParts,
  reviewerNoteLines,
  settleReviewers,
  suggestReviewers,
  ticketDiffersLogged,
  ticketDiffersSaid,
  ticketLines,
  ticketNoteLines,
  ticketsThatDiffer,
} from './plan-reviewers.js';

/**
 * Drafting on the server, where the config sets it up: what a plan's page asks to learn whether a
 * draft can be made. Left out everywhere else, and then drafting is as `plan.draft` has it.
 */
export interface PageDrafting {
  availability(deps: Deps, slice: Pick<Slice, 'key'>, user: User | null): Promise<PlanDraftAvailability>;
}
export interface PageOptions {
  drafting?: PageDrafting | null | undefined;
  /** Who is looking, when known: what cannot be done is said in words that suit them. */
  user?: User | null | undefined;
}

/** The notes Rangefinder keeps on a slice's ticket for its plan. One of each, replaced in place. */
export const PLAN_MARKER = 'plan';
export const PLAN_APPROVAL_MARKER = 'plan-approval';

const STORY = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/)
  .max(100);
/** The plan the page showed when the person acted: its hash and the story it is on. Null: it showed none. */
export const PlanShownSchema = z.strictObject({
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  story: STORY.nullable(),
});
export type PlanShown = z.infer<typeof PlanShownSchema>;
export const PlanSubmitSchema = z.strictObject({
  text: z.string().min(1).max(MAX_PLAN_TEXT_CHARS),
  /** What the page showed. A save is made from it, and is refused when the slice now holds another plan. */
  shown: PlanShownSchema.optional(),
});
const REF = z.string().regex(/^[A-Za-z0-9._-]{1,40}$/);
const PlacingSchema = z
  .record(REF, STORY.nullable())
  .refine((placing) => Object.keys(placing).length <= MAX_TASKS_PER_CALL, 'names too many tasks');
/** What the person did on the page beside the placing itself, task by task. */
const SAID = {
  /**
   * The tasks whose story the person picked by hand: those the page showed with no story. A
   * story sent for a task that is not named here is what the page showed as the slice's own
   * placing, and must still be that.
   */
  byHand: z.array(REF).max(MAX_TASKS_PER_CALL).optional(),
  /**
   * The tasks the person asked to have created although the page held them back: one already
   * created under a story that has left the slice (a second copy), or any task while earlier
   * tasks could not be checked. A task held back and not named here is never created.
   */
  again: z.array(REF).max(MAX_TASKS_PER_CALL).optional(),
};
export const PlanApproveSchema = z.strictObject({
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The story the plan shown is on, where the page was told one. */
  story: STORY.nullable().optional(),
  /**
   * For a slice shown from several stories: for every task of the plan, by its id, the story it
   * is to be created under, or null to leave it uncreated. What the page showed for the tasks
   * that have a story, and the person's own pick for each that has none. Left out, the plan is
   * approved and no task is created for such a slice.
   */
  placing: PlacingSchema.optional(),
  ...SAID,
  /**
   * The reviewer the approving person names for a task, by the plan's task id: any name, typed
   * or picked. For each medium and high task; a name for a low task is not kept.
   */
  reviewers: z.record(REF, z.string().max(MAX_REVIEWER_NAME)).optional(),
  /**
   * Why a task is left without a named reviewer, in a line, by the plan's task id. A high-tier
   * task with no name needs one that can be seen; with it the approval goes ahead.
   */
  noReviewer: z.record(REF, z.string().max(MAX_NO_REVIEWER_WHY)).optional(),
  /** Why the person named for a task is the one, in a line, by task id. Asked for, and never required. */
  reviewerWhy: z.record(REF, z.string().max(MAX_NO_REVIEWER_WHY)).optional(),
  /** A second reviewer for a high task, by task id: a seat that may stay empty. */
  secondReviewers: z.record(REF, z.string().max(MAX_REVIEWER_NAME)).optional(),
  /** Tasks whose names the person says are one person each, though the words read as a group (a surname such as Board). */
  reviewerOnePerson: z.array(REF).max(200).optional(),
});
export type Placing = Record<string, string | null>;
/** Where each task goes and what the person chose, as an approval or a creating of tasks says it. */
export interface PlacingSaid {
  placing: Placing;
  byHand?: readonly string[] | undefined;
  again?: readonly string[] | undefined;
}
/** Creating the tasks of a plan that is already approved: the same saying, and it must be said. */
export const PlanTasksSchema = z.strictObject({
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  story: STORY.nullable().optional(),
  placing: PlacingSchema,
  ...SAID,
});

/** The fixed words for an approval whose placing of the tasks is not what the slice now gives. */
export const PLACEMENT_CHANGED =
  'Where the tasks of this plan would go is not what was sent: the plan, the stories of the slice or the repos of a platform have changed since the page was read, or a task was given no choice. Nothing was created. Read the page again and repeat it there.';
/** The fixed words for a task sent to be created that the page holds back, without the person's say for that task. */
export const HELD_BACK =
  'A task that was already created under a story that has since left this slice was sent to be created again without being asked for as a second copy. Nothing was created. Read the page again and repeat it there.';
export const UNCHECKED =
  'Earlier tasks could not be checked: the gate log of this slice could not be read, so it is not known whether a task of this plan was already created under a story that has since left. A task is then created only when it is asked for by name. Nothing was created. Read the page again and repeat it there.';

/** The fixed words for a save or an approval made from a plan the slice no longer holds as its own. */
export const PLAN_CHANGED =
  'The plan this was made from is no longer this slice\u2019s plan: another plan was kept, or chosen, since the page was read. Nothing was written. Read the plan again and repeat it there.';

type Code =
  | 'slice_not_found'
  | 'bad_plan'
  | 'plan_too_long'
  | 'writes_off'
  | 'no_plan'
  | 'plan_changed'
  | 'plan_not_for_slice'
  | 'placement_changed'
  | 'plan_not_approved'
  | 'reviewer_reason_needed'
  | 'reviewer_is_group'
  | 'second_reviewer_same'
  | 'second_reviewer_needs_first'
  | 'reviewer_for_unknown_task'
  | 'tasks_not_all_created'
  | 'approval_not_recorded'
  | 'draft_not_configured'
  | 'agent_cannot_explore'
  | 'no_checkout'
  | 'checkout_missing'
  | 'checkout_unsafe'
  | 'draft_cancelled'
  | 'draft_running'
  | 'draft_busy'
  | 'draft_failed'
  | 'draft_person_running'
  | 'server_draft_model_not_set'
  | 'server_draft_secret_missing'
  | 'server_draft_host_not_allowed'
  | 'server_draft_repo_not_allowed'
  | 'server_draft_no_repos'
  | 'server_draft_clone_failed'
  | 'server_draft_repo_too_big'
  | 'server_draft_model_failed'
  | 'server_draft_limits_reached'
  | 'server_draft_daily_limit'
  | 'second_opinion_no_model'
  | 'second_opinion_limit'
  | 'second_opinion_failed'
  | 'second_opinion_not_held'
  | 'pack_not_sent';

/** Why a request about a plan could not be carried out. `code` is what the API answers with. */
export class PlanRequestError extends Error {
  constructor(
    readonly code: Code,
    readonly status: 400 | 404 | 409 | 429 | 502,
    /** One plain sentence a page can show, for the refusals that need explaining. */
    readonly reason?: string,
    /** For a refusal that asks for a reviewer or a reason: the plan's ids of the tasks it asks about. */
    readonly tasks?: readonly string[],
  ) {
    super(reason ? `${code}: ${reason}` : code);
    this.name = 'PlanRequestError';
  }
}

async function sliceOrFail(deps: Deps, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new PlanRequestError('slice_not_found', 404);
  return slice;
}

function writerOrFail(deps: Deps) {
  if (!deps.trackerWriter) throw new PlanRequestError('writes_off', 409);
  return deps.trackerWriter;
}

/** Another plan than the one shown, kept on another of the slice's stories. */
export interface OtherPlan {
  on: string;
  by: string | null;
  /** The day it was last written, when the tracker says. */
  at: string | null;
  hash: string;
}

export interface StoredPlan {
  plan: Plan;
  by: string | null;
  /** The key the plan names, when that is not the key the slice is shown under now. */
  was: string | null;
  /** The story the plan is on, for a slice shown from several stories. */
  on: string | null;
  /** What the tracker knows the plan's note by, where it says. */
  id: string | null;
  /** True when the tracker answered it as a note of a slice of stories: it was made for this slice, whatever key it names. */
  vouched: boolean;
  /** True for a plan from before notes said their slice that counts for a slice kept by its title. */
  legacy: boolean;
  /** For a plan that is a copy taken up from another title: who took it up and when, and what it copies. */
  taken: { by: string; on: string } | null;
  of: string[];
  /** Plans that differ from this one, on other stories of the slice: older, and not used. */
  others: OtherPlan[];
}

/** The plan kept on the slice, or null when there is none or the note no longer holds one. */
export async function storedPlan(
  deps: Pick<Deps, 'tracker'>,
  slice: Pick<Slice, 'key'>,
): Promise<StoredPlan | null> {
  return (await readStoredPlan(deps, slice)).stored;
}

/**
 * The plan kept on the slice, and the plan notes there that do not read as a plan, where the
 * tracker keeps a slice's notes on stories: those are named on the page and never written over.
 */
export async function readStoredPlan(
  deps: Pick<Deps, 'tracker'>,
  slice: Pick<Slice, 'key'>,
): Promise<{ stored: StoredPlan | null; damaged: Array<{ on: string; id: string }> }> {
  const { note, damaged } = newestReadable(
    await deps.tracker.getNote(slice.key, PLAN_MARKER),
    (text) => parsePlanText(text).ok,
  );
  return { stored: storedOf(note, slice), damaged };
}

function storedOf(note: ReadNote | null, slice: Pick<Slice, 'key'>): StoredPlan | null {
  if (!note) return null;
  const read = parsePlanText(note.text);
  // A note someone has edited by hand into something else is no plan. It is not a failure of the page.
  // A plan for this slice names its key; or, where the tracker shows several stories as one
  // slice, it is one the tracker says was made for this slice, under whichever key it then had.
  if (!read.ok || !recordedFor(note, slice.key, read.plan.sliceKey)) return null;
  const hash = planHash(read.plan);
  const others = everyNote(note)
    .slice(1)
    .flatMap((other): OtherPlan[] => {
      const older = parsePlanText(other.text);
      if (!older.ok || other.on === undefined || planHash(older.plan) === hash) return [];
      return [{ on: other.on, by: other.by, at: other.at?.slice(0, 10) ?? null, hash: planHash(older.plan) }];
    });
  return {
    plan: read.plan,
    by: note.by,
    was: wasKeptAs(note, slice.key, read.plan.sliceKey),
    on: note.stories?.on ?? null,
    id: note.stories?.id ?? null,
    vouched: note.stories !== undefined,
    others,
    // Written before notes said their slice, on a slice that is its title: read, and left where it is by any write.
    legacy:
      note.stories !== undefined &&
      (note.stories.recorded ?? null) === null &&
      note.stories.title !== undefined &&
      !note.stories.title.startsWith('='),
    taken: note.stories?.recorded?.taken ?? null,
    of: note.stories?.recorded?.of ?? [],
  };
}

/**
 * The slice as a plan kept for it knows it: under the key the plan names, when the tracker
 * vouches that the plan was made for this slice (`kept`), or the key is one of the stories the
 * slice is shown from. The rules then check the plan against the slice's examples as they are
 * now, and do not refuse it for a key that has changed under it.
 */
function asPlanned(slice: Slice, plan: Pick<Plan, 'sliceKey'>, kept = false): Slice {
  return plan.sliceKey !== slice.key && (kept || slice.grouped?.from.includes(plan.sliceKey) === true)
    ? { ...slice, key: plan.sliceKey }
    : slice;
}

/** Whether the tracker shows this slice from more than one story: then no task is created for it. */
const fromSeveralStories = (slice: Pick<Slice, 'grouped'>): boolean => (slice.grouped?.from.length ?? 0) > 1;

/** Said on the page when the slice is no longer shown under the key something was kept under. */
const wasLine = (was: string, now: string, what: string, still: string): string =>
  `This slice was ${brief(was, 60)} when ${what}. It is shown under ${brief(now, 60)} now; ${still}.`;

async function pageOf(deps: Deps, slice: Slice, options: PageOptions = {}): Promise<PlanPageResponse> {
  const canWrite = deps.trackerWriter !== null;
  const [{ stored, damaged }, draft] = await Promise.all([
    readStoredPlan(deps, slice),
    options.drafting
      ? options.drafting.availability(deps, slice, options.user ?? null)
      : draftAvailability(deps, slice),
  ]);
  // A plan note that cannot be read is named with its story: it is left as it is, and a plan is kept beside it.
  const unread = damaged
    .slice(0, 3)
    .map(
      (one) =>
        `${brief(one.on, 60)} holds a plan note that could not be read (it is damaged, or was written by a newer version). It is left as it is, and feeds nothing; a plan kept now goes beside it.`,
    );
  if (!stored) return { canWrite, notices: unread, draft, plan: null };
  const hash = planHash(stored.plan);
  // Worked out now, not when the plan was written: the slice's examples may have changed since.
  const { findings, routes } = checkPlanRules(asPlanned(slice, stored.plan, stored.vouched), stored.plan);
  const approvalNote = await deps.tracker.getNote(slice.key, PLAN_APPROVAL_MARKER);
  // Every approval the slice's stories hold, the one written last first. An approval is of one
  // plan, by its hash: the one that names the plan shown is the plan's, wherever it is.
  const approvals = everyNote(approvalNote).flatMap((one) => {
    const named = one.text.match(/^Plan ([0-9a-f]{64}) approved\b/)?.[1];
    return named ? [{ hash: named, by: one.by, on: one.on, text: one.text }] : [];
  });
  const approval = approvals.find((one) => one.hash === hash) ?? approvals[0];
  const approved = approval?.hash;
  const notices: string[] = [...unread];
  if (stored.was !== null) {
    notices.push(wasLine(stored.was, slice.key, 'this plan was kept', 'the plan is still its plan'));
  }
  // Tickets the approval of this plan did not change, and what each still says of its reviewer.
  if (approval && approval.hash === hash) {
    notices.push(...readTicketsThatDiffer(approval.text).slice(0, 10).map(ticketDiffersSaid));
  }
  for (const other of stored.others.slice(0, 5)) {
    const whose = `${other.by ? ` by ${brief(other.by, 80)}` : ''}${other.at ? ` on ${other.at}` : ''}`;
    // An approval is never silently superseded by a newer plan that has none.
    notices.push(
      approvals.some((one) => one.hash === other.hash) && approved !== hash
        ? `An approved plan exists on ${brief(other.on, 60)} (kept${whose}); the plan shown is newer and is not approved. Nothing has been dropped: choose on this page which of the two is the slice\u2019s plan, or approve the one shown.`
        : `Another plan is kept on ${brief(other.on, 60)}${whose}. The plan shown${stored.on ? `, on ${brief(stored.on, 60)},` : ''} was kept last and is the one used; the other is left where it is. A person can choose on this page which is the slice\u2019s plan.`,
    );
  }
  // A plan taken up from another title arrives without its approval: an approval is only ever
  // the act of whoever approved, of the plan as it was theirs to approve. Said, with who
  // approved the original and when, for as long as the copy has none of its own.
  // One of the slice's own plans that a person chose: it is neither a copy nor taken up.
  if (stored.taken !== null && stored.of.length === 0) {
    notices.push(
      `This plan was chosen as the slice\u2019s plan by ${brief(stored.taken.by, 80)} on ${stored.taken.on}.`,
    );
  }
  if (stored.taken !== null && stored.of.length > 0 && approved !== hash) {
    const from = stored.of[0]?.split('#')[0] ?? null;
    const apart = (await deps.tracker.notesApart?.(slice.key)) ?? null;
    const was = apart?.notCounted.find(
      (note) =>
        note.marker === PLAN_APPROVAL_MARKER &&
        (note.part === hash || note.text.startsWith(`Plan ${hash} approved`)),
    );
    notices.push(
      `This plan was taken up by ${brief(stored.taken.by, 80)} on ${stored.taken.on}${from ? ` from ${brief(from, 60)}` : ''}${
        was
          ? `, where it was approved by ${brief(was.by ?? 'someone who was not recorded', 80)}${was.at ? ` on ${was.at.slice(0, 10)}` : ''}`
          : ''
      }. This copy is not approved: it needs its own approval.`,
    );
  }
  // An approval names no slice: its note says which key the slice had when it was given.
  const approvedAs = approved === hash ? wasKeptAs(approvalNote, slice.key, null) : null;
  if (approvedAs !== null) {
    notices.push(
      wasLine(
        approvedAs,
        slice.key,
        'its plan was approved',
        'the approval covers the plan it names and no other',
      ),
    );
  }
  // What is known of tasks already created for these task ids, also under a story that has
  // since left the slice: from the gate log and every approval.
  const approvalTexts = approvals.map((one) => one.text);
  const earlier =
    fromSeveralStories(slice) || approvalTexts.some((text) => TASK_UNDER_ANY.test(text))
      ? await earlierTasks(deps, slice, approvalTexts)
      : { known: new Map<string, Earlier[]>(), unchecked: false };
  // A story that has left the slice took its tasks with it: said, with where they are, whether
  // or not the plan is approved. Never moved.
  notices.push(...outOfView(slice, stored.plan, earlier.known));
  // Where each task would be created, for a slice shown from several stories: shown before
  // anything is created, and said back by the approval.
  let placement: Placement | null = null;
  if (fromSeveralStories(slice) && deps.trackerWriter?.createTasksUnder !== undefined) {
    try {
      placement = await placementOf(deps, slice, stored.plan, false, earlier);
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      notices.push(
        'Where each task of this plan would go could not be read just now: the stories of this slice could not be read. Read the page again before approving; approved as it is, no task would be created.',
      );
    }
  }
  // Approved already: offered only while a task of the plan is not known to have been created.
  const isApproved = approved === hash;
  if (placement && isApproved && placement.tasks.every((task) => task.already !== null)) placement = null;
  if (placement?.unchecked) {
    notices.push(
      'Earlier tasks could not be checked: the gate log of this slice could not be read just now, so it is not known whether a task of this plan was already created under a story that has since left. Each task is created only if you ask for it by name.',
    );
  }
  return {
    canWrite,
    notices,
    draft,
    plan: {
      plan: stored.plan,
      hash,
      ...(stored.on !== null ? { on: stored.on } : {}),
      submittedBy: stored.by,
      findings,
      routes,
      approval: approval ? { hash: approval.hash, by: approval.by, current: approval.hash === hash } : null,
      // Only of an approval of this very plan: names given for another version say nothing of this one.
      ...(approval && approval.hash === hash && readReviewers(approval.text).length > 0
        ? { reviewers: readReviewers(approval.text) }
        : {}),
      ...(placement
        ? {
            placement: {
              stories: placement.platforms.stories.map(({ key, platform }) => ({ key, platform })),
              tasks: placement.tasks.map((one) => ({
                ref: one.ref,
                under: one.under,
                platform: one.under === null ? null : one.platform,
                why: one.under === null ? unplacedWords(one) : null,
                ...(one.already ? { already: one.already } : {}),
              })),
              ...(placement.unchecked ? { unchecked: true } : {}),
              ...(isApproved ? { approved: true } : {}),
            },
          }
        : {}),
    },
  };
}

/** A task already created for one of a plan's task ids: its key and the story it was created under. */
interface Earlier {
  key: string;
  under: string;
}
/** What is known of the tasks already created for a slice's plan task ids. */
interface EarlierTasks {
  known: Map<string, Earlier[]>;
  /** True when the gate log could not be read: a task may have been created that is not known here. */
  unchecked: boolean;
}
type PlacedTask = TaskPlacement & {
  /** The task already created for this id, where one is known; `gone`: under a story that is no longer the slice's. */
  already: (Earlier & { gone: boolean }) | null;
};
interface Placement {
  platforms: StoryPlatforms;
  tasks: PlacedTask[];
  unchecked: boolean;
}

/** `T1 is CLAIM-41 under CLAIM-30`, as the gate log's lines about created tasks say it. */
const TASK_IS =
  /(?:^|[\s;:])([A-Za-z0-9._-]{1,40}) is ([A-Za-z][A-Za-z0-9_]*-\d+) under ([A-Za-z][A-Za-z0-9_]*-\d+)/g;
/** The gate-log lines that say which task was created under which story. No other line is read for it. */
const TASKS_LOGGED =
  /^(?:Tasks of plan [0-9a-f]{12}|Placed by hand by [^:]{1,80}|Second copy, chosen by [^:]{1,80}|Plan [0-9a-f]{12} (?:approval not finished|tasks not all created)): /;
/** A line of an approval's list of tasks: `  CLAIM-41 (T2) under CLAIM-31`, and what may follow it. */
const TASK_UNDER =
  /^\s*([A-Za-z][A-Za-z0-9_]*-\d+) \(([A-Za-z0-9._-]{1,40})\) under ([A-Za-z][A-Za-z0-9_]*-\d+)(?:, placed by hand)?(?:, a second copy)?$/;
const TASK_UNDER_ANY =
  /^\s*[A-Za-z][A-Za-z0-9_]*-\d+ \([A-Za-z0-9._-]{1,40}\) under [A-Za-z][A-Za-z0-9_]*-\d+/m;

/**
 * The tasks already created for this slice's plan task ids, by task id, from the two records
 * Rangefinder keeps: the gate log's lines of which task went under which story (written also
 * when an approval was not finished) and every approval note. The tracker's writer finds a task
 * under the slice's stories as they are now; this is what knows of one under a story that has
 * left. A gate log that cannot be read is said, never passed over.
 */
async function earlierTasks(
  deps: Pick<Deps, 'tracker'>,
  slice: Pick<Slice, 'key'>,
  approvals?: readonly string[],
): Promise<EarlierTasks> {
  const known = new Map<string, Earlier[]>();
  const add = (ref: string | undefined, key: string | undefined, under: string | undefined): void => {
    if (ref === undefined || key === undefined || under === undefined) return;
    const held = known.get(ref) ?? [];
    if (!held.some((one) => one.key === key)) known.set(ref, [...held, { key, under }]);
  };
  const texts =
    approvals ??
    everyNote(await deps.tracker.getNote(slice.key, PLAN_APPROVAL_MARKER)).map((one) => one.text);
  for (const text of texts) {
    for (const line of text.split('\n')) {
      const [, key, ref, under] = TASK_UNDER.exec(line) ?? [];
      add(ref, key, under);
    }
  }
  let unchecked = false;
  try {
    for (const entry of await readGateLog(deps, slice.key)) {
      if (!TASKS_LOGGED.test(entry.what)) continue;
      for (const [, ref, key, under] of entry.what.matchAll(TASK_IS)) add(ref, key, under);
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    unchecked = true;
  }
  return { known, unchecked };
}

/** The task known for an id: one under a story that is the slice's now, before one under a story that has left. */
function alreadyOf(
  known: ReadonlyMap<string, Earlier[]>,
  stories: ReadonlySet<string>,
  ref: string,
): PlacedTask['already'] {
  const held = known.get(ref) ?? [];
  const here = held.find((one) => stories.has(one.under));
  if (here) return { ...here, gone: false };
  const gone = held.find((one) => !stories.has(one.under));
  return gone ? { ...gone, gone: true } : null;
}

/**
 * Where each task of a plan would go for a slice shown from several stories, by the stories'
 * platforms and each platform's repos, with what is known of tasks already created for its task
 * ids; null where the tracker does not say (it never shows a slice that way, or this is no such
 * slice now). A repo that is no `owner/name` is no platform's. Rejects when the stories cannot
 * be read.
 */
async function placementOf(
  deps: Pick<Deps, 'tracker'>,
  slice: Pick<Slice, 'key'>,
  plan: Plan,
  fresh: boolean,
  earlier?: EarlierTasks,
): Promise<Placement | null> {
  const platforms = (await deps.tracker.storyPlatforms?.(slice.key, { fresh })) ?? null;
  if (!platforms || platforms.stories.length < 2) return null;
  const { known, unchecked } = earlier ?? (await earlierTasks(deps, slice));
  const stories = new Set(platforms.stories.map((story) => story.key));
  return {
    platforms,
    unchecked,
    tasks: placeTasks(
      platforms,
      plan.tasks.map((task) => ({ ref: task.id, repo: task.repo })),
    ).map((task) => ({ ...task, already: alreadyOf(known, stories, task.ref) })),
  };
}

/**
 * What to say when tasks already created for the plan's task ids sit under a story that is no
 * longer one of the slice's stories: they went with it, and are no longer among the slice's
 * tasks. One sentence for each such story, naming the tasks and where they are. Said whether or
 * not the plan is approved: it matters most when approval is offered. Nothing is moved, ever.
 */
function outOfView(
  slice: Pick<Slice, 'key' | 'grouped'>,
  plan: Plan,
  known: ReadonlyMap<string, Earlier[]>,
): string[] {
  const now = new Set(slice.grouped?.from ?? [slice.key]);
  const gone = new Map<string, string[]>();
  for (const task of plan.tasks) {
    const already = alreadyOf(known, now, task.id);
    if (!already?.gone) continue;
    gone.set(already.under, [...(gone.get(already.under) ?? []), `${task.id} (${already.key})`]);
  }
  return [...gone].slice(0, 5).map(([story, tasks]) => {
    const many = tasks.length > 1;
    return `${many ? 'Tasks' : 'A task'} already created for this plan ${many ? 'are' : 'is'} no longer in view here: ${tasks.slice(0, 20).join(', ')} ${many ? 'are' : 'is'} under ${brief(story, 60)}, which is no longer one of this slice’s stories. ${many ? 'They are' : 'It is'} still there in the tracker, under that story, and ${many ? 'are' : 'is'} not created again unless you ask for a second copy${many ? ' of each' : ''}. Rangefinder never moves a task from one story to another.`;
  });
}

/** The plan on a slice and what the rules say of it now. Reads only. */
export async function readPlanPage(
  deps: Deps,
  sliceKey: string,
  options: PageOptions = {},
): Promise<PlanPageResponse> {
  return pageOf(deps, await sliceOrFail(deps, sliceKey), options);
}

/** The plan in a text, for this slice, or the refusal that says why it is not one. */
function planOrFail(slice: Slice, text: string) {
  const read = parsePlanText(text);
  if (!read.ok) throw new PlanRequestError('bad_plan', 400, read.reason);
  if (read.plan.sliceKey !== slice.key) {
    throw new PlanRequestError(
      'bad_plan',
      400,
      `it is a plan for ${brief(read.plan.sliceKey, 60)}, not for this slice`,
    );
  }
  return read;
}

const leftOut = (ignored: readonly string[]): string[] =>
  ignored.length > 0
    ? [
        `Left out, because the plan format does not have them: ${ignored.map((name) => brief(name, 40)).join(', ')}.`,
      ]
    : [];

/**
 * What the rules say of a plan in a text, against the slice as it is now. Reads the slice and
 * nothing else, and writes nothing: no note, no gate line. So it works with writing switched off.
 */
export async function checkPlanText(deps: Deps, sliceKey: string, text: string): Promise<PlanCheckResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const read = planOrFail(slice, text);
  const { findings, routes } = checkPlanRules(slice, read.plan);
  return {
    notices: leftOut(read.ignored),
    plan: {
      plan: read.plan,
      hash: planHash(read.plan),
      submittedBy: null,
      findings,
      routes,
      approval: null,
    },
  };
}

/** Keeps a plan on the slice's ticket, in place of any plan already there. */
export async function submitPlan(
  deps: Deps,
  sliceKey: string,
  text: string,
  actor: User,
  options: PageOptions = {},
  shown?: PlanShown,
): Promise<PlanPageResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  writerOrFail(deps);
  const read = planOrFail(slice, text);
  const from = await madeFrom(deps, slice, shown);
  const before = await storedPlan(deps, slice);
  await keepPlan(deps, slice, read.plan, actor, from);
  // A plan from before notes said their slice stops being the one used with this write, and its
  // approval with it. Nothing is written over: it is said, in this answer, where they are.
  if (before?.legacy === true) {
    sayBeside(
      `The plan this slice had was written before notes said which slice they were for. It is no longer the one used, and neither is its approval: both are left as they are on ${brief(before.on ?? slice.key, 60)}, are named on the slice\u2019s page, and the plan can be taken up there.`,
    );
  }
  await recordGate(
    deps,
    slice.key,
    `Plan ${planHash(read.plan).slice(0, 12)} submitted (${plural(read.plan.tasks.length)})`,
    actor,
  );
  return { ...(await pageOf(deps, slice, { ...options, user: actor })), notices: leftOut(read.ignored) };
}

/**
 * What a save is made from: the plan the page showed must be the plan the slice holds now, by its
 * hash and the story it is on. Refused, with nothing written, when it is not: somebody chose
 * another plan, or kept a newer one, since the page was read. For a slice the tracker shows from
 * stories the page must say what it showed; the answer is then handed to the writer, which
 * checks it again at the moment it writes. Undefined when there is nothing to hold the write to.
 */
async function madeFrom(
  deps: Deps,
  slice: Slice,
  shown: PlanShown | undefined,
): Promise<{ id: string | null; spare?: string[] } | undefined> {
  // Where notes are not kept by a slice's title a save is what it always was: nothing more is
  // read for it, and it is held to nothing.
  if (!slice.grouped && deps.tracker.notesByTitle !== true) return undefined;
  deps.tracker.forgetNotes?.();
  const { stored, damaged } = await readStoredPlan(deps, slice);
  const now: PlanShown = { hash: stored ? planHash(stored.plan) : null, story: stored?.on ?? null };
  const same =
    shown !== undefined &&
    shown.hash === now.hash &&
    (shown.story === null || now.story === null || shown.story === now.story);
  // A slice of stories with a plan, and a save that does not say what it was made from: refused.
  if (!same && (shown !== undefined || stored !== null))
    throw new PlanRequestError('plan_changed', 409, PLAN_CHANGED);
  return stored?.vouched || slice.grouped || damaged.length > 0
    ? { id: stored?.id ?? null, spare: damaged.map((one) => one.id) }
    : undefined;
}

/**
 * The plan as it is written to the ticket. Compact, to leave the note's room to the plan, and with
 * every character the tracker would tidy away written as a JSON escape, so that what is read back
 * is the plan that was kept and has the same hash.
 */
function planNote(plan: Plan): string {
  return JSON.stringify(plan).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * The tasks an approval of this plan would create. Each ticket says what the task needs to be
 * verified and deployed (`ticketLines`): its tier and reason, its reviewer, whether it is dark
 * and behind which flag, how it is verified, stored data with its rollback, and any step made
 * by hand. `named` is null before an approval has named anybody.
 */
function tasksOf(plan: Plan, hash: string, named: readonly NamedReviewer[] | null = null): NewTask[] {
  return plan.tasks.map((task) => ({
    ref: task.id,
    title: task.title,
    description: clip(
      [
        task.changes,
        '',
        `Serves: ${task.examples.join(', ') || 'no example'}`,
        ...ticketLines(plan, task, named),
        `From plan ${hash.slice(0, 12)}, task ${task.id}.`,
      ].join('\n'),
    ),
    repo: task.repo,
    // On the task itself, so that a board can mark it without reading the plan.
    risk: taskTier(task).tier,
  }));
}

/** Refuses a plan whose tasks the tracker could never be asked to create, saying which and why. */
function tasksOrFail(plan: Plan, hash: string, named: readonly NamedReviewer[] | null = null): NewTask[] {
  if (plan.tasks.length > MAX_TASKS_PER_CALL) {
    throw new PlanRequestError(
      'bad_plan',
      400,
      `it has ${plan.tasks.length} tasks, and no more than ${MAX_TASKS_PER_CALL} can be created for one slice: a plan this size wants splitting`,
    );
  }
  const tasks = NewTasksSchema.safeParse(tasksOf(plan, hash, named));
  if (tasks.success) return tasks.data;
  const issue = tasks.error.issues[0];
  const at = typeof issue?.path[0] === 'number' ? plan.tasks[issue.path[0]]?.id : undefined;
  throw new PlanRequestError(
    'bad_plan',
    400,
    `its tasks cannot be created as they are: ${at ? `task ${brief(at, 40)}, ${brief(String(issue?.path[1] ?? ''), 40)}: ` : ''}${brief(issue?.message ?? '', 200)}`,
  );
}

/**
 * Writes the plan to the slice's ticket as the one plan note there. A plan that could not then be
 * read back as itself, or whose tasks could never be created, is refused and nothing is written.
 */
export async function keepPlan(
  deps: Deps,
  slice: Slice,
  plan: Plan,
  actor: User,
  /** The note the save was made from, where the tracker knows its notes by an id: see `madeFrom`. */
  from?: { id: string | null; spare?: string[] },
): Promise<void> {
  const writer = writerOrFail(deps);
  const hash = planHash(plan);
  tasksOrFail(plan, hash);
  const body = planNote(plan);
  if (body.length > MAX_NOTE_CHARS) {
    throw new PlanRequestError(
      'plan_too_long',
      400,
      'it is too long to keep on the ticket: a plan this size wants splitting',
    );
  }
  const back = parsePlanText(plainText(body));
  if (!back.ok || planHash(back.plan) !== hash) {
    throw new PlanRequestError('bad_plan', 400, 'it holds characters that cannot be kept on the ticket');
  }
  let kept: Awaited<ReturnType<typeof writer.upsertNote>>;
  try {
    kept = await writer.upsertNote(slice.key, {
      marker: PLAN_MARKER,
      text: body,
      actor,
      ...(from !== undefined && from.id !== undefined ? { from: { id: from.id } } : {}),
      // A plan note that could not be read is somebody's: never the one replaced.
      ...(from?.spare && from.spare.length > 0 ? { spare: from.spare } : {}),
    });
  } catch (error) {
    if (error instanceof SliceStoriesRefusedError && error.code === 'changed_since_read') {
      throw new PlanRequestError('plan_changed', 409, PLAN_CHANGED);
    }
    throw error;
  }
  if (!kept) throw new PlanRequestError('slice_not_found', 404);
}

const clip = (text: string): string =>
  text.length <= MAX_NOTE_CHARS
    ? text
    : `${text.slice(0, MAX_NOTE_CHARS - 40)}\n(cut: too long to keep whole)`;

/** What became of the tasks of a plan approved for a slice shown from several stories. */
export interface PlacedTasks {
  created: PlacedRefKey[];
  existing: PlacedRefKey[];
  /** The task ids a person placed by hand: the plan's repo led to no one story. */
  byHand: string[];
  /** The tasks the person left uncreated, each with why it had no story. */
  left: Array<{ ref: string; why: string }>;
  /** The task ids created as a second copy, by the person's say: one is already under a story that has left. */
  second: string[];
  /** The tasks not created again: each is already there under a story that has left the slice. */
  kept: Array<{ ref: string; key: string; under: string }>;
  /** True when earlier tasks could not be checked, and each task created was asked for by name. */
  unchecked: boolean;
  /** Each of the slice's stories with its platform, as they were read for the approval. */
  stories: ReadonlyArray<{ key: string; platform: string }>;
  /** False when a gate-log line about these tasks could not be written. */
  logged: boolean;
}

export interface ApprovalResult {
  hash: string;
  created: TaskRefKey[];
  existing: TaskRefKey[];
  /** False when the tasks were created but the approval note could not be written. */
  recorded: boolean;
  /** True when no task was created because the slice is shown from several stories. */
  noTasks?: boolean;
  /** For a slice shown from several stories whose tasks were placed: which went under which story. */
  placed?: PlacedTasks;
  /** For each existing task whose ticket says another reviewer than this approval names: a sentence saying so. */
  ticketsDiffer?: string[];
}

const refused = (reason: string = PLACEMENT_CHANGED): PlanRequestError =>
  new PlanRequestError('placement_changed', 409, reason);

/**
 * `T1 is CLAIM-41 under CLAIM-30 (ios)`: one task, the story it is under and that story's
 * platform, as the writer read it at the write where it said, and as it was read for the
 * placing otherwise.
 */
const placedWords = (task: PlacedRefKey, stories: PlacedTasks['stories']): string => {
  const platform = task.platform ?? stories.find((story) => story.key === task.under)?.platform;
  return `${task.ref} is ${task.key} under ${task.under}${platform ? ` (${platform})` : ''}`;
};

/** Lines of at most `max` characters, each begun with `lead`, that between them say every part. */
function linesOf(lead: string, parts: readonly string[], max = 280): string[] {
  const lines: string[] = [];
  let line = '';
  for (const part of parts) {
    if (line !== '' && lead.length + line.length + part.length + 2 > max) {
      lines.push(`${lead}${line}`);
      line = '';
    }
    line = line === '' ? part : `${line}; ${part}`;
  }
  if (line !== '') lines.push(`${lead}${line}`);
  return lines;
}

/** A name as it is written inside a gate-log line: one bounded run of words with no colon. */
const named = (person: User): string => brief(person.name.replace(/[:：꞉∶﹕]/g, ' '), 80);

/**
 * The tasks of a plan for a slice shown from several stories, each created under the story the
 * person's saying names for it. It must say, for every task, what the slice gives now:
 * - a task the slice places (one story whose platform has its repo): that story, and not as a
 *   pick by hand;
 * - a task the slice does not place: null to leave it, or a story of the slice the person
 *   picked by hand (`byHand`); a story sent without that is a placing the slice no longer gives;
 * - a task held back (already created under a story that has left the slice; or any task while
 *   earlier tasks could not be checked): null, unless the person asked for it by name (`again`).
 * Anything else and nothing is created. The tracker's writer then checks each story, and its
 * platform, against a reading of its own made at the write. When the tracker fails part of the
 * way it is said which tasks were created and which were not, in the answer and in the gate
 * log, and asking again creates the rest and nothing twice.
 */
async function createPlaced(
  deps: Deps,
  slice: Slice,
  plan: Plan,
  hash: string,
  wanted: readonly NewTask[],
  said: PlacingSaid,
  person: User,
  /** How the act is named when it is not finished: an approval, or a creating of tasks afterwards. */
  act: { unfinished: string; then: string },
): Promise<PlacedTasks> {
  const writer = writerOrFail(deps);
  if (!fromSeveralStories(slice) || writer.createTasksUnder === undefined) throw refused();
  // Read now: what the page showed may be minutes old.
  deps.tracker.forgetNotes?.();
  const found = await placementOf(deps, slice, plan, true);
  if (!found) throw refused();
  const { placing } = said;
  const stories = new Map(found.platforms.stories.map((story) => [story.key, story.platform]));
  const known = new Set(found.tasks.map((task) => task.ref));
  const byHand = new Set(said.byHand ?? []);
  const again = new Set(said.again ?? []);
  if ([...Object.keys(placing), ...byHand, ...again].some((ref) => !known.has(ref))) throw refused();
  const under = new Map<string, string>();
  const placed: PlacedTasks = {
    created: [],
    existing: [],
    byHand: [],
    left: [],
    second: [],
    kept: [],
    unchecked: found.unchecked,
    stories: found.platforms.stories,
    logged: true,
  };
  for (const task of found.tasks) {
    // Every task is spoken for, one way or the other: none is created, or left, by default.
    if (!Object.hasOwn(placing, task.ref)) throw refused();
    const chosen = placing[task.ref] ?? null;
    const gone = task.already?.gone === true ? task.already : null;
    const held = gone !== null || found.unchecked;
    // Asked for by name where nothing holds the task back: not what the page can have shown.
    if (again.has(task.ref) && !held) throw refused();
    if (held && !again.has(task.ref)) {
      // Held back, and not asked for: never created, whatever was sent for it.
      if (chosen !== null) throw refused(gone !== null ? HELD_BACK : UNCHECKED);
      if (byHand.has(task.ref)) throw refused();
      if (gone !== null) placed.kept.push({ ref: task.ref, key: gone.key, under: gone.under });
      else if (task.already === null) {
        placed.left.push({
          ref: task.ref,
          why: 'earlier tasks could not be checked, and it was not asked for',
        });
      }
      continue;
    }
    if (task.under !== null) {
      // The slice places it: the page showed that story, and no choice.
      if (byHand.has(task.ref) || chosen !== task.under) throw refused();
      under.set(task.ref, task.under);
    } else if (chosen === null) {
      if (byHand.has(task.ref)) throw refused();
      // One already there under a story of the slice is not "left": it is there.
      if (task.already === null) placed.left.push({ ref: task.ref, why: unplacedWords(task) });
      continue;
    } else {
      // A story for a task the slice does not place is the person's pick, or it is a placing
      // the slice no longer gives: it is never taken for a pick the person did not make.
      if (!byHand.has(task.ref) || !stories.has(chosen)) throw refused();
      under.set(task.ref, chosen);
      placed.byHand.push(task.ref);
    }
    if (gone !== null) placed.second.push(task.ref);
  }
  const create = wanted.flatMap((task) => {
    const story = under.get(task.ref);
    const platform = story === undefined ? undefined : stories.get(story);
    return story === undefined || platform === undefined ? [] : [{ ...task, under: story, platform }];
  });
  if (create.length === 0) return placed;
  let made: Awaited<ReturnType<NonNullable<typeof writer.createTasksUnder>>>;
  try {
    made = await writer.createTasksUnder(slice.key, create, person);
  } catch (error) {
    // The stories changed between the reading and the write, in which stories there are or in
    // the platform of one: the writer, by its own reading, created nothing.
    if (
      error instanceof SliceStoriesRefusedError &&
      ['not_a_story', 'grouping_changed', 'story_platform_changed'].includes(error.code)
    ) {
      throw refused(`${error.reason} Nothing was created.`);
    }
    throw error;
  }
  if (!made) throw new PlanRequestError('slice_not_found', 404);
  placed.created = made.created;
  placed.existing = made.existing;
  if (made.failed.length > 0) {
    const there = [...made.created, ...made.existing].map((task) => placedWords(task, placed.stories));
    const not = made.failed.map((ref) => brief(ref, 40)).join(', ');
    let logged = true;
    for (const line of linesOf(`Plan ${hash.slice(0, 12)} ${act.unfinished}: `, [
      ...there,
      `not created: ${not}`,
    ])) {
      logged = (await recordGate(deps, slice.key, line, person)) && logged;
    }
    throw new PlanRequestError(
      'tasks_not_all_created',
      502,
      `Created: ${keysUnder(made.created) || 'none'}. Not created, because the tracker failed part of the way: ${not}. ${act.then}: a task already created is never created twice.${
        logged
          ? ''
          : ' The gate-log line that says this could not be written, so the slice’s page will not know of the task created if its story later leaves the slice.'
      }`,
    );
  }
  return placed;
}

const keysUnder = (tasks: readonly PlacedRefKey[]): string =>
  tasks.map((task) => `${task.key} (${task.ref}) under ${task.under}`).join(', ');

/** How many tasks were created, were there, were left and were not created again, as one clause. */
const counted = (placed: PlacedTasks): string =>
  `${plural(placed.created.length)} created, ${placed.existing.length} already there${
    placed.left.length > 0 ? `, ${placed.left.length} left uncreated` : ''
  }${placed.kept.length > 0 ? `, ${placed.kept.length} not created again` : ''}${
    placed.unchecked ? ' (earlier tasks could not be checked)' : ''
  }`;

/**
 * The gate-log lines for the tasks of a slice shown from several stories: which task went under
 * which story, with the platform as read at the write; which were placed by hand and by whom;
 * which are a second copy and who chose that; which were not created again; which were left.
 * False when a line could not be written.
 */
async function logPlaced(
  deps: Deps,
  slice: Slice,
  hash: string,
  placed: PlacedTasks,
  person: User,
): Promise<boolean> {
  const { stories } = placed;
  const hand = new Set(placed.byHand);
  const second = new Set(placed.second);
  const there = [...placed.created, ...placed.existing];
  const lines = [
    ...linesOf(
      `Tasks of plan ${hash.slice(0, 12)}: `,
      there
        .filter((task) => !hand.has(task.ref) && !second.has(task.ref))
        .map((task) => placedWords(task, stories)),
    ),
    ...linesOf(
      `Placed by hand by ${named(person)}: `,
      there
        .filter((task) => hand.has(task.ref) && !second.has(task.ref))
        .map((task) => placedWords(task, stories)),
    ),
    ...linesOf(
      `Second copy, chosen by ${named(person)}: `,
      there.filter((task) => second.has(task.ref)).map((task) => placedWords(task, stories)),
    ),
    ...linesOf(
      'Not created again: ',
      placed.kept.map(
        (one) => `${one.ref} (already ${one.key} under ${one.under}, which is no longer one of the stories)`,
      ),
    ),
    ...linesOf(
      'Left uncreated: ',
      placed.left.map((one) => `${one.ref} (${one.why})`),
    ),
  ];
  let logged = true;
  for (const line of lines) logged = (await recordGate(deps, slice.key, line, person)) && logged;
  return logged;
}

/** Refuses a plan that is not a plan for this slice as it is now, in the rules' own words. */
function forSliceOrFail(slice: Slice, plan: Plan, kept: boolean): void {
  const blocking = checkPlanRules(asPlanned(slice, plan, kept), plan).findings.filter(
    (finding) => finding.code === 'wrong_slice' || finding.code === 'stale_plan',
  );
  if (blocking.length > 0) {
    throw new PlanRequestError(
      'plan_not_for_slice',
      409,
      blocking
        .map((finding) => brief(finding.message, 300))
        .slice(0, 3)
        .join(' '),
    );
  }
}

/**
 * One person approves one plan: its tasks are created under the slice and the approval is recorded
 * on the ticket with the plan's hash. Refused when the plan is not a plan for this slice as it is
 * now; every other finding is advice the person may overrule. Sets no status, assigns nobody, and
 * leaves alone any task already created for the plan.
 *
 * For a slice shown from several stories no task is created unless the approval says where each
 * goes (`said`): then each is created under the story named for it, as `createPlaced` has it.
 */
export async function approvePlan(
  deps: Deps,
  slice: Slice,
  plan: Plan,
  person: User,
  /** True when the plan is the one kept on the slice, which the tracker vouches was made for it. */
  kept = false,
  said?: PlacingSaid,
  /** Who reviews each medium and high task, as the approving person says: see `settleReviewers`. */
  reviewers: ReviewersSaid = {},
): Promise<ApprovalResult> {
  const writer = writerOrFail(deps);
  forSliceOrFail(slice, plan, kept);
  const hash = planHash(plan);
  // Before anything is created: a high-tier task with no named reviewer asks for a line saying
  // why. With the line the approval goes ahead; it is asked for, and never prevents.
  let named: NamedReviewer[];
  try {
    named = settleReviewers(plan, reviewers);
  } catch (error) {
    if (!(error instanceof ReviewersRefused)) throw error;
    throw new PlanRequestError(error.code, 409, error.reason, error.tasks);
  }
  const wanted = tasksOrFail(plan, hash, named);
  // For a slice shown from several stories no task is created by the plain way: which story
  // owns each is said by the approval, or nothing is created. The tracker's writer refuses too,
  // should the stories have changed since.
  let result: Awaited<ReturnType<typeof writer.createTasks>>;
  let noTasks = fromSeveralStories(slice);
  let placed: PlacedTasks | null = null;
  if (said !== undefined) {
    placed = await createPlaced(deps, slice, plan, hash, wanted, said, person, {
      unfinished: 'approval not finished',
      then: 'The approval was not recorded. Approve again',
    });
    noTasks = false;
    result = { created: placed.created, existing: placed.existing };
  } else if (noTasks) {
    result = { created: [], existing: [] };
  } else {
    try {
      result = await writer.createTasks(slice.key, wanted, person);
    } catch (error) {
      if (!(error instanceof SliceStoriesRefusedError) || error.code !== 'grouped_tasks') throw error;
      noTasks = true;
      result = { created: [], existing: [] };
    }
  }
  if (!result) throw new PlanRequestError('slice_not_found', 404);

  // An approval is of one plan, by its hash: it is its own note, beside the plan it approves, and
  // approving another plan never writes over it.
  const beside = (await storedPlan(deps, slice))?.on ?? undefined;
  // A note under the approval's marker that does not read as an approval is somebody's, or
  // damaged: it is never the one this approval is written over, whatever plan it says it is of.
  const approvalsNow = everyNote(await deps.tracker.getNote(slice.key, PLAN_APPROVAL_MARKER));
  const spare = approvalsNow.flatMap((one) =>
    one.id !== undefined && !/^Plan [0-9a-f]{64} approved\b/.test(one.text) ? [one.id] : [],
  );
  // A task that was already there keeps the ticket it was created with: where that says another
  // reviewer than this approval names, it is said, task by task, and the ticket is left as it is.
  const differs = ticketsThatDiffer(
    approvalsNow.map((one) => one.text),
    result.existing,
    named,
  );
  const tasksSaid = (): string[] => {
    if (noTasks) return [GROUPED_TASKS_REFUSED];
    if (placed === null) {
      return [
        'Tasks:',
        ...[...result.created, ...result.existing].map((task) => `  ${task.key} (${task.ref})`),
      ];
    }
    // Which task is under which story: what the slice's page reads when a story later leaves.
    const hand = new Set(placed.byHand);
    const second = new Set(placed.second);
    const there = [...placed.created, ...placed.existing];
    return [
      ...(there.length > 0
        ? [
            'Tasks:',
            ...there.map(
              (task) =>
                `  ${task.key} (${task.ref}) under ${task.under}${hand.has(task.ref) ? ', placed by hand' : ''}${second.has(task.ref) ? ', a second copy' : ''}`,
            ),
          ]
        : ['No task was created.']),
      ...(placed.kept.length > 0
        ? [
            `Not created again: ${placed.kept.map((one) => `${one.ref} (already ${one.key}, with ${one.under}, which is no longer one of the stories)`).join('; ')}.`,
          ]
        : []),
      ...(placed.left.length > 0
        ? [`Left uncreated: ${placed.left.map((one) => `${one.ref} (${one.why})`).join('; ')}.`]
        : []),
    ];
  };
  const approval = await writer.upsertNote(slice.key, {
    marker: PLAN_APPROVAL_MARKER,
    part: hash,
    ...(spare.length > 0 ? { spare } : {}),
    ...(beside !== undefined ? { beside } : {}),
    actor: person,
    text: clip(
      [
        `Plan ${hash} approved by ${brief(person.name, 80)} on ${deps.clock.now().toISOString().slice(0, 10)}.`,
        'If the plan changes, this approval no longer covers it.',
        '',
        ...tasksSaid(),
        // Who reviews each medium and high task, decided now: the names are kept here.
        ...reviewerNoteLines(named),
        // What each ticket that was not changed still says: read by the next approval, and by the page.
        ...ticketNoteLines(differs),
      ].join('\n'),
    ),
  });
  // Logged only when the approval itself was recorded: until then the person is asked to approve again.
  if (approval !== null) {
    await recordGate(
      deps,
      slice.key,
      noTasks
        ? `Plan ${hash.slice(0, 12)} approved: no task created (the slice is shown from several stories)`
        : `Plan ${hash.slice(0, 12)} approved: ${
            placed !== null
              ? counted(placed)
              : `${plural(result.created.length)} created, ${result.existing.length} already there`
          }`,
      person,
    );
  }
  // Who was named, and why a task has nobody, where the approver said: in the gate log too.
  if (approval !== null && named.length > 0) {
    for (const line of linesOf(`Plan ${hash.slice(0, 12)} reviewers: `, reviewerLogParts(named))) {
      await recordGate(deps, slice.key, line, person);
    }
  }
  for (const one of differs.slice(0, 10)) {
    await recordGate(deps, slice.key, `Plan ${hash.slice(0, 12)}: ${ticketDiffersLogged(one)}`, person);
  }
  // The tasks that were created are logged whether or not the approval was recorded: the page
  // must know of them if their story later leaves the slice.
  if (placed !== null) placed.logged = await logPlaced(deps, slice, hash, placed, person);
  return {
    hash,
    created: result.created,
    existing: result.existing,
    recorded: approval !== null,
    ...(noTasks ? { noTasks: true } : {}),
    ...(placed !== null ? { placed } : {}),
    ...(differs.length > 0 ? { ticketsDiffer: differs.map(ticketDiffersSaid) } : {}),
  };
}

const plural = (n: number): string => `${n} task${n === 1 ? '' : 's'}`;

/** What an approval did, in sentences. A task already there for its id is never changed, and that is said. */
export function approvalNotices(result: ApprovalResult): string[] {
  const { placed } = result;
  const keys = (tasks: TaskRefKey[]) =>
    placed ? keysUnder(tasks as PlacedRefKey[]) : tasks.map((task) => `${task.key} (${task.ref})`).join(', ');
  const lines: string[] = [...(result.ticketsDiffer ?? [])];
  if (result.noTasks === true) return [GROUPED_TASKS_REFUSED, ...lines];
  if (result.created.length > 0)
    lines.push(`Created ${plural(result.created.length)}: ${keys(result.created)}.`);
  if (result.existing.length > 0) {
    lines.push(
      `${result.created.length === 0 ? 'No task was created. ' : ''}Already there for the same task ids, and left as they are: ${keys(result.existing)}. If this plan changes what they do, edit them in the tracker.`,
    );
  }
  if (placed && placed.kept.length > 0) {
    lines.push(
      `Not created again: ${placed.kept.map((task) => `${task.ref} is already ${task.key} under ${task.under}`).join('; ')}, which ${placed.kept.length === 1 ? 'is' : 'are'} no longer among this slice\u2019s stories.`,
    );
  }
  if (placed && !placed.logged) {
    lines.push(
      'A gate-log line about these tasks could not be written, so the slice\u2019s page may not know of a task created here if its story later leaves the slice.',
    );
  }
  if (placed && placed.left.length > 0) {
    const one = placed.left.length === 1;
    lines.push(
      `Not created, as you chose: ${placed.left.map((task) => `${task.ref} (${task.why})`).join('; ')}. Create ${one ? 'it' : 'them'} in the tracker if ${one ? 'it is' : 'they are'} wanted.`,
    );
  }
  return lines;
}

/** Approves the plan kept on the slice, provided it is still the version the person was shown. */
export async function approveStoredPlan(
  deps: Deps,
  sliceKey: string,
  hash: string,
  actor: User,
  options: PageOptions = {},
  story?: string | null,
  /** For a slice shown from several stories: where each task goes, as the page showed and the person chose. */
  said?: PlacingSaid,
  reviewers: ReviewersSaid = {},
): Promise<PlanPageResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  writerOrFail(deps);
  deps.tracker.forgetNotes?.();
  const stored = await storedPlan(deps, slice);
  if (!stored) throw new PlanRequestError('no_plan', 409);
  // Approval is for exactly what was on the screen. If the plan was replaced meanwhile, or another
  // story's plan was chosen, look again.
  if (planHash(stored.plan) !== hash) throw new PlanRequestError('plan_changed', 409);
  if (story != null && stored.on !== null && story !== stored.on) {
    throw new PlanRequestError('plan_changed', 409, PLAN_CHANGED);
  }
  const result = await approvePlan(deps, slice, stored.plan, actor, stored.vouched, said, reviewers);
  if (!result.recorded) {
    throw new PlanRequestError(
      'approval_not_recorded',
      502,
      result.noTasks === true
        ? 'The approval could not be recorded on the ticket. Approve again.'
        : 'The tasks were created, but the approval could not be recorded on the ticket. Approve again.',
    );
  }
  const page = await pageOf(deps, slice, { ...options, user: actor });
  // Said once: the page reads the same of the tickets from the approval note just written.
  return { ...page, notices: [...new Set([...approvalNotices(result), ...page.notices])] };
}

/**
 * Creates the tasks of a plan that is already approved, for a slice shown from several stories:
 * what an approval made without saying where the tasks go (from the command line, by an older
 * page) left undone, and the tasks a person left uncreated. The same saying and the same rules
 * as at approval; the approval itself is not written again, and nobody approves anything by it.
 */
export async function createStoredPlanTasks(
  deps: Deps,
  sliceKey: string,
  hash: string,
  actor: User,
  said: PlacingSaid,
  options: PageOptions = {},
  story?: string | null,
): Promise<PlanPageResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  writerOrFail(deps);
  deps.tracker.forgetNotes?.();
  const stored = await storedPlan(deps, slice);
  if (!stored) throw new PlanRequestError('no_plan', 409);
  if (planHash(stored.plan) !== hash) throw new PlanRequestError('plan_changed', 409);
  if (story != null && stored.on !== null && story !== stored.on) {
    throw new PlanRequestError('plan_changed', 409, PLAN_CHANGED);
  }
  const approvalOf = everyNote(await deps.tracker.getNote(slice.key, PLAN_APPROVAL_MARKER)).find(
    (one) => one.text.match(/^Plan ([0-9a-f]{64}) approved\b/)?.[1] === hash,
  );
  const approvedIt = approvalOf !== undefined;
  if (!approvedIt) {
    throw new PlanRequestError(
      'plan_not_approved',
      409,
      'This plan is not approved, so its tasks cannot be created yet. Nothing was created. Approve the plan first.',
    );
  }
  forSliceOrFail(slice, stored.plan, stored.vouched);
  // The reviewers are those the approval named: nobody is named, or asked, by creating tasks.
  const wanted = tasksOrFail(stored.plan, hash, readReviewers(approvalOf.text));
  const placed = await createPlaced(deps, slice, stored.plan, hash, wanted, said, actor, {
    unfinished: 'tasks not all created',
    then: 'Create the tasks again',
  });
  await recordGate(deps, slice.key, `Plan ${hash.slice(0, 12)}, already approved: ${counted(placed)}`, actor);
  placed.logged = await logPlaced(deps, slice, hash, placed, actor);
  const page = await pageOf(deps, slice, { ...options, user: actor });
  const result: ApprovalResult = {
    hash,
    created: placed.created,
    existing: placed.existing,
    recorded: true,
    placed,
  };
  return { ...page, notices: [...approvalNotices(result), ...page.notices] };
}

/**
 * Who might review each medium and high task of the plan kept on the slice: for the person about
 * to approve it, and only where a plan can be approved at all. Reads source control; writes nothing.
 */
export async function readReviewerSuggestions(
  deps: Deps,
  sliceKey: string,
): Promise<PlanReviewerSuggestions> {
  const slice = await sliceOrFail(deps, sliceKey);
  writerOrFail(deps);
  const stored = await storedPlan(deps, slice);
  if (!stored) throw new PlanRequestError('no_plan', 409);
  // Kept for a minute by the plan's hash: a reload, or a second look, asks source control nothing more.
  return suggestReviewers(deps, stored.plan, planHash(stored.plan));
}
