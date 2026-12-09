import type { RiskTier } from '@rangefinder-dev/core';
import type { CheckList } from '@rangefinder-dev/ports';
import type { ReviewRecord } from './record.js';

/**
 * The book's five conditions for merging a change, each answered from what Rangefinder can know:
 * yes, no, or not known, with the evidence for the answer. Where a condition cannot be known (no
 * code host connection, no review left, a review of an earlier version) it says "not known" and why,
 * and never guesses.
 *
 * It points things out. Nothing here merges, approves or blocks, and no answer is a verdict on the
 * pull request: the people on it decide. A "yes" is only ever said of what was read.
 */

export type MergeAnswer = 'yes' | 'no' | 'not known';

export const MERGE_CONDITION_IDS = [
  'build-green',
  'blocking-checks',
  'reviewed-by-tier',
  'findings-answered',
  'inside-slice',
] as const;
export type MergeConditionId = (typeof MERGE_CONDITION_IDS)[number];

export interface MergeCondition {
  id: MergeConditionId;
  /** The condition as the book states it. */
  label: string;
  answer: MergeAnswer;
  /** What the answer rests on, in a sentence or two. */
  evidence: string;
}

export interface MergeConditionsInput {
  /** The review left on the pull request, or null when there is none. */
  record: ReviewRecord | null;
  /** False when the pull request has had commits since the review was left. */
  upToDate: boolean;
  /** What the review's route says, or null when the task or its tier is not known. */
  route: {
    tier: RiskTier | null;
    taskKey: string | null;
    reviewer: string | null;
    reviewerMissing: boolean;
    cannotTell: boolean;
  } | null;
  /** How each check of the head commit went. Null: they could not be read (or no code host says). */
  checks: CheckList | null;
  /** The names of the checks the team has agreed block a merge (`review.blockingChecks`). */
  blockingChecks: readonly string[];
}

const LABELS: Record<MergeConditionId, string> = {
  'build-green': 'The build is green',
  'blocking-checks': 'The checks that block a merge have passed',
  'reviewed-by-tier': 'It has been reviewed as its risk tier asks',
  'findings-answered': 'Every finding has an answer',
  'inside-slice': 'Nothing is outside the slice’s scope',
};

const names = (list: readonly string[], max = 5): string =>
  `${list.slice(0, max).join(', ')}${list.length > max ? ` and ${list.length - max} more` : ''}`;
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const lower = (name: string): string => name.trim().toLowerCase();

function buildGreen(checks: CheckList | null): Pick<MergeCondition, 'answer' | 'evidence'> {
  if (checks === null) {
    return {
      answer: 'not known',
      evidence:
        'The results of the checks could not be read: no code host is connected, it does not say, or it could not be reached.',
    };
  }
  if (checks.checks.length === 0) {
    return { answer: 'not known', evidence: 'The latest commit has no checks recorded on it.' };
  }
  const failed = checks.checks.filter((c) => c.state === 'failed').map((c) => c.name);
  if (failed.length > 0) {
    return {
      answer: 'no',
      evidence: `${count(failed.length, 'check has', 'checks have')} failed: ${names(failed)}.`,
    };
  }
  const pending = checks.checks.filter((c) => c.state === 'pending').map((c) => c.name);
  if (pending.length > 0) {
    return {
      answer: 'not known',
      evidence: `${count(pending.length, 'check has', 'checks have')} not finished: ${names(pending)}.`,
    };
  }
  if (checks.truncated) {
    return {
      answer: 'not known',
      evidence: `Only the first ${checks.checks.length} checks were read, and all of them passed; there are more.`,
    };
  }
  return {
    answer: 'yes',
    evidence: `All ${count(checks.checks.length, 'check', 'checks')} on the latest commit passed.`,
  };
}

function blockingChecked(
  checks: CheckList | null,
  blocking: readonly string[],
): Pick<MergeCondition, 'answer' | 'evidence'> {
  if (blocking.length === 0) {
    return {
      answer: 'not known',
      evidence:
        'No list of blocking checks is set, so it is not known which of the checks block a merge. The team names them in review.blockingChecks in the config file.',
    };
  }
  if (checks === null) {
    return {
      answer: 'not known',
      evidence: 'The results of the checks could not be read, so the blocking checks are not known.',
    };
  }
  const failed: string[] = [];
  const unfinished: string[] = [];
  const noResult: string[] = [];
  for (const name of blocking) {
    const same = checks.checks.filter((c) => lower(c.name) === lower(name));
    if (same.length === 0) noResult.push(name);
    else if (same.some((c) => c.state === 'failed')) failed.push(name);
    else if (same.some((c) => c.state === 'pending')) unfinished.push(name);
  }
  if (failed.length > 0) {
    return { answer: 'no', evidence: `Failed: ${names(failed)}.` };
  }
  if (noResult.length > 0 || unfinished.length > 0) {
    const parts = [
      noResult.length > 0 ? `no result for ${names(noResult)}` : null,
      unfinished.length > 0 ? `${names(unfinished)} not finished` : null,
    ].filter((p) => p !== null);
    return { answer: 'not known', evidence: `${parts.join('; ')}.` };
  }
  return {
    answer: 'yes',
    evidence: `${count(blocking.length, 'blocking check', 'blocking checks')} passed: ${names(blocking)}.`,
  };
}

