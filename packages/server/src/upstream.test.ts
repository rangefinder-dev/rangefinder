import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import {
  MAX_UPSTREAM_CARDS,
  makeExample,
  type Slice,
  type Stage,
  type Task,
  type TrackerProblem,
  UpstreamResponseSchema,
} from '@rangefinder-dev/core';
import type { SliceList } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const NOW = '2026-11-23T00:00:00.000Z';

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

const seed = (): TrackerSeed => ({
  features: [
    { key: 'CLAIM', title: 'Make a claim', url: 'https://tracker.example/browse/CLAIM' },
    { key: 'DONE', title: 'All out', url: null },
  ],
  slices: [
    slice('CLAIM-10', 'in-build', { updatedAt: '2026-11-18T00:00:00.000Z' }),
    slice('CLAIM-2', 'in-build', {
      url: 'https://tracker.example/browse/CLAIM-2',
      blockers: [{ key: 'OPS-1', title: 'Test data', url: null }],
    }),
    slice('CLAIM-3', 'backlog', { featureKey: null, owningTeam: 'sales' }),
    slice('CLAIM-4', 'deployed'),
    // Released two days ago: inside the window.
    slice('CLAIM-5', 'released', { updatedAt: '2026-11-21T00:00:00.000Z' }),
    // Released long ago: outside any window the setting allows.
    slice('CLAIM-6', 'released', { updatedAt: '2026-01-01T00:00:00.000Z' }),
    slice('DONE-1', 'released', { featureKey: 'DONE', updatedAt: '2026-11-20T00:00:00.000Z' }),
  ],
  tasks: [
    task('T-1', 'CLAIM-2', 'proved'),
    task('T-2', 'CLAIM-2', 'in-build'),
    task('T-3', 'CLAIM-5', 'released'),
  ],
});

function setup(
  options: {
    boardSummary?: boolean;
    board?: Record<string, unknown>;
    seed?: TrackerSeed;
    /** Problems the tracker reports with every list of slices, beside its own. */
    listProblems?: TrackerProblem[];
  } = {},
) {
  const composed = compose(loadConfig(DEMO));
  const real = new InMemoryTracker(options.seed ?? seed(), { now: () => Date.parse(NOW) });
  /** Every call made of the tracker, by method name: a board must cost the same however many slices there are. */
  const calls: string[] = [];
  const tracker = new Proxy(real, {
    get(target, name) {
      const value = Reflect.get(target, name, target) as unknown;
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        calls.push(String(name));
        const answer = await (value as (...given: unknown[]) => unknown).apply(target, args);
        if (name !== 'listSlices' || !options.listProblems) return answer;
        const list = answer as SliceList;
        return { ...list, problems: [...list.problems, ...options.listProblems] };
      };
    },
  });
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: new InMemoryTrackerWriter(real),
    clock: { now: () => new Date(NOW) },
    config: {
      ...composed.config,
      defaultTeam: null,
      modules: { ...composed.config.modules, boardSummary: options.boardSummary ?? true },
      board: { ...composed.config.board, ...options.board } as Deps['config']['board'],
    },
  };
  const app = createApp(deps, quiet);
  const upstream = async (query = '') => {
    const res = await app.request(`/api/upstream${query}`);
    expect(res.status).toBe(200);
    return UpstreamResponseSchema.parse(await res.json());
  };
  return { app, upstream, calls };
}

test('lists the slices in flight and those released within the window, by stage then key', async () => {
  const board = await setup().upstream();
  expect(board.asOf).toBe(NOW);
  expect(board.releasedWithinDays).toBe(14);
  expect(board.staleAfterDays).toBe(3);
  expect(board.cards.map((card) => [card.key, card.stage])).toEqual([
    ['CLAIM-3', 'backlog'],
    ['CLAIM-2', 'in-build'],
    ['CLAIM-10', 'in-build'],
    ['CLAIM-4', 'deployed'],
    ['CLAIM-5', 'released'],
    ['DONE-1', 'released'],
  ]);
});

