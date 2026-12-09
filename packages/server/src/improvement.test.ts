import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { makeExample, type Slice, type Stage, UpstreamResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = '2026-12-10T00:00:00.000Z';
const weeksAgo = (n: number) => new Date(Date.parse(NOW) - n * 7 * 86_400_000).toISOString();

const slice = (key: string, stage: Stage, rank: string, over: Partial<Slice> = {}): Slice => ({
  key,
  title: `Slice ${key}`,
  featureKey: null,
  stage,
  intent: '',
  intentBlocks: [],
  examples: [makeExample(`${key}-E1`, 'a person', 'they act', 'it is done')],
  owningTeam: 'claims',
  updatedAt: '2026-12-01T00:00:00.000Z',
  blockers: [],
  url: null,
  rank,
  ...over,
});
const committed = (key: string, rank: string, improvement = false, weeks: number | null = null) => ({
  slice: slice(key, 'committed', rank, improvement ? { improvement: true } : {}),
  history:
    weeks === null
      ? null
      : {
          key,
          kind: 'slice' as const,
          owningTeam: 'claims',
          transitions: [
            { stage: 'sliced' as const, at: weeksAgo(weeks + 2) },
            { stage: 'committed' as const, at: weeksAgo(weeks) },
          ],
        },
});

function setup(board: Record<string, unknown>, entries: ReturnType<typeof committed>[], withHistory = true) {
  const seed: TrackerSeed = {
    features: [],
    slices: entries.map((entry) => entry.slice),
    tasks: [],
    ...(withHistory ? { history: entries.flatMap((entry) => (entry.history ? [entry.history] : [])) } : {}),
  };
  const composed = compose(loadConfig(DEMO));
  const real = new InMemoryTracker(seed, { now: () => Date.parse(NOW) });
  const calls: string[] = [];
  const tracker = new Proxy(real, {
    get(target, name) {
      const value = Reflect.get(target, name, target) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls.push(String(name));
        return (value as (...given: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const deps: Deps = {
    ...composed,
    tracker: withHistory
      ? tracker
      : (new Proxy(tracker, {
          get: (t, n) => (n === 'stageHistory' ? undefined : Reflect.get(t, n, t)),
        }) as Deps['tracker']),
    trackerWriter: new InMemoryTrackerWriter(real),
    clock: { now: () => new Date(NOW) },
    config: {
      ...composed.config,
      defaultTeam: null,
      board: { ...composed.config.board, ...board } as Deps['config']['board'],
    },
  };
  const app = createApp(deps, { logError: () => undefined });
  return {
    calls,
    upstream: async () => UpstreamResponseSchema.parse(await (await app.request('/api/upstream')).json()),
    walk: async () => BoardResponseSchema.parse(await (await app.request('/api/board')).json()),
  };
}

const ENTRIES = [
  committed('CLAIM-1', '0|a', false, 20),
  committed('CLAIM-2', '0|b', true, 9),
  committed('CLAIM-3', '0|c', true, 2),
  committed('CLAIM-4', '0|d', true, 30),
];

test('with no age agreed there is no advice, and the tracker’s history is not read for it', async () => {
  const { upstream, walk, calls } = setup({}, ENTRIES);
  expect((await upstream()).improvement).toBeUndefined();
  expect((await walk()).improvement).toBeUndefined();
  expect(calls).not.toContain('stageHistory');
});

test('the Upstream board and the walk name an improvement slice near the top that has waited longer than the weeks agreed, and not one past the top N', async () => {
  const { upstream, walk } = setup({ improvementAgeWeeks: 6, improvementTopN: 3 }, ENTRIES);
  const expected = {
    topN: 3,
    ageWeeks: 6,
    // CLAIM-3 is in the top 3 but has waited only 2 weeks; CLAIM-4 has waited 30 and is fourth.
    waiting: [{ key: 'CLAIM-2', title: 'Slice CLAIM-2', position: 2, weeks: 9 }],
    ageUnknown: 0,
  };
  expect((await upstream()).improvement).toEqual(expected);
  expect((await walk()).improvement).toEqual(expected);
});

test('the topN setting is the one that decides what is near the top', async () => {
  const { upstream } = setup({ improvementAgeWeeks: 6, improvementTopN: 4 }, ENTRIES);
  expect((await upstream()).improvement?.waiting.map((one) => one.key)).toEqual(['CLAIM-4', 'CLAIM-2']);
});

test('where the tracker keeps no history the candidates are counted as not known, never guessed', async () => {
  const { upstream } = setup({ improvementAgeWeeks: 6 }, ENTRIES, false);
  expect((await upstream()).improvement).toEqual({ topN: 3, ageWeeks: 6, waiting: [], ageUnknown: 2 });
});

test('history is read once for the board, however many candidates there are, and not at all when there are none', async () => {
  const many = setup({ improvementAgeWeeks: 6, improvementTopN: 4 }, ENTRIES);
  await many.upstream();
  expect(many.calls.filter((name) => name === 'stageHistory')).toHaveLength(1);
  const none = setup({ improvementAgeWeeks: 6 }, [committed('CLAIM-1', '0|a', false, 20)]);
  await none.upstream();
  expect(none.calls).not.toContain('stageHistory');
});

test('nothing is moved and nothing is written: the slices are as they were', async () => {
  const { upstream } = setup({ improvementAgeWeeks: 6 }, ENTRIES);
  const board = await upstream();
  expect(board.cards.filter((card) => card.stage === 'committed').map((card) => card.key)).toEqual([
    'CLAIM-1',
    'CLAIM-2',
    'CLAIM-3',
    'CLAIM-4',
  ]);
});

test('a slice whose history starts in Committed (it was created there) is dated from that start, not counted as not known', async () => {
  const first = committed('CLAIM-5', '0|a', true, 12);
  if (first.history) first.history.transitions = [{ stage: 'committed' as const, at: weeksAgo(12) }];
  const { upstream } = setup({ improvementAgeWeeks: 6 }, [first]);
  expect((await upstream()).improvement).toEqual({
    topN: 3,
    ageWeeks: 6,
    waiting: [{ key: 'CLAIM-5', title: 'Slice CLAIM-5', position: 1, weeks: 12 }],
    ageUnknown: 0,
  });
});

test('each of /api/upstream and /api/board reads the history once for the improvement advice, and only when an age is agreed', async () => {
  const on = setup({ improvementAgeWeeks: 6 }, ENTRIES);
  await on.upstream();
  await on.walk();
  expect(on.calls.filter((name) => name === 'stageHistory')).toHaveLength(2);
});
