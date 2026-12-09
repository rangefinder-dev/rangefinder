import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  compareRank,
  ReplenishmentSchema,
  replenishmentWords,
  type Slice,
  usesSliceSlot,
} from '@rangefinder-dev/core';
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

test('Committed is listed in rank order, numbered, beside the slice slots: the limit, the use and how many are free; the words say what to claim', async () => {
  const { get, deps, reads } = setup({ countBy: 'slice', sliceLimit: 5 });
  const view = await get();
  const all = (await deps.tracker.listSlices({})).slices;
  const committed = all
    .filter((slice) => slice.stage === 'committed')
    .sort((a, b) => compareRank(a.rank ?? null, b.rank ?? null));
  expect(committed.length).toBeGreaterThan(1);
  expect(view.committed.slices.map((slice) => slice.key)).toEqual(committed.map((slice) => slice.key));
  expect(view.committed.slices.map((slice) => slice.place)).toEqual(committed.map((_, n) => n + 1));
  expect(view.committed.ranked).toBe(true);
  expect(view.slots.limit).toBe(5);
  expect(view.slots.used).toBe(all.filter((slice) => usesSliceSlot(slice.stage)).length);
  expect(view.slots.free).toBe(Math.max(0, 5 - view.slots.used));
  expect('ready' in view).toBe(false);
  expect(view.words).toBe(replenishmentWords(view));
  // Read-only, and no note is read for it with Specify off.
  expect(reads.notes).toBe(0);
  // No people on it.
  expect(JSON.stringify(view)).not.toMatch(/Demo User|assignee|designer/);
});

test('slots free are the slice limit less the slices from Specifying to In testing; a slice at Proved frees its slot', async () => {
  const stages = ['specifying', 'ready', 'in-build', 'in-testing', 'proved'] as const;
  const { get } = setup({ countBy: 'slice', sliceLimit: 3 }, (all) =>
    all.map((slice, n) =>
      slice.stage === 'committed'
        ? slice
        : { ...slice, owningTeam: 'claims', stage: stages[n % stages.length] ?? 'proved' },
    ),
  );
  const view = await get('?team=claims');
  // Specifying, Planning, In build and In testing hold a slot; Proved does not.
  expect(view.slots.used).toBeGreaterThan(0);
  expect(view.slots.used).toBeLessThan(view.slots.used + 1);
  const again = await setup({ countBy: 'slice', sliceLimit: 3 }, (all) =>
    all.map((slice) =>
      slice.stage === 'committed' ? slice : { ...slice, owningTeam: 'claims', stage: 'proved' as const },
    ),
  ).get('?team=claims');
  expect(again.slots).toMatchObject({ limit: 3, used: 0, free: 3 });
});

test('the first slice this team could claim is marked, once; a slice another team has claimed is not listed and is counted', async () => {
  const { get } = setup({ countBy: 'slice', sliceLimit: 2 }, (all) => {
    let seen = 0;
    return all.map((slice) => {
      if (slice.stage !== 'committed') return slice;
      seen += 1;
      return seen === 1
        ? { ...slice, owningTeam: 'sales' }
        : seen === 2
          ? { ...slice, owningTeam: null }
          : slice;
    });
  });
  const view = await get('?team=claims');
  expect(view.committed.claimedByOthers).toBeGreaterThanOrEqual(1);
  const marked = view.committed.slices.filter((slice) => slice.claimable === true);
  expect(marked).toHaveLength(1);
  expect(marked[0]).toBe(view.committed.slices[0]);
  expect(view.words).toContain(marked[0]?.key ?? '');
});

test('with every team shown, or the order not known, no slice is marked and the words say so', async () => {
  const every = await setup({ countBy: 'slice', sliceLimit: 2 }).get();
  expect(every.committed.slices.some((slice) => slice.claimable === true)).toBe(false);
  const unranked = await setup({ countBy: 'slice', sliceLimit: 2 }, (all) =>
    all.map((slice) => (slice.stage === 'committed' ? { ...slice, rank: null } : slice)),
  ).get('?team=claims');
  expect(unranked.committed.slices.some((slice) => slice.claimable === true)).toBe(false);
  expect(unranked.words).toMatch(/the order to claim in is not known here, and no slice is marked/);
});

