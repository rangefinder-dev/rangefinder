import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import {
  applySpecOperation,
  type Specification,
  SpecOperationSchema,
  specRevision,
  startSpecification,
} from '@rangefinder-dev/core';
import { MAX_NOTE_CHARS, type NoteInput, PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, it } from 'vitest';
import {
  keepSpecification,
  NewerSpecificationError,
  OtherSpecificationError,
  packWhys,
  readSpecification,
  SPEC_LOG_MARKER,
  SPEC_MARKER,
  SpecTooLargeError,
  specNotes,
} from './keep.js';

const ana = { id: 'ana', name: 'Ana Lima', email: 'ana@example.test' };
const now = new Date('2026-11-25T09:00:00.000Z');

function world() {
  const tracker = new InMemoryTracker(sampleData());
  const writer = new InMemoryTrackerWriter(tracker);
  /** A writer that fails on the notes named, as the tracker would in an outage, and records every write. */
  const writes: string[] = [];
  let failing: string[] = [];
  const flaky = {
    upsertNote: async (key: string, input: NoteInput) => {
      if (failing.includes(input.marker)) throw new PortUnavailableError('tracker');
      writes.push(input.marker);
      return writer.upsertNote(key, input);
    },
  };
  const text = (marker: string) => writer.notes('CLAIM-1').find((n) => n.marker === marker)?.text ?? null;
  return {
    tracker,
    writer,
    flaky,
    writes,
    text,
    fail: (...markers: string[]) => {
      failing = markers;
    },
  };
}
type Op = Record<string, unknown>;
function applied(spec: Specification, ...ops: Op[]): Specification {
  let next = spec;
  for (const op of ops) {
    const done = applySpecOperation(next, SpecOperationSchema.parse(op), { actor: 'Ana Lima', now });
    if (!done.ok) throw new Error(done.reason);
    next = done.spec;
  }
  return next;
}
async function specFor(tracker: InMemoryTracker, ...ops: Op[]): Promise<Specification> {
  const slice = await tracker.getSlice('CLAIM-1');
  if (!slice) throw new Error('no slice');
  const started = startSpecification(slice);
  if (!started.ok) throw new Error(started.reason);
  return applied(started.spec, ...ops);
}
const kept = async (tracker: InMemoryTracker) => {
  const read = await readSpecification(tracker, 'CLAIM-1');
  if (read.state !== 'kept') throw new Error(`expected a kept specification, got ${read.state}`);
  return read;
};
const question = { type: 'add-question', question: 'Is there a cap?', whoKnows: 'PO', changesBuild: true };
const answer = { type: 'answer-question', id: 'Q1', what: 'Cap at 500', why: 'Pilot risk' };
const scope = { type: 'add-out-of-scope', text: 'Automatic approval', laterSlice: 'CLAIM-2' };
const session = { type: 'start-session', business: 'Ana', technical: 'Ben', testing: 'Cy' };
/** Enough to need two notes: the definition fits one, the definition and the history together do not. */
const bigDecisions = (count: number, from = 0): Op[] =>
  Array.from({ length: count }, (_, i) => ({
    type: 'add-decision',
    what: `Decision ${from + i} ${'w'.repeat(560)}`,
    why: 'y'.repeat(590),
  }));
const bigExamples: Op[] = Array.from({ length: 5 }, (_, i) => ({
  type: 'add-example',
  title: `Example ${i}`,
  given: 'g'.repeat(600),
  when: 'w'.repeat(600),
  then: 't'.repeat(600),
}));

