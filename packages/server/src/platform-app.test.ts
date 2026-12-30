import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FilePlatformAuditLog,
  HostTenantResolver,
  PlatformAdmin,
  type PlatformAuditLog,
  PlatformConfigSchema,
  PlatformLimits,
  PlatformTenantRegistry,
} from '@rangefinder-dev/compose';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createPlatformApp } from './platform-app.js';
import { buildTenantRuntime, createTenantHost, type TenantHost } from './tenants.js';

const PAT = 'pat@platform.example';
const ADMIN_HOST = 'platform.rf.example';
const JSON_HEADERS = { 'content-type': 'application/json', 'x-test-email': PAT };

const identity = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const acme = (over: Record<string, unknown> = {}) => ({
  id: 'acme',
  name: 'Acme',
  hosts: ['acme.rf.example'],
  admins: ['boss@acme.example'],
  identity,
  config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'memory' } },
  ...over,
});

let dir: string;
let store: PlatformStore;
let host: TenantHost;
let built: string[];
let clock = 0;
let failAudit = false;
let errors: unknown[];
/** Milliseconds added to the clock the store stamps new records with, to age waiting sign-ups. */
let skew = 0;
/** Lines the health panel is given about the deployment as a whole. */
let healthNotes: string[] = [];

/** The real file log, except that a test can make a sign-in's write fail. */
function auditLog(inner: FilePlatformAuditLog): PlatformAuditLog {
  return {
    record: (input) => {
      if (failAudit && input.action === 'platform.signed-in') return Promise.reject(new Error('disk full'));
      return inner.record(input);
    },
    list: (query) => inner.list(query),
  };
}

function setup(staticDir?: string) {
  dir = mkdtempSync(join(tmpdir(), 'rf-platform-app-'));
  built = [];
  clock = 1_000_000;
  failAudit = false;
  errors = [];
  skew = 0;
  healthNotes = [];
  store = openPlatformStore({
    path: join(dir, 'platform.db'),
    key: readKey(newKey(), 'K'),
    now: () => new Date(Date.now() + skew),
  });
  const registry = new PlatformTenantRegistry({ store, env: {}, reservedHosts: [ADMIN_HOST] });
  const file = PlatformConfigSchema.parse({
    store: { path: join(dir, 'platform.db'), keyEnv: 'K' },
    platform: {
      adminHost: ADMIN_HOST,
      admins: [PAT],
      identity: { ...identity, audience: 'rangefinder-platform' },
    },
  });
  const access = file.platform;
  if (!access) throw new Error('no platform section');
  const admin = new PlatformAdmin({
    store,
    registry,
    audit: auditLog(new FilePlatformAuditLog(join(dir, 'platform-audit.jsonl'))),
    tenantsDir: join(dir, 'tenants'),
    adminHost: ADMIN_HOST,
    platformKeyEnv: 'K',
    ownEnv: ['RF_SESSION_SECRET'],
    passableEnv: ['TENANT_', 'ACME_'],
    pendingTtlDays: 7,
    limits: PlatformLimits.withDefaults({
      tenantRequests: { perMinute: 600 },
      tenantOutbound: { limit: 50, windowMs: 3_600_000 },
      tenantModelCalls: { limit: 20, windowMs: 86_400_000 },
    }),
  });
  const platformIdentity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: 'Pat Platform', email, emailVerified: true } : null;
    },
  };
  host = createTenantHost({
    resolver: new HostTenantResolver(registry),
    build: (tenant) => {
      built.push(tenant.id);
      return buildTenantRuntime(tenant, {}, () => {});
    },
    logError: () => {},
    platform: {
      host: ADMIN_HOST,
      app: createPlatformApp({
        admin,
        identity: platformIdentity,
        signIn: null,
        access,
        adminHost: ADMIN_HOST,
        health: { health: (id) => host.health(id), notes: () => healthNotes },
        ...(staticDir ? { staticDir } : {}),
        logError: (error) => errors.push(error),
        now: () => clock,
      }),
    },
  });
}

