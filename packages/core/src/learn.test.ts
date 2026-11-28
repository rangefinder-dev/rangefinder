import { expect, test } from 'vitest';
import {
  ExpectationNoteSchema,
  ExpectationRequestSchema,
  expectationNoteLines,
  isRealDay,
  reviewDateSaid,
} from './learn.js';

const line = {
  expect: 'More claims are sent with a photo.',
  number: '30% of claims',
  measuredIn: 'Claims dashboard',
};

test('a review date is a real day: the 30th of February and month 13 are not', () => {
  expect(isRealDay('2026-12-10')).toBe(true);
  expect(isRealDay('2028-02-29')).toBe(true);
  for (const not of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-1-1', '10/12/2026', 'tomorrow', ''])
    expect(isRealDay(not), not).toBe(false);
});

test('an expectation is one to three lines, each with an optional number and where it is measured, and a real review date', () => {
  const ok = (value: unknown) => ExpectationRequestSchema.safeParse(value).success;
  expect(ok({ lines: [line], reviewOn: '2026-12-10' })).toBe(true);
  expect(ok({ lines: [{ expect: 'Fewer calls about claim status.' }], reviewOn: '2026-12-10' })).toBe(true);
  expect(ok({ lines: [], reviewOn: '2026-12-10' })).toBe(false);
  expect(ok({ lines: [line, line, line, line], reviewOn: '2026-12-10' })).toBe(false);
  expect(ok({ lines: [line], reviewOn: '2026-02-30' })).toBe(false);
  expect(ok({ lines: [{ expect: '   ' }], reviewOn: '2026-12-10' })).toBe(false);
  expect(ok({ lines: [{ expect: 'two\nlines' }], reviewOn: '2026-12-10' })).toBe(false);
  // Who and when are never the request's to say.
  expect(ok({ lines: [line], reviewOn: '2026-12-10', by: 'Someone Else' })).toBe(false);
});

test('the note reads in plain words on the ticket: what is expected, each number and where, the review date, who and when, and earlier versions', () => {
  const note = ExpectationNoteSchema.parse({
    version: 1,
    sliceKey: 'CLAIM-7',
    lines: [line, { expect: 'Fewer calls about claim status.' }],
    reviewOn: '2026-12-10',
    by: 'Ana Lima',
    at: '2026-11-28T09:00:00.000Z',
    earlier: [
      {
        lines: [{ expect: 'People use it.' }],
        reviewOn: '2026-12-01',
        by: 'Ben Okoro',
        at: '2026-11-20T09:00:00.000Z',
      },
    ],
  });
  expect(expectationNoteLines(note)).toEqual({
    summary:
      'What we expect to see once CLAIM-7 is on for users, and when we will look: review on 2026-12-10.',
    more: [
      '- More claims are sent with a photo. Number: 30% of claims. Measured in: Claims dashboard.',
      '- Fewer calls about claim status.',
      'Written by Ana Lima on 2026-11-28.',
      'Earlier versions, newest first:',
      '- 2026-11-20, Ben Okoro, review on 2026-12-01: People use it.',
    ],
  });
});

test('a review date is said against today: to come, today, or passed and by how many days', () => {
  expect(reviewDateSaid('2026-12-10', '2026-11-28')).toEqual({ state: 'to-come', days: 12 });
  expect(reviewDateSaid('2026-11-28', '2026-11-28')).toEqual({ state: 'today', days: 0 });
  expect(reviewDateSaid('2026-11-01', '2026-11-28')).toEqual({ state: 'passed', days: 27 });
});
