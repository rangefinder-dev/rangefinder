import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { makeExample, type Slice, type Stage, UpstreamResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const NOW = '2026-11-23T00:00:00.000Z';

const slice = (key: string, stage: Stage, over: Partial<Slice> = {}): Slice => ({
  key,
  title: `Slice ${key}`,
  featureKey: null,
  stage,
  intent: '',
  intentBlocks: [],
  examples: [makeExample(`${key}-E1`, 'a policy holder', 'they claim', 'it is recorded')],
  owningTeam: 'claims',
  updatedAt: '2026-11-22T00:00:00.000Z',
  blockers: [],
  url: null,
  ...over,
});

const seed = (): TrackerSeed => ({
  features: [
    { key: 'F-ASK', title: 'Asked for', url: null, stage: 'proposed' },
    { key: 'F-SEL', title: 'Selected one', url: null, stage: 'being-sliced' },
    { key: 'F-SLC', title: 'Sliced one', url: null, stage: 'sliced' },
    { key: 'F-NONE', title: 'No stage anywhere', url: null },
    { key: 'F-GO', title: 'Under way', url: null, stage: 'in-build' },
  ],
  slices: [
    slice('S-1', 'sliced', { featureKey: 'F-SLC', rank: '0|b:' }),
    slice('S-2', 'sliced', { featureKey: 'F-SLC', rank: '0|a:' }),
    slice('S-3', 'committed', { featureKey: 'F-SLC', rank: '0|c:' }),
    slice('S-4', 'being-sliced', { featureKey: 'F-SEL' }),
    slice('S-5', 'proposed', { featureKey: null }),
    slice('S-6', 'in-build', { featureKey: 'F-GO' }),
    slice('S-7', 'sliced', { featureKey: 'F-SLC', owningTeam: 'sales', title: 'The sales slice' }),
  ],
  tasks: [],
});

/** A method of the tracker that works on the tracker itself, not on the stand-in that wraps it. */
const bound = (target: InMemoryTracker, name: string | symbol): unknown => {
  const value = Reflect.get(target, name, target) as unknown;
  return typeof value === 'function' ? (value as (...given: unknown[]) => unknown).bind(target) : value;
};

function setup(
  options: {
    seed?: TrackerSeed;
    board?: Record<string, unknown>;
    tracker?: (real: InMemoryTracker) => unknown;
  } = {},
) {
  const composed = compose(loadConfig(DEMO));
  const real = new InMemoryTracker(options.seed ?? seed(), { now: () => Date.parse(NOW) });
  const calls: string[] = [];
  const tracker = (options.tracker?.(real) ??
    new Proxy(real, {
      get(target, name) {
        const value = Reflect.get(target, name, target) as unknown;
        if (typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          calls.push(String(name));
          return (value as (...given: unknown[]) => unknown).apply(target, args);
        };
      },
    })) as Deps['tracker'];
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: new InMemoryTrackerWriter(real),
    clock: { now: () => new Date(NOW) },
    config: {
      ...composed.config,
      defaultTeam: null,
      board: { ...composed.config.board, ...options.board } as Deps['config']['board'],
    },
  };
  const app = createApp(deps, quiet);
  const upstream = async (query = '') => {
    const res = await app.request(`/api/upstream${query}`);
    expect(res.status).toBe(200);
    return UpstreamResponseSchema.parse(await res.json());
  };
  return { upstream, calls };
}

test('a feature not yet sliced is a card in Proposed or Selected; one with slices in Sliced has no card, and each of its slices in Sliced is a card of its own that names it', async () => {
  const board = await setup().upstream();
  expect(board.features.map((card) => [card.key, card.stage, card.basis])).toEqual([
    ['F-ASK', 'proposed', 'feature'],
    ['F-SEL', 'being-sliced', 'feature'],
  ]);
  // A request still in Selected is on its feature's card; the others have cards of their own.
  expect(board.features.find((card) => card.key === 'F-SEL')?.slices.map((s) => s.key)).toEqual(['S-4']);
  const sliced = board.cards.filter((card) => card.stage === 'sliced');
  expect(sliced.map((card) => card.key).sort()).toEqual(['S-1', 'S-2', 'S-7']);
  for (const card of sliced) {
    expect(card.featureKey).toBe('F-SLC');
    expect(card.feature?.title).toBe('Sliced one');
  }
  // The committed slice, the request with no feature and the one in build are cards too; S-4 is on its feature's.
  const keys = board.cards.map((card) => card.key);
  expect(keys).toEqual(expect.arrayContaining(['S-3', 'S-5', 'S-6']));
  expect(keys).not.toContain('S-4');
});

