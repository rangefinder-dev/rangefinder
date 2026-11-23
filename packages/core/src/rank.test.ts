import { expect, test } from 'vitest';
import { compareRank, MAX_RANK, RankSchema, rankOf } from './rank.js';
import { SliceSchema } from './slice.js';

test('a smaller token is a higher priority, compared as plain strings', () => {
  expect(compareRank('0|i0007b:', '0|i000b3:')).toBeLessThan(0);
  expect(compareRank('0|i000b3:', '0|i0007b:')).toBeGreaterThan(0);
  expect(compareRank('0|i0007b:', '0|i0007b:')).toBe(0);
  // By code unit, not by any locale: capitals come before small letters, and a digit is not a number.
  expect(compareRank('B', 'a')).toBeLessThan(0);
  expect(compareRank('10', '9')).toBeLessThan(0);
});

test('no rank sorts after any rank, and two without are equal', () => {
  expect(compareRank(null, null)).toBe(0);
  expect(compareRank(null, 'z')).toBeGreaterThan(0);
  expect(compareRank('z', null)).toBeLessThan(0);
  expect(['b', null, 'a', null, 'c'].sort(compareRank)).toEqual(['a', 'b', 'c', null, null]);
});

test('a rank is one short line of text', () => {
  expect(RankSchema.parse('0|i0007b:')).toBe('0|i0007b:');
  expect(RankSchema.safeParse('').success).toBe(false);
  expect(RankSchema.safeParse('x'.repeat(MAX_RANK)).success).toBe(true);
  expect(RankSchema.safeParse('x'.repeat(MAX_RANK + 1)).success).toBe(false);
  expect(RankSchema.safeParse('a\nb').success).toBe(false);
  expect(RankSchema.safeParse('a‮b').success).toBe(false);
});

test('rankOf takes what a tracker gave or nothing, and never throws', () => {
  expect(rankOf('0|i0007b:')).toBe('0|i0007b:');
  for (const odd of [null, undefined, 7, '', 'x'.repeat(MAX_RANK + 1), 'a\u0000b', { value: 'a' }, ['a']]) {
    expect(rankOf(odd)).toBeNull();
  }
});

test('a slice carries a rank, and has none when it is not given', () => {
  const base = {
    key: 'S-1',
    title: 't',
    featureKey: null,
    stage: 'ready',
    intent: '',
    examples: [],
    owningTeam: null,
    updatedAt: null,
  };
  expect(SliceSchema.parse(base).rank).toBeNull();
  expect(SliceSchema.parse({ ...base, rank: '0|a:' }).rank).toBe('0|a:');
  expect(SliceSchema.safeParse({ ...base, rank: 'x'.repeat(MAX_RANK + 1) }).success).toBe(false);
});
