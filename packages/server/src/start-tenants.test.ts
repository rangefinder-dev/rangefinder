import { mkdtempSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FilePlatformAuditLog,
  PlatformAdmin,
  PlatformTenantRegistry,
  RangefinderConfigSchema,
  type Tenant,
} from '@rangefinder-dev/compose';
import { newKey, openPlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, expect, test } from 'vitest';
import { createPlatformApp } from './platform-app.js';
import { type RunningServer, startServer } from './start.js';

const config = (over: Record<string, unknown> = {}) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    ...over,
  });

let running: RunningServer | null = null;
afterEach(async () => {
  await running?.close();
  running = null;
});

/** A real request to the listening server, with the Host header chosen (fetch will not let it be). */
function ask(url: string, host: string, path: string): Promise<{ status: number; body: string }> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request({ host: target.hostname, port: target.port, path, headers: { host } }, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function serveTenants() {
  const dir = mkdtempSync(join(tmpdir(), 'rf-start-tenants-'));
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'PK') });
  const listed: Tenant = {
    id: 'listed',
    name: 'Listed',
    status: 'active',
    hosts: ['listed.rf.example'],
    config: config(),
    env: {},
  };
  const registry = new PlatformTenantRegistry({ store, fixed: [listed], env: {} });
  registry.importTenant({ id: 'stored', hosts: ['stored.rf.example'], config: config(), env: {} });
  let closed = 0;
  running = await startServer(
    {
      registry,
      server: { host: '127.0.0.1', port: 0 },
      maxHeld: 5,
      onClose: () => {
        closed += 1;
        store.close();
      },
    },
    {},
  );
  return { registry, url: running.url, closed: () => closed };
}

test('startServer takes a registry: each host is its own tenant, and a host nobody has is refused', async () => {
  const { url } = await serveTenants();
  // Known tenants answer from their own app (here: nobody is signed in), and no tenant is a fallback.
  expect((await ask(url, 'listed.rf.example', '/api/me')).status).toBe(401);
  expect((await ask(url, 'stored.rf.example:8443', '/api/me')).status).toBe(401);
  const stranger = await ask(url, 'nobody.rf.example', '/api/me');
  expect(stranger.status).toBe(404);
  expect(JSON.parse(stranger.body)).toEqual({ error: 'unknown_tenant' });
  expect((await ask(url, 'nobody.rf.example', '/healthz')).status).toBe(200);
});

test('a tenant suspended from the platform store answers a plain 503 at once, with no restart, and answers again when resumed', async () => {
  const { url, registry } = await serveTenants();
  expect((await ask(url, 'stored.rf.example', '/api/me')).status).toBe(401);
  registry.setStatus('stored', 'suspended');
  const refused = await ask(url, 'stored.rf.example', '/api/me');
  expect(refused.status).toBe(503);
  expect(JSON.parse(refused.body)).toEqual({ error: 'tenant_suspended' });
  // Another tenant is not touched.
  expect((await ask(url, 'listed.rf.example', '/api/me')).status).toBe(401);
  registry.setStatus('stored', 'active');
  expect((await ask(url, 'stored.rf.example', '/api/me')).status).toBe(401);
});

test('closing the server lets go of the platform store', async () => {
  const served = await serveTenants();
  await running?.close();
  running = null;
  expect(served.closed()).toBe(1);
});

test('a platform admin host is served beside the tenants: its own host answers, a tenant host does not, and an unknown host is still refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-start-platform-'));
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'PK') });
  const registry = new PlatformTenantRegistry({ store, env: {}, reservedHosts: ['platform.rf.example'] });
  const admin = new PlatformAdmin({
    store,
    registry,
    audit: new FilePlatformAuditLog(join(dir, 'platform-audit.jsonl')),
    tenantsDir: join(dir, 'tenants'),
    adminHost: 'platform.rf.example',
    platformKeyEnv: 'PK',
  });
  const identity = config().identity;
  running = await startServer(
    {
      registry,
      server: { host: '127.0.0.1', port: 0 },
      platform: {
        host: 'platform.rf.example',
        app: (health) =>
          createPlatformApp({
            admin,
            identity: { identify: async () => null },
            signIn: null,
            access: { identity, admins: ['pat@platform.example'] },
            adminHost: 'platform.rf.example',
            health,
          }),
      },
      onClose: () => store.close(),
    },
    {},
  );
  const { url } = running;
  // Its own host reaches the platform app (nobody signed in: 401), with no tenant looked for.
  expect((await ask(url, 'platform.rf.example', '/platform-api/tenants')).status).toBe(401);
  expect((await ask(url, 'platform.rf.example:4400', '/api/me')).status).toBe(404);
  // Any other host does not reach it.
  const elsewhere = await ask(url, 'nobody.rf.example', '/platform-api/tenants');
  expect(elsewhere.status).toBe(404);
  expect(JSON.parse(elsewhere.body)).toEqual({ error: 'not_found' });
});
