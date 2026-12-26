import { expect, test } from 'vitest';
import {
  PlatformHandoff,
  PlatformSignInConfigError,
  TenantPlatformSignIn,
  type TenantPlatformSignInOptions,
} from './platform-sign-in.js';

const SECRET = 'a-long-random-secret-that-is-at-least-32-chars';
const OTHER_SECRET = 'another-long-random-secret-of-at-least-32-chars';
const ADA = { id: 'ada-id', email: 'ada@acme.example', name: 'Ada', emailVerified: true };
const SIGN_IN_URL = 'https://join.rf.example/tenant-signin';

let clock = 1_000_000;
const now = () => clock;

function tenant(id: string, over: Partial<TenantPlatformSignInOptions> = {}) {
  let members = { emails: [] as string[], domains: [] as string[] };
  const flow = new TenantPlatformSignIn({
    tenant: id,
    secret: SECRET,
    signInUrl: SIGN_IN_URL,
    secure: true,
    sessionHours: 8,
    admins: () => ['ada@acme.example'],
    members: () => members,
    now,
    ...over,
  });
  return {
    flow,
    set: (next: Partial<typeof members>) => {
      members = { ...members, ...next };
    },
  };
}
const handoff = new PlatformHandoff(SECRET, { now });

/** The cookies as a browser sends them back. */
const jar = (setCookies: string[]): string =>
  setCookies
    .filter((line) => !/Max-Age=0/.test(line))
    .map((line) => line.split(';')[0])
    .join('; ');

/** Starts a sign-in at a tenant and returns what the browser would be sent and keep. */
async function begin(flow: TenantPlatformSignIn, returnTo?: string) {
  const step = await flow.begin(returnTo);
  const url = new URL(step.redirectTo);
  return { url, state: url.searchParams.get('state') as string, cookies: jar(step.setCookies), step };
}

