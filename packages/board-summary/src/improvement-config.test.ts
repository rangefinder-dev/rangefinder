import { expect, test } from 'vitest';
import { BoardSummaryConfigSchema } from './config.js';

test('a board config written before improvement work still reads, with the advice off and three places near the top', () => {
  const old = BoardSummaryConfigSchema.parse({
    limits: { 'in-build': 3 },
    staleAfterDays: 4,
    shapedLimit: 2,
    sliceNameForm: '{outcome}',
  });
  expect(old.improvementTopN).toBe(3);
  expect(old.improvementAgeWeeks).toBeNull();
  expect(old.staleAfterDays).toBe(4);
  expect(old.shapedLimit).toBe(2);
});

test('the two new settings are read from the file, and refuse what is not a whole number of places or weeks', () => {
  const set = BoardSummaryConfigSchema.parse({ improvementTopN: 5, improvementAgeWeeks: 6 });
  expect([set.improvementTopN, set.improvementAgeWeeks]).toEqual([5, 6]);
  expect(BoardSummaryConfigSchema.safeParse({ improvementAgeWeeks: 0 }).success).toBe(false);
  expect(BoardSummaryConfigSchema.safeParse({ improvementTopN: 0 }).success).toBe(false);
  expect(BoardSummaryConfigSchema.safeParse({ improvementAgeWeeks: 1.5 }).success).toBe(false);
});
