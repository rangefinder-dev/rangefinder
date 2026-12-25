import { mkdtempSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformTenantRegistry, RangefinderConfigSchema, type Tenant } from '@rangefinder-dev/compose';
import { newKey, openPlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, expect, test } from 'vitest';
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
