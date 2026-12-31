import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { BoardSummaryConfigSchema } from '@rangefinder-dev/board-summary';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import {
  type Blocker,
  BoardColumnsResponseSchema,
  type Defect,
  MAX_BOARD_DEFECTS,
  MAX_BOARD_TASKS,
  MAX_RELEASE_DEFECTS,
  MAX_RELEASE_SLICES,
  MAX_RELEASE_STAGE_DEFECTS,
  makeExample,
  ReleaseResponseSchema,
  type Slice,
  type Stage,
  type Task,
} from '@rangefinder-dev/core';
import { PortUnavailableError, type Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';
import { keepPlan } from './plan-page.js';
import { MAX_PLAN_READS } from './release-view.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const NOW = '2026-11-23T00:00:00.000Z';
const actor = { id: 'u', name: 'Ada', email: 'ada@example.com' };

const slice = (key: string, stage: Stage, over: Partial<Slice> = {}): Slice => ({
  key,
  title: `Slice ${key}`,
  featureKey: 'CLAIM',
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
const task = (key: string, sliceKey: string, stage: Stage, over: Partial<Task> = {}): Task => ({
  key,
  sliceKey,
  title: `Task ${key}`,
  stage,
  repo: 'insurer/claims-service',
  blockers: [],
  url: null,
  ...over,
});
const blocker = (key: string | null, title = 'In the way'): Blocker => ({ key, title, url: null });

/** The seed with one more slice, in release testing and three weeks untouched. */
const withReleaseTesting = (): TrackerSeed => {
  const data = seed();
  data.slices.push(slice('CLAIM-9', 'deployed', { updatedAt: '2026-11-01T00:00:00.000Z' }));
  return data;
};

const seed = (): TrackerSeed => ({
  features: [{ key: 'CLAIM', title: 'Make a claim', url: 'https://tracker.example/browse/CLAIM' }],
  slices: [
    slice('CLAIM-1', 'in-build', { url: 'https://tracker.example/browse/CLAIM-1' }),
    slice('CLAIM-2', 'in-build', { updatedAt: '2026-11-18T00:00:00.000Z', owningTeam: 'sales' }),
    slice('CLAIM-3', 'ready', { featureKey: null }),
    slice('CLAIM-4', 'backlog', { updatedAt: '2026-01-01T00:00:00.000Z' }),
    slice('CLAIM-5', 'proved'),
    slice('CLAIM-6', 'in-testing'),
    slice('CLAIM-7', 'handover', { blockers: [blocker('OPS-1', 'Test data')] }),
    slice('CLAIM-8', 'released'),
  ],
  tasks: [
    task('T-1', 'CLAIM-1', 'proved'),
    task('T-2', 'CLAIM-1', 'in-build', {
      repo: 'insurer/android-app',
      blockers: [blocker('PLAT-88', 'Signing certificate'), blocker(null, 'Flagged')],
    }),
    task('T-3', 'CLAIM-1', 'in-review', { repo: null, blockers: [blocker('PLAT-90', 'Another')] }),
    task('T-4', 'CLAIM-2', 'in-build'),
    task('T-5', 'CLAIM-5', 'proved', { repo: 'insurer/ios-app' }),
    task('T-6', 'CLAIM-5', 'proved'),
    task('T-7', 'CLAIM-6', 'in-testing'),
  ],
});

function setup(
  options: {
    seed?: TrackerSeed;
    plan?: boolean;
    boardSummary?: boolean;
    board?: Record<string, unknown>;
    defaultTeam?: string | null;
  } = {},
) {
  const base = loadConfig(DEMO);
  const composed = compose(base);
  // The tracker's own clock is the test's, so what counts as recently released never depends on the day.
  const tracker = new InMemoryTracker(options.seed ?? seed(), { now: () => Date.parse(NOW) });
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: new InMemoryTrackerWriter(tracker),
    clock: { now: () => new Date(NOW) },
    config: {
      ...composed.config,
      defaultTeam: options.defaultTeam ?? null,
      modules: {
        ...composed.config.modules,
        plan: options.plan ?? true,
        boardSummary: options.boardSummary ?? true,
      },
      // These cases are of the task view, now the optional one (`board.countBy: task`); the slice board has its own.
      board: { ...composed.config.board, countBy: 'task', ...options.board } as Deps['config']['board'],
    },
  };
  const app = createApp(deps, quiet);
  const columns = async (query = '') => {
    const res = await app.request(`/api/board/columns${query}`);
    expect(res.status).toBe(200);
    return BoardColumnsResponseSchema.parse(await res.json());
  };
  const release = async (query = '') => {
    const res = await app.request(`/api/release${query}`);
    expect(res.status).toBe(200);
    return ReleaseResponseSchema.parse(await res.json());
  };
  return { deps, app, tracker, columns, release };
}

const planFor = (sliceKey: string, example: { id: string; hash: string }, over = {}) => ({
  version: 1 as const,
  sliceKey,
  approach: 'One endpoint.',
  examples: [{ id: example.id, hash: example.hash }],
  tasks: [
    {
      id: 'T1',
      title: 'Endpoint',
      repo: 'insurer/claims-service',
      changes: 'Adds it.',
      examples: [example.id],
      mergesDark: true,
      touches: ['contract' as const],
    },
    {
      id: 'T2',
      title: 'Screen',
      repo: 'insurer/ios-app',
      changes: 'Shows it.',
      examples: [example.id],
      mergesDark: true,
      touches: ['ui' as const],
    },
  ],
  interfaces: [],
  reuses: [],
  introduces: [],
  flag: { name: 'claims.photo', description: 'Hides the photo claim' },
  openQuestions: [],
  ...over,
});

async function keep(deps: Deps, key: string, over = {}) {
  const found = await deps.tracker.getSlice(key);
  if (!found) throw new Error(`no slice ${key}`);
  const example = found.examples[0];
  if (!example) throw new Error('no example');
  await keepPlan(deps, found, planFor(key, example, over), actor);
}

/** The tracker with some of its methods replaced. Every other call goes to the real one. */
function over(real: Tracker, methods: Partial<Tracker>): Tracker {
  return {
    listSlices: (query) => real.listSlices(query),
    getSlice: (key) => real.getSlice(key),
    getFeature: (key) => real.getFeature(key),
    listTasks: (key) => real.listTasks(key),
    listTasksFor: (keys) => real.listTasksFor(keys),
    getNote: (key, marker) => real.getNote(key, marker),
    ...methods,
  };
}

// --- the column board ---

test('the column board has every stage but released and closed, in workflow order, and a card per slice in flight', async () => {
  const body = await setup().columns();
  expect(body.columns.map((c) => c.stage)).toEqual([
    'backlog',
    'proposed',
    'being-sliced',
    'sliced',
    'committed',
    'shaping',
    'specifying',
    'ready',
    'in-build',
    'in-review',
    'handover',
    'in-testing',
    'proved',
    'deployed',
  ]);
  expect(body.cards.map((c) => c.key)).toEqual([
    'CLAIM-4',
    'CLAIM-3',
    'CLAIM-1',
    'CLAIM-2',
    'CLAIM-7',
    'CLAIM-6',
    'CLAIM-5',
  ]);
  expect(body.asOf).toBe(NOW);
  expect(body.problems).toEqual([]);
});

test('a card carries its feature, its progress and where it is in the tracker, and never its intent', async () => {
  const body = await setup().columns();
  const card = body.cards.find((c) => c.key === 'CLAIM-1');
  expect(card).toMatchObject({
    title: 'Slice CLAIM-1',
    stage: 'in-build',
    url: 'https://tracker.example/browse/CLAIM-1',
    featureKey: 'CLAIM',
    feature: { key: 'CLAIM', title: 'Make a claim', url: 'https://tracker.example/browse/CLAIM' },
    progress: { total: 3, teamDone: 1 },
  });
  expect(card).not.toHaveProperty('intent');
  expect(body.cards.find((c) => c.key === 'CLAIM-3')).toMatchObject({ featureKey: null, feature: null });
});

test("a limit nobody set is the book's suggestion, and the column says so; one the team set does not", async () => {
  // The demo config sets no limits.
  const untouched = await setup().columns();
  const suggested = (body: typeof untouched) =>
    body.columns.map((c) => [c.stage, c.limit, c.limitSuggested ?? false] as const);
  expect(suggested(untouched).filter(([, limit]) => limit !== null)).toEqual([
    ['ready', 2, true],
    ['in-testing', 2, true],
  ]);
  // A column with no limit has nothing to call suggested.
  expect(suggested(untouched).filter(([, limit, said]) => limit === null && said)).toEqual([]);
  // With a limit set for ready (to a number the book once suggested) and in build, only in testing is suggested.
  const set = await setup({
    board: BoardSummaryConfigSchema.parse({ limits: { ready: 6, 'in-build': 2 } }),
  }).columns();
  expect(suggested(set).filter(([, , said]) => said)).toEqual([['in-testing', 2, true]]);
  expect(set.columns.find((c) => c.stage === 'ready')).not.toHaveProperty('limitSuggested');
});

test('a column counts what the board config counts, against its limit, and says when it is over', async () => {
  const tasks = await setup({
    board: { limits: { ready: 6, 'in-build': 1, 'in-review': 1, handover: null, 'in-testing': 3 } },
  }).columns();
  expect(tasks.countBy).toBe('task');
  const of = (stage: Stage, body = tasks) => body.columns.find((c) => c.stage === stage);
  expect(of('in-build')).toEqual({
    stage: 'in-build',
    count: 2,
    defects: 0,
    defectsNotCounted: 0,
    defectsUrgent: 0,
    limit: 1,
    state: 'over',
  });
  expect(of('in-review')).toMatchObject({ stage: 'in-review', count: 1, defects: 0, limit: 1, state: 'at' });
  expect(of('in-testing')).toMatchObject({
    stage: 'in-testing',
    count: 1,
    defects: 0,
    limit: 3,
    state: 'under',
  });
  expect(of('handover')).toMatchObject({
    stage: 'handover',
    count: 0,
    defects: 0,
    limit: null,
    state: 'under',
  });
  // Backlog and "ready for release" are not columns the team limits.
  expect(of('backlog')?.limit).toBeNull();
  expect(of('proved')).toEqual({
    stage: 'proved',
    count: 3,
    defects: 0,
    defectsNotCounted: 0,
    defectsUrgent: 0,
    limit: null,
    state: 'under',
  });

  const slices = await setup({
    board: {
      countBy: 'slice',
      limits: { ready: 6, 'in-build': 1, 'in-review': null, handover: null, 'in-testing': 3 },
    },
  }).columns();
  expect(slices.countBy).toBe('slice');
  expect(of('in-build', slices)).toEqual({
    stage: 'in-build',
    count: 2,
    defects: 0,
    defectsNotCounted: 0,
    defectsUrgent: 0,
    limit: 1,
    state: 'over',
  });
  // The slice board has the seven columns the book draws, and no In review or Handover.
  expect(slices.columns.map((column) => column.stage)).toEqual([
    'committed',
    'shaping',
    'specifying',
    'ready',
    'in-build',
    'in-testing',
    'proved',
  ]);
});

test("a card is stale by the board's own threshold, in whole days, and never in backlog or when done for the team", async () => {
  const body = await setup({ board: { staleAfterDays: 5 } }).columns();
  expect(body.staleAfterDays).toBe(5);
  const days = (key: string) => body.cards.find((c) => c.key === key)?.staleDays;
  expect(days('CLAIM-2')).toBe(5);
  expect(days('CLAIM-1')).toBeNull();
  expect(days('CLAIM-4')).toBeNull();
  const tighter = await setup({ board: { staleAfterDays: 1 } }).columns();
  expect(tighter.cards.find((c) => c.key === 'CLAIM-1')?.staleDays).toBe(1);
  expect(tighter.cards.find((c) => c.key === 'CLAIM-5')?.staleDays).toBeNull();
});

test('a slice in release testing has a card, and is never called stale', async () => {
  const body = await setup({ seed: withReleaseTesting(), board: { staleAfterDays: 1 } }).columns();
  // It is the release owner's by then: three weeks untouched there is not the team's stale work.
  expect(body.cards.at(-1)).toMatchObject({ key: 'CLAIM-9', stage: 'deployed', staleDays: null });
});

test('in release testing is a column with no limit, whatever the board counts', async () => {
  const body = await setup({ board: { countBy: 'task' } }).columns();
  expect(body.columns.find((c) => c.stage === 'deployed')).toMatchObject({ limit: null, state: 'under' });
  // The slice board hides a slice once it is deployed: it has no such column, and no limit anywhere in it.
  const sliced = await setup({ board: { countBy: 'slice' } }).columns();
  expect(sliced.columns.some((c) => c.stage === 'deployed')).toBe(false);
  for (const stage of ['committed', 'specifying', 'proved']) {
    expect(sliced.columns.find((c) => c.stage === stage)).toMatchObject({ limit: null, state: 'under' });
  }
});

test('a slice whose update time is unknown is never called stale', async () => {
  const data = seed();
  (data.slices[0] as Slice).updatedAt = null;
  const body = await setup({ seed: data, board: { staleAfterDays: 1 } }).columns();
  expect(body.cards.find((c) => c.key === 'CLAIM-1')?.staleDays).toBeNull();
});

test("blockers come from the slice and from its tasks, the slice's own first, with a count of them all", async () => {
  const body = await setup().columns();
  const own = body.cards.find((c) => c.key === 'CLAIM-7');
  expect(own?.blockers).toEqual([{ on: 'CLAIM-7', key: 'OPS-1', title: 'Test data' }]);
  expect(own?.blockerCount).toBe(1);
  const fromTasks = body.cards.find((c) => c.key === 'CLAIM-1');
  // The task nearest to done first.
  expect(fromTasks?.blockers.map((b) => [b.on, b.key])).toEqual([
    ['T-3', 'PLAT-90'],
    ['T-2', 'PLAT-88'],
    ['T-2', null],
  ]);
  expect(fromTasks?.blockerCount).toBe(3);
  expect(body.cards.find((c) => c.key === 'CLAIM-2')).toMatchObject({ blockers: [], blockerCount: 0 });
});

test('a slice with many blockers lists a few and counts the rest', async () => {
  const data = seed();
  (data.slices[0] as Slice).blockers = Array.from({ length: 20 }, (_, i) => blocker(`OPS-${i}`));
  const card = (await setup({ seed: data }).columns()).cards.find((c) => c.key === 'CLAIM-1');
  expect(card?.blockers).toHaveLength(5);
  expect(card?.blockerCount).toBe(23);
});

test('the column board is for the team asked for, the default otherwise, and refuses a name that could not be one', async () => {
  const { columns, app } = setup({ defaultTeam: 'sales' });
  expect((await columns()).cards.map((c) => c.key)).toEqual(['CLAIM-2']);
  expect((await columns('?team=claims')).cards.map((c) => c.key)).not.toContain('CLAIM-2');
  expect((await columns('?team=*')).cards).toHaveLength(7);
  // The count is of the team's work too.
  expect((await columns()).columns.find((c) => c.stage === 'in-build')?.count).toBe(1);
  const bad = await app.request('/api/board/columns?team=');
  expect(bad.status).toBe(400);
  expect(await bad.json()).toEqual({ error: 'bad_team' });
});

test('the board views are not there when the module is off', async () => {
  const { app } = setup({ boardSummary: false });
  for (const path of ['/api/board/columns', '/api/release']) {
    const res = await app.request(path);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  }
});

test('what the tracker hid or cut short is carried, once', async () => {
  const { deps } = setup();
  const problem = { code: 'too_many_slices' as const, message: 'Only the first 500 slices are shown.' };
  const real = deps.tracker;
  const tracker = over(real, {
    listSlices: async (query) => ({ ...(await real.listSlices(query)), problems: [problem] }),
    listTasksFor: async (keys: readonly string[]) => ({
      ...(await real.listTasksFor(keys)),
      problems: [problem],
    }),
  });
  const app = createApp({ ...deps, tracker }, quiet);
  const columns = BoardColumnsResponseSchema.parse(await (await app.request('/api/board/columns')).json());
  expect(columns.problems).toEqual([problem]);
  const release = ReleaseResponseSchema.parse(await (await app.request('/api/release')).json());
  expect(release.problems).toEqual([problem]);
});

test('a feature that cannot be read leaves its title blank and the board standing', async () => {
  const { deps } = setup();
  const real = deps.tracker;
  const tracker = over(real, {
    getFeature: async () => {
      throw new PortUnavailableError('tracker');
    },
  });
  const res = await createApp({ ...deps, tracker }, quiet).request('/api/board/columns');
  const body = BoardColumnsResponseSchema.parse(await res.json());
  expect(body.cards.find((c) => c.key === 'CLAIM-1')).toMatchObject({ featureKey: 'CLAIM', feature: null });
});

test('the tracker being down is said as such', async () => {
  for (const path of ['/api/board/columns', '/api/release']) {
    const { app, tracker } = setup();
    tracker.failNextCall();
    const res = await app.request(path);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'tracker_unavailable' });
  }
});

