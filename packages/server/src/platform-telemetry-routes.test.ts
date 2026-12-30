import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  InMemoryPlatformAuditLog,
  PlatformAdmin,
  PlatformConfigSchema,
  PlatformTelemetryFileSchema,
  PlatformTenantRegistry,
  TelemetryHub,
  TenantExporterPolicy,
} from '@rangefinder-dev/compose';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createPlatformApp } from './platform-app.js';

const PAT = 'pat@platform.example';
const HOST = 'platform.rf.example';
const PROXY = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};

let store: PlatformStore;
let audit: InMemoryPlatformAuditLog;
let app: ReturnType<typeof createPlatformApp>;

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-platform-telemetry-routes-'));
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  audit = new InMemoryPlatformAuditLog();
  const registry = new PlatformTenantRegistry({ store, env: {}, reservedHosts: [HOST] });
  const file = PlatformTelemetryFileSchema.parse({
    endpoint: 'https://platform-collector.example:4318',
    tenantExportersAllowed: true,
  });
  const hub = new TelemetryHub({ version: 'test', tenantFetch: () => fetch });
  const policy = new TenantExporterPolicy({ file, hub, store });
  const admin = new PlatformAdmin({
    store,
    registry,
    audit,
    tenantsDir: join(dir, 'tenants'),
    adminHost: HOST,
    platformKeyEnv: 'K',
    env: {},
    telemetry: { platformConfigured: false, tenantExportersAllowed: true, policy },
  });
  await admin.create(
    { name: 'Pat', email: PAT },
    {
      id: 'acme',
      hosts: ['acme.rf.example'],
      admins: ['boss@acme.example'],
      identity: PROXY,
      config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } },
    },
  );
  store.setTelemetryExporter({
    id: 'acme',
    kind: 'tenant',
    enabled: true,
    endpointHost: 'collector.acme.example',
    sampling: 0.1,
    signals: { metrics: true, traces: true, logs: true },
    setBy: 'boss@acme.example',
    setAt: '2026-12-30T00:00:00.000Z',
  });
  const access = PlatformConfigSchema.parse({
    store: { path: join(dir, 'platform.db'), keyEnv: 'K' },
    platform: { adminHost: HOST, admins: [PAT], identity: { ...PROXY, audience: 'rangefinder-platform' } },
  }).platform;
  if (!access) throw new Error('no platform section');
  app = createPlatformApp({
    admin,
    identity: {
      identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
        const email = headers['x-test-email'];
        return email ? { id: email, name: 'Pat', email, emailVerified: true } : null;
      },
    },
    signIn: null,
    access,
    adminHost: HOST,
    health: { health: () => Promise.resolve(undefined as never), notes: () => [] },
    logError: () => {},
  });
});
afterEach(() => store.close());

const call = (method: string, path: string, body?: unknown, email: string | null = PAT) =>
  app.request(`http://${HOST}${path}`, {
    method,
    headers: { host: HOST, 'content-type': 'application/json', ...(email ? { 'x-test-email': email } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

test('the kill switch stops one tenant exporter, shows it, audits it, and lets it go again', async () => {
  const stopped = await call('PUT', '/platform-api/telemetry/exporters/acme/suspended', { suspended: true });
  expect(stopped.status).toBe(200);
  const view = (await stopped.json()) as {
    exporters: { id: string; suspended: boolean; suspendedBy: string }[];
  };
  expect(view.exporters.find((one) => one.id === 'acme')).toMatchObject({
    suspended: true,
    suspendedBy: PAT,
  });
  expect((await audit.list()).map((entry) => entry.action)).toContain('telemetry.exporter-suspended');
  const back = await call('PUT', '/platform-api/telemetry/exporters/acme/suspended', { suspended: false });
  expect(((await back.json()) as typeof view).exporters.find((one) => one.id === 'acme')?.suspended).toBe(
    false,
  );
  expect((await audit.list()).map((entry) => entry.action)).toContain('telemetry.exporter-resumed');
});

test('it refuses a body that is not a yes or no, a tenant with no exporter, a bad id and a stranger', async () => {
  expect(
    (await call('PUT', '/platform-api/telemetry/exporters/acme/suspended', { suspended: 'yes' })).status,
  ).toBe(400);
  expect(
    (await call('PUT', '/platform-api/telemetry/exporters/nobody/suspended', { suspended: true })).status,
  ).toBe(404);
  expect(
    (await call('PUT', '/platform-api/telemetry/exporters/Bad_Id/suspended', { suspended: true })).status,
  ).toBe(404);
  expect(
    (
      await call(
        'PUT',
        '/platform-api/telemetry/exporters/acme/suspended',
        { suspended: true },
        'eve@elsewhere.example',
      )
    ).status,
  ).toBe(403);
  expect(
    (await call('PUT', '/platform-api/telemetry/exporters/acme/suspended', { suspended: true }, null)).status,
  ).toBe(401);
  expect(store.telemetryExporters().find((one) => one.id === 'acme')?.suspended).toBe(false);
});
