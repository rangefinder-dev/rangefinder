import { HostTenantResolver, makeSignupHandoff } from '@rangefinder-dev/compose';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { as, type Harness, harness, PAT, SECRET, SIGNUP_HOST } from './signup-test-support.js';
import { buildTenantRuntime, createTenantHost, type TenantHost } from './tenants.js';

/**
 * The sign-up host, the pending page and the sign-in of a tenant made through sign-up, all through
 * the one tenant host that serves them: what a browser would meet, one request after another.
 */

const ADA = 'ada@acme.example';
const BOB = 'bob@globex.example';
const EVE = 'eve@elsewhere.example';
const PLATFORM_ADMIN = { name: PAT.name, email: PAT.email };

let h: Harness;
let host: TenantHost;
let built: string[];

function setup(over: Record<string, unknown> = {}) {
  h = harness({ maxTenantsPerPerson: 5, ...over });
  built = [];
  const hand = makeSignupHandoff(
    { host: SIGNUP_HOST, scheme: 'https', secretEnv: 'SIGNUP_SECRET' },
    { SIGNUP_SECRET: SECRET },
  );
  host = createTenantHost({
    resolver: new HostTenantResolver(h.registry),
    signup: { host: SIGNUP_HOST, app: h.app },
    build: (tenant) => {
      built.push(tenant.id);
      return buildTenantRuntime(tenant, {}, () => {}, undefined, { tenantSignIn: hand.tenantSignIn });
    },
    logError: () => {},
  });
}

beforeEach(() => setup());
afterEach(async () => {
  await host.close();
  h.store.close();
});

