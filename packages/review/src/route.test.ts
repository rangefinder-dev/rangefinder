import { expect, test } from 'vitest';
import { includesReviewer, recordedLogin, routeForReview } from './route.js';

const task = { taskKey: 'CLAIM-11', reviewer: null, noReviewerWhy: null, actualReviewers: null };

test('a pull request that cannot be tied to a task says so, and is treated as before', () => {
  expect(routeForReview(null)).toEqual({
    tier: null,
    taskKey: null,
    reviewer: null,
    reviewerMissing: false,
    cannotTell: false,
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
    cannotTell: false,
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

test('high: a reviewer with a recorded login who is not among the reviewers is pointed out, as advice', () => {
  const route = routeForReview({
    ...task,
    tier: 'high',
    reviewer: 'Sam Reyes (sreyes)',
    actualReviewers: ['pnair', 'lwong'],
  });
  expect(route).toMatchObject({ reviewerMissing: true, cannotTell: false });
  expect(route.lines[1]).toBe(
    'Sam Reyes (sreyes) is not among this pull request\u2019s reviewers (asked, or having reviewed: pnair, lwong). This is advice: nothing is blocked, and Rangefinder asks nobody for a review. Ask them in source control if they are to review it.',
  );
  const nobody = routeForReview({ ...task, tier: 'high', reviewer: '@sreyes', actualReviewers: [] });
  expect(nobody.reviewerMissing).toBe(true);
  expect(nobody.lines[1]).toMatch(
    /^@sreyes is not among this pull request\u2019s reviewers \(nobody has been asked, and nobody has reviewed\)\./,
  );
});

test('high: a bare name with no login is never said to be missing: only what is known is said', () => {
  for (const [name, accounts] of [
    ['Tom Okafor', ['tokafor']],
    ['Tom', ['tom-okafor']],
    ['Zo\u00eb M\u00fcller', ['zmuller']],
    ['Sam Reyes', ['pnair', 'lwong']],
    // Even the same text: a typed name is not known to be that account.
    ['sreyes', ['sreyes']],
  ] as const) {
    const route = routeForReview({ ...task, tier: 'high', reviewer: name, actualReviewers: accounts });
    expect(route, name).toMatchObject({ reviewerMissing: false, cannotTell: true });
    expect(route.lines[1]).toBe(
      `Named reviewer: ${name}. This pull request\u2019s reviewers in source control: ${accounts.join(', ')}. Rangefinder cannot tell whether that is the same person: the name was typed without an account. Nothing is blocked, and Rangefinder asks nobody for a review.`,
    );
    expect(route.lines.join(' ')).not.toMatch(/is not among/);
  }
  const nobody = routeForReview({ ...task, tier: 'high', reviewer: 'Tom Okafor', actualReviewers: [] });
  expect(nobody).toMatchObject({ reviewerMissing: false, cannotTell: false });
  expect(nobody.lines[1]).toBe(
    'Named reviewer: Tom Okafor. Nobody has been asked to review this pull request in source control, and nobody has reviewed it. Rangefinder asks nobody for a review.',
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

test('only an account written with the name is a recorded login: in brackets, or after an @', () => {
  expect(recordedLogin('Sam Reyes (sreyes)')).toBe('sreyes');
  expect(recordedLogin('@SReyes')).toBe('sreyes');
  expect(recordedLogin('Sam Reyes @sam-reyes')).toBe('sam-reyes');
  expect(recordedLogin('Sam Reyes')).toBeNull();
  expect(recordedLogin('sreyes')).toBeNull();
  expect(recordedLogin('Sam (on leave until Monday)')).toBeNull();
  expect(recordedLogin('sam@example.com')).toBeNull();
});

test('a recorded login is among the reviewers only as the whole account, whatever its letter case', () => {
  expect(includesReviewer('Sam Reyes (sreyes)', ['pnair', 'SReyes'])).toBe(true);
  expect(includesReviewer('@sreyes', ['sreyes'])).toBe(true);
  expect(includesReviewer('Sam Reyes (sreyes)', ['sreyes2'])).toBe(false);
  // No recorded login: never a match, even on the same text.
  expect(includesReviewer('Sam Reyes', ['sam-reyes'])).toBe(false);
  expect(includesReviewer('sreyes', ['sreyes'])).toBe(false);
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

// --- tiers are set by people; the agent only suggests; standing guidance is always high ---

test('a change that edits standing guidance is read as high tier, whatever its task says, and says why', () => {
  const route = routeForReview({ ...task, tier: 'low' }, { guidanceEdited: ['AGENTS.md'] });
  expect(route.tier).toBe('high');
  expect(route.lines[0]).toBe(
    'This change edits standing guidance (AGENTS.md), so it is read as high tier whatever its task says: a change to standing guidance is always high, however small. A person sets the tier; this one is raised and never lowered.',
  );
  // It still names the task, and what the task was set to is not lost.
  expect(route.taskKey).toBe('CLAIM-11');
  expect(route.lines.join(' ')).toMatch(/CLAIM-11 was set to low risk/);
});

test('guidance edited on a task that is already high changes nothing about its tier, and the reviewer line stays', () => {
  const route = routeForReview(
    { ...task, tier: 'high', reviewer: 'Sam Reyes (sreyes)', actualReviewers: ['sreyes'] },
    { guidanceEdited: ['.rangefinder/standards.md', 'CLAUDE.md'] },
  );
  expect(route.tier).toBe('high');
  expect(route.lines[0]).toContain('.rangefinder/standards.md, CLAUDE.md');
  expect(route.lines.join(' ')).toContain('Sam Reyes (sreyes) is the person expected to review it');
});

test('guidance edited on a pull request tied to no task is high too, and the tier of no task is not made up', () => {
  const route = routeForReview(null, { guidanceEdited: ['AGENTS.md'] });
  expect(route).toMatchObject({ tier: 'high', taskKey: null, reviewer: null });
  expect(route.lines.join(' ')).toMatch(/no task|could not be tied to a task/);
  expect(route.lines.join(' ')).toMatch(/no reviewer is recorded/);
});

test('a tier that nobody set, read from what the task touches, is shown as a suggestion, and a person’s tier wins', () => {
  const route = routeForReview({ ...task, tier: 'high', tierRead: true });
  expect(route.lines.join(' ')).toMatch(
    /The tier is a suggestion: the plan gave none, and it was read from what the task says it touches\. A person sets the tier, and a tier a person sets wins\./,
  );
  expect(routeForReview({ ...task, tier: 'high' }).lines.join(' ')).not.toMatch(/suggestion/);
});

test('many guidance files are named a few at a time, and the rest are counted', () => {
  const files = Array.from({ length: 9 }, (_, i) => `a/AGENTS${i}.md`);
  const route = routeForReview({ ...task, tier: 'low' }, { guidanceEdited: files });
  expect(route.lines[0]).toContain('and 4 more');
});

test('high: why this person was named, and the second reviewer, are shown beside the reviewer', () => {
  const route = routeForReview({
    ...task,
    tier: 'high',
    reviewer: 'Ana Lima (alima)',
    because: 'Wrote the table this migration changes',
    second: 'Bo Chen',
    actualReviewers: ['alima'],
  });
  expect(route.lines).toEqual([
    'CLAIM-11 is a high-risk task: Ana Lima (alima) is the person expected to review it, named when the plan was approved, before the work started.',
    'Why Ana Lima (alima) was named: Wrote the table this migration changes',
    'Second reviewer named when the plan was approved: Bo Chen.',
  ]);
});

test('high: a named person with no reason, and no second reviewer, are said so, as advice and nothing blocked', () => {
  const route = routeForReview({
    ...task,
    tier: 'high',
    reviewer: 'Ana Lima (alima)',
    because: null,
    second: null,
    actualReviewers: ['alima'],
  });
  expect(route.lines.slice(1)).toEqual([
    'No reason was recorded with the name when the plan was approved.',
    'No second reviewer was named for this high-risk task. A second person is a second look; this is advice and nothing is blocked.',
  ]);
});

test('high: a second reviewer with a recorded account who is not among the reviewers is pointed out, as advice', () => {
  const lines = routeForReview({
    ...task,
    tier: 'high',
    reviewer: 'Ana Lima (alima)',
    because: 'Owns it',
    second: 'Bo Chen (bchen)',
    actualReviewers: ['alima'],
  }).lines;
  expect(lines).toContain(
    'Bo Chen (bchen) is not among this pull request’s reviewers. This is advice: nothing is blocked, and Rangefinder asks nobody for a review.',
  );
  // A bare name is never said to be missing.
  const bare = routeForReview({
    ...task,
    tier: 'high',
    reviewer: 'Ana Lima (alima)',
    because: 'Owns it',
    second: 'Bo Chen',
    actualReviewers: ['alima'],
  }).lines;
  expect(bare.join(' ')).not.toMatch(/not among/);
});

test('medium: the reason is shown, and there is no second seat', () => {
  const lines = routeForReview({
    ...task,
    tier: 'medium',
    reviewer: 'Ana Lima',
    because: 'Knows the endpoint',
    second: null,
  }).lines;
  expect(lines).toEqual([
    'CLAIM-11 is a medium-risk task: a person reads the important information below (what changed in contracts and stored data, guards removed, tests, and the findings), not every line of the diff.',
    'Named to review it when the plan was approved: Ana Lima.',
    'Why Ana Lima was named: Knows the endpoint',
  ]);
});

test('a change raised to high by guidance edits has the second seat too, said once', () => {
  const lines = routeForReview(
    { ...task, tier: 'medium', reviewer: 'Ana Lima', because: null, second: null, actualReviewers: [] },
    { guidanceEdited: ['AGENTS.md'] },
  ).lines;
  expect(lines.filter((line) => /^No second reviewer was named/.test(line))).toHaveLength(1);
});

const SECOND_CHECK =
  'The second check of its findings is made by a different model than the one that raised them. A person reviews a high-risk change in any case: no model’s check stands in for a person.';

test('high: where a different model makes the second check, that is said, with a person reviewing in any case', () => {
  for (const reviewer of ['Ana Lima (alima)', null]) {
    const lines = routeForReview({ ...task, tier: 'high', reviewer, differentModel: true }).lines;
    expect(lines.at(-1)).toBe(SECOND_CHECK);
  }
  // Raised to high by a guidance edit: the same.
  const raised = routeForReview(
    { ...task, tier: 'low', differentModel: true },
    { guidanceEdited: ['AGENTS.md'] },
  ).lines;
  expect(raised.at(-1)).toBe(SECOND_CHECK);
});

test('where no different model is set, or the tier is not high, nothing is said of one', () => {
  expect(routeForReview({ ...task, tier: 'high', reviewer: 'Ana' }).lines.join(' ')).not.toMatch(
    /different model/,
  );
  expect(
    routeForReview({ ...task, tier: 'high', reviewer: 'Ana', differentModel: false }).lines.join(' '),
  ).not.toMatch(/different model/);
  for (const tier of ['low', 'medium'] as const) {
    expect(routeForReview({ ...task, tier, differentModel: true }).lines.join(' ')).not.toMatch(
      /different model/,
    );
  }
});
