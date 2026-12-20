import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  FeatureSlicingResponseSchema,
  LearnResponseSchema,
  type RoadmapResponse,
  RoadmapResponseSchema,
  roadmapMarkdown,
  roadmapSvg,
  roughWeeks,
  type User,
} from '@rangefinder-dev/core';
import { expect, onTestFinished, test, vi } from 'vitest';
import { createApp } from './app.js';
import { DISMISSED_MARKER, FUND_MARKER, ROUGH_COUNT_MARKER } from './slicing.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const NOW = new Date('2026-11-28T09:00:00.000Z');

export function setup(
  options: {
    writes?: boolean;
    reporting?: boolean;
    realClock?: boolean;
    /** Slices given another owning team than the sample's. */
    teams?: Record<string, string>;
  } = {},
) {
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
  if (options.teams) {
    const teams = options.teams;
    const inner = deps.tracker;
    deps.tracker = new Proxy(inner, {
      get(target, name) {
        if (name === 'listSlices') {
          return async (query: Parameters<typeof inner.listSlices>[0]) => {
            const moved = { ...query };
            delete (moved as { owningTeam?: string }).owningTeam;
            const list = await target.listSlices(moved);
            const slices = list.slices.map((slice) =>
              teams[slice.key] ? { ...slice, owningTeam: teams[slice.key] as string } : slice,
            );
            const team = (query as { owningTeam?: string }).owningTeam;
            return {
              ...list,
              slices: team === undefined ? slices : slices.filter((s) => s.owningTeam === team),
            };
          };
        }
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }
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

test('on a team’s roadmap, with Reporting on, a rough count is sized in weeks at that team’s own rate, and the words say whose: 50% for the low count, 85% for the high, never a date', async () => {
  const { post, roadmap, later, app } = setup({ reporting: true, realClock: true });
  const { bare } = await later();
  await post(`/api/features/${bare}/rough-count`, { low: 4, high: 7 });
  const weeklyOf = async (team: string) => {
    const flow = (await (await app.request(`/api/reporting/flow?team=${team}`)).json()) as {
      flow: { throughput: { released: { weeks: Array<number | null> } } };
    };
    return flow.flow.throughput.released.weeks.filter((n): n is number => n !== null);
  };
  const seen: Record<string, unknown> = {};
  for (const team of ['claims', 'sales']) {
    const drawn = await roadmap(`?team=${team}`);
    const feature = drawn.later.features.find((one) => one.key === bare);
    // Exactly what the stated rule gives for that team's own weekly figures.
    const expected = roughWeeks({ weekly: await weeklyOf(team), low: 4, high: 7 });
    expect(expected.weeks).not.toBeNull();
    expect(feature?.weeks).toEqual(expected.weeks);
    expect(feature?.weeksTeam).toBe(team);
    seen[team] = feature?.weeks;
    expect(roadmapMarkdown(drawn)).toContain(` at the ${team} team’s recent rate if it did nothing else (`);
    // Weeks of work, never a date: nothing in Later carries a day.
    expect(JSON.stringify(drawn.later)).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(drawn.later.notes.join(' ')).toContain('not dates, and not a promise');
  }
});

test('on the roadmap of every team a rough count is shown with no weeks, and the band says weeks are shown for one team at a time', async () => {
  const { post, roadmap, later } = setup({ reporting: true, realClock: true });
  const { bare } = await later();
  await post(`/api/features/${bare}/rough-count`, { low: 4, high: 7 });
  const drawn = await roadmap();
  const feature = drawn.later.features.find((one) => one.key === bare);
  expect(feature?.rough).toEqual({ low: 4, high: 7 });
  expect(feature?.weeks).toBeUndefined();
  expect(feature?.weeksTeam).toBeUndefined();
  expect(roadmapMarkdown(drawn)).toContain('(roughly 4 to 7 slices)');
  expect(roadmapMarkdown(drawn)).not.toMatch(/weeks at /);
  expect(drawn.later.notes).toContain(
    'A rough count is sized in weeks on one team’s roadmap, at that team’s own rate: choose a team to see weeks. All teams together release more in a week than any one of them.',
  );
});

test('a feature whose slices belong to several teams shows no weeks on any team’s roadmap, and says why', async () => {
  // The sample's "Cancel a policy" has two proposed slices of sales: one is given to claims.
  const { post, roadmap, later } = setup({ reporting: true, realClock: true, teams: { 'END-2': 'claims' } });
  const { sliced } = await later();
  await post(`/api/features/${sliced}/rough-count`, { low: 3, high: 5 });
  for (const team of ['sales', 'claims']) {
    const drawn = await roadmap(`?team=${team}`);
    const feature = drawn.later.features.find((one) => one.key === sliced);
    expect(feature, team).toMatchObject({ rough: { low: 3, high: 5 }, noWeeks: 'several-teams' });
    expect(feature?.weeks).toBeUndefined();
    expect(roadmapMarkdown(drawn)).toContain('its slices belong to several teams, so no weeks are shown');
  }
});

// --- fund notes, the feature's page, and the Learn decision ---

const FUND = {
  range: '8 to 14 weeks of one team',
  assumptions: ['The pilot starts in March.', 'One team, with nothing else in its way.'],
  stopConditions: ['Fewer than 1 in 10 quotes are bought online after the first slice.'],
};

test("a fund note is one person's act: the funded range, assumptions and stop conditions, kept on the feature's ticket with who and when", async () => {
  const { post, feature, notes, later } = setup();
  const { sliced } = await later();
  expect((await feature(sliced)).fund).toBeNull();
  const res = await post(`/api/features/${sliced}/fund`, FUND);
  expect(res.status).toBe(200);
  const page = FeatureSlicingResponseSchema.parse(await res.json());
  expect(page.fund).toEqual({ ...FUND, by: 'Ana Lima', at: NOW.toISOString(), earlier: [] });
  expect(await feature(sliced)).toEqual(page);
  expect(notes(sliced, FUND_MARKER)[0]?.text.split('\n').slice(0, 2)).toEqual([
    `Funding of ${sliced}: funded as a range, 8 to 14 weeks of one team.`,
    'Assumptions:',
  ]);
  // The rough count is another note, and is left as it is.
  expect(page.roughCount).toBeNull();
  for (const bad of [{}, { range: '', assumptions: [], stopConditions: [] }, { ...FUND, amount: 5 }])
    expect((await post(`/api/features/${sliced}/fund`, bad)).status, JSON.stringify(bad)).toBe(400);
});

test('earlier versions of a fund note are kept, newest first, the last five; a note that cannot be read is never written over', async () => {
  const { post, feature, later, at, deps, notes } = setup();
  const { sliced, bare } = await later();
  for (let n = 1; n <= 7; n += 1) {
    at(`2026-11-2${n}T09:00:00.000Z`);
    expect((await post(`/api/features/${sliced}/fund`, { ...FUND, range: `Range ${n}` })).status).toBe(200);
  }
  const page = await feature(sliced);
  expect(page.fund?.range).toBe('Range 7');
  expect(page.fund?.earlier.map((one) => one.range)).toEqual([
    'Range 6',
    'Range 5',
    'Range 4',
    'Range 3',
    'Range 2',
  ]);
  await deps.trackerWriter?.upsertFeatureNote?.(bare, {
    marker: FUND_MARKER,
    text: 'Somebody typed over this.',
    actor: { id: 'x', name: 'X', email: 'x@example.test' },
  });
  const before = notes(bare, FUND_MARKER)[0]?.text;
  expect((await feature(bare)).notices[0]).toContain('Rangefinder could not read');
  const res = await post(`/api/features/${bare}/fund`, FUND);
  expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'note_unreadable']);
  expect(notes(bare, FUND_MARKER)[0]?.text).toBe(before);
});

test('the feature’s page lists its slices in the tracker’s order, each with its stage, and names nobody on them', async () => {
  const { feature, deps } = setup();
  const { slices } = await deps.tracker.listSlices({});
  const key = slices.find((slice) => slice.key === 'CLAIM-2')?.featureKey as string;
  const page = await feature(key);
  const own = slices.filter((slice) => slice.featureKey === key);
  expect(page.slices.length).toBeGreaterThanOrEqual(own.length);
  expect(page.slices.map((slice) => slice.key)).toEqual(
    expect.arrayContaining(own.map((slice) => slice.key)),
  );
  // In the tracker's own order: those with a rank first, in rank order.
  const ranks = page.slices.filter((slice) => slice.ranked).map((slice) => slice.key);
  const expected = own
    .filter((slice) => (slice.rank ?? null) !== null)
    .sort((a, b) => ((a.rank ?? '') < (b.rank ?? '') ? -1 : 1))
    .map((slice) => slice.key);
  expect(ranks.filter((one) => expected.includes(one))).toEqual(expected);
  expect(page.slices.every((slice) => typeof slice.stage === 'string' && slice.title !== '')).toBe(true);
  expect(JSON.stringify(page.slices)).not.toMatch(/owningTeam|assignee/);
  expect(page.slicesNotShown).toBe(0);
});

test('beside the Learn decision of a slice, its feature’s fund note is shown to be read again; a slice whose feature has none says nothing', async () => {
  const { post, app, deps } = setup();
  const { slices } = await deps.tracker.listSlices({ released: { withinDays: 30 } });
  const slice = slices.find((one) => one.featureKey !== null);
  if (!slice?.featureKey) throw new Error('the sample has a slice with a feature');
  const before = (await (await app.request(`/api/slices/${slice.key}/learn`)).json()) as Record<
    string,
    unknown
  >;
  expect('fund' in before).toBe(false);
  expect((await post(`/api/features/${slice.featureKey}/fund`, FUND)).status).toBe(200);
  const learn = LearnResponseSchema.parse(await (await app.request(`/api/slices/${slice.key}/learn`)).json());
  expect(learn.fund).toMatchObject({ featureKey: slice.featureKey, ...FUND });
  // Read these again: the words are the feature's, and who wrote them is on the feature's page.
  expect(JSON.stringify(learn.fund)).not.toContain('Ana');
});

test('a rough count below the slices that exist is pointed out on the roadmap and sized from the larger; the weeks are for what is still to do', async () => {
  const { post, roadmap, later, app } = setup({ reporting: true, realClock: true });
  const { sliced } = await later();
  // "Cancel a policy" has two proposed slices, both of sales, and the rough count says one.
  await post(`/api/features/${sliced}/rough-count`, { low: 1, high: 1 });
  const drawn = await roadmap('?team=sales');
  const feature = drawn.later.features.find((one) => one.key === sliced);
  expect(feature).toMatchObject({
    slices: 2,
    rough: { low: 1, high: 1 },
    existing: 2,
    toDo: { low: 2, high: 2 },
  });
  const flow = (await (await app.request('/api/reporting/flow?team=sales')).json()) as {
    flow: { throughput: { released: { weeks: Array<number | null> } } };
  };
  const weekly = flow.flow.throughput.released.weeks.filter((n): n is number => n !== null);
  // Sized from the two that exist, not from the one the count says.
  expect(feature?.weeks).toEqual(roughWeeks({ weekly, low: 2, high: 2 }).weeks);
  expect(roadmapMarkdown(drawn)).toContain(
    '2 slices so far; roughly 1 slice, which is fewer than the 2 slices that exist, so it is sized from 2; the 2 slices still to do, not counting those released: ',
  );
  // On the roadmap of every team it is pointed out all the same, with no weeks.
  expect(roadmapMarkdown(await roadmap())).toContain(
    'roughly 1 slice, which is fewer than the 2 slices that exist, so it is sized from 2; 2 slices still to do)',
  );
});

test('a team’s rough count in weeks says "small sample" when the rate rests on few slices, and not otherwise', async () => {
  // The sample's history is dated from the real day and weeks are cut at the weekend, so the answer
  // depends on the weekday the test runs on: a fixed Wednesday keeps it the same on every day.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-16T09:00:00.000Z'));
  onTestFinished(() => void vi.useRealTimers());
  const { post, roadmap, later, app } = setup({ reporting: true, realClock: true });
  const { bare } = await later();
  await post(`/api/features/${bare}/rough-count`, { low: 4, high: 7 });
  const said: Record<string, boolean> = {};
  for (const team of ['claims', 'sales']) {
    const flow = (await (await app.request(`/api/reporting/flow?team=${team}`)).json()) as {
      forecast: { released: number } | null;
    };
    const drawn = await roadmap(`?team=${team}`);
    const small = drawn.later.notes.some((note) => /^Small sample: /.test(note));
    said[team] = small;
    expect(small).toBe((flow.forecast?.released ?? 0) < 10);
  }
  // Both ways are tried: one team is a small sample and one is not.
  expect(Object.values(said).sort()).toEqual([false, true]);
});

test("a feature's page says its owning team where the tracker has one, and nothing where it has none", async () => {
  const { feature, later } = setup();
  const { sliced, bare } = await later();
  const withTeam = await feature(sliced);
  expect(typeof withTeam.feature.owningTeam).toBe('string');
  expect(await feature(bare)).not.toHaveProperty('feature.owningTeam');
});

test("a dismissal is one person's act: a note on the feature's ticket holding normalised names, with who and when", async () => {
  const { post, feature, notes, later } = setup();
  const { sliced } = await later();
  expect((await feature(sliced)).dismissed).toEqual([]);
  const res = await post(`/api/features/${sliced}/dismissed-suggestions`, {
    dismiss: ['  Show the TOTAL! ', 'Pay by card'],
  });
  expect(res.status).toBe(200);
  const page = FeatureSlicingResponseSchema.parse(await res.json());
  expect(page.dismissed).toEqual(['show the total', 'pay by card']);
  expect(await feature(sliced)).toEqual(page);
  expect(notes(sliced, DISMISSED_MARKER)[0]?.text.split('\n').slice(0, 3)).toEqual([
    `Suggested slices of ${sliced} that a person dismissed: 2.`,
    '- show the total',
    '- pay by card',
  ]);
  // The other notes are left as they are.
  expect(page.fund).toEqual((await feature(sliced)).fund);
  for (const bad of [{}, { dismiss: ['???'] }, { dismiss: ['a'], by: 'x' }, { dismiss: [5] }])
    expect(
      (await post(`/api/features/${sliced}/dismissed-suggestions`, bad)).status,
      JSON.stringify(bad),
    ).toBe(400);
});

test('dismissing the same name again changes nothing; restoring takes a name out; earlier lists are kept, the last five', async () => {
  const { post, feature, later, at, notes } = setup();
  const { bare } = await later();
  const path = `/api/features/${bare}/dismissed-suggestions`;
  at('2026-11-21T09:00:00.000Z');
  await post(path, { dismiss: ['One'] });
  at('2026-11-22T09:00:00.000Z');
  await post(path, { dismiss: ['one'] });
  expect(notes(bare, DISMISSED_MARKER)).toHaveLength(1);
  expect(notes(bare, DISMISSED_MARKER)[0]?.text).not.toContain('Earlier lists');
  for (let n = 2; n <= 7; n += 1) {
    at(`2026-11-2${n}T10:00:00.000Z`);
    expect((await post(path, { dismiss: [`Name ${n}`] }, { 'x-test-user': `p${n}` })).status).toBe(200);
  }
  expect((await feature(bare)).dismissed).toEqual([
    'one',
    'name 2',
    'name 3',
    'name 4',
    'name 5',
    'name 6',
    'name 7',
  ]);
  const text = notes(bare, DISMISSED_MARKER)[0]?.text ?? '';
  expect(text.match(/^- 2026-11-2\d, Person p\d: \d+ names?\.$/gm)).toHaveLength(5);
  expect(text).not.toContain('Ana Lima: 1 name');
  const restored = FeatureSlicingResponseSchema.parse(
    await (await post(path, { restore: ['NAME 3', 'never dismissed'] })).json(),
  );
  expect(restored.dismissed).not.toContain('name 3');
  expect(restored.dismissed).toContain('name 4');
  // Restoring what is not there changes nothing.
  const count = notes(bare, DISMISSED_MARKER)[0]?.text;
  await post(path, { restore: ['never dismissed'] });
  expect(notes(bare, DISMISSED_MARKER)[0]?.text).toBe(count);
});

test('past forty names the oldest is let go, and it is said', async () => {
  const { post, later } = setup();
  const { bare } = await later();
  const path = `/api/features/${bare}/dismissed-suggestions`;
  let last: Response | null = null;
  for (let n = 1; n <= 42; n += 1) {
    last = await post(path, { dismiss: [`Suggestion number ${n}`] });
    expect(last.status).toBe(200);
  }
  const page = FeatureSlicingResponseSchema.parse(await last?.json());
  expect(page.dismissed).toHaveLength(40);
  expect(page.dismissed[0]).toBe('suggestion number 3');
  expect(page.notices).toContain('The oldest dismissed suggestion was let go to make room.');
});

test('a dismissed note that is damaged or newer is never written over; with writes off nothing is kept; another site is refused', async () => {
  const { post, feature, notes, later, deps } = setup();
  const { bare } = await later();
  await deps.trackerWriter?.upsertFeatureNote?.(bare, {
    marker: DISMISSED_MARKER,
    text: `A newer one.\nRangefinder keeps this.\n${JSON.stringify({ version: 2, featureKey: bare, names: [] })}`,
    actor: { id: 'x', name: 'X', email: 'x@example.test' },
  });
  const before = notes(bare, DISMISSED_MARKER)[0]?.text;
  const page = await feature(bare);
  expect(page.dismissed).toEqual([]);
  expect(page.notices[0]).toContain('Rangefinder could not read');
  const res = await post(`/api/features/${bare}/dismissed-suggestions`, { dismiss: ['a thing'] });
  expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'note_unreadable']);
  expect(notes(bare, DISMISSED_MARKER)[0]?.text).toBe(before);

  const off = setup({ writes: false });
  const key = (await off.later()).bare;
  expect((await off.feature(key)).canWrite).toBe(false);
  expect(
    (await off.post(`/api/features/${key}/dismissed-suggestions`, { dismiss: ['a thing'] })).status,
  ).toBe(409);
  const fresh = setup();
  const other = (await fresh.later()).bare;
  expect(
    (
      await fresh.post(
        `/api/features/${other}/dismissed-suggestions`,
        { dismiss: ['a thing'] },
        { 'sec-fetch-site': 'cross-site' },
      )
    ).status,
  ).toBe(403);
  expect((await fresh.feature(other)).dismissed).toEqual([]);
});
