import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  FeatureSlicingResponseSchema,
  type RoadmapResponse,
  RoadmapResponseSchema,
  roadmapMarkdown,
  roadmapSvg,
  roughWeeks,
  type User,
} from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { ROUGH_COUNT_MARKER } from './slicing.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const NOW = new Date('2026-11-28T09:00:00.000Z');

export function setup(options: { writes?: boolean; reporting?: boolean; realClock?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, reporting: options.reporting === true, release: true },
    release: { flagLevel: 'gradual' },
  });
  const deps: Deps = compose(config, {});
  let now = NOW;
  // The sample's history is dated from the real day: what Reporting works out goes by it.
  if (options.realClock !== true) deps.clock = { now: () => now };
  if (options.writes === false) deps.trackerWriter = null;
  deps.identity = {
    identify: async ({ headers }): Promise<User | null> => {
      const who = headers['x-test-user'] ?? 'ana';
      return { id: who, name: who === 'ana' ? 'Ana Lima' : `Person ${who}`, email: `${who}@example.test` };
    },
  };
  const app = createApp(deps, { logError: () => undefined, reporting: { keptMs: 0 } });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method: 'POST', headers: { ...JSON_TYPE, ...headers }, body: JSON.stringify(body) });
  const feature = async (key: string) =>
    FeatureSlicingResponseSchema.parse(await (await app.request(`/api/features/${key}/slicing`)).json());
  const roadmap = async (query = ''): Promise<RoadmapResponse> =>
    RoadmapResponseSchema.parse(await (await app.request(`/api/roadmap${query}`)).json());
  const notes = (key: string, marker: string) =>
    ((deps.trackerWriter as InMemoryTrackerWriter | null)?.notes(key) ?? []).filter(
      (note) => note.marker === marker,
    );
  /** The two features the sample has in Later: one with slices, one with none. */
  const later = async () => {
    const [sliced, bare] = (await roadmap()).later.features;
    if (!sliced || !bare || bare.slices !== 0) throw new Error('the sample has two features in Later');
    return { sliced: sliced.key, bare: bare.key };
  };
  return { deps, app, post, feature, roadmap, notes, later, at: (when: string) => (now = new Date(when)) };
}

test('a feature with no rough count says so; a key that is no feature is not found', async () => {
  const { feature, later, app } = setup();
  const { bare } = await later();
  expect(await feature(bare)).toMatchObject({ canWrite: true, roughCount: null, feature: { key: bare } });
  expect((await app.request('/api/features/NOPE-1/slicing')).status).toBe(404);
  // A slice is not a feature.
  expect((await app.request('/api/features/CLAIM-2/slicing')).status).toBe(404);
});

test("a rough count is one person's act: a note on the feature's own ticket that reads there, with who and when", async () => {
  const { post, feature, notes, later } = setup();
  const { bare } = await later();
  const res = await post(`/api/features/${bare}/rough-count`, { low: 4, high: 7 });
  expect(res.status).toBe(200);
  const page = FeatureSlicingResponseSchema.parse(await res.json());
  expect(page.roughCount).toEqual({ low: 4, high: 7, by: 'Ana Lima', at: NOW.toISOString(), earlier: [] });
  expect(await feature(bare)).toEqual(page);
  expect(notes(bare, ROUGH_COUNT_MARKER)[0]?.text.split('\n').slice(0, 2)).toEqual([
    `Rough count for ${bare}, from a rough slicing: roughly 4 to 7 slices.`,
    'Written by Ana Lima on 2026-11-28.',
  ]);
  for (const bad of [{ low: 7, high: 4 }, { low: 0, high: 2 }, { low: 3 }, { low: 3, high: 4, by: 'x' }])
    expect((await post(`/api/features/${bare}/rough-count`, bad)).status, JSON.stringify(bad)).toBe(400);
});

test('earlier values are kept, newest first, the last five; and the one let go is said', async () => {
  const { post, feature, later, at } = setup();
  const { bare } = await later();
  let last: Response | null = null;
  for (let n = 1; n <= 7; n += 1) {
    at(`2026-11-2${n}T09:00:00.000Z`);
    last = await post(
      `/api/features/${bare}/rough-count`,
      { low: n, high: n + 2 },
      { 'x-test-user': `p${n}` },
    );
    expect(last.status).toBe(200);
  }
  const page = await feature(bare);
  expect(page.roughCount).toMatchObject({ low: 7, high: 9, by: 'Person p7' });
  expect(page.roughCount?.earlier.map((one) => [one.low, one.by])).toEqual([
    [6, 'Person p6'],
    [5, 'Person p5'],
    [4, 'Person p4'],
    [3, 'Person p3'],
    [2, 'Person p2'],
  ]);
  expect(FeatureSlicingResponseSchema.parse(await last?.json()).notices).toContain(
    'The earliest of the earlier values is no longer kept.',
  );
});

