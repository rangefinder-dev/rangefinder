import { expect, test } from 'vitest';
import { reviewLabel, reviewTotalsLine } from './review-label';

const review = (over: Record<string, unknown> = {}) =>
  ({
    state: 'current',
    modelPass: 'ran',
    findings: 0,
    mustFix: 0,
    undecidedHigh: 0,
    dismissed: 0,
    ...over,
  }) as Parameters<typeof reviewLabel>[0];

test('a review in which the model did not run never reads as a clean review', () => {
  expect(reviewLabel(review())).toBe('No findings');
  expect(reviewLabel(review({ modelPass: 'failed' }))).toBe('Rules only: no findings');
  expect(reviewLabel(review({ modelPass: 'skipped', findings: 2, mustFix: 1 }))).toBe(
    'Rules only: 2 findings: 1 must fix',
  );
});

test('the totals say how many reviews were rules only', () => {
  expect(
    reviewTotalsLine({
      pullRequests: 3,
      reviewed: 2,
      outOfDate: 0,
      rulesOnly: 1,
      findings: 0,
      mustFix: 0,
      undecidedHigh: 0,
    }),
  ).toBe('3 pull requests: 2 reviewed, 1 rules only.');
});
