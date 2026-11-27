import { compose, type Deps, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ShapedAheadSchema, UpstreamResponseSchema, type User } from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

function setup(over: { specify?: boolean; shapedLimit?: number | null; boardSummary?: boolean } = {}) {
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

describe('slices shaped and not started', () => {
  test('are counted for each team: those sitting in Ready, and with no limit broken nothing is pointed out', async () => {
    const { shaped, walk } = setup();
    expect(await shaped()).toEqual({
      limit: 2,
      teams: [
        { team: 'claims', count: 1, keys: ['CLAIM-2'], over: false },
        { team: 'sales', count: 2, keys: ['QUOTE-2', 'RENEW-1'], over: false },
      ],
      notLookedAt: 0,
    });
    // The book's number is two: two is at it, not over it, so the walk says nothing.
    expect(await walk()).not.toHaveProperty('shaped');
  });

  test('more than the limit is pointed out in the walk of the board, by team, with the slices named; it advises and is no gate', async () => {
    const { shaped, walk } = setup({ shapedLimit: 1 });
    expect((await shaped()).teams.map((one) => [one.team, one.over])).toEqual([
      ['claims', false],
      ['sales', true],
    ]);
    expect((await walk()).shaped).toEqual({
      limit: 1,
      teams: [{ team: 'sales', count: 2, keys: ['QUOTE-2', 'RENEW-1'], over: true }],
      notLookedAt: 0,
    });
    // For one team the count is that team's alone.
    expect((await walk('claims')).shaped).toBeUndefined();
    expect((await shaped('sales')).teams).toEqual([
      { team: 'sales', count: 2, keys: ['QUOTE-2', 'RENEW-1'], over: true },
    ]);
  });

  test('a slice before Ready that meets every ready condition is shaped, and counts; one in build or later never does', async () => {
    const { shaped, post, app } = setup({ specify: true });
    expect((await shaped('claims')).teams).toEqual([
      { team: 'claims', count: 1, keys: ['CLAIM-2'], over: false },
    ]);
    // CLAIM-20 is Committed. It is specified and shaped, and still not started.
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
    // Specified and not yet shaped: not counted.
    expect((await shaped('claims')).teams[0]?.keys).toEqual(['CLAIM-2']);
    await post('/api/slices/CLAIM-20/shape', {
      type: 'set-link',
      what: 'design',
      url: 'https://design.example/c20',
    });
    await post('/api/slices/CLAIM-20/shape', {
      type: 'none-needed',
      what: 'solution-design',
      why: 'Nothing new.',
    });
    expect((await shaped('claims')).teams).toEqual([
      { team: 'claims', count: 2, keys: ['CLAIM-2', 'CLAIM-20'], over: false },
    ]);
    // CLAIM-1 is in build, with a shape: started, so it is not among them.
    expect((await shaped('*')).teams.flatMap((one) => one.keys)).not.toContain('CLAIM-1');
  });

  test('with the limit set to null the advice is off: nothing is counted and no note is read', async () => {
    const { shaped, read } = setup({ specify: true, shapedLimit: null });
    expect(await shaped()).toEqual({ limit: null, teams: [], notLookedAt: 0 });
    expect(read.notes).toBe(0);
    // With the limit in force and the module on, the same question reads the notes of slices before Ready.
    const on = setup({ specify: true });
    await on.shaped();
    expect(on.read.notes).toBeGreaterThan(0);
  });

  test('the Upstream board says it in its own answer where that costs no reading: with Specify off, when a team is over', async () => {
    const off = setup({ shapedLimit: 1 });
    const upstream = UpstreamResponseSchema.parse(
      await (await off.app.request('/api/upstream?team=*')).json(),
    );
    expect(upstream.shaped).toEqual({
      limit: 1,
      teams: [{ team: 'sales', count: 2, keys: ['QUOTE-2', 'RENEW-1'], over: true }],
      notLookedAt: 0,
    });
    expect(off.read.notes).toBe(0);
    // Nobody over: the answer is exactly what it was.
    const calm = setup();
    expect(await (await calm.app.request('/api/upstream?team=*')).json()).not.toHaveProperty('shaped');
    // With Specify on it would take the notes of slices before Ready, and the board reads none:
    // the page asks beside it instead.
    const on = setup({ specify: true, shapedLimit: 1 });
    expect(await (await on.app.request('/api/upstream?team=*')).json()).not.toHaveProperty('shaped');
    expect(on.read.notes).toBe(0);
  });

  test('with the boards switched off the route is not there', async () => {
    const { app } = setup({ boardSummary: false });
    expect((await app.request('/api/shaped-ahead')).status).toBe(404);
  });
});
