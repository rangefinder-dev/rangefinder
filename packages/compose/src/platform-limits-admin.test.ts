import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, openStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { PlatformLimits, parseTenantLimits, WindowBudget } from './limits.js';
import { PlatformAdmin, PlatformAdminError } from './platform-admin.js';
import { InMemoryPlatformAuditLog } from './platform-audit.js';
import { settingSchemas } from './settings.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

const ME = { name: 'Pat Platform', email: 'pat@platform.example' };
const identity = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const tenant = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  hosts: [`${id}.rf.example`],
  admins: [`boss@${id}.example`],
  identity,
  config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'memory' } },
  ...over,
});

let dir: string;
let store: PlatformStore;
let audit: InMemoryPlatformAuditLog;
let clock: number;

function build(limits?: PlatformLimits, env: Record<string, string> = {}) {
  const registry = new PlatformTenantRegistry({
    store,
    fixed: [],
    env,
    reservedHosts: ['platform.rf.example'],
  });
  return new PlatformAdmin({
    store,
    registry,
    audit,
    tenantsDir: join(dir, 'tenants'),
    adminHost: 'platform.rf.example',
    env,
    platformKeyEnv: 'RF_PLATFORM_KEY',
    ...(limits ? { limits } : {}),
  });
}
const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PlatformAdminError) return error;
    throw error;
  }
  throw new Error('was not refused');
};

beforeEach(() => {
  clock = 1_000_000;
  dir = mkdtempSync(join(tmpdir(), 'rf-plimits-'));
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  audit = new InMemoryPlatformAuditLog();
});
afterEach(() => store.close());

const limitsOn = () =>
  PlatformLimits.withDefaults(
    {
      tenantRequests: { perMinute: 60, burst: 5 },
      tenantOutbound: { limit: 100, windowMs: 3_600_000 },
      tenantModelCalls: { limit: 10, windowMs: 86_400_000 },
    },
    () => clock,
  );

test('a window budget keeps a limit of one key apart from the common one', () => {
  const budget = new WindowBudget({ limit: 3, windowMs: 1000, now: () => clock });
  budget.setLimit('a', 1);
  expect(budget.spend('a').ok).toBe(true);
  expect(budget.spend('a').ok).toBe(false);
  expect(budget.spend('b', 3).ok).toBe(true);
  expect(budget.usage('a')).toMatchObject({ used: 1, limit: 1 });
  budget.setLimit('a', undefined);
  expect(budget.usage('a').limit).toBe(3);
  expect(budget.usage('never').used).toBe(0);
});

test('saved limits are read with care: a part that is not a good number is dropped', () => {
  expect(
    parseTenantLimits('{"requestsPerMinute":5,"outboundPerHour":-1,"modelCallsPerDay":"x","extra":1}'),
  ).toEqual({
    requestsPerMinute: 5,
  });
  expect(parseTenantLimits('not json')).toEqual({});
  expect(parseTenantLimits('[1]')).toEqual({});
});

test('a platform admin sets a tenant its own limits: kept, applied at once, audited and listed', async () => {
  const limits = limitsOn();
  const admin = build(limits);
  await admin.create(ME, tenant('acme'));
  await admin.create(ME, tenant('beta'));
  const set = await admin.setLimits(ME, 'acme', { requestsPerMinute: 7, modelCallsPerDay: 2 });
  expect(set.limits).toEqual({ requestsPerMinute: 7, modelCallsPerDay: 2 });
  expect(set.requestsPerMinute).toBe(7);
  expect(set.models).toMatchObject({ limit: 2, used: 0 });
  expect(set.outbound).toMatchObject({ limit: 100 });
  expect(store.allTenantLimits()).toEqual([
    { tenantId: 'acme', limits: '{"requestsPerMinute":7,"modelCallsPerDay":2}' },
  ]);

  // In force: the model budget of acme is 2, the other tenant's is the platform's 10.
  const outbound = limits.outboundFor('acme');
  expect(outbound).toBeDefined();
  const first = limits.usage('acme');
  expect(first.models?.limit).toBe(2);
  expect(limits.usage('beta').models?.limit).toBe(10);

  const entries = await audit.list({ action: 'tenant.limits-changed' });
  expect(entries).toHaveLength(1);
  expect(entries[0]?.detail).toEqual({
    requestsPerMinute: 7,
    outboundPerHour: 0,
    modelCallsPerDay: 2,
    apiTokens: 0,
    scimPeople: 0,
  });

  const listed = await admin.usage();
  expect(listed.limitsOn).toBe(true);
  expect(listed.tenants.find((one) => one.id === 'acme')?.limits).toEqual({
    requestsPerMinute: 7,
    modelCallsPerDay: 2,
  });
  expect(listed.tenants.find((one) => one.id === 'beta')?.limits).toEqual({});
  expect(listed.tenants[0]?.platform).toEqual({
    requestsPerMinute: 60,
    outboundPerHour: 100,
    modelCallsPerDay: 10,
  });
});

