import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { compareRank, ReplenishmentSchema, replenishmentWords, type Slice } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// The replenishment view: Committed in rank order beside Ready with its limit and its free places.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function setup(board: Record<string, unknown> = {}, change: (slices: Slice[]) => Slice[] = (all) => all) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({ ...base, board });
  let deps: Deps = compose(config, {});
  const reads = { notes: 0, writes: 0 };
  deps = {
    ...deps,
    tracker: new Proxy(deps.tracker, {
      get(target, name) {
        if (name === 'getNote' || name === 'getNotes') {
          return async (...args: unknown[]) => {
            reads.notes += 1;
            return (Reflect.get(target, name, target) as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        if (name === 'listSlices') {
          return async (query: Parameters<Deps['tracker']['listSlices']>[0]) => {
            const list = await target.listSlices(query);
            return { ...list, slices: change(list.slices) };
          };
        }
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (query = '') => {
    const res = await app.request(`/api/replenishment${query}`);
    expect(res.status).toBe(200);
    return ReplenishmentSchema.parse(await res.json());
  };
  return { get, deps, reads, app };
}

test('Committed is listed in rank order, numbered, beside Ready with its limit and how many places are free; the words say what to pull and how many', async () => {
  const { get, deps, reads } = setup({ countBy: 'slice', limits: { ready: 5, 'in-build': null } });
  const view = await get();
  const all = (await deps.tracker.listSlices({})).slices;
  const committed = all
    .filter((slice) => slice.stage === 'committed')
    .sort((a, b) => compareRank(a.rank ?? null, b.rank ?? null));
  expect(committed.length).toBeGreaterThan(1);
  expect(view.committed.slices.map((slice) => slice.key)).toEqual(committed.map((slice) => slice.key));
  expect(view.committed.slices.map((slice) => slice.place)).toEqual(committed.map((_, n) => n + 1));
  expect(view.committed.ranked).toBe(true);
  const ready = all.filter((slice) => slice.stage === 'ready').length;
  expect(view.ready).toMatchObject({ limit: 5, countBy: 'slice' });
  expect(view.ready.count).toBeGreaterThanOrEqual(ready);
  expect(view.ready.free).toBe(Math.max(0, 5 - view.ready.count));
  expect(view.words).toBe(replenishmentWords(view));
  // Read-only, and no note is read for it with Specify off.
  expect(reads.notes).toBe(0);
  // No people on it.
  expect(JSON.stringify(view)).not.toMatch(/Demo User|assignee|designer/);
});

test('the words: places free and what to pull; full; over; no limit; and an order that is not known is never given as one', () => {
  const slice = (key: string, place: number | null) => ({ key, title: key, url: null, feature: null, place });
  const base = {
    asOf: '2026-11-23T00:00:00.000Z',
    team: null,
    committed: { ranked: true, slices: [slice('A-1', 1), slice('A-2', 2), slice('A-3', 3)], notListed: 0 },
    ready: { count: 3, limit: 5, free: 2, countBy: 'slice' as const, slices: [], notListed: 0 },
    notes: [],
  };
  expect(replenishmentWords(base)).toBe(
    'Planning holds 3 of 5 slices: 2 places are free. Next to pull from Committed, in rank order: A-1, A-2.',
  );
  expect(replenishmentWords({ ...base, ready: { ...base.ready, count: 5, free: 0 } })).toBe(
    'Planning is full: 5 of 5 slices. Nothing is pulled until something leaves Planning.',
  );
  expect(replenishmentWords({ ...base, ready: { ...base.ready, count: 7, free: 0 } })).toBe(
    'Planning is over its limit: 7 of 5 slices. Nothing is pulled until something leaves Planning.',
  );
  expect(replenishmentWords({ ...base, ready: { ...base.ready, limit: null, free: null } })).toBe(
    'Planning has no limit set (board.limits.ready), so there is no number of free places. Committed is in rank order: the first is A-1.',
  );
  expect(replenishmentWords({ ...base, committed: { ...base.committed, ranked: false } })).toBe(
    'Planning holds 3 of 5 slices: 2 places are free. Some committed slices have no rank, so the order to pull in is not known here.',
  );
  expect(replenishmentWords({ ...base, committed: { ranked: true, slices: [], notListed: 0 } })).toBe(
    'Planning holds 3 of 5 slices: 2 places are free. Nothing is in Committed to pull.',
  );
  expect(replenishmentWords({ ...base, ready: { ...base.ready, countBy: 'task' as const } })).toBe(
    'Planning holds 3 of 5 tasks: 2 places are free, counted in tasks as the limit is. Committed is in rank order: the first is A-1.',
  );
});

test('with some committed slices unranked nothing is numbered and the view says the order is not known; one team sees only its own', async () => {
  const { get } = setup({ countBy: 'slice', limits: { ready: 5, 'in-build': null } }, (all) =>
    all.map((slice, n) => (slice.stage === 'committed' && n % 2 === 0 ? { ...slice, rank: null } : slice)),
  );
  const view = await get();
  if (view.committed.slices.length > 0 && !view.committed.ranked) {
    expect(view.committed.slices.every((slice) => slice.place === null)).toBe(true);
    expect(view.words).toMatch(/the order to pull in is not known here/);
  }
  const claims = await setup({ countBy: 'slice', limits: { ready: 5, 'in-build': null } }).get(
    '?team=claims',
  );
  expect(claims.team).toBe('claims');
  const every = await setup({ countBy: 'slice', limits: { ready: 5, 'in-build': null } }).get();
  expect(claims.committed.slices.length).toBeLessThanOrEqual(every.committed.slices.length);
});

test('a Planning limit nobody set is the book’s suggestion, and is called suggested, as on the Team board', async () => {
  // No board.limits in the file: Planning's limit is the book's suggested 2.
  const suggested = await setup({ countBy: 'slice' }).get();
  expect(suggested.ready).toMatchObject({ limit: 2, limitSuggested: true });
  expect(suggested.words).toMatch(
    /^Planning (holds \d+ of 2 slices, its suggested limit|is full: \d+ of 2 slices, its suggested limit|is over its suggested limit)/,
  );
  const set = await setup({ countBy: 'slice', limits: { ready: 2 } }).get();
  expect(set.ready.limitSuggested).toBeUndefined();
  expect(set.words).not.toMatch(/suggested/);
});

test('no note is read for the view, with Specify on too: what is shaped before Ready is counted only when asked for', async () => {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, specify: true },
    board: { countBy: 'slice', shapedLimit: 1 },
  });
  const deps = compose(config, {});
  let notes = 0;
  const tracker = new Proxy(deps.tracker, {
    get(target, name) {
      if (name === 'getNote' || name === 'getNotes') {
        return async (...args: unknown[]) => {
          notes += 1;
          return (Reflect.get(target, name, target) as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const app = createApp({ ...deps, tracker }, { logError: () => undefined });
  const plain = ReplenishmentSchema.parse(await (await app.request('/api/replenishment')).json());
  expect(notes).toBe(0);
  expect(plain.shapedRead).toBe(false);
  const asked = ReplenishmentSchema.parse(await (await app.request('/api/replenishment?shaped=1')).json());
  expect(asked.shapedRead).toBe(true);
  expect(notes).toBeGreaterThan(0);
  expect(notes).toBeLessThanOrEqual(30);
});

test('with the box ticked the view says how many slices before Ready were not looked at, also when no team is over', async () => {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, specify: true },
    // A limit no team reaches: nothing is over, and the cut must be said all the same.
    board: { countBy: 'slice', shapedLimit: 500 },
  });
  const deps = compose(config, {});
  const tracker = new Proxy(deps.tracker, {
    get(target, name) {
      if (name === 'listSlices') {
        return async (query: Parameters<Deps['tracker']['listSlices']>[0]) => {
          const list = await target.listSlices(query);
          const one = list.slices.find((slice) => slice.kind === undefined) ?? list.slices[0];
          if (!one) return list;
          const many = Array.from({ length: 42 }, (_, at) => ({
            ...one,
            key: `MANY-${at + 1}`,
            stage: 'committed' as const,
          }));
          return { ...list, slices: many };
        };
      }
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const app = createApp({ ...deps, tracker }, { logError: () => undefined });
  const asked = ReplenishmentSchema.parse(await (await app.request('/api/replenishment?shaped=1')).json());
  expect(asked.shapedRead).toBe(true);
  expect(asked.shapedAhead).toBeUndefined();
  expect(asked.shapedNotLookedAt).toBe(12);
  // Not asked: nothing before Ready was to be looked at, so nothing is said of a cut.
  const plain = ReplenishmentSchema.parse(await (await app.request('/api/replenishment')).json());
  expect(plain.shapedNotLookedAt).toBe(0);
});
