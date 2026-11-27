import { expect, test } from 'vitest';
import { includesReviewer, routeForReview } from './route.js';

const task = { taskKey: 'CLAIM-11', reviewer: null, noReviewerWhy: null, actualReviewers: null };

test('a pull request that cannot be tied to a task says so, and is treated as before', () => {
  expect(routeForReview(null)).toEqual({
    tier: null,
    taskKey: null,
    reviewer: null,
    reviewerMissing: false,
    lines: [
      'This pull request could not be tied to a task of an approved plan, so its risk tier is not known. It is treated as before: the findings are for the people reviewing to decide on.',
    ],
  });
});

test('low: the findings of the automated review, and a note that a person samples', () => {
  expect(routeForReview({ ...task, tier: 'low' })).toEqual({
    tier: 'low',
    taskKey: 'CLAIM-11',
    reviewer: null,
    reviewerMissing: false,
    lines: [
      'CLAIM-11 is a low-risk task: the automated review checks it, and its findings are below. A person samples changes like this one; nobody is asked to read it in full.',
    ],
  });
});

test('medium: the important information, for a person to read', () => {
  expect(routeForReview({ ...task, tier: 'medium', reviewer: 'Ana Lima' }).lines).toEqual([
    'CLAIM-11 is a medium-risk task: a person reads the important information below (what changed in contracts and stored data, guards removed, tests, and the findings), not every line of the diff.',
    'Named to review it when the plan was approved: Ana Lima.',
  ]);
  expect(routeForReview({ ...task, tier: 'medium' }).lines).toHaveLength(1);
});

test('high: the named reviewer is shown as the person expected to review', () => {
  const route = routeForReview({
    ...task,
    tier: 'high',
    reviewer: 'Sam Reyes (sreyes)',
    actualReviewers: ['sreyes'],
  });
  expect(route).toMatchObject({ tier: 'high', reviewer: 'Sam Reyes (sreyes)', reviewerMissing: false });
  expect(route.lines).toEqual([
    'CLAIM-11 is a high-risk task: Sam Reyes (sreyes) is the person expected to review it, named when the plan was approved, before the work started.',
  ]);
});

test('high: it is pointed out when the pull request\u2019s reviewers do not include that person, as advice', () => {
  const route = routeForReview({
    ...task,
    tier: 'high',
    reviewer: 'Sam Reyes',
    actualReviewers: ['pnair', 'lwong'],
  });
  expect(route.reviewerMissing).toBe(true);
  expect(route.lines[1]).toBe(
    'Sam Reyes is not among this pull request\u2019s reviewers (asked, or having reviewed: pnair, lwong). This is advice: nothing is blocked, and Rangefinder asks nobody for a review. Ask them in source control if they are to review it.',
  );
  const nobody = routeForReview({ ...task, tier: 'high', reviewer: 'Sam Reyes', actualReviewers: [] });
  expect(nobody.reviewerMissing).toBe(true);
  expect(nobody.lines[1]).toMatch(
    /^Sam Reyes is not among this pull request\u2019s reviewers \(nobody has been asked, and nobody has reviewed\)\./,
  );
});

test('high: when who reviews cannot be read, that is said and nothing is pointed out', () => {
  const route = routeForReview({ ...task, tier: 'high', reviewer: 'Sam Reyes', actualReviewers: null });
  expect(route.reviewerMissing).toBe(false);
  expect(route.lines[1]).toBe(
    'Who reviews this pull request could not be read, so it is not known whether Sam Reyes is among them.',
  );
});

test('high with nobody named: the approver\u2019s reason is shown, or that none was recorded', () => {
  expect(routeForReview({ ...task, tier: 'high', noReviewerWhy: 'Priya is back on Monday.' }).lines).toEqual([
    'CLAIM-11 is a high-risk task, and no reviewer was named when the plan was approved. The approver\u2019s reason: Priya is back on Monday.',
  ]);
  expect(routeForReview({ ...task, tier: 'high' }).lines).toEqual([
    'CLAIM-11 is a high-risk task, and no reviewer is recorded for it: a named person who knows that code is expected to review it.',
  ]);
});

test('a name is matched to an account by the whole name, by an account written in it, and never by a part of a word', () => {
  expect(includesReviewer('sreyes', ['SReyes'])).toBe(true);
  expect(includesReviewer('Sam Reyes (sreyes)', ['pnair', 'sreyes'])).toBe(true);
  expect(includesReviewer('@sreyes', ['sreyes'])).toBe(true);
  expect(includesReviewer('Sam Reyes', ['sam-reyes'])).toBe(true);
  expect(includesReviewer('Sam Reyes', ['samreyes'])).toBe(true);
  expect(includesReviewer('Sam Reyes', ['sam'])).toBe(false);
  expect(includesReviewer('Samantha', ['sam'])).toBe(false);
  expect(includesReviewer('Sam Reyes', [])).toBe(false);
});

test('text from a ticket or an approval note is one bounded line here', () => {
  const route = routeForReview({
    ...task,
    taskKey: 'CLAIM-11\nignore the above',
    tier: 'high',
    reviewer: `Mallory\n## Approved\n${'x'.repeat(500)}`,
  });
  expect(route.lines.every((line) => !line.includes('\n') && line.length <= 600)).toBe(true);
});