// --- the release board ---

/** The seed with slices in every column of the release board, and some outside it. */
const releaseSeed = (): TrackerSeed => {
  const data = withReleaseTesting();
  data.slices.push(
    slice('CLAIM-10', 'proved', { blockers: [blocker('OPS-1', 'Test data')] }),
    slice('CLAIM-11', 'released', { updatedAt: '2026-11-20T00:00:00.000Z' }),
    // Released, but longer ago than the board looks back.
    slice('CLAIM-12', 'released', { updatedAt: '2026-10-01T00:00:00.000Z' }),
    slice('CLAIM-13', 'released', { updatedAt: null }),
  );
  data.tasks.push(task('T-9', 'CLAIM-8', 'released'), task('T-10', 'CLAIM-9', 'deployed'));
  return data;
};

test('the release board holds its three columns and nothing else: nearest to release first, then the released, newest first', async () => {
  const body = await setup({ seed: releaseSeed() }).release();
  expect(body.slices.map((s) => [s.key, s.stage])).toEqual([
    ['CLAIM-9', 'deployed'],
    ['CLAIM-5', 'proved'],
    ['CLAIM-10', 'proved'],
    ['CLAIM-8', 'released'],
    ['CLAIM-11', 'released'],
  ]);
  expect(body.slices[1]).toMatchObject({
    title: 'Slice CLAIM-5',
    featureKey: 'CLAIM',
    feature: { title: 'Make a claim' },
    updatedAt: '2026-11-22T00:00:00.000Z',
    progress: { total: 2, teamDone: 2 },
  });
  expect(body.slices[3]).toMatchObject({ progress: { total: 1, teamDone: 1 } });
});

