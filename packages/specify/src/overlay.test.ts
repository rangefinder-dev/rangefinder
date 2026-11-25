import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import { applySpecOperation, SpecOperationSchema, startSpecification } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, it, vi } from 'vitest';
import { keepSpecification, SPEC_MARKER } from './keep.js';
import { withSpecifiedExamples } from './overlay.js';

const ana = { id: 'ana', name: 'Ana Lima', email: 'ana@example.test' };
const now = new Date('2026-11-25T09:00:00.000Z');

describe('withSpecifiedExamples', () => {
  it('leaves a slice with no specification exactly as the tracker gave it', async () => {
    const inner = new InMemoryTracker(sampleData());
    const tracker = withSpecifiedExamples(inner);
    expect(await tracker.getSlice('CLAIM-1')).toEqual(await inner.getSlice('CLAIM-1'));
    expect(await tracker.getSlice('NOPE-1')).toBeNull();
  });

  it("gives the specification's examples in place of the description's when there is one", async () => {
    const inner = new InMemoryTracker(sampleData());
    const writer = new InMemoryTrackerWriter(inner);
    const slice = await inner.getSlice('CLAIM-1');
    if (!slice) throw new Error('no slice');
    const started = startSpecification(slice);
    if (!started.ok) throw new Error(started.reason);
    const added = applySpecOperation(
      started.spec,
      SpecOperationSchema.parse({ type: 'add-example', title: 'T', given: 'g', when: 'w', then: 't' }),
      { actor: 'Ana', now },
    );
    if (!added.ok) throw new Error(added.reason);
    const removed = applySpecOperation(
      added.spec,
      SpecOperationSchema.parse({ type: 'remove-example', id: 'CLAIM-1-E1' }),
      { actor: 'Ana', now },
    );
    if (!removed.ok) throw new Error(removed.reason);
    await keepSpecification(writer, 'CLAIM-1', removed.spec, null, ana);

    const read = await withSpecifiedExamples(inner).getSlice('CLAIM-1');
    expect(read?.examples.map((e) => e.id)).toEqual(['CLAIM-1-E2', 'CLAIM-1-E3']);
    expect(read?.examples[1]).toMatchObject({ given: 'g', when: 'w', then: 't' });
    expect(read?.examples[1]?.hash).toMatch(/^[0-9a-f]{12}$/);
    // Everything else about the slice is the tracker's.
    expect({ ...read, examples: slice.examples }).toEqual(slice);
  });

  it('falls back to the description when the comment cannot be read as a specification', async () => {
    const inner = new InMemoryTracker(sampleData());
    const writer = new InMemoryTrackerWriter(inner);
    await writer.upsertNote('CLAIM-1', { marker: SPEC_MARKER, text: 'scribble', actor: ana });
    expect(await withSpecifiedExamples(inner).getSlice('CLAIM-1')).toEqual(await inner.getSlice('CLAIM-1'));
  });

  it('passes every other method through to the tracker, and its outages too', async () => {
    const inner = new InMemoryTracker(sampleData());
    const tracker = withSpecifiedExamples(inner);
    expect(await tracker.listSlices({})).toEqual(await inner.listSlices({}));
    expect(await tracker.listTasks('CLAIM-1')).toEqual(await inner.listTasks('CLAIM-1'));
    expect(await tracker.rankSource?.()).toEqual({ from: 'the sample data' });
    inner.failNextCall();
    await expect(tracker.getSlice('CLAIM-1')).rejects.toBeInstanceOf(PortUnavailableError);
  });
});

describe('what is held of a specification, and for how long', () => {
  function counting() {
    const inner = new InMemoryTracker(sampleData());
    const getNote = vi.spyOn(inner, 'getNote');
    let now = 1_000_000;
    const tracker = withSpecifiedExamples(inner, { now: () => now });
    return {
      inner,
      tracker,
      reads: () => getNote.mock.calls.filter((call) => call[1] === SPEC_MARKER).length,
      later: (ms: number) => {
        now += ms;
      },
    };
  }

  it('reads a slice\u2019s specification once for many readings of the slice within a few seconds', async () => {
    const { tracker, reads, later } = counting();
    await Promise.all([
      tracker.getSlice('CLAIM-1'),
      tracker.getSlice('CLAIM-1'),
      tracker.getSlice('CLAIM-1'),
    ]);
    await tracker.getSlice('CLAIM-1');
    await tracker.getNote('CLAIM-1', SPEC_MARKER);
    expect(reads()).toBe(1);
    later(5_001);
    await tracker.getSlice('CLAIM-1');
    expect(reads()).toBe(2);
  });

  it('forgets what it holds when told something was written', async () => {
    const { inner, tracker, reads } = counting();
    const writer = new InMemoryTrackerWriter(inner);
    expect((await tracker.getSlice('CLAIM-1'))?.examples).toHaveLength(2);
    const slice = await inner.getSlice('CLAIM-1');
    if (!slice) throw new Error('no slice');
    const started = startSpecification({ key: slice.key, examples: slice.examples.slice(0, 1) });
    if (!started.ok) throw new Error(started.reason);
    await keepSpecification(writer, 'CLAIM-1', started.spec, null, ana);
    // Still what was held: nobody said anything changed.
    expect((await tracker.getSlice('CLAIM-1'))?.examples).toHaveLength(2);
    tracker.forget?.();
    expect((await tracker.getSlice('CLAIM-1'))?.examples).toHaveLength(1);
    expect(reads()).toBe(2);
  });

  it('holds only its own notes, never a failure, and no more than a bounded number', async () => {
    const { inner, tracker, reads } = counting();
    const getNote = vi.spyOn(inner, 'getNote');
    await tracker.getNote('CLAIM-1', 'gate-log');
    await tracker.getNote('CLAIM-1', 'gate-log');
    expect(getNote.mock.calls.filter((call) => call[1] === 'gate-log')).toHaveLength(2);
    inner.failNextCall();
    await expect(tracker.getNote('CLAIM-2', SPEC_MARKER)).rejects.toBeInstanceOf(PortUnavailableError);
    await tracker.getNote('CLAIM-2', SPEC_MARKER);
    await tracker.getNote('CLAIM-2', SPEC_MARKER);
    expect(reads()).toBe(2);
    for (let i = 0; i < 700; i += 1) await tracker.getNote(`NOPE-${i}`, SPEC_MARKER);
    await tracker.getNote('CLAIM-2', SPEC_MARKER);
    // The oldest were dropped to make room: this one is read again.
    expect(reads()).toBe(703);
  });
});
