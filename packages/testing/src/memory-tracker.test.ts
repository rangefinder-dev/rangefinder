import { InMemoryTracker, SAMPLE_TODAY, sampleData } from '@rangefinder-dev/adapter-memory';
import { compareRank } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { trackerContract } from './tracker-contract.js';

trackerContract('InMemoryTracker', async (seed) => new InMemoryTracker(seed));

test('failNextCall makes the next call reject with PortUnavailableError, once', async () => {
  const t = new InMemoryTracker(sampleData());
  t.failNextCall();
  await expect(t.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
  await expect(t.listSlices({})).resolves.toHaveProperty('slices');
});

test('sample data is the insurer example', () => {
  const d = sampleData();
  expect(d.features.map((f) => f.title)).toEqual([
    'Get a quote and buy',
    'Make a claim',
    'Renew a policy',
    'Cancel a policy',
    'Pay monthly',
    'Add extra cover to a policy',
  ]);
  expect(d.slices.find((s) => s.key === 'CLAIM-1')?.title).toBe(
    'Claim for one item with a photo of the receipt',
  );
  expect(d.slices.some((s) => s.examples.length === 0 && s.featureKey === null)).toBe(true);
});

test('sample data carries nothing but the invented insurer', () => {
  expect(JSON.stringify(sampleData())).not.toMatch(/https?:\/\//);
});

test('every sample slice has a rank of its own, and rank order is not key order', async () => {
  const { slices } = sampleData();
  expect(slices.every((s) => s.rank !== null)).toBe(true);
  expect(new Set(slices.map((s) => s.rank)).size).toBe(slices.length);
  const byKey = (await new InMemoryTracker(sampleData()).listSlices({})).slices;
  const byRank = [...byKey].sort((a, b) => compareRank(a.rank, b.rank));
  expect(byRank.map((s) => s.key)).not.toEqual(byKey.map((s) => s.key));
  // The feature committed to first is not the first by key, so the rows of the Upstream board move too.
  expect(byRank[0]?.featureKey).toBe('QUOTE');
  expect(byKey[0]?.featureKey).toBe('ADDON');
});

test('the in-memory tracker says where its rank comes from, and lists in key order whatever the ranks', async () => {
  const tracker = new InMemoryTracker(sampleData());
  expect(await tracker.rankSource()).toEqual({ from: 'the sample data' });
  const keys = (await tracker.listSlices({})).slices.map((s) => s.key);
  expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-23T00:00:00.000Z');

describe('recently released slices', () => {
  const tracker = () => new InMemoryTracker(sampleData(), { now: () => NOW });
  const releasedKeys = async (withinDays: number) =>
    (await tracker().listSlices({ released: { withinDays } })).slices
      .filter((s) => s.stage === 'released')
      .map((s) => s.key);

  test('the sample holds one slice in release testing, listed as work in flight', async () => {
    const inFlight = (await tracker().listSlices({})).slices;
    expect(inFlight.filter((s) => s.stage === 'in-release-testing').map((s) => s.key)).toEqual(['QUOTE-5']);
    expect(inFlight.some((s) => s.stage === 'released')).toBe(false);
  });

  test('the sample holds two released slices, one inside the default fourteen days and one outside', async () => {
    expect(await releasedKeys(14)).toEqual(['QUOTE-6']);
    expect(await releasedKeys(90)).toEqual(['QUOTE-1', 'QUOTE-6']);
  });

  test('the window is counted from the time the slice was last updated, to the millisecond', async () => {
    const seed = sampleData();
    const slice = seed.slices.find((s) => s.key === 'QUOTE-6');
    if (!slice) throw new Error('no QUOTE-6');
    const at = (ms: number) => {
      slice.updatedAt = new Date(ms).toISOString();
      return new InMemoryTracker(seed, { now: () => NOW }).listSlices({ released: { withinDays: 2 } });
    };
    const keys = async (ms: number) => (await at(ms)).slices.map((s) => s.key);
    expect(await keys(NOW - 2 * DAY)).toContain('QUOTE-6');
    expect(await keys(NOW - 2 * DAY - 1)).not.toContain('QUOTE-6');
    // A time ahead of the clock is a clock disagreement, not an old release.
    expect(await keys(NOW + DAY)).toContain('QUOTE-6');
  });

  test('a released slice whose time is unknown, or cannot be read, is not listed as recent', async () => {
    for (const updatedAt of [null, 'not a time']) {
      const seed = sampleData();
      for (const slice of seed.slices) if (slice.stage === 'released') slice.updatedAt = updatedAt;
      const list = await new InMemoryTracker(seed, { now: () => NOW }).listSlices({
        released: { withinDays: 90 },
      });
      expect(list.slices.some((s) => s.stage === 'released')).toBe(false);
    }
  });

  test('a window that is no number of days lists no released slice', async () => {
    for (const withinDays of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await releasedKeys(withinDays)).toEqual([]);
    }
  });
});

describe('the sample dated from the day it is shown', () => {
  const ages = (seed: ReturnType<typeof sampleData>, today: number) =>
    seed.slices.map((s) => [s.key, s.updatedAt === null ? null : today - Date.parse(s.updatedAt)]);

  test('as written, it is dated from its own fixed today, which is after everything in it', () => {
    expect(sampleData()).toEqual(sampleData(new Date(SAMPLE_TODAY)));
    expect(SAMPLE_TODAY).toBe(NOW);
    for (const slice of sampleData().slices) {
      expect(Date.parse(slice.updatedAt ?? '')).toBeLessThanOrEqual(SAMPLE_TODAY);
    }
  });

  test.each([
    '2026-11-23T00:00:00.000Z',
    '2027-03-01T09:30:00.000Z',
    '2031-07-15T13:00:00.000Z',
    '2024-02-29T23:59:59.999Z',
  ])('given today as %s, every slice is as old as it was written to be', async (iso) => {
    const today = Date.parse(iso);
    const seed = sampleData(new Date(today));
    expect(ages(seed, today)).toEqual(ages(sampleData(), SAMPLE_TODAY));
    // So one released slice is inside the default fourteen days and one outside, whatever the date.
    const tracker = new InMemoryTracker(seed, { now: () => today });
    const releasedIn = async (withinDays: number) =>
      (await tracker.listSlices({ released: { withinDays } })).slices
        .filter((s) => s.stage === 'released')
        .map((s) => s.key);
    expect(await releasedIn(14)).toEqual(['QUOTE-6']);
    expect(await releasedIn(90)).toEqual(['QUOTE-1', 'QUOTE-6']);
    // And the slices long untouched are still the same ones.
    const untouched = (s: { updatedAt: string | null }) => today - Date.parse(s.updatedAt ?? '') >= 3 * DAY;
    expect(seed.slices.filter(untouched).map((s) => s.key)).toEqual(
      sampleData()
        .slices.filter((s) => SAMPLE_TODAY - Date.parse(s.updatedAt ?? '') >= 3 * DAY)
        .map((s) => s.key),
    );
  });

  test('nothing but the times is changed, and a date that is none leaves the sample as written', () => {
    const moved = sampleData(new Date('2031-07-15T13:00:00.000Z'));
    const still = <T extends { updatedAt: string | null }>(slices: T[]) =>
      slices.map(({ updatedAt: _at, ...rest }) => rest);
    expect(still(moved.slices)).toEqual(still(sampleData().slices));
    expect(moved.tasks).toEqual(sampleData().tasks);
    expect(moved.features).toEqual(sampleData().features);
    expect(sampleData(new Date(Number.NaN))).toEqual(sampleData());
  });
});

test('the sample data has defects for the Team board’s rows: an urgent one in build, another in ready, one with no team', () => {
  const { defects = [] } = sampleData();
  expect(defects.some((d) => d.urgent && d.stage === 'in-build')).toBe(true);
  expect(defects.some((d) => !d.urgent && d.stage === 'ready')).toBe(true);
  expect(defects.some((d) => d.owningTeam === null)).toBe(true);
});

test('a defect’s time moves with the day the sample is shown as of, as a slice’s does', () => {
  const written = sampleData().defects ?? [];
  const later = sampleData(new Date(SAMPLE_TODAY + 2 * 24 * 3600_000)).defects ?? [];
  expect(Date.parse(later[0]?.updatedAt ?? '') - Date.parse(written[0]?.updatedAt ?? '')).toBe(
    2 * 24 * 3600_000,
  );
});

test('a seed with no defects lists none, and a released defect is not listed', async () => {
  const { defects: _none, ...bare } = sampleData();
  expect(await new InMemoryTracker(bare).listDefects({})).toEqual({ defects: [], problems: [] });
  const seed = sampleData();
  for (const defect of seed.defects ?? []) defect.stage = 'released';
  expect((await new InMemoryTracker(seed).listDefects({})).defects).toEqual([]);
});
