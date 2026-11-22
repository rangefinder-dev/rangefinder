import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { InMemoryTracker } from './memory-tracker.js';
import { sampleData } from './sample-data.js';
import { trackerContract } from './tracker-contract.js';

trackerContract('InMemoryTracker', async (seed) => new InMemoryTracker(seed));

test('failNextCall makes the next call reject with PortUnavailableError, once', async () => {
  const t = new InMemoryTracker(sampleData());
  t.failNextCall();
  await expect(t.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
  await expect(t.listSlices({})).resolves.toBeInstanceOf(Array);
});

test('sample data is the insurer example', () => {
  const d = sampleData();
  expect(d.features.map((f) => f.title)).toEqual(['Get a quote and buy', 'Make a claim', 'Renew a policy']);
  expect(d.slices.find((s) => s.key === 'CLAIM-1')?.title).toBe(
    'Claim for one item with a photo of the receipt',
  );
  expect(d.slices.some((s) => s.examples.length === 0 && s.featureKey === null)).toBe(true);
});

test('sample data carries nothing but the invented insurer', () => {
  expect(JSON.stringify(sampleData())).not.toMatch(/https?:\/\//);
});
