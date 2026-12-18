import { InMemoryTracker, InMemoryTrackerWriter, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ShapedAheadSchema, type Slice, type User } from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

function setup(
  over: { specify?: boolean; shapedLimit?: number | null; boardSummary?: boolean; seed?: TrackerSeed } = {},
) {
  const config = RangefinderConfigSchema.parse({
    modules: {
      plan: false,
      review: false,
      boardSummary: over.boardSummary ?? true,
      ...(over.specify ? { specify: true } : {}),
    },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'Ana Lima', email: 'ana@example.com' } },
    demo: true,
    ...(over.shapedLimit === undefined ? {} : { board: { shapedLimit: over.shapedLimit } }),
  });
  const deps: Deps = compose(config);
  if (over.seed) {
    const memory = new InMemoryTracker(over.seed);
    deps.tracker = memory;
    deps.trackerWriter = new InMemoryTrackerWriter(memory);
  }
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'u', name: 'Ana Lima', email: 'a@example.test' }),
  };
  // Every reading of a note is counted, whoever asks.
  const read = { notes: 0 };
  const inner = deps.tracker;
  deps.tracker = new Proxy(inner, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== 'function') return value;
      if (property === 'getNote' || property === 'getNotes') {
        return (...args: unknown[]) => {
          read.notes += 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
  const app = createApp(deps, { logError: () => undefined });
  const shaped = async (team = '*') =>
    ShapedAheadSchema.parse(await (await app.request(`/api/shaped-ahead?team=${team}`)).json());
  const walk = async (team = '*') =>
    BoardResponseSchema.parse(await (await app.request(`/api/board?team=${team}`)).json());
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  return { deps, app, shaped, walk, post, read };
}

const seeded = (key: string, stage: Slice['stage'], rank: string): Slice => ({
  key,
  title: `Slice ${key}`,
  featureKey: null,
  stage,
  intent: '',
  intentBlocks: [],
  examples: [],
  owningTeam: 'claims',
  updatedAt: '2026-11-24T00:00:00.000Z',
  blockers: [],
  url: null,
  rank,
  grouped: null,
});

const SEED: TrackerSeed = {
  features: [],
  slices: [
    seeded('S-1', 'shaping', 'a'),
    seeded('S-2', 'specifying', 'b'),
    seeded('S-3', 'committed', 'c'),
    seeded('S-4', 'planning', 'd'),
    seeded('S-5', 'in-build', 'e'),
  ],
  tasks: [],
};

describe('slices in Shaping and Specifying', () => {
  test('are counted from their stage alone: with Specify off nothing is read, and the limit is the book’s one', async () => {
    const { shaped, read } = setup({ seed: SEED });
    expect(await shaped('claims')).toEqual({
      limit: 1,
      teams: [{ team: 'claims', count: 2, keys: ['S-2', 'S-1'], over: true }],
      notLookedAt: 0,
    });
    expect(read.notes).toBe(0);
  });

  test('a committed slice, and one from Planning on, never counts: only Shaping and Specifying do', async () => {
    const { shaped } = setup({ seed: SEED, shapedLimit: 1 });
    const keys = (await shaped('*')).teams.flatMap((one) => one.keys);
    expect(keys).not.toContain('S-3');
    expect(keys).not.toContain('S-4');
    expect(keys).not.toContain('S-5');
  });

  test('at the limit a team is not over it, and the walk says nothing', async () => {
    const at = setup({ seed: SEED, shapedLimit: 2 });
    expect((await at.shaped('claims')).teams).toEqual([
      { team: 'claims', count: 2, keys: ['S-2', 'S-1'], over: false },
    ]);
    expect(await at.walk('claims')).not.toHaveProperty('shaped');
    const over = setup({ seed: SEED, shapedLimit: 1 });
    expect((await over.walk('claims')).shaped).toEqual(await over.shaped('claims'));
  });

  test('with the limit set to null the advice is off: nothing is counted', async () => {
    const { shaped, read } = setup({ seed: SEED, shapedLimit: null });
    expect(await shaped()).toEqual({ limit: null, teams: [], notLookedAt: 0 });
    expect(read.notes).toBe(0);
  });

  test('the Upstream board reads no note for it, with Specify on or off: the page asks beside it', async () => {
    const off = setup({ shapedLimit: 1 });
    expect(await (await off.app.request('/api/upstream?team=*')).json()).not.toHaveProperty('shaped');
    expect(off.read.notes).toBe(0);
    const on = setup({ specify: true, shapedLimit: 1 });
    expect(await (await on.app.request('/api/upstream?team=*')).json()).not.toHaveProperty('shaped');
    expect(on.read.notes).toBe(0);
  });

  test('with the boards switched off the route is not there', async () => {
    const { app } = setup({ boardSummary: false });
    expect((await app.request('/api/shaped-ahead')).status).toBe(404);
  });
});