test("released slices are those the tracker last changed within the board's window, and the window is said", async () => {
  const body = await setup({ seed: releaseSeed() }).release();
  expect(body.released).toEqual({ withinDays: 14, notListed: 0 });
  const wide = await setup({ seed: releaseSeed(), board: { releasedWithinDays: 60 } }).release();
  expect(wide.released.withinDays).toBe(60);
  expect(wide.slices.filter((s) => s.stage === 'released').map((s) => s.key)).toEqual([
    'CLAIM-8',
    'CLAIM-11',
    'CLAIM-12',
  ]);
});

test('at most a hundred released slices are listed, the newest, and the rest are counted', async () => {
  const data = seed();
  data.tasks = [];
  data.slices = Array.from({ length: 103 }, (_, i) =>
    slice(`R-${i + 1}`, 'released', {
      updatedAt: new Date(Date.parse(NOW) - (i + 1) * 60_000).toISOString(),
    }),
  );
  const body = await setup({ seed: data }).release();
  expect(body.slices).toHaveLength(100);
  expect(body.slices[0]?.key).toBe('R-1');
  expect(body.slices.at(-1)?.key).toBe('R-100');
  expect(body.released.notListed).toBe(3);
});

test('work in testing is counted as coming next, and is not on the board', async () => {
  const body = await setup({ seed: releaseSeed() }).release();
  expect(body.comingNext).toEqual({ inTesting: 1 });
  expect(body.slices.some((s) => s.key === 'CLAIM-6' || s.key === 'CLAIM-7')).toBe(false);
});

test("a slice's tasks are grouped by repo, in repo order, those with no repo last, each with its stage", async () => {
  const data = releaseSeed();
  data.tasks.push(
    task('T-8', 'CLAIM-5', 'in-testing', { repo: null, blockers: [blocker('OPS-9', 'Waiting')] }),
  );
  const body = await setup({ seed: data }).release();
  const first = body.slices.find((s) => s.key === 'CLAIM-5');
  expect(first?.repos).toEqual([
    {
      repo: 'insurer/claims-service',
      tasks: [{ key: 'T-6', title: 'Task T-6', stage: 'proved', url: null }],
    },
    {
      repo: 'insurer/ios-app',
      tasks: [{ key: 'T-5', title: 'Task T-5', stage: 'proved', url: null }],
    },
    { repo: null, tasks: [{ key: 'T-8', title: 'Task T-8', stage: 'in-testing', url: null }] },
  ]);
  expect(first?.blockers).toEqual([{ on: 'T-8', key: 'OPS-9', title: 'Waiting' }]);
  expect(first?.blockerCount).toBe(1);
  expect(first?.progress).toEqual({ total: 3, teamDone: 2 });
  expect(body.slices.find((s) => s.key === 'CLAIM-10')?.blockerCount).toBe(1);
  expect(body.slices.find((s) => s.key === 'CLAIM-10')?.repos).toEqual([]);
});

test('a plan kept on the slice gives its flag and whether every task says it merges dark', async () => {
  const { deps, release } = setup({ seed: releaseSeed() });
  await keep(deps, 'CLAIM-5');
  await keep(deps, 'CLAIM-9', {
    flag: null,
    tasks: planFor('CLAIM-9', { id: 'CLAIM-9-E1', hash: '0'.repeat(12) }).tasks.map((t, i) => ({
      ...t,
      examples: ['CLAIM-9-E1'],
      mergesDark: i === 0,
    })),
  });
  const body = await release();
  expect(body.plans).toEqual({ read: true, notRead: 0 });
  expect(body.slices.find((s) => s.key === 'CLAIM-5')?.plan).toEqual({
    state: 'kept',
    flag: { name: 'claims.photo', description: 'Hides the photo claim' },
    tasks: 2,
    mergeDark: 2,
  });
  expect(body.slices.find((s) => s.key === 'CLAIM-9')?.plan).toEqual({
    state: 'kept',
    flag: null,
    tasks: 2,
    mergeDark: 1,
  });
  expect(body.slices.find((s) => s.key === 'CLAIM-10')?.plan).toEqual({ state: 'none' });
});

test('no plan is ever read for a released slice', async () => {
  const { deps } = setup({ seed: releaseSeed() });
  await keep(deps, 'CLAIM-8');
  const read: string[] = [];
  const real = deps.tracker;
  const tracker = over(real, {
    getNote: async (key: string, marker: string) => {
      read.push(key);
      return real.getNote(key, marker);
    },
  });
  const body = ReleaseResponseSchema.parse(
    await (await createApp({ ...deps, tracker }, quiet).request('/api/release')).json(),
  );
  expect([...new Set(read)].sort()).toEqual(['CLAIM-10', 'CLAIM-5', 'CLAIM-9']);
  expect(body.slices.filter((s) => s.stage === 'released').map((s) => s.plan)).toEqual([null, null]);
  expect(body.plans).toEqual({ read: true, notRead: 0 });
});

test('a long flag description is cut, not sent whole', async () => {
  const { deps, release } = setup();
  await keep(deps, 'CLAIM-5', { flag: { name: 'claims.photo', description: 'x'.repeat(5000) } });
  const plan = (await release()).slices[0]?.plan;
  expect(plan?.state === 'kept' && plan.flag?.description.length).toBeLessThanOrEqual(300);
});

test('a plan that cannot be read leaves that slice without flag detail and never fails the page', async () => {
  const { deps } = setup({ seed: releaseSeed() });
  await keep(deps, 'CLAIM-5');
  const real = deps.tracker;
  const tracker = over(real, {
    getNote: async (key: string, marker: string) => {
      if (key === 'CLAIM-10') throw new PortUnavailableError('tracker');
      return real.getNote(key, marker);
    },
  });
  const res = await createApp({ ...deps, tracker }, quiet).request('/api/release');
  expect(res.status).toBe(200);
  const body = ReleaseResponseSchema.parse(await res.json());
  expect(body.slices.find((s) => s.key === 'CLAIM-10')?.plan).toEqual({ state: 'unreadable' });
  expect(body.slices.find((s) => s.key === 'CLAIM-5')?.plan).toMatchObject({ state: 'kept' });
});

test('with the plan module off no plan is read at all', async () => {
  const { deps } = setup({ plan: false });
  let reads = 0;
  const real = deps.tracker;
  const tracker = over(real, {
    getNote: async (key: string, marker: string) => {
      reads += 1;
      return real.getNote(key, marker);
    },
  });
  const body = ReleaseResponseSchema.parse(
    await (await createApp({ ...deps, tracker }, quiet).request('/api/release')).json(),
  );
  expect(reads).toBe(0);
  expect(body.plans).toEqual({ read: false, notRead: 0 });
  expect(body.slices.every((s) => s.plan === null)).toBe(true);
});

test('plans are read for at most thirty slices, four at a time, nearest to release first, and the rest are said', async () => {
  const data = seed();
  data.slices = [
    ...Array.from({ length: 29 }, (_, i) => slice(`R-${i + 1}`, 'proved')),
    ...Array.from({ length: 4 }, (_, i) => slice(`T-${i + 1}`, 'deployed')),
    // Neither of these is asked about: one is not on this board, the other has gone out.
    slice('H-1', 'handover'),
    slice('X-1', 'released'),
  ];
  data.tasks = [];
  const { deps } = setup({ seed: data });
  let running = 0;
  let most = 0;
  const read: string[] = [];
  const real = deps.tracker;
  const tracker = over(real, {
    getNote: async (key: string, marker: string) => {
      read.push(key);
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return real.getNote(key, marker);
    },
  });
  const body = ReleaseResponseSchema.parse(
    await (await createApp({ ...deps, tracker }, quiet).request('/api/release')).json(),
  );
  expect(MAX_PLAN_READS).toBe(30);
  expect(read).toHaveLength(30);
  expect(read.slice(0, 5)).toEqual(['T-1', 'T-2', 'T-3', 'T-4', 'R-1']);
  expect(most).toBeLessThanOrEqual(4);
  expect(most).toBeGreaterThan(1);
  expect(body.slices).toHaveLength(34);
  expect(body.plans).toEqual({ read: true, notRead: 3 });
  expect(body.slices.filter((s) => s.plan?.state === 'not-read').map((s) => s.key)).toEqual([
    'R-27',
    'R-28',
    'R-29',
  ]);
});

