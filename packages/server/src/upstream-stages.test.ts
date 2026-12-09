import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import {
  BoardColumnsResponseSchema,
  ReleaseResponseSchema,
  type Slice,
  type Stage,
  type Task,
  UpstreamResponseSchema,
} from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { findAuditFindings } from './audit.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = '2026-11-23T00:00:00.000Z';
const OLD = '2026-11-01T00:00:00.000Z';

const slice = (key: string, stage: Stage, over: Partial<Slice> = {}): Slice => ({
  key,
  title: `Slice ${key}`,
  featureKey: null,
  stage,
  intent: '',
  intentBlocks: [],
  examples: [],
  owningTeam: 'claims',
  updatedAt: '2026-11-22T00:00:00.000Z',
  blockers: [],
  url: null,
  ...over,
});
const task = (key: string, sliceKey: string, stage: Stage): Task => ({
  key,
  sliceKey,
  title: `Task ${key}`,
  stage,
  repo: null,
  blockers: [],
  url: null,
});

const seed = (): TrackerSeed => ({
  features: [],
  slices: [
    slice('S-1', 'backlog', { updatedAt: OLD }),
    slice('S-2', 'proposed', { updatedAt: OLD }),
    slice('S-3', 'being-sliced', { updatedAt: OLD }),
    slice('S-4', 'committed', { updatedAt: OLD }),
    slice('S-5', 'ready', { updatedAt: OLD }),
    slice('S-6', 'in-build'),
    slice('S-7', 'in-testing'),
    slice('S-8', 'proved'),
    slice('S-9', 'deployed'),
    slice('S-10', 'released'),
    slice('S-11', 'closed'),
    // Closed long ago: outside the window, like any released slice.
    slice('S-12', 'closed', { updatedAt: '2026-01-01T00:00:00.000Z' }),
    slice('S-13', 'in-review', { owningTeam: 'sales' }),
  ],
  tasks: [task('T-1', 'S-4', 'committed'), task('T-2', 'S-11', 'closed'), task('T-3', 'S-6', 'closed')],
});

function setup(board: Record<string, unknown> = {}, given: TrackerSeed = seed()) {
  const composed = compose(loadConfig(DEMO));
  const tracker = new InMemoryTracker(given, { now: () => Date.parse(NOW) });
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: new InMemoryTrackerWriter(tracker),
    clock: { now: () => new Date(NOW) },
    config: {
      ...composed.config,
      defaultTeam: null,
      modules: { ...composed.config.modules, boardSummary: true, plan: true },
      board: { ...composed.config.board, countBy: 'task', ...board } as Deps['config']['board'],
    },
  };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    return res.json();
  };
  return {
    columns: async (query = '') => BoardColumnsResponseSchema.parse(await get(`/api/board/columns${query}`)),
    upstream: async (query = '') => UpstreamResponseSchema.parse(await get(`/api/upstream${query}`)),
    release: async () => ReleaseResponseSchema.parse(await get('/api/release')),
  };
}

test('the column board has a column for every stage but released and closed, the upstream stages among them', async () => {
  const body = await setup().columns();
  expect(body.columns.map((c) => c.stage)).toEqual([
    'backlog',
    'proposed',
    'being-sliced',
    'sliced',
    'committed',
    'specifying',
    'ready',
    'in-build',
    'in-review',
    'handover',
    'in-testing',
    'proved',
    'deployed',
  ]);
  expect(body.cards.some((card) => card.stage === 'released' || card.stage === 'closed')).toBe(false);
});

test('work that has not started is never stale and has no limit; a ready slice still can be stale', async () => {
  const body = await setup({ staleAfterDays: 1, countBy: 'task' }).columns();
  const stale = Object.fromEntries(body.cards.map((card) => [card.key, card.staleDays]));
  expect([stale['S-1'], stale['S-2'], stale['S-3'], stale['S-4']]).toEqual([null, null, null, null]);
  expect(stale['S-5']).toBe(22);
  for (const stage of ['backlog', 'proposed', 'being-sliced', 'committed']) {
    expect(body.columns.find((c) => c.stage === stage)).toMatchObject({ limit: null, state: 'under' });
  }
});