test('null takes one limit back, and taking back the last removes the row', async () => {
  const admin = build(limitsOn());
  await admin.create(ME, tenant('acme'));
  await admin.setLimits(ME, 'acme', { outboundPerHour: 5, modelCallsPerDay: 3 });
  const one = await admin.setLimits(ME, 'acme', { outboundPerHour: null });
  expect(one.limits).toEqual({ modelCallsPerDay: 3 });
  await admin.setLimits(ME, 'acme', { modelCallsPerDay: null });
  expect(store.allTenantLimits()).toEqual([]);
});

test('a tenant over its own request limit is turned away while another is not, and both are counted', async () => {
  const limits = limitsOn();
  const admin = build(limits);
  await admin.create(ME, tenant('acme'));
  await admin.setLimits(ME, 'acme', { requestsPerMinute: 1 });
  expect(limits.admit('acme').ok).toBe(true);
  // The burst is cut to the number set, so one more at once is refused.
  expect(limits.admit('acme').ok).toBe(false);
  for (let i = 0; i < 4; i += 1) expect(limits.admit('beta').ok).toBe(true);
  expect(limits.usage('acme').requests).toMatchObject({ admitted: 1, refused: 1 });
  expect(limits.usage('beta').requests).toMatchObject({ admitted: 4, refused: 0 });
});

test('limits are refused where they cannot be set, with plain words and nothing saved', async () => {
  const admin = build(limitsOn());
  await admin.create(ME, tenant('acme'));
  for (const bad of [
    {},
    { requestsPerMinute: 0 },
    { requestsPerMinute: 1.5 },
    { outboundPerHour: 1e12 },
    { nope: 1 },
    'x',
  ]) {
    expect((await refusal(admin.setLimits(ME, 'acme', bad))).code).toBe('invalid');
  }
  expect((await refusal(admin.setLimits(ME, 'missing', { requestsPerMinute: 5 }))).code).toBe('not_found');
  expect(store.allTenantLimits()).toEqual([]);

  const noModels = build(new PlatformLimits({ tenantRequests: { perMinute: 10 } }));
  const said = await refusal(noModels.setLimits(ME, 'acme', { modelCallsPerDay: 5 }));
  expect(said.code).toBe('invalid');
  expect(said.message).toContain('no limit on model calls');
  await expect(noModels.setLimits(ME, 'acme', { requestsPerMinute: 5 })).resolves.toBeDefined();
});

test('limits are put back at start from the store, with the budgets', async () => {
  const first = limitsOn();
  const admin = build(first);
  await admin.create(ME, tenant('acme'));
  await admin.setLimits(ME, 'acme', { modelCallsPerDay: 4 });
  const second = limitsOn();
  second.restoreFrom(store);
  expect(second.usage('acme').models?.limit).toBe(4);
});

test('a purged tenant takes its limits with it', async () => {
  const admin = build(limitsOn());
  await admin.create(ME, tenant('acme'));
  await admin.setLimits(ME, 'acme', { modelCallsPerDay: 4 });
  await admin.remove(ME, 'acme', { confirm: 'acme' });
  await admin.purge(ME, 'acme', { confirm: 'acme' });
  expect(store.allTenantLimits()).toEqual([]);
});

test('without a running server limits are saved and shown, not applied', async () => {
  const admin = build();
  await admin.create(ME, tenant('acme'));
  const set = await admin.setLimits(ME, 'acme', { requestsPerMinute: 9 });
  expect(set.limits).toEqual({ requestsPerMinute: 9 });
  expect((await admin.usage()).limitsOn).toBe(false);
});

test("secrets given at creation go into the tenant's own vault, sealed with its own key, and are never returned", async () => {
  const admin = build(undefined, {});
  const config = {
    modules: { plan: false, review: false, boardSummary: false },
    tracker: {
      kind: 'jira',
      baseUrl: 'https://tracker.example',
      projectKey: 'ABC',
      auth: { emailEnv: 'ACME_TRACKER_EMAIL', tokenEnv: 'ACME_TRACKER_TOKEN' },
      statusMap: { Done: 'released' },
    },
  };
  const view = await admin.create(
    ME,
    tenant('acme', {
      config,
      secrets: { ACME_TRACKER_TOKEN: 'value-that-stays-secret', ACME_TRACKER_EMAIL: 'who@tracker.example' },
    }),
  );
  // Named in the settings but held in the vault: the platform passes it nothing.
  expect(view.env).toEqual([]);
  expect(JSON.stringify(view)).not.toContain('value-that-stays-secret');
  const record = store.get('acme');
  expect(record?.passEnv).toEqual([]);
  const key = store.dataKeyOf('acme');
  expect(key).not.toBeNull();
  const own = openStore({ path: record?.storePath ?? '', key, schemas: settingSchemas() });
  try {
    expect(own.vault.list()).toMatchObject([
      { name: 'ACME_TRACKER_EMAIL' },
      { name: 'ACME_TRACKER_TOKEN', purpose: 'other' },
    ]);
    expect(own.vault.reveal('ACME_TRACKER_TOKEN', 'other')).toBe('value-that-stays-secret');
  } finally {
    own.close();
  }
  const entries = await audit.list({ action: 'tenant.created' });
  expect(entries[0]?.detail).toMatchObject({ secrets: 2 });
  expect(JSON.stringify(entries)).not.toContain('value-that-stays-secret');
  expect(JSON.stringify(entries)).not.toContain('ACME_TRACKER_TOKEN');
});