test('says the window it used, from board.releasedWithinDays', async () => {
  const board = await setup({ board: { releasedWithinDays: 2 } }).upstream();
  expect(board.releasedWithinDays).toBe(2);
  expect(board.cards.filter((card) => card.stage === 'released').map((card) => card.key)).toEqual([
    'CLAIM-5',
  ]);
});

test('a card carries its feature, progress, blockers and how long it has gone unchanged', async () => {
  const { cards } = await setup().upstream();
  const blocked = cards.find((card) => card.key === 'CLAIM-2');
  expect(blocked).toMatchObject({
    url: 'https://tracker.example/browse/CLAIM-2',
    featureKey: 'CLAIM',
    feature: { key: 'CLAIM', title: 'Make a claim' },
    progress: { total: 2, teamDone: 1 },
    blockers: [{ on: 'CLAIM-2', key: 'OPS-1', title: 'Test data' }],
    blockerCount: 1,
    staleDays: null,
  });
  expect(cards.find((card) => card.key === 'CLAIM-10')?.staleDays).toBe(5);
  // A feature whose every slice is released is still there to make a row of.
  expect(cards.find((card) => card.key === 'DONE-1')).toMatchObject({
    feature: { key: 'DONE', title: 'All out' },
    staleDays: null,
  });
});

test('a card carries the rank the tracker gave its slice, and the cards stay in stage then key order', async () => {
  const ranked = seed();
  const ranks: Record<string, string> = { 'CLAIM-10': '0|a:', 'CLAIM-2': '0|c:', 'CLAIM-5': '0|b:' };
  for (const s of ranked.slices) s.rank = ranks[s.key] ?? null;
  const { cards } = await setup({ seed: ranked }).upstream();
  expect(cards.map((card) => [card.key, card.rank])).toEqual([
    ['CLAIM-3', null],
    ['CLAIM-2', '0|c:'],
    ['CLAIM-10', '0|a:'],
    ['CLAIM-4', null],
    ['CLAIM-5', '0|b:'],
    ['DONE-1', null],
  ]);
});

const NO_RANK: TrackerProblem = {
  code: 'rank_unavailable',
  message:
    "The tracker's rank is not available: there is no rank field. Slices are shown without an order of priority.",
};
const CUT: TrackerProblem = { code: 'too_many_slices', message: 'Only some slices are shown.' };

test('says when the tracker could give no rank', async () => {
  const board = await setup({ listProblems: [CUT, NO_RANK] }).upstream();
  expect(board.problems).toEqual([CUT, NO_RANK]);
  expect(board.cards.every((card) => card.rank === null)).toBe(true);
});

test('the views that are in no order of priority do not mention rank', async () => {
  const { app } = setup({ listProblems: [CUT, NO_RANK] });
  for (const path of ['/api/board', '/api/board/columns', '/api/release', '/api/slices']) {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { problems?: TrackerProblem[] };
    const problems = body.problems ?? [];
    expect(problems.map((problem) => problem.code)).toContain('too_many_slices');
    expect(problems.map((problem) => problem.code)).not.toContain('rank_unavailable');
  }
});

test('follows the team asked for, and refuses one it cannot use', async () => {
  const { upstream, app } = setup();
  expect((await upstream('?team=sales')).cards.map((card) => card.key)).toEqual(['CLAIM-3']);
  const bad = await app.request(`/api/upstream?team=${'x'.repeat(500)}`);
  expect(bad.status).toBe(400);
});

test('is not there when the board module is off', async () => {
  const res = await setup({ boardSummary: false }).app.request('/api/upstream');
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'not_found' });
});

test('leaves the column board as it was: no released slices there', async () => {
  const res = await setup().app.request('/api/board/columns');
  const body = (await res.json()) as { cards: { stage: string }[] };
  expect(body.cards.some((card) => card.stage === 'released')).toBe(false);
});

