import { compose, type Deps, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  AuthoredResponseSchema,
  AuthoringRefusedResponseSchema,
  MeResponseSchema,
} from '@rangefinder-dev/core';
import { AuthoringRefusedError, type TrackerAuthoring } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';

const local = { kind: 'local', user: { id: 'u', name: 'Local Person', email: 'me@example.com' } };
const config = (tracker: Record<string, unknown>) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    identity: local,
    tracker,
  });
const MOVES = { enabled: true, useConfiguredAccount: true };
const ON = { kind: 'memory', moves: MOVES, authoring: { enabled: true } };
const JSON_HEADERS = { 'content-type': 'application/json' };

interface Calls {
  createFeature: number;
  createSlice: number;
  updateSlice: number;
  deleteSlice: number;
}
/** The authoring object compose made, counting what reaches it. */
function counting(deps: Deps, fail?: () => Error): { deps: Deps; calls: Calls } {
  const inner = deps.trackerAuthoring as TrackerAuthoring;
  const calls: Calls = { createFeature: 0, createSlice: 0, updateSlice: 0, deleteSlice: 0 };
  const wrap =
    <K extends keyof Calls>(name: K) =>
    (i: never) => {
      calls[name] += 1;
      if (fail) return Promise.reject(fail());
      // biome-ignore lint/suspicious/noExplicitAny: forwards whatever the method takes
      return (inner[name] as any)(i);
    };
  const spy = {
    createFeature: wrap('createFeature'),
    createSlice: wrap('createSlice'),
    updateSlice: wrap('updateSlice'),
    deleteSlice: wrap('deleteSlice'),
  } as unknown as TrackerAuthoring;
  return { deps: { ...deps, trackerAuthoring: spy }, calls };
}