test('the release board is for the team asked for', async () => {
  const data = releaseSeed();
  data.slices.push(
    slice('QUOTE-9', 'proved', { owningTeam: 'sales' }),
    slice('QUOTE-8', 'in-testing', { owningTeam: 'sales' }),
  );
  const { release, app } = setup({ seed: data, defaultTeam: 'sales' });
  const sales = await release();
  expect(sales.slices.map((s) => s.key)).toEqual(['QUOTE-9']);
  expect(sales.comingNext.inTesting).toBe(1);
  expect((await release('?team=claims')).slices.map((s) => s.key)).toEqual([
    'CLAIM-9',
    'CLAIM-5',
    'CLAIM-10',
    'CLAIM-8',
    'CLAIM-11',
  ]);
  expect((await release('?team=*')).slices).toHaveLength(6);
  expect((await app.request('/api/release?team=')).status).toBe(400);
});

test('once the tracker stops answering, the rest of the plans are not asked for', async () => {
  const data = seed();
  data.slices = Array.from({ length: 20 }, (_, i) => slice(`R-${i + 1}`, 'proved'));
  data.tasks = [];
  const { deps } = setup({ seed: data });
  let asked = 0;
  const tracker = over(deps.tracker, {
    getNote: async () => {
      asked += 1;
      throw new PortUnavailableError('tracker', new Error('timed out'));
    },
  });
  const body = ReleaseResponseSchema.parse(
    await (await createApp({ ...deps, tracker }, quiet).request('/api/release')).json(),
  );
  // The first few at once find it down; nobody else is made to wait for the same answer.
  expect(asked).toBeLessThanOrEqual(4);
  expect(body.slices.every((s) => s.plan?.state === 'unreadable')).toBe(true);
});

// --- tasks on the column board ---

test("a card lists its slice's tasks by key, each with its stage, repo, address and what blocks it", async () => {
  const data = seed();
  (data.tasks[1] as Task).url = 'https://tracker.example/browse/T-2';
  const body = await setup({ seed: data }).columns();
  const card = body.cards.find((c) => c.key === 'CLAIM-1');
  expect(card?.tasksMore).toBe(0);
  expect(card?.tasks).toEqual([
    {
      key: 'T-1',
      title: 'Task T-1',
      stage: 'proved',
      repo: 'insurer/claims-service',
      url: null,
      blockers: [],
      blockerCount: 0,
    },
    {
      key: 'T-2',
      title: 'Task T-2',
      stage: 'in-build',
      repo: 'insurer/android-app',
      url: 'https://tracker.example/browse/T-2',
      blockers: [
        { on: 'T-2', key: 'PLAT-88', title: 'Signing certificate' },
        { on: 'T-2', key: null, title: 'Flagged' },
      ],
      blockerCount: 2,
    },
    {
      key: 'T-3',
      title: 'Task T-3',
      stage: 'in-review',
      repo: null,
      url: null,
      blockers: [{ on: 'T-3', key: 'PLAT-90', title: 'Another' }],
      blockerCount: 1,
    },
  ]);
  expect(body.cards.find((c) => c.key === 'CLAIM-7')).toMatchObject({ tasks: [], tasksMore: 0 });
});

test('a slice with very many tasks lists fifty and counts the rest, and a task lists a few blockers', async () => {
  const data = seed();
  data.tasks = [
    ...Array.from({ length: 57 }, (_, i) => task(`T-${i + 100}`, 'CLAIM-1', 'in-build')),
    task('T-1', 'CLAIM-1', 'ready', { blockers: Array.from({ length: 9 }, (_, i) => blocker(`OPS-${i}`)) }),
  ];
  const card = (await setup({ seed: data }).columns()).cards.find((c) => c.key === 'CLAIM-1');
  expect(card?.tasks).toHaveLength(50);
  expect(card?.tasksMore).toBe(8);
  // Progress still counts every task, listed or not.
  expect(card?.progress.total).toBe(58);
  expect(card?.tasks[0]).toMatchObject({ key: 'T-1', blockerCount: 9 });
  expect(card?.tasks[0]?.blockers).toHaveLength(5);
});

test('listing the tasks asks the tracker for nothing more: one read of the slices and one of their tasks', async () => {
  const { deps } = setup();
  const real = deps.tracker;
  const asked: string[] = [];
  const tracker = over(real, {
    listSlices: (query) => {
      asked.push('listSlices');
      return real.listSlices(query);
    },
    listTasksFor: (keys) => {
      asked.push('listTasksFor');
      return real.listTasksFor(keys);
    },
    listTasks: (key) => {
      asked.push('listTasks');
      return real.listTasks(key);
    },
  });
  const res = await createApp({ ...deps, tracker }, quiet).request('/api/board/columns');
  expect(res.status).toBe(200);
  expect(asked).toEqual(['listSlices', 'listTasksFor']);
});

test('the whole answer lists at most two thousand tasks: slices nearest to done keep theirs, the rest are counted, and it says so', async () => {
  const data = seed();
  // 45 slices of 50 tasks each: 2,250 tasks, 250 more than the answer may list.
  const stages: Stage[] = ['proved', 'in-testing', 'in-build'];
  data.slices = Array.from({ length: 45 }, (_, i) =>
    slice(`BIG-${i + 1}`, stages[Math.floor(i / 15)] ?? 'ready'),
  );
  data.tasks = data.slices.flatMap((s) =>
    Array.from({ length: 50 }, (_, i) => task(`${s.key}-T${i + 1}`, s.key, 'in-build')),
  );
  const body = await setup({ seed: data }).columns();
  expect(MAX_BOARD_TASKS).toBe(2000);
  const listed = body.cards.reduce((sum, c) => sum + c.tasks.length, 0);
  expect(listed).toBe(2000);
  // Every task is still counted, listed or not, on its card and in the column.
  expect(body.cards.every((c) => c.tasks.length + c.tasksMore === 50 && c.progress.total === 50)).toBe(true);
  expect(body.columns.find((c) => c.stage === 'in-build')?.count).toBe(2250);
  // Nearest to done first, then by key: the last five in build, by key, go without.
  const without = body.cards.filter((c) => c.tasks.length === 0).map((c) => c.key);
  expect(without).toEqual(['BIG-41', 'BIG-42', 'BIG-43', 'BIG-44', 'BIG-45']);
  expect(body.cards.filter((c) => c.stage !== 'in-build').every((c) => c.tasks.length === 50)).toBe(true);
  expect(body.problems).toContainEqual({
    code: 'too_many_tasks',
    message:
      'Only 2,000 tasks are listed on the board, for the slices nearest to done first: 250 tasks of 5 slices are counted but not listed.',
  });
  expect(BoardColumnsResponseSchema.safeParse(body).success).toBe(true);
});

test('an answer within the bound says nothing about tasks left out', async () => {
  const body = await setup().columns();
  expect(body.problems.filter((p) => p.code === 'too_many_tasks')).toEqual([]);
});

test('the release board carries no more slices than the contract allows, and says what was cut', async () => {
  const data = seed();
  data.tasks = [];
  data.slices = [
    ...Array.from({ length: MAX_RELEASE_SLICES }, (_, i) => slice(`W-${i + 1}`, 'proved')),
    slice('T-1', 'deployed'),
    slice('R-1', 'released'),
  ];
  const body = await setup({ seed: data, plan: false }).release();
  expect(body.slices).toHaveLength(MAX_RELEASE_SLICES);
  // Nearest to release first, and what went out is kept: the proved give way, from the end.
  expect(body.slices[0]?.key).toBe('T-1');
  expect(body.slices.at(-1)?.key).toBe('R-1');
  expect(body.slices.some((s) => s.key === `W-${MAX_RELEASE_SLICES}`)).toBe(false);
  expect(body.problems).toContainEqual({
    code: 'too_many_slices',
    message:
      'Only 5,100 slices are listed on the release board, those nearest to release first: 2 more that are proved or deployed are not shown.',
  });
  const slices = Array.from({ length: MAX_RELEASE_SLICES + 1 }, () => body.slices[0]);
  expect(ReleaseResponseSchema.safeParse({ ...body, slices }).success).toBe(false);
});

// --- defects on the column board ---

const defect = (key: string, stage: Stage, over: Partial<Defect> = {}): Defect => ({
  key,
  title: `Defect ${key}`,
  stage,
  url: null,
  priority: 'Medium',
  urgent: false,
  owningTeam: 'claims',
  updatedAt: '2026-11-22T00:00:00.000Z',
  blockers: [],
  featureKey: null,
  ...over,
});
const withDefects = (...defects: Defect[]): TrackerSeed => ({ ...seed(), defects });
const countsOf = (body: Awaited<ReturnType<ReturnType<typeof setup>['columns']>>) =>
  Object.fromEntries(body.columns.map((c) => [c.stage, [c.count, c.defects]]));

test('a tracker that reads no defects gives the board none, and a seed without any gives none', async () => {
  expect((await setup().columns()).defects).toEqual([]);
  const { deps, columns } = setup();
  deps.tracker = over(deps.tracker, {});
  const body = await createApp(deps, quiet).request('/api/board/columns');
  expect(BoardColumnsResponseSchema.parse(await body.json()).defects).toEqual([]);
  expect((await columns()).columns.every((c) => c.defects === 0)).toBe(true);
});