test('a tenant sends the browser to the public host, with its own name and a fresh state, and keeps a login cookie', async () => {
  const { flow } = tenant('acme');
  const one = await begin(flow, '/first-run');
  expect(one.url.origin + one.url.pathname).toBe(SIGN_IN_URL);
  expect(one.url.searchParams.get('tenant')).toBe('acme');
  expect(one.state.length).toBeGreaterThanOrEqual(40);
  expect((await begin(flow)).state).not.toBe(one.state);
  const cookie = one.step.setCookies[0] ?? '';
  expect(cookie).toMatch(/^__Host-rangefinder_login_acme=/);
  expect(cookie).toMatch(/HttpOnly/);
  expect(cookie).toMatch(/SameSite=Lax/);
  expect(cookie).toMatch(/Secure/);
  expect(cookie).toMatch(/Path=\//);
  expect(cookie).not.toMatch(/Domain=/);
});

test('the whole round: the tenant starts, the public host answers with a token, the tenant makes a session and returns the person to where they were', async () => {
  const { flow } = tenant('acme');
  const started = await begin(flow, '/first-run');
  const code = handoff.issue('acme', started.state, ADA);
  const done = await flow.finish({ code, state: started.state }, started.cookies);
  if ('failed' in done) throw new Error(done.failed);
  expect(done.redirectTo).toBe('/first-run');
  const session = done.setCookies.find((line) => line.startsWith('__Host-rangefinder_session_acme='));
  expect(session).toMatch(/Max-Age=28800/);
  // The login cookie is cleared.
  expect(done.setCookies.some((line) => /^__Host-rangefinder_login_acme=;.*Max-Age=0/.test(line))).toBe(true);
  const user = await flow.identify({ headers: { cookie: jar(done.setCookies) }, remoteAddress: '' });
  expect(user).toMatchObject({ id: 'ada-id', email: 'ada@acme.example', name: 'Ada', emailVerified: true });
});

test('a person who is not a member is not let in, but is known as signed in and not a member, by their own address only', async () => {
  const { flow, set } = tenant('acme');
  const started = await begin(flow, '/first-run');
  const code = handoff.issue('acme', started.state, { ...ADA, email: 'eve@elsewhere.example' });
  const done = await flow.finish({ code, state: started.state }, started.cookies);
  if ('failed' in done) throw new Error(done.failed);
  const cookie = jar(done.setCookies);
  // The session opens nothing: no user, and the address is said apart from "not signed in".
  expect(await flow.identify({ headers: { cookie }, remoteAddress: '' })).toBeNull();
  expect(flow.declined(cookie)).toBe('eve@elsewhere.example');
  // Nobody with no session, and nobody who is let in, is a person who was turned away.
  expect(flow.declined(undefined)).toBeNull();
  expect(flow.declined('rangefinder_session_acme=junk')).toBeNull();
  // Adding her to the list lets her in at once, and she is no longer turned away.
  set({ emails: ['eve@elsewhere.example'] });
  expect(await flow.identify({ headers: { cookie }, remoteAddress: '' })).toMatchObject({
    email: 'eve@elsewhere.example',
  });
  expect(flow.declined(cookie)).toBeNull();
});

test('a session made for one tenant says nothing at another tenant', async () => {
  const one = tenant('acme');
  const other = tenant('globex');
  const started = await begin(one.flow);
  const code = handoff.issue('acme', started.state, { ...ADA, email: 'eve@elsewhere.example' });
  const done = await one.flow.finish({ code, state: started.state }, started.cookies);
  if ('failed' in done) throw new Error(done.failed);
  expect(other.flow.declined(jar(done.setCookies))).toBeNull();
});

test('members come in by address or by domain, whatever the letter case, and not by a subdomain or a look-alike', async () => {
  const { flow, set } = tenant('acme');
  const tryIn = async (email: string) => {
    const started = await begin(flow);
    const code = handoff.issue('acme', started.state, { ...ADA, email });
    const done = await flow.finish({ code, state: started.state }, started.cookies);
    if ('failed' in done) return false;
    return (await flow.identify({ headers: { cookie: jar(done.setCookies) }, remoteAddress: '' })) !== null;
  };
  expect(await tryIn('bob@acme.example')).toBe(false);
  set({ emails: ['Bob@Acme.Example'] });
  expect(await tryIn('bob@acme.example')).toBe(true);
  expect(await tryIn('BOB@ACME.EXAMPLE')).toBe(true);
  expect(await tryIn('rob@acme.example')).toBe(false);
  set({ emails: [], domains: ['acme.example'] });
  expect(await tryIn('anyone@acme.example')).toBe(true);
  expect(await tryIn('anyone@sub.acme.example')).toBe(false);
  expect(await tryIn('anyone@acme.example.evil.example')).toBe(false);
  expect(await tryIn('anyone@evilacme.example')).toBe(false);
});

test('an address the provider does not vouch for gets nowhere, even when it is on the list', async () => {
  const { flow } = tenant('acme');
  const started = await begin(flow);
  const code = handoff.issue('acme', started.state, { ...ADA, emailVerified: false });
  expect(await flow.finish({ code, state: started.state }, started.cookies)).toMatchObject({
    failed: 'this account is not allowed in',
  });
});

test('taking someone off the list ends their session at once, and adding them back restores it', async () => {
  const { flow, set } = tenant('acme', { admins: () => [] });
  set({ emails: ['ada@acme.example'] });
  const started = await begin(flow);
  const done = await flow.finish(
    { code: handoff.issue('acme', started.state, ADA), state: started.state },
    started.cookies,
  );
  if ('failed' in done) throw new Error(done.failed);
  const cookie = jar(done.setCookies);
  expect(await flow.identify({ headers: { cookie }, remoteAddress: '' })).not.toBeNull();
  set({ emails: [] });
  expect(await flow.identify({ headers: { cookie }, remoteAddress: '' })).toBeNull();
  set({ emails: ['ada@acme.example'] });
  expect(await flow.identify({ headers: { cookie }, remoteAddress: '' })).not.toBeNull();
});

test('a token made for one tenant is no use at another, even with the same secret and the same state', async () => {
  const acme = tenant('acme').flow;
  const globex = tenant('globex', { admins: () => ['ada@acme.example'] }).flow;
  const a = await begin(acme);
  const stolen = handoff.issue('acme', a.state, ADA);
  // The attacker starts a sign-in at globex and replays acme's token with globex's own state: refused.
  const g = await begin(globex);
  expect(await globex.finish({ code: stolen, state: g.state }, g.cookies)).toMatchObject({
    failed: 'the provider sent something we would not accept',
  });
  // Even if the attacker could make the state the same (they cannot), the key differs.
  expect(await globex.finish({ code: stolen, state: a.state }, a.cookies)).toMatchObject({
    failed: expect.any(String),
  });
});

test('a session cookie of one tenant is not one at another', async () => {
  const acme = tenant('acme').flow;
  const globex = tenant('globex', { admins: () => ['ada@acme.example'] }).flow;
  const a = await begin(acme);
  const done = await acme.finish({ code: handoff.issue('acme', a.state, ADA), state: a.state }, a.cookies);
  if ('failed' in done) throw new Error(done.failed);
  const cookie = jar(done.setCookies);
  expect(await acme.identify({ headers: { cookie }, remoteAddress: '' })).not.toBeNull();
  expect(await globex.identify({ headers: { cookie }, remoteAddress: '' })).toBeNull();
  // Renamed to globex's cookie name: the key is acme's, so it fails.
  const renamed = cookie.replace('rangefinder_session_acme', 'rangefinder_session_globex');
  expect(await globex.identify({ headers: { cookie: renamed }, remoteAddress: '' })).toBeNull();
});

test('a token is for one attempt: another state, a state with no login cookie, or a login cookie of another attempt fails', async () => {
  const { flow } = tenant('acme');
  const one = await begin(flow);
  const two = await begin(flow);
  const code = handoff.issue('acme', one.state, ADA);
  expect(await flow.finish({ code, state: two.state }, two.cookies)).toMatchObject({
    failed: expect.any(String),
  });
  expect(await flow.finish({ code, state: one.state }, two.cookies)).toMatchObject({
    failed: expect.any(String),
  });
  expect(await flow.finish({ code, state: one.state }, undefined)).toMatchObject({
    failed: 'sign-in was not started here, took too long, or was used twice',
  });
  expect(await flow.finish({ code, state: undefined }, one.cookies)).toMatchObject({
    failed: expect.any(String),
  });
});

test('a token lasts a minute and a login lasts ten', async () => {
  const { flow } = tenant('acme');
  const one = await begin(flow);
  const code = handoff.issue('acme', one.state, ADA);
  clock += 61_000;
  expect(await flow.finish({ code, state: one.state }, one.cookies)).toMatchObject({
    failed: expect.any(String),
  });
  const two = await begin(flow);
  const fresh = handoff.issue('acme', two.state, ADA);
  clock += 11 * 60_000;
  expect(await flow.finish({ code: fresh, state: two.state }, two.cookies)).toMatchObject({
    failed: 'sign-in was not started here, took too long, or was used twice',
  });
});

test('a session ends when it is old, whatever the cookie says', async () => {
  const { flow } = tenant('acme', { sessionHours: 1 });
  const one = await begin(flow);
  const done = await flow.finish(
    { code: handoff.issue('acme', one.state, ADA), state: one.state },
    one.cookies,
  );
  if ('failed' in done) throw new Error(done.failed);
  const cookie = jar(done.setCookies);
  expect(await flow.identify({ headers: { cookie }, remoteAddress: '' })).not.toBeNull();
  clock += 3_601_000;
  expect(await flow.identify({ headers: { cookie }, remoteAddress: '' })).toBeNull();
});

test('a token made with another secret, a tampered token, a login cookie made as a session, and junk are all refused', async () => {
  const { flow } = tenant('acme');
  const one = await begin(flow);
  const foreign = new PlatformHandoff(OTHER_SECRET, { now }).issue('acme', one.state, ADA);
  expect(await flow.finish({ code: foreign, state: one.state }, one.cookies)).toMatchObject({
    failed: expect.any(String),
  });
  const good = handoff.issue('acme', one.state, ADA);
  const [body = '', mac = ''] = good.split('.');
  const forged = Buffer.from(
    JSON.stringify({
      ...JSON.parse(Buffer.from(body, 'base64url').toString()),
      email: 'eve@elsewhere.example',
    }),
  ).toString('base64url');
  expect(await flow.finish({ code: `${forged}.${mac}`, state: one.state }, one.cookies)).toMatchObject({
    failed: expect.any(String),
  });
  for (const junk of ['', 'x', 'a.b', 'a.b.c', '.', `${body}.`, 'x'.repeat(5000)]) {
    expect(await flow.finish({ code: junk, state: one.state }, one.cookies)).toMatchObject({
      failed: expect.any(String),
    });
  }
  // The login cookie, offered as a session cookie, is not one: the purpose is signed in.
  const login = one.cookies.replace('rangefinder_login_acme', 'rangefinder_session_acme');
  expect(await flow.identify({ headers: { cookie: login }, remoteAddress: '' })).toBeNull();
  expect(await flow.identify({ headers: {}, remoteAddress: '' })).toBeNull();
  expect(
    await flow.identify({ headers: { cookie: '__Host-rangefinder_session_acme=junk' }, remoteAddress: '' }),
  ).toBeNull();
});

test('the provider reporting an error is a refusal', async () => {
  const { flow } = tenant('acme');
  const one = await begin(flow);
  expect(await flow.finish({ error: 'access_denied', state: one.state }, one.cookies)).toMatchObject({
    failed: 'the provider refused the sign-in',
  });
  expect(await flow.finish({ state: one.state }, one.cookies)).toMatchObject({
    failed: 'the provider refused the sign-in',
  });
});

test('only a path on the tenant itself can be returned to', async () => {
  const { flow } = tenant('acme');
  for (const bad of ['https://evil.example/', '//evil.example', '/\\evil', '/auth/login']) {
    const one = await begin(flow, bad);
    const done = await flow.finish(
      { code: handoff.issue('acme', one.state, ADA), state: one.state },
      one.cookies,
    );
    if ('failed' in done) throw new Error(done.failed);
    expect(done.redirectTo, bad).toBe('/');
  }
});

test('sign-out clears both cookies, and without https the cookies are plain but still HttpOnly', async () => {
  const { flow } = tenant('acme');
  expect(flow.end().every((line) => /Max-Age=0/.test(line))).toBe(true);
  const plain = tenant('acme', { secure: false }).flow;
  const one = await plain.begin(undefined);
  expect(one.setCookies[0]).toMatch(/^rangefinder_login_acme=/);
  expect(one.setCookies[0]).not.toMatch(/Secure/);
  expect(one.setCookies[0]).toMatch(/HttpOnly/);
});

test('a short secret and a bad tenant name are refused, and say nothing of the secret', () => {
  expect(() => new PlatformHandoff('short')).toThrow(PlatformSignInConfigError);
  expect(() => tenant('acme', { secret: 'short' })).toThrow(/at least 32 characters/);
  expect(() => tenant('Bad_Name')).toThrow(PlatformSignInConfigError);
  try {
    new PlatformHandoff('short');
  } catch (error) {
    expect((error as Error).message).not.toContain("short'");
  }
});

test('two cookies of one name are ambiguous, and so are none', async () => {
  const { flow } = tenant('acme');
  const one = await begin(flow);
  const done = await flow.finish(
    { code: handoff.issue('acme', one.state, ADA), state: one.state },
    one.cookies,
  );
  if ('failed' in done) throw new Error(done.failed);
  const cookie = jar(done.setCookies);
  expect(await flow.identify({ headers: { cookie: `${cookie}; ${cookie}` }, remoteAddress: '' })).toBeNull();
});

test('a look-alike letter that Unicode lower-cases to an ASCII one is not that letter (Kelvin sign)', async () => {
  const { flow, set } = tenant('acme', { admins: () => ['kim@acme.example'] });
  set({ domains: ['kcorp.example'], emails: ['kay@acme.example'] });
  for (const email of ['\u212Aim@acme.example', '\u212Aay@acme.example', 'x@\u212Acorp.example']) {
    const started = await begin(flow);
    const code = handoff.issue('acme', started.state, { ...ADA, email });
    const done = await flow.finish({ code, state: started.state }, started.cookies);
    if ('failed' in done) throw new Error(done.failed);
    expect(
      await flow.identify({ headers: { cookie: jar(done.setCookies) }, remoteAddress: '' }),
      email,
    ).toBeNull();
  }
});
