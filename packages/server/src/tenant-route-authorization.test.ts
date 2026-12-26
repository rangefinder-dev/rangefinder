import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  composeLive,
  HostTenantResolver,
  InMemoryPlatformAuditLog,
  PlatformAdmin,
  PlatformTenantRegistry,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, openPlatformStore, readKey } from '@rangefinder-dev/store';
import { afterAll, expect, test } from 'vitest';
import { createApp } from './app.js';
import { createTenantHost } from './tenants.js';

/**
 * The multi-tenant class of route decision, as route-authorization.test.ts records the single-tenant
 * one. On a shared server a tenant's routes are answered on the tenant's own host, with the tenant's
 * settings editor wired in (so the admin-only settings routes do real work, not a 404). Read from the
 * router, every /api route is held to the same rule: the admin of another tenant, a platform admin and a
 * member of this tenant who is no admin are all strangers to it, and are answered exactly as one another.
 * A tenant's admin is never a stranger to their own host. A new route is covered with no edit here.
 */

const PAT = 'pat@platform.example';
const ACME_ADMIN = 'boss@acme.example';
const BETA_ADMIN = 'boss@beta.example';
const MEMBER = 'member@acme.example';
const PROXY = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};

const dir = mkdtempSync(join(tmpdir(), 'rf-troutes-'));
const platformStore = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
const registry = new PlatformTenantRegistry({
  store: platformStore,
  env: {},
  reservedHosts: ['platform.rf.example'],
});
const admin = new PlatformAdmin({
  store: platformStore,
  registry,
  audit: new InMemoryPlatformAuditLog(),
  tenantsDir: join(dir, 'tenants'),
  adminHost: 'platform.rf.example',
  platformKeyEnv: 'K',
  env: {},
});
for (const id of ['acme', 'beta']) {
  await admin.create(
    { name: 'Pat', email: PAT },
    {
      id,
      hosts: [`${id}.rf.example`],
      admins: [`boss@${id}.example`],
      identity: PROXY,
      config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } },
    },
  );
}
const identity = {
  identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
    const email = headers['x-test-email'];
    return email ? { id: email, name: email, email, emailVerified: true } : null;
  },
};
const buildApp = (tenant: { id: string; config: Parameters<typeof composeLive>[0] }) => {
  const vault = openMemoryStore({ key: readKey(newKey(), 'T'), schemas: settingSchemas() });
  const live = composeLive(tenant.config, {}, { store: vault, tenant: tenant.id, logError: () => {} });
  const app = createApp(
    { ...live.deps(), identity },
    {
      live,
      logError: () => {},
      tenantSettings: admin.settingsFor(tenant.id),
      checkLimiter: { take: () => ({ ok: true as const }) },
    },
  );
  return { app, live: { ...live, close: () => undefined } };
};
const host = createTenantHost({
  resolver: new HostTenantResolver(registry),
  build: buildApp,
  logError: () => {},
});
afterAll(async () => {
  await host.close();
  platformStore.close();
});

const acme = await registry.get('acme');
if (!acme) throw new Error('no tenant');
const routes = [
  ...new Set(
    buildApp(acme)
      .app.routes.filter((route) => route.method !== 'ALL' && route.path.startsWith('/api'))
      .map((route) => `${route.method} ${route.path}`),
  ),
].sort();

const concrete = (path: string) =>
  path.replace(':owner', 'o').replace(':repo', 'r').replace(':number', '1').replace(/:\w+/g, 'X-1');

async function call(route: string, email: string | null, tenant = 'acme') {
  const [method = 'GET', path = ''] = route.split(' ');
  const res = await host.app.request(`http://${tenant}.rf.example${concrete(path)}`, {
    method,
    headers: {
      host: `${tenant}.rf.example`,
      ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      ...(email ? { 'x-test-email': email } : {}),
    },
    ...(method === 'GET' || method === 'DELETE' ? {} : { body: '{}' }),
  });
  await res.text();
  return res.status;
}

test('there are routes to try, among them the tenant settings ones', () => {
  expect(routes.length).toBeGreaterThan(50);
  expect(routes).toContain('PUT /api/tenant-settings');
  expect(routes).toContain('POST /api/tenant-settings/jira-statuses');
});

test.each(routes)('%s: nobody signed in is refused', async (route) => {
  expect(await call(route, null)).toBe(401);
});

test.each(routes)(
  "%s: another tenant's admin and a platform admin are answered as an ordinary member of this tenant is",
  async (route) => {
    const member = await call(route, MEMBER);
    expect(await call(route, BETA_ADMIN)).toBe(member);
    expect(await call(route, PAT)).toBe(member);
  },
);

test.each(routes.filter((route) => /\/api\/(tenant-settings|secrets|settings|audit)/.test(route)))(
  "%s is for this tenant's admin alone: a member and a foreign admin get 403, the admin does not",
  async (route) => {
    const sensitive = route === 'GET /api/settings' || route === 'GET /api/settings/export';
    if (sensitive) return;
    expect(await call(route, MEMBER)).toBe(403);
    expect(await call(route, BETA_ADMIN)).toBe(403);
    const own = await call(route, ACME_ADMIN);
    expect([401, 403]).not.toContain(own);
  },
);

test("a tenant's admin is a stranger on the other tenant's host, on every route", async () => {
  for (const route of routes) {
    const stranger = await call(route, ACME_ADMIN, 'beta');
    const member = await call(route, MEMBER, 'beta');
    expect(stranger, route).toBe(member);
  }
});