test('the slice board shows work from Committed on, never stale there, and has no limit before the claim', async () => {
  const body = await setup({ staleAfterDays: 1, countBy: 'slice' }).columns();
  const keys = body.cards.map((card) => card.key);
  // Before Committed a slice is the Upstream board's.
  expect(keys).not.toContain('S-1');
  expect(body.cards.find((card) => card.stage === 'committed')?.staleDays).toBeNull();
  expect(body.columns.find((c) => c.stage === 'committed')).toMatchObject({ limit: null, state: 'under' });
});

test('a task that is closed counts as done for the team', async () => {
  const body = await setup().columns();
  expect(body.cards.find((card) => card.key === 'S-6')?.progress).toEqual({ total: 1, teamDone: 1 });
});

test('the upstream board lists closed slices within the window beside the released, last of all', async () => {
  const board = await setup().upstream();
  expect(board.cards.map((card) => [card.key, card.stage])).toEqual([
    ['S-1', 'backlog'],
    ['S-2', 'proposed'],
    ['S-3', 'being-sliced'],
    ['S-4', 'committed'],
    ['S-5', 'ready'],
    ['S-6', 'in-build'],
    ['S-13', 'in-review'],
    ['S-7', 'in-testing'],
    ['S-8', 'proved'],
    ['S-9', 'deployed'],
    ['S-10', 'released'],
    ['S-11', 'closed'],
  ]);
  expect(board.cards.find((card) => card.key === 'S-11')?.staleDays).toBeNull();
});

test('with no limit set, In delivery is counted and has none', async () => {
  const board = await setup().upstream();
  // In build to in release testing: S-6, S-13, S-7, S-8, S-9.
  expect(board.inDelivery).toEqual({ count: 5, limit: null, state: 'under' });
});

test.each([
  [6, 'under'],
  [5, 'at'],
  [4, 'over'],
] as const)('with board.upstreamLimit %i, five slices in delivery are %s', async (upstreamLimit, state) => {
  const board = await setup({ upstreamLimit }).upstream();
  expect(board.inDelivery).toEqual({ count: 5, limit: upstreamLimit, state });
});

test('where only board.upstreamLimit is set, the count against it is of the whole board, whichever team is shown, and the team’s own count is beside it', async () => {
  const claims = await setup({ upstreamLimit: 4 }).upstream('?team=claims');
  expect(claims.inDelivery).toEqual({ count: 5, limit: 4, state: 'over' });
  expect(claims.claimed?.total.thisTeam).toBe(4);
  const sales = await setup({ upstreamLimit: 4 }).upstream('?team=sales');
  expect(sales.inDelivery).toEqual({ count: 5, limit: 4, state: 'over' });
  expect(sales.claimed?.total.thisTeam).toBe(1);
});

test('the release board shows a closed slice with the released, at its own stage, and reads no plan for it', async () => {
  const body = await setup().release();
  expect(body.slices.map((s) => [s.key, s.stage])).toEqual([
    ['S-9', 'deployed'],
    ['S-8', 'proved'],
    ['S-10', 'released'],
    ['S-11', 'closed'],
  ]);
  expect(body.slices.at(-1)?.plan).toBeNull();
  expect(body.released.notListed).toBe(0);
});

test('the audit reads a committed slice as work that has not started, like backlog', () => {
  const idle = slice('S-4', 'committed', { updatedAt: '2026-06-01T00:00:00.000Z' });
  const findings = findAuditFindings({
    slices: [idle],
    tasksBySlice: new Map([[idle.key, [task('T-1', 'S-4', 'closed')]]]),
    featureByKey: new Map(),
    pullsByKey: new Map(),
    reposBySlice: new Map(),
    searched: new Set(),
    tasksUnseen: null,
    slicesUnseen: false,
    team: null,
    now: new Date(NOW),
    thresholds: compose(loadConfig(DEMO)).config.audit,
  });
  // Not updated for months, and its only task is past done for the team (closed counts as that).
  expect(findings.map((finding) => finding.kind).sort()).toEqual([
    'no_activity',
    'no_feature',
    'tasks_done_slice_open',
  ]);
});