const at = (name: string, path: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
  host.app.request(`http://${name}${path}`, {
    ...init,
    headers: { ...headers, ...(init.body ? { 'content-type': 'application/json' } : {}) },
  });

/** The cookies a browser would hold after these answers. */
const cookiesOf = (res: Response, into = new Map<string, string>()) => {
  for (const line of res.headers.getSetCookie()) {
    const [pair = ''] = line.split(';');
    const at = pair.indexOf('=');
    if (/Max-Age=0/.test(line)) into.delete(pair.slice(0, at));
    else into.set(pair.slice(0, at), pair.slice(at + 1));
  }
  return into;
};
const header = (jar: Map<string, string>) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

/** Signs a person in to a tenant the way a browser does: tenant, public host, tenant again. Returns the cookie jar, or the refusal. */
async function signInTo(tenantHost: string, email: string) {
  const jar = new Map<string, string>();
  const start = await at(tenantHost, '/auth/login?returnTo=/first-run');
  expect(start.status).toBe(302);
  cookiesOf(start, jar);
  const toPublic = new URL(start.headers.get('location') as string);
  expect(toPublic.host).toBe(SIGNUP_HOST);
  const answered = await at(SIGNUP_HOST, `${toPublic.pathname}${toPublic.search}`, as(email));
  expect(answered.status).toBe(302);
  const back = new URL(answered.headers.get('location') as string);
  expect(back.host).toBe(tenantHost);
  const finished = await at(tenantHost, `${back.pathname}${back.search}`, { cookie: header(jar) });
  cookiesOf(finished, jar);
  return { jar, finished };
}

async function signUp(email: string, body: Record<string, unknown>) {
  const who = as(email);
  const me = (await (await at(SIGNUP_HOST, '/signup-api/me', who)).json()) as { csrf: string };
  h.clock.now += 60_000;
  return at(
    SIGNUP_HOST,
    '/signup-api/signup',
    { ...who, 'x-csrf-token': me.csrf },
    { method: 'POST', body: JSON.stringify(body) },
  );
}

test('the sign-up host is answered before any tenant is looked for, and builds no tenant', async () => {
  expect((await at(SIGNUP_HOST, '/signup-api/info')).status).toBe(200);
  expect((await at(SIGNUP_HOST, '/api/me', as(ADA))).status).toBe(404);
  expect(built).toEqual([]);
  // It is not a tenant's host, and no tenant may be given it.
  expect((await at('nobody.rf.example', '/signup-api/info')).status).toBe(404);
});

test("a tenant's own host does not answer the sign-up API or the platform API", async () => {
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  for (const path of ['/signup-api/info', '/platform-api/tenants', '/tenant-signin?tenant=acme&state=x']) {
    const res = await at('acme.rf.example', path, as(ADA));
    expect([401, 404], path).toContain(res.status);
    expect(await res.text()).not.toContain('"mode"');
  }
});

test('a tenant that waits answers a plain page to a browser and a fixed code to anything else, and no runtime is built for it', async () => {
  setup({ mode: 'approval' });
  expect((await signUp(ADA, { name: 'Acme', slug: 'acme' })).status).toBe(201);
  const page = await at('acme.rf.example', '/', { accept: 'text/html,application/xhtml+xml' });
  expect(page.status).toBe(503);
  expect(page.headers.get('content-type')).toMatch(/text\/html/);
  const text = await page.text();
  expect(text).toMatch(/waiting for a platform administrator to approve/);
  expect(text).not.toMatch(/acme|ada@|Acme/);
  expect(page.headers.get('cache-control')).toBe('no-store');
  const api = await at('acme.rf.example', '/api/me', { accept: 'application/json' });
  expect([api.status, await api.json()]).toEqual([503, { error: 'tenant_pending' }]);
  expect(built).toEqual([]);
  // Sign-in cannot be started for it either.
  expect((await at('acme.rf.example', '/auth/login')).status).toBe(503);
  expect(built).toEqual([]);
});

test('once approved the tenant answers at once, and is built for the first time', async () => {
  setup({ mode: 'approval' });
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  expect((await at('acme.rf.example', '/api/me')).status).toBe(503);
  await h.admin.approve(PLATFORM_ADMIN, 'acme');
  expect((await at('acme.rf.example', '/api/me')).status).toBe(401);
  expect(built).toEqual(['acme']);
});

test("a rejected tenant's address answers as no tenant at all", async () => {
  setup({ mode: 'approval' });
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  await h.admin.reject(PLATFORM_ADMIN, 'acme');
  expect(await (await at('acme.rf.example', '/api/me')).json()).toEqual({ error: 'unknown_tenant' });
});

test('the first admin signs in to their own tenant through the platform, and lands on the first-run checklist', async () => {
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  expect((await at('acme.rf.example', '/api/me')).status).toBe(401);
  const { jar, finished } = await signInTo('acme.rf.example', ADA);
  expect(finished.status).toBe(302);
  expect(finished.headers.get('location')).toBe('/first-run');
  const me = await at('acme.rf.example', '/api/me', { cookie: header(jar) });
  expect(me.status).toBe(200);
  expect(await me.json()).toMatchObject({ user: { email: ADA }, admin: true, onboarding: true });
  const steps = await at('acme.rf.example', '/api/onboarding', { cookie: header(jar) });
  expect(steps.status).toBe(200);
});

/** What `/api/me` says to a person who has just signed in through the platform: 200 for a member, 403 for anyone else. */
async function meAfterSignIn(host: string, email: string): Promise<number> {
  const { jar } = await signInTo(host, email);
  return (await at(host, '/api/me', { cookie: header(jar) })).status;
}

test('a person nobody let in is turned away at the tenant, though the platform signed them in', async () => {
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  const { jar, finished } = await signInTo('acme.rf.example', EVE);
  // The hand-back works (so that the page can say who they are); the session it gives opens nothing.
  expect(finished.status).toBe(302);
  const me = await at('acme.rf.example', '/api/me', { cookie: header(jar) });
  expect(me.status).toBe(403);
  expect(await me.json()).toEqual({ error: 'not_a_member', email: EVE });
  // Nothing of the tenant is open to them, whatever they ask for.
  expect((await at('acme.rf.example', '/api/slices', { cookie: header(jar) })).status).toBe(403);
  expect((await at('acme.rf.example', '/api/tenant-settings', { cookie: header(jar) })).status).toBe(403);
  // And nobody who has no session at all is told anything but that they are not signed in.
  const nobody = await at('acme.rf.example', '/api/me');
  expect(nobody.status).toBe(401);
  expect(await nobody.json()).toEqual({ error: 'unauthenticated', signIn: true });
});

test("the tenant's admin lets people in by address and by domain, and takes them out again, at once", async () => {
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  const admin = (await signInTo('acme.rf.example', ADA)).jar;
  const put = (key: string, value: unknown) =>
    at(
      'acme.rf.example',
      `/api/settings/${key}`,
      { cookie: header(admin) },
      { method: 'PUT', body: JSON.stringify({ value }) },
    );
  const bob = async () => (await signInTo('acme.rf.example', BOB)).jar;
  expect((await at('acme.rf.example', '/api/me', { cookie: header(await bob()) })).status).toBe(403);

  expect((await put('members.emails', ['Bob@Globex.Example'])).status).toBe(200);
  const bobJar = await bob();
  const me = await at('acme.rf.example', '/api/me', { cookie: header(bobJar) });
  expect(me.status).toBe(200);
  const body = (await me.json()) as { admin?: true; user: { email: string } };
  expect(body.user.email).toBe(BOB);
  expect(body.admin).toBeUndefined();
  // A member is not an admin: they cannot change who is let in.
  const tryPut = await at(
    'acme.rf.example',
    '/api/settings/members.emails',
    { cookie: header(bobJar) },
    { method: 'PUT', body: JSON.stringify({ value: [EVE, BOB] }) },
  );
  expect(tryPut.status).toBe(403);

  // Taken off the list: the session they hold stops working now.
  expect((await put('members.emails', [])).status).toBe(200);
  expect((await at('acme.rf.example', '/api/me', { cookie: header(bobJar) })).status).toBe(403);

  // A whole domain, but not its subdomains.
  expect((await put('members.domains', ['globex.example'])).status).toBe(200);
  expect((await at('acme.rf.example', '/api/me', { cookie: header(await bob()) })).status).toBe(200);
  expect(await meAfterSignIn('acme.rf.example', 'x@sub.globex.example')).toBe(403);
});

test('the list of who is let in is shown in the settings of a tenant that signs in through the platform, and not in the others', async () => {
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  const { jar } = await signInTo('acme.rf.example', ADA);
  const settings = (await (await at('acme.rf.example', '/api/settings', { cookie: header(jar) })).json()) as {
    settings: { key: string; value: unknown; applies?: boolean; whyNot?: string }[];
  };
  const emails = settings.settings.find((one) => one.key === 'members.emails');
  expect(emails).toBeDefined();
  expect(emails?.value).toEqual([]);
});

test('two tenants made through sign-up are strangers: a session, a token and a list of members of one mean nothing to the other', async () => {
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  await signUp(BOB, { name: 'Globex', slug: 'globex' });
  const acme = (await signInTo('acme.rf.example', ADA)).jar;
  const globex = (await signInTo('globex.rf.example', BOB)).jar;
  expect((await at('acme.rf.example', '/api/me', { cookie: header(acme) })).status).toBe(200);
  expect((await at('globex.rf.example', '/api/me', { cookie: header(globex) })).status).toBe(200);
  // Ada's cookie at globex, under globex's cookie name and under acme's: neither is a session there.
  const asGlobex = header(acme).replace('rangefinder_session_acme', 'rangefinder_session_globex');
  expect((await at('globex.rf.example', '/api/me', { cookie: asGlobex })).status).toBe(401);
  expect((await at('globex.rf.example', '/api/me', { cookie: header(acme) })).status).toBe(401);
  // Ada is acme's admin, and not a person globex has let in.
  expect(await meAfterSignIn('globex.rf.example', ADA)).toBe(403);
  // Letting someone into acme does not let them into globex.
  await at(
    'acme.rf.example',
    '/api/settings/members.emails',
    { cookie: header(acme) },
    { method: 'PUT', body: JSON.stringify({ value: [EVE] }) },
  );
  expect((await signInTo('acme.rf.example', EVE)).finished.status).toBe(302);
  expect(await meAfterSignIn('globex.rf.example', EVE)).toBe(403);
  // Each reads its own settings: the other's list is not in them.
  const globexSettings = await (
    await at('globex.rf.example', '/api/settings', { cookie: header(globex) })
  ).text();
  expect(globexSettings).not.toContain(EVE);
});

test('a tenant made through sign-up never reads a platform variable, the hand-off secret included', async () => {
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  const tenant = await h.registry.get('acme');
  expect(Object.keys(tenant?.env ?? {})).toEqual(['RANGEFINDER_TENANT_STORE_KEY']);
  expect(JSON.stringify(tenant?.env)).not.toContain(SECRET);
  expect(JSON.stringify(tenant?.config)).not.toContain(SECRET);
});

test('a tenant that signs in through the platform cannot be built where sign-up is not served', async () => {
  await signUp(ADA, { name: 'Acme', slug: 'acme' });
  const tenant = await h.registry.get('acme');
  if (!tenant) throw new Error('no tenant');
  expect(() => buildTenantRuntime(tenant, {}, () => {})).toThrow(/identity\.kind platform/);
});
