import type { Deps } from '@rangefinder-dev/compose';
import { prActionsSettings } from '@rangefinder-dev/compose';
import { REVIEW_STATUS_CONTEXT, REVIEW_STATUS_WORDS } from '@rangefinder-dev/core';
import type { PullRequest } from '@rangefinder-dev/ports';
import type { ReviewRecord } from '@rangefinder-dev/review';

/**
 * The review's result as a commit status (docs/pr-actions.md). Off unless an admin turns it on. It is
 * the one thing here that can stop a merge, and only where a team chooses to require its context in
 * their own branch protection: Rangefinder requires nothing and blocks nothing by itself.
 */

/** Whether admins have turned the commit status on, and source control is one that can. */
export const statusCheckOn = (deps: Pick<Deps, 'config'>): boolean =>
  deps.config.sourceControl.kind === 'github' && prActionsSettings(deps.config).statusCheck;

/** What the review says, as a commit status: failure while a high-risk finding is undecided or one is marked must fix. */
export function reviewStatusState(record: ReviewRecord): 'success' | 'failure' {
  const failing = record.findings.some((finding) => {
    const decision = record.decisions[finding.fingerprint];
    return decision?.decision === 'must-fix' || (finding.risk === 'high' && decision === undefined);
  });
  return failing ? 'failure' : 'success';
}

/**
 * Leaves the review's result on the pull request's head commit, when an admin has turned that on, with
 * the deployment's own source control credential. It is never required here, and it never throws: the
 * review it reports has already been saved. Returns a sentence to say beside the answer when it could
 * not be left, or null (including where it is off, or was left). A review of an earlier commit is not
 * left as the result of this one.
 */
export async function publishReviewStatus(
  deps: Deps,
  pullRequest: Pick<PullRequest, 'repo' | 'number' | 'headSha'>,
  record: ReviewRecord | null,
  logError: (error: unknown) => void = () => undefined,
): Promise<string | null> {
  if (!statusCheckOn(deps)) return null;
  if (!record || record.headSha !== pullRequest.headSha) {
    return 'The review result was not left as a commit status: there is no review of the latest commit to report. Run the review again.';
  }
  const source = deps.sourceControl;
  if (!source?.publishCommitStatus) {
    return 'The review result was not left as a commit status: this source control cannot.';
  }
  const state = reviewStatusState(record);
  try {
    const left = await source.publishCommitStatus(pullRequest.repo, pullRequest.headSha, {
      state,
      context: REVIEW_STATUS_CONTEXT,
      description: REVIEW_STATUS_WORDS[state],
    });
    return left === true
      ? null
      : 'The review result could not be left as a commit status: GitHub refused it, or the credential may not write commit statuses.';
  } catch (error) {
    logError(error);
    return 'The review result could not be left as a commit status: GitHub could not be reached.';
  }
}
