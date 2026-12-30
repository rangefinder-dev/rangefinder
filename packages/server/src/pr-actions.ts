import type { Deps, Live } from '@rangefinder-dev/compose';
import { prActionsSettings } from '@rangefinder-dev/compose';
import {
  MERGE_REFUSALS,
  type MergePreview,
  type MergeRefusal,
  type MergeRequestBody,
  type MergeResponse,
  type User,
} from '@rangefinder-dev/core';
import { PortUnavailableError, type PullRequest, type SourceControl } from '@rangefinder-dev/ports';
import { recordReviewGate } from './gate-log.js';
import type { GithubConnections } from './github-connection.js';
import { type ReviewTarget, readReviewPage, storedReview } from './reviews.js';

/**
 * Two things a person or an admin may switch on for pull requests (docs/pr-actions.md), and nothing
 * else:
 *
 * 1. Merging a pull request AS THE PERSON who asks, with their own GitHub sign-in. It is built the way
 *    a ticket move is: off unless an admin turns it on, one request for one pull request, the
 *    credential is the asker's and nobody else's, and nothing here is ever called by a schedule, a
 *    model, an agent or a rule. `mergePullRequest` is named in this file and nowhere else in the
 *    server (a test reads every source file to keep it so). There is no way to approve.
 * 2. Leaving the review's result as a commit status on the pull request's head, with the
 *    deployment's own credential. It is never required by Rangefinder.
 */

const STATUS: Record<MergeRefusal, 403 | 404 | 409 | 429 | 502> = {
  not_enabled: 404,
  not_github: 409,
  not_supported: 409,
  not_connected: 409,
  not_open: 409,
  draft: 409,
  head_changed: 409,
  no_rights: 403,
  blocked: 409,
  not_ready: 409,
  host_refused: 409,
  in_progress: 409,
  too_many_requests: 429,
  github_unavailable: 502,
  pull_request_not_found: 404,
};

/** A refusal with its status and the body to send: a word and its fixed phrase, and nothing of the host's. */
export class PrActionError extends Error {
  readonly status: 403 | 404 | 409 | 429 | 502;
  readonly body: { error: MergeRefusal; message: string };
  constructor(code: MergeRefusal) {
    super(code);
    this.name = 'PrActionError';
    this.status = STATUS[code];
    this.body = { error: code, message: MERGE_REFUSALS[code] };
  }
}

const WINDOW_MS = 60_000;
/** How many merges, and looks at what a merge would do, one person may ask for in a minute. */
const PER_MINUTE = 12;
const MAX_COUNTED = 10_000;

/** Whether admins have turned merging on, and source control is one that can. */
export const mergesOn = (deps: Pick<Deps, 'config'>): boolean =>
  deps.config.sourceControl.kind === 'github' && prActionsSettings(deps.config).merges;

export interface PrActionsOptions {
  now?: () => number;
  logError?: (error: unknown) => void;
}

export class PrActions {
  readonly #github: GithubConnections;
  readonly #now: () => number;
  readonly #logError: (error: unknown) => void;
  readonly #asked = new Map<string, number[]>();
  /** Pull requests being merged right now, by repo and number: one at a time. In memory only. */
  readonly #merging = new Set<string>();

  constructor(_live: Live, github: GithubConnections, options: PrActionsOptions = {}) {
    this.#github = github;
    this.#now = options.now ?? Date.now;
    this.#logError = options.logError ?? (() => undefined);
  }

  /**
   * What the review page needs to know to show a Merge control, for the person asking: nothing but
   * `enabled: false` where merging is off, and nothing but `connected: false` where they have not
   * connected their own GitHub account. Reads only; no merge is made and no credential is used to write.
   */
  async preview(deps: Deps, target: ReviewTarget, user: User): Promise<MergePreview> {
    const off: MergePreview = {
      enabled: false,
      connected: false,
      method: prActionsSettings(deps.config).mergeMethod,
      pullRequest: null,
      checks: { known: false, passed: 0, failed: 0, pending: 0 },
      gates: [],
      cannotNow: null,
    };
    if (!mergesOn(deps)) return off;
    const connection = this.#github.connection(deps, user);
    if (!connection.available || !connection.connected) return { ...off, enabled: true };
    this.#count(user);
    const source = deps.sourceControl;
    const pullRequest = source ? await source.getPullRequest(target.repo, target.number) : null;
    if (!pullRequest) throw new PrActionError('pull_request_not_found');
    let checks: MergePreview['checks'] = { known: false, passed: 0, failed: 0, pending: 0 };
    try {
      const listed = (await source?.listChecks?.(pullRequest.repo, pullRequest.headSha)) ?? null;
      if (listed) {
        const count = (state: 'passed' | 'failed' | 'pending') =>
          listed.checks.filter((one) => one.state === state).length;
        checks = { known: true, passed: count('passed'), failed: count('failed'), pending: count('pending') };
      }
    } catch {
      // Not known: no word of the failure is repeated, since an error could carry a credential.
    }
    const gates = await gateLines(deps, target);
    return {
      ...off,
      enabled: true,
      connected: true,
      pullRequest: {
        repo: pullRequest.repo,
        number: pullRequest.number,
        title: pullRequest.title.slice(0, 300),
        baseRef: pullRequest.baseRef.slice(0, 200),
        headSha: pullRequest.headSha,
        state: pullRequest.state,
        draft: pullRequest.draft,
      },
      checks,
      gates,
      cannotNow:
        pullRequest.state !== 'open'
          ? MERGE_REFUSALS.not_open
          : pullRequest.draft
            ? MERGE_REFUSALS.draft
            : null,
    };
  }

