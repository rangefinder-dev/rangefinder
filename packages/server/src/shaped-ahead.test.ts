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

/** Specified and shaped: every ready condition met, through the same routes the app uses. */
async function makeReady(
  app: ReturnType<typeof setup>['app'],
  post: ReturnType<typeof setup>['post'],
  key: string,
) {
  const spec = `/api/slices/${key}/specify`;
  for (const operation of [
    { type: 'start-session', business: 'Ana', technical: 'Ben', testing: 'Cy' },
    { type: 'add-example', title: 'One', given: 'a claim', when: 'it is sent', then: 'it is listed' },
    { type: 'add-out-of-scope', text: 'Refunds', why: 'They need the payments slice first.' },
    { type: 'end-session' },
    { type: 'declare-scenarios' },
  ]) {
    const got = await app.request(spec);
    if (got.status !== 200) throw new Error(`${spec} ${got.status} ${await got.text()}`);
    const { revision } = (await got.json()) as { revision: string | null };
    const made = await post(spec, { revision, operation });
    if (made.status !== 200) throw new Error(`${key} ${operation.type} ${made.status} ${await made.text()}`);
  }
  await post(`/api/slices/${key}/shape`, {
    type: 'set-link',
    what: 'design',
    url: 'https://design.example/x',
  });
  await post(`/api/slices/${key}/shape`, {
    type: 'none-needed',
    what: 'solution-design',
    why: 'Nothing new.',
  });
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

describe('slices shaped and not started', () => {
  test('are the committed slices that meet every ready condition: with Specify off nothing is known to be shaped, so nothing is counted or read', async () => {
    const { shaped, walk, read } = setup();
    expect(await shaped()).toEqual({ limit: 2, teams: [], notLookedAt: 0 });
    expect(await walk()).not.toHaveProperty('shaped');
    expect(read.notes).toBe(0);
  });

  test('a slice already claimed never counts, ready or not: only committed slices wait to be started', async () => {
    const { shaped, post, app } = setup({ specify: true });
    // The sample has slices in Planning (claimed, in the book's words). None of them is counted.
    expect((await shaped('*')).teams).toEqual([]);
    // CLAIM-20 is Committed. It is specified and shaped, and still not started.
    await makeReady(app, post, 'CLAIM-20');
    expect((await shaped('claims')).teams).toEqual([
      { team: 'claims', count: 1, keys: ['CLAIM-20'], over: false },
    ]);
    // CLAIM-1 is in build, with a shape: started, so it is not among them.
    expect((await shaped('*')).teams.flatMap((one) => one.keys)).not.toContain('CLAIM-1');
  });

  test('a committed slice that is specified and not yet shaped is not counted', async () => {
    const { shaped, app, post } = setup({ specify: true });
    const spec = '/api/slices/CLAIM-20/specify';
    for (const operation of [
      { type: 'start-session', business: 'Ana', technical: 'Ben', testing: 'Cy' },
      { type: 'add-example', title: 'One', given: 'a claim', when: 'it is sent', then: 'it is listed' },
      { type: 'add-out-of-scope', text: 'Refunds', why: 'They need the payments slice first.' },
      { type: 'end-session' },
      { type: 'declare-scenarios' },
    ]) {
      const { revision } = (await (await app.request(spec)).json()) as { revision: string | null };
      expect((await post(spec, { revision, operation })).status).toBe(200);
    }
    expect((await shaped('claims')).teams).toEqual([]);
  });

  test('a claimed slice still in Specifying that meets every ready condition is not counted: the owner has not said it should be', async () => {
    const seed: TrackerSeed = {
      features: [],
      slices: [
        seeded('S-1', 'committed', 'a'),
        seeded('S-2', 'committed', 'b'),
        seeded('S-3', 'specifying', 'c'),
      ],
      tasks: [],
    };
    const { shaped, walk, post, app } = setup({ specify: true, shapedLimit: 1, seed });
    for (const key of ['S-1', 'S-2', 'S-3']) await makeReady(app, post, key);
    const held = await shaped('claims');
    expect(held.teams).toEqual([{ team: 'claims', count: 2, keys: ['S-1', 'S-2'], over: true }]);
    expect((await walk('claims')).shaped).toEqual(held);
    // The limit is the book's two: at it, not over it.
    const at = setup({ specify: true, seed });
    for (const key of ['S-1', 'S-2']) await makeReady(at.app, at.post, key);
    expect((await at.shaped('claims')).teams).toEqual([
      { team: 'claims', count: 2, keys: ['S-1', 'S-2'], over: false },
    ]);
    expect(await at.walk('claims')).not.toHaveProperty('shaped');
  });

  test('with the limit set to null the advice is off: nothing is counted and no note is read', async () => {
    const { shaped, read } = setup({ specify: true, shapedLimit: null });
    expect(await shaped()).toEqual({ limit: null, teams: [], notLookedAt: 0 });
    expect(read.notes).toBe(0);
    // With the limit in force and the module on, the same question reads the notes of committed slices.
    const on = setup({ specify: true });
    await on.shaped();
    expect(on.read.notes).toBeGreaterThan(0);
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
