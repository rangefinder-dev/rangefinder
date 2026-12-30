import { ConfigError, type Deps } from '@rangefinder-dev/compose';
import { brief, hasVisibleCharacter, isGuidanceFile, type User } from '@rangefinder-dev/core';
import { hasMarker, MAX_COMMENT_CHARS, type PullRequest, type SourceControl } from '@rangefinder-dev/ports';
import {
  AlreadyThereSchema,
  attachRecord,
  type CommitPractice,
  commitPractice,
  DisprovedFindingSchema,
  decide,
  MAX_DECISION_NOTE_CHARS,
  MERGE_CONDITION_IDS,
  type MergeCondition,
  mergeConditions,
  PreScanSchema,
  RecordError,
  RecordedFindingSchema,
  type ReviewDecision,
  ReviewDecisionSchema,
  type ReviewRecord,
  type ReviewRoute,
  recordOf,
  renderSummaryComment,
  splitRecordedComment,
  withDifferentModel,
} from '@rangefinder-dev/review';
import { z } from 'zod';
import { recordReviewGate } from './gate-log.js';
import { reviewRouteOf } from './review-route.js';
import { publishInline, ReviewInputError, type ReviewRun, runReview, SUMMARY_MARKER } from './review-run.js';
import { publishReviewStatus } from './review-status.js';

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
  /** What a run just done had to say for itself, as plain sentences. Empty on a plain read. */
  notices: z.array(z.string()).default([]),
  /**
   * Who is asked to look, by the risk tier of the task the pull request names: read now, so that
   * a reviewer asked since the review ran is seen. Null where there is no tracker to ask, or it
   * could not be reached (a notice then says so).
   */
  route: z
    .object({
      tier: z.enum(['low', 'medium', 'high']).nullable(),
      taskKey: z.string().max(100).nullable(),
      reviewer: z.string().max(200).nullable(),
      /** Only for a reviewer recorded with an account that is not among the reviewers. */
      reviewerMissing: z.boolean(),
      /** The reviewer was typed as a bare name: whether a reviewer is that person cannot be told. */
      cannotTell: z.boolean().default(false),
      lines: z.array(z.string().max(700)).max(6),
    })
    .nullable()
    .default(null),
  /**
   * The book's five conditions for merging, each answered yes, no or not known, with its evidence.
   * Advice only: nothing here merges, approves or blocks. Read afresh each time the page is read.
   */
  mergeConditions: z
    .array(
      z.object({
        id: z.enum(MERGE_CONDITION_IDS),
        label: z.string().max(200),
        answer: z.enum(['yes', 'no', 'not known']),
        evidence: z.string().max(1000),
      }),
    )
    .default([]),
  /**
   * Whether the tests came before the code and tidy-ups were in commits of their own, read from the
   * commit titles where the code host gives them, and not known where it does not. Advice only.
   */
  commitPractice: z
    .array(
      z.object({
        id: z.enum(['test-first', 'tidy-apart']),
        label: z.string().max(200),
        answer: z.enum(['yes', 'no', 'not known']),
        evidence: z.string().max(1000),
      }),
    )
    .default([]),
  /** Null when no review has been left on the pull request. */
  review: z
    .object({
      /** False when the pull request has had commits since the review was left. */
      upToDate: z.boolean(),
      sliceKey: z.string().nullable(),
      modelPass: z.enum(['ran', 'skipped', 'failed']),
      findings: z.array(RecordedFindingSchema.extend({ decision: ReviewDecisionSchema.nullable() })),
      earlier: z.array(z.object({ title: z.string(), decision: ReviewDecisionSchema })),
      /** Raised by the review and then disproved by its second check: shown apart, with why. */
      disproved: z.array(DisprovedFindingSchema).default([]),
      /** Raised about code that was already so before the change: shown apart, never decided on. */
      alreadyThere: z.array(AlreadyThereSchema).default([]),
      /** The guidance, lint and config files the change itself edits. */
      rulesEdited: z.array(z.string()).default([]),
      /** What can truthfully be said of how those files were used. Null: a review from before it said. */
      rulesSaid: z.string().nullable().default(null),
      /** Of those, the ones whose earlier version could not be read: the change was not judged by them. */
      rulesUnread: z.array(z.string()).default([]),
      /** By rule: tests that look changed so that they pass. Shown first on the screen. */
      testsChanged: z
        .array(
          z.object({
            kind: z.string(),
            file: z.string(),
            line: z.number().nullable(),
            text: z.string(),
          }),
        )
        .default([]),
      /** For each list here that was cut, how many it holds beyond those listed. Nothing is dropped unsaid. */
      notShown: z
        .object({
          disproved: z.number().optional(),
          alreadyThere: z.number().optional(),
          testsChanged: z.number().optional(),
          rulesEdited: z.number().optional(),
          earlier: z.number().optional(),
        })
        .default({}),
      /**
       * By rule, from the diff and with no model: what the change touches and where to look first.
       * Null: a review made before it was kept. Advice only.
       */
      preScan: PreScanSchema.nullable().default(null),
      /** Which slice the change was tied to, and why: so that a wrong tie can be seen. */
      sliceTie: z.string().nullable().default(null),
      /** Whether the change was held against a specification. Null: a review made before it said. */
      specification: z.enum(['used', 'none']).nullable().default(null),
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
    readonly code:
      | 'pull_request_not_found'
      | 'no_review'
      | 'finding_not_found'
      | 'reason_needed'
      | 'record_full',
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
export async function storedReview(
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

function pageOf(
  deps: Deps,
  pullRequest: PullRequest,
  record: ReviewRecord | null,
  routed: { route: ReviewRoute | null; notice: string | null } = { route: null, notice: null },
  conditions: MergeCondition[] = [],
  practice: CommitPractice[] = [],
): ReviewPageResponse {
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
    notices: routed.notice === null ? [] : [routed.notice],
    route: routed.route,
    mergeConditions: conditions,
    commitPractice: practice,
    review: record && {
      upToDate: record.headSha === pullRequest.headSha,
      sliceKey: record.sliceKey,
      modelPass: record.modelPass,
      findings: record.findings.map((finding) => ({
        ...finding,
        decision: record.decisions[finding.fingerprint] ?? null,
      })),
      earlier: record.earlier,
      disproved: record.disproved ?? [],
      alreadyThere: record.alreadyThere ?? [],
      rulesEdited: record.rulesEdited ?? [],
      rulesUnread: record.rulesUnread ?? [],
      rulesSaid: record.rulesSaid ?? null,
      specification: record.specification ?? null,
      testsChanged: record.testsChanged ?? [],
      notShown: record.notShown ?? {},
      preScan: record.preScan ?? null,
      sliceTie: record.sliceTie ?? null,
    },
  };
}

/** The standing guidance files the reviewed change edits, as the record kept them. */
const guidanceOf = (record: ReviewRecord | null): string[] =>
  (record?.rulesEdited ?? []).filter((file) => isGuidanceFile(file));

/**
 * The five merge conditions for what is on the pull request now. The checks are read once, for the
 * head commit; a code host that cannot say, or cannot be reached, leaves them not known. Reads
 * only, and no word of the failure is repeated: an error could carry a credential.
 */
async function conditionsOf(
  deps: Deps,
  pullRequest: PullRequest,
  record: ReviewRecord | null,
  route: ReviewRoute | null,
): Promise<MergeCondition[]> {
  let checks: Awaited<ReturnType<NonNullable<Deps['sourceControl']>['listChecks'] & {}>> = null;
  try {
    checks = (await deps.sourceControl?.listChecks?.(pullRequest.repo, pullRequest.headSha)) ?? null;
  } catch {
    checks = null;
  }
  return mergeConditions({
    record,
    upToDate: record !== null && record.headSha === pullRequest.headSha,
    route,
    checks,
    blockingChecks: deps.config.review.blockingChecks ?? [],
  });
}

/**
 * The commits of the pull request, as titles, for what they say of test-first and tidy-ups: one
 * read, of at most the commits one comparison lists. Where the code host cannot say, or cannot be
 * reached, it is not known. No word of a failure is repeated: an error could carry a credential.
 */
async function practiceOf(deps: Deps, pullRequest: PullRequest): Promise<CommitPractice[]> {
  let comparison: Awaited<ReturnType<NonNullable<NonNullable<Deps['sourceControl']>['compareRefs']>>> = null;
  try {
    comparison =
      (await deps.sourceControl?.compareRefs?.(pullRequest.repo, pullRequest.baseRef, pullRequest.headSha)) ??
      null;
  } catch {
    comparison = null;
  }
  return commitPractice(comparison);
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
  const record = stored?.record ?? null;
  const routed = await reviewRouteOf(deps, pullRequest, guidanceOf(record));
  return pageOf(
    deps,
    pullRequest,
    record,
    routed,
    await conditionsOf(deps, pullRequest, record, routed.route),
    await practiceOf(deps, pullRequest),
  );
}

/**
 * Writes the summary with its record as the one comment Rangefinder owns on the pull request.
 * Throws RecordError when the two cannot fit in one comment: what to give up is the caller's call,
 * and never made here, because giving up the record gives up every decision in it.
 */
async function saveSummary(
  deps: Deps,
  { repo, number }: ReviewTarget,
  summary: string,
  record: ReviewRecord | null,
  actor: User,
): Promise<{ created: boolean }> {
  // The adapter cuts anything longer, and the record is the last line: it must fit whole.
  const body = record ? attachRecord(summary, record, MAX_COMMENT_CHARS) : summary;
  const posted = await sourceControlOf(deps).upsertSummaryComment(repo, number, {
    marker: SUMMARY_MARKER,
    body,
    actor,
  });
  if (!posted) throw new ReviewInputError(`Pull request ${repo}#${number} could not be commented on.`);
  return { created: posted.created };
}

const hasDecisions = (record: ReviewRecord | null | undefined): boolean =>
  record !== null && record !== undefined && Object.keys(record.decisions).length > 0;

/**
 * Leaves a review on its pull request: the summary with its record, and the inline findings.
 * Decisions already made are never given up to do so: they are carried to findings that are still
 * there, kept whole when the model did not answer this time, and if the new review cannot be kept
 * alongside them, the earlier review is left as it is. Comments only, ever.
 */
export async function publishRun(
  deps: Deps,
  run: ReviewRun,
  actor: User,
  inlineAs: SourceControl | null = null,
): Promise<string[]> {
  const target = { repo: run.repo, number: run.number };
  const earlier = (await storedReview(deps, target))?.record ?? null;
  const summary = renderSummaryComment(run.result);
  const done: string[] = [];

  // No model answer means no findings this time, which is not the same as the findings having gone.
  // The ones already there, and what people decided about them, stay as they are.
  const keepEarlier =
    run.result.modelPass.status !== 'ran' && earlier !== null && earlier.findings.length > 0;
  const record = keepEarlier ? earlier : recordOf(run.result, earlier);
  if (keepEarlier) {
    done.push(
      run.result.modelPass.status === 'failed'
        ? 'The model did not answer, so the findings and decisions already there were kept.'
        : 'Only the rules ran, so the findings and decisions already there were kept.',
    );
  }

  let created: boolean;
  let saved: ReviewRecord | null = record;
  try {
    ({ created } = await saveSummary(deps, target, summary, record, actor));
  } catch (error) {
    if (!(error instanceof RecordError)) throw error;
    if (hasDecisions(earlier)) {
      // Leaving the new review would cost the decisions people have made. Theirs come first.
      return [
        ...done,
        'The new review is too long to keep alongside the decisions already made, so the earlier review was left as it is.',
      ];
    }
    ({ created } = await saveSummary(deps, target, summary, null, actor));
    saved = null;
    done.push(
      'The review was too long to keep its record on the pull request, so it cannot be decided on in the app.',
    );
  }
  done.unshift(created ? 'Left the summary comment.' : 'Replaced the earlier summary comment.');
  done.push(...(await publishInline(deps, run, actor, inlineAs)));
  // What this run found, which is not always what is now on the pull request: see keepEarlier above.
  const found = run.result.findings;
  const pass = run.result.modelPass.status;
  await recordReviewGate(
    deps,
    run.result.sliceKey,
    run.repo,
    `Review of ${run.repo}#${run.number} at ${run.pullRequest.headSha.slice(0, 7)}: ${found.length} finding${found.length === 1 ? '' : 's'} (${found.filter((finding) => finding.risk === 'high').length} high)${pass === 'ran' ? '' : pass === 'failed' ? ' (rules only: the model did not answer)' : ' (rules only)'}`,
    actor,
  );
  // The review's result as a commit status, only where an admin turned that on. After everything else:
  // the review is already saved, and a status that could not be left is said, not thrown.
  const statusNotice = await publishReviewStatus(deps, run.pullRequest, saved);
  if (statusNotice) done.push(statusNotice);
  return done;
}

/** Runs the review and leaves it on the pull request, then says what is there. */
export async function runReviewPage(
  deps: Deps,
  target: ReviewTarget,
  options: { model: boolean },
  actor: User,
  inlineAs: SourceControl | null = null,
): Promise<ReviewPageResponse> {
  const run = await runReview(deps, target, { useModel: options.model });
  const said = await publishRun(deps, run, actor, inlineAs);
  const page = await readReviewPage(deps, target);
  // Only what a person needs to know: what was kept or could not be, not the count of comments left.
  const pass = run.result.disprovePass;
  const route =
    page.route && pass?.differentModel === true && pass.calls > 0
      ? withDifferentModel(page.route)
      : page.route;
  return {
    ...page,
    route,
    // What the run said, once: the reading of the page may say the same of the tracker again.
    notices: [
      ...new Set([
        ...run.notes,
        ...said.filter((line) => /kept|too long|left as it is|commit status/.test(line)),
      ]),
    ],
  };
}

/** A decision as the gate log says it. */
const DECIDED = {
  'must-fix': 'marked must fix',
  comment: 'kept as a comment',
  dismissed: 'dismissed',
  undone: 'decision undone',
} as const;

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
  // A fix needs no reason; a decline does, with a character a person can see (the rule every reason goes by).
  if (request.decision !== null && request.decision !== 'must-fix' && !hasVisibleCharacter(note)) {
    throw new ReviewRequestError('reason_needed', 400);
  }
  const decision: ReviewDecision | null =
    request.decision === null
      ? null
      : {
          decision: request.decision,
          note,
          // A name of nothing but spaces is no name; the decision is still theirs to make.
          by: actor.name.trim().slice(0, 80) || 'a signed-in person',
          at: deps.clock.now().toISOString(),
        };
  const record = decide(stored.record, request.fingerprint, decision);
  try {
    await saveSummary(deps, target, stored.summary, record, actor);
  } catch (error) {
    // No room for one more: say so and touch nothing. Dropping the record would drop every decision.
    if (error instanceof RecordError) throw new ReviewRequestError('record_full', 409);
    throw error;
  }
  const title = stored.record.findings.find((finding) => finding.fingerprint === request.fingerprint)?.title;
  await recordReviewGate(
    deps,
    stored.record.sliceKey,
    target.repo,
    // The title is a model's words. Its own quote marks would close the quote it is put in.
    `${target.repo}#${target.number}: finding "${brief((title ?? '').replace(/"/g, "'"), 80)}" ${DECIDED[request.decision ?? 'undone']}`,
    actor,
  );
  // A decision changes the result: where the commit status is on, it is left again.
  const statusNotice = await publishReviewStatus(deps, pullRequest, record);
  const routed = await reviewRouteOf(deps, pullRequest, guidanceOf(record));
  const page = pageOf(
    deps,
    pullRequest,
    record,
    routed,
    await conditionsOf(deps, pullRequest, record, routed.route),
    await practiceOf(deps, pullRequest),
  );
  return statusNotice ? { ...page, notices: [...page.notices, statusNotice] } : page;
}