test('a slice listed on a feature card keeps the controls of a slice: its stage, rank and what may be done to it', async () => {
  const board = await setup().upstream();
  const first = board.features.find((card) => card.key === 'F-SEL')?.slices[0];
  expect(first).toMatchObject({ key: 'S-4', stage: 'being-sliced', team: 'claims' });
  expect(board.cards.find((card) => card.key === 'S-2')).toMatchObject({ rank: '0|a:', team: 'claims' });
});

test('a feature the board cannot place is counted and said, and a feature past discovery is neither', async () => {
  const board = await setup().upstream();
  // F-NONE has no stage the board can read and no slice; F-GO is under way and is no business of discovery.
  expect(board.featuresNotShown).toEqual({ cut: 0, unplaced: 1 });
  expect(board.features.map((card) => card.key)).not.toContain('F-NONE');
  expect(board.problems.map((problem) => problem.code)).toContain('features_unplaced');
  expect(board.problems.find((problem) => problem.code === 'features_unplaced')?.message).toBe(
    '1 open feature is not drawn here: nothing says where it stands, or it is sliced or past Sliced, and it has no slice that could. Map the status of its ticket to a stage in tracker.statusMap (docs/jira-setup.md).',
  );
});

test('a team’s board has that team’s slices in Sliced and no other team’s title', async () => {
  const board = await setup().upstream('?team=sales');
  expect(board.cards.filter((card) => card.stage === 'sliced').map((card) => card.key)).toEqual(['S-7']);
  expect(JSON.stringify(board)).not.toContain('Slice S-1');
  // A feature nobody has sliced is on every team's board; one with slices only of another team is not.
  expect(board.features.map((card) => card.key)).toEqual(['F-ASK']);
});

test('a team’s board keeps slices with no owning team, and a feature whose slices all have none, flagged; another team’s stay out', async () => {
  const withOrphans = seed();
  withOrphans.features.push(
    { key: 'F-ORPHAN', title: 'Nobody’s feature', url: null, stage: 'proposed' },
    { key: 'F-SALES', title: 'Sales feature', url: null, stage: 'proposed' },
  );
  withOrphans.slices.push(
    slice('S-20', 'proposed', { featureKey: 'F-ORPHAN', owningTeam: null }),
    slice('S-21', 'proposed', { featureKey: null, owningTeam: null, title: 'Loose and unowned' }),
    slice('S-22', 'proposed', { featureKey: 'F-SALES', owningTeam: 'sales' }),
  );
  const board = await setup({ seed: withOrphans }).upstream('?team=claims');
  const orphan = board.features.find((card) => card.key === 'F-ORPHAN');
  expect(orphan).toMatchObject({ unowned: true, sliceCount: 1 });
  expect(board.cards.find((card) => card.key === 'S-21')).toMatchObject({ team: null });
  // Another team's slice, and a feature whose only slices are another team's, are still out.
  expect(board.cards.map((card) => card.key)).not.toContain('S-22');
  expect(board.features.map((card) => card.key)).not.toContain('F-SALES');
  expect(board.features.find((card) => card.key === 'F-ASK')?.unowned).toBe(false);
});

test('the features in Selected are counted against the limit: the book’s two until one is set, and it says which', async () => {
  const many = seed();
  many.features.push(
    { key: 'F-SEL2', title: 'Selected two', url: null, stage: 'being-sliced' },
    { key: 'F-SEL3', title: 'Selected three', url: null, stage: 'being-sliced' },
  );
  const suggested = await setup({ seed: many }).upstream();
  expect(suggested.selected).toEqual({ count: 3, limit: 2, suggested: true, state: 'over' });
  const set = await setup({ seed: many, board: { selectedLimit: 3 } }).upstream();
  expect(set.selected).toEqual({ count: 3, limit: 3, suggested: false, state: 'at' });
});

test('claimed is counted team by team with no limit and no state, whatever board.claimedLimit says: limits are on the team boards', async () => {
  const claimed = seed();
  claimed.slices.push(
    slice('S-8', 'in-review', { owningTeam: 'sales' }),
    slice('S-9', 'in-build', { owningTeam: 'sales' }),
  );
  const board = await setup({ seed: claimed, board: { claimedLimit: { claims: 1, sales: 1 } } }).upstream();
  // Two claimed for sales against a limit of one is not a breach here.
  expect(board.claimed).toEqual({
    count: 3,
    teams: [
      { team: 'claims', count: 1 },
      { team: 'sales', count: 2 },
    ],
  });
  expect(JSON.stringify(board.claimed)).not.toMatch(/limit|state|over/);
  expect(board).not.toHaveProperty('inDelivery');
  expect(board.cards.find((card) => card.key === 'S-8')?.team).toBe('sales');
});