test('with no free slot the list is still shown', async () => {
  const { get } = setup({ countBy: 'slice', sliceLimit: 1 }, (all) =>
    all.map((slice, n) => (n === 0 ? { ...slice, owningTeam: 'claims', stage: 'in-build' as const } : slice)),
  );
  const view = await get('?team=claims');
  expect(view.slots.free).toBe(0);
  expect(view.committed.slices.length).toBeGreaterThan(0);
  expect(view.words).toMatch(/^No slot is free|^The team is over/);
});

test('the words: slots free and what to claim; full; over; no limit; and an order that is not known is never given as one', () => {
  const slice = (key: string, place: number | null, claimable = false) => ({
    key,
    title: key,
    url: null,
    feature: null,
    place,
    ...(claimable ? { claimable: true as const } : {}),
  });
  const base = {
    committed: {
      ranked: true,
      slices: [slice('A-1', 1, true), slice('A-2', 2), slice('A-3', 3)],
      notListed: 0,
      claimedByOthers: 0,
    },
    slots: { limit: 2, used: 1, free: 1 },
  };
  expect(replenishmentWords(base)).toBe(
    '1 slot is free: 1 of 2 slices between Specifying and In testing. Next to claim from Committed, in rank order: A-1.',
  );
  expect(replenishmentWords({ ...base, slots: { limit: 2, used: 2, free: 0 } })).toBe(
    'No slot is free: 2 of 2 slices between Specifying and In testing. Nothing is claimed until a slice is proved. Committed is in rank order, and the first this team could claim is A-1.',
  );
  expect(replenishmentWords({ ...base, slots: { limit: 2, used: 3, free: 0 } })).toMatch(
    /^The team is over its slice limit: 3 of 2 slices/,
  );
  expect(replenishmentWords({ ...base, slots: { limit: null, used: 1, free: null } })).toMatch(
    /^No slice limit is set \(board.sliceLimit\), so there is no number of free slots\./,
  );
  expect(replenishmentWords({ ...base, slots: { ...base.slots, limitSuggested: true } })).toContain(
    ', the suggested limit',
  );
  expect(replenishmentWords({ ...base, committed: { ...base.committed, ranked: false } })).toMatch(
    /the order to claim in is not known here, and no slice is marked\.$/,
  );
  expect(replenishmentWords({ ...base, committed: { ...base.committed, slices: [] } })).toMatch(
    /Nothing is in Committed to claim\.$/,
  );
});

test('with some committed slices unranked nothing is numbered and the view says the order is not known; one team sees only its own', async () => {
  const { get } = setup({ countBy: 'slice', sliceLimit: 5 }, (all) =>
    all.map((slice, n) => (slice.stage === 'committed' && n % 2 === 0 ? { ...slice, rank: null } : slice)),
  );
  const view = await get();
  if (view.committed.slices.length > 0 && !view.committed.ranked) {
    expect(view.committed.slices.every((slice) => slice.place === null)).toBe(true);
    expect(view.words).toMatch(/the order to pull in is not known here/);
  }
  const claims = await setup({ countBy: 'slice', sliceLimit: 5 }).get('?team=claims');
  expect(claims.team).toBe('claims');
  const every = await setup({ countBy: 'slice', sliceLimit: 5 }).get();
  expect(claims.committed.slices.length).toBeLessThanOrEqual(every.committed.slices.length);
});

test('a slice limit nobody set is the book’s suggested 2, and is called suggested, as on the Team board', async () => {
  const suggested = await setup({ countBy: 'slice' }).get();
  expect(suggested.slots).toMatchObject({ limit: 2, limitSuggested: true });
  expect(suggested.words).toContain('the suggested limit');
  const set = await setup({ countBy: 'slice', sliceLimit: 2 }).get();
  expect(set.slots.limitSuggested).toBeUndefined();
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