beforeEach(() => setup());
afterEach(async () => {
  await host.close();
  store.close();
});

const platform = (path: string, init: RequestInit = {}) =>
  host.app.request(`http://${ADMIN_HOST}${path}`, { headers: JSON_HEADERS, ...init });
const send = (method: string, path: string, body?: unknown) =>
  platform(path, {
    method,
    headers: JSON_HEADERS,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const tenantHost = (path: string, name = 'acme.rf.example') =>
  host.app.request(`http://${name}${path}`, { headers: { 'x-test-email': 'boss@acme.example' } });

test('a tenant is made, answers on its own host, and is suspended, deleted and purged from the platform host', async () => {
  const made = await send('POST', '/platform-api/tenants', acme());
  expect(made.status).toBe(201);
  expect(((await made.json()) as { tenant: unknown }).tenant).toMatchObject({
    id: 'acme',
    status: 'active',
    identityKind: 'trusted-proxy',
    adminCount: 1,
  });
  // Its own host answers from its own composition: signed in is needed there.
  expect((await tenantHost('/api/me')).status).toBe(401);
  expect(built).toEqual(['acme']);

  expect((await send('POST', '/platform-api/tenants/acme/suspend')).status).toBe(200);
  expect(await (await tenantHost('/api/me')).json()).toEqual({ error: 'tenant_suspended' });
  expect((await send('POST', '/platform-api/tenants/acme/resume')).status).toBe(200);
  expect((await tenantHost('/api/me')).status).toBe(401);

  expect((await send('DELETE', '/platform-api/tenants/acme', { confirm: 'acme' })).status).toBe(200);
  expect(await (await tenantHost('/api/me')).json()).toEqual({ error: 'tenant_suspended' });
  expect(store.dataKeyOf('acme')).not.toBeNull();
  const purged = await send('POST', '/platform-api/tenants/acme/purge', { confirm: 'acme' });
  expect(await purged.json()).toEqual({ id: 'acme', purged: true });
  expect(await (await tenantHost('/api/me')).json()).toEqual({ error: 'unknown_tenant' });
});

test('the platform host builds no tenant and reads no tenant data: the tenant API is not there', async () => {
  await send('POST', '/platform-api/tenants', acme());
  expect(built).toEqual([]);
  for (const path of ['/api/slices', '/api/settings', '/api/secrets', '/api/audit']) {
    expect((await platform(path)).status).toBe(404);
  }
  expect(built).toEqual([]);
});

test('/platform-api answers on the platform host only', async () => {
  await send('POST', '/platform-api/tenants', acme());
  for (const name of ['acme.rf.example', 'unknown.example']) {
    const res = await host.app.request(`http://${name}/platform-api/tenants`, { headers: JSON_HEADERS });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  }
  expect(built).toEqual([]);
});

test('no tenant may take the platform host, and a refusal says where the settings are wrong', async () => {
  const taken = await send('POST', '/platform-api/tenants', acme({ hosts: [ADMIN_HOST] }));
  expect(taken.status).toBe(409);
  const bad = await send('POST', '/platform-api/tenants', acme({ config: { tracker: { kind: 'jira' } } }));
  expect(bad.status).toBe(422);
  const said = (await bad.json()) as { error: string; reason: string; problems: { path: string }[] };
  expect(said.error).toBe('invalid_config');
  expect(said.problems.some((one) => one.path.startsWith('tracker'))).toBe(true);
  expect((await send('POST', '/platform-api/tenants', acme({ id: 'platform' }))).status).toBe(400);
  expect((await send('GET', '/platform-api/tenants')).status).toBe(200);
});

test("nothing it says holds a tenant's config, admin address, key or settings file path", async () => {
  await send('POST', '/platform-api/tenants', acme());
  await send('PATCH', '/platform-api/tenants/acme', { name: 'Acme Ltd', admins: ['new.boss@acme.example'] });
  const said = [
    await (await send('GET', '/platform-api/tenants')).text(),
    await (await send('GET', '/platform-api/tenants/acme')).text(),
    await (await send('GET', '/platform-api/health')).text(),
    await (await send('GET', '/platform-api/audit')).text(),
    readFileSync(join(dir, 'platform-audit.jsonl'), 'utf8'),
  ].join('\n');
  for (const secret of [
    'boss@acme.example',
    'new.boss@acme.example',
    'proxy.example',
    'jwksUrl',
    'acme.db',
    store.dataKeyOf('acme')?.toString('base64') ?? 'x',
  ]) {
    expect(said).not.toContain(secret);
  }
  expect(said).toContain('Acme Ltd');
});

test('the tenant is edited, and every change is in the audit log with who made it, newest first', async () => {
  await send('POST', '/platform-api/tenants', acme());
  const edited = await send('PATCH', '/platform-api/tenants/acme', {
    name: 'Acme Ltd',
    hosts: ['acme.other.example'],
  });
  expect(((await edited.json()) as { tenant: { hosts: string[] } }).tenant.hosts).toEqual([
    'acme.other.example',
  ]);
  expect((await tenantHost('/api/me', 'acme.rf.example')).status).toBe(404);
  expect((await tenantHost('/api/me', 'acme.other.example')).status).toBe(401);
  await send('POST', '/platform-api/tenants/acme/suspend');
  const log = (await (await send('GET', '/platform-api/audit?tenant=acme')).json()) as {
    entries: { action: string; by: { email: string }; tenant: string }[];
  };
  expect(log.entries.map((entry) => entry.action)).toEqual([
    'tenant.suspended',
    'tenant.hosts-changed',
    'tenant.renamed',
    'tenant.created',
  ]);
  expect(log.entries.every((entry) => entry.by.email === PAT && entry.tenant === 'acme')).toBe(true);
  // The file is there, next to the store, one entry a line.
  expect(existsSync(join(dir, 'platform-audit.jsonl'))).toBe(true);
  expect(readFileSync(join(dir, 'platform-audit.jsonl'), 'utf8').trim().split('\n')).toHaveLength(5);
});

/** Read from the file, so that asking is not itself a sign-in. */
const signIns = (): { by: { email: string }; tenant: string | null }[] => {
  const path = join(dir, 'platform-audit.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { action: string; by: { email: string }; tenant: string | null })
    .filter((entry) => entry.action === 'platform.signed-in');
};

test('the audit API says an act on the platform itself has a null tenant, and a tenant act names it', async () => {
  await send('POST', '/platform-api/tenants', acme());
  const body = (await (await send('GET', '/platform-api/audit')).json()) as {
    entries: Array<{ action: string; tenant: string | null }>;
  };
  const signIn = body.entries.find((entry) => entry.action === 'platform.signed-in');
  expect(signIn).toBeDefined();
  expect(signIn?.tenant).toBeNull();
  expect(body.entries.find((entry) => entry.action === 'tenant.created')?.tenant).toBe('acme');
});

test('an admin signing in is recorded once for a spell of use, again after a quiet hour, and not for each request', async () => {
  await send('GET', '/platform-api/me');
  await send('GET', '/platform-api/tenants');
  clock += 10 * 60_000;
  await send('GET', '/platform-api/tenants');
  expect(signIns()).toEqual([
    {
      by: expect.objectContaining({ email: PAT }),
      tenant: null,
      action: expect.anything(),
      id: 1,
      at: expect.anything(),
      detail: {},
    },
  ]);
  clock += 61 * 60_000;
  await send('GET', '/platform-api/me');
  expect(signIns()).toHaveLength(2);
});

test('a request that is not an admin is not a sign-in, and a log that cannot be written does not lock the admin out', async () => {
  const nobody = await platform('/platform-api/me', { headers: {} });
  expect(nobody.status).toBe(401);
  const stranger = await platform('/platform-api/me', { headers: { 'x-test-email': 'x@elsewhere.example' } });
  expect(stranger.status).toBe(403);
  expect(signIns()).toEqual([]);
  failAudit = true;
  expect((await send('GET', '/platform-api/me')).status).toBe(200);
  expect(errors).toHaveLength(1);
  expect(String((errors[0] as Error).message)).not.toContain('disk full');
});

test('delete needs the id typed and is soft first: a wrong id changes nothing, and a purge needs a delete before it', async () => {
  await send('POST', '/platform-api/tenants', acme());
  expect((await send('DELETE', '/platform-api/tenants/acme', { confirm: 'Acme' })).status).toBe(400);
  expect((await send('DELETE', '/platform-api/tenants/acme', {})).status).toBe(400);
  expect((await send('POST', '/platform-api/tenants/acme/purge', { confirm: 'acme' })).status).toBe(409);
  expect(store.get('acme')?.deletedAt).toBeNull();
  await send('DELETE', '/platform-api/tenants/acme', { confirm: 'acme' });
  expect((await send('POST', '/platform-api/tenants/acme/resume')).status).toBe(409);
  expect((await send('POST', '/platform-api/tenants/acme/restore')).status).toBe(200);
  expect(store.get('acme')).toMatchObject({ deletedAt: null, status: 'suspended' });
});

test('a body must be JSON sent as JSON, and an id that is no tenant id is not found', async () => {
  const text = await platform('/platform-api/tenants', {
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'x-test-email': PAT },
    body: '{}',
  });
  expect(text.status).toBe(415);
  const broken = await platform('/platform-api/tenants', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: '{',
  });
  expect(broken.status).toBe(400);
  expect((await send('GET', '/platform-api/tenants/NOT%20AN%20ID')).status).toBe(404);
  expect((await send('GET', '/platform-api/tenants/nobody')).status).toBe(404);
});

test('health says whether a tenant is held, its schedule running, how it last failed and what it lacks, and no content', async () => {
  await send(
    'POST',
    '/platform-api/tenants',
    acme({
      config: {
        modules: { plan: false, review: false, boardSummary: false },
        tracker: { kind: 'memory' },
        notifier: { kind: 'webhook', urlEnv: 'ACME_HOOK_URL' },
      },
    }),
  );
  const before = (await (await send('GET', '/platform-api/health')).json()) as {
    tenants: Record<string, unknown>[];
  };
  expect(before.tenants).toEqual([
    {
      id: 'acme',
      status: 'active',
      held: false,
      scheduleRunning: false,
      lastError: null,
      missingEnv: ['ACME_HOOK_URL'],
    },
  ]);
  // One that can be built is held once it has answered.
  await send('POST', '/platform-api/tenants', acme({ id: 'beta', hosts: ['beta.rf.example'] }));
  await tenantHost('/api/me', 'beta.rf.example');
  const during = (await (await send('GET', '/platform-api/health')).json()) as {
    tenants: { id: string; held: boolean }[];
  };
  expect(during.tenants.map((one) => [one.id, one.held])).toEqual([
    ['acme', false],
    ['beta', true],
  ]);
});

test('a tenant that cannot be built shows the class of its last error, never its words', async () => {
  await send(
    'POST',
    '/platform-api/tenants',
    acme({
      config: {
        modules: { plan: false, review: false, boardSummary: false },
        tracker: { kind: 'memory' },
        notifier: { kind: 'webhook', urlEnv: 'ACME_HOOK_URL' },
      },
    }),
  );
  // The variable the notifier names is not set, so the tenant cannot be composed.
  const res = await tenantHost('/api/me');
  expect(res.status).toBe(503);
  const health = (await (await send('GET', '/platform-api/health')).json()) as {
    tenants: { lastError: { stage: string; kind: string; at: string } | null }[];
  };
  const last = health.tenants[0]?.lastError;
  expect(last).toMatchObject({ stage: 'build', kind: 'ConfigError' });
  expect(Object.keys(last ?? {}).sort()).toEqual(['at', 'kind', 'stage']);
  expect(JSON.stringify(health)).not.toContain('ACME_HOOK_URL" is not set');
});

test('the Platform page is the web app marked as the platform surface, on every path but a missing file', async () => {
  await host.close();
  store.close();
  const web = mkdtempSync(join(tmpdir(), 'rf-platform-web-'));
  mkdirSync(join(web, 'assets'));
  writeFileSync(
    join(web, 'index.html'),
    '<!doctype html><html><head><title>R</title></head><body><div id="root"></div></body></html>',
  );
  writeFileSync(join(web, 'assets', 'app-abc123.js'), 'console.log(1)');
  setup(web);
  for (const path of ['/', '/index.html', '/tenants/acme', '/audit']) {
    const res = await platform(path, { headers: {} });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<meta name="rangefinder-surface" content="platform">');
  }
  expect(await (await platform('/assets/app-abc123.js', { headers: {} })).text()).toBe('console.log(1)');
  expect((await platform('/assets/nothing.js', { headers: {} })).status).toBe(404);
  expect((await platform('/favicon.ico', { headers: {} })).status).toBe(404);
  const csp = (await platform('/', { headers: {} })).headers.get('content-security-policy');
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
});

test('the page is told which variable names a tenant may name, and a tenant naming another is refused in plain words', async () => {
  const me = (await (await send('GET', '/platform-api/me')).json()) as { passableEnv: unknown };
  expect(me.passableEnv).toEqual({ names: [], prefixes: ['ACME_', 'TENANT_'] });
  const webhook = (urlEnv: string) =>
    acme({
      config: {
        modules: { plan: false, review: false, boardSummary: false },
        tracker: { kind: 'memory' },
        notifier: { kind: 'webhook', urlEnv },
      },
    });
  for (const [name, words] of [
    ['K', /belongs to the platform/],
    ['RF_SESSION_SECRET', /belongs to the platform/],
    ['SOMETHING_ELSE', /not one a tenant may be passed/],
  ] as const) {
    const refused = await send('POST', '/platform-api/tenants', webhook(name));
    expect(refused.status).toBe(422);
    const body = (await refused.json()) as { reason: string };
    expect(body.reason).toContain(name);
    expect(body.reason).toMatch(words);
  }
  expect((await send('POST', '/platform-api/tenants', webhook('TENANT_ACME_URL'))).status).toBe(201);
});

// Tenants asked for through sign-up ------------------------------------------------------------------------------------

/** A tenant held for approval, made as sign-up makes one. */
async function waiting(id: string, email: string) {
  const admin = new PlatformAdmin({
    store,
    registry: new PlatformTenantRegistry({ store, env: {}, reservedHosts: [ADMIN_HOST] }),
    audit: new FilePlatformAuditLog(join(dir, 'platform-audit.jsonl')),
    tenantsDir: join(dir, 'tenants'),
    adminHost: ADMIN_HOST,
    signupHost: 'join.rf.example',
    platformKeyEnv: 'K',
  });
  await admin.createForSignup({
    id,
    name: id,
    host: `${id}.rf.example`,
    admin: email,
    config: {},
    pending: true,
  });
}

test('a tenant that waits is listed with who asked, and is approved from the platform page, which starts it', async () => {
  await waiting('acme', 'ada@acme.example');
  const list = (await (await send('GET', '/platform-api/tenants')).json()) as {
    tenants: Record<string, unknown>[];
  };
  expect(list.tenants).toEqual([
    expect.objectContaining({
      id: 'acme',
      status: 'pending',
      requestedBy: 'ada@acme.example',
      adminCount: 1,
    }),
  ]);
  expect(await (await tenantHost('/api/me')).json()).toEqual({ error: 'tenant_pending' });
  const approved = await send('POST', '/platform-api/tenants/acme/approve');
  expect(approved.status).toBe(200);
  expect(((await approved.json()) as { tenant: Record<string, unknown> }).tenant).toMatchObject({
    status: 'active',
    requestedBy: null,
  });
  // It is no longer held: this host does not serve sign-up, so building it says so in fixed words, which is not "pending".
  expect(await (await tenantHost('/api/me')).json()).toEqual({ error: 'tenant_unavailable' });
  const entries = (await (await send('GET', '/platform-api/audit?action=signup.approved')).json()) as {
    entries: { by: { email: string }; tenant: string }[];
  };
  expect(entries.entries).toEqual([
    expect.objectContaining({ by: { name: 'Pat Platform', email: PAT }, tenant: 'acme' }),
  ]);
});

test('a tenant that waits is rejected from the platform page, and its address is free', async () => {
  await waiting('acme', 'ada@acme.example');
  const rejected = await send('POST', '/platform-api/tenants/acme/reject');
  expect(rejected.status).toBe(200);
  expect(await rejected.json()).toEqual({ id: 'acme', rejected: true });
  expect(await (await tenantHost('/api/me')).json()).toEqual({ error: 'unknown_tenant' });
  expect((await send('GET', '/platform-api/tenants/acme')).status).toBe(404);
  expect((await send('POST', '/platform-api/tenants', acme())).status).toBe(201);
});

test('approve and reject refuse a tenant that is not waiting, one that is not there, and a write from another site', async () => {
  await send('POST', '/platform-api/tenants', acme());
  for (const verb of ['approve', 'reject']) {
    const notWaiting = await send('POST', `/platform-api/tenants/acme/${verb}`);
    expect([notWaiting.status, ((await notWaiting.json()) as { error: string }).error]).toEqual([
      409,
      'not_pending',
    ]);
    expect((await send('POST', `/platform-api/tenants/nobody/${verb}`)).status).toBe(404);
    expect((await send('POST', `/platform-api/tenants/BAD_ID/${verb}`)).status).toBe(404);
  }
  await waiting('globex', 'bob@globex.example');
  const crossed = await platform('/platform-api/tenants/globex/approve', {
    method: 'POST',
    headers: { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' },
    body: '{}',
  });
  expect(crossed.status).toBe(403);
  expect(
    ((await (await send('GET', '/platform-api/tenants/globex')).json()) as { tenant: { status: string } })
      .tenant.status,
  ).toBe('pending');
});

test('a waiting tenant cannot be resumed or suspended from the platform page, and is told to approve or reject', async () => {
  await waiting('acme', 'ada@acme.example');
  for (const verb of ['resume', 'suspend']) {
    const res = await send('POST', `/platform-api/tenants/acme/${verb}`);
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'pending']);
  }
});

