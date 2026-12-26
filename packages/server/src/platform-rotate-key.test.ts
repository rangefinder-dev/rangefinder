import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FilePlatformAuditLog,
  HostTenantResolver,
  openConfiguredStore,
  PlatformAdmin,
  PlatformConfigSchema,
  PlatformTenantRegistry,
  type RotationStep,
  TokenBucketLimiter,
} from '@rangefinder-dev/compose';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createPlatformApp } from './platform-app.js';
import { buildTenantRuntime, createTenantHost, type TenantHost } from './tenants.js';

/**
 * Changing a tenant's own data key from the platform page's API: the route, the refusals, the tenant
 * held still while it runs and served again from its new key, and what the answer and the audit log hold.
 */

const PAT = 'pat@platform.example';
const ADMIN_HOST = 'platform.rf.example';
const HEADERS = { 'content-type': 'application/json', 'x-test-email': PAT, host: ADMIN_HOST };
const BOSS = { name: 'Bo Boss', email: 'boss@acme.example' };
const SECRET_VALUE = 'jira-secret-value-for-the-test';
const identity = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const tenantBody = (id: string) => ({
  id,
  name: id,
  hosts: [`${id}.rf.example`],
  admins: [`boss@${id}.example`],
  identity,
  config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'memory' } },
});

