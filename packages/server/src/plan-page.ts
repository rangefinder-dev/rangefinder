import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  checkPlanRules,
  type Plan,
  type PlanPageResponse,
  planHash,
  type Slice,
  type User,
} from '@rangefinder-dev/core';
import { parsePlanText } from '@rangefinder-dev/plan';
import { MAX_NOTE_CHARS, type TaskRefKey } from '@rangefinder-dev/ports';
import { ZodError, z } from 'zod';

/** The notes Rangefinder keeps on a slice's ticket for its plan. One of each, replaced in place. */
export const PLAN_MARKER = 'plan';
export const PLAN_APPROVAL_MARKER = 'plan-approval';

export const PlanSubmitSchema = z.strictObject({ text: z.string().min(1).max(200_000) });
export const PlanApproveSchema = z.strictObject({ hash: z.string().regex(/^[0-9a-f]{64}$/) });

type Code = 'slice_not_found' | 'bad_plan' | 'writes_off' | 'no_plan' | 'plan_changed' | 'plan_not_for_slice';

/** Why a request about a plan could not be carried out. `code` is what the API answers with. */
export class PlanRequestError extends Error {
  constructor(
    readonly code: Code,
    readonly status: 400 | 404 | 409,
    /** One plain sentence a page can show, for the refusals that need explaining. */
    readonly reason?: string,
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

/** The plan kept on the slice, or null when there is none or the note no longer holds one. */
async function storedPlan(deps: Deps, slice: Slice): Promise<{ plan: Plan; by: string | null } | null> {
  const note = await deps.tracker.getNote(slice.key, PLAN_MARKER);
  if (!note) return null;
  const read = parsePlanText(note.text);
  // A note someone has edited by hand into something else is no plan. It is not a failure of the page.
  if (!read.ok || read.plan.sliceKey !== slice.key) return null;
  return { plan: read.plan, by: note.by };
}

async function pageOf(deps: Deps, slice: Slice): Promise<PlanPageResponse> {
  const canWrite = deps.trackerWriter !== null;
  const stored = await storedPlan(deps, slice);
  if (!stored) return { canWrite, plan: null };
  const hash = planHash(stored.plan);
  // Worked out now, not when the plan was written: the slice's examples may have changed since.
  const { findings, routes } = checkPlanRules(slice, stored.plan);
  const approvalNote = await deps.tracker.getNote(slice.key, PLAN_APPROVAL_MARKER);
  const approved = approvalNote?.text.match(/^Plan ([0-9a-f]{64}) approved\b/)?.[1];
  return {
    canWrite,
    plan: {
      plan: stored.plan,
      hash,
      submittedBy: stored.by,
      findings,
      routes,
      approval: approved
        ? { hash: approved, by: approvalNote?.by ?? null, current: approved === hash }
        : null,
    },
  };
}

/** The plan on a slice and what the rules say of it now. Reads only. */
export async function readPlanPage(deps: Deps, sliceKey: string): Promise<PlanPageResponse> {
  return pageOf(deps, await sliceOrFail(deps, sliceKey));
}

/** Keeps a plan on the slice's ticket, in place of any plan already there. */
export async function submitPlan(
  deps: Deps,
  sliceKey: string,
  text: string,
  actor: User,
): Promise<PlanPageResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  writerOrFail(deps);
  const read = parsePlanText(text);
  if (!read.ok) throw new PlanRequestError('bad_plan', 400, read.reason);
  if (read.plan.sliceKey !== slice.key) {
    throw new PlanRequestError(
      'bad_plan',
      400,
      `it is a plan for ${brief(read.plan.sliceKey, 60)}, not for this slice`,
    );
  }
  await keepPlan(deps, slice, read.plan, actor);
  return pageOf(deps, slice);
}

/** Writes the plan to the slice's ticket as the one plan note there. */
export async function keepPlan(deps: Deps, slice: Slice, plan: Plan, actor: User): Promise<void> {
  const writer = writerOrFail(deps);
  const body = JSON.stringify(plan, null, 1);
  if (body.length > MAX_NOTE_CHARS) {
    throw new PlanRequestError(
      'bad_plan',
      400,
      'it is too long to keep on the ticket: a plan this size wants splitting',
    );
  }
  const kept = await writer.upsertNote(slice.key, { marker: PLAN_MARKER, text: body, actor });
  if (!kept) throw new PlanRequestError('slice_not_found', 404);
}

const clip = (text: string): string =>
  text.length <= MAX_NOTE_CHARS
    ? text
    : `${text.slice(0, MAX_NOTE_CHARS - 40)}\n(cut: too long to keep whole)`;

export interface ApprovalResult {
  hash: string;
  created: TaskRefKey[];
  existing: TaskRefKey[];
  /** False when the tasks were created but the approval note could not be written. */
  recorded: boolean;
}

/**
 * One person approves one plan: its tasks are created under the slice and the approval is recorded
 * on the ticket with the plan's hash. Refused when the plan is not a plan for this slice as it is
 * now; every other finding is advice the person may overrule. Sets no status, assigns nobody, and
 * leaves alone any task already created for the plan.
 */
export async function approvePlan(
  deps: Deps,
  slice: Slice,
  plan: Plan,
  person: User,
): Promise<ApprovalResult> {
  const writer = writerOrFail(deps);
  const blocking = checkPlanRules(slice, plan).findings.filter(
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
  const hash = planHash(plan);
  let result: Awaited<ReturnType<typeof writer.createTasks>>;
  try {
    result = await writer.createTasks(
      slice.key,
      plan.tasks.map((task) => ({
        ref: task.id,
        title: task.title,
        description: clip(
          [
            task.changes,
            '',
            `Serves: ${task.examples.join(', ') || 'no example'}`,
            `Merges dark: ${task.mergesDark ? 'yes' : 'no'}`,
            `From plan ${hash.slice(0, 12)}, task ${task.id}.`,
          ].join('\n'),
        ),
        repo: task.repo,
      })),
      person,
    );
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    const issue = error.issues[0];
    throw new PlanRequestError(
      'bad_plan',
      400,
      `its tasks cannot be created as they are: ${brief(issue?.path.join('.') ?? '', 80)}: ${brief(issue?.message ?? '', 200)}`,
    );
  }
  if (!result) throw new PlanRequestError('slice_not_found', 404);

  const approval = await writer.upsertNote(slice.key, {
    marker: PLAN_APPROVAL_MARKER,
    actor: person,
    text: clip(
      [
        `Plan ${hash} approved by ${brief(person.name, 80)} on ${deps.clock.now().toISOString().slice(0, 10)}.`,
        'If the plan changes, this approval no longer covers it.',
        '',
        'Tasks:',
        ...[...result.created, ...result.existing].map((task) => `  ${task.key} (${task.ref})`),
      ].join('\n'),
    ),
  });
  return { hash, created: result.created, existing: result.existing, recorded: approval !== null };
}

/** Approves the plan kept on the slice, provided it is still the version the person was shown. */
export async function approveStoredPlan(
  deps: Deps,
  sliceKey: string,
  hash: string,
  actor: User,
): Promise<PlanPageResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  writerOrFail(deps);
  const stored = await storedPlan(deps, slice);
  if (!stored) throw new PlanRequestError('no_plan', 409);
  // Approval is for exactly what was on the screen. If the plan was replaced meanwhile, look again.
  if (planHash(stored.plan) !== hash) throw new PlanRequestError('plan_changed', 409);
  await approvePlan(deps, slice, stored.plan, actor);
  return pageOf(deps, slice);
}