describe('one note where it fits', () => {
  it('round-trips: what is read back is exactly what was kept, from one comment', async () => {
    const { tracker, writer } = world();
    const spec = await specFor(
      tracker,
      question,
      answer,
      scope,
      session,
      { type: 'add-example', title: 'Unicode é中 "quoted" \\ back', given: 'a', when: 'b', then: 'c' },
      { type: 'end-session' },
      { type: 'declare-scenarios' },
    );
    expect(await keepSpecification(writer, 'CLAIM-1', spec, null, ana)).toEqual({
      written: true,
      historyWritten: true,
    });
    const back = await kept(tracker);
    expect(back.spec).toEqual(spec);
    expect(specRevision(back.spec)).toBe(specRevision(spec));
    expect(back).toMatchObject({ split: false, problems: [] });
    expect(writer.notes('CLAIM-1').map((n) => n.marker)).toEqual([SPEC_MARKER]);
    expect(writer.notes('CLAIM-1')[0]?.attribution).toContain('Ana Lima');
    expect(SPEC_MARKER).toBe('specification-v1');
  });

  it('begins with a rendering people can read, and ends with the one line Rangefinder reads', async () => {
    const { tracker, writer, text } = world();
    const spec = await specFor(tracker, question, scope, {
      type: 'add-decision',
      what: 'Photo first',
      why: 'Cheapest',
    });
    await keepSpecification(writer, 'CLAIM-1', spec, null, ana);
    const lines = (text(SPEC_MARKER) ?? '').split('\n');
    expect(lines[0]).toBe('Specification of CLAIM-1. Kept by Rangefinder: change it there, not here.');
    const readable = lines.slice(0, -1).join('\n');
    expect(readable).toContain(
      'CLAIM-1-E1\n  Given a policy holder with an active policy\n  When they submit a claim for one item with a photo of the receipt\n  Then the claim is recorded and appears in the claims team queue',
    );
    expect(readable).toContain('Out of scope\n- Automatic approval (later: CLAIM-2)');
    expect(readable).toContain(
      'Open questions\n- Q1: Is there a cap? Who would know: PO. Its answer would change what gets built.',
    );
    expect(readable).toContain('Latest decisions\n- 2026-11-25: Photo first Why: Cheapest (Ana Lima)');
    expect(readable).not.toContain('{"');
    expect(lines.at(-2)).toBe('Everything below this line is for Rangefinder. Do not edit it.');
    expect(JSON.parse(lines.at(-1) ?? '')).toMatchObject({ version: 1, sliceKey: 'CLAIM-1' });
  });

  it('never reads the readable part: scribble on it and the specification is unchanged', async () => {
    const { tracker, writer, text } = world();
    const spec = await specFor(tracker, scope);
    await keepSpecification(writer, 'CLAIM-1', spec, null, ana);
    const lines = (text(SPEC_MARKER) ?? '').split('\n');
    const scribbled = [
      'Given anything at all',
      '{"version":1,"sliceKey":"CLAIM-1","examples":[]}',
      lines.at(-1),
    ].join('\n');
    await writer.upsertNote('CLAIM-1', { marker: SPEC_MARKER, text: scribbled, actor: ana });
    expect((await kept(tracker)).spec).toEqual(spec);
  });

  it('a write that fails leaves the ticket exactly as it was', async () => {
    const { tracker, writer, flaky, fail, text } = world();
    const before = await specFor(tracker, scope);
    await keepSpecification(writer, 'CLAIM-1', before, null, ana);
    const was = text(SPEC_MARKER);
    fail(SPEC_MARKER);
    await expect(
      keepSpecification(flaky, 'CLAIM-1', applied(before, question), await kept(tracker), ana),
    ).rejects.toBeInstanceOf(PortUnavailableError);
    expect(text(SPEC_MARKER)).toBe(was);
    expect((await kept(tracker)).spec).toEqual(before);
  });
});

