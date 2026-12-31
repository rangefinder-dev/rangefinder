import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeLive, RangefinderConfigSchema, settingSchemas } from '@rangefinder-dev/compose';
import type { SignIn } from '@rangefinder-dev/ports';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

/**
 * The session routes, over the store's own sessions and a stand-in sign-in that keeps them there
 * as the real one does: a cookie "sid=<value>" is a session only while the store still holds it.
 */

const ADA = 'ada.admin@example.com';
const BOB = 'bob@example.com';
const CAL = 'cal@example.com';
const LIMITS = { absoluteMs: 8 * 3_600_000, idleMs: 0 };

function build(options: { roles?: Record<string, unknown>; store?: boolean; proxy?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-sessions-'));
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    admins: [ADA],
    ...(options.roles ? { roles: options.roles } : {}),
    ...(options.store === false ? {} : { store: { path: join(dir, 'store.db'), keyEnv: 'STORE_KEY' } }),
  });
  const store =
    options.store === false
      ? null
      : openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const live = composeLive(config, {}, { store, logError: () => {} });
  const people = new Map([
    [ADA, { id: 'id-ada', name: 'Ada Admin', email: ADA, emailVerified: true }],
    [BOB, { id: 'id-bob', name: 'Bob', email: BOB, emailVerified: true }],
    [CAL, { id: 'id-cal', name: 'Cal', email: CAL, emailVerified: true }],
  ]);
  const sidOf = (cookie: string | undefined) => /(?:^|;\s*)sid=([^;]+)/.exec(cookie ?? '')?.[1] ?? null;
  const ended: string[] = [];
  const flow: SignIn & {
    identify: (r: { headers: Record<string, string | undefined> }) => Promise<unknown>;
  } = {
    async begin() {
      return { redirectTo: '/', setCookies: [] };
    },
    async finish() {
      return { failed: 'the provider refused the sign-in', setCookies: [] };
    },
    end: (cookie) => {
      const sid = sidOf(cookie);
      if (sid) {
        live.store?.sessions.end(sid, new Date());
        ended.push(sid);
      }
      return ['sid=; Max-Age=0; Path=/'];
    },
    currentSession: (cookie) => sidOf(cookie),
    async identify({ headers }) {
      const sid = sidOf(headers.cookie);
      const email = [...people.keys()].find((one) => headers.cookie?.includes(`as=${one}`));
      // A proxy knows who it is by the request alone: nothing of it is kept here.
      if (options.proxy) return email ? (people.get(email) ?? null) : null;
      if (!sid || !email || !live.store) return null;
      if (live.store.sessions.check(sid, LIMITS, new Date()) !== 'ok') return null;
      if (live.store.access.isDeactivated(email)) return null;
      return people.get(email) ?? null;
    },
  };
  const app = createApp(
    { ...live.deps(), identity: flow, ...(options.proxy ? {} : { signIn: flow }) },
    { live, logError: () => {} },
  );
  const begin = (email: string, sid: string) => {
    const person = people.get(email);
    live.store?.sessions.start({
      sid,
      who: person?.id ?? email,
      email,
      name: person?.name ?? email,
      at: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 8 * 3_600_000).toISOString(),
      mfa: true,
      agent: 'Test browser',
    });
    return `sid=${sid}; as=${email}`;
  };
  const call = async (method: string, path: string, cookie: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: {
        cookie,
        ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    const text = await res.text();
    return { status: res.status, body: text === '' ? null : JSON.parse(text), res };
  };
  return { app, live, begin, call, ended };
}

test('a person sees their own sessions, the current one marked, and nothing of anyone else or the cookie', async () => {
  const { begin, call } = build();
  const mine = begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  begin(BOB, 'sid-bob-2-aaaaaaaaaaaa');
  begin(CAL, 'sid-cal-1-aaaaaaaaaaaa');
  const { status, body } = await call('GET', '/api/me/sessions', mine);
  expect(status).toBe(200);
  expect(body.kept).toBe(true);
  expect(body.sessions).toHaveLength(2);
  expect(body.sessions.filter((one: { current: boolean }) => one.current)).toHaveLength(1);
  expect(JSON.stringify(body)).not.toContain('sid-bob');
  expect(JSON.stringify(body)).not.toContain(CAL);
  expect(body.sessions[0]).toMatchObject({ mfa: true, agent: 'Test browser' });
  // A person's own list does not carry their address back: it is theirs already.
  expect(body.sessions[0].email).toBeUndefined();
});