const send = (app: ReturnType<typeof createApp>, method: string, path: string, body?: unknown, h = {}) =>
  app.request(path, {
    method,
    headers: { ...JSON_HEADERS, ...h },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe('authoring routes', () => {
  test('with authoring off every route is not there, and /api/me says nothing of it', async () => {
    const app = createApp(compose(config({ kind: 'memory', moves: MOVES }), {}));
    for (const [method, path, body] of [
      ['POST', '/api/features', { title: 'T', clientToken: 'a' }],
      ['POST', '/api/features/FEAT-1/slices', { title: 'T', outcome: 'O', clientToken: 'a' }],
      ['PATCH', '/api/slices/CLAIM-1', { title: 'T' }],
      ['DELETE', '/api/slices/CLAIM-1', { confirmKey: 'CLAIM-1' }],
      ['POST', '/api/features/CLAIM/slices/order', { key: 'CLAIM-1', before: 'CLAIM-2' }],
    ] as const) {
      const res = await send(app, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect((await (await app.request('/api/me')).json()).authoring).toBeUndefined();
  });

  test('with authoring on /api/me says so', async () => {
    const res = await createApp(compose(config(ON), {})).request('/api/me');
    const me = MeResponseSchema.parse(await res.json());
    expect(me.authoring).toBe(true);
  });

  test('someone not signed in is refused and nothing is asked of the tracker', async () => {
    const { deps, calls } = counting(compose(config(ON), {}));
    const app = createApp({ ...deps, identity: { identify: async () => null } });
    const res = await send(app, 'POST', '/api/features', { title: 'T', clientToken: 'a' });
    expect(res.status).toBe(401);
    expect(calls.createFeature).toBe(0);
  });

  test('a page of another site is refused before anything is made', async () => {
    const { deps, calls } = counting(compose(config(ON), {}));
    const app = createApp(deps);
    const res = await send(
      app,
      'POST',
      '/api/features',
      { title: 'T', clientToken: 'a' },
      { 'sec-fetch-site': 'cross-site' },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'cross_site' });
    expect(calls.createFeature).toBe(0);
  });

  test('a feature, then a slice under it, are made and answered with their keys', async () => {
    const { deps, calls } = counting(compose(config(ON), {}));
    const app = createApp(deps);
    const feature = await send(app, 'POST', '/api/features', {
      title: '  A new feature ',
      clientToken: 'f1',
    });
    expect(feature.status).toBe(200);
    const { key } = AuthoredResponseSchema.parse(await feature.json());
    const slice = await send(app, 'POST', `/api/features/${key}/slices`, {
      title: 'First cut',
      outcome: 'A person can do it',
      clientToken: 's1',
    });
    expect(slice.status).toBe(200);
    const made = AuthoredResponseSchema.parse(await slice.json());
    expect(made.key).not.toBe(key);
    expect(calls.createFeature).toBe(1);
    expect(calls.createSlice).toBe(1);
    const edited = await send(app, 'PATCH', `/api/slices/${made.key}`, { outcome: 'Better outcome' });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toEqual({ key: made.key });
    const gone = await send(app, 'DELETE', `/api/slices/${made.key}`, { confirmKey: made.key });
    expect(gone.status).toBe(200);
    expect(await gone.json()).toEqual({ key: made.key });
    expect(calls.deleteSlice).toBe(1);
  });

  test('an empty or bad title is refused before the tracker is asked, and does not use up a try', async () => {
    const { deps, calls } = counting(compose(config(ON), {}));
    const app = createApp(deps);
    for (const title of ['', '   ', 'two\nlines']) {
      const res = await send(app, 'POST', '/api/features', { title, clientToken: 'a' });
      expect(res.status).toBe(400);
      const body = AuthoringRefusedResponseSchema.parse(await res.json());
      expect(body.code).toMatch(/^title_/);
      expect(body.reason.length).toBeGreaterThan(0);
    }
    const slice = await send(app, 'POST', '/api/features/FEAT-1/slices', {
      title: 'ok',
      outcome: ' ',
      clientToken: 'a',
    });
    expect(slice.status).toBe(400);
    expect((await slice.json()).code).toBe('outcome_empty');
    const noChange = await send(app, 'PATCH', '/api/slices/CLAIM-1', {});
    expect(noChange.status).toBe(400);
    expect((await noChange.json()).code).toBe('nothing_to_change');
    expect(calls).toEqual({ createFeature: 0, createSlice: 0, updateSlice: 0, deleteSlice: 0 });
  });

  test('a body that is not what the route takes is a bad request, and a non-JSON body is 415', async () => {
    const { deps, calls } = counting(compose(config(ON), {}));
    const app = createApp(deps);
    expect((await send(app, 'POST', '/api/features', { title: 'T' })).status).toBe(400);
    expect((await send(app, 'POST', '/api/features', { title: 5, clientToken: 'a' })).status).toBe(400);
    const plain = await app.request('/api/features', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    expect(plain.status).toBe(415);
    expect(calls.createFeature).toBe(0);
  });

  test('the same token twice by the same person makes one issue and gives the same answer', async () => {
    const { deps, calls } = counting(compose(config(ON), {}));
    const app = createApp(deps, { moves: { now: () => 1_000 } });
    const first = await send(app, 'POST', '/api/features', { title: 'Once', clientToken: 'same' });
    const again = await send(app, 'POST', '/api/features', { title: 'Once', clientToken: 'same' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(await first.json());
    expect(calls.createFeature).toBe(1);
    // Another token is another act.
    await send(app, 'POST', '/api/features', { title: 'Twice', clientToken: 'other' });
    expect(calls.createFeature).toBe(2);
  });

  test('two submits at once with one token also make one issue', async () => {
    const { deps, calls } = counting(compose(config(ON), {}));
    const app = createApp(deps);
    const both = await Promise.all([
      send(app, 'POST', '/api/features', { title: 'Once', clientToken: 'race' }),
      send(app, 'POST', '/api/features', { title: 'Once', clientToken: 'race' }),
    ]);
    const [a, b] = await Promise.all(both.map((r) => r.json()));
    expect(a).toEqual(b);
    expect(calls.createFeature).toBe(1);
  });

  test('after a minute the same token is a new act', async () => {
    const { deps, calls } = counting(compose(config(ON), {}));
    const now = { at: 1_000 };
    const app = createApp(deps, { moves: { now: () => now.at } });
    await send(app, 'POST', '/api/features', { title: 'Once', clientToken: 'same' });
    now.at += 61_000;
    await send(app, 'POST', '/api/features', { title: 'Once', clientToken: 'same' });
    expect(calls.createFeature).toBe(2);
  });

  test('a refused act is not remembered: the same token may be tried again', async () => {
    let n = 0;
    const { deps, calls } = counting(compose(config(ON), {}), () =>
      n++ === 0 ? new AuthoringRefusedError('busy') : new Error('unused'),
    );
    const app = createApp(deps);
    const first = await send(app, 'POST', '/api/features', { title: 'T', clientToken: 'x' });
    expect(first.status).toBe(429);
    await send(app, 'POST', '/api/features', { title: 'T', clientToken: 'x' });
    expect(calls.createFeature).toBe(2);
  });

  test('a wrong confirmKey deletes nothing and asks nothing of the tracker', async () => {
    const { deps, calls } = counting(compose(config(ON), {}));
    const app = createApp(deps);
    const res = await send(app, 'DELETE', '/api/slices/CLAIM-1', { confirmKey: 'CLAIM-2' });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('confirm_mismatch');
    const missing = await send(app, 'DELETE', '/api/slices/CLAIM-1', {});
    expect(missing.status).toBe(400);
    expect(calls.deleteSlice).toBe(0);
  });

  test('a refusal from the tracker is passed on as its code and our own reason, never its words', async () => {
    const { deps } = counting(compose(config(ON), {}), () => {
      const refused = new AuthoringRefusedError('not_allowed', 'Jira answered 403: SECRET-JIRA-TEXT');
      return refused;
    });
    const app = createApp(deps);
    const res = await send(app, 'POST', '/api/features', { title: 'T', clientToken: 'a' });
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(text).not.toContain('SECRET-JIRA-TEXT');
    const body = AuthoringRefusedResponseSchema.parse(JSON.parse(text));
    expect(body.code).toBe('not_allowed');
    expect(body.reason).toBe(new AuthoringRefusedError('not_allowed').reason);
  });

  test('a person with no connection is told to connect, as a move says', async () => {
    const { deps, calls } = counting({ ...compose(config(ON), {}), configuredAccount: null });
    const res = await send(createApp(deps), 'POST', '/api/features', { title: 'T', clientToken: 'a' });
    expect(res.status).toBe(409);
    const body = AuthoringRefusedResponseSchema.parse(await res.json());
    expect(body.code).toBe('not_connected');
    expect(calls.createFeature).toBe(0);
  });

  test('acts are counted against tracker.moves.perMinute', async () => {
    const cfg = config({ ...ON, moves: { ...MOVES, perMinute: 2 } });
    const { deps, calls } = counting(compose(cfg, {}));
    const app = createApp(deps, { moves: { now: () => 5_000 } });
    for (const t of ['a', 'b']) {
      expect((await send(app, 'POST', '/api/features', { title: 'T', clientToken: t })).status).toBe(200);
    }
    const third = await send(app, 'POST', '/api/features', { title: 'T', clientToken: 'c' });
    expect(third.status).toBe(429);
    expect((await third.json()).code).toBe('too_many_requests');
    expect(calls.createFeature).toBe(2);
  });

  describe('ordering the slices of a feature', () => {
    const rankedOf = async (deps: Deps, feature: string) => {
      const { slices } = await deps.tracker.listSlices({});
      return slices
        .filter((x) => x.featureKey === feature && x.rank !== null)
        .sort((a, b) => (a.rank as string).localeCompare(b.rank as string))
        .map((x) => x.key);
    };

    test('puts a slice before or after another of the same feature, with the person own credential', async () => {
      const deps = compose(config(ON), {});
      const app = createApp(deps);
      const before = await rankedOf(deps, 'CLAIM');
      expect(before.length).toBeGreaterThan(2);
      const last = before[before.length - 1] as string;
      const first = before[0] as string;
      const res = await send(app, 'POST', '/api/features/CLAIM/slices/order', { key: last, before: first });
      expect(res.status).toBe(200);
      expect(AuthoredResponseSchema.parse(await res.json()).key).toBe(last);
      expect((await rankedOf(deps, 'CLAIM'))[0]).toBe(last);
      const back = await send(app, 'POST', '/api/features/CLAIM/slices/order', { key: last, after: first });
      expect(back.status).toBe(200);
      expect((await rankedOf(deps, 'CLAIM'))[1]).toBe(last);
    });

    test('refuses a slice of another feature, in words, and asks nothing of the tracker', async () => {
      const deps = compose(config(ON), {});
      const app = createApp(deps);
      const own = (await rankedOf(deps, 'CLAIM'))[0] as string;
      const other = (await rankedOf(deps, 'QUOTE'))[0] as string;
      const before = await rankedOf(deps, 'QUOTE');
      for (const body of [
        { key: other, before: own },
        { key: own, after: other },
      ]) {
        const res = await send(app, 'POST', '/api/features/CLAIM/slices/order', body);
        expect(res.status).toBe(409);
        const refused = AuthoringRefusedResponseSchema.parse(await res.json());
        expect(refused.code).toBe('not_in_feature');
        expect(refused.reason).toMatch(/not a slice of this feature/);
      }
      expect(await rankedOf(deps, 'QUOTE')).toEqual(before);
    });

    test('refuses a body that is not exactly one place, a slice put by itself, and a slice not found', async () => {
      const app = createApp(compose(config(ON), {}));
      for (const body of [
        {},
        { key: 'CLAIM-1' },
        { key: 'CLAIM-1', before: 'CLAIM-2', after: 'CLAIM-3' },
        { key: 'CLAIM-1', before: 'CLAIM-1' },
        { key: 7, before: 'CLAIM-2' },
      ]) {
        const res = await send(app, 'POST', '/api/features/CLAIM/slices/order', body);
        expect(res.status, JSON.stringify(body)).toBe(400);
      }
      const gone = await send(app, 'POST', '/api/features/CLAIM/slices/order', {
        key: 'CLAIM-9999',
        before: 'CLAIM-1',
      });
      expect(gone.status).toBe(404);
    });

    test('is refused from another site, when not signed in, and past perMinute', async () => {
      const deps = compose(config({ ...ON, moves: { ...MOVES, perMinute: 1 } }), {});
      const ranked = await rankedOf(deps, 'CLAIM');
      const body = { key: ranked[1], before: ranked[0] };
      const path = '/api/features/CLAIM/slices/order';
      const app = createApp(deps, { moves: { now: () => 9_000 } });
      expect((await send(app, 'POST', path, body, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
      const signedOut = createApp({ ...deps, identity: { identify: async () => null } });
      expect((await send(signedOut, 'POST', path, body)).status).toBe(401);
      expect((await send(app, 'POST', path, body)).status).toBe(200);
      const second = await send(app, 'POST', path, { key: ranked[0], before: ranked[2] });
      expect(second.status).toBe(429);
    });
  });
});