describe('two notes when one will not hold it', () => {
  /** Kept in two notes, with everything written. */
  async function split() {
    const w = world();
    const spec = await specFor(w.tracker, ...bigExamples, question, ...bigDecisions(14));
    expect(specNotes(spec, null).single).toBeNull();
    expect(await keepSpecification(w.flaky, 'CLAIM-1', spec, null, ana)).toEqual({
      written: true,
      historyWritten: true,
    });
    return { ...w, spec };
  }

  it('splits the history into a second comment, and reads the two back as one', async () => {
    const { tracker, writer, spec, writes, text } = await split();
    // Going from one note to two, the history goes first: until the definition says so, nobody
    // reads it, so a failure in between loses nothing.
    expect(writes).toEqual([SPEC_LOG_MARKER, SPEC_MARKER]);
    const back = await kept(tracker);
    expect(back.spec).toEqual(spec);
    expect(back).toMatchObject({ split: true, problems: [] });
    expect(back.historyUnwritten).toBeUndefined();
    expect(
      writer
        .notes('CLAIM-1')
        .map((n) => n.marker)
        .sort(),
    ).toEqual([SPEC_LOG_MARKER, SPEC_MARKER]);
    for (const marker of [SPEC_MARKER, SPEC_LOG_MARKER]) {
      expect((text(marker) ?? '').length).toBeLessThanOrEqual(MAX_NOTE_CHARS);
    }
    // The definition carries the counters and what history it expects; the history is in the other.
    const machine = JSON.parse((text(SPEC_MARKER) ?? '').split('\n').at(-1) ?? '');
    expect(machine.counters).toEqual(spec.counters);
    expect(machine.history.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(machine).not.toHaveProperty('decisions');
    expect(text(SPEC_LOG_MARKER)).toContain('Latest decisions\n');
  });

  it('once split, the definition is written first', async () => {
    const { tracker, flaky, spec, writes } = await split();
    writes.length = 0;
    await keepSpecification(flaky, 'CLAIM-1', applied(spec, answer), await kept(tracker), ana);
    expect(writes).toEqual([SPEC_MARKER, SPEC_LOG_MARKER]);
  });

  it('an act that touches no history writes only the definition', async () => {
    const { tracker, flaky, spec, writes } = await split();
    writes.length = 0;
    await keepSpecification(flaky, 'CLAIM-1', applied(spec, scope), await kept(tracker), ana);
    expect(writes).toEqual([SPEC_MARKER]);
  });

  it('when the history cannot be written, the act is kept, read back whole, said, and repaired by the next act', async () => {
    const { tracker, flaky, spec, fail, writes } = await split();
    const answered = applied(spec, answer);
    fail(SPEC_LOG_MARKER);
    expect(await keepSpecification(flaky, 'CLAIM-1', answered, await kept(tracker), ana)).toEqual({
      written: true,
      historyWritten: false,
    });
    // Nothing is lost and nothing is doubled: the definition carried the lines the history lacks.
    const after = await kept(tracker);
    expect(after.spec).toEqual(answered);
    expect(after.historyUnwritten).toBe(true);
    expect(after.spec.decisions.filter((d) => d.what === 'Cap at 500')).toHaveLength(1);
    // A second failure in a row still loses nothing.
    const more = applied(answered, { type: 'add-decision', what: 'Second', why: '' });
    await keepSpecification(flaky, 'CLAIM-1', more, after, ana);
    expect((await kept(tracker)).spec).toEqual(more);
    // The next act that gets through writes the history afresh.
    fail();
    writes.length = 0;
    const repaired = applied(more, scope);
    expect(await keepSpecification(flaky, 'CLAIM-1', repaired, await kept(tracker), ana)).toEqual({
      written: true,
      historyWritten: true,
    });
    expect(writes).toEqual([SPEC_MARKER, SPEC_LOG_MARKER]);
    const whole = await kept(tracker);
    expect(whole.spec).toEqual(repaired);
    expect(whole.historyUnwritten).toBeUndefined();
  });

  it('when the definition cannot be written, nothing is written at all', async () => {
    const { tracker, flaky, spec, fail, text } = await split();
    const was = [text(SPEC_MARKER), text(SPEC_LOG_MARKER)];
    fail(SPEC_MARKER);
    await expect(
      keepSpecification(flaky, 'CLAIM-1', applied(spec, answer), await kept(tracker), ana),
    ).rejects.toBeInstanceOf(PortUnavailableError);
    expect([text(SPEC_MARKER), text(SPEC_LOG_MARKER)]).toEqual(was);
    expect((await kept(tracker)).spec).toEqual(spec);
  });

  it('going from one note to two: a failure at either write leaves the one note whole', async () => {
    for (const failing of [SPEC_LOG_MARKER, SPEC_MARKER]) {
      const { tracker, flaky, fail } = world();
      const small = await specFor(tracker, ...bigExamples, question, ...bigDecisions(2));
      await keepSpecification(flaky, 'CLAIM-1', small, null, ana);
      const big = applied(small, ...bigDecisions(12, 2));
      fail(failing);
      await expect(keepSpecification(flaky, 'CLAIM-1', big, await kept(tracker), ana)).rejects.toBeInstanceOf(
        PortUnavailableError,
      );
      const after = await kept(tracker);
      expect(after.spec).toEqual(small);
      expect(after).toMatchObject({ split: false, problems: [] });
    }
  });

  it('goes back to one note when it fits again, and no longer reads the second', async () => {
    const { tracker, flaky, writer } = await split();
    const small = await specFor(tracker, question);
    await keepSpecification(flaky, 'CLAIM-1', small, await kept(tracker), ana);
    await writer.upsertNote('CLAIM-1', { marker: SPEC_LOG_MARKER, text: 'scribble', actor: ana });
    expect(await kept(tracker)).toMatchObject({ spec: small, split: false, problems: [] });
  });

  it('a history that matches nothing the definition expects is said, and what can be read is shown', async () => {
    const { tracker, writer, spec } = await split();
    await writer.upsertNote('CLAIM-1', { marker: SPEC_LOG_MARKER, text: 'scribbled over', actor: ana });
    const back = await kept(tracker);
    expect(back.spec.examples).toEqual(spec.examples);
    expect(back.spec.decisions).toEqual([]);
    expect(back.problems).toEqual([
      'The decision log and sessions kept on the ticket do not match what the specification expects (the comment may have been edited by hand, or a write was lost). What can be read is shown.',
    ]);
  });
});

describe('what is never accepted on reading', () => {
  const machineOf = (spec: Specification) =>
    JSON.parse((specNotes(spec, null).single ?? '').split('\n').at(-1) ?? '');
  const withMachine = async (w: ReturnType<typeof world>, machine: unknown) =>
    w.writer.upsertNote('CLAIM-1', {
      marker: SPEC_MARKER,
      text: `Readable.\n${JSON.stringify(machine)}`,
      actor: ana,
    });

  it('identical duplicates are one; two different things under one id are a problem, not a guess', async () => {
    const w = world();
    const spec = await specFor(w.tracker, question, answer, {
      type: 'add-decision',
      what: 'Second',
      why: '',
    });
    const machine = machineOf(spec);
    const [d1, d2] = machine.decisions;
    await withMachine(w, {
      ...machine,
      decisions: [d1, d2, d1],
      examples: [...machine.examples, machine.examples[0]],
    });
    expect(await kept(w.tracker)).toMatchObject({ spec, problems: [] });

    await withMachine(w, { ...machine, decisions: [d1, { ...d1, what: 'Something else' }, d2] });
    const differing = await kept(w.tracker);
    expect(differing.spec.decisions.map((d) => d.id)).toEqual(['D2']);
    expect(differing.problems).toEqual([
      'The ticket holds two different decisions with the id D1. Neither is shown: put the comment right in the tracker.',
    ]);

    // Two different examples under one id: the examples cannot be trusted, so none of it is used.
    await withMachine(w, {
      ...machine,
      examples: [machine.examples[0], { ...machine.examples[0], then: 'other' }],
    });
    expect(await readSpecification(w.tracker, 'CLAIM-1')).toEqual({ state: 'unreadable' });
  });

  it('a comment edited into something else, or kept for another slice, is no specification', async () => {
    const w = world();
    const machine = machineOf(await specFor(w.tracker, scope));
    for (const text of [
      'not json at all',
      '{"version":1}',
      JSON.stringify({ ...machine, approvedBy: 'everyone' }),
      `${'['.repeat(20_000)}`,
      `readable only\n\n`,
    ]) {
      await w.writer.upsertNote('CLAIM-1', { marker: SPEC_MARKER, text, actor: ana });
      expect(await readSpecification(w.tracker, 'CLAIM-1'), text.slice(0, 40)).toEqual({
        state: 'unreadable',
      });
    }
  });

  it('a whole specification of another slice is said to be that, not unreadable, and is never written over', async () => {
    const w = world();
    const spec = await specFor(w.tracker, scope);
    const machine = machineOf(spec);
    const text = JSON.stringify({ ...machine, sliceKey: 'CLAIM-2' });
    await w.writer.upsertNote('CLAIM-1', { marker: SPEC_MARKER, text, actor: ana });
    const read = await readSpecification(w.tracker, 'CLAIM-1');
    expect(read).toEqual({ state: 'other', key: 'CLAIM-2' });
    const refused = await keepSpecification(w.writer, 'CLAIM-1', spec, read, ana).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(OtherSpecificationError);
    expect((refused as Error).message).toMatch(/CLAIM-1 already holds a specification .* it names CLAIM-2/);
    expect(w.text(SPEC_MARKER)).toBe(text);
    // And when the caller did not read the ticket itself, it is looked at before anything is written.
    await expect(
      keepSpecification(w.writer, 'CLAIM-1', spec, null, ana, { tracker: w.tracker }),
    ).rejects.toBeInstanceOf(OtherSpecificationError);
    expect(w.text(SPEC_MARKER)).toBe(text);
  });

  it('a specification the tracker answers as a note of a slice of stories is the slice\u2019s whatever key it names: it keeps the key it was made under', async () => {
    const w = world();
    const spec = await specFor(w.tracker, scope);
    await keepSpecification(w.writer, 'CLAIM-1', spec, { state: 'none' }, ana);
    const asStories = {
      getNote: async (_key: string, marker: string) => {
        const note = await w.tracker.getNote('CLAIM-1', marker);
        return note
          ? { ...note, stories: { on: 'CLAIM-0', members: ['CLAIM-0', 'CLAIM-9'], also: [] } }
          : null;
      },
    };
    const read = await readSpecification(asStories, 'CLAIM-0');
    expect(read.state).toBe('kept');
    expect(read.state === 'kept' && read.spec.sliceKey).toBe('CLAIM-1');
  });

  it('a newer version under the marker is not read as this one, and is never written over', async () => {
    const w = world();
    const spec = await specFor(w.tracker, scope);
    await withMachine(w, { ...machineOf(spec), version: 4, somethingNew: true });
    const was = w.text(SPEC_MARKER);
    const read = await readSpecification(w.tracker, 'CLAIM-1');
    expect(read).toEqual({ state: 'newer' });
    await expect(keepSpecification(w.writer, 'CLAIM-1', spec, read, ana)).rejects.toBeInstanceOf(
      NewerSpecificationError,
    );
    // Even a caller that did not look first cannot write over it.
    await expect(
      keepSpecification(w.writer, 'CLAIM-1', spec, null, ana, { tracker: w.tracker }),
    ).rejects.toBeInstanceOf(NewerSpecificationError);
    expect(w.text(SPEC_MARKER)).toBe(was);
  });
});

describe('bounds and absences', () => {
  it('refuses one that would not fit even in two notes, and writes nothing: it is never cut', async () => {
    const { tracker, writer } = world();
    const ops = Array.from({ length: 38 }, (_, i) => ({
      type: 'add-example',
      title: `Example ${i}`,
      given: 'g'.repeat(600),
      when: 'w'.repeat(600),
      then: 't'.repeat(600),
    }));
    const big = await specFor(tracker, ...ops);
    await expect(keepSpecification(writer, 'CLAIM-1', big, null, ana)).rejects.toBeInstanceOf(
      SpecTooLargeError,
    );
    expect(writer.notes('CLAIM-1')).toEqual([]);
  });

  it('answers that nothing was written for a slice that is not there, and reads none for it', async () => {
    const { tracker, writer } = world();
    const spec = await specFor(tracker);
    expect(
      await keepSpecification(writer, 'NOPE-1', { ...spec, sliceKey: 'NOPE-1' }, null, ana),
    ).toMatchObject({
      written: false,
    });
    expect(await readSpecification(tracker, 'NOPE-1')).toEqual({ state: 'none' });
    expect(await readSpecification(tracker, 'CLAIM-1')).toEqual({ state: 'none' });
  });

  it('only ever reads through getNote, so a marker typed by anyone else is the tracker’s to ignore', async () => {
    const asked: string[] = [];
    const tracker = {
      getNote: async (_key: string, marker: string) => {
        asked.push(marker);
        return null;
      },
    };
    expect(await readSpecification(tracker, 'CLAIM-1')).toEqual({ state: 'none' });
    expect(asked).toEqual([SPEC_MARKER]);
  });
});

describe('a why on a line, in the note', () => {
  const WHY = 'The regulator fines a claim paid without a readable receipt.';
  /** The note an earlier Rangefinder wrote for CLAIM-1 with one out-of-scope line: before whys existed. */
  const EARLIER = [
    'Specification of CLAIM-1. Kept by Rangefinder: change it there, not here.',
    '',
    'Out of scope',
    '- Automatic approval (later: CLAIM-2)',
    '',
    'Everything below this line is for Rangefinder. Do not edit it.',
    '{"version":1,"sliceKey":"CLAIM-1","examples":[],"outOfScope":[{"id":"O1","text":"Automatic approval","laterSlice":"CLAIM-2","by":"Ana Lima","at":"2026-11-25T09:00:00.000Z"}],"openQuestions":[],"decisions":[],"sessions":[],"activeSession":null,"scenariosDrafted":null,"counters":{"example":0,"outOfScope":1,"question":0,"decision":0}}',
  ].join('\n');

  it('a note from before whys reads exactly as it did, is never called damaged, and is written back character for character', async () => {
    const w = world();
    await w.writer.upsertNote('CLAIM-1', { marker: SPEC_MARKER, text: EARLIER, actor: ana });
    const read = await kept(w.tracker);
    expect(read.problems).toEqual([]);
    expect(read.damaged).toBeUndefined();
    expect(read.spec.version).toBe(1);
    expect(read.spec.outOfScope).toEqual([
      { id: 'O1', text: 'Automatic approval', laterSlice: 'CLAIM-2', by: 'Ana Lima', at: now.toISOString() },
    ]);
    // With no why anywhere the note this version writes is the note that version wrote.
    expect(specNotes(read.spec, null).single).toBe(EARLIER);
  });

  it('a version 1 note holding a decision with no reason: the line Rangefinder reads is written back character for character, and the part people read differs by the words "No reason given." alone', async () => {
    const w = world();
    const spec = await specFor(w.tracker, {
      type: 'add-decision',
      what: 'Photos are kept for a year',
      why: '',
    });
    expect(spec.version).toBe(1);
    const now = specNotes(spec, null).single ?? '';
    const data = now.split('\n').at(-1) ?? '';
    const SAID = '- 2026-11-25: Photos are kept for a year No reason given. (Ana Lima)';
    expect(now.split('\n')).toContain(SAID);
    // As a version before "No reason given." wrote the same specification: the decision's line ends at who decided.
    const before = now.replace(SAID, '- 2026-11-25: Photos are kept for a year (Ana Lima)');
    expect(before).not.toContain('No reason given.');
    await w.writer.upsertNote('CLAIM-1', { marker: SPEC_MARKER, text: before, actor: ana });
    const read = await kept(w.tracker);
    expect(read.problems).toEqual([]);
    const again = (specNotes(read.spec, null).single ?? '').split('\n');
    // The data line: identical.
    expect(again.at(-1)).toBe(data);
    expect(again.at(-1)).toBe(before.split('\n').at(-1));
    // The readable part: that one decision's line gains the sentence, and nothing else differs.
    const was = before.split('\n');
    const differing = again.flatMap((line, index) => (line === was[index] ? [] : [[was[index], line]]));
    expect(again).toHaveLength(was.length);
    expect(differing).toEqual([['- 2026-11-25: Photos are kept for a year (Ana Lima)', SAID]]);
  });

  it('is kept as version 2, can be read on the ticket by a person, and reads back exactly', async () => {
    const w = world();
    const spec = applied(
      await specFor(w.tracker, scope, {
        type: 'add-example',
        title: 'Unreadable photo',
        given: 'a claim with a photo',
        when: 'the photo cannot be read',
        then: 'the claim is held for a person',
        why: WHY,
      }),
      { type: 'set-why', on: 'out-of-scope', id: 'O1', why: 'It needs the fraud rules first.' },
    );
    expect(spec.version).toBe(2);
    await keepSpecification(w.writer, 'CLAIM-1', spec, null, ana);
    const text = w.text(SPEC_MARKER) ?? '';
    const readable = text.split('Everything below this line')[0] ?? '';
    expect(readable).toContain(['  Then the claim is held for a person', `  Why: ${WHY}`].join('\n'));
    expect(readable).toContain(
      '- Automatic approval (later: CLAIM-2)\n  Why: It needs the fraud rules first.',
    );
    // A line with no why has no Why line under it.
    expect(readable.match(/ {2}Why: /g)).toHaveLength(2);
    expect(text.split('\n').at(-1)).toContain('"version":2');
    const back = await kept(w.tracker);
    expect(back.spec).toEqual(spec);
    expect(back.problems).toEqual([]);
    // And a change to it is written over the same note, like any other.
    const next = applied(back.spec, { type: 'set-why', on: 'out-of-scope', id: 'O1', why: '' });
    await keepSpecification(w.writer, 'CLAIM-1', next, back, ana);
    expect((await kept(w.tracker)).spec).toEqual(next);
    expect(w.writer.notes('CLAIM-1').filter((n) => n.marker === SPEC_MARKER)).toHaveLength(1);
  });
});

describe('the whys of a specification, for a context pack', () => {
  it('are null when there is no specification or none of its lines says why, and otherwise each why by its line', async () => {
    const w = world();
    expect(await packWhys(w.tracker, 'CLAIM-1')).toBeNull();
    const plain = await specFor(w.tracker, scope);
    await keepSpecification(w.writer, 'CLAIM-1', plain, null, ana);
    expect(await packWhys(w.tracker, 'CLAIM-1')).toBeNull();
    const first = plain.examples[0]?.id ?? '';
    const withWhys = applied(
      plain,
      { type: 'set-why', on: 'example', id: first, why: 'A rule.' },
      { type: 'add-out-of-scope', text: 'Refunds', why: 'Later.' },
    );
    await keepSpecification(
      w.writer,
      'CLAIM-1',
      withWhys,
      await readSpecification(w.tracker, 'CLAIM-1'),
      ana,
    );
    expect(await packWhys(w.tracker, 'CLAIM-1')).toEqual({
      examples: { [first]: 'A rule.' },
      outOfScope: [{ text: 'Automatic approval' }, { text: 'Refunds', why: 'Later.' }],
    });
  });
});

describe('the versions of the two notes of one specification', () => {
  const machine = (text: string | null) => JSON.parse((text ?? '').split('\n').at(-1) ?? 'null');
  /**
   * What a Rangefinder from before whys reads of the two notes, by its own rules: a note of a
   * version above 1 is a newer version's; the main note may hold no `why`; the log is read only
   * as version 1, and a log it cannot read holds no decisions for it.
   */
  const olderReads = (main: string | null, log: string | null): 'newer' | { decisions: number } => {
    const definition = machine(main);
    if (definition.version > 1) return 'newer';
    const lines = [...definition.examples, ...definition.outOfScope] as Array<Record<string, unknown>>;
    if (lines.some((line) => 'why' in line)) throw new Error('an older reader would call this damaged');
    const history = machine(log);
    return { decisions: history?.version === 1 ? (history.decisions as unknown[]).length : 0 };
  };

  it('a why written and taken away again across a decision never leaves a log an older Rangefinder cannot read', async () => {
    const w = world();
    let spec = await specFor(w.tracker, ...bigExamples, scope, ...bigDecisions(14));
    expect(specNotes(spec, null).single).toBeNull();
    const versions = () => [machine(w.text(SPEC_MARKER)).version, machine(w.text(SPEC_LOG_MARKER)).version];
    const keep = async (...ops: Op[]) => {
      const before =
        spec.decisions.length === 14 && w.text(SPEC_MARKER) === null ? null : await kept(w.tracker);
      spec = applied(spec, ...ops);
      await keepSpecification(w.writer, 'CLAIM-1', spec, before, ana);
    };
    await keep();
    expect(versions()).toEqual([1, 1]);
    expect(olderReads(w.text(SPEC_MARKER), w.text(SPEC_LOG_MARKER))).toEqual({ decisions: 14 });
    // A why is written: the main note is a newer version's to an older reader, which then reads nothing.
    await keep({ type: 'set-why', on: 'out-of-scope', id: 'O1', why: 'It needs the fraud rules first.' });
    expect(versions()).toEqual([2, 1]);
    expect(olderReads(w.text(SPEC_MARKER), w.text(SPEC_LOG_MARKER))).toBe('newer');
    // A decision is recorded while the why is held: the log is written, and is still version 1.
    await keep({ type: 'add-decision', what: 'Cap at 500', why: 'Pilot risk' });
    expect(versions()).toEqual([2, 1]);
    expect(olderReads(w.text(SPEC_MARKER), w.text(SPEC_LOG_MARKER))).toBe('newer');
    // The last why is taken away: the main note is version 1 again, and the log was never anything else.
    await keep({ type: 'set-why', on: 'out-of-scope', id: 'O1', why: '' });
    expect(versions()).toEqual([1, 1]);
    expect(olderReads(w.text(SPEC_MARKER), w.text(SPEC_LOG_MARKER))).toEqual({ decisions: 15 });
    // And this version reads all of it at every step.
    expect((await kept(w.tracker)).spec).toEqual(spec);
  });

  it('a log note this branch wrote as version 2 before the fix still reads here', async () => {
    const w = world();
    const spec = await specFor(w.tracker, ...bigExamples, scope, ...bigDecisions(14));
    await keepSpecification(w.writer, 'CLAIM-1', spec, null, ana);
    const log = w.text(SPEC_LOG_MARKER) ?? '';
    await w.writer.upsertNote('CLAIM-1', {
      marker: SPEC_LOG_MARKER,
      text: log.replace('{"version":1,', '{"version":2,'),
      actor: ana,
    });
    expect(machine(w.text(SPEC_LOG_MARKER)).version).toBe(2);
    const back = await kept(w.tracker);
    expect(back.spec.decisions).toHaveLength(14);
    expect(back.problems).toEqual([]);
  });
});

describe('a decision with no reason, in the note on the ticket', () => {
  it('is pointed out in the part people read; one with a reason, and the line a removed question leaves, are not', async () => {
    const w = world();
    const spec = await specFor(
      w.tracker,
      { type: 'add-decision', what: 'Cap at 500', why: 'Pilot risk' },
      { type: 'add-decision', what: 'Photos are kept for a year', why: '' },
      question,
      { type: 'remove-question', id: 'Q1' },
    );
    await keepSpecification(w.writer, 'CLAIM-1', spec, null, ana);
    const readable = (w.text(SPEC_MARKER) ?? '').split('Everything below this line')[0] ?? '';
    expect(readable).toContain('- 2026-11-25: Cap at 500 Why: Pilot risk (Ana Lima)');
    expect(readable).toContain('- 2026-11-25: Photos are kept for a year No reason given. (Ana Lima)');
    expect(readable).toContain(
      '- 2026-11-25: Question removed without an answer: "Is there a cap?" (Ana Lima)',
    );
    expect(readable.match(/No reason given\./g)).toHaveLength(1);
    // What Rangefinder reads is as it was: only the words for people say it.
    expect((await kept(w.tracker)).spec).toEqual(spec);
  });
});

describe('health signals, in the note and for a context pack', () => {
  const signal = {
    type: 'add-health-signal',
    healthy: 'Fewer than 1 in 100 claims fail to save',
    where: 'https://dash.example.com/claims',
    tell: 'The claims on-call',
  };

  it('are kept as version 3, can be read on the ticket by a person, and read back exactly; removing the last leaves what people read as it was before signals, and the highest id given stays in the data line', async () => {
    const w = world();
    const plain = await specFor(w.tracker, scope);
    const before = specNotes(plain, null).single;
    const spec = applied(plain, signal, {
      ...signal,
      healthy: 'The queue stays under 50',
      where: 'Queue board',
      tell: '',
    });
    await keepSpecification(w.writer, 'CLAIM-1', spec, null, ana);
    const text = w.text(SPEC_MARKER) ?? '';
    const readable = text.split('Everything below this line')[0] ?? '';
    expect(readable).toContain(
      [
        'Health signals (what healthy looks like once this is released)',
        '- Fewer than 1 in 100 claims fail to save. Where to look: https://dash.example.com/claims. Told when it is not: The claims on-call.',
        '- The queue stays under 50. Where to look: Queue board.',
      ].join('\n'),
    );
    expect(text.split('\n').at(-1)).toContain('"version":3');
    const back = await kept(w.tracker);
    expect(back.spec).toEqual(spec);
    expect(back.problems).toEqual([]);
    const none = applied(
      back.spec,
      { type: 'remove-health-signal', id: 'H1' },
      { type: 'remove-health-signal', id: 'H2' },
    );
    await keepSpecification(w.writer, 'CLAIM-1', none, back, ana);
    const after = w.text(SPEC_MARKER) ?? '';
    const readableOf = (text: string | null) => (text ?? '').split('\n').slice(0, -1).join('\n');
    expect(readableOf(after)).toBe(readableOf(before));
    // The data line keeps the highest id it gave, so that none is given twice, and so stays
    // version 3: an older Rangefinder says a newer version kept it, and leaves it alone.
    expect(after.split('\n').at(-1)).toContain('"healthSignal":2');
    expect(after.split('\n').at(-1)).toContain('"version":3');
    expect(after.split('\n').at(-1)).not.toContain('"healthSignals"');
    expect((await kept(w.tracker)).spec).toEqual(none);
  });

  it('a note of a version this Rangefinder does not know is still a newer one, and is left alone', async () => {
    const w = world();
    const spec = applied(await specFor(w.tracker, scope), signal);
    await keepSpecification(w.writer, 'CLAIM-1', spec, null, ana);
    const text = (w.text(SPEC_MARKER) ?? '').replace('"version":3', '"version":4');
    await w.writer.upsertNote('CLAIM-1', { marker: SPEC_MARKER, text, actor: ana });
    expect((await readSpecification(w.tracker, 'CLAIM-1')).state).toBe('newer');
  });

  it('go into the pack as information, with or without a why; with neither the pack has nothing to carry', async () => {
    const w = world();
    const plain = await specFor(w.tracker, scope);
    await keepSpecification(w.writer, 'CLAIM-1', plain, null, ana);
    expect(await packWhys(w.tracker, 'CLAIM-1')).toBeNull();
    const withSignal = applied(plain, signal);
    await keepSpecification(
      w.writer,
      'CLAIM-1',
      withSignal,
      await readSpecification(w.tracker, 'CLAIM-1'),
      ana,
    );
    expect(await packWhys(w.tracker, 'CLAIM-1')).toEqual({
      examples: {},
      outOfScope: [{ text: 'Automatic approval' }],
      healthSignals: [
        {
          healthy: 'Fewer than 1 in 100 claims fail to save',
          where: 'https://dash.example.com/claims',
          tell: 'The claims on-call',
        },
      ],
    });
  });
});
