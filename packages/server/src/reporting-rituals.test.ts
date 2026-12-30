import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { RitualsResponseSchema, type Stage, type StageHistory } from '@rangefinder-dev/core';
import type { Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
/** A Monday, 09:00 UTC: the fortnight is the two whole weeks before it. */
const FIXED_NOW = Date.parse('2026-11-23T09:00:00.000Z');
const MONDAY = Date.parse('2026-11-23T00:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();

type Wrap = (tracker: Tracker) => Tracker;
function setup(options: { wrap?: Wrap; reporting?: Record<string, unknown>; off?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, reporting: options.off !== true },
    ...(options.reporting ? { reporting: options.reporting } : {}),
  });
  let deps: Deps = compose(config, {}, { clock: { now: () => new Date(FIXED_NOW) } });
  if (options.wrap) deps = { ...deps, tracker: options.wrap(deps.tracker) };
  const app = createApp(deps, { logError: () => undefined, reporting: { now: () => FIXED_NOW } });
  return {
    app,
    rituals: async (query = '') =>
      RitualsResponseSchema.parse(await (await app.request(`/api/reporting/rituals${query}`)).json()),
  };
}

/** A property of the tracker with its methods bound to it: the tracker keeps private state. */
function bound(target: Tracker, property: string | symbol): unknown {
  const value = Reflect.get(target, property, target) as unknown;
  return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
}