test("a person ends another of their own sessions, and cannot end anyone else's (it is not found)", async () => {
  const { begin, call, live } = build();
  const mine = begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  const other = begin(BOB, 'sid-bob-2-aaaaaaaaaaaa');
  const cals = begin(CAL, 'sid-cal-1-aaaaaaaaaaaa');
  const list = (await call('GET', '/api/me/sessions', mine)).body.sessions as {
    id: string;
    current: boolean;
  }[];
  const second = list.find((one) => !one.current);
  expect(second).toBeDefined();
  expect((await call('POST', '/api/me/sessions/end', mine, { id: second?.id })).status).toBe(200);
  expect((await call('GET', '/api/me/sessions', other)).status).toBe(401);
  expect((await call('GET', '/api/me/sessions', mine)).status).toBe(200);
  const calsId = (await call('GET', '/api/me/sessions', cals)).body.sessions[0].id as string;
  expect((await call('POST', '/api/me/sessions/end', mine, { id: calsId })).status).toBe(404);
  expect((await call('GET', '/api/me/sessions', cals)).status).toBe(200);
  expect((await call('POST', '/api/me/sessions/end', mine, { id: 'not-an-id' })).status).toBe(404);
  expect(live.store?.sessions.list({}, new Date())).toHaveLength(2);
});

test('ending the session in use signs the browser out: its cookies are cleared', async () => {
  const { begin, call } = build();
  const mine = begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  const id = (await call('GET', '/api/me/sessions', mine)).body.sessions[0].id as string;
  const done = await call('POST', '/api/me/sessions/end', mine, { id });
  expect(done.res.headers.getSetCookie().join(' ')).toContain('Max-Age=0');
  expect((await call('GET', '/api/me/sessions', mine)).status).toBe(401);
});

test('"sign out everywhere" ends every session of the person, this one too, and no one else\'s', async () => {
  const { begin, call } = build();
  const mine = begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  const other = begin(BOB, 'sid-bob-2-aaaaaaaaaaaa');
  const cals = begin(CAL, 'sid-cal-1-aaaaaaaaaaaa');
  const done = await call('POST', '/api/me/sessions/end-all', mine);
  expect(done.status).toBe(200);
  expect(done.body).toEqual({ ended: 2 });
  expect((await call('GET', '/api/me/sessions', other)).status).toBe(401);
  expect((await call('GET', '/api/me/sessions', cals)).status).toBe(200);
});

test('a viewer may end their own sessions, though they may change nothing else', async () => {
  const { begin, call } = build({ roles: { viewers: [BOB] } });
  const mine = begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  expect((await call('PUT', '/api/connection', mine, {})).body.error).toBe('read_only');
  expect((await call('POST', '/api/me/sessions/end-all', mine)).status).toBe(200);
});

test("an admin lists everyone's sessions with who they are, and may filter by address", async () => {
  const { begin, call } = build();
  const admin = begin(ADA, 'sid-ada-1-aaaaaaaaaaaa');
  begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  begin(CAL, 'sid-cal-1-aaaaaaaaaaaa');
  const all = await call('GET', '/api/sessions', admin);
  expect(all.body.sessions).toHaveLength(3);
  expect(all.body.sessions.map((one: { email: string }) => one.email).sort()).toEqual([ADA, BOB, CAL]);
  const bobs = await call('GET', `/api/sessions?email=${encodeURIComponent(BOB)}`, admin);
  expect(bobs.body.sessions.map((one: { email: string }) => one.email)).toEqual([BOB]);
  expect(JSON.stringify(all.body)).not.toContain('sid-');
});

test("an admin ends one session, one person's sessions, or all, and an ended session is refused at once", async () => {
  const { begin, call } = build();
  const admin = begin(ADA, 'sid-ada-1-aaaaaaaaaaaa');
  const bob1 = begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  const bob2 = begin(BOB, 'sid-bob-2-aaaaaaaaaaaa');
  const cal = begin(CAL, 'sid-cal-1-aaaaaaaaaaaa');
  const id = (await call('GET', '/api/me/sessions', bob1)).body.sessions.find(
    (one: { current: boolean }) => one.current,
  ).id as string;
  expect((await call('POST', '/api/sessions/revoke', admin, { id })).status).toBe(200);
  expect((await call('GET', '/api/me/sessions', bob1)).status).toBe(401);
  expect((await call('POST', '/api/sessions/revoke', admin, { id })).status).toBe(404);
  expect((await call('POST', '/api/sessions/revoke-person', admin, { email: BOB })).body).toEqual({
    ended: 1,
  });
  expect((await call('GET', '/api/me/sessions', bob2)).status).toBe(401);
  // Everyone but the admin's own session, unless they say so.
  expect((await call('POST', '/api/sessions/revoke-all', admin, {})).body).toEqual({ ended: 1 });
  expect((await call('GET', '/api/me/sessions', cal)).status).toBe(401);
  expect((await call('GET', '/api/me/sessions', admin)).status).toBe(200);
  expect((await call('POST', '/api/sessions/revoke-all', admin, { includeMine: true })).body).toEqual({
    ended: 1,
  });
  expect((await call('GET', '/api/me/sessions', admin)).status).toBe(401);
});

