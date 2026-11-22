import { sampleData, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { FeatureSchema, SliceSchema, TaskSchema } from '@rangefinder-dev/core';
import type { Tracker } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';

/**
 * The behaviour every Tracker must have. Run it against the in-memory fake and against
 * each real adapter, so the fake cannot drift from what adapters actually do.
 */
export function trackerContract(name: string, make: (seed: TrackerSeed) => Promise<Tracker>): void {
  describe(`Tracker contract: ${name}`, () => {
    const seed = sampleData();

    test('listSlices returns every seeded slice except released ones', async () => {
      const tracker = await make(seed);
      const keys = (await tracker.listSlices({})).slices.map((s) => s.key).sort();
      const expected = seed.slices
        .filter((s) => s.stage !== 'released')
        .map((s) => s.key)
        .sort();
      expect(keys).toEqual(expected);
      expect(seed.slices.some((s) => s.stage === 'released')).toBe(true);
    });

    test('listSlices filters by owningTeam, exact match', async () => {
      const tracker = await make(seed);
      const claims = (await tracker.listSlices({ owningTeam: 'claims' })).slices;
      expect(claims.length).toBeGreaterThan(0);
      expect(claims.every((s) => s.owningTeam === 'claims')).toBe(true);
      expect((await tracker.listSlices({ owningTeam: 'claim' })).slices).toEqual([]);
      expect((await tracker.listSlices({ owningTeam: 'CLAIMS' })).slices).toEqual([]);
    });

    test('getSlice returns the slice, or null for an unknown key', async () => {
      const tracker = await make(seed);
      expect((await tracker.getSlice('CLAIM-1'))?.key).toBe('CLAIM-1');
      expect(await tracker.getSlice('NOPE-1')).toBeNull();
    });

    test('getSlice can return a released slice', async () => {
      const tracker = await make(seed);
      const released = seed.slices.find((s) => s.stage === 'released');
      expect((await tracker.getSlice(released?.key ?? ''))?.stage).toBe('released');
    });

    test('getFeature returns the feature, or null for an unknown key', async () => {
      const tracker = await make(seed);
      expect((await tracker.getFeature('CLAIM'))?.title).toBe('Make a claim');
      expect(await tracker.getFeature('NOPE')).toBeNull();
    });

    test('listTasks returns only the tasks of that slice, and [] for an unknown slice', async () => {
      const tracker = await make(seed);
      const { tasks } = await tracker.listTasks('CLAIM-1');
      expect(tasks).toHaveLength(4);
      expect(tasks.every((t) => t.sliceKey === 'CLAIM-1')).toBe(true);
      expect((await tracker.listTasks('NOPE-1')).tasks).toEqual([]);
    });

    test('everything returned matches the core schemas', async () => {
      const tracker = await make(seed);
      for (const slice of (await tracker.listSlices({})).slices) {
        SliceSchema.parse(slice);
        for (const task of (await tracker.listTasks(slice.key)).tasks) TaskSchema.parse(task);
        if (slice.featureKey) FeatureSchema.parse(await tracker.getFeature(slice.featureKey));
      }
    });

    test('listTasksFor returns the tasks of every slice asked for, and nothing else', async () => {
      const tracker = await make(seed);
      const { tasks } = await tracker.listTasksFor(['CLAIM-1', 'QUOTE-1', 'NOPE-1']);
      expect(tasks.map((t) => t.key).sort()).toEqual([
        'CLAIM-11',
        'CLAIM-12',
        'CLAIM-13',
        'CLAIM-14',
        'QUOTE-11',
      ]);
      expect((await tracker.listTasksFor([])).tasks).toEqual([]);
    });

    test('a fully mapped tracker reports no problems', async () => {
      const tracker = await make(seed);
      expect((await tracker.listSlices({})).problems).toEqual([]);
      expect((await tracker.listTasks('CLAIM-1')).problems).toEqual([]);
    });

    test('slices come back in key order, numbers compared as numbers', async () => {
      const tracker = await make(seed);
      const keys = (await tracker.listSlices({})).slices.map((s) => s.key);
      expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
    });

    test('callers cannot change tracker state through returned values', async () => {
      const tracker = await make(seed);
      const first = await tracker.getSlice('CLAIM-1');
      if (first) first.title = 'changed by caller';
      expect((await tracker.getSlice('CLAIM-1'))?.title).not.toBe('changed by caller');
    });
  });
}
