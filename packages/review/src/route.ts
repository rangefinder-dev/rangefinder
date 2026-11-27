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
  /** True when a high task's named reviewer is not among the pull request's reviewers. Advice only. */
  reviewerMissing: boolean;
  /** What to say, in plain sentences, in the order to say it. */
  lines: string[];
}

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter((word) => word !== '');

/**
 * Whether the reviewer a person named is among the accounts. A name typed by a person and an
 * account's login are two spellings, so: the same text; an account written in the name (as in
 * "Sam Reyes (sreyes)" or "@sreyes"); or the name with its spaces closed up or hyphenated. A
 * part of a word never matches. Where it cannot tell, it says they are not among them, which
 * is advice and costs a person one look.
 */
export function includesReviewer(named: string, accounts: readonly string[]): boolean {
  const name = named.trim().toLowerCase();
  const parts = words(named);
  // An account a person wrote into the name: in brackets, or after an @. A bare word of the name
  // is a name, not an account: "Sam Reyes" does not match the account "sam".
  const written = Array.from(
    name.matchAll(/\(([^()\s]+)\)|@([\p{L}\p{N}_.-]+)/gu),
    (m) => m[1] ?? m[2] ?? '',
  );
  const closed = [parts.join(''), parts.join('-'), parts.join('_'), parts.join('.')];
  return accounts.some((account) => {
    const login = account.trim().toLowerCase();
    return login !== '' && (login === name || written.includes(login) || closed.includes(login));
  });
}

/** What the review says of who should look, for a pull request tied to this task (or to none). */
export function routeForReview(task: TaskRoute | null): ReviewRoute {
  if (task === null) {
    return {
      tier: null,
      taskKey: null,
      reviewer: null,
      reviewerMissing: false,
      lines: [
        'This pull request could not be tied to a task of an approved plan, so its risk tier is not known. It is treated as before: the findings are for the people reviewing to decide on.',
      ],
    };
  }
  const key = brief(task.taskKey, 60);
  const reviewer = task.reviewer === null ? null : brief(task.reviewer, 120);
  const base = { tier: task.tier, taskKey: key, reviewer, reviewerMissing: false };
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
  const there =
    task.actualReviewers.length === 0
      ? 'nobody has been asked, and nobody has reviewed'
      : `asked, or having reviewed: ${task.actualReviewers
          .slice(0, 8)
          .map((account) => brief(account, 40))
          .join(', ')}${task.actualReviewers.length > 8 ? ' and others' : ''}`;
  lines.push(
    `${reviewer} is not among this pull request\u2019s reviewers (${there}). This is advice: nothing is blocked, and Rangefinder asks nobody for a review. Ask them in source control if they are to review it.`,
  );
  return { ...base, reviewerMissing: true, lines };
}