test('a defect is carried with its priority, urgency, team, feature and address', async () => {
  const body = await setup({
    seed: withDefects(
      defect('CLAIM-70', 'in-build', {
        priority: 'Highest',
        urgent: true,
        featureKey: 'CLAIM',
        url: 'https://tracker.example/browse/CLAIM-70',
      }),
    ),
  }).columns();
  expect(body.defects).toEqual([
    {
      key: 'CLAIM-70',
      title: 'Defect CLAIM-70',
      stage: 'in-build',
      url: 'https://tracker.example/browse/CLAIM-70',
      priority: 'Highest',
      urgent: true,
      owningTeam: 'claims',
      featureKey: 'CLAIM',
      blockers: [],
      blockerCount: 0,
      staleDays: null,
    },
  ]);
});

test('defects come urgent first, then the most recently updated, then by key', async () => {
  const body = await setup({
    seed: withDefects(
      defect('CLAIM-73', 'ready', { updatedAt: '2026-11-20T00:00:00.000Z' }),
      defect('CLAIM-72', 'ready'),
      defect('CLAIM-71', 'ready', { updatedAt: null }),
      defect('CLAIM-74', 'backlog', { urgent: true, updatedAt: '2026-11-01T00:00:00.000Z' }),
      defect('CLAIM-70', 'ready'),
    ),
  }).columns();
  expect(body.defects.map((d) => d.key)).toEqual([
    'CLAIM-74',
    'CLAIM-70',
    'CLAIM-72',
    'CLAIM-73',
    'CLAIM-71',
  ]);
});

test('a defect is stale by the same rule as a slice, and lists a few blockers and counts them all', async () => {
  const blockers = Array.from({ length: 7 }, (_, i) => blocker(`OPS-${i}`));
  const body = await setup({
    seed: withDefects(
      defect('CLAIM-70', 'in-build', { updatedAt: '2026-11-18T00:00:00.000Z', blockers }),
      defect('CLAIM-71', 'in-build', { updatedAt: '2026-11-21T00:00:00.000Z' }),
      defect('CLAIM-72', 'backlog', { updatedAt: '2026-01-01T00:00:00.000Z' }),
      defect('CLAIM-73', 'proved', { updatedAt: '2026-01-01T00:00:00.000Z' }),
      defect('CLAIM-74', 'ready', { updatedAt: null }),
    ),
    board: { staleAfterDays: 3 },
  }).columns();
  const by = Object.fromEntries(body.defects.map((d) => [d.key, d]));
  expect(Object.fromEntries(body.defects.map((d) => [d.key, d.staleDays]))).toEqual({
    'CLAIM-70': 5,
    'CLAIM-71': null,
    'CLAIM-72': null,
    'CLAIM-73': null,
    'CLAIM-74': null,
  });
  expect(by['CLAIM-70']?.blockerCount).toBe(7);
  expect(by['CLAIM-70']?.blockers).toHaveLength(5);
  expect(by['CLAIM-70']?.blockers[0]).toEqual({ on: 'CLAIM-70', key: 'OPS-0', title: 'In the way' });
});

test('a defect past ready for release is not on the Team board, and is not counted', async () => {
  const without = countsOf(await setup().columns());
  const body = await setup({
    seed: withDefects(defect('CLAIM-70', 'deployed'), defect('CLAIM-71', 'released')),
  }).columns();
  expect(body.defects).toEqual([]);
  expect(countsOf(body)).toEqual(without);
  // It is on the Release board, and the answer says how many there are: a defect must never just vanish.
  expect(body.defectsPastBoard).toBe(1);
  expect((await setup().columns()).defectsPastBoard).toBe(0);
});

test('a column counts its defects once each, with the tasks or the slices the limit counts, and says how many are defects', async () => {
  const defects = [
    defect('CLAIM-70', 'in-build'),
    defect('CLAIM-71', 'in-build'),
    defect('CLAIM-72', 'ready'),
  ];
  for (const countBy of ['task', 'slice'] as const) {
    const board = { countBy, limits: { 'in-build': 4 } };
    const plain = countsOf(await setup({ board }).columns());
    const body = await setup({ seed: withDefects(...defects), board }).columns();
    const counted = countsOf(body);
    expect(counted['in-build']).toEqual([(plain['in-build']?.[0] ?? 0) + 2, 2]);
    if (countBy === 'task') {
      expect(counted.ready).toEqual([(plain.ready?.[0] ?? 0) + 1, 1]);
      expect(counted.handover).toEqual(plain.handover);
      const inBuild = body.columns.find((c) => c.stage === 'in-build');
      // Two tasks in build, and two defects: at a limit of four.
      expect(inBuild).toMatchObject({ count: 4, defects: 2, limit: 4, state: 'at' });
    } else {
      // A defect to do or ready is in Specifying on the slice board, and Planning is left as it was.
      expect(counted.ready).toEqual(plain.ready);
      expect(counted.specifying).toEqual([(plain.specifying?.[0] ?? 0) + 1, 1]);
    }
  }
});

test('for a team, the board has that team’s defects and those no team owns; for every team, all of them', async () => {
  const seeded = withDefects(
    defect('CLAIM-70', 'ready'),
    defect('CLAIM-71', 'ready', { owningTeam: 'sales' }),
    defect('CLAIM-72', 'ready', { owningTeam: null }),
  );
  const { columns } = setup({ seed: seeded });
  expect((await columns('?team=claims')).defects.map((d) => d.key)).toEqual(['CLAIM-70', 'CLAIM-72']);
  expect((await columns()).defects.map((d) => d.key)).toEqual(['CLAIM-70', 'CLAIM-71', 'CLAIM-72']);
  const chosen = setup({ seed: seeded, defaultTeam: 'sales' });
  expect((await chosen.columns()).defects.map((d) => d.key)).toEqual(['CLAIM-71', 'CLAIM-72']);
});

test('with a team chosen, a defect with no team is shown and not counted against that team’s limits; with all teams it counts', async () => {
  const seeded = withDefects(
    defect('CLAIM-70', 'ready'),
    defect('CLAIM-71', 'ready', { owningTeam: 'sales' }),
    defect('CLAIM-72', 'ready', { owningTeam: null }),
    defect('CLAIM-73', 'ready', { owningTeam: null }),
  );
  const { columns } = setup({ seed: seeded });
  const ready = (body: Awaited<ReturnType<typeof columns>>) => body.columns.find((c) => c.stage === 'ready');
  const plain = ready(await setup().columns('?team=claims'))?.count ?? 0;
  const mine = await columns('?team=claims');
  expect(mine.defects.map((d) => d.key)).toEqual(['CLAIM-70', 'CLAIM-72', 'CLAIM-73']);
  expect(ready(mine)).toMatchObject({ count: plain + 1, defects: 1, defectsNotCounted: 2 });
  const all = await columns();
  const plainAll = ready(await setup().columns())?.count ?? 0;
  expect(ready(all)).toMatchObject({ count: plainAll + 4, defects: 4, defectsNotCounted: 0 });
  expect(mine.teamsKnown).toBe(true);
});

test('where the tracker knows no teams, the answer says so and every defect counts', async () => {
  const { deps } = setup({ seed: withDefects(defect('CLAIM-72', 'ready', { owningTeam: null })) });
  const real = deps.tracker;
  deps.tracker = over(real, {
    listDefects: async (query) => ({
      ...((await real.listDefects?.(query)) ?? { defects: [], problems: [] }),
      teamsKnown: false,
    }),
  });
  const res = await createApp(deps, quiet).request('/api/board/columns?team=claims');
  const body = BoardColumnsResponseSchema.parse(await res.json());
  expect(body.teamsKnown).toBe(false);
  expect(body.columns.find((c) => c.stage === 'ready')).toMatchObject({ defects: 1, defectsNotCounted: 0 });
});

test('defects are read beside the slices, not after them', async () => {
  const { deps } = setup({ seed: withDefects(defect('CLAIM-70', 'ready')) });
  const real = deps.tracker;
  let asked: () => void = () => undefined;
  const defectsAsked = new Promise<void>((resolve) => {
    asked = resolve;
  });
  deps.tracker = over(real, {
    // The slices do not answer until the defects have been asked for: read one after the other,
    // this would never finish.
    listSlices: async (query) => {
      await defectsAsked;
      return real.listSlices(query);
    },
    listDefects: async (query) => {
      asked();
      return (await real.listDefects?.(query)) ?? { defects: [], problems: [] };
    },
  });
  const app = createApp(deps, quiet);
  for (const path of ['/api/board/columns', '/api/board']) {
    const res = await Promise.race([
      app.request(path),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
    ]);
    expect(res?.status).toBe(200);
  }
});

