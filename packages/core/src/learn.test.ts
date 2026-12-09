import { expect, test } from 'vitest';
import {
  ExpectationNoteSchema,
  ExpectationRequestSchema,
  expectationNoteLines,
  flagRemovalTask,
  isRealDay,
  LearnDecisionNoteSchema,
  LearnDecisionRequestSchema,
  learnDecisionNoteLines,
  releasedNotDecided,
  reviewDateSaid,
  undecidedByWeek,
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

test('a Learn decision reads in plain words on the ticket: the decision, why, what was seen against each expectation, and the earlier ones as replaced', () => {
  const note = LearnDecisionNoteSchema.parse({
    version: 1,
    sliceKey: 'CLAIM-7',
    decisions: [
      {
        decision: 'change',
        why: 'People send photos, but most are refused as blurred.',
        seen: [{ expect: 'More claims are sent with a photo.', result: 'met', line: '34% in two weeks.' }],
        followUp: 'CLAIM-31',
        by: 'Ana Lima',
        at: '2026-12-10T09:00:00.000Z',
      },
      {
        decision: 'stop',
        why: 'Too early to tell.',
        seen: [],
        flag: 'Left on for the pilot group.',
        by: 'Ben Okoro',
        at: '2026-12-01T09:00:00.000Z',
        replaced: true,
      },
    ],
  });
  expect(learnDecisionNoteLines(note)).toEqual({
    summary: 'Learn decision for CLAIM-7: change. Decided by Ana Lima on 2026-12-10.',
    more: [
      'Why: People send photos, but most are refused as blurred.',
      '- Expected: More claims are sent with a photo. Seen: met. 34% in two weeks.',
      'Follow-up: CLAIM-31',
      'Earlier decisions, since replaced, newest first:',
      '- 2026-12-01, Ben Okoro: stop. Why: Too early to tell. What happens to the flag: Left on for the pilot group.',
    ],
  });
});

test('a Learn decision request: stop says what happens to the flag, only change names a follow-up, and who and when are never sent', () => {
  const ok = (value: unknown) => LearnDecisionRequestSchema.safeParse(value).success;
  const base = { why: 'It did what we expected.', seen: [] };
  expect(ok({ ...base, decision: 'continue' })).toBe(true);
  expect(ok({ ...base, decision: 'change', followUp: 'Shorter form, in the next slice' })).toBe(true);
  expect(ok({ ...base, decision: 'change' })).toBe(true);
  expect(ok({ ...base, decision: 'stop', flag: 'Turned off; removed in CLAIM-40.' })).toBe(true);
  expect(ok({ ...base, decision: 'stop' })).toBe(false);
  expect(ok({ ...base, decision: 'continue', followUp: 'x' })).toBe(false);
  expect(ok({ ...base, decision: 'continue', flag: 'x' })).toBe(false);
  expect(ok({ ...base, decision: 'maybe' })).toBe(false);
  expect(ok({ decision: 'continue', why: '  ', seen: [] })).toBe(false);
  expect(ok({ ...base, decision: 'continue', by: 'Someone Else' })).toBe(false);
  expect(ok({ ...base, decision: 'continue', seen: [{ result: 'met', line: 'Yes.' }] })).toBe(true);
  expect(ok({ ...base, decision: 'continue', seen: [{ result: 'sort of', line: 'Yes.' }] })).toBe(false);
});

test('released and not decided is counted per team, split by the review date, and those past it are listed oldest first', () => {
  const slice = (key: string, team: string | null, reviewOn: string | null, decided = false) => ({
    key,
    title: `Title of ${key}`,
    team,
    reviewOn,
    decided,
  });
  const counted = releasedNotDecided(
    [
      slice('A-1', 'claims', '2026-12-10'),
      slice('A-2', 'claims', '2026-11-20'),
      slice('A-3', 'claims', null),
      slice('A-4', 'claims', '2026-11-01', true),
      slice('B-1', 'sales', '2026-11-28'),
      slice('B-2', 'sales', '2026-10-30'),
      slice('C-1', null, null),
    ],
    '2026-11-28',
  );
  expect(counted.teams).toEqual([
    { team: 'claims', notReached: 1, passed: 1, noDate: 1 },
    { team: 'sales', notReached: 0, passed: 2, noDate: 0 },
    { team: null, notReached: 0, passed: 0, noDate: 1 },
  ]);
  // A review date of today has been reached: it is due, with the ones past it.
  expect(counted.passed.map((one) => [one.key, one.reviewOn, one.days])).toEqual([
    ['B-2', '2026-10-30', 29],
    ['A-2', '2026-11-20', 8],
    ['B-1', '2026-11-28', 0],
  ]);
  expect(JSON.stringify(counted)).not.toContain('A-4');
});

test('released and not decided by week: a slice counts from the week it was released until it is decided or closed', () => {
  const at = (day: string) => Date.parse(`${day}T12:00:00Z`);
  const weeks = undecidedByWeek(
    [
      { releasedAt: at('2026-11-03'), decidedAt: null, leftAt: null },
      { releasedAt: at('2026-11-10'), decidedAt: at('2026-11-18'), leftAt: null },
      { releasedAt: at('2026-11-10'), decidedAt: null, leftAt: at('2026-11-25') },
      // When it was released is not known: it is counted in no week but the one under way.
      { releasedAt: null, decidedAt: null, leftAt: null },
    ],
    { since: new Date('2026-11-02T00:00:00Z'), until: new Date('2026-11-28T09:00:00Z') },
  );
  expect(weeks).toEqual([
    { week: '2026-11-02', count: 1 },
    { week: '2026-11-09', count: 3 },
    { week: '2026-11-16', count: 2 },
    { week: '2026-11-23', count: 2 },
  ]);
});

test('the flag-removal task, ready to copy: the flag by name, the decision, and the review question with what was seen', () => {
  const task = flagRemovalTask({
    sliceKey: 'CLAIM-7',
    sliceTitle: 'Send a photo of the receipt',
    flagName: 'claims.photo',
    rung: 'everyone',
    reviewOn: '2026-12-10',
    decision: {
      decision: 'continue',
      why: 'It did what we expected.',
      seen: [{ expect: 'More claims are sent with a photo.', result: 'met', line: '34% in two weeks.' }],
      by: 'Ana Lima',
      at: '2026-12-10T09:00:00.000Z',
    },
  });
  expect(task.title).toBe('Remove the flag claims.photo');
  expect(task.text.split('\n')).toEqual([
    'Remove the flag claims.photo',
    '',
    'Slice: CLAIM-7 Send a photo of the receipt',
    'The flag is recorded as on for everyone.',
    'Learn decision: continue, by Ana Lima on 2026-12-10. It did what we expected.',
    'Review question: did we see what we expected, at the review on 2026-12-10?',
    '- Expected: More claims are sent with a photo. Seen: met. 34% in two weeks.',
    'The decision is made, so the flag has done its work: remove it from the code and from the flag service.',
    'Where a release flag holds this slice, that flag is removed by a task of its own; this task is for the flag of the slice.',
    'Close this task only after the review has been held, not when the code is merged.',
  ]);
  // No flag name kept, no expectation, and a stop that says what happens to the flag.
  const bare = flagRemovalTask({
    sliceKey: 'CLAIM-7',
    sliceTitle: 'Send a photo',
    flagName: null,
    rung: 'testers',
    reviewOn: null,
    decision: {
      decision: 'stop',
      why: 'Nobody used it.',
      seen: [],
      flag: 'Turned off today.',
      by: 'Ana Lima',
      at: '2026-12-10T09:00:00.000Z',
    },
  });
  expect(bare.title).toBe('Remove the flag of CLAIM-7');
  expect(bare.text).toContain(
    'Review question: no expectation was written down, so there was nothing to hold it against.',
  );
  expect(bare.text).toContain('What happens to the flag, as the decision says: Turned off today.');
});

test('years: a review date a person may give is a real day from 2000 to 2100', () => {
  const ok = (reviewOn: string) => ExpectationRequestSchema.safeParse({ lines: [line], reviewOn }).success;
  expect(['2000-01-01', '2100-12-31', '2028-02-29'].map(ok)).toEqual([true, true, true]);
  expect(['1999-12-31', '2101-01-01', '0000-01-01', '9999-12-31', '2026-02-30'].map(ok)).toEqual([
    false,
    false,
    false,
    false,
    false,
  ]);
  // A note kept before this rule still reads: it is never taken for damaged.
  expect(
    ExpectationNoteSchema.safeParse({
      version: 1,
      sliceKey: 'CLAIM-7',
      lines: [line],
      reviewOn: '2150-01-01',
      by: 'Ana Lima',
      at: '2026-11-28T09:00:00.000Z',
    }).success,
  ).toBe(true);
});

test('a decision note says each expectation in full: its number and where it is measured too', () => {
  const note = LearnDecisionNoteSchema.parse({
    version: 1,
    sliceKey: 'CLAIM-7',
    decisions: [
      {
        decision: 'continue',
        why: 'It did.',
        seen: [{ ...line, result: 'met', line: '34% in two weeks.' }],
        by: 'Ana Lima',
        at: '2026-12-10T09:00:00.000Z',
      },
    ],
  });
  expect(learnDecisionNoteLines(note).more[1]).toBe(
    '- Expected: More claims are sent with a photo. Number: 30% of claims. Measured in: Claims dashboard. Seen: met. 34% in two weeks.',
  );
});
