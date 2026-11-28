import { expect, test } from 'vitest';
import {
  applyDecisionFactsAct,
  DecisionFactsActSchema,
  DecisionFactsNoteSchema,
  decisionFactsNoteLines,
  decisionRecordsNewestFirst,
} from './decision-records.js';

const actor = (at: string, by = 'Priya Nair') => ({ by, at });
const A = 'https://wiki.example.com/adr/1';
const B = 'https://wiki.example.com/adr/2';
const C = 'https://wiki.example.com/adr/3';
const describe = (url: string, decidedOn?: string, decision?: string) =>
  DecisionFactsActSchema.parse({
    type: 'describe-decision-record',
    url,
    ...(decidedOn ? { decidedOn } : {}),
    ...(decision ? { decision } : {}),
  });

test('a date and a one-line statement are recorded for a linked decision record, keyed to its address; what was there before is kept as earlier, never edited', () => {
  const first = applyDecisionFactsAct(
    null,
    'CLAIM',
    describe(A, '2026-10-01', 'Statuses are added by the claims team alone.'),
    actor('2026-11-20T09:00:00.000Z'),
  );
  if (!first.ok) throw new Error(first.reason);
  expect(first.note).toEqual({
    version: 1,
    featureKey: 'CLAIM',
    facts: [
      {
        url: A,
        decidedOn: '2026-10-01',
        decision: 'Statuses are added by the claims team alone.',
        by: 'Priya Nair',
        at: '2026-11-20T09:00:00.000Z',
      },
    ],
    by: 'Priya Nair',
    at: '2026-11-20T09:00:00.000Z',
  });
  expect(first.did).toBe(
    'a decision record is described: decided 2026-10-01. Statuses are added by the claims team alone. (https://wiki.example.com/adr/1)',
  );
  const again = applyDecisionFactsAct(
    first.note,
    'CLAIM',
    describe(A, '2026-10-02', 'Statuses are added by the claims team.'),
    actor('2026-11-21T09:00:00.000Z', 'Raj Patel'),
  );
  if (!again.ok) throw new Error(again.reason);
  expect(again.note.facts).toHaveLength(1);
  expect(again.note.facts[0]).toMatchObject({ decidedOn: '2026-10-02', by: 'Raj Patel' });
  expect(again.note.earlier).toEqual([
    {
      url: A,
      decidedOn: '2026-10-01',
      decision: 'Statuses are added by the claims team alone.',
      by: 'Priya Nair',
      at: '2026-11-20T09:00:00.000Z',
      until: '2026-11-21T09:00:00.000Z',
    },
  ]);
  // The same again changes nothing, and says so.
  expect(
    applyDecisionFactsAct(
      again.note,
      'CLAIM',
      describe(A, '2026-10-02', 'Statuses are added by the claims team.'),
      actor('2026-11-22T09:00:00.000Z'),
    ),
  ).toEqual({ ok: false, reason: 'That changes nothing: the note already says so.' });
  // With neither a date nor a statement, what is recorded is taken away, and kept as earlier.
  const gone = applyDecisionFactsAct(again.note, 'CLAIM', describe(A), actor('2026-11-23T09:00:00.000Z'));
  if (!gone.ok) throw new Error(gone.reason);
  expect(gone.note.facts).toEqual([]);
  expect(gone.note.earlier).toHaveLength(2);
  expect(DecisionFactsNoteSchema.safeParse(gone.note).success).toBe(true);
});

test('the sixth replaced entry lets the oldest go and says so; a statement must be one line a person can see; a day must be a day', () => {
  let note = null as Parameters<typeof applyDecisionFactsAct>[0];
  let dropped = false;
  for (let n = 1; n <= 7; n += 1) {
    const done = applyDecisionFactsAct(
      note,
      'CLAIM',
      describe(A, `2026-10-0${n}`),
      actor(`2026-11-0${n}T09:00:00.000Z`),
    );
    if (!done.ok) throw new Error(done.reason);
    note = done.note;
    dropped = done.dropped;
  }
  expect(note?.earlier).toHaveLength(5);
  expect(dropped).toBe(true);
  expect(
    DecisionFactsActSchema.safeParse({ type: 'describe-decision-record', url: A, decision: ' ​ ' }).success,
  ).toBe(false);
  expect(
    DecisionFactsActSchema.safeParse({ type: 'describe-decision-record', url: A, decision: 'a\nb' }).success,
  ).toBe(false);
  expect(
    DecisionFactsActSchema.safeParse({ type: 'describe-decision-record', url: A, decidedOn: 'soon' }).success,
  ).toBe(false);
  expect(
    DecisionFactsActSchema.safeParse({
      type: 'describe-decision-record',
      url: 'http://x.example',
      decidedOn: '2026-01-01',
    }).success,
  ).toBe(false);
});