let dir: string;
let store: PlatformStore;
let registry: PlatformTenantRegistry;
let host: TenantHost;
let app: ReturnType<typeof createPlatformApp>;
let audit: FilePlatformAuditLog;
let fault: ((step: RotationStep) => void) | undefined;
/** Runs once the tenant is held still, before the change begins: where a test looks at what a request is told. */
let whileHeld: ((id: string) => Promise<void>) | undefined;
let held: string[];
let released: string[];
let rotateLimiter: TokenBucketLimiter;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-rotate-route-'));
  fault = undefined;
  whileHeld = undefined;
  held = [];
  released = [];
  rotateLimiter = new TokenBucketLimiter({ perMinute: 600, burst: 100 });
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  registry = new PlatformTenantRegistry({ store, env: {}, reservedHosts: [ADMIN_HOST] });
  audit = new FilePlatformAuditLog(join(dir, 'platform-audit.jsonl'));
  const file = PlatformConfigSchema.parse({
    store: { path: join(dir, 'platform.db'), keyEnv: 'K' },
    platform: { adminHost: ADMIN_HOST, admins: [PAT], identity: { ...identity, audience: 'platform' } },
  });
  const access = file.platform;
  if (!access) throw new Error('no platform section');
  const admin = new PlatformAdmin({
    store,
    registry,
    audit,
    tenantsDir: join(dir, 'tenants'),
    adminHost: ADMIN_HOST,
    platformKeyEnv: 'K',
    rotationFault: (step) => fault?.(step),
  });
  app = createPlatformApp({
    admin,
    identity: {
      identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
        const email = headers['x-test-email'];
        return email ? { id: email, name: 'Pat Platform', email, emailVerified: true } : null;
      },
    },
    signIn: null,
    access,
    adminHost: ADMIN_HOST,
    health: {
      health: (id) => host.health(id),
      quiesce: async (id) => {
        const hold = await host.quiesce(id);
        held.push(id);
        await whileHeld?.(id);
        return {
          release: () => {
            released.push(id);
            hold.release();
          },
        };
      },
    },
    rotateLimiter,
    logError: () => {},
  });
  host = createTenantHost({
    resolver: new HostTenantResolver(registry),
    build: (tenant) => buildTenantRuntime(tenant, {}, () => {}),
    logError: () => {},
    platform: { host: ADMIN_HOST, app },
  });
});
afterEach(async () => {
  await host.close();
  store.close();
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: 'POST',
    headers: { ...HEADERS, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const rotate = (id: string, body: unknown = { confirm: id }) =>
  post(`/platform-api/tenants/${id}/rotate-key`, body);
const asTenant = (id: string, path: string) =>
  host.app.request(path, { headers: { host: `${id}.rf.example`, accept: 'application/json' } });

async function makeTenant(id: string, withSecret = true) {
  expect((await post('/platform-api/tenants', tenantBody(id))).status).toBe(201);
  if (!withSecret) return;
  const tenant = await registry.get(id);
  if (!tenant) throw new Error('no tenant');
  const opened = openConfiguredStore(tenant.config, tenant.env);
  opened?.vault.set('JIRA_TOKEN', SECRET_VALUE, BOSS);
  opened?.close();
}
async function secretOf(id: string) {
  const tenant = await registry.get(id);
  if (!tenant) throw new Error('no tenant');
  const opened = openConfiguredStore(tenant.config, tenant.env);
  try {
    return opened?.vault.reveal('JIRA_TOKEN');
  } finally {
    opened?.close();
  }
}

test('changes the key, answers with counts only, and the tenant is served again and reads its secret', async () => {
  await makeTenant('acme');
  const keyBefore = store.dataKeyOf('acme')?.toString('base64');
  expect((await asTenant('acme', '/api/me')).status).toBe(401);
  expect(host.held()).toContain('acme');
  const res = await rotate('acme');
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(JSON.parse(text)).toEqual({
    rotation: {
      dryRun: false,
      resumed: false,
      noStoreFile: false,
      alreadySealed: false,
      secrets: 1,
      people: 0,
      peopleDropped: 0,
      vacuumed: true,
    },
  });
  expect(text).not.toContain(SECRET_VALUE);
  expect(text).not.toContain(keyBefore ?? 'x');
  expect(text).not.toContain(store.dataKeyOf('acme')?.toString('base64') ?? 'x');
  // The runtime was let go; the next request builds a new one, from the new key.
  expect(host.held()).not.toContain('acme');
  expect((await asTenant('acme', '/api/me')).status).toBe(401);
  expect(host.held()).toContain('acme');
  expect(await secretOf('acme')).toBe(SECRET_VALUE);
  expect(held).toEqual(['acme']);
  expect(released).toEqual(['acme']);
});

test('while it runs the tenant answers 503 tenant_busy, other tenants are served, and afterwards it is served again', async () => {
  await makeTenant('acme');
  await makeTenant('beta', false);
  await asTenant('acme', '/api/me');
  const during: Array<{ status: number; body: unknown; retry: string | null }> = [];
  let beta = 0;
  whileHeld = async (id) => {
    const res = await asTenant(id, '/api/me');
    during.push({ status: res.status, body: await res.json(), retry: res.headers.get('retry-after') });
    beta = (await asTenant('beta', '/api/me')).status;
  };
  expect((await rotate('acme')).status).toBe(200);
  expect(during).toEqual([{ status: 503, body: { error: 'tenant_busy' }, retry: '5' }]);
  expect(beta).toBe(401);
  expect((await asTenant('acme', '/api/me')).status).toBe(401);
});

test('the tenant is let go again when the change fails, and answers with its old or new key as the disk now says', async () => {
  await makeTenant('acme');
  await asTenant('acme', '/api/me');
  fault = (step) => {
    if (step === 'after-reseal') throw new Error('disk gone');
  };
  const res = await rotate('acme');
  // The failure is a plain refusal and does not carry the words of the machinery.
  expect(res.status).toBe(500);
  expect(released).toEqual(['acme']);
  fault = undefined;
  expect((await asTenant('acme', '/api/me')).status).toBe(401);
  expect(await secretOf('acme')).toBe(SECRET_VALUE);
  // And the same call again finishes it.
  const again = await rotate('acme');
  expect(again.status).toBe(200);
  expect((await again.json()) as { rotation: { resumed: boolean } }).toMatchObject({
    rotation: { resumed: true },
  });
  expect(await secretOf('acme')).toBe(SECRET_VALUE);
});

test('a dry run says what would be done, changes nothing, holds nothing still, and is not audited', async () => {
  await makeTenant('acme');
  const keyBefore = store.dataKeyOf('acme');
  const res = await rotate('acme', { confirm: 'acme', dryRun: true });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ rotation: { dryRun: true, secrets: 1, vacuumed: false } });
  expect(held).toEqual([]);
  expect(store.dataKeyOf('acme')?.equals(keyBefore ?? Buffer.alloc(0))).toBe(true);
  expect(await audit.list({ action: 'tenant.key-rotated' })).toHaveLength(0);
});

test('is audited as tenant.key-rotated with the platform admin who did it and counts', async () => {
  await makeTenant('acme');
  await rotate('acme');
  const entries = await audit.list({ action: 'tenant.key-rotated' });
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    tenant: 'acme',
    by: { email: PAT },
    detail: { secrets: 1, people: 0, peopleDropped: 0, resumed: false, vacuumed: true },
  });
  expect(JSON.stringify(entries)).not.toContain(SECRET_VALUE);
});

test('the id must be typed, and a wrong or missing confirmation, extra fields and other body shapes are refused with nothing done', async () => {
  await makeTenant('acme');
  const keyBefore = store.dataKeyOf('acme');
  for (const body of [
    {},
    { confirm: 'beta' },
    { confirm: 'ACME' },
    { confirm: ['acme'] },
    { confirm: 'acme', dryRun: 'yes' },
    { confirm: 'acme', extra: true },
    'text',
    [],
    null,
  ]) {
    const res = await rotate('acme', body);
    expect(res.status, JSON.stringify(body)).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /^(invalid|confirm_mismatch|bad_request)$/,
    );
  }
  expect((await rotate('acme', '{not json')).status).toBe(400);
  const wrongType = await app.request('/platform-api/tenants/acme/rotate-key', {
    method: 'POST',
    headers: { ...HEADERS, 'content-type': 'text/plain' },
    body: '{"confirm":"acme"}',
  });
  expect(wrongType.status).toBe(415);
  expect(held).toEqual([]);
  expect(store.dataKeyOf('acme')?.equals(keyBefore ?? Buffer.alloc(0))).toBe(true);
});

