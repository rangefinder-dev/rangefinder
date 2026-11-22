import { ConfigError, type Deps } from '@rangefinder-dev/compose';
import type { User } from '@rangefinder-dev/core';
import { hasMarker, MAX_COMMENT_CHARS, type PullRequest } from '@rangefinder-dev/ports';
import {
  attachRecord,
  decide,
  MAX_DECISION_NOTE_CHARS,
  RecordError,
  RecordedFindingSchema,
  type ReviewDecision,
  ReviewDecisionSchema,
  type ReviewRecord,
  recordOf,
  renderSummaryComment,
  splitRecordedComment,
} from '@rangefinder-dev/review';
import { z } from 'zod';
import { publishInline, type ReviewRun, runReview, SUMMARY_MARKER } from './review-run.js';

/** One pull request's review as the screen needs it. Everything in it was read back from the pull request. */
export const ReviewPageResponseSchema = z.object({
  pullRequest: z.object({
    repo: z.string(),
    number: z.number(),
    title: z.string(),
    /** Null when source control gave no address that is safe to link to. */
    url: z.string().nullable(),
    state: z.enum(['open', 'closed', 'merged']),
    draft: z.boolean(),
  }),
  /** False when no agent is configured: a run then gives the rule-based part only. */
  canRunModel: z.boolean(),
  /** Null when no review has been left on the pull request. */
  review: z
    .object({
      /** False when the pull request has had commits since the review was left. */
      upToDate: z.boolean(),
      sliceKey: z.string().nullable(),
      modelPass: z.enum(['ran', 'skipped', 'failed']),
      findings: z.array(RecordedFindingSchema.extend({ decision: ReviewDecisionSchema.nullable() })),
      earlier: z.array(z.object({ title: z.string(), decision: ReviewDecisionSchema })),
    })
    .nullable(),
});
export type ReviewPageResponse = z.infer<typeof ReviewPageResponseSchema>;

export const DecisionRequestSchema = z.strictObject({
  fingerprint: z.string().regex(/^[0-9a-f]{16}$/),
  decision: z.enum(['must-fix', 'comment', 'dismissed']).nullable(),
  note: z.string().max(MAX_DECISION_NOTE_CHARS).default(''),
});
export type DecisionRequest = z.infer<typeof DecisionRequestSchema>;

/** Why a request about a review could not be carried out. `code` is what the API answers with. */
export class ReviewRequestError extends Error {
  constructor(
    readonly code: 'pull_request_not_found' | 'no_review' | 'finding_not_found' | 'reason_needed',
    readonly status: 404 | 409 | 400,
  ) {
    super(code);
    this.name = 'ReviewRequestError';
  }
}

export interface ReviewTarget {
  repo: string;
  number: number;
}