test('a note that is damaged or of a newer version is never written over; with writes off nothing is kept; a write from another site is refused', async () => {
  const { post, feature, notes, later, deps } = setup();
  const { bare } = await later();
  await deps.trackerWriter?.upsertFeatureNote?.(bare, {
    marker: ROUGH_COUNT_MARKER,
    text: `A newer one.\nRangefinder keeps this.\n${JSON.stringify({ version: 2, featureKey: bare, low: 1, high: 2 })}`,
    actor: { id: 'x', name: 'X', email: 'x@example.test' },
  });
  const before = notes(bare, ROUGH_COUNT_MARKER)[0]?.text;
  const page = await feature(bare);
  expect(page.roughCount).toBeNull();
  expect(page.notices[0]).toContain('Rangefinder could not read');
  const res = await post(`/api/features/${bare}/rough-count`, { low: 4, high: 7 });
  expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'note_unreadable']);
  expect(notes(bare, ROUGH_COUNT_MARKER)[0]?.text).toBe(before);

  const off = setup({ writes: false });
  const key = (await off.later()).bare;
  expect((await off.feature(key)).canWrite).toBe(false);
  expect((await off.post(`/api/features/${key}/rough-count`, { low: 4, high: 7 })).status).toBe(409);
  const fresh = setup();
  const other = (await fresh.later()).bare;
  expect(
    (
      await fresh.post(
        `/api/features/${other}/rough-count`,
        { low: 4, high: 7 },
        { 'sec-fetch-site': 'cross-site' },
      )
    ).status,
  ).toBe(403);
});

test('the roadmap’s Later band: with no rough count a feature stays "not sliced yet"; with one and Reporting off it shows the count only', async () => {
  const { post, roadmap, later } = setup();
  const { bare, sliced } = await later();
  const before = await roadmap();
  expect(before.later.features.every((one) => one.rough === undefined && one.weeks === undefined)).toBe(true);
  expect(roadmapMarkdown(before)).toContain('(not sliced yet)');
  await post(`/api/features/${bare}/rough-count`, { low: 4, high: 7 });
  await post(`/api/features/${sliced}/rough-count`, { low: 3, high: 3 });
  const drawn = await roadmap();
  const of = (key: string) => drawn.later.features.find((one) => one.key === key);
  expect(of(bare)).toMatchObject({ slices: 0, rough: { low: 4, high: 7 } });
  expect(of(bare)?.weeks).toBeUndefined();
  expect(of(sliced)).toMatchObject({ slices: 2, rough: { low: 3, high: 3 } });
  const markdown = roadmapMarkdown(drawn);
  expect(markdown).toContain('(roughly 4 to 7 slices)');
  expect(markdown).toContain('(2 slices so far; roughly 3 slices)');
  expect(markdown).not.toContain('not sliced yet');
  expect(roadmapSvg(drawn)).toContain('roughly 4 to 7 slices');
  // Who wrote a count is on the feature's page and never on the roadmap.
  expect(JSON.stringify(drawn)).not.toContain('Ana');
});

test('with Reporting on, a feature with a rough count is sized in weeks as a range from the team’s own weekly rate: 50% for the low count, 85% for the high, and never a date', async () => {
  const { post, roadmap, later, app } = setup({ reporting: true, realClock: true });
  const { bare } = await later();
  await post(`/api/features/${bare}/rough-count`, { low: 4, high: 7 });
  const drawn = await roadmap();
  const feature = drawn.later.features.find((one) => one.key === bare);
  // Exactly what the stated rule gives for the weekly figures Reporting shows.
  const flow = (await (await app.request('/api/reporting/flow')).json()) as {
    flow: { throughput: { released: { weeks: Array<number | null> } } };
  };
  const weekly = flow.flow.throughput.released.weeks.filter((n): n is number => n !== null);
  const expected = roughWeeks({ weekly, low: 4, high: 7 });
  expect(expected.weeks).not.toBeNull();
  expect(feature?.weeks).toEqual(expected.weeks);
  const markdown = roadmapMarkdown(drawn);
  expect(markdown).toMatch(
    /\(roughly 4 to 7 slices, \d+ to \d+ weeks at the recent rate if nothing else were in its way \(50% for 4 slices, 85% for 7\)\)/,
  );
  // Weeks of work, never a date: nothing in Later carries a day.
  expect(JSON.stringify(drawn.later)).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  expect(drawn.later.notes.join(' ')).toContain(
    'The weeks beside a rough count are weeks of work at the rate slices have gone out lately, not dates',
  );
});
