// An end-to-end check of self-service sign-up on a multi-tenant deployment: a platform file with a
// `signup` section, a real listening server (the same wiring as "rangefinder serve --platform"),
// the platform's sign-in as signed assertions from a fake proxy, and real requests with the Host
// header chosen. People sign up, are signed in to their own tenants through the platform, let
// others in, and nothing of one tenant is found in what another, or the platform admin, can read.
//
// Only fakes are used: no real identity provider, proxy, certificate or wildcard DNS. See
// docs/multi-tenancy.md ("Self-service sign-up") for what an operator must provide.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type RunningServer, startServer } from '@rangefinder-dev/server';
import { newKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeProxy } from '../../adapter-identity-proxy/src/test-support/fake-proxy.js';
import { type Io, run } from './main.js';
import { openPlatform, platformDeployment } from './tenants-command.js';

const ADMIN_HOST = 'platform.rf.example';
const JOIN_HOST = 'join.rf.example';
const PAT = 'pat@platform.example';
const ADA = 'ada@acme.example';
const BOB = 'bob@globex.example';
const EVE = 'eve@elsewhere.example';
const SECRET = 'a-long-random-secret-that-is-at-least-32-chars';

const proxy = fakeProxy();
const identity = { kind: 'trusted-proxy', header: 'x-proxy-assertion', ...proxy.settings('platform') };

async function outside(input: unknown): Promise<Response> {
  const url = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url,
  );
  const keys = await proxy.respond(url.href.split('?')[0] ?? '');
  if (keys) return keys;
  throw new Error(`a call that nothing should make: ${url.origin}`);
}

interface Answer {
  status: number;
  text: string;
  json: Record<string, unknown> & { error?: string };
  headers: Record<string, string | string[] | undefined>;
}