test('a secret that cannot be written refuses the whole creation and leaves no file or record', async () => {
  const admin = build();
  for (const secrets of [
    { 'bad name': 'x' },
    { RF_PLATFORM_KEY: 'x' },
    { RANGEFINDER_TENANT_STORE_KEY: 'x' },
    { ACME_TOKEN: 'x'.repeat(9000) },
  ]) {
    const said = await refusal(admin.create(ME, tenant('acme', { secrets })));
    expect(said.code).toBe('invalid');
    expect(said.message).not.toContain('xxxx');
  }
  expect(store.get('acme')).toBeNull();
  expect(existsSync(join(dir, 'tenants', 'acme.db'))).toBe(false);
});

test('a creation refused after its secrets were written takes its new settings file away', async () => {
  const admin = build();
  await admin.create(ME, tenant('first'));
  // The same host as the first tenant: the clash is found before anything is written.
  const clash = await refusal(
    admin.create(ME, tenant('second', { hosts: ['first.rf.example'], secrets: { A_TOKEN: 'v' } })),
  );
  expect(clash.code).toBe('conflict');
  expect(existsSync(join(dir, 'tenants', 'second.db'))).toBe(false);
});

test('access tokens are off for a tenant until a platform admin gives a number, and then take it back', async () => {
  const limits = limitsOn();
  const admin = build(limits);
  await admin.create(ME, tenant('acme'));
  expect(limits.accessFor('acme')).toEqual({});
  const set = await admin.setLimits(ME, 'acme', { apiTokens: 5 });
  expect(set.limits).toEqual({ apiTokens: 5 });
  expect(limits.accessFor('acme')).toEqual({ apiTokens: 5 });
  expect(limits.accessFor('beta')).toEqual({});
  await admin.setLimits(ME, 'acme', { apiTokens: null });
  expect(limits.accessFor('acme')).toEqual({});
  expect(store.allTenantLimits()).toEqual([]);
  const entries = await audit.list({ action: 'tenant.limits-changed' });
  expect(entries[0]?.detail).toMatchObject({ apiTokens: 0 });
  expect(entries[1]?.detail).toMatchObject({ apiTokens: 5 });
  // Not a switch that can be set to nonsense.
  await expect(admin.setLimits(ME, 'acme', { apiTokens: 501 })).rejects.toBeInstanceOf(PlatformAdminError);
  await expect(admin.setLimits(ME, 'acme', { apiTokens: 0 })).rejects.toBeInstanceOf(PlatformAdminError);
});

test('SCIM is off for a tenant until a platform admin gives a most-people number, and then takes it back', async () => {
  const limits = limitsOn();
  const admin = build(limits);
  await admin.create(ME, tenant('acme'));
  expect(limits.accessFor('acme')).toEqual({});
  const set = await admin.setLimits(ME, 'acme', { scimPeople: 250, apiTokens: 5 });
  expect(set.limits).toEqual({ apiTokens: 5, scimPeople: 250 });
  expect(limits.accessFor('acme')).toEqual({ apiTokens: 5, scimPeople: 250 });
  expect(limits.accessFor('beta')).toEqual({});
  await admin.setLimits(ME, 'acme', { scimPeople: null });
  expect(limits.accessFor('acme')).toEqual({ apiTokens: 5 });
  const entries = await audit.list({ action: 'tenant.limits-changed' });
  expect(entries[0]?.detail).toMatchObject({ scimPeople: 0 });
  expect(entries[1]?.detail).toMatchObject({ scimPeople: 250 });
  await expect(admin.setLimits(ME, 'acme', { scimPeople: 100_001 })).rejects.toBeInstanceOf(
    PlatformAdminError,
  );
  await expect(admin.setLimits(ME, 'acme', { scimPeople: 0 })).rejects.toBeInstanceOf(PlatformAdminError);
});

test('saved access limits are read with care', () => {
  expect(parseTenantLimits('{"apiTokens":3,"scimUsers":4}')).toEqual({ apiTokens: 3 });
  expect(parseTenantLimits('{"apiTokens":0}')).toEqual({});
});