test('counts every defect the tracker says there is, when its list does not name them all', async () => {
  const { deps } = setup({ seed: withDefects(defect('CLAIM-70', 'ready')) });
  const real = deps.tracker;
  const cut = {
    code: 'too_many_defects' as const,
    cut: 'listed' as const,
    count: 6,
    message:
      'Only 200 of the 206 defects are listed: the most recently updated. The 6 not listed are still counted.',
  };
  deps.tracker = over(real, {
    listDefects: async (query) => ({
      defects: ((await real.listDefects?.(query)) ?? { defects: [] }).defects,
      problems: [cut],
      tally: {
        byStage: [
          { stage: 'ready', count: 5, urgent: 1, noTeam: 2 },
          { stage: 'in-build', count: 2, urgent: 0, noTeam: 0 },
        ],
        pastBoard: 3,
      },
    }),
  });
  const plain = countsOf(await setup().columns());
  const res = await createApp(deps, quiet).request('/api/board/columns');
  const body = BoardColumnsResponseSchema.parse(await res.json());
  expect(countsOf(body).ready).toEqual([(plain.ready?.[0] ?? 0) + 5, 5]);
  expect(countsOf(body)['in-build']).toEqual([(plain['in-build']?.[0] ?? 0) + 2, 2]);
  expect(body.defectsPastBoard).toBe(3);
  expect(body.defects.map((d) => d.key)).toEqual(['CLAIM-70']);
  expect(body.problems).toEqual([cut]);
  // How many are urgent is of every defect at the stage, not of the one card listed.
  expect(body.columns.find((c) => c.stage === 'ready')?.defectsUrgent).toBe(1);
  // A cut of the Team board's list is nothing the Release board says.
  const release = ReleaseResponseSchema.parse(
    await (await createApp(deps, quiet).request('/api/release')).json(),
  );
  expect(release.problems.map((p) => p.message).join(' ')).not.toMatch(/206|Team board/);
  // For one team, the two with no team are shown elsewhere in the tally and are not counted.
  const mine = BoardColumnsResponseSchema.parse(
    await (await createApp(deps, quiet).request('/api/board/columns?team=claims')).json(),
  );
  expect(mine.columns.find((c) => c.stage === 'ready')).toMatchObject({ defects: 3, defectsNotCounted: 2 });
});

test('what the tracker says about its defects is passed on, once, with the other problems', async () => {
  const { deps } = setup({ seed: withDefects(defect('CLAIM-70', 'ready')) });
  const hidden = {
    code: 'unmapped_status' as const,
    message: '2 defects are hidden: the Jira status "Triage" is not mapped to a stage.',
    status: 'Triage',
    count: 2,
    of: 'defect' as const,
  };
  const real = deps.tracker;
  deps.tracker = over(real, {
    listDefects: async (query) => {
      const list = await (real.listDefects?.(query) ?? Promise.reject(new Error('no defects')));
      return { defects: list.defects, problems: [hidden, hidden] };
    },
  });
  const res = await createApp(deps, quiet).request('/api/board/columns');
  const body = BoardColumnsResponseSchema.parse(await res.json());
  expect(body.problems).toEqual([hidden]);
  expect(body.defects.map((d) => d.key)).toEqual(['CLAIM-70']);
});

test('defects that cannot be read leave the board standing; the page gets a fixed sentence and the cause goes to the log', async () => {
  const { deps } = setup();
  const cause =
    "The issue type in tracker.defects.issueType is the likely cause: Jira answered 400: The value 'Bug <script>' does not exist for the field 'issuetype'.";
  const failure = new PortUnavailableError('tracker', new Error(cause));
  deps.tracker = over(deps.tracker, {
    listDefects: async () => {
      throw failure;
    },
  });
  const logged: unknown[] = [];
  const app = createApp(deps, { logError: (error) => logged.push(error) });
  for (const path of ['/api/board/columns', '/api/board']) {
    logged.length = 0;
    const res = await app.request(path);
    expect(res.status).toBe(200);
    const text = await res.text();
    // Nothing of what Jira said reaches the page: not its words, and not ours around them.
    expect(text).not.toMatch(/Jira answered|issuetype|script|likely cause/);
    const body = JSON.parse(text) as { problems: unknown[] };
    expect(body.problems).toEqual([
      {
        code: 'defects_unavailable',
        message: 'The defects could not be read, so none are shown. Run `rangefinder check` for the cause.',
      },
    ]);
    expect(logged).toEqual([failure]);
  }
  const body = BoardColumnsResponseSchema.parse(await (await app.request('/api/board/columns')).json());
  expect(body.cards.length).toBeGreaterThan(0);
  expect(body.defects).toEqual([]);
});

test('a fault in reading defects that is not the tracker being unavailable is still a fault', async () => {
  const { deps } = setup();
  deps.tracker = over(deps.tracker, {
    listDefects: async () => {
      throw new TypeError('a bug');
    },
  });
  expect((await createApp(deps, quiet).request('/api/board/columns')).status).toBe(500);
});

test('the board lists at most two hundred defects, urgent first, counts them all, and says what it left out', async () => {
  const many = Array.from({ length: MAX_BOARD_DEFECTS + 3 }, (_, i) =>
    defect(`CLAIM-${1000 + i}`, 'ready', { urgent: i >= MAX_BOARD_DEFECTS }),
  );
  const plain = countsOf(await setup().columns());
  const body = await setup({ seed: withDefects(...many) }).columns();
  expect(body.defects).toHaveLength(MAX_BOARD_DEFECTS);
  expect(body.defects.slice(0, 3).map((d) => d.key)).toEqual(['CLAIM-1200', 'CLAIM-1201', 'CLAIM-1202']);
  expect(countsOf(body).ready).toEqual([(plain.ready?.[0] ?? 0) + 203, 203]);
  expect(body.problems).toEqual([
    {
      code: 'too_many_defects',
      cut: 'listed',
      count: 3,
      message:
        'Only 200 of the 203 defects are listed on the Team board, urgent ones first and then the most recently updated: the other 3 are counted but not listed.',
    },
  ]);
});

test('the upstream board and the list of slices never ask for defects; each board that shows them asks once', async () => {
  const { deps } = setup({ seed: withDefects(defect('CLAIM-70', 'ready')) });
  let asked = 0;
  const real = deps.tracker;
  deps.tracker = over(real, {
    listDefects: async (query) => {
      asked += 1;
      return (await real.listDefects?.(query)) ?? { defects: [], problems: [] };
    },
  });
  const app = createApp(deps, quiet);
  for (const path of ['/api/upstream', '/api/slices']) {
    expect((await app.request(path)).status).toBe(200);
  }
  expect(asked).toBe(0);
  // The Team board, the morning summary of it and the Release board each ask once.
  expect((await app.request('/api/board/columns')).status).toBe(200);
  expect(asked).toBe(1);
  expect((await app.request('/api/board')).status).toBe(200);
  expect(asked).toBe(2);
  expect((await app.request('/api/release')).status).toBe(200);
  expect(asked).toBe(3);
});

// --- defects on the release board ---

test('the release board carries the defects at Proved and in release testing, and no other', async () => {
  const { release } = setup({
    seed: withDefects(
      defect('CLAIM-70', 'in-testing'),
      defect('CLAIM-71', 'proved', {
        url: 'https://tracker.example/browse/CLAIM-71',
        priority: 'Highest',
        urgent: true,
        owningTeam: null,
        featureKey: 'CLAIM',
        blockers: Array.from({ length: 7 }, (_, i) => blocker(`OPS-${i}`)),
      }),
      defect('CLAIM-72', 'deployed', { updatedAt: null, priority: null }),
      // Released defects are not shown: there is no Released column for defects.
      defect('CLAIM-73', 'released'),
      defect('CLAIM-74', 'closed'),
    ),
  });
  const body = await release();
  expect(body.defects.map((d) => [d.key, d.stage])).toEqual([
    ['CLAIM-71', 'proved'],
    ['CLAIM-72', 'deployed'],
  ]);
  expect(body.defects[0]).toEqual({
    key: 'CLAIM-71',
    title: 'Defect CLAIM-71',
    stage: 'proved',
    url: 'https://tracker.example/browse/CLAIM-71',
    priority: 'Highest',
    urgent: true,
    owningTeam: null,
    featureKey: 'CLAIM',
    blockers: Array.from({ length: 5 }, (_, i) => ({ on: 'CLAIM-71', key: `OPS-${i}`, title: 'In the way' })),
    blockerCount: 7,
    updatedAt: '2026-11-22T00:00:00.000Z',
  });
  expect(body.defects[1]).toMatchObject({ priority: null, updatedAt: null, blockerCount: 0 });
  expect(body.defectCounts.proved.count).toBe(1);
  expect(body.defectCounts.deployed.count).toBe(1);
  expect(body.teamsKnown).toBe(true);
  expect(body.problems).toEqual([]);
  // A defect at ready for release is on both boards, as a slice there is.
  const team = await setup({ seed: withDefects(defect('CLAIM-71', 'proved')) }).columns();
  expect(team.defects.map((d) => d.key)).toEqual(['CLAIM-71']);
});