/** Counts every call made to the tracker. */
function counting(counts: Record<string, number>): Wrap {
  return (inner) =>
    new Proxy(inner, {
      get(target, property) {
        const value = Reflect.get(target, property, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const name = String(property);
          counts[name] = (counts[name] ?? 0) + 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
}

test('with the reporting module off the rituals route is not there', async () => {
  const { app } = setup({ off: true });
  const res = await app.request('/api/reporting/rituals');
  expect(res.status).toBe(404);
});

test('the fortnight of the sample: the two whole weeks before the week under way, made from the history', async () => {
  const { rituals } = setup();
  const body = await rituals();
  expect(body.team).toBeNull();
  expect(body.fortnight?.since).toBe(iso(MONDAY - 14 * DAY));
  expect(body.fortnight?.until).toBe(iso(MONDAY));
  const proved = body.fortnight?.proved.lines ?? [];
  expect(proved.length).toBeGreaterThan(0);
  for (const one of proved) {
    expect(Date.parse(one.at)).toBeGreaterThanOrEqual(MONDAY - 14 * DAY);
    expect(Date.parse(one.at)).toBeLessThan(MONDAY);
  }
  expect(body.fortnight?.notes.join(' ')).toMatch(/12 whole weeks/);
  expect(JSON.stringify(body)).not.toMatch(/Demo User|demo@example|assignee|author/i);
});

test("a team's fortnight shows no other team's slice or title", async () => {
  const { rituals } = setup();
  const claims = await rituals('?team=claims');
  const sales = await rituals('?team=sales');
  const everyone = await rituals();
  const keys = (body: typeof claims): string[] => (body.fortnight?.proved.lines ?? []).map((one) => one.key);
  expect(keys(claims).length).toBeGreaterThan(0);
  expect(keys(sales).length).toBeGreaterThan(0);
  for (const key of keys(claims)) expect(keys(sales)).not.toContain(key);
  expect(keys(everyone).sort()).toEqual([...keys(claims), ...keys(sales)].sort());
  const titles = (body: typeof claims): string[] =>
    (body.fortnight?.proved.lines ?? []).flatMap((one) => (one.title === null ? [] : [one.title]));
  for (const title of titles(sales)) expect(JSON.stringify(claims)).not.toContain(title);
});

test('a team name no ticket carries is said to be unknown, and nothing is read for it', async () => {
  const counts: Record<string, number> = {};
  const { rituals } = setup({ wrap: counting(counts) });
  const body = await rituals('?team=Nobody');
  expect(body.fortnight).toBeNull();
  expect(body.passedOver).toBeNull();
  expect(body.missing.join(' ')).toMatch(/Nothing is known for the team "Nobody"/);
  expect(counts.stageHistory ?? 0).toBe(0);
});

test('what the rituals cost the tracker is pinned: one history and one list for every team; two of each for a team; none again within the hold', async () => {
  const everyCounts: Record<string, number> = {};
  const every = setup({ wrap: counting(everyCounts) });
  await every.rituals();
  const first = { ...everyCounts };
  expect(first).toEqual({ readsDefects: 1, stageHistory: 1, listSlices: 2, listDefects: 2, listTasksFor: 1 });
  await every.rituals();
  expect(everyCounts).toEqual(first);

  const teamCounts: Record<string, number> = {};
  const team = setup({ wrap: counting(teamCounts) });
  await team.rituals('?team=claims');
  // The team's own history and list, and the history and list of every team: passed-over slices
  // are slices no team owns yet, which the team's own reading does not hold.
  expect(teamCounts).toEqual({
    listSlices: 4,
    readsDefects: 1,
    stageHistory: 2,
    listDefects: 2,
    listTasksFor: 1,
  });
  const afterTeam = { ...teamCounts };
  await team.rituals('?team=claims');
  expect(teamCounts).toEqual(afterTeam);
});

test('a tracker with no history says the fortnight is not known, and reads nothing else for it', async () => {
  const { rituals } = setup({
    wrap: (inner) =>
      new Proxy(inner, {
        get(target, property) {
          if (property === 'stageHistory') return undefined;
          return bound(target, property);
        },
      }),
  });
  const body = await rituals();
  expect(body.fortnight).toBeNull();
  expect(body.missing.join(' ')).toMatch(/gives no history/);
});

/** A tracker whose history and slices are given: to try the passed-over slices exactly. */
function given(history: StageHistory[], slices: Array<Record<string, unknown>>): Wrap {
  return (inner) =>
    new Proxy(inner, {
      get(target, property) {
        if (property === 'stageHistory') {
          return async (query: { owningTeam?: string }, options: { since: Date }) => ({
            items: history.filter(
              (one) => query.owningTeam === undefined || one.owningTeam === query.owningTeam,
            ),
            since: options.since.toISOString(),
            defectsRead: true,
            notes: [],
          });
        }
        if (property === 'listSlices') {
          return async (query: { owningTeam?: string }) => ({
            slices: slices.filter(
              (one) => query.owningTeam === undefined || one.owningTeam === query.owningTeam,
            ),
            problems: [],
          });
        }
        return bound(target, property);
      },
    });
}
const sliceRow = (key: string, stage: Stage, rank: string, team: string | null) => ({
  key,
  title: `Title ${key}`,
  featureKey: null,
  stage,
  intent: '',
  intentBlocks: [],
  examples: [],
  owningTeam: team,
  updatedAt: null,
  blockers: [],
  url: null,
  rank,
  grouped: null,
});
const hist = (key: string, team: string | null, steps: Array<[Stage, number]>): StageHistory => ({
  key,
  kind: 'slice',
  owningTeam: team,
  transitions: steps.map(([stage, days]) => ({ stage, at: iso(FIXED_NOW - days * DAY) })),
});

test('passed-over slices: a team that claimed a lower slice sees the one above it, and its page never names another team’s slice', async () => {
  const wrap = given(
    [
      hist('A-1', null, [['committed', 20]]),
      hist('B-1', 'claims', [
        ['committed', 25],
        ['specifying', 10],
      ]),
      hist('G-1', 'sales', [
        ['committed', 40],
        ['specifying', 9],
      ]),
    ],
    [
      sliceRow('A-1', 'committed', '0|a', null),
      sliceRow('B-1', 'specifying', '0|c', 'claims'),
      sliceRow('G-1', 'specifying', '0|b', 'sales'),
    ],
  );
  const { rituals } = setup({ wrap });
  const claims = await rituals('?team=claims');
  expect(claims.passedOver?.skipped.map((one) => one.key)).toEqual(['A-1']);
  expect(claims.passedOver?.claimedByOthers).toBe(1);
  expect(JSON.stringify(claims)).not.toMatch(/G-1|Title G-1/);
  expect(claims.passedOver?.top).toMatchObject({ key: 'A-1', waitingDays: 20 });
  expect(claims.passedOver?.advice).toMatch(/move people, not the order/);
  const everyone = await rituals();
  expect(everyone.passedOver?.skipped.map((one) => one.key).sort()).toEqual(['A-1', 'G-1']);
});

test('passed-over slices never carry a person: the shape has no field and the text names none', async () => {
  const wrap = given(
    [
      hist('A-1', null, [['committed', 20]]),
      hist('B-1', 'claims', [
        ['committed', 25],
        ['specifying', 10],
      ]),
    ],
    [sliceRow('A-1', 'committed', '0|a', null), sliceRow('B-1', 'specifying', '0|c', 'claims')],
  );
  const { rituals } = setup({ wrap });
  expect(JSON.stringify(await rituals())).not.toMatch(/assignee|author|person|@/i);
});

test('the capitalisation route says where the days went, by slice, and is not there with reporting off', async () => {
  const { app } = setup();
  const res = await app.request('/api/reporting/capitalisation');
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    capitalisation: { totalDays: number | null; items: { key: string }[]; advice: string[] } | null;
  };
  expect(body.capitalisation?.advice.length).toBeGreaterThan(0);
  expect(JSON.stringify(body)).not.toMatch(/Ana Lima/);
  expect((await setup({ off: true }).app.request('/api/reporting/capitalisation')).status).toBe(404);
});
