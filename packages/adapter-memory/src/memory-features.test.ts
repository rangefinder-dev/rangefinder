import { roadmapBands } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { InMemoryTracker } from './memory-tracker.js';
import { sampleData } from './sample-data.js';

test('the features are listed, each with how many slices it has in all, at any stage', async () => {
  const seed = sampleData();
  const tracker = new InMemoryTracker(seed);
  const { features, problems } = await tracker.listFeatures();
  expect(problems).toEqual([]);
  expect(features.map((one) => one.feature.key)).toEqual(seed.features.map((f) => f.key).sort());
  for (const { feature, slices } of features) {
    expect(slices).toBe(seed.slices.filter((slice) => slice.featureKey === feature.key).length);
  }
  // How many of them are out is said too, so that "others already released" can be told.
  for (const { feature, released } of features) {
    expect(released).toBe(
      seed.slices.filter(
        (slice) =>
          slice.featureKey === feature.key && (slice.stage === 'released' || slice.stage === 'closed'),
      ).length,
    );
  }
  expect(features.some((one) => (one.released ?? 0) > 0)).toBe(true);
  // Released slices count: a feature whose slices are all out is not one with none.
  const quote = features.find((one) => one.feature.key === 'QUOTE');
  expect(quote?.slices).toBeGreaterThan(
    seed.slices.filter((s) => s.featureKey === 'QUOTE' && s.stage !== 'released' && s.stage !== 'closed')
      .length,
  );
});

test('listing the features fails as any other reading does when the tracker is out', async () => {
  const tracker = new InMemoryTracker(sampleData());
  tracker.failNextCall();
  await expect(tracker.listFeatures()).rejects.toBeInstanceOf(PortUnavailableError);
});

test('the sample shows all three bands of the roadmap, and a feature with no slices', async () => {
  const seed = sampleData();
  const tracker = new InMemoryTracker(seed, { now: () => Date.parse('2026-11-23T00:00:00.000Z') });
  const { slices } = await tracker.listSlices({});
  const bands = roadmapBands({
    slices,
    featureByKey: new Map(seed.features.map((feature) => [feature.key, feature])),
    listed: (await tracker.listFeatures()).features,
  });
  expect(bands.now.length).toBeGreaterThan(0);
  expect(bands.next.length).toBeGreaterThan(0);
  expect(bands.order.by).toBe('rank');
  const sliced = bands.later.filter((feature) => feature.slices > 0);
  const bare = bands.later.filter((feature) => feature.slices === 0);
  expect(sliced.map((feature) => feature.title)).toEqual(['Cancel a policy']);
  expect(sliced[0]?.slices).toBe(2);
  expect(bare.map((feature) => feature.title)).toEqual(['Pay monthly']);
});
