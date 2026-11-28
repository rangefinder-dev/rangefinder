import { expect, test } from 'vitest';
import {
  applyLinkCheckAct,
  LinkCheckActSchema,
  LinkChecksNoteSchema,
  linkCheckDue,
  linkCheckSaid,
  linkChecksNoteLines,
} from './link-checks.js';

const URL_A = 'https://wiki.example.com/design/a';
const act = (over: Record<string, unknown> = {}) =>
  LinkCheckActSchema.parse({ type: 'record-link-check', url: URL_A, checkedOn: '2026-11-01', ...over });
const actor = (at: string, by = 'Ana Lima') => ({ by, at });

test('a check is recorded for a link by its address: the day, and who checked (the person recording it unless another name is typed); an earlier check is kept, never edited', () => {
  const first = applyLinkCheckAct(null, 'CLAIM-1', act(), actor('2026-11-02T09:00:00.000Z'));
  if (!first.ok) throw new Error(first.reason);
  expect(first.note).toEqual({
    version: 1,
    on: 'CLAIM-1',
    checks: [
      {
        url: URL_A,
        checkedOn: '2026-11-01',
        checkedBy: 'Ana Lima',
        by: 'Ana Lima',
        at: '2026-11-02T09:00:00.000Z',
      },
    ],
    by: 'Ana Lima',
    at: '2026-11-02T09:00:00.000Z',
  });
  expect(first.did).toBe(
    'a link is recorded as checked against the code or the system on 2026-11-01 by Ana Lima (https://wiki.example.com/design/a)',
  );
  const second = applyLinkCheckAct(
    first.note,
    'CLAIM-1',
    act({ checkedOn: '2026-11-20', checkedBy: 'Raj Patel' }),
    actor('2026-11-21T09:00:00.000Z'),
  );
  if (!second.ok) throw new Error(second.reason);
  expect(second.note.checks).toEqual([
    {
      url: URL_A,
      checkedOn: '2026-11-20',
      checkedBy: 'Raj Patel',
      by: 'Ana Lima',
      at: '2026-11-21T09:00:00.000Z',
    },
  ]);
  expect(second.note.earlier).toEqual([
    {
      url: URL_A,
      checkedOn: '2026-11-01',
      checkedBy: 'Ana Lima',
      by: 'Ana Lima',
      at: '2026-11-02T09:00:00.000Z',
      until: '2026-11-21T09:00:00.000Z',
    },
  ]);
  expect(LinkChecksNoteSchema.safeParse(second.note).success).toBe(true);
  expect(linkChecksNoteLines(second.note)).toEqual({
    summary:
      'When the linked documents of CLAIM-1 were last checked against the code or the system. Kept by Rangefinder: change it there, not here.',
    more: [
      '- Last checked on 2026-11-20 by Raj Patel: https://wiki.example.com/design/a (recorded by Ana Lima on 2026-11-21)',
      'Earlier checks, newest first:',
      '- Checked on 2026-11-01 by Ana Lima: https://wiki.example.com/design/a (recorded by Ana Lima on 2026-11-02)',
    ],
  });
});

test('a day after today is refused, the same check again changes nothing, and the sixth earlier check lets the oldest go', () => {
  expect(
    applyLinkCheckAct(null, 'CLAIM-1', act({ checkedOn: '2026-11-03' }), actor('2026-11-02T09:00:00.000Z')),
  ).toEqual({
    ok: false,
    reason: 'A check cannot be dated after today.',
  });
  let note = null as Parameters<typeof applyLinkCheckAct>[0];
  let dropped = false;
  for (let n = 1; n <= 7; n += 1) {
    const done = applyLinkCheckAct(
      note,
      'CLAIM-1',
      act({ checkedOn: `2026-11-0${n}` }),
      actor(`2026-11-1${n}T09:00:00.000Z`),
    );
    if (!done.ok) throw new Error(done.reason);
    note = done.note;
    dropped = done.dropped;
  }
  expect(note?.earlier).toHaveLength(5);
  expect(dropped).toBe(true);
  expect(
    applyLinkCheckAct(note, 'CLAIM-1', act({ checkedOn: '2026-11-07' }), actor('2026-11-20T09:00:00.000Z')),
  ).toEqual({
    ok: false,
    reason: 'That changes nothing: the note already says so.',
  });
  expect(
    LinkCheckActSchema.safeParse({ type: 'record-link-check', url: URL_A, checkedOn: 'today' }).success,
  ).toBe(false);
  expect(
    LinkCheckActSchema.safeParse({
      type: 'record-link-check',
      url: URL_A,
      checkedOn: '2026-11-01',
      checkedBy: ' ',
    }).success,
  ).toBe(false);
});

test('a link is due when it was never checked, or last checked more than the number of days ago; with the number off nothing is due', () => {
  const today = '2026-11-29';
  expect(linkCheckDue(null, today, 90)).toBe('never');
  expect(linkCheckDue('2026-08-31', today, 90)).toBeNull();
  expect(linkCheckDue('2026-08-30', today, 90)).toBe('old');
  expect(linkCheckDue('2026-11-29', today, 90)).toBeNull();
  expect(linkCheckDue(null, today, null)).toBeNull();
  expect(linkCheckSaid(null)).toBe('Never checked against the code or the system.');
  expect(linkCheckSaid({ checkedOn: '2026-11-01', checkedBy: 'Raj Patel' })).toBe(
    'Last checked against the code or the system on 2026-11-01 by Raj Patel.',
  );
});
