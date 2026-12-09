import { expect, test } from 'vitest';
import { commitPractice } from './commit-practice.js';

// Test-first, and tidy-ups in their own commits, read from the commit titles of the pull request
// where the code host gives them, and "not known" where it does not. Titles are all that is read.

const commits = (...titles: string[]) => ({
  commits: titles.map((title, i) => ({
    sha: `${(i + 1).toString(16).padStart(40, '0')}`,
    title,
    author: 'a',
  })),
  total: titles.length,
  truncated: false,
});
const byId = (list: ReturnType<typeof commitPractice>) =>
  Object.fromEntries(list.map((one) => [one.id, one]));

test('where the history cannot be read, both are not known, and it says why', () => {
  for (const comparison of [null, undefined]) {
    const read = byId(commitPractice(comparison));
    expect(read['test-first']).toMatchObject({ answer: 'not known' });
    expect(read['tidy-apart']).toMatchObject({ answer: 'not known' });
    expect(read['test-first']?.evidence).toMatch(/could not be read/);
  }
});

test('a commit titled as a test before the first commit of code says test-first, by the titles', () => {
  const read = byId(commitPractice(commits('test: a refused claim is listed', 'Add the claims endpoint')));
  expect(read['test-first']).toMatchObject({ answer: 'yes' });
  expect(read['test-first']?.evidence).toContain('test: a refused claim is listed');
  expect(read['test-first']?.evidence).toMatch(/commit titles/);
});

test('a commit titled as a test only after the code says it came after', () => {
  const read = byId(commitPractice(commits('Add the claims endpoint', 'Add tests for the endpoint')));
  expect(read['test-first']).toMatchObject({ answer: 'no' });
  expect(read['test-first']?.evidence).toMatch(/after/);
});

test('no commit titled as a test is not known: a test may be inside a commit with another title', () => {
  const read = byId(commitPractice(commits('Add the claims endpoint', 'Fix the typo')));
  expect(read['test-first']).toMatchObject({ answer: 'not known' });
  expect(read['test-first']?.evidence).toMatch(/may be in a commit with another title/);
});

test('a tidy-up in a commit of its own is said, and its absence is not known', () => {
  const yes = byId(commitPractice(commits('refactor: split the claims store', 'Add the endpoint')));
  expect(yes['tidy-apart']).toMatchObject({ answer: 'yes' });
  expect(yes['tidy-apart']?.evidence).toContain('refactor: split the claims store');
  const none = byId(commitPractice(commits('Add the endpoint')));
  expect(none['tidy-apart']).toMatchObject({ answer: 'not known' });
});

test('merge commits are not counted, and a truncated list is said to be cut', () => {
  const cut = {
    ...commits('Merge branch main into x', 'test: first', 'Add it'),
    total: 400,
    truncated: true,
  };
  const read = byId(commitPractice(cut));
  expect(read['test-first']).toMatchObject({ answer: 'yes' });
  expect(read['test-first']?.evidence).toMatch(/only the first 3 of 400 commits/i);
});

test('an empty history is not known, not a no', () => {
  const read = byId(commitPractice(commits()));
  expect(read['test-first']?.answer).toBe('not known');
  expect(read['tidy-apart']?.answer).toBe('not known');
});

test('a hostile title is shown as one bounded line', () => {
  const read = byId(commitPractice(commits(`test: ${'x'.repeat(5000)}\nforged line`, 'Add it')));
  expect(read['test-first']?.evidence.split('\n')).toHaveLength(1);
  expect(read['test-first']?.evidence.length).toBeLessThan(500);
});