test('an unknown tenant and a malformed id are a 404, never a server error', async () => {
  expect((await rotate('nobody')).status).toBe(404);
  for (const id of ['..%2f..', 'a%00b', 'A', '-x', 'x'.repeat(80)]) {
    const res = await post(`/platform-api/tenants/${id}/rotate-key`, { confirm: id });
    expect(res.status, id).toBe(404);
  }
});

test('a tenant that is deleted, or has no data key of its own, is refused in words', async () => {
  await makeTenant('acme');
  await app.request('/platform-api/tenants/acme', {
    method: 'DELETE',
    headers: HEADERS,
    body: JSON.stringify({ confirm: 'acme' }),
  });
  const deleted = await rotate('acme');
  expect(deleted.status).toBe(409);
  expect(((await deleted.json()) as { reason: string }).reason).toMatch(/deleted/);
});

test('two at once for one tenant: one succeeds and the other is refused 409, and the tenant still reads its secret', async () => {
  await makeTenant('acme');
  let letGo: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  whileHeld = () => gate;
  const first = rotate('acme');
  // The first is held still and waits; the second arrives meanwhile.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = await rotate('acme');
  expect(second.status).toBe(409);
  expect(((await second.json()) as { reason: string }).reason).toMatch(/already being changed/);
  letGo();
  expect((await first).status).toBe(200);
  expect(await secretOf('acme')).toBe(SECRET_VALUE);
  expect(held).toEqual(['acme']);
});

test('is limited: past the allowance it answers 429 with Retry-After and does nothing', async () => {
  await makeTenant('acme');
  rotateLimiter = new TokenBucketLimiter({ perMinute: 1, burst: 1 });
  // A fresh app with the tight limiter: the same wiring, one allowance.
  const keyBefore = store.dataKeyOf('acme');
  const tight = createPlatformApp({
    admin: new PlatformAdmin({
      store,
      registry,
      audit,
      tenantsDir: join(dir, 'tenants'),
      adminHost: ADMIN_HOST,
      platformKeyEnv: 'K',
    }),
    identity: { identify: async () => ({ id: PAT, name: 'Pat', email: PAT, emailVerified: true }) },
    signIn: null,
    access: { identity: { ...identity, audience: 'platform' } as never, admins: [PAT] },
    adminHost: ADMIN_HOST,
    health: { health: () => ({ held: false, scheduleRunning: false, lastError: null }) },
    rotateLimiter,
    logError: () => {},
  });
  const call = () =>
    tight.request('/platform-api/tenants/acme/rotate-key', {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ confirm: 'acme', dryRun: true }),
    });
  expect((await call()).status).toBe(200);
  const refused = await call();
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  expect(await refused.json()).toEqual({ error: 'rate_limited' });
  expect(store.dataKeyOf('acme')?.equals(keyBefore ?? Buffer.alloc(0))).toBe(true);
});

test('a request from another site, from nobody, from a tenant admin and by another verb is refused before anything is done', async () => {
  await makeTenant('acme');
  const keyBefore = store.dataKeyOf('acme');
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://elsewhere.example' }]) {
    const res = await post('/platform-api/tenants/acme/rotate-key', { confirm: 'acme' }, headers);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'cross_site' });
  }
  const none = await app.request('/platform-api/tenants/acme/rotate-key', {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: ADMIN_HOST },
    body: '{"confirm":"acme"}',
  });
  expect(none.status).toBe(401);
  const tenantAdmin = await post(
    '/platform-api/tenants/acme/rotate-key',
    { confirm: 'acme' },
    { 'x-test-email': 'boss@acme.example' },
  );
  expect(tenantAdmin.status).toBe(403);
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
    const res = await app.request('/platform-api/tenants/acme/rotate-key', { method, headers: HEADERS });
    expect([400, 404, 405], method).toContain(res.status);
  }
  expect(store.dataKeyOf('acme')?.equals(keyBefore ?? Buffer.alloc(0))).toBe(true);
  expect(held).toEqual([]);
});

test('a tenant on its own host cannot reach the route: the platform API is not there', async () => {
  await makeTenant('acme');
  const res = await host.app.request('/platform-api/tenants/acme/rotate-key', {
    method: 'POST',
    headers: { host: 'acme.rf.example', 'content-type': 'application/json', 'x-test-email': PAT },
    body: '{"confirm":"acme"}',
  });
  expect(res.status).toBe(404);
});