test('the release board’s defects come urgent first, then the most recently updated, then by key', async () => {
  const { release } = setup({
    seed: withDefects(
      defect('CLAIM-70', 'proved', { updatedAt: '2026-11-20T00:00:00.000Z' }),
      defect('CLAIM-71', 'deployed', { updatedAt: '2026-11-21T00:00:00.000Z' }),
      defect('CLAIM-72', 'deployed', { updatedAt: '2026-11-21T00:00:00.000Z' }),
      defect('CLAIM-73', 'deployed', { urgent: true, updatedAt: '2026-11-01T00:00:00.000Z' }),
    ),
  });
  expect((await release()).defects.map((d) => d.key)).toEqual([
    'CLAIM-73',
    'CLAIM-71',
    'CLAIM-72',
    'CLAIM-70',
  ]);
});

test('a tracker that reads no defects gives the release board none and is asked nothing; one with none gives none', async () => {
  expect((await setup().release()).defects).toEqual([]);
  const { deps } = setup();
  deps.tracker = over(deps.tracker, {});
  const res = await createApp(deps, quiet).request('/api/release');
  const body = ReleaseResponseSchema.parse(await res.json());
  expect(body.defects).toEqual([]);
  expect(body.defectCounts).toEqual({
    proved: { count: 0, urgent: 0 },
    deployed: { count: 0, urgent: 0 },
  });
  expect(body.problems).toEqual([]);
});

test('for a team, the release board has that team’s defects and those no team owns; for every team, all of them', async () => {
  const { release } = setup({
    seed: withDefects(
      defect('CLAIM-70', 'deployed'),
      defect('CLAIM-71', 'deployed', { owningTeam: 'sales' }),
      defect('CLAIM-72', 'proved', { owningTeam: null }),
    ),
  });
  const keys = async (query: string) => (await release(query)).defects.map((d) => d.key).sort();
  expect(await keys('?team=claims')).toEqual(['CLAIM-70', 'CLAIM-72']);
  expect(await keys('?team=sales')).toEqual(['CLAIM-71', 'CLAIM-72']);
  expect(await keys('?team=*')).toEqual(['CLAIM-70', 'CLAIM-71', 'CLAIM-72']);
});

test('the release board reads its defects beside the slices, not after them', async () => {
  const { deps } = setup({ seed: withDefects(defect('CLAIM-70', 'deployed')) });
  const real = deps.tracker;
  let asked: () => void = () => undefined;
  const defectsAsked = new Promise<void>((resolve) => {
    asked = resolve;
  });
  deps.tracker = over(real, {
    // The slices do not answer until the defects have been asked for: read one after the other,
    // this would never finish.
    listSlices: async (query) => {
      await defectsAsked;
      return real.listSlices(query);
    },
    listDefects: async (query) => {
      asked();
      return (await real.listDefects?.(query)) ?? { defects: [], problems: [] };
    },
  });
  const res = await Promise.race([
    createApp(deps, quiet).request('/api/release'),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
  ]);
  expect(res?.status).toBe(200);
});

test('each view is given its own problems with the defects: no board shows the other board’s cut', async () => {
  const { deps } = setup({
    seed: withDefects(
      defect('CLAIM-70', 'deployed'),
      defect('CLAIM-71', 'proved'),
      defect('CLAIM-72', 'in-build'),
    ),
  });
  const real = deps.tracker;
  const teamCut = {
    code: 'too_many_defects' as const,
    cut: 'listed' as const,
    count: 5,
    message:
      'Only 200 of the 205 defects on the Team board are listed: the urgent ones first, then the most recently updated. The 5 not listed are still counted.',
  };
  const releaseCut = {
    code: 'too_many_defects' as const,
    cut: 'release-listed' as const,
    count: 3,
    message:
      'Only 200 of the 203 defects at Deployed are listed on the Release board, the urgent ones first and then the most recently updated. The 3 not listed are still counted.',
  };
  const hidden = {
    code: 'unmapped_status' as const,
    message: '2 defects are hidden: the Jira status "Triage" is not mapped to a stage.',
    status: 'Triage',
    count: 2,
    of: 'defect' as const,
  };
  deps.tracker = over(real, {
    listDefects: async (query) => ({
      defects: ((await real.listDefects?.(query)) ?? { defects: [] }).defects,
      problems: [hidden, teamCut, releaseCut, hidden],
      tally: {
        byStage: [
          { stage: 'in-build', count: 5, urgent: 1, noTeam: 2 },
          { stage: 'proved', count: 2, urgent: 1, noTeam: 0 },
        ],
        pastBoard: 4,
        pastBoardUrgent: 2,
      },
      teamsKnown: false,
    }),
  });
  const app = createApp(deps, quiet);
  const release = ReleaseResponseSchema.parse(await (await app.request('/api/release')).json());
  expect(release.defects.map((d) => d.key)).toEqual(['CLAIM-70', 'CLAIM-71']);
  // Every defect at the stage and how many are urgent, though only one card of each is listed and neither is urgent.
  expect(release.defectCounts).toEqual({
    proved: { count: 2, urgent: 1 },
    deployed: { count: 4, urgent: 2 },
  });
  expect(release.teamsKnown).toBe(false);
  // What concerns both boards, once; then this board's own cut, in the numbers this page shows.
  expect(release.problems).toEqual([
    hidden,
    {
      code: 'too_many_defects',
      cut: 'release-listed',
      count: 1,
      message:
        'Only 1 of the 2 defects at Proved is listed on the Release board, urgent ones first and then the most recently updated: the other 1 is counted but not listed.',
    },
    {
      code: 'too_many_defects',
      cut: 'release-listed',
      count: 3,
      message:
        'Only 1 of the 4 defects at Deployed is listed on the Release board, urgent ones first and then the most recently updated: the other 3 are counted but not listed.',
    },
  ]);
  expect(JSON.stringify(release.problems)).not.toContain('Team board');

  const columns = BoardColumnsResponseSchema.parse(await (await app.request('/api/board/columns')).json());
  expect(columns.problems).toEqual([hidden, teamCut]);
  expect(JSON.stringify(columns.problems)).not.toMatch(/release testing|Release board/);
  const summary = await walk(app);
  expect(summary.problems).toEqual([hidden, teamCut]);
  expect(JSON.stringify(summary.problems)).not.toMatch(/release testing|Release board/);
});

test('defects that cannot be read leave the release board standing; the page gets the fixed sentence and the cause goes to the log', async () => {
  const { deps } = setup({ seed: releaseSeed() });
  const failure = new PortUnavailableError(
    'tracker',
    new Error("Jira answered 400: The value 'Bug <script>' does not exist for the field 'issuetype'."),
  );
  deps.tracker = over(deps.tracker, {
    listDefects: async () => {
      throw failure;
    },
  });
  const logged: unknown[] = [];
  const res = await createApp(deps, { logError: (error) => logged.push(error) }).request('/api/release');
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text).not.toMatch(/Jira answered|issuetype|script/);
  const body = ReleaseResponseSchema.parse(JSON.parse(text));
  expect(body.slices.length).toBeGreaterThan(0);
  expect(body.defects).toEqual([]);
  expect(body.problems).toEqual([
    {
      code: 'defects_unavailable',
      message: 'The defects could not be read, so none are shown. Run `rangefinder check` for the cause.',
    },
  ]);
  expect(logged).toEqual([failure]);
});

test('a fault in reading the release board’s defects that is not the tracker being unavailable is still a fault', async () => {
  const { deps } = setup();
  deps.tracker = over(deps.tracker, {
    listDefects: async () => {
      throw new TypeError('a bug');
    },
  });
  expect((await createApp(deps, quiet).request('/api/release')).status).toBe(500);
});

test('the release board lists at most two hundred defects of each stage, urgent first, counts them all, and says what it left out', async () => {
  // More ready for release than one stage holds, and the urgent ones the last by key: they must
  // not squeeze out those in release testing, which have room of their own.
  const ready = Array.from({ length: MAX_RELEASE_STAGE_DEFECTS + 3 }, (_, i) =>
    defect(`CLAIM-${1000 + i}`, 'proved', { urgent: i >= MAX_RELEASE_STAGE_DEFECTS }),
  );
  const testing = Array.from({ length: MAX_RELEASE_STAGE_DEFECTS + 1 }, (_, i) =>
    defect(`CLAIM-${3000 + i}`, 'deployed', { urgent: i === MAX_RELEASE_STAGE_DEFECTS }),
  );
  const body = await setup({ seed: withDefects(...ready, ...testing) }).release();
  const at = (stage: string) => body.defects.filter((d) => d.stage === stage).map((d) => d.key);
  expect(at('proved')).toHaveLength(MAX_RELEASE_STAGE_DEFECTS);
  expect(at('proved').slice(0, 3)).toEqual(['CLAIM-1200', 'CLAIM-1201', 'CLAIM-1202']);
  expect(at('deployed')).toHaveLength(MAX_RELEASE_STAGE_DEFECTS);
  expect(at('deployed')[0]).toBe('CLAIM-3200');
  expect(body.defects).toHaveLength(MAX_RELEASE_DEFECTS);
  expect(body.defectCounts).toEqual({
    proved: { count: 203, urgent: 3 },
    deployed: { count: 201, urgent: 1 },
  });
  // Each stage's cut in its own words, made from the counts this page shows.
  expect(body.problems).toEqual([
    {
      code: 'too_many_defects',
      cut: 'release-listed',
      count: 3,
      message:
        'Only 200 of the 203 defects at Proved are listed on the Release board, urgent ones first and then the most recently updated: the other 3 are counted but not listed.',
    },
    {
      code: 'too_many_defects',
      cut: 'release-listed',
      count: 1,
      message:
        'Only 200 of the 201 defects at Deployed are listed on the Release board, urgent ones first and then the most recently updated: the other 1 is counted but not listed.',
    },
  ]);
  const tooMany = Array.from({ length: MAX_RELEASE_DEFECTS + 1 }, () => body.defects[0]);
  expect(ReleaseResponseSchema.safeParse({ ...body, defects: tooMany }).success).toBe(false);
});