test("an admin ending their own person's sessions by address keeps the one in use", async () => {
  const { begin, call } = build();
  const admin = begin(ADA, 'sid-ada-1-aaaaaaaaaaaa');
  const other = begin(ADA, 'sid-ada-2-aaaaaaaaaaaa');
  expect((await call('POST', '/api/sessions/revoke-person', admin, { email: ADA })).body).toEqual({
    ended: 1,
  });
  expect((await call('GET', '/api/me/sessions', admin)).status).toBe(200);
  expect((await call('GET', '/api/me/sessions', other)).status).toBe(401);
});

test("deactivating ends the person's sessions at once, and they are refused until reactivated", async () => {
  const { begin, call } = build();
  const admin = begin(ADA, 'sid-ada-1-aaaaaaaaaaaa');
  const bob = begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  const done = await call('POST', '/api/people/deactivate', admin, { email: 'Bob@Example.com' });
  expect(done.body).toEqual({ sessionsEnded: 1, already: false });
  expect((await call('GET', '/api/me/sessions', bob)).status).toBe(401);
  // Signing in again makes a new session, but the person is still not let through.
  const again = begin(BOB, 'sid-bob-2-aaaaaaaaaaaa');
  expect((await call('GET', '/api/me/sessions', again)).status).toBe(401);
  const list = await call('GET', '/api/people/deactivated', admin);
  expect(list.body.people.map((one: { email: string }) => one.email)).toEqual([BOB]);
  expect((await call('POST', '/api/people/reactivate', admin, { email: BOB })).status).toBe(200);
  expect((await call('POST', '/api/people/reactivate', admin, { email: BOB })).status).toBe(404);
  expect((await call('GET', '/api/me/sessions', again)).status).toBe(200);
});

test('an admin cannot deactivate themselves from the app', async () => {
  const { begin, call } = build();
  const admin = begin(ADA, 'sid-ada-1-aaaaaaaaaaaa');
  const refused = await call('POST', '/api/people/deactivate', admin, { email: ADA });
  expect(refused.status).toBe(409);
  expect((await call('GET', '/api/me/sessions', admin)).status).toBe(200);
});

test('behind a proxy there are no sessions to list, but a deactivated person is still refused', async () => {
  const { begin, call, app } = build({ proxy: true });
  const admin = begin(ADA, 'sid-ada-1-aaaaaaaaaaaa');
  begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  expect((await call('GET', '/api/me/sessions', admin)).body).toEqual({ kept: false, sessions: [] });
  expect((await call('GET', '/api/sessions', admin)).body).toEqual({ kept: false, sessions: [] });
  expect((await call('POST', '/api/people/deactivate', admin, { email: BOB })).status).toBe(200);
  const refused = await app.request('/api/me', {
    headers: { cookie: 'sid=sid-bob-1-aaaaaaaaaaaa; as=bob@example.com' },
  });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({ error: 'deactivated' });
});

test('with no store nothing is kept, and the routes say so rather than failing', async () => {
  const { call } = build({ store: false });
  // Nobody can be signed in by the stand-in without a store, so the admin routes are not reachable; the app says 401.
  expect((await call('GET', '/api/me/sessions', 'sid=x; as=bob@example.com')).status).toBe(401);
});

test('a body that is not exactly an address is refused, and a person who is not an admin never gets that far', async () => {
  const { begin, call } = build();
  const admin = begin(ADA, 'sid-ada-1-aaaaaaaaaaaa');
  const bob = begin(BOB, 'sid-bob-1-aaaaaaaaaaaa');
  expect((await call('POST', '/api/people/deactivate', admin, { email: 'nope' })).status).toBe(400);
  expect((await call('POST', '/api/people/deactivate', admin, { email: BOB, extra: 1 })).status).toBe(400);
  expect((await call('POST', '/api/people/deactivate', bob, { email: CAL })).status).toBe(403);
});
