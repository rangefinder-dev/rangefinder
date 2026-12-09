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
  /**
   * Why this person was named, as the approver said it. Null when no reason was given; left out
   * (undefined) where it was not read at all, and then nothing is said of it.
   */
  because?: string | null | undefined;
  /**
   * The second reviewer named for a high task. Null when none was named; left out (undefined)
   * where it was not read at all, and then nothing is said of it.
   */
  second?: string | null | undefined;
  /**
   * True when a different model than the one that raised the findings makes the second check of a
   * high-tier change (`review.disprove.highTierAgent` is set). Said at high tier only, with a note
   * that a person reviews it in any case.
   */
  differentModel?: boolean | undefined;
  /**
   * True when nobody set this tier: the plan gave none and it was read from what the task says it
   * touches. It is then shown as a suggestion, and a tier a person sets wins.
   */
  tierRead?: boolean | undefined;
}

/** What else is known of the change, from the diff itself rather than from its task. */
export interface RouteOptions {
  /**
   * The standing guidance files the change edits. Any of them makes the change high tier, however
   * small and whatever its task says: it changes the rules every later change is judged by.
   */
  guidanceEdited?: readonly string[] | undefined;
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

const MAX_GUIDANCE_NAMED = 5;

/**
 * What the review says of who should look, for a pull request tied to this task (or to none).
 * A change that edits standing guidance is high whatever its task says: the tier is raised, never
 * lowered, and the tier a person set on the task is said beside it. A tier nobody set (read from
 * what the task touches) is shown as a suggestion.
 */
export function routeForReview(task: TaskRoute | null, options: RouteOptions = {}): ReviewRoute {
  const guidance = options.guidanceEdited ?? [];
  if (guidance.length === 0) {
    const route = routeForTask(task);
    return task?.tierRead
      ? {
          ...route,
          lines: [
            ...route.lines,
            'The tier is a suggestion: the plan gave none, and it was read from what the task says it touches. A person sets the tier, and a tier a person sets wins.',
          ],
        }
      : route;
  }
  const named = guidance.slice(0, MAX_GUIDANCE_NAMED).map((file) => brief(file, 80));
  const more =
    guidance.length > MAX_GUIDANCE_NAMED ? ` and ${guidance.length - MAX_GUIDANCE_NAMED} more` : '';
  const said = `This change edits standing guidance (${named.join(', ')}${more}), so it is read as high tier whatever its task says: a change to standing guidance is always high, however small. A person sets the tier; this one is raised and never lowered.`;
  if (task === null) {
    return {
      tier: 'high',
      taskKey: null,
      reviewer: null,
      reviewerMissing: false,
      cannotTell: false,
      lines: [
        said,
        'This pull request could not be tied to a task of an approved plan, so no reviewer is recorded: a high-risk change needs a named person who knows that code, and none is named here.',
      ],
    };
  }
  if (task.tier === 'high') {
    const route = routeForTask(task);
    return { ...route, lines: [said, ...route.lines] };
  }
  // Raised from what a person set: the reviewer part is the high one, said without calling the task high.
  const raised = routeForTask({ ...task, tier: 'high' }, true);
  return {
    ...raised,
    lines: [said, `${brief(task.taskKey, 60)} was set to ${task.tier} risk.`, ...raised.lines],
  };
}

/**
 * `raised`: the tier is high only because the change edits standing guidance, so the task is not
 * called high. Where a person was named, why them and, at high, the second seat are said too.
 */
/** What the route says when a different model made the second check of this run's findings. */
export const DIFFERENT_MODEL_LINE =
  'The second check of its findings is made by a different model than the one that raised them. A person reviews a high-risk change in any case: no model\u2019s check stands in for a person.';

/** The route with that line added, for a high one: said only of a run whose second check was so made. */
export function withDifferentModel(route: ReviewRoute): ReviewRoute {
  if (route.tier !== 'high' || route.lines.includes(DIFFERENT_MODEL_LINE)) return route;
  return { ...route, lines: [...route.lines, DIFFERENT_MODEL_LINE] };
}

function routeForTask(task: TaskRoute | null, raised = false): ReviewRoute {
  const route = routeForTaskBase(task, raised);
  if (task === null || (route.tier !== 'high' && route.tier !== 'medium')) return route;
  const model =
    route.tier === 'high' && task.differentModel === true
      ? [
          'The second check of its findings is made by a different model than the one that raised them. A person reviews a high-risk change in any case: no model\u2019s check stands in for a person.',
        ]
      : [];
  if (task.reviewer === null)
    return model.length === 0 ? route : { ...route, lines: [...route.lines, ...model] };
  const reviewer = brief(task.reviewer, 120);
  const extra: string[] = [];
  if (task.because === null) {
    extra.push('No reason was recorded with the name when the plan was approved.');
  } else if (task.because !== undefined) {
    extra.push(`Why ${reviewer} was named: ${brief(task.because, 300)}`);
  }
  if (route.tier === 'high') {
    if (task.second === null) {
      extra.push(
        'No second reviewer was named for this high-risk task. A second person is a second look; this is advice and nothing is blocked.',
      );
    } else if (task.second !== undefined) {
      const second = brief(task.second, 120);
      extra.push(`Second reviewer named when the plan was approved: ${second}.`);
      if (
        task.actualReviewers !== null &&
        recordedLogin(second) !== null &&
        !includesReviewer(second, task.actualReviewers)
      ) {
        extra.push(
          `${second} is not among this pull request\u2019s reviewers. This is advice: nothing is blocked, and Rangefinder asks nobody for a review.`,
        );
      }
    }
  }
  const more = [...extra, ...model];
  return more.length === 0 ? route : { ...route, lines: [...route.lines, ...more] };
}

function routeForTaskBase(task: TaskRoute | null, raised: boolean): ReviewRoute {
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
    const lead = raised ? `As a high-risk change, ${key} has` : `${key} is a high-risk task, and has`;
    return {
      ...base,
      lines: [
        why === null
          ? raised
            ? `${lead} no reviewer recorded: a named person who knows that code is expected to review it.`
            : `${key} is a high-risk task, and no reviewer is recorded for it: a named person who knows that code is expected to review it.`
          : raised
            ? `${lead} no reviewer named when the plan was approved. The approver\u2019s reason: ${why}`
            : `${key} is a high-risk task, and no reviewer was named when the plan was approved. The approver\u2019s reason: ${why}`,
      ],
    };
  }
  const lines = [
    raised
      ? `${reviewer} is the person expected to review it, named when the plan was approved, before the work started.`
      : `${key} is a high-risk task: ${reviewer} is the person expected to review it, named when the plan was approved, before the work started.`,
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