test('decision records are listed newest first by the day decided, those with no day after them in the order linked; facts for a record no longer linked are not shown', () => {
  const link = (url: string, label: string) => ({ url, label, by: 'P', at: '2026-11-01T00:00:00.000Z' });
  const facts = [
    { url: A, decidedOn: '2026-09-01', decision: 'One.', by: 'P', at: '2026-11-01T00:00:00.000Z' },
    { url: C, decidedOn: '2026-10-15', by: 'P', at: '2026-11-01T00:00:00.000Z' },
    {
      url: 'https://wiki.example.com/adr/gone',
      decidedOn: '2026-12-01',
      by: 'P',
      at: '2026-11-01T00:00:00.000Z',
    },
  ];
  expect(decisionRecordsNewestFirst([link(A, 'ADR 1'), link(B, 'ADR 2'), link(C, 'ADR 3')], facts)).toEqual([
    { url: C, label: 'ADR 3', decidedOn: '2026-10-15', decision: null },
    { url: A, label: 'ADR 1', decidedOn: '2026-09-01', decision: 'One.' },
    { url: B, label: 'ADR 2', decidedOn: null, decision: null },
  ]);
  expect(decisionRecordsNewestFirst([link(A, 'ADR 1')], null)).toEqual([
    { url: A, label: 'ADR 1', decidedOn: null, decision: null },
  ]);
});

test('the note reads on the ticket in plain words', () => {
  const done = applyDecisionFactsAct(
    null,
    'CLAIM',
    describe(A, '2026-10-01', 'Statuses are added by the claims team alone.'),
    actor('2026-11-20T09:00:00.000Z'),
  );
  if (!done.ok) throw new Error(done.reason);
  expect(decisionFactsNoteLines(done.note)).toEqual({
    summary:
      'Decision records of the feature CLAIM: when each was decided and what it says. Kept by Rangefinder: change it there, not here.',
    more: [
      '- Decided 2026-10-01: Statuses are added by the claims team alone. https://wiki.example.com/adr/1 (recorded by Priya Nair on 2026-11-20)',
    ],
  });
});

// Fix 1: a fact for an address no longer linked does not count toward the cap, and can be taken away.
test('ten records described, one unlinked, a new one linked and described: it is recorded, and what was recorded of the unlinked one is kept as earlier history', () => {
  const url = (n: number) => `https://wiki.example.com/adr/${n}`;
  let note = null as Parameters<typeof applyDecisionFactsAct>[0];
  const linked = Array.from({ length: 10 }, (_, n) => url(n + 1));
  for (let n = 1; n <= 10; n += 1) {
    const done = applyDecisionFactsAct(
      note,
      'CLAIM',
      describe(url(n), '2026-10-01'),
      actor(`2026-11-${10 + n}T09:00:00.000Z`),
      linked,
    );
    if (!done.ok) throw new Error(done.reason);
    note = done.note;
  }
  const now = [...linked.slice(1), url(11)];
  const done = applyDecisionFactsAct(
    note,
    'CLAIM',
    describe(url(11), '2026-10-02'),
    actor('2026-11-25T09:00:00.000Z'),
    now,
  );
  if (!done.ok) throw new Error(done.reason);
  expect(done.note.facts.map((one) => one.url)).toEqual(now);
  expect(done.note.earlier?.[0]).toMatchObject({
    url: url(1),
    gone: true,
    until: '2026-11-25T09:00:00.000Z',
  });
  expect(decisionFactsNoteLines(done.note).more).toContain(
    '- Until 2026-11-25, for a link no longer here: Decided 2026-10-01. https://wiki.example.com/adr/1 (recorded by Priya Nair on 2026-11-11)',
  );
});

test('what is recorded of an address that is no longer linked can be taken away', () => {
  const first = applyDecisionFactsAct(
    null,
    'CLAIM',
    describe(A, '2026-10-01'),
    actor('2026-11-20T09:00:00.000Z'),
    [A],
  );
  if (!first.ok) throw new Error(first.reason);
  const gone = applyDecisionFactsAct(first.note, 'CLAIM', describe(A), actor('2026-11-21T09:00:00.000Z'), []);
  if (!gone.ok) throw new Error(gone.reason);
  expect(gone.note.facts).toEqual([]);
  expect(gone.note.earlier).toHaveLength(1);
});

test('the day decided is between 2000 and 2100, and never after today', () => {
  const at = (decidedOn: string) =>
    DecisionFactsActSchema.safeParse({ type: 'describe-decision-record', url: A, decidedOn });
  expect(at('0001-01-01').success).toBe(false);
  expect(at('2999-01-01').success).toBe(false);
  expect(at('2000-01-01').success).toBe(true);
  expect(at('2999-01-01').error?.issues[0]?.message).toBe('must be a day between 2000 and 2100');
  expect(
    applyDecisionFactsAct(null, 'CLAIM', describe(A, '2026-11-21'), actor('2026-11-20T09:00:00.000Z')),
  ).toEqual({
    ok: false,
    reason: 'A decision cannot be dated after today.',
  });
});