function safeUrl(url: string): string | null {
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function sourceControlOf(deps: Deps) {
  if (!deps.sourceControl) {
    throw new ConfigError(
      'No source control is configured: set "sourceControl" in the config to review a pull request.',
    );
  }
  return deps.sourceControl;
}

/**
 * The review Rangefinder left on a pull request, read back from its own summary comment. A comment
 * counts only if this account wrote it AND it carries the marker: the record inside is believed for
 * that reason alone, since its text could be copied into a comment by anyone.
 */
async function storedReview(
  deps: Deps,
  { repo, number }: ReviewTarget,
): Promise<{ summary: string; record: ReviewRecord } | null> {
  const comments = await sourceControlOf(deps).listIssueComments(repo, number);
  for (const comment of comments ?? []) {
    if (!comment.own || !hasMarker(comment.body, SUMMARY_MARKER)) continue;
    const stored = splitRecordedComment(comment.body);
    if (stored) return stored;
  }
  return null;
}

function pageOf(deps: Deps, pullRequest: PullRequest, record: ReviewRecord | null): ReviewPageResponse {
  return {
    pullRequest: {
      repo: pullRequest.repo,
      number: pullRequest.number,
      title: pullRequest.title.slice(0, 300),
      url: safeUrl(pullRequest.url),
      state: pullRequest.state,
      draft: pullRequest.draft,
    },
    canRunModel: deps.agent !== null,
    review: record && {
      upToDate: record.headSha === pullRequest.headSha,
      sliceKey: record.sliceKey,
      modelPass: record.modelPass,
      findings: record.findings.map((finding) => ({
        ...finding,
        decision: record.decisions[finding.fingerprint] ?? null,
      })),
      earlier: record.earlier,
    },
  };
}

async function pullRequestOrFail(deps: Deps, { repo, number }: ReviewTarget): Promise<PullRequest> {
  const pullRequest = await sourceControlOf(deps).getPullRequest(repo, number);
  if (!pullRequest) throw new ReviewRequestError('pull_request_not_found', 404);
  return pullRequest;
}

/** What is on the pull request now. Reads only. */
export async function readReviewPage(deps: Deps, target: ReviewTarget): Promise<ReviewPageResponse> {
  const pullRequest = await pullRequestOrFail(deps, target);
  const stored = await storedReview(deps, target);
  return pageOf(deps, pullRequest, stored?.record ?? null);
}

/** Writes the summary with its record as the one comment Rangefinder owns on the pull request. */
async function saveSummary(
  deps: Deps,
  { repo, number }: ReviewTarget,
  summary: string,
  record: ReviewRecord,
  actor: User,
): Promise<{ created: boolean; recorded: boolean }> {
  let body: string;
  let recorded = true;
  try {
    // The adapter cuts anything longer, and the record is the last line: it must fit whole.
    body = attachRecord(summary, record, MAX_COMMENT_CHARS);
  } catch (error) {
    if (!(error instanceof RecordError)) throw error;
    // Too much to keep on one comment. The review is still worth leaving; it just cannot be decided on.
    body = summary;
    recorded = false;
  }
  const posted = await sourceControlOf(deps).upsertSummaryComment(repo, number, {
    marker: SUMMARY_MARKER,
    body,
    actor,
  });
  if (!posted) throw new ReviewRequestError('pull_request_not_found', 404);
  return { created: posted.created, recorded };
}

/**
 * Leaves a review on its pull request: the summary with its record, and the inline findings.
 * Decisions already made are carried over to findings that are still there. Comments only, ever.
 */
export async function publishRun(deps: Deps, run: ReviewRun, actor: User): Promise<string[]> {
  const target = { repo: run.repo, number: run.number };
  const earlier = await storedReview(deps, target);
  const record = recordOf(run.result, earlier?.record ?? null);
  const saved = await saveSummary(deps, target, renderSummaryComment(run.result), record, actor);
  const done = [saved.created ? 'Left the summary comment.' : 'Replaced the earlier summary comment.'];
  if (!saved.recorded) {
    done.push(
      'The review was too long to keep its record on the pull request, so it cannot be decided on in the app.',
    );
  }
  done.push(...(await publishInline(deps, run, actor)));
  return done;
}

/** Runs the review and leaves it on the pull request, then says what is there. */
export async function runReviewPage(
  deps: Deps,
  target: ReviewTarget,
  options: { model: boolean },
  actor: User,
): Promise<ReviewPageResponse> {
  const run = await runReview(deps, target, { useModel: options.model });
  await publishRun(deps, run, actor);
  return readReviewPage(deps, target);
}

/** Records one person's decision on one finding, in the summary comment, and says what is there now. */
export async function decideOnFinding(
  deps: Deps,
  target: ReviewTarget,
  request: DecisionRequest,
  actor: User,
): Promise<ReviewPageResponse> {
  const pullRequest = await pullRequestOrFail(deps, target);
  const stored = await storedReview(deps, target);
  if (!stored) throw new ReviewRequestError('no_review', 409);
  if (!stored.record.findings.some((finding) => finding.fingerprint === request.fingerprint)) {
    throw new ReviewRequestError('finding_not_found', 404);
  }
  const note = request.note.trim();
  if (request.decision === 'dismissed' && note === '') throw new ReviewRequestError('reason_needed', 400);
  const decision: ReviewDecision | null =
    request.decision === null
      ? null
      : { decision: request.decision, note, by: actor.name.slice(0, 80), at: deps.clock.now().toISOString() };
  const record = decide(stored.record, request.fingerprint, decision);
  await saveSummary(deps, target, stored.summary, record, actor);
  return pageOf(deps, pullRequest, record);
}
