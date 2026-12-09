import type { SlicePullRequestReview, SliceReviewTotals } from '@rangefinder-dev/core/model';

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Where one pull request's review stands, in words. It says what was found and what is still to be
 * decided, and stops there: whether that is good enough is for the people on the pull request.
 */
export function reviewLabel(review: SlicePullRequestReview): string {
  if (review.state === 'none') return 'Not reviewed';
  // Counts from a review of older commits would read as if they were about the code as it is now.
  if (review.state === 'out-of-date') return 'Reviewed, out of date';
  // The rules alone finding nothing is not a review finding nothing, and must not read as one.
  const rules = review.modelPass === 'ran' ? '' : 'Rules only: ';
  if (review.findings === 0) return rules ? `${rules}no findings` : 'No findings';
  const parts = [
    review.mustFix > 0 ? `${review.mustFix} must fix` : null,
    // Every risk level: a low finding nobody has answered is still not answered.
    review.undecided > 0
      ? `${review.undecided} undecided${review.undecidedHigh > 0 ? ` (${review.undecidedHigh} high)` : ''}`
      : null,
  ].filter((part) => part !== null);
  const findings = count(review.findings, 'finding', 'findings');
  return rules + (parts.length === 0 ? findings : `${findings}: ${parts.join(', ')}`);
}

/** The slice's reviews in one line. Parts with nothing to count are left out. */
export function reviewTotalsLine(totals: SliceReviewTotals): string {
  const reviewed = [
    totals.reviewed === 0 ? 'none reviewed' : `${totals.reviewed} reviewed`,
    totals.outOfDate > 0 ? `${totals.outOfDate} out of date` : null,
    totals.rulesOnly > 0 ? `${totals.rulesOnly} rules only` : null,
  ].filter((part) => part !== null);
  const open = [
    totals.mustFix > 0 ? `${totals.mustFix} must fix` : null,
    totals.undecided > 0
      ? `${count(totals.undecided, 'finding', 'findings')} undecided${totals.undecidedHigh > 0 ? ` (${totals.undecidedHigh} high)` : ''}`
      : null,
  ].filter((part) => part !== null);
  const first = `${count(totals.pullRequests, 'pull request', 'pull requests')}: ${reviewed.join(', ')}.`;
  return open.length === 0 ? first : `${first} ${open.join(', ')}.`;
}
