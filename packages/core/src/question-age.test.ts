import { expect, test } from 'vitest';
import { openQuestionAges, questionAgeWords } from './question-age.js';

const q = (id: string, at: string, state: 'open' | 'answered' = 'open') => ({ id, at, state });
const NOW = '2026-12-10T10:00:00.000Z';

test('each open question has the whole days since it was raised; an answered one has none', () => {
  const ages = openQuestionAges(
    [
      q('Q1', '2026-12-10T08:00:00.000Z'),
      q('Q2', '2026-12-03T10:00:00.000Z'),
      q('Q3', '2026-11-01T00:00:00.000Z', 'answered'),
    ],
    NOW,
    null,
  );
  expect(ages).toEqual([
    { id: 'Q1', days: 0, overLimit: false },
    { id: 'Q2', days: 7, overLimit: false },
  ]);
});

test('with a wait limit set, a question over it is pointed out; at the limit exactly it is not', () => {
  const ages = openQuestionAges(
    [q('Q1', '2026-12-03T10:00:00.000Z'), q('Q2', '2026-12-02T10:00:00.000Z')],
    NOW,
    7,
  );
  expect(ages).toEqual([
    { id: 'Q1', days: 7, overLimit: false },
    { id: 'Q2', days: 8, overLimit: true },
  ]);
});

test('with the limit null nothing is ever over it: the advice is off', () => {
  expect(openQuestionAges([q('Q1', '2020-01-01T00:00:00.000Z')], NOW, null)[0]?.overLimit).toBe(false);
});

test('a raised time in the future, or one that is not a time, gives no age rather than a wrong one', () => {
  expect(openQuestionAges([q('Q1', '2027-01-01T00:00:00.000Z'), q('Q2', 'not a time')], NOW, 1)).toEqual([]);
});

test('the words say the days, and whose limit it is, in plain terms', () => {
  expect(questionAgeWords({ id: 'Q1', days: 0, overLimit: false }, null)).toBe('raised today');
  expect(questionAgeWords({ id: 'Q1', days: 1, overLimit: false }, null)).toBe('raised 1 day ago');
  expect(questionAgeWords({ id: 'Q1', days: 9, overLimit: true }, 7)).toBe(
    'raised 9 days ago, longer than the 7 days this team set for a question to wait',
  );
});
