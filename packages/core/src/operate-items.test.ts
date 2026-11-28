import { describe, expect, it } from 'vitest';
import {
  addLeftBehind,
  addOccurrence,
  countOccurrences,
  type LeftBehindNote,
  LeftBehindNoteSchema,
  leftBehindLines,
  MAX_LEFT_BEHIND,
  MAX_OCCURRENCES,
  occurrenceLines,
  type ToilOccurrencesNote,
  ToilOccurrencesNoteSchema,
  toilPerWeek,
} from './operate-items.js';

const who = { by: 'Ana Lima', email: 'ana@example.com', at: '2026-11-20T10:00:00.000Z' };

describe('what an incident left behind', () => {
  it('takes a test or a changed instruction by an https link, an alert by its name, a toil item or a slice by its key', () => {
    let note: LeftBehindNote | null = null;
    for (const act of [
      { kind: 'test', value: 'https://github.com/insurer/claims/pull/7' },
      { kind: 'alert', value: 'Queue depth over 500' },
      { kind: 'instruction', value: 'https://wiki.example.com/runbooks/queue' },
      { kind: 'toil', value: 'TOIL-1' },
      { kind: 'slice', value: 'CLAIM-9' },
    ] as const) {
      const done = addLeftBehind(note, 'OPS-2', act, who);
      if (!done.ok) throw new Error(done.reason);
      note = done.note;
    }
    expect(note?.entries.map((entry) => entry.kind)).toEqual([
      'test',
      'alert',
      'instruction',
      'toil',
      'slice',
    ]);
    expect(LeftBehindNoteSchema.parse(note)).toEqual(note);
    expect(note).toMatchObject({ v: 1, incident: 'OPS-2' });
    const words = leftBehindLines(note as LeftBehindNote);
    expect(words.summary).toBe('What incident OPS-2 left behind: 5 things recorded.');
    expect(words.more).toEqual([
      '- A test: https://github.com/insurer/claims/pull/7 (recorded by Ana Lima on 2026-11-20)',
      '- An alert: Queue depth over 500 (recorded by Ana Lima on 2026-11-20)',
      '- A changed instruction: https://wiki.example.com/runbooks/queue (recorded by Ana Lima on 2026-11-20)',
      '- A toil item: TOIL-1 (recorded by Ana Lima on 2026-11-20)',
      '- A slice: CLAIM-9 (recorded by Ana Lima on 2026-11-20)',
    ]);
  });

  it.each([
    [{ kind: 'test', value: 'http://example.com/x' }, /https/],
    [{ kind: 'instruction', value: 'javascript:alert(1)' }, /https/],
    [{ kind: 'alert', value: ' ⠀​ ' }, /can be seen/],
    [{ kind: 'alert', value: 'x'.repeat(201) }, /200/],
    [{ kind: 'toil', value: 'not a key' }, /key/],
    [{ kind: 'slice', value: 'https://example.com' }, /key/],
    [{ kind: 'nothing', value: 'ㅤ  ' }, /can be seen/],
    [{ kind: 'nothing', value: 'x'.repeat(501) }, /500/],
  ] as const)('refuses %j and keeps nothing', (act, reason) => {
    const done = addLeftBehind(null, 'OPS-2', act, who);
    expect(done.ok).toBe(false);
    if (!done.ok) expect(done.reason).toMatch(reason);
  });

  it('"nothing, because" needs a reason a person can see, and is one entry like any other; nothing is ever replaced', () => {
    const first = addLeftBehind(
      null,
      'OPS-3',
      { kind: 'nothing', value: '  A one-off: the supplier was down.  ' },
      who,
    );
    if (!first.ok) throw new Error(first.reason);
    expect(first.note.entries).toEqual([
      { kind: 'nothing', value: 'A one-off: the supplier was down.', ...who },
    ]);
    expect(leftBehindLines(first.note).more).toEqual([
      '- Nothing, because: A one-off: the supplier was down. (recorded by Ana Lima on 2026-11-20)',
    ]);
    const second = addLeftBehind(
      first.note,
      'OPS-3',
      { kind: 'alert', value: 'Supplier down' },
      { ...who, at: '2026-11-21T10:00:00.000Z' },
    );
    if (!second.ok) throw new Error(second.reason);
    // The earlier entry is still there, as it was.
    expect(second.note.entries[0]).toEqual(first.note.entries[0]);
    expect(second.note.entries).toHaveLength(2);
  });

  it(`refuses one more than ${MAX_LEFT_BEHIND}, never dropping one; and the same thing twice`, () => {
    let note: LeftBehindNote | null = null;
    for (let at = 0; at < MAX_LEFT_BEHIND; at += 1) {
      const done = addLeftBehind(note, 'OPS-2', { kind: 'alert', value: `Alert ${at}` }, who);
      if (!done.ok) throw new Error(done.reason);
      note = done.note;
    }
    const over = addLeftBehind(note, 'OPS-2', { kind: 'alert', value: 'One more' }, who);
    expect(over).toEqual({
      ok: false,
      reason: `This incident already has ${MAX_LEFT_BEHIND} things recorded, and no more are kept. Nothing was recorded.`,
    });
    const twice = addLeftBehind(note, 'OPS-2', { kind: 'alert', value: 'Alert 3' }, who);
    expect(twice.ok).toBe(false);
  });

  it('an incident is never what it left behind itself, as a slice or as a toil item, in any letter case', () => {
    for (const kind of ['slice', 'toil'] as const) {
      const done = addLeftBehind(null, 'OPS-2', { kind, value: 'ops-2' }, who);
      expect(done).toEqual({
        ok: false,
        reason:
          'An incident cannot be what it left behind itself: name another ticket. Nothing was recorded.',
      });
    }
  });

  it('a note of a newer version, or of another incident, does not read as this one', () => {
    expect(LeftBehindNoteSchema.safeParse({ v: 2, incident: 'OPS-2', entries: [] }).success).toBe(false);
    expect(() =>
      addLeftBehind({ v: 1, incident: 'OPS-9', entries: [] }, 'OPS-2', { kind: 'alert', value: 'A' }, who),
    ).toThrow();
  });
});

