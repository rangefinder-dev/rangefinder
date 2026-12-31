import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  composeLive,
  HostTenantResolver,
  InMemoryPlatformAuditLog,
  PlatformAdmin,
  PlatformTelemetryFileSchema,
  PlatformTenantRegistry,
  resolveExporter,
  settingSchemas,
  TelemetryHub,
  TenantExporterPolicy,
} from '@rangefinder-dev/compose';
import { TENANT_ATTRIBUTE } from '@rangefinder-dev/ports';
import {
  newKey,
  openMemoryStore,
  openPlatformStore,
  type PlatformStore,
  readKey,
} from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeCollector } from '../../telemetry/src/test-support.js';
import { createApp } from './app.js';
import { TenantExporterSync } from './tenant-exporter-sync.js';
import { createTenantHost, type TenantHost } from './tenants.js';

/**
 * A tenant sends its own telemetry to a backend of its own, through the real tenant host, the real
 * platform store and the real policy; only the collectors are stand-ins (no socket is opened). The
 * tenant's exporter gets that tenant's telemetry alone and never its id; the platform's exporter gets
 * everything with the id; the platform admin can stop one; no secret is in any answer, row or audit entry.
 */

const PAT = { name: 'Pat', email: 'pat@platform.example' };
const PROXY = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const SECRET = 'Authorization: Bearer tenant-collector-key-must-never-leave-the-vault';
const ACME = 'boss@acme.example';
const BETA = 'boss@beta.example';
const JSON_HEADERS = { 'content-type': 'application/json' };
const SETTING = {
  enabled: true,
  endpoint: 'https://collector.tenant.example:4318',
  headers: false,
  signals: { metrics: true, traces: true, logs: false },
  sampling: 1,
};

let dir: string;
let platformStore: PlatformStore;
let audit: InMemoryPlatformAuditLog;
let admin: PlatformAdmin;
let host: TenantHost;
let hub: TelemetryHub;
let policy: TenantExporterPolicy;
let platformCollector: ReturnType<typeof fakeCollector>;
const tenantCollectors = new Map<string, ReturnType<typeof fakeCollector>>();
const vaults = new Map<string, ReturnType<typeof openMemoryStore>>();
const syncs = new Map<string, TenantExporterSync>();

const identity = {
  identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
    const email = headers['x-test-email'];
    return email ? { id: email, name: email, email, emailVerified: true } : null;
  },
};

async function start(file: Record<string, unknown> = {}) {
  dir = mkdtempSync(join(tmpdir(), 'rf-tenant-telemetry-'));
  platformStore = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  audit = new InMemoryPlatformAuditLog();
  platformCollector = fakeCollector();
  tenantCollectors.clear();
  vaults.clear();
  syncs.clear();
  const parsed = PlatformTelemetryFileSchema.parse({
    enabled: true,
    endpoint: 'https://platform-collector.example:4318',
    tenantExportersAllowed: true,
    ...file,
  });
  const resolved = resolveExporter(parsed, {});
  if (!resolved.ok) throw new Error('the platform exporter must resolve');
  hub = new TelemetryHub({
    version: 'test',
    platform: resolved.settings,
    fetch: platformCollector.fetch,
    tenantFetch: (id) => {
      let one = tenantCollectors.get(id);
      if (!one) {
        one = fakeCollector();
        tenantCollectors.set(id, one);
      }
      return one.fetch;
    },
  });
  policy = new TenantExporterPolicy({ file: parsed, hub, store: platformStore });
  const registry = new PlatformTenantRegistry({
    store: platformStore,
    env: {},
    reservedHosts: ['platform.rf.example'],
  });
  admin = new PlatformAdmin({
    store: platformStore,
    registry,
    audit,
    tenantsDir: join(dir, 'tenants'),
    adminHost: 'platform.rf.example',
    platformKeyEnv: 'RF_PLATFORM_KEY',
    env: {},
    telemetry: { platformConfigured: true, tenantExportersAllowed: parsed.tenantExportersAllowed, policy },
  });
  for (const id of ['acme', 'beta']) {
    await admin.create(PAT, {
      id,
      hosts: [`${id}.rf.example`],
      admins: [`boss@${id}.example`],
      identity: PROXY,
      config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } },
    });
  }
  host = createTenantHost({
    resolver: new HostTenantResolver(registry),
    build: (tenant) => {
      let vault = vaults.get(tenant.id);
      if (!vault) {
        vault = openMemoryStore({ key: readKey(newKey(), 'T'), schemas: settingSchemas() });
        vaults.set(tenant.id, vault);
      }
      const measured = hub.forTenant(tenant.id);
      const live = composeLive(
        tenant.config,
        {},
        {
          store: vault,
          tenant: tenant.id,
          telemetry: measured,
          logError: () => {},
        },
      );
      let sync = syncs.get(tenant.id);
      if (!sync) {
        sync = new TenantExporterSync({ tenantId: tenant.id, live, policy, everyMs: 0 });
        syncs.set(tenant.id, sync);
      }
      const app = createApp(
        { ...live.deps(), identity },
        { live, logError: () => {}, telemetry: measured, tenantTelemetry: sync },
      );
      return { app, live: { ...live, close: () => undefined } };
    },
    logError: () => {},
  });
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(async () => {
  await host.close();
  await hub.shutdown();
  platformStore.close();
  vi.restoreAllMocks();
});

