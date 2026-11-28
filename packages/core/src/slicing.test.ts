import { expect, test } from 'vitest';
import {
  neededByAgainstLikely,
  SliceCardNoteSchema,
  SliceCardRequestSchema,
  sliceCardMarks,
  sliceCardNoteLines,
} from './slicing.js';

const ok = (value: unknown) => SliceCardRequestSchema.safeParse(value).success;

test('a slice card holds a tier with a why, a needed-by point, a size and what was deferred, each optional', () => {
  expect(ok({})).toBe(true);
  expect(ok({ tier: 'must-have', tierWhy: 'The pilot cannot start without it.' })).toBe(true);
  expect(ok({ tier: 'fast-follow' })).toBe(true);
  expect(ok({ tier: 'nice-to-have', size: 'small' })).toBe(true);
  expect(ok({ size: 'too-big', deferred: [{ what: 'Photos over 10 MB', to: 'CLAIM-9' }] })).toBe(true);
  expect(ok({ deferred: [{ what: 'Bulk upload', to: 'a later slice, not yet raised' }] })).toBe(true);
  expect(ok({ tier: 'should-have' })).toBe(false);
  expect(ok({ size: 'large' })).toBe(false);
  expect(ok({ owner: 'Ana' })).toBe(false);
});

test('a must-have with no why is kept all the same: the why is asked for and never blocks', () => {
  expect(ok({ tier: 'must-have' })).toBe(true);
});

test('a why that is given must have a character that can be seen, and belongs to a tier', () => {
  expect(ok({ tier: 'must-have', tierWhy: '​​' })).toBe(false);
  expect(ok({ tier: 'must-have', tierWhy: '   ' })).toBe(false);
  expect(ok({ tierWhy: 'A why with no tier.' })).toBe(false);
});

test('a needed-by point is a name and a real date in a year from 2000 to 2100', () => {
  expect(ok({ neededBy: { name: 'Pilot start', date: '2027-03-01' } })).toBe(true);
  for (const date of ['2027-02-30', '1999-12-31', '2101-01-01', '1 March', ''])
    expect(ok({ neededBy: { name: 'Pilot start', date } }), date).toBe(false);
  expect(ok({ neededBy: { name: '  ', date: '2027-03-01' } })).toBe(false);
  expect(ok({ neededBy: { date: '2027-03-01' } })).toBe(false);
});

const note = SliceCardNoteSchema.parse({
  version: 1,
  sliceKey: 'CLAIM-2',
  tier: 'must-have',
  tierWhy: 'The pilot cannot start without it.',
  neededBy: { name: 'Pilot start', date: '2027-03-01' },
  size: 'too-big',
  deferred: [{ what: 'Photos over 10 MB', to: 'CLAIM-9' }],
  by: 'Ana Lima',
  at: '2026-11-28T09:00:00.000Z',
  earlier: [{ tier: 'fast-follow', by: 'Tom Okafor', at: '2026-11-20T09:00:00.000Z' }],
});

test('the note reads on the ticket in plain words, earlier versions included', () => {
  const words = sliceCardNoteLines(note);
  expect(words.summary).toBe(
    'Slice card for CLAIM-2: must have (The pilot cannot start without it.). Needed by 2027-03-01 for Pilot start. Size: too big.',
  );
  expect(words.more).toEqual([
    '- Deferred: Photos over 10 MB. Went to: CLAIM-9.',
    'Written by Ana Lima on 2026-11-28.',
    'Earlier versions, newest first:',
    '- 2026-11-20, Tom Okafor: fast follow.',
  ]);
  expect(`${words.summary}${words.more.join('')}`).not.toContain('—');
});

test('a must-have with no why says "no reason given" on the ticket and on the card', () => {
  const bare = SliceCardNoteSchema.parse({
    version: 1,
    sliceKey: 'CLAIM-2',
    tier: 'must-have',
    by: 'Ana Lima',
    at: '2026-11-28T09:00:00.000Z',
  });
  expect(sliceCardNoteLines(bare).summary).toBe('Slice card for CLAIM-2: must have (no reason given).');
  expect(sliceCardMarks(bare)).toEqual(['Must have: no reason given']);
});

test('a card shows the tier and the needed-by point as quiet marks, and the size only when it is too big', () => {
  expect(sliceCardMarks(note)).toEqual([
    'Must have: The pilot cannot start without it.',
    'Needed by 1 Mar 2027: Pilot start',
    'Too big: slice it again',
  ]);
  expect(sliceCardMarks({ tier: 'nice-to-have', size: 'medium' })).toEqual(['Nice to have']);
  expect(sliceCardMarks({ size: 'small' })).toEqual([]);
});

test('a needed-by date earlier than the likely date is said in plain words, and only then', () => {
  const pilot = { name: 'Pilot start', date: '2027-03-01' };
  expect(neededByAgainstLikely(pilot, '2027-03-14')).toBe(
    'needed by 1 Mar for Pilot start; likely by 14 Mar',
  );
  expect(neededByAgainstLikely(pilot, '2027-03-01')).toBeNull();
  expect(neededByAgainstLikely(pilot, '2027-02-20')).toBeNull();
  expect(neededByAgainstLikely(pilot, null)).toBeNull();
  // Across a year's end both dates carry their year.
  expect(neededByAgainstLikely({ name: 'Renewal season', date: '2026-12-20' }, '2027-01-09')).toBe(
    'needed by 20 Dec 2026 for Renewal season; likely by 9 Jan 2027',
  );
});
