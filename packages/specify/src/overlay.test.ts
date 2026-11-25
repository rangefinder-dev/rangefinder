import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import { applySpecOperation, newSpecification, SpecOperationSchema } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, it } from 'vitest';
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
    const added = applySpecOperation(
      newSpecification(slice),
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
    expect(tracker.forget).toBeUndefined();
    inner.failNextCall();
    await expect(tracker.getSlice('CLAIM-1')).rejects.toBeInstanceOf(PortUnavailableError);
  });
});