function reviewedByTier(input: MergeConditionsInput): Pick<MergeCondition, 'answer' | 'evidence'> {
  const route = input.route;
  if (route === null || route.tier === null) {
    return {
      answer: 'not known',
      evidence:
        'The pull request could not be tied to a task with a risk tier, so what review it needs is not known.',
    };
  }
  if (route.tier === 'low') {
    if (input.record === null) {
      return {
        answer: 'not known',
        evidence: 'A low-risk change is checked by the automated review, and none has been left.',
      };
    }
    if (!input.upToDate) {
      return {
        answer: 'not known',
        evidence: 'The automated review is of an earlier version of the pull request: run it again.',
      };
    }
    if (input.record.modelPass !== 'ran') {
      return {
        answer: 'not known',
        evidence:
          'A low-risk change is checked by the automated review, and its model did not run: only the rules did.',
      };
    }
    return {
      answer: 'yes',
      evidence:
        'A low-risk change is checked by the automated review, and it has run on this version. A person samples changes like this one.',
    };
  }
  if (route.tier === 'high' && route.reviewer === null) {
    return {
      answer: 'no',
      evidence: 'A high-risk change needs a named reviewer, and no reviewer is recorded for it.',
    };
  }
  if (route.tier === 'high' && route.reviewerMissing) {
    return {
      answer: 'no',
      evidence: `${route.reviewer ?? 'The named reviewer'} is not among this pull request’s reviewers, asked or having reviewed.`,
    };
  }
  const who = route.tier === 'high' ? `the named reviewer, ${route.reviewer ?? 'not recorded'}` : 'a person';
  return {
    answer: 'not known',
    evidence: `A ${route.tier}-risk change needs ${who} to review it. Rangefinder reads who was asked, or has reviewed, and not who approved, so it cannot say this is met.`,
  };
}

function findingsAnswered(input: MergeConditionsInput): Pick<MergeCondition, 'answer' | 'evidence'> {
  const { record } = input;
  if (record === null) {
    return {
      answer: 'not known',
      evidence: 'No review has been left on this pull request, so there are no findings to count.',
    };
  }
  if (!input.upToDate) {
    return {
      answer: 'not known',
      evidence:
        'The review is of an earlier version of the pull request: run it again before counting its findings.',
    };
  }
  // Every risk level counts: a finding is answered, fixed or declined with a reason, or it is not.
  const open = record.findings.filter((f) => !Object.hasOwn(record.decisions, f.fingerprint)).length;
  const rules =
    record.modelPass === 'ran' ? '' : ' The model did not run, so these are the rules’ findings only.';
  if (open > 0) {
    return {
      answer: 'no',
      evidence: `${open} of ${count(record.findings.length, 'finding has', 'findings have')} no answer yet, counted at every risk level.${rules}`,
    };
  }
  // Marked must fix is an answer, not a fix: it is said how many still wait on one.
  const toFix = record.findings.filter(
    (f) => record.decisions[f.fingerprint]?.decision === 'must-fix',
  ).length;
  const fixes =
    toFix === 0
      ? ''
      : ` ${toFix} ${toFix === 1 ? 'is' : 'are'} marked must fix: that is an answer, not a sign ${toFix === 1 ? 'it is' : 'they are'} fixed.`;
  return {
    answer: 'yes',
    evidence:
      record.findings.length === 0
        ? `The review found nothing to answer.${rules}`
        : `All ${count(record.findings.length, 'finding', 'findings')} have an answer.${fixes}${rules}`,
  };
}

function insideSlice(input: MergeConditionsInput): Pick<MergeCondition, 'answer' | 'evidence'> {
  const { record } = input;
  if (record === null) {
    return {
      answer: 'not known',
      evidence: 'No review has been left on this pull request, so scope was not checked.',
    };
  }
  if (!input.upToDate) {
    return {
      answer: 'not known',
      evidence: 'The review is of an earlier version of the pull request: run it again to check scope.',
    };
  }
  const outside = record.findings.filter((f) => f.outOfScope !== undefined);
  if (outside.length > 0) {
    return {
      answer: 'no',
      evidence: `${count(outside.length, 'finding says', 'findings say')} the change does work the specification puts out of scope (${names(outside.map((f) => f.outOfScope?.id ?? ''))}). Answered or not, it is listed.`,
    };
  }
  if (record.specification !== 'used') {
    return {
      answer: 'not known',
      evidence:
        record.specification === 'none'
          ? 'The pull request could not be tied to a slice with a specification, so scope was not checked against one.'
          : 'This review did not say whether it was held against a specification, so scope is not known.',
    };
  }
  if (record.modelPass !== 'ran') {
    return {
      answer: 'not known',
      evidence:
        'Only the model reads the change against the out-of-scope lines, and it did not answer in this review, so scope is not known.',
    };
  }
  return {
    answer: 'yes',
    evidence:
      'The review held the change against the specification’s out-of-scope lines and found nothing outside them.',
  };
}

/** The five conditions, in the book's order. Pure: the same inputs always give the same answer. */
export function mergeConditions(input: MergeConditionsInput): MergeCondition[] {
  const answers: Record<MergeConditionId, Pick<MergeCondition, 'answer' | 'evidence'>> = {
    'build-green': buildGreen(input.checks),
    'blocking-checks': blockingChecked(input.checks, input.blockingChecks),
    'reviewed-by-tier': reviewedByTier(input),
    'findings-answered': findingsAnswered(input),
    'inside-slice': insideSlice(input),
  };
  return MERGE_CONDITION_IDS.map((id) => ({ id, label: LABELS[id], ...answers[id] }));
}