  /**
   * Merges one pull request as the signed-in person, with their own GitHub sign-in, after they
   * confirmed the head commit they saw. Every refusal is a fixed word; nothing the host said is
   * repeated, and no token is ever in what is returned, thrown or logged.
   */
  async merge(
    deps: Deps,
    target: ReviewTarget,
    request: MergeRequestBody,
    user: User,
  ): Promise<MergeResponse> {
    if (deps.config.sourceControl.kind !== 'github') throw new PrActionError('not_github');
    if (!mergesOn(deps)) throw new PrActionError('not_enabled');
    this.#count(user);
    // The person's own copy of the source control, made with their own token. A deployment's account
    // is never a fallback: with no sign-in of theirs there is no merge.
    const person: SourceControl | null = await this.#github.sourceControlFor(deps, user);
    if (!person) throw new PrActionError('not_connected');
    if (!person.mergePullRequest) throw new PrActionError('not_supported');
    const key = `${target.repo.toLowerCase()}#${target.number}`;
    if (this.#merging.has(key)) throw new PrActionError('in_progress');
    this.#merging.add(key);
    try {
      const method = prActionsSettings(deps.config).mergeMethod;
      let pullRequest: PullRequest | null;
      let result: Awaited<ReturnType<NonNullable<SourceControl['mergePullRequest']>>>;
      try {
        pullRequest = await person.getPullRequest(target.repo, target.number);
        if (!pullRequest) throw new PrActionError('pull_request_not_found');
        if (pullRequest.state !== 'open') throw new PrActionError('not_open');
        if (pullRequest.draft) throw new PrActionError('draft');
        if (pullRequest.headSha !== request.headSha) throw new PrActionError('head_changed');
        result = await person.mergePullRequest(target.repo, target.number, {
          expectedHeadSha: request.headSha,
          method,
        });
      } catch (error) {
        if (error instanceof PrActionError) throw error;
        if (error instanceof PortUnavailableError) {
          this.#logError(error);
          throw new PrActionError('github_unavailable');
        }
        throw error;
      }
      if (!result) throw new PrActionError('pull_request_not_found');
      if (!result.merged) throw new PrActionError(result.reason);
      const notices: string[] = [];
      await this.#record(deps, target, pullRequest, result.sha, method, user, notices);
      return {
        merged: true,
        sha: result.sha,
        message: `Merged ${target.repo}#${target.number} into ${pullRequest.baseRef.slice(0, 100)} with your own GitHub account.`,
        notices,
      };
    } finally {
      this.#merging.delete(key);
    }
  }

  /** The line in the slice's gate log. The merge stands whether or not it is written, and a failure is said, not hidden. */
  async #record(
    deps: Deps,
    target: ReviewTarget,
    pullRequest: PullRequest,
    sha: string | null,
    method: string,
    user: User,
    notices: string[],
  ): Promise<void> {
    let sliceKey: string | null = null;
    try {
      sliceKey = (await storedReview(deps, target))?.record.sliceKey ?? null;
    } catch {
      sliceKey = null;
    }
    if (sliceKey === null) {
      notices.push(
        'No slice is tied to this pull request, so no gate-log line was written. GitHub keeps who merged it.',
      );
      return;
    }
    await recordReviewGate(
      deps,
      sliceKey,
      target.repo,
      `${target.repo}#${target.number} merged into ${pullRequest.baseRef} at ${(sha ?? pullRequest.headSha).slice(0, 7)} (${method}) with their own GitHub account`,
      user,
    );
  }

  #count(user: User): void {
    const now = this.#now();
    const recent = (this.#asked.get(user.id) ?? []).filter((at) => now - at < WINDOW_MS);
    if (recent.length >= PER_MINUTE) {
      this.#asked.set(user.id, recent);
      throw new PrActionError('too_many_requests');
    }
    recent.push(now);
    this.#asked.delete(user.id);
    this.#asked.set(user.id, recent);
    if (this.#asked.size > MAX_COUNTED) {
      const oldest = this.#asked.keys().next().value;
      if (oldest !== undefined) this.#asked.delete(oldest);
    }
  }
}

/**
 * What the review's gates say about this pull request, as plain lines. They are what the review page
 * already shows (the five merge conditions, the review's findings and decisions): advice, read now,
 * and never a bar.
 */
async function gateLines(deps: Deps, target: ReviewTarget): Promise<string[]> {
  let page: Awaited<ReturnType<typeof readReviewPage>>;
  try {
    page = await readReviewPage(deps, target);
  } catch {
    return ['The review and its gates could not be read just now.'];
  }
  const lines: string[] = [];
  const review = page.review;
  if (!review) {
    lines.push('No review has been left on this pull request.');
  } else {
    const must = review.findings.filter((one) => one.decision?.decision === 'must-fix').length;
    const open = review.findings.filter((one) => one.decision === null).length;
    lines.push(
      `${review.upToDate ? 'The review is of the latest commit' : 'The review is of an earlier commit: the pull request has changed since'}; ${review.findings.length} finding${review.findings.length === 1 ? '' : 's'}, ${must} marked must fix, ${open} not yet decided.`,
    );
  }
  for (const condition of page.mergeConditions) {
    lines.push(`${condition.label}: ${condition.answer}. ${condition.evidence}`.slice(0, 1000));
  }
  for (const line of page.route?.lines ?? []) lines.push(line);
  return lines.slice(0, 30);
}