function call(
  base: string,
  host: string,
  method: string,
  path: string,
  options: {
    who?: string | null;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
    accept?: string;
  } = {},
): Promise<Answer> {
  const target = new URL(base);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host, ...options.headers };
    if (options.who) headers['x-proxy-assertion'] = options.who;
    if (options.cookie) headers.cookie = options.cookie;
    if (options.accept) headers.accept = options.accept;
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (payload !== undefined) headers['content-type'] = 'application/json';
    const req = request({ host: target.hostname, port: target.port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => {
        let json: Answer['json'] = {};
        try {
          json = JSON.parse(text);
        } catch {
          // Not JSON: the text is still there to look at.
        }
        resolve({ status: res.statusCode ?? 0, text, json, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

let dir: string;
let server: RunningServer;
let platformFilePath: string;
const env: Record<string, string> = {};
const tokens = new Map<string, string>();
let logged: string[] = [];

async function assertion(email: string, claims: Record<string, unknown> = {}): Promise<string> {
  const key = `${email}/${JSON.stringify(claims)}`;
  if (!tokens.has(key)) tokens.set(key, await proxy.assert('platform', email, claims));
  return tokens.get(key) as string;
}

async function boot(signup: string): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), 'rf-signup-e2e-'));
  tokens.clear();
  logged = [];
  Object.assign(env, {
    RANGEFINDER_PLATFORM_KEY: newKey(),
    SIGNUP_SECRET: SECRET,
    RF_INVITES: 'open-sesame-1234, second-code-5678',
  });
  platformFilePath = join(dir, 'platform.json');
  writeFileSync(
    platformFilePath,
    JSON.stringify({
      server: { host: '127.0.0.1', port: 4400 },
      store: { path: join(dir, 'platform.db'), keyEnv: 'RANGEFINDER_PLATFORM_KEY' },
      platform: { adminHost: ADMIN_HOST, admins: [PAT], identity },
      signup: {
        enabled: true,
        baseDomain: 'rf.example',
        host: JOIN_HOST,
        secretEnv: 'SIGNUP_SECRET',
        ...JSON.parse(signup),
      },
    }),
  );
  const opened = openPlatform(platformFilePath, env, 'needed');
  const parts = platformDeployment(opened, env, undefined, undefined, (line) => logged.push(line));
  server = await startServer(
    {
      registry: opened.registry,
      server: { ...opened.platform.file.server, port: 0 },
      maxHeld: opened.platform.file.maxHeld,
      ...(parts.platform ? { platform: parts.platform } : {}),
      ...(parts.signup ? { signup: parts.signup } : {}),
      onClose: opened.close,
    },
    { env, log: () => {} },
  );
}

// The sign-up limits are real; a test that makes several tenants lets the clock run on between them.
let skewMs = 0;
const realNow = Date.now.bind(Date);
const later = (minutes: number) => {
  skewMs += minutes * 60_000;
};
beforeEach(() => {
  skewMs = 0;
  vi.stubGlobal('fetch', outside);
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skewMs);
});
afterEach(async () => {
  await server?.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const onJoin = async (
  method: string,
  path: string,
  email: string | null,
  body?: unknown,
  headers?: Record<string, string>,
) =>
  call(server.url, JOIN_HOST, method, path, {
    who: email ? await assertion(email) : null,
    ...(body !== undefined ? { body } : {}),
    ...(headers ? { headers } : {}),
  });
const onPlatform = async (method: string, path: string, body?: unknown) =>
  call(server.url, ADMIN_HOST, method, path, {
    who: await assertion(PAT),
    ...(body !== undefined ? { body } : {}),
  });

/** Asks for a tenant the way the page does: read the form's token, then send the form. */
async function signUp(email: string, body: Record<string, unknown>, wait = 2) {
  later(wait);
  const me = await onJoin('GET', '/signup-api/me', email);
  expect(me.status).toBe(200);
  return onJoin('POST', '/signup-api/signup', email, body, { 'x-csrf-token': me.json.csrf as string });
}

const setCookies = (res: Answer, jar: Map<string, string>) => {
  const lines = ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? []);
  for (const line of lines) {
    const [pair = ''] = line.split(';');
    const at = pair.indexOf('=');
    if (/Max-Age=0/.test(line)) jar.delete(pair.slice(0, at));
    else jar.set(pair.slice(0, at), pair.slice(at + 1));
  }
};
const cookieOf = (jar: Map<string, string>) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

/** A person signs in to their tenant: tenant, public host (where the platform knows them), tenant. */
async function signIn(tenantHost: string, email: string, returnTo = '/first-run') {
  const jar = new Map<string, string>();
  const start = await call(
    server.url,
    tenantHost,
    'GET',
    `/auth/login?returnTo=${encodeURIComponent(returnTo)}`,
  );
  expect(start.status).toBe(302);
  setCookies(start, jar);
  const toPublic = new URL(start.headers.location as string);
  expect(toPublic.host).toBe(JOIN_HOST);
  const answered = await call(server.url, JOIN_HOST, 'GET', `${toPublic.pathname}${toPublic.search}`, {
    who: await assertion(email),
  });
  expect(answered.status).toBe(302);
  const back = new URL(answered.headers.location as string);
  expect(back.host).toBe(tenantHost);
  const done = await call(server.url, tenantHost, 'GET', `${back.pathname}${back.search}`, {
    cookie: cookieOf(jar),
  });
  setCookies(done, jar);
  return { jar, done };
}
const asMember = (host: string, jar: Map<string, string>, method: string, path: string, body?: unknown) =>
  call(server.url, host, method, path, { cookie: cookieOf(jar), ...(body !== undefined ? { body } : {}) });

test('open sign-up: two people each get a tenant, are signed in to it through the platform, let others in, and see nothing of each other', async () => {
  await boot('{"mode":"open","maxTenantsPerPerson":1}');

  // Before anyone is signed in the page can learn how sign-up works, and nothing else.
  const info = await call(server.url, JOIN_HOST, 'GET', '/signup-api/info');
  expect(info.json).toMatchObject({ mode: 'open', baseDomain: 'rf.example' });
  expect((await onJoin('GET', '/signup-api/me', null)).status).toBe(401);
  // A person the platform's provider has not confirmed gets no session at all.
  const unverified = await call(server.url, JOIN_HOST, 'GET', '/signup-api/me', {
    who: await assertion(ADA, { email_verified: false }),
  });
  expect(unverified.status).toBe(401);

  // The address check: yes for a free one, the same no for a reserved one and for one not yet made.
  expect((await onJoin('GET', '/signup-api/slug?slug=acme', ADA)).json).toEqual({ available: true });
  expect((await onJoin('GET', '/signup-api/slug?slug=www', ADA)).json).toEqual({
    available: false,
    reason: 'unavailable',
  });

  // A write with no token, or from another site, is refused and makes nothing.
  const bare = await onJoin('POST', '/signup-api/signup', ADA, { name: 'Acme', slug: 'acme' });
  expect([bare.status, bare.json.error]).toEqual([403, 'csrf']);
  const cross = await onJoin(
    'POST',
    '/signup-api/signup',
    ADA,
    { name: 'Acme', slug: 'acme' },
    { 'sec-fetch-site': 'cross-site' },
  );
  expect([cross.status, cross.json.error]).toEqual([403, 'cross_site']);
  expect((await onPlatform('GET', '/platform-api/tenants')).json.tenants).toEqual([]);

  const made = await signUp(ADA, { name: 'Acme Claims', slug: 'acme' });
  expect(made.status, made.text).toBe(201);
  expect(made.json).toMatchObject({
    tenant: { id: 'acme', host: 'acme.rf.example', status: 'active' },
    url: 'https://acme.rf.example/first-run',
  });
  // The address is not available now, and one person has one.
  expect((await onJoin('GET', '/signup-api/slug?slug=acme', BOB)).json).toEqual({
    available: false,
    reason: 'unavailable',
  });
  const second = await signUp(ADA, { name: 'Another', slug: 'another' });
  expect([second.status, second.json.error]).toEqual([403, 'quota_person']);
  expect((await signUp(BOB, { name: 'Globex', slug: 'acme' })).json.error).toBe('unavailable');
  expect((await signUp(BOB, { name: 'Globex', slug: 'globex' })).status).toBe(201);

  // Ada signs in to acme through the platform and lands on the first-run checklist, as its admin.
  expect((await call(server.url, 'acme.rf.example', 'GET', '/api/me')).status).toBe(401);
  const ada = await signIn('acme.rf.example', ADA);
  expect(ada.done.headers.location).toBe('/first-run');
  const me = await asMember('acme.rf.example', ada.jar, 'GET', '/api/me');
  expect(me.json).toMatchObject({ user: { email: ADA }, admin: true, onboarding: true });
  expect((await asMember('acme.rf.example', ada.jar, 'GET', '/api/onboarding')).status).toBe(200);
  const bob = await signIn('globex.rf.example', BOB);
  expect((await asMember('globex.rf.example', bob.jar, 'GET', '/api/me')).json).toMatchObject({
    user: { email: BOB },
    admin: true,
  });

  // Strangers: nobody let Eve in, and neither admin is the other's.
  const turnedAway = async (host: string, email: string) => {
    const one = await signIn(host, email);
    return (await asMember(host, one.jar, 'GET', '/api/me')).status;
  };
  expect(await turnedAway('acme.rf.example', EVE)).toBe(403);
  expect(await turnedAway('acme.rf.example', BOB)).toBe(403);
  expect(await turnedAway('globex.rf.example', ADA)).toBe(403);
  expect((await asMember('globex.rf.example', ada.jar, 'GET', '/api/me')).status).toBe(401);

  // Ada lets Eve in; Eve is a member and not an admin; Ada takes her out and her session ends at once.
  const put = (value: unknown) =>
    asMember('acme.rf.example', ada.jar, 'PUT', '/api/settings/members.emails', { value });
  expect((await put([EVE])).status).toBe(200);
  const eve = await signIn('acme.rf.example', EVE);
  expect(eve.done.status).toBe(302);
  const eveMe = await asMember('acme.rf.example', eve.jar, 'GET', '/api/me');
  expect(eveMe.status).toBe(200);
  expect(eveMe.json.admin).toBeUndefined();
  expect(
    (await asMember('acme.rf.example', eve.jar, 'PUT', '/api/settings/members.emails', { value: [EVE, BOB] }))
      .status,
  ).toBe(403);
  expect(await turnedAway('globex.rf.example', EVE)).toBe(403);
  expect((await put([])).status).toBe(200);
  expect((await asMember('acme.rf.example', eve.jar, 'GET', '/api/me')).status).toBe(403);

  // What a tenant can read of its own holds nothing of the other's; what the platform admin can read holds no tenant's people.
  for (const path of ['/api/me', '/api/settings', '/api/audit', '/api/secrets']) {
    const own = await asMember('acme.rf.example', ada.jar, 'GET', path);
    expect(own.text, path).not.toMatch(/globex|bob@/i);
    const other = await asMember('globex.rf.example', bob.jar, 'GET', path);
    expect(other.text, path).not.toMatch(/acme|ada@|eve@/i);
  }
  for (const path of [
    '/platform-api/tenants',
    '/platform-api/health',
    '/platform-api/audit',
    '/platform-api/me',
  ]) {
    const seen = await onPlatform('GET', path);
    expect(seen.status, path).toBe(200);
    expect(seen.text, path).not.toMatch(/ada@|bob@|eve@|acme\.example|globex\.example/i);
  }
  const listed = (await onPlatform('GET', '/platform-api/tenants')).json.tenants as {
    id: string;
    status: string;
    identityKind: string;
    adminCount: number;
  }[];
  expect(listed.map((one) => [one.id, one.status, one.identityKind, one.adminCount])).toEqual([
    ['acme', 'active', 'platform', 1],
    ['globex', 'active', 'platform', 1],
  ]);

  // The audit log says what happened, with a tag in place of each person.
  const audit = (await onPlatform('GET', '/platform-api/audit?limit=50')).json.entries as {
    action: string;
    tenant: string;
  }[];
  const kinds = audit
    .filter((entry) => entry.action.startsWith('signup.'))
    .map((entry) => `${entry.action}:${entry.tenant}`);
  expect(kinds).toEqual(
    expect.arrayContaining([
      'signup.requested:acme',
      'signup.created:acme',
      'signup.requested:globex',
      'signup.created:globex',
    ]),
  );

  // Nobody can reach the platform page or the sign-up API from a tenant's host, or the tenant API from the sign-up host.
  expect((await asMember('acme.rf.example', ada.jar, 'GET', '/platform-api/tenants')).status).toBe(404);
  expect(
    (await call(server.url, JOIN_HOST, 'GET', '/api/slices', { who: await assertion(ADA) })).status,
  ).toBe(404);
  expect((await call(server.url, ADMIN_HOST, 'GET', '/signup-api/info')).status).toBe(404);
});

test('approval: the tenant waits, a platform admin approves one and rejects another, and a running server sees the command line too', async () => {
  await boot('{"mode":"approval","maxTenantsPerPerson":2}');
  expect((await signUp(ADA, { name: 'Acme', slug: 'acme' })).json).toMatchObject({
    tenant: { status: 'pending' },
  });
  expect((await signUp(ADA, { name: 'Acme Two', slug: 'acme-two' })).status).toBe(201);
  expect((await signUp(BOB, { name: 'Globex', slug: 'globex' })).status).toBe(201);

  // A waiting tenant says so to a browser, and in a fixed code to anything else.
  const page = await call(server.url, 'acme.rf.example', 'GET', '/', { accept: 'text/html' });
  expect(page.status).toBe(503);
  expect(page.text).toMatch(/waiting for a platform administrator to approve/);
  expect((await call(server.url, 'acme.rf.example', 'GET', '/api/me')).json).toEqual({
    error: 'tenant_pending',
  });
  expect((await call(server.url, 'acme.rf.example', 'GET', '/auth/login')).status).toBe(503);
  // And Ada, who asked for it, is told where it stands.
  const mine = (await onJoin('GET', '/signup-api/me', ADA)).json.tenants as { id: string; status: string }[];
  expect(mine.map((one) => [one.id, one.status])).toEqual([
    ['acme', 'pending'],
    ['acme-two', 'pending'],
  ]);

  // The platform admin sees who asked, and nothing more about them.
  const list = (await onPlatform('GET', '/platform-api/tenants')).json.tenants as {
    id: string;
    status: string;
    requestedBy: string | null;
  }[];
  expect(list.filter((one) => one.status === 'pending').map((one) => [one.id, one.requestedBy])).toEqual([
    ['acme', ADA],
    ['acme-two', ADA],
    ['globex', BOB],
  ]);
  // Not a platform admin: no decision.
  expect(
    (
      await call(server.url, ADMIN_HOST, 'POST', '/platform-api/tenants/acme/approve', {
        who: await assertion(ADA),
        body: {},
      })
    ).status,
  ).toBe(403);
  expect(
    (await call(server.url, ADMIN_HOST, 'POST', '/platform-api/tenants/acme/approve', { body: {} })).status,
  ).toBe(401);
  expect(
    (
      await call(server.url, 'acme.rf.example', 'POST', '/platform-api/tenants/acme/approve', {
        who: await assertion(PAT),
        body: {},
      })
    ).status,
  ).toBe(404);

  expect((await onPlatform('POST', '/platform-api/tenants/acme/approve', {})).json).toMatchObject({
    tenant: { id: 'acme', status: 'active', requestedBy: null },
  });
  expect((await onPlatform('POST', '/platform-api/tenants/acme-two/reject', {})).json).toEqual({
    id: 'acme-two',
    rejected: true,
  });
  expect((await call(server.url, 'acme-two.rf.example', 'GET', '/api/me')).json).toEqual({
    error: 'unknown_tenant',
  });
  const ada = await signIn('acme.rf.example', ADA);
  expect((await asMember('acme.rf.example', ada.jar, 'GET', '/api/me')).json).toMatchObject({ admin: true });

  // The command line, while the server runs: globex is approved, and answers on its next request.
  const out: string[] = [];
  const io: Io = { out: (line) => out.push(line), err: (line) => out.push(line), env };
  expect(await run(['tenants', 'approve', 'globex', '--platform', platformFilePath], io)).toBe(0);
  expect((await call(server.url, 'globex.rf.example', 'GET', '/api/me')).status).toBe(401);
  const log = (await onPlatform('GET', '/platform-api/audit?limit=50')).json.entries as {
    action: string;
    tenant: string;
    by: { email: string };
  }[];
  expect(
    log
      .filter((entry) => /approved|rejected/.test(entry.action))
      .map((entry) => `${entry.action}:${entry.tenant}`)
      .sort(),
  ).toEqual(['signup.approved:acme', 'signup.approved:globex', 'signup.rejected:acme-two']);
  expect(log.find((entry) => entry.action === 'signup.approved' && entry.tenant === 'globex')?.by.email).toBe(
    'command-line',
  );
  // The rejected address is free again.
  expect((await onJoin('GET', '/signup-api/slug?slug=acme-two', EVE)).json).toEqual({ available: true });
});

test('invite: a code is needed, a wrong one is refused and not echoed, a right one works, and a single-use one works once', async () => {
  await boot(
    '{"mode":"invite","inviteCodesEnv":"RF_INVITES","inviteSingleUse":true,"maxTenantsPerPerson":3}',
  );
  expect((await call(server.url, JOIN_HOST, 'GET', '/signup-api/info')).json).toMatchObject({
    mode: 'invite',
    inviteNeeded: true,
  });
  expect((await signUp(ADA, { name: 'Acme', slug: 'acme' })).json.error).toBe('invite_needed');
  const wrong = await signUp(ADA, { name: 'Acme', slug: 'acme', inviteCode: 'guess-guess-guess' });
  expect([wrong.status, wrong.json.error]).toEqual([403, 'invite_wrong']);
  expect(wrong.text).not.toContain('guess-guess-guess');
  expect((await signUp(ADA, { name: 'Acme', slug: 'acme', inviteCode: 'open-sesame-1234' })).status).toBe(
    201,
  );
  const reused = await signUp(BOB, { name: 'Globex', slug: 'globex', inviteCode: 'open-sesame-1234' });
  expect([reused.status, reused.json.error]).toEqual([403, 'invite_wrong']);
  expect((await signUp(BOB, { name: 'Globex', slug: 'globex', inviteCode: 'second-code-5678' })).status).toBe(
    201,
  );
  const audit = (await onPlatform('GET', '/platform-api/audit?limit=50')).text;
  expect(audit).not.toMatch(/open-sesame|second-code|guess-guess/);
  // The tenant made with a code answers at once, as in open mode.
  expect((await call(server.url, 'acme.rf.example', 'GET', '/api/me')).status).toBe(401);
});

test('a flood of requests is limited, and a refused one makes nothing', async () => {
  await boot('{"mode":"open","maxTenantsPerPerson":50,"maxTenants":500}');
  const statuses: number[] = [];
  for (let i = 0; i < 12; i += 1) {
    statuses.push(
      (
        await signUp(
          `p${i}@x${i}.example`,
          { name: `N${i}`, slug: `flood-${String.fromCharCode(97 + i)}x` },
          0,
        )
      ).status,
    );
  }
  expect(statuses.filter((status) => status === 201).length).toBeGreaterThan(0);
  expect(statuses).toContain(429);
  const made = ((await onPlatform('GET', '/platform-api/tenants')).json.tenants as unknown[]).length;
  expect(made).toBe(statuses.filter((status) => status === 201).length);
});

test('behind a proxy with trustedProxyHops 0, the warning is logged once and shows on the platform health panel', async () => {
  await boot('{"mode":"open"}');
  expect((await onPlatform('GET', '/platform-api/health')).json).toMatchObject({ notes: [] });
  // Every request arrives from this machine's one address and carries a forwarded-for header, as behind a proxy.
  for (let i = 0; i < 12; i += 1) {
    await call(server.url, JOIN_HOST, 'GET', '/signup-api/info', {
      headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
    });
  }
  const warnings = logged.filter((line) => line.includes('signup.trustedProxyHops'));
  expect(warnings).toHaveLength(1);
  const health = await onPlatform('GET', '/platform-api/health');
  expect((health.json.notes as string[])[0]).toContain('signup.trustedProxyHops');
  expect(health.text).not.toMatch(/127\.0\.0\.1|203\.0\.113/);
});

test('with trustedProxyHops set the same traffic raises no warning', async () => {
  await boot('{"mode":"open","trustedProxyHops":1}');
  for (let i = 0; i < 12; i += 1) {
    await call(server.url, JOIN_HOST, 'GET', '/signup-api/info', {
      headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
    });
  }
  expect(logged.filter((line) => line.includes('signup.trustedProxyHops'))).toHaveLength(0);
  expect((await onPlatform('GET', '/platform-api/health')).json).toMatchObject({ notes: [] });
});
