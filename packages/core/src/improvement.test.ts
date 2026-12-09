import { expect, test } from 'vitest';
import { improvementCandidates, improvementWaiting, improvementWords } from './improvement.js';

const NOW = '2026-12-10T00:00:00.000Z';
const slice = (key: string, rank: string | null, over: Record<string, unknown> = {}) => ({
  key,
  title: `Title ${key}`,
  stage: 'committed' as const,
  rank,
  ...over,
});
const weeksAgo = (n: number) => new Date(Date.parse(NOW) - n * 7 * 86_400_000).toISOString();

test('the candidates are the improvement slices in the top N of Committed, in rank order; others and other stages are not', () => {
  const slices = [
    slice('A-4', '0|d'),
    slice('A-1', '0|a', { improvement: true }),
    slice('A-2', '0|b'),
    slice('A-3', '0|c', { improvement: true }),
    slice('A-5', '0|e', { improvement: true }),
    slice('A-6', '0|0', { improvement: true, stage: 'sliced' as const }),
  ];
  expect(improvementCandidates(slices, 3).map((one) => [one.key, one.position])).toEqual([
    ['A-1', 1],
    ['A-3', 3],
  ]);
  expect(improvementCandidates(slices, 5).map((one) => one.key)).toEqual(['A-1', 'A-3', 'A-5']);
});

test('a slice with no rank is below every ranked one, and counted by key among those', () => {
  const slices = [slice('A-2', null, { improvement: true }), slice('A-1', '0|a'), slice('A-3', null)];
  expect(improvementCandidates(slices, 1).map((one) => one.key)).toEqual([]);
  expect(improvementCandidates(slices, 2).map((one) => one.key)).toEqual(['A-2']);
});

test('with no age set the advice is off: nothing is said and nothing needs reading', () => {
  expect(
    improvementWaiting({
      slices: [slice('A-1', '0|a', { improvement: true })],
      topN: 3,
      ageWeeks: null,
      entered: new Map(),
      now: NOW,
    }),
  ).toBeNull();
});

test('one that has waited longer than the weeks agreed is named with its weeks; one at or under is not; one with no known entry is counted, not guessed', () => {
  const slices = [
    slice('A-1', '0|a', { improvement: true }),
    slice('A-2', '0|b', { improvement: true }),
    slice('A-3', '0|c', { improvement: true }),
    slice('A-4', '0|d', { improvement: true }),
  ];
  const entered = new Map([
    ['A-1', weeksAgo(9)],
    ['A-2', weeksAgo(6)],
    ['A-3', weeksAgo(2)],
  ]);
  const said = improvementWaiting({ slices, topN: 4, ageWeeks: 6, entered, now: NOW });
  expect(said).toEqual({
    topN: 4,
    ageWeeks: 6,
    waiting: [{ key: 'A-1', title: 'Title A-1', position: 1, weeks: 9 }],
    ageUnknown: 1,
  });
});

test('nothing candidate means nothing said', () => {
  expect(
    improvementWaiting({ slices: [slice('A-1', '0|a')], topN: 3, ageWeeks: 4, entered: new Map(), now: NOW }),
  ).toEqual({ topN: 3, ageWeeks: 4, waiting: [], ageUnknown: 0 });
});

test('the words say it has waited near the top, name the agreed rule and say that nothing is moved', () => {
  const words = improvementWords(
    { key: 'A-1', title: 'Upgrade the queue', position: 2, weeks: 9 },
    { topN: 3, ageWeeks: 6 },
  );
  expect(words).toContain('Upgrade the queue');
  expect(words).toContain('has waited near the top');
  expect(words).toContain('9 weeks');
  expect(words).toContain('6 weeks');
  expect(words).toContain('goes to the top');
  expect(words).toContain('moves nothing');
  expect(words).not.toMatch(/—/);
});