test('the platform page can remove sign-ups that waited too long: only those, each audited without a person', async () => {
  skew = -8 * 86_400_000;
  await waiting('old', 'ada@acme.example');
  skew = -6 * 86_400_000;
  await waiting('newer', 'bob@globex.example');
  skew = 0;
  const done = await send('POST', '/platform-api/signups/expire');
  expect(done.status).toBe(200);
  expect(await done.json()).toEqual({ expired: ['old'] });
  expect(store.get('old')).toBeNull();
  expect(store.get('newer')?.status).toBe('pending');
  const entries = (await (await send('GET', '/platform-api/audit?action=signup.expired')).json()) as {
    entries: { by: { email: string }; tenant: string; detail: Record<string, unknown> }[];
  };
  expect(entries.entries).toEqual([
    expect.objectContaining({ by: { name: 'Pat Platform', email: PAT }, tenant: 'old', detail: { days: 7 } }),
  ]);
  expect(JSON.stringify(entries)).not.toMatch(/ada@|acme\.example/);
  expect(await (await send('POST', '/platform-api/signups/expire')).json()).toEqual({ expired: [] });
});

test('removing expired sign-ups needs a platform admin', async () => {
  const res = await host.app.request(`http://${ADMIN_HOST}/platform-api/signups/expire`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(res.status).toBe(401);
});

test('the health panel carries the notes about the deployment as a whole, and none when all is well', async () => {
  expect(await (await send('GET', '/platform-api/health')).json()).toEqual({ tenants: [], notes: [] });
  healthNotes = ['Sign-up sees every request from one address.'];
  expect(((await (await send('GET', '/platform-api/health')).json()) as { notes: string[] }).notes).toEqual(
    healthNotes,
  );
});

test("the usage view and a tenant's own limits: numbers only, set by PUT, audited, and refused when they are not numbers", async () => {
  await send('POST', '/platform-api/tenants', acme());
  const before = (await (await platform('/platform-api/usage')).json()) as {
    limitsOn: boolean;
    tenants: { id: string; models: { limit: number } | null; limits: unknown }[];
  };
  expect(before.limitsOn).toBe(true);
  expect(before.tenants).toHaveLength(1);
  expect(before.tenants[0]).toMatchObject({ id: 'acme', models: { limit: 20, used: 0 }, limits: {} });

  const set = await send('PUT', '/platform-api/tenants/acme/limits', {
    modelCallsPerDay: 5,
    outboundPerHour: 9,
  });
  expect(set.status).toBe(200);
  expect(((await set.json()) as { usage: unknown }).usage).toMatchObject({
    id: 'acme',
    models: { limit: 5 },
    outbound: { limit: 9 },
    limits: { modelCallsPerDay: 5, outboundPerHour: 9 },
  });
  const entries = await (await platform('/platform-api/audit?action=tenant.limits-changed')).json();
  expect(JSON.stringify(entries)).toContain('"modelCallsPerDay":5');

  for (const bad of [{}, { modelCallsPerDay: 0 }, { modelCallsPerDay: 'many' }, { nope: 1 }]) {
    expect((await send('PUT', '/platform-api/tenants/acme/limits', bad)).status).toBe(400);
  }
  expect((await send('PUT', '/platform-api/tenants/ghost/limits', { modelCallsPerDay: 5 })).status).toBe(404);
  expect((await send('PUT', '/platform-api/tenants/BAD ID/limits', { modelCallsPerDay: 5 })).status).toBe(
    404,
  );
  // Another site may not change them, and a person who is not a platform admin may not see them.
  const crossSite = await platform('/platform-api/tenants/acme/limits', {
    method: 'PUT',
    headers: { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify({ modelCallsPerDay: 1 }),
  });
  expect(crossSite.status).toBe(403);
  const stranger = await host.app.request(`http://${ADMIN_HOST}/platform-api/usage`, {
    headers: { 'x-test-email': 'someone@else.example' },
  });
  expect(stranger.status).toBe(403);
});

test('a tenant is made with secrets for its own vault, and no answer or log line holds one', async () => {
  const made = await send(
    'POST',
    '/platform-api/tenants',
    acme({ secrets: { ACME_TRACKER_TOKEN: 'a-vault-value-1234' } }),
  );
  expect(made.status).toBe(201);
  expect(JSON.stringify(await made.json())).not.toContain('a-vault-value-1234');
  expect(JSON.stringify(await (await platform('/platform-api/audit')).json())).not.toContain(
    'a-vault-value-1234',
  );
  const bad = await send(
    'POST',
    '/platform-api/tenants',
    acme({ id: 'beta', hosts: ['beta.rf.example'], secrets: { 'no good': 'x' } }),
  );
  expect(bad.status).toBe(400);
  expect(JSON.stringify(await bad.json())).not.toContain('"x"');
});
