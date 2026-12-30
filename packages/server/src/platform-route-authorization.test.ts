import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FilePlatformAuditLog,
  PlatformAdmin,
  PlatformConfigSchema,
  PlatformTenantRegistry,
} from '@rangefinder-dev/compose';
import { newKey, openPlatformStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { createPlatformApp } from './platform-app.js';

/**
 * The platform host's routes, each with a recorded decision, as `route-authorization.test.ts` does
 * for a tenant's. Adding a route fails this file until it is listed. Everything under /platform-api
 * is for platform admins alone: a tenant's own admin is a stranger here, and an anonymous caller is
 * refused. The tenant API does not exist on this host at all.
 */

/** Platform admins only. */
const PLATFORM_ADMIN_ONLY = [
  'DELETE /platform-api/tenants/:id',
  'GET /platform-api/audit',
  'GET /platform-api/audit/export',
  'GET /platform-api/health',
  'GET /platform-api/me',
  'GET /platform-api/tenants',
  'GET /platform-api/tenants/:id',
  'PATCH /platform-api/tenants/:id',
  'POST /platform-api/signups/expire',
  'POST /platform-api/tenants',
  'POST /platform-api/tenants/:id/approve',
  'POST /platform-api/tenants/:id/purge',
  'POST /platform-api/tenants/:id/reject',
  'POST /platform-api/tenants/:id/restore',
  'POST /platform-api/tenants/:id/rotate-key',
  'PUT /platform-api/tenants/:id/limits',
  'GET /platform-api/usage',
  'GET /platform-api/telemetry',
  'PUT /platform-api/telemetry/exporters/:id/suspended',
  'POST /platform-api/tenants/:id/resume',
  'POST /platform-api/tenants/:id/suspend',
];

/** Nobody is signed in yet, so these cannot ask for it. They hold no data and answer in fixed words. */
const SIGN_IN = ['GET /auth/callback', 'GET /auth/login', 'POST /auth/logout'];

const PAT = 'pat@platform.example';
/** The admin of a tenant: signed in, verified, and nothing on this host. */
const TENANT_ADMIN = 'boss@acme.example';

function build() {
  const dir = mkdtempSync(join(tmpdir(), 'rf-platform-routes-'));
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  const registry = new PlatformTenantRegistry({ store, env: {} });
  const file = PlatformConfigSchema.parse({
    store: { path: join(dir, 'platform.db'), keyEnv: 'K' },
    platform: {
      adminHost: 'platform.rf.example',
      admins: [PAT],
      identity: {
        kind: 'trusted-proxy',
        header: 'x-proxy-assertion',
        jwksUrl: 'https://proxy.example/keys',
        issuer: 'https://proxy.example',
        audience: 'rangefinder-platform',
      },
    },
  });
  const access = file.platform;
  if (!access) throw new Error('no platform section');
  const admin = new PlatformAdmin({
    store,
    registry,
    audit: new FilePlatformAuditLog(join(dir, 'platform-audit.jsonl')),
    tenantsDir: join(dir, 'tenants'),
    adminHost: access.adminHost,
    platformKeyEnv: 'K',
  });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const signIn = {
    begin: async () => ({ redirectTo: 'https://login.example/', setCookies: [] }),
    finish: async () => ({ redirectTo: '/', setCookies: [] }),
    end: () => [],
  };
  return createPlatformApp({
    admin,
    identity,
    signIn,
    access,
    adminHost: access.adminHost,
    health: { health: () => ({ held: false, scheduleRunning: false, lastError: null }) },
    logError: () => {},
  });
}

const app = build();
const registered = [
  ...new Set(
    app.routes
      .filter((route) => route.method !== 'ALL' && !route.path.includes('*'))
      .map((route) => `${route.method} ${route.path}`),
  ),
].sort();

const concrete = (path: string) => path.replace(/:\w+/g, 'acme');

async function call(route: string, email: string | null) {
  const [method = 'GET', path = ''] = route.split(' ');
  const res = await app.request(concrete(path), {
    method,
    headers: {
      ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      ...(email ? { 'x-test-email': email } : {}),
    },
    ...(method === 'GET' ? {} : { body: '{}' }),
  });
  await res.text();
  return res.status;
}

test('every registered platform route is recorded as platform-admin only or as a sign-in step, and nothing else', () => {
  expect([...PLATFORM_ADMIN_ONLY, ...SIGN_IN].sort()).toEqual(registered);
});

test.each(PLATFORM_ADMIN_ONLY)('%s refuses anyone who is not signed in', async (route) => {
  expect(await call(route, null)).toBe(401);
});

test.each(PLATFORM_ADMIN_ONLY)(
  '%s refuses a signed-in person who is not a platform admin, a tenant admin included',
  async (route) => {
    expect(await call(route, TENANT_ADMIN)).toBe(403);
    expect(await call(route, 'ada.admin@example.com')).toBe(403);
  },
);

test.each(PLATFORM_ADMIN_ONLY)('%s answers a platform admin', async (route) => {
  const status = await call(route, PAT);
  // Whatever it says to an empty act, it is not a refusal of the person.
  expect([401, 403]).not.toContain(status);
});

test("a platform admin is the platform file's admin by address, whatever case it is written in", async () => {
  expect(await call('GET /platform-api/me', 'PAT@Platform.Example')).toBe(200);
});

test('the sign-in routes need no one, and the tenant API does not exist on this host', async () => {
  expect((await app.request('/auth/login')).status).toBe(302);
  for (const path of ['/api/slices', '/api/me', '/api/settings', '/api/audit', '/api/secrets']) {
    expect((await app.request(path, { headers: { 'x-test-email': PAT } })).status).toBe(404);
  }
});

test('a write from another site is refused before anything is done', async () => {
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://elsewhere.example' }]) {
    const res = await app.request('/platform-api/tenants', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-email': PAT, ...headers },
      body: '{}',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'cross_site' });
  }
});
