import { commentableLines } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { unifiedDiff } from './diff.js';

const lines = (n: number, from = 1): string =>
  `${Array.from({ length: n }, (_, i) => `line ${i + from}`).join('\n')}\n`;

test('the same lines give no diff, and a file with a different last newline is the same file', () => {
  expect(unifiedDiff(lines(5), lines(5))).toEqual({ text: '', additions: 0, deletions: 0 });
  expect(unifiedDiff('a\nb\n', 'a\nb')).toEqual({ text: '', additions: 0, deletions: 0 });
  expect(unifiedDiff('a\r\nb\r\n', 'a\nb\n').text).toBe('');
});

test('a new file and a removed file are one hunk from or to nothing, as git writes them', () => {
  expect(unifiedDiff('', 'one\ntwo\n')).toEqual({
    text: '@@ -0,0 +1,2 @@\n+one\n+two',
    additions: 2,
    deletions: 0,
  });
  expect(unifiedDiff('one\ntwo\n', '')).toEqual({
    text: '@@ -1,2 +0,0 @@\n-one\n-two',
    additions: 0,
    deletions: 2,
  });
});

test('a change in the middle has three lines of context either side, and the counts', () => {
  const before = lines(20);
  const after = before.replace('line 10\n', 'ten\n');
  const got = unifiedDiff(before, after);
  expect(got.text).toBe(
    '@@ -7,7 +7,7 @@\n line 7\n line 8\n line 9\n-line 10\n+ten\n line 11\n line 12\n line 13',
  );
  expect([got.additions, got.deletions]).toEqual([1, 1]);
  // The line that was added is in the new file, at its place.
  expect(commentableLines(got.text).has(10)).toBe(true);
});

test('changes far apart are two hunks, and changes close together are one', () => {
  const before = lines(40);
  const far = before.replace('line 5\n', 'five\n').replace('line 35\n', 'thirty-five\n');
  expect(unifiedDiff(before, far).text.match(/^@@/gm)).toHaveLength(2);
  const near = before.replace('line 5\n', 'five\n').replace('line 9\n', 'nine\n');
  expect(unifiedDiff(before, near).text.match(/^@@/gm)).toHaveLength(1);
});

test('lines added and removed in one place, in order, with the lines that stay left alone', () => {
  const got = unifiedDiff('a\nb\nc\nd\n', 'a\nx\nc\ny\nd\n');
  expect(got.text).toBe('@@ -1,4 +1,5 @@\n a\n-b\n+x\n c\n+y\n d');
  expect([got.additions, got.deletions]).toEqual([2, 1]);
});

test('a change too large to compare line by line is shown as all removed and all added, and still says so correctly', () => {
  const before = Array.from({ length: 2500 }, (_, i) => `old ${i}`).join('\n');
  const after = Array.from({ length: 2500 }, (_, i) => `new ${i}`).join('\n');
  const got = unifiedDiff(before, after);
  expect([got.additions, got.deletions]).toEqual([2500, 2500]);
  expect(got.text.startsWith('@@ -1,2500 +1,2500 @@\n-old 0')).toBe(true);
});
