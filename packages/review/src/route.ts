import { brief, type RiskTier } from '@rangefinder-dev/core';

/**
 * What a review asks of people, by the risk tier of the task the change belongs to. Three ways:
 * low, the automated review's findings and a note that a person samples; medium, the important
 * information for a person to read; high, the named reviewer shown as the person expected to
 * review, with a note when the pull request's reviewers do not include them.
 *
 * It points things out. Nothing here blocks, approves or asks anybody for a review: there is no
 * code that could.
 */

/** The task a pull request was tied to, with what its plan's approval said of it. */
export interface TaskRoute {
  taskKey: string;
  tier: RiskTier;
  /** The reviewer named when the plan was approved. Null when nobody was. */
  reviewer: string | null;
  /** The approver's line saying why nobody is named, where one was given. */
  noReviewerWhy: string | null;
  /** The accounts asked to review the pull request, or having reviewed it. Null when that could not be read. */
  actualReviewers: readonly string[] | null;
}

export interface ReviewRoute {
  /** Null when the pull request could not be tied to a task: it is then treated as before. */
  tier: RiskTier | null;
  taskKey: string | null;
  /** The person expected to review a high or medium task, where one was named. */
  reviewer: string | null;
  /**
   * True only when the named reviewer was recorded with an account (picked from the suggestions,
   * or typed as "Name (login)" or "@login") and that account is not among the pull request's
   * reviewers. Advice only. Never true for a bare name: a name and an account are two spellings.
   */
  reviewerMissing: boolean;
  /**
   * True when the reviewer was typed as a bare name and the pull request has reviewers: whether
   * one of them is that person cannot be told, and nothing is said either way.
   */
  cannotTell: boolean;
  /** What to say, in plain sentences, in the order to say it. */
  lines: string[];
}

/**
 * The account recorded with a reviewer's name: written in brackets after it ("Sam Reyes
 * (sreyes)", as a suggestion is filled in) or after an @. Null for a bare name, however much it
 * looks like an account: a typed name is not known to be anybody's login.
 */
export function recordedLogin(named: string): string | null {
  const found =
    /\(([A-Za-z0-9][A-Za-z0-9_.-]{0,99})\)\s*$|(?:^|\s)@([A-Za-z0-9][A-Za-z0-9_.-]{0,99})(?=\s|$)/.exec(
      named.trim(),
    );
  const login = found?.[1] ?? found?.[2];
  return login ? login.toLowerCase() : null;
}

/**
 * Whether the named reviewer is, for certain, among the accounts: only by the account recorded
 * with the name, as the whole account. A bare name never matches.
 */
export function includesReviewer(named: string, accounts: readonly string[]): boolean {
  const login = recordedLogin(named);
  return login !== null && accounts.some((account) => account.trim().toLowerCase() === login);
}

/** What the review says of who should look, for a pull request tied to this task (or to none). */
export function routeForReview(task: TaskRoute | null): ReviewRoute {
  if (task === null) {
    return {
      tier: null,
      taskKey: null,
      reviewer: null,
      reviewerMissing: false,
      cannotTell: false,
      lines: [
        'This pull request could not be tied to a task of an approved plan, so its risk tier is not known. It is treated as before: the findings are for the people reviewing to decide on.',
      ],
    };
  }
  const key = brief(task.taskKey, 60);
  const reviewer = task.reviewer === null ? null : brief(task.reviewer, 120);
  const base = { tier: task.tier, taskKey: key, reviewer, reviewerMissing: false, cannotTell: false };
  if (task.tier === 'low') {
    return {
      ...base,
      reviewer: null,
      lines: [
        `${key} is a low-risk task: the automated review checks it, and its findings are below. A person samples changes like this one; nobody is asked to read it in full.`,
      ],
    };
  }
  if (task.tier === 'medium') {
    return {
      ...base,
      lines: [
        `${key} is a medium-risk task: a person reads the important information below (what changed in contracts and stored data, guards removed, tests, and the findings), not every line of the diff.`,
        ...(reviewer === null ? [] : [`Named to review it when the plan was approved: ${reviewer}.`]),
      ],
    };
  }
  if (reviewer === null) {
    const why = task.noReviewerWhy === null ? null : brief(task.noReviewerWhy, 300);
    return {
      ...base,
      lines: [
        why === null
          ? `${key} is a high-risk task, and no reviewer is recorded for it: a named person who knows that code is expected to review it.`
          : `${key} is a high-risk task, and no reviewer was named when the plan was approved. The approver\u2019s reason: ${why}`,
      ],
    };
  }
  const lines = [
    `${key} is a high-risk task: ${reviewer} is the person expected to review it, named when the plan was approved, before the work started.`,
  ];
  if (task.actualReviewers === null) {
    lines.push(
      `Who reviews this pull request could not be read, so it is not known whether ${reviewer} is among them.`,
    );
    return { ...base, lines };
  }
  if (includesReviewer(reviewer, task.actualReviewers)) return { ...base, lines };
  const accounts = `${task.actualReviewers
    .slice(0, 8)
    .map((account) => brief(account, 40))
    .join(', ')}${task.actualReviewers.length > 8 ? ' and others' : ''}`;
  if (recordedLogin(reviewer) === null) {
    // A bare name: only what is known is said. It is never called missing.
    if (task.actualReviewers.length === 0) {
      lines.push(
        `Named reviewer: ${reviewer}. Nobody has been asked to review this pull request in source control, and nobody has reviewed it. Rangefinder asks nobody for a review.`,
      );
      return { ...base, lines };
    }
    lines.push(
      `Named reviewer: ${reviewer}. This pull request\u2019s reviewers in source control: ${accounts}. Rangefinder cannot tell whether that is the same person: the name was typed without an account. Nothing is blocked, and Rangefinder asks nobody for a review.`,
    );
    return { ...base, cannotTell: true, lines };
  }
  const there =
    task.actualReviewers.length === 0
      ? 'nobody has been asked, and nobody has reviewed'
      : `asked, or having reviewed: ${accounts}`;
  lines.push(
    `${reviewer} is not among this pull request\u2019s reviewers (${there}). This is advice: nothing is blocked, and Rangefinder asks nobody for a review. Ask them in source control if they are to review it.`,
  );
  return { ...base, reviewerMissing: true, lines };
}