async function call(tenant: string, email: string | null, method: string, path: string, body?: unknown) {
  const res = await host.app.request(`http://${tenant}.rf.example${path}`, {
    method,
    headers: {
      host: `${tenant}.rf.example`,
      ...(body !== undefined ? JSON_HEADERS : {}),
      ...(email ? { 'x-test-email': email } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not JSON.
  }
  return { status: res.status, text, json };
}

const save = (tenant: string, email: string, value: unknown) =>
  call(tenant, email, 'PUT', '/api/settings/tenantTelemetry', { value });

const textOf = (collector: ReturnType<typeof fakeCollector>): string =>
  collector.received.map((one) => one.text).join('\n');

/** The counts of one metric in everything a collector was sent: the last cumulative value of each series. */
function totalOf(collector: ReturnType<typeof fakeCollector>, name: string): number {
  const last = new Map<string, number>();
  for (const sent of collector.received.filter((one) => one.signal === 'metrics')) {
    const body = sent.body as {
      resourceMetrics: { scopeMetrics: { metrics: Record<string, unknown>[] }[] }[];
    };
    for (const metrics of body.resourceMetrics.flatMap((r) => r.scopeMetrics.flatMap((s) => s.metrics))) {
      if (metrics.name !== name) continue;
      const points = (metrics.sum as { dataPoints: { asInt: string; attributes?: unknown }[] }).dataPoints;
      for (const point of points) last.set(JSON.stringify(point.attributes), Number(point.asInt));
    }
  }
  return [...last.values()].reduce((a, b) => a + b, 0);
}

test('where the platform does not allow it, the setting is kept and nothing is sent', async () => {
  await start({ tenantExportersAllowed: false });
  expect((await save('acme', ACME, SETTING)).status).toBe(200);
  const status = await call('acme', ACME, 'GET', '/api/settings/telemetry');
  expect(status.json).toMatchObject({ allowedByPlatform: false, state: 'not-allowed' });
  await call('acme', ACME, 'GET', '/api/me');
  await hub.flush();
  expect(hub.hasTenantExporter('acme')).toBe(false);
  expect(tenantCollectors.get('acme')?.received ?? []).toHaveLength(0);
});

test('a tenant sends its own telemetry, and only its own, without its id; the platform gets all, with the id', async () => {
  await start();
  expect((await save('acme', ACME, SETTING)).status).toBe(200);
  expect((await call('acme', ACME, 'GET', '/api/settings/telemetry')).json).toMatchObject({
    allowedByPlatform: true,
    state: 'sending',
  });
  await call('beta', BETA, 'GET', '/api/settings/telemetry'); // beta is built too, and has no exporter
  for (let i = 0; i < 2; i += 1) await call('acme', ACME, 'GET', '/api/me');
  for (let i = 0; i < 5; i += 1) await call('beta', BETA, 'GET', '/api/me');
  await hub.flush();

  const own = tenantCollectors.get('acme');
  expect(own).toBeDefined();
  if (!own) return;
  expect(own.received.every((one) => one.url.startsWith('https://collector.tenant.example:4318/v1/'))).toBe(
    true,
  );
  expect(textOf(own)).not.toContain(TENANT_ATTRIBUTE);
  expect(textOf(own)).not.toContain('beta');
  // acme made 3 requests in all to /api (the save, the status and two reads were all its own); beta's are not here.
  const acmeRequests = totalOf(own, 'rangefinder.http.server.requests');
  expect(acmeRequests).toBeGreaterThanOrEqual(2);
  const everything = totalOf(platformCollector, 'rangefinder.http.server.requests');
  expect(everything).toBeGreaterThan(acmeRequests + 4);
  expect(textOf(platformCollector)).toContain(TENANT_ATTRIBUTE);
  expect(tenantCollectors.get('beta')).toBeUndefined();
});

test('headers come from the vault secret alone, and no secret is in an answer, a record or the audit', async () => {
  await start();
  // Asked for before the secret is there: refused, and nothing is stored.
  expect((await save('acme', ACME, { ...SETTING, headers: true })).status).toBeGreaterThanOrEqual(400);
  const set = await call('acme', ACME, 'PUT', '/api/secrets/TELEMETRY_HEADERS', {
    value: SECRET,
    purpose: 'telemetry-headers',
  });
  expect(set.status).toBe(200);
  // A secret set for another purpose cannot stand in.
  await call('acme', ACME, 'PUT', '/api/secrets/OTHER_KEY', { value: 'x-key-value', purpose: 'other' });
  expect((await save('acme', ACME, { ...SETTING, headers: true })).status).toBe(200);
  const status = await call('acme', ACME, 'GET', '/api/settings/telemetry');
  expect(status.json).toMatchObject({
    state: 'sending',
    headersSecret: { name: 'TELEMETRY_HEADERS', set: true },
  });
  await call('acme', ACME, 'GET', '/api/me');
  await hub.flush();
  const own = tenantCollectors.get('acme');
  expect(own?.received[0]?.headers.authorization).toBe(
    'Bearer tenant-collector-key-must-never-leave-the-vault',
  );

  const everywhere = JSON.stringify([
    status.text,
    platformStore.telemetryExporters(),
    await audit.list(),
    (await call('acme', ACME, 'GET', '/api/settings')).text,
    (await call('acme', ACME, 'GET', '/api/audit')).text,
    textOf(platformCollector),
  ]);
  expect(everywhere).not.toContain('tenant-collector-key');
});

test('only the host is recorded in the platform store, and the audit says set, changed and removed without a value', async () => {
  await start();
  await save('acme', ACME, { ...SETTING, endpoint: 'https://collector.tenant.example:4318/secret/path' });
  await call('acme', ACME, 'GET', '/api/settings/telemetry');
  const row = platformStore.telemetryExporters().find((one) => one.id === 'acme');
  expect(row).toMatchObject({
    kind: 'tenant',
    enabled: true,
    endpointHost: 'collector.tenant.example:4318',
    sampling: 1,
    setBy: ACME,
  });
  expect(JSON.stringify(row)).not.toContain('secret/path');
  await save('acme', ACME, { ...SETTING, sampling: 0.5 });
  await call('acme', ACME, 'GET', '/api/settings/telemetry');
  expect((await call('acme', ACME, 'DELETE', '/api/settings/tenantTelemetry', {})).status).toBe(200);
  await call('acme', ACME, 'GET', '/api/settings/telemetry');
  const actions = (await audit.list()).map((entry) => entry.action).filter((a) => a.startsWith('telemetry.'));
  expect(actions.reverse()).toEqual([
    'telemetry.exporter-set',
    'telemetry.exporter-changed',
    'telemetry.exporter-removed',
  ]);
  expect(platformStore.telemetryExporters().find((one) => one.id === 'acme')).toBeUndefined();
  expect(hub.hasTenantExporter('acme')).toBe(false);
  expect(JSON.stringify(await audit.list())).not.toContain('secret/path');
});

test('an address that is not https, or names an address or a private-looking host, is refused when saved', async () => {
  await start();
  for (const endpoint of [
    'http://collector.tenant.example',
    'https://127.0.0.1:4318',
    'https://localhost:4318',
    'https://internal',
    'https://user:pass@collector.tenant.example',
    'https://collector.tenant.example/?token=abc',
  ]) {
    expect((await save('acme', ACME, { ...SETTING, endpoint })).status, endpoint).toBe(400);
  }
});

test('where the platform lists hosts, another host is not sent to and the record says refused', async () => {
  await start({ tenantAllowedHosts: ['collector.allowed.example'] });
  await save('acme', ACME, SETTING);
  expect((await call('acme', ACME, 'GET', '/api/settings/telemetry')).json).toMatchObject({
    state: 'host-not-allowed',
    allowedHosts: ['collector.allowed.example'],
  });
  expect(hub.hasTenantExporter('acme')).toBe(false);
  expect(platformStore.telemetryExporters().find((one) => one.id === 'acme')?.lastStatus).toBe('refused');
  await save('acme', ACME, { ...SETTING, endpoint: 'https://collector.allowed.example' });
  expect((await call('acme', ACME, 'GET', '/api/settings/telemetry')).json).toMatchObject({
    state: 'sending',
  });
});

test('the platform admin can stop one tenant at once and let it go again; the platform exporter is not touched', async () => {
  await start();
  await save('acme', ACME, SETTING);
  await call('acme', ACME, 'GET', '/api/settings/telemetry');
  expect(hub.hasTenantExporter('acme')).toBe(true);
  const stopped = await admin.setExporterSuspended(PAT, 'acme', { suspended: true });
  expect(stopped.exporters.find((one) => one.id === 'acme')).toMatchObject({
    suspended: true,
    suspendedBy: PAT.email,
  });
  expect(hub.hasTenantExporter('acme')).toBe(false);
  expect((await call('acme', ACME, 'GET', '/api/settings/telemetry')).json).toMatchObject({
    state: 'suspended',
  });
  // The tenant cannot undo it by saving again.
  await save('acme', ACME, { ...SETTING, sampling: 0.2 });
  await call('acme', ACME, 'GET', '/api/settings/telemetry');
  expect(hub.hasTenantExporter('acme')).toBe(false);
  await call('acme', ACME, 'GET', '/api/me');
  await hub.flush();
  expect(platformCollector.received.length).toBeGreaterThan(0);
  await admin.setExporterSuspended(PAT, 'acme', { suspended: false });
  await call('acme', ACME, 'GET', '/api/settings/telemetry');
  expect(hub.hasTenantExporter('acme')).toBe(true);
  const actions = (await audit.list()).map((entry) => entry.action);
  expect(actions).toContain('telemetry.exporter-suspended');
  expect(actions).toContain('telemetry.exporter-resumed');
  await expect(admin.setExporterSuspended(PAT, 'beta', { suspended: true })).rejects.toThrow(/no exporter/i);
  await expect(admin.setExporterSuspended(PAT, 'acme', { suspended: 'yes' })).rejects.toThrow();
});

test('the platform limits apply to a tenant exporter: not faster than the minimum, and the platform size limits', async () => {
  await start({ tenantMinIntervalMs: 60_000, tenantLimits: { maxQueue: 50, maxSeries: 20 } });
  const spy = vi.spyOn(hub, 'setTenantExporter');
  await save('acme', ACME, SETTING);
  await call('acme', ACME, 'GET', '/api/settings/telemetry');
  const settings = spy.mock.calls.find((call) => call[1] !== null)?.[1];
  expect(settings?.exportIntervalMs).toBeGreaterThanOrEqual(60_000);
  expect(settings?.limits).toMatchObject({ maxQueue: 50, maxSeries: 20 });
  expect(settings?.sampling).toBe(1);
});

test('a non-admin sees nothing of it, and a tenant never reaches another tenant', async () => {
  await start();
  await save('acme', ACME, SETTING);
  expect((await call('acme', 'someone@acme.example', 'GET', '/api/settings/telemetry')).status).toBe(403);
  expect((await save('acme', 'someone@acme.example', SETTING)).status).toBe(403);
  // beta's admin saving its own setting does not change acme's exporter.
  await call('acme', ACME, 'GET', '/api/settings/telemetry');
  const before = hub.hasTenantExporter('acme');
  await save('beta', BETA, { ...SETTING, endpoint: 'https://other-collector.example' });
  await call('beta', BETA, 'GET', '/api/settings/telemetry');
  expect(hub.hasTenantExporter('acme')).toBe(before);
  expect(hub.hasTenantExporter('beta')).toBe(true);
  expect(platformStore.telemetryExporters().find((one) => one.id === 'acme')?.endpointHost).toBe(
    'collector.tenant.example:4318',
  );
});
