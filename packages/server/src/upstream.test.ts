import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import {
  makeExample,
  type Slice,
  type Stage,
  type Task,
  UpstreamResponseSchema,
} from '@rangefinder-dev/core';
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
    slice('CLAIM-4', 'in-release-testing'),
    // Released two days ago: inside the window.
    slice('CLAIM-5', 'released', { updatedAt: '2026-11-21T00:00:00.000Z' }),
    // Released long ago: outside any window the setting allows.
    slice('CLAIM-6', 'released', { updatedAt: '2026-01-01T00:00:00.000Z' }),
    slice('DONE-1', 'released', { featureKey: 'DONE', updatedAt: '2026-11-20T00:00:00.000Z' }),
  ],
  tasks: [
    task('T-1', 'CLAIM-2', 'ready-for-release'),
    task('T-2', 'CLAIM-2', 'in-build'),
    task('T-3', 'CLAIM-5', 'released'),
  ],
});

function setup(options: { boardSummary?: boolean; board?: Record<string, unknown> } = {}) {
  const composed = compose(loadConfig(DEMO));
  const tracker = new InMemoryTracker(seed(), { now: () => Date.parse(NOW) });
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: new InMemoryTrackerWriter(tracker),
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
  return { app, upstream };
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
    ['CLAIM-4', 'in-release-testing'],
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