test('a slice no team owns is never claimed: it waits in Committed and is not counted, whatever its status says', async () => {
  const loose = seed();
  loose.slices.push(
    slice('S-30', 'planning', { owningTeam: null }),
    slice('S-31', 'proved', { owningTeam: null }),
  );
  const board = await setup({ seed: loose }).upstream();
  expect(board.cards.find((card) => card.key === 'S-30')?.stage).toBe('committed');
  expect(board.cards.find((card) => card.key === 'S-31')?.stage).toBe('committed');
  expect(board.claimed.teams.some((row) => row.team === null)).toBe(false);
});

test('board.upstreamLimit is still read, and counts nothing on the board; a team page costs no more reading for it', async () => {
  const plain = setup();
  await plain.upstream('?team=sales');
  const set = setup({ board: { upstreamLimit: 1 } });
  const board = await set.upstream('?team=sales');
  expect(JSON.stringify(board.claimed)).not.toMatch(/limit|state/);
  expect(set.calls.filter((name) => name === 'listSlices')).toHaveLength(
    plain.calls.filter((name) => name === 'listSlices').length,
  );
});

test('the features are read once, however many there are', async () => {
  const { upstream, calls } = setup();
  await upstream();
  expect(calls.filter((name) => name === 'listFeatures')).toHaveLength(1);
});

test('a tracker that lists no features says so, and one that fails on them leaves the board standing and says why', async () => {
  const none = await setup({
    tracker: (real) =>
      new Proxy(real, {
        get: (target, name) => (name === 'listFeatures' ? undefined : bound(target, name)),
      }),
  }).upstream();
  expect(none.featuresRead).toBe('not-listed');
  // The slices of a feature that cannot be listed are still there, as cards of their own.
  expect(none.cards.map((card) => card.key)).toContain('S-1');
  const failing = await setup({
    tracker: (real) =>
      new Proxy(real, {
        get: (target, name) =>
          name === 'listFeatures'
            ? async () => {
                throw new Error('the tracker is down');
              }
            : bound(target, name),
      }),
  }).upstream();
  expect(failing.featuresRead).toBe('unavailable');
  expect(failing.cards.map((card) => card.key)).toContain('S-1');
  expect(failing.problems.some((problem) => /features could not be read/.test(problem.message))).toBe(true);
});

test('the sample data shows a feature in Proposed and in Selected, the slices of a sliced feature each in Sliced naming it, ranked committed slices, and two teams claiming', async () => {
  const app = createApp(compose(loadConfig(DEMO)), quiet);
  const body = UpstreamResponseSchema.parse(await (await app.request('/api/upstream')).json());
  const at = (stage: string) =>
    body.features.filter((card) => card.stage === stage).map((card) => card.title);
  expect(at('proposed')).toEqual(['Cancel a policy']);
  expect(at('being-sliced')).toEqual(['Pay monthly']);
  // The sliced feature has no card: each of its slices does, in Sliced, and says whose it is.
  expect(body.features.map((card) => card.title)).not.toContain('Add extra cover to a policy');
  const sliced = body.cards.filter((card) => card.stage === 'sliced');
  expect(sliced.map((one) => one.key)).toEqual(['ADDON-1', 'ADDON-2']);
  expect(sliced.map((one) => one.feature?.title)).toEqual([
    'Add extra cover to a policy',
    'Add extra cover to a policy',
  ]);
  // A deployed slice is there too, for the Deployed column.
  expect(body.cards.some((card) => card.stage === 'deployed')).toBe(true);
  // Committed is ranked: every slice in it has a place in the order.
  const committed = body.cards.filter((card) => card.stage === 'committed');
  expect(committed.length).toBeGreaterThan(0);
  expect(committed.every((card) => card.rank !== null)).toBe(true);
  // Two teams have something claimed.
  expect(body.claimed.teams.filter((team) => team.count > 0).map((team) => team.team)).toEqual([
    'claims',
    'sales',
  ]);
});

test('a feature with a ticket key and a stage of its own is movable; one placed by its slices, or with no key, says why not', async () => {
  const base = seed();
  base.features = [
    { key: 'RAN-5', title: 'Has a key', url: null, stage: 'proposed' },
    { key: 'NOKEY', title: 'Has no ticket key', url: null, stage: 'being-sliced' },
    // No stage of its own, and a slice in Proposed: the board places it by that slice.
    { key: 'RAN-6', title: 'Placed by its slice', url: null },
  ];
  base.slices = [slice('RAN-7', 'proposed', { featureKey: 'RAN-6' })];
  const board = await setup({ seed: base }).upstream();
  const byKey = new Map(board.features.map((card) => [card.key, card]));
  expect(byKey.get('RAN-5')?.movable).toBeUndefined();
  expect(byKey.get('NOKEY')).toMatchObject({
    movable: false,
    movableWhy: expect.stringMatching(/no ticket key/),
  });
  expect(byKey.get('RAN-6')).toMatchObject({
    basis: 'slices',
    movable: false,
    movableWhy: expect.stringMatching(/does not say where this feature stands/),
  });
});