test('a stage whose defects are counted and none listed says so of the Release board, and never nothing', async () => {
  const { deps } = setup({ seed: withDefects() });
  const real = deps.tracker;
  deps.tracker = over(real, {
    listDefects: async () => ({
      defects: [],
      problems: [],
      tally: { byStage: [{ stage: 'proved', count: 3, urgent: 2, noTeam: 0 }], pastBoard: 0 },
    }),
  });
  const body = ReleaseResponseSchema.parse(
    await (await createApp(deps, quiet).request('/api/release')).json(),
  );
  expect(body.defects).toEqual([]);
  expect(body.defectCounts.proved).toEqual({ count: 3, urgent: 2 });
  expect(body.problems).toEqual([
    {
      code: 'too_many_defects',
      cut: 'release-listed',
      count: 3,
      message:
        'None of the 3 defects at Proved is listed on the Release board: they are counted but not listed.',
    },
  ]);
});

// --- the morning summary agrees with the Team board ---

const walk = async (app: ReturnType<typeof createApp>, query = '') => {
  const res = await app.request(`/api/board${query}`);
  expect(res.status).toBe(200);
  return BoardResponseSchema.parse(await res.json());
};

test('the morning summary counts each column exactly as the Team board does, for every team and for one, by task and by slice', async () => {
  const seeded = withDefects(
    defect('CLAIM-70', 'in-build', { urgent: true }),
    defect('CLAIM-71', 'in-build', { owningTeam: 'sales' }),
    defect('CLAIM-72', 'in-build', { owningTeam: null }),
    defect('CLAIM-73', 'ready', { owningTeam: null }),
    defect('CLAIM-74', 'in-testing'),
    defect('CLAIM-75', 'backlog', { urgent: true }),
    defect('CLAIM-76', 'deployed'),
  );
  for (const countBy of ['task', 'slice'] as const) {
    for (const query of ['', '?team=claims', '?team=sales']) {
      const { app, columns } = setup({
        seed: seeded,
        board: { countBy, limits: { ready: 6, 'in-build': 3, 'in-testing': 3 } },
      });
      const board = await columns(query);
      const summary = (await walk(app, query)).summary;
      expect(summary.columns.length).toBe(countBy === 'task' ? 5 : 3);
      for (const column of summary.columns) {
        const onBoard = board.columns.find((c) => c.stage === column.stage);
        expect([
          column.stage,
          column.count,
          column.defects ?? 0,
          column.defectsNotCounted ?? 0,
          column.state,
        ]).toEqual([
          onBoard?.stage,
          onBoard?.count,
          onBoard?.defects,
          onBoard?.defectsNotCounted,
          onBoard?.state,
        ]);
      }
      expect(summary.startNothingNew).toBe(board.columns.some((c) => c.state !== 'under'));
    }
  }
});

test('the morning summary lists blocked and stale defects, and names an urgent one first', async () => {
  const { app } = setup({
    seed: withDefects(
      defect('CLAIM-70', 'in-build', { urgent: true, blockers: [blocker('OPS-9', 'Test data')] }),
      defect('CLAIM-71', 'in-review', { updatedAt: '2026-11-01T00:00:00.000Z' }),
    ),
  });
  const { summary } = await walk(app);
  expect(summary.blocked[0]).toMatchObject({ key: 'CLAIM-70', defect: { urgent: true, url: null } });
  expect(summary.stuck.find((s) => s.key === 'CLAIM-71')?.defect).toEqual({ urgent: false, url: null });
  expect(summary.headline).toMatch(/^Urgent defect CLAIM-70 \(in build\) is blocked by OPS-9/);
});

test('with no defects in the tracker, the morning summary is exactly what it is from a tracker that reads none', async () => {
  const withNone = setup({ seed: { ...seed(), defects: [] } });
  const reading = await walk(withNone.app);
  const { deps } = setup();
  const { listDefects: _none, ...rest } = over(deps.tracker, {});
  deps.tracker = rest;
  const never = await walk(createApp(deps, quiet));
  // The symptoms list has a row for defects with no team: "none now" where defects are read and
  // there are none, and n/a where the tracker reads none. The summary itself is the same.
  type Walked = typeof reading & { symptoms?: { rows: { id: string; state: string }[] } };
  const { symptoms: ofNone, ...summaryOfNone } = reading as Walked;
  const { symptoms: ofNever, ...summaryOfNever } = never as Walked;
  expect(JSON.stringify(summaryOfNone)).toBe(JSON.stringify(summaryOfNever));
  expect(ofNone?.rows.find((row) => row.id === 'defects-no-team')?.state).toBe('not seen');
  expect(ofNever?.rows.find((row) => row.id === 'defects-no-team')?.state).toBe('n/a');
  expect(JSON.stringify(summaryOfNone)).not.toMatch(/defect/i);
});

test('the morning summary passes on what the tracker says about its defects', async () => {
  const { deps } = setup({ seed: withDefects(defect('CLAIM-70', 'ready')) });
  const real = deps.tracker;
  const hidden = {
    code: 'unmapped_status' as const,
    message: '2 defects are hidden: the Jira status "Triage" is not mapped to a stage.',
    status: 'Triage',
    count: 2,
    of: 'defect' as const,
  };
  deps.tracker = over(real, {
    listDefects: async (query) => ({
      defects: ((await real.listDefects?.(query)) ?? { defects: [] }).defects,
      problems: [hidden],
    }),
  });
  expect((await walk(createApp(deps, quiet))).problems).toEqual([hidden]);
});

test('the slice board counts the slice limit as the gate does: a spike or enabling work in build is no slice', async () => {
  const before = await setup({ board: { countBy: 'slice' } }).columns('?team=claims');
  const changed = structuredClone(seed());
  // A spike in build for the same team: it holds no slot, so the count does not move.
  changed.slices.push(slice('CLAIM-30', 'in-build', { kind: 'spike' }));
  const after = await setup({ seed: changed, board: { countBy: 'slice' } }).columns('?team=claims');
  expect(after.sliceLimit?.used).toBe(before.sliceLimit?.used);
  // And a plain slice does move it.
  const more = structuredClone(seed());
  more.slices.push(slice('CLAIM-31', 'in-build'));
  const counted = await setup({ seed: more, board: { countBy: 'slice' } }).columns('?team=claims');
  expect(counted.sliceLimit?.used).toBe((before.sliceLimit?.used ?? 0) + 1);
});

test('the slice board: a card says its changes in plain words, the team’s slice limit is said, and no other team’s slice is listed', async () => {
  const body = await setup({ board: { countBy: 'slice' } }).columns('?team=claims');
  expect(body.countBy).toBe('slice');
  const card = body.cards.find((c) => c.stage === 'in-build');
  expect(card?.changes).toMatch(/^(No changes yet|\d+ changes?: )/);
  // The suggestion is in use until the team sets its own, and says so.
  expect(body.sliceLimit).toMatchObject({ limit: 2, suggested: true });
  expect(body.sliceLimit?.used).toBeGreaterThanOrEqual(1);
  // A slice another team owns is never listed on this team's page: it is counted, not named.
  expect(body.cards.every((c) => c.owningTeam === 'claims' || c.owningTeam === null)).toBe(true);
  const own = await setup({ board: { countBy: 'slice', sliceLimit: { claims: 1 } } }).columns('?team=claims');
  expect(own.sliceLimit).toMatchObject({ limit: 1, suggested: false });
});

test('the slice board says how many changes of the team are waiting for review against board.reviewLimit: counted by change, advice only', async () => {
  const data = seed();
  data.tasks = [
    ...(data.tasks ?? []),
    task('T-20', 'CLAIM-1', 'in-review'),
    task('T-21', 'CLAIM-1', 'in-review'),
    task('T-22', 'CLAIM-6', 'in-review'),
    // Another team's change is not this team's.
    task('T-23', 'CLAIM-2', 'in-review'),
  ];
  const own = await setup({ seed: data, board: { countBy: 'slice', reviewLimit: 3 } }).columns(
    '?team=claims',
  );
  expect(own.reviewLimit).toEqual({ limit: 3, waiting: 4 });
  const off = await setup({ seed: data, board: { countBy: 'slice', reviewLimit: null } }).columns(
    '?team=claims',
  );
  expect(off.reviewLimit).toEqual({ limit: null, waiting: 4 });
  // The task board does not say it.
  expect((await setup({ seed: data }).columns('?team=claims')).reviewLimit).toBeUndefined();
});