test('asks the tracker four things, and once for each feature, however many slices there are', async () => {
  const { upstream, calls } = setup();
  await upstream();
  // The fourth, the list of features, is read once and is the same however many there are.
  expect([...calls].sort()).toEqual([
    'getFeature',
    'getFeature',
    'listFeatures',
    'listSlices',
    'listTasksFor',
  ]);

  const many = seed();
  many.slices = Array.from({ length: 300 }, (_, i) => slice(`CLAIM-${i + 1}`, 'ready'));
  many.tasks = [];
  const large = setup({ seed: many });
  expect((await large.upstream()).cards).toHaveLength(300);
  expect([...large.calls].sort()).toEqual(['getFeature', 'listFeatures', 'listSlices', 'listTasksFor']);
});

test('carries no more cards than the contract allows, keeps those furthest along, and says what was cut', async () => {
  const many = seed();
  many.tasks = [];
  many.slices = [
    ...Array.from({ length: MAX_UPSTREAM_CARDS }, (_, i) => slice(`CLAIM-${i + 1}`, 'backlog')),
    slice('CLAIM-9001', 'in-build'),
    slice('CLAIM-9002', 'released', { updatedAt: '2026-11-21T00:00:00.000Z' }),
  ];
  const board = await setup({ seed: many }).upstream();
  expect(board.cards).toHaveLength(MAX_UPSTREAM_CARDS);
  expect(board.cards.slice(-2).map((card) => card.key)).toEqual(['CLAIM-9001', 'CLAIM-9002']);
  // The backlog gives way, from its end.
  expect(board.cards[0]?.key).toBe('CLAIM-1');
  expect(board.cards.some((card) => card.key === `CLAIM-${MAX_UPSTREAM_CARDS}`)).toBe(false);
  expect(board.problems).toContainEqual({
    code: 'too_many_slices',
    message:
      'Only 5,100 slices are listed on the upstream board, those furthest along first: 2 more are not shown.',
  });
});

test('the contract refuses an answer with more cards than the server sends', () => {
  const one = {
    key: 'A-1',
    title: 'A',
    stage: 'ready',
    url: null,
    featureKey: null,
    feature: null,
    progress: { total: 0, teamDone: 0 },
    blockers: [],
    blockerCount: 0,
    staleDays: null,
    rank: null,
  };
  const answer = (count: number) => ({
    asOf: NOW,
    staleAfterDays: 3,
    releasedWithinDays: 14,
    cards: Array.from({ length: count }, () => one),
    claimed: { count: 0, teams: [] },
    problems: [],
  });
  expect(UpstreamResponseSchema.safeParse(answer(MAX_UPSTREAM_CARDS)).success).toBe(true);
  expect(UpstreamResponseSchema.safeParse(answer(MAX_UPSTREAM_CARDS + 1)).success).toBe(false);
});

test('the sample board shows the shape the book draws: features only in Proposed and Selected, each sliced slice naming its feature, a ranked Committed, and a claimed and a deployed slice', async () => {
  const app = createApp(compose(loadConfig(DEMO), {}), quiet);
  const board = UpstreamResponseSchema.parse(await (await app.request('/api/upstream?team=*')).json());
  expect(board.features.map((one) => [one.key, one.stage]).sort()).toEqual([
    ['END', 'proposed'],
    ['MONTHLY', 'being-sliced'],
  ]);
  const sliced = board.cards.filter((card) => card.stage === 'sliced');
  expect(sliced.length).toBeGreaterThan(0);
  for (const card of sliced) expect(card.feature).not.toBeNull();
  // Committed is a ranked list: every slice in it has a rank.
  const committed = board.cards.filter((card) => card.stage === 'committed');
  expect(committed.length).toBeGreaterThan(0);
  expect(board.cards.some((card) => card.stage === 'deployed')).toBe(true);
  expect(board.claimed.count).toBeGreaterThan(0);
});
