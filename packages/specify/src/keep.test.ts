import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import {
  applySpecOperation,
  newSpecification,
  type Specification,
  SpecOperationSchema,
  specRevision,
} from '@rangefinder-dev/core';
import { MAX_NOTE_CHARS } from '@rangefinder-dev/ports';
import { describe, expect, it } from 'vitest';
import {
  keepSpecification,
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
  return { tracker, writer };
}
async function specFor(tracker: InMemoryTracker, ...ops: unknown[]): Promise<Specification> {
  const slice = await tracker.getSlice('CLAIM-1');
  if (!slice) throw new Error('no slice');
  let spec = newSpecification(slice);
  for (const op of ops) {
    const done = applySpecOperation(spec, SpecOperationSchema.parse(op), { actor: 'Ana Lima', now });
    if (!done.ok) throw new Error(done.reason);
    spec = done.spec;
  }
  return spec;
}
const question = { type: 'add-question', question: 'Is there a cap?', whoKnows: 'PO', changesBuild: true };
const answer = { type: 'answer-question', id: 'Q1', what: 'Cap at 500', why: 'Pilot risk' };
const scope = { type: 'add-out-of-scope', text: 'Automatic approval', laterSlice: 'CLAIM-2' };

describe('keeping a specification on the ticket', () => {
  it('round-trips: what is read back is exactly what was kept', async () => {
    const { tracker, writer } = world();
    const spec = await specFor(
      tracker,
      question,
      answer,
      scope,
      { type: 'start-session', business: 'Ana', technical: 'Ben', testing: 'Cy' },
      { type: 'add-example', title: 'Unicode é中 "quoted" \\ back', given: 'a', when: 'b', then: 'c' },
      { type: 'end-session' },
      { type: 'declare-scenarios' },
    );
    expect(await keepSpecification(writer, 'CLAIM-1', spec, null, ana)).toBe(true);
    const back = await readSpecification(tracker, 'CLAIM-1');
    expect(back).toEqual({ state: 'kept', spec });
    if (back.state === 'kept') expect(specRevision(back.spec)).toBe(specRevision(spec));
  });

  it('keeps it as two comments, each under a versioned marker, written for the person who acted', async () => {
    const { tracker, writer } = world();
    const spec = await specFor(tracker, question, answer);
    await keepSpecification(writer, 'CLAIM-1', spec, null, ana);
    const notes = writer.notes('CLAIM-1');
    expect(notes.map((n) => n.marker).sort()).toEqual([SPEC_LOG_MARKER, SPEC_MARKER]);
    expect(SPEC_MARKER).toBe('specification-v1');
    expect(SPEC_LOG_MARKER).toBe('specification-log-v1');
    expect(notes.every((n) => n.attribution.includes('Ana Lima'))).toBe(true);
    // The definition in one, the history in the other.
    const main = notes.find((n) => n.marker === SPEC_MARKER)?.text ?? '';
    const log = notes.find((n) => n.marker === SPEC_LOG_MARKER)?.text ?? '';
    expect(main).toContain('Is there a cap?');
    expect(main).not.toContain('Pilot risk');
    expect(log).toContain('Pilot risk');
  });

  it('writes only the comment that changed', async () => {
    const { tracker, writer } = world();
    const before = await specFor(tracker, question, answer);
    await keepSpecification(writer, 'CLAIM-1', before, null, ana);
    const calls: string[] = [];
    const spy = {
      upsertNote: (key: string, input: Parameters<typeof writer.upsertNote>[1]) => {
        calls.push(input.marker);
        return writer.upsertNote(key, input);
      },
    };
    const after = await specFor(tracker, question, answer, scope);
    await keepSpecification(spy, 'CLAIM-1', after, before, ana);
    expect(calls).toEqual([SPEC_MARKER]);
  });

  it('refuses one that would not fit a comment, and writes nothing: it is never cut', async () => {
    const { tracker, writer } = world();
    const ops = Array.from({ length: 40 }, (_, i) => ({
      type: 'add-example',
      title: `Example ${i}`,
      given: 'g'.repeat(600),
      when: 'w'.repeat(600),
      then: 't'.repeat(600),
    }));
    const big = await specFor(tracker, ...ops.slice(0, 38));
    expect(specNotes(big).main.length).toBeGreaterThan(MAX_NOTE_CHARS);
    await expect(keepSpecification(writer, 'CLAIM-1', big, null, ana)).rejects.toBeInstanceOf(
      SpecTooLargeError,
    );
    expect(writer.notes('CLAIM-1')).toEqual([]);
  });

  it('answers false for a slice that is not there, and reads none for it', async () => {
    const { tracker, writer } = world();
    const spec = await specFor(tracker);
    expect(await keepSpecification(writer, 'NOPE-1', { ...spec, sliceKey: 'NOPE-1' }, null, ana)).toBe(false);
    expect(await readSpecification(tracker, 'NOPE-1')).toEqual({ state: 'none' });
    expect(await readSpecification(tracker, 'CLAIM-1')).toEqual({ state: 'none' });
  });

  it('a comment edited into something else, or kept for another slice, is no specification', async () => {
    const { tracker, writer } = world();
    const spec = await specFor(tracker, scope);
    for (const text of [
      'not json at all',
      '{"version":1}',
      JSON.stringify({ ...JSON.parse(specNotes(spec).main), version: 2 }),
      JSON.stringify({ ...JSON.parse(specNotes(spec).main), sliceKey: 'CLAIM-2' }),
      JSON.stringify({ ...JSON.parse(specNotes(spec).main), approvedBy: 'everyone' }),
      `${'['.repeat(20_000)}`,
    ]) {
      await writer.upsertNote('CLAIM-1', { marker: SPEC_MARKER, text, actor: ana });
      expect(await readSpecification(tracker, 'CLAIM-1'), text.slice(0, 40)).toEqual({ state: 'unreadable' });
    }
  });

  it('reads the definition even when the history is missing or damaged, and says the history is gone', async () => {
    const { tracker, writer } = world();
    const spec = await specFor(tracker, question, scope);
    await keepSpecification(writer, 'CLAIM-1', spec, null, ana);
    await writer.upsertNote('CLAIM-1', { marker: SPEC_LOG_MARKER, text: 'scribbled over', actor: ana });
    const back = await readSpecification(tracker, 'CLAIM-1');
    expect(back).toMatchObject({ state: 'kept', logUnreadable: true });
    if (back.state === 'kept') {
      expect(back.spec.outOfScope).toEqual(spec.outOfScope);
      expect(back.spec.decisions).toEqual([]);
    }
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
