import { expect, test } from 'vitest';
import {
  AUTHORITY_MARKER,
  AuthorityActSchema,
  AuthorityNoteSchema,
  applyAuthorityAct,
  authorityAdvice,
  authorityNoteLines,
  MAX_EARLIER_AUTHORITY,
} from './authority.js';

const actor = (at: string, by = 'Priya Nair') => ({ by, at });
const act = (over: Record<string, string> = {}) =>
  AuthorityActSchema.parse({
    ownerSettles: 'Wording of messages and the order of screens.',
    goesUp: 'Anything that changes a payout rule.',
    decider: 'Raj Patel',
    ...over,
  });

test('the note kind is its own, named authority', () => {
  expect(AUTHORITY_MARKER).toBe('authority');
});

test('one person records what the owner settles alone, what goes up, and the real decider', () => {
  const done = applyAuthorityAct(null, 'CLAIM-1', act(), actor('2026-12-10T09:00:00.000Z'));
  if (!done.ok) throw new Error(done.reason);
  expect(done.note).toEqual({
    version: 1,
    sliceKey: 'CLAIM-1',
    ownerSettles: 'Wording of messages and the order of screens.',
    goesUp: 'Anything that changes a payout rule.',
    decider: 'Raj Patel',
    by: 'Priya Nair',
    at: '2026-12-10T09:00:00.000Z',
  });
  expect(AuthorityNoteSchema.safeParse(done.note).success).toBe(true);
  expect(done.did).toBe('authority at commitment recorded: decider Raj Patel');
});

test('a second record keeps the first as earlier, newest first, and the last few only', () => {
  let note = null as ReturnType<typeof AuthorityNoteSchema.parse> | null;
  for (let i = 0; i < MAX_EARLIER_AUTHORITY + 3; i += 1) {
    const done = applyAuthorityAct(
      note,
      'CLAIM-1',
      act({ goesUp: `Goes up ${i}.` }),
      actor(`2026-12-1${i % 10}T09:00:00.000Z`),
    );
    if (!done.ok) throw new Error(done.reason);
    note = done.note;
    if (i === MAX_EARLIER_AUTHORITY + 2) expect(done.dropped).toBe(true);
  }
  expect(note?.earlier).toHaveLength(MAX_EARLIER_AUTHORITY);
  expect(note?.earlier?.[0]?.goesUp).toBe(`Goes up ${MAX_EARLIER_AUTHORITY + 1}.`);
});

test('saying it again unchanged changes nothing and is said so', () => {
  const first = applyAuthorityAct(null, 'CLAIM-1', act(), actor('2026-12-10T09:00:00.000Z'));
  if (!first.ok) throw new Error(first.reason);
  const again = applyAuthorityAct(
    first.note,
    'CLAIM-1',
    act(),
    actor('2026-12-11T09:00:00.000Z', 'Someone Else'),
  );
  expect(again).toEqual({ ok: false, reason: 'That changes nothing: the note already says so.' });
});

test('every part must be words a person can see; a blank or invisible part is refused, and a line with a break is not plain text', () => {
  for (const part of ['ownerSettles', 'goesUp', 'decider']) {
    expect(AuthorityActSchema.safeParse({ ...act(), [part]: '   ' }).success, part).toBe(false);
    expect(AuthorityActSchema.safeParse({ ...act(), [part]: '​⠀' }).success, part).toBe(false);
    expect(AuthorityActSchema.safeParse({ ...act(), [part]: 'one\ntwo' }).success, part).toBe(false);
  }
});

test('a note from a newer version, or with a field it does not know, does not read', () => {
  const good = {
    version: 1,
    sliceKey: 'CLAIM-1',
    ownerSettles: 'a',
    goesUp: 'b',
    decider: 'c',
    by: 'd',
    at: '2026-12-10T09:00:00.000Z',
  };
  expect(AuthorityNoteSchema.safeParse(good).success).toBe(true);
  expect(AuthorityNoteSchema.safeParse({ ...good, version: 2 }).success).toBe(false);
  expect(AuthorityNoteSchema.safeParse({ ...good, extra: 1 }).success).toBe(false);
});

test('the words on the ticket say what it is, who recorded it, and that Rangefinder keeps it', () => {
  const done = applyAuthorityAct(null, 'CLAIM-1', act(), actor('2026-12-10T09:00:00.000Z'));
  if (!done.ok) throw new Error(done.reason);
  const words = authorityNoteLines(done.note);
  expect(words.summary).toContain('CLAIM-1');
  expect(words.summary).toContain('Raj Patel');
  expect(words.summary).toContain('Kept by Rangefinder: change it there, not here.');
  expect(words.more.join('\n')).toContain('Priya Nair');
});

test('advice: only where the setting is on, for a committed slice that has none; never for one that has, or one not committed yet', () => {
  const said = (over: Partial<Parameters<typeof authorityAdvice>[0]> = {}) =>
    authorityAdvice({ on: true, stage: 'committed', recorded: false, ...over });
  expect(said()).toHaveLength(1);
  expect(said()[0]).toContain('what its owner settles alone');
  expect(said({ on: false })).toEqual([]);
  expect(said({ recorded: true })).toEqual([]);
  expect(said({ stage: 'sliced' })).toEqual([]);
  expect(said({ stage: 'in-build' })).toHaveLength(1);
  expect(said({ stage: 'released' })).toEqual([]);
});