describe('a toil item’s occurrences', () => {
  const at = (day: number): string => new Date(Date.UTC(2026, 10, 1 + day, 9)).toISOString();

  it('"happened again" adds one dated line, with a short note of what happened where one is given', () => {
    const first = addOccurrence(
      null,
      'TOIL-1',
      { note: '  Worker stuck after the deploy.  ' },
      { ...who, at: at(0) },
    );
    if (!first.ok) throw new Error(first.reason);
    const second = addOccurrence(first.note, 'TOIL-1', {}, { ...who, at: at(1) });
    if (!second.ok) throw new Error(second.reason);
    expect(second.note).toEqual({
      v: 1,
      item: 'TOIL-1',
      earlier: 0,
      occurrences: [
        { at: at(0), note: 'Worker stuck after the deploy.', by: 'Ana Lima', email: 'ana@example.com' },
        { at: at(1), by: 'Ana Lima', email: 'ana@example.com' },
      ],
    });
    expect(ToilOccurrencesNoteSchema.parse(second.note)).toEqual(second.note);
    const words = occurrenceLines(second.note);
    expect(words.summary).toBe('Toil item TOIL-1 has happened 2 times since it was first recorded here.');
    expect(words.more).toEqual([
      '- 2026-11-02: happened again (recorded by Ana Lima)',
      '- 2026-11-01: Worker stuck after the deploy. (recorded by Ana Lima)',
    ]);
  });

  it('a note of what happened is at most 200 characters, and one nobody can see is left out', () => {
    const long = addOccurrence(null, 'TOIL-1', { note: 'x'.repeat(201) }, who);
    expect(long.ok).toBe(false);
    const blank = addOccurrence(null, 'TOIL-1', { note: ' ​ ' }, who);
    if (!blank.ok) throw new Error(blank.reason);
    expect(blank.note.occurrences[0]).not.toHaveProperty('note');
  });

  it(`keeps the newest ${MAX_OCCURRENCES} one by one and counts the earlier ones, and a count that may miss some says "at least"`, () => {
    let note: ToilOccurrencesNote | null = null;
    for (let n = 0; n < MAX_OCCURRENCES + 3; n += 1) {
      const done = addOccurrence(
        note,
        'TOIL-1',
        {},
        { ...who, at: new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString() },
      );
      if (!done.ok) throw new Error(done.reason);
      note = done.note;
    }
    expect(note?.occurrences).toHaveLength(MAX_OCCURRENCES);
    expect(note?.earlier).toBe(3);
    const now = Date.parse('2026-11-02T00:00:00.000Z');
    // Every one kept is inside the window, and three earlier ones are not kept: so "at least".
    expect(countOccurrences(note, now, 30)).toEqual({ count: MAX_OCCURRENCES, atLeast: true });
    expect(occurrenceLines(note as ToilOccurrencesNote).summary).toBe(
      `Toil item TOIL-1 has happened ${MAX_OCCURRENCES + 3} times since it was first recorded here.`,
    );
  });

  it('counts the occurrences of the last 30 and 90 days, by the moment each was recorded', () => {
    let note: ToilOccurrencesNote | null = null;
    for (const day of [0, 50, 85, 89]) {
      const done = addOccurrence(note, 'TOIL-2', {}, { ...who, at: at(day) });
      if (!done.ok) throw new Error(done.reason);
      note = done.note;
    }
    const now = Date.parse(at(90));
    expect(countOccurrences(note, now, 30)).toEqual({ count: 2, atLeast: false });
    expect(countOccurrences(note, now, 90)).toEqual({ count: 4, atLeast: false });
    expect(countOccurrences(null, now, 30)).toEqual({ count: 0, atLeast: false });
    // One dated in the future is not counted.
    expect(countOccurrences(note, Date.parse(at(60)), 30)).toEqual({ count: 1, atLeast: false });
  });

  it('per week: the occurrences in each week named, as counts only', () => {
    const a = addOccurrence(null, 'TOIL-1', {}, { ...who, at: '2026-11-03T10:00:00.000Z' });
    if (!a.ok) throw new Error(a.reason);
    const b = addOccurrence(a.note, 'TOIL-1', {}, { ...who, at: '2026-11-12T10:00:00.000Z' });
    if (!b.ok) throw new Error(b.reason);
    const c = addOccurrence(null, 'TOIL-2', {}, { ...who, at: '2026-11-13T10:00:00.000Z' });
    if (!c.ok) throw new Error(c.reason);
    const weeks = toilPerWeek([b.note, c.note], ['2026-10-26', '2026-11-02', '2026-11-09']);
    expect(weeks).toEqual([
      { week: '2026-10-26', count: 0 },
      { week: '2026-11-02', count: 1 },
      { week: '2026-11-09', count: 2 },
    ]);
    expect(JSON.stringify(weeks)).not.toMatch(/Ana|example\.com/);
  });
});
