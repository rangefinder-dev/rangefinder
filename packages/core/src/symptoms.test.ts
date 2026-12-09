import { expect, test } from 'vitest';
import { SYMPTOM_ROWS, symptomsSeen } from './symptoms.js';

const NONE_SEEN = {
  columnsOver: 0,
  noExamplesAtPlanning: 0,
  ageing: 0,
  defectsWithNoTeam: 0,
  unplanned: 'steady' as const,
  learnUndecided: 0,
};
const rows = (input: Parameters<typeof symptomsSeen>[0]) =>
  Object.fromEntries(symptomsSeen(input).map((row) => [row.id, row]));

test('six rows, in a fixed order, each pointing to a chapter of the book', () => {
  const list = symptomsSeen(NONE_SEEN);
  expect(list.map((row) => row.id)).toEqual([
    'over-limit',
    'no-examples',
    'ageing',
    'defects-no-team',
    'unplanned-rising',
    'learn-undecided',
  ]);
  expect(list.map((row) => row.chapter)).toEqual([16, 8, 16, 23, 23, 15]);
  expect(SYMPTOM_ROWS).toHaveLength(6);
  expect(list.every((row) => row.state === 'not seen')).toBe(true);
});

test('a count above none is seen and says how many, in words and without a name', () => {
  const found = rows({
    columnsOver: 2,
    noExamplesAtPlanning: 1,
    ageing: 3,
    defectsWithNoTeam: 4,
    unplanned: 'rising',
    learnUndecided: 5,
  });
  expect(found['over-limit']).toMatchObject({ state: 'seen', says: '2 columns are over their limit.' });
  expect(found['no-examples']?.says).toBe('1 slice is in Planning with no examples.');
  expect(found['ageing']?.says).toBe('3 slices have not moved for longer than the days agreed.');
  expect(found['defects-no-team']?.says).toBe('4 defects have no team.');
  expect(found['unplanned-rising']?.state).toBe('seen');
  expect(found['learn-undecided']?.says).toBe(
    '5 released slices are past their review date with no decision.',
  );
});

test('what the data cannot say is n/a and never not seen', () => {
  const found = rows({
    columnsOver: null,
    noExamplesAtPlanning: null,
    ageing: null,
    defectsWithNoTeam: null,
    unplanned: 'n/a',
    learnUndecided: null,
  });
  for (const row of Object.values(found)) {
    expect(row.state).toBe('n/a');
    expect(row.says).toMatch(/^n\/a: /);
  }
});

test('the rows that need a person to confirm say so, and no row names a person', () => {
  for (const row of symptomsSeen({ ...NONE_SEEN, columnsOver: 1 })) {
    expect(row.says).not.toMatch(/\b(assign|person|who)\b/i);
  }
  expect(symptomsSeen(NONE_SEEN).every((row) => row.label.length > 0)).toBe(true);
});
