import type { Deps } from '@rangefinder-dev/compose';
import { planHash, type RiskTier, type Task, taskTier } from '@rangefinder-dev/core';
import { everyNote, findMentions, PortUnavailableError, type PullRequest } from '@rangefinder-dev/ports';
import { type ReviewRoute, routeForReview } from '@rangefinder-dev/review';
import { PLAN_APPROVAL_MARKER, storedPlan } from './plan-page.js';
import { readReviewers } from './plan-reviewers.js';

const MAX_KEYS_TRIED = 10;

/** Said when the tracker cannot be asked: the review stands without its route. */
export const ROUTE_TRACKER_DOWN =
  'The tracker could not be reached, so the risk tier of this change is not known.';

/** The task a pull request names: the first of the keys in its title, branch and description that is a task. */
async function taskOf(deps: Pick<Deps, 'tracker'>, pullRequest: PullRequest): Promise<Task | null> {
  const text = `${pullRequest.title}\n${pullRequest.headRef}\n${pullRequest.body}`.slice(0, 50_000);
  const candidates = [
    ...new Set(Array.from(text.matchAll(/[A-Za-z][A-Za-z0-9_]*-\d+/g), (m) => m[0].toUpperCase())),
  ];
  const keys = findMentions(text, candidates).slice(0, MAX_KEYS_TRIED);
  if (keys.length === 0) return null;
  const { slices } = await deps.tracker.listSlices({});
  const { tasks } = await deps.tracker.listTasksFor(slices.map((slice) => slice.key));
  for (const key of keys) {
    const task = tasks.find((held) => held.key.toUpperCase() === key);
    if (task) return task;
  }
  return null;
}

/**
 * What a review asks of people for one pull request, by the risk tier of the task it names.
 *
 * The task is the one the pull request mentions. Its tier is the one it was created with (kept
 * on the task), or else what the approval that created it says. The reviewer is the one named
 * in that approval's note. For a high task with a named reviewer, the pull request's reviewers
 * are read, and only read: nobody is asked for a review. Where the pull request cannot be tied
 * to a task with a tier, that is said and the review is as it was before tiers.
 *
 * Null, with a notice, when the tracker cannot be reached; null with none where there is no tracker.
 */
export async function reviewRouteOf(
  deps: Pick<Deps, 'tracker' | 'sourceControl' | 'config'> & Partial<Pick<Deps, 'disproveAgentAtHigh'>>,
  pullRequest: PullRequest,
  /** The standing guidance files the change edits: any of them makes it high tier. */
  guidanceEdited: readonly string[] = [],
): Promise<{ route: ReviewRoute | null; notice: string | null }> {
  // Standing guidance needs no tracker to be high: it is read from the diff alone.
  if (deps.config.tracker.kind === 'none') {
    return {
      route: guidanceEdited.length > 0 ? routeForReview(null, { guidanceEdited }) : null,
      notice: null,
    };
  }
  try {
    const task = await taskOf(deps, pullRequest);
    if (!task) return { route: routeForReview(null, { guidanceEdited }), notice: null };
    // The approval that created the task says which of the plan's tasks it is, and who reviews it.
    const line = new RegExp(
      `^ {2}${task.key.replace(/[^A-Za-z0-9_-]/g, '')} \\(([A-Za-z0-9._-]{1,40})\\)`,
      'm',
    );
    const approvals = everyNote(await deps.tracker.getNote(task.sliceKey, PLAN_APPROVAL_MARKER));
    const approval = approvals.find((one) => line.test(one.text));
    const ref = approval ? line.exec(approval.text)?.[1] : undefined;
    const named =
      approval && ref ? readReviewers(approval.text).find((one) => one.taskId === ref) : undefined;
    let tier: RiskTier | undefined = task.risk ?? named?.tier;
    // Nobody set this tier: the plan gave none, so it was read from what the task touches.
    let tierRead = false;
    if (tier === undefined && approval && ref) {
      // An approval from before tiers were kept on tasks: the plan it approved, if it is still the plan kept.
      const stored = await storedPlan(deps, { key: task.sliceKey });
      const hash = approval.text.match(/^Plan ([0-9a-f]{64}) approved\b/)?.[1];
      const planned =
        stored && planHash(stored.plan) === hash ? stored.plan.tasks.find((t) => t.id === ref) : undefined;
      if (planned) {
        const read = taskTier(planned);
        tier = read.tier;
        tierRead = read.mapped;
      }
    }
    if (tier === undefined) return { route: routeForReview(null, { guidanceEdited }), notice: null };
    let actualReviewers: string[] | null = null;
    if ((tier === 'high' || guidanceEdited.length > 0) && named?.name) {
      try {
        actualReviewers =
          (await deps.sourceControl?.listReviewers?.(pullRequest.repo, pullRequest.number)) ?? null;
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
      }
    }
    return {
      route: routeForReview(
        {
          taskKey: task.key,
          tier,
          reviewer: named?.name ?? null,
          noReviewerWhy: named?.why ?? null,
          because: named?.because ?? null,
          second: named?.second ?? null,
          differentModel: deps.disproveAgentAtHigh != null,
          actualReviewers,
          tierRead,
        },
        { guidanceEdited },
      ),
      notice: null,
    };
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return { route: null, notice: ROUTE_TRACKER_DOWN };
  }
}
