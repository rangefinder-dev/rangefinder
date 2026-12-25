import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, openStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ConfigError, RangefinderConfigSchema } from './config.js';
import { openConfiguredStore } from './live.js';
import { settingSchemas } from './settings.js';
import type { Tenant } from './tenant.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

let dir: string;
let stores: PlatformStore[] = [];
const PLATFORM_KEY = newKey();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-registry-'));
});
afterEach(() => {
  for (const store of stores) store.close();
  stores = [];
});

const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const config = (over: Record<string, unknown> = {}) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: proxy,
    ...over,
  });
const withStore = (name: string, over: Record<string, unknown> = {}) =>
  config({ store: { path: join(dir, `${name}.db`), keyEnv: 'OLD_STORE_KEY' }, ...over });

function registry(
  fixed: readonly Tenant[] = [],
  now?: () => number,
  rules: { ownEnv?: string[]; passableEnv?: string[] } = {},
) {
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(PLATFORM_KEY, 'PK') });
  stores.push(store);
  const env = { PLATFORM_ONLY: 'secret', JIRA_TOKEN: 'tok' };
  return {
    store,
    registry: new PlatformTenantRegistry({
      store,
      fixed,
      env,
      logError: () => undefined,
      ...(now ? { now } : {}),
      ...rules,
    }),
  };
}

test('an existing deployment is imported with its store file and key, and its store opens with the key the platform kept', async () => {
  const oldKey = newKey();
  const cfg = withStore('acme');
  // The existing deployment's store, with something in it.
  const existing = openStore({
    path: cfg.store?.path ?? '',
    key: readKey(oldKey, 'K'),
    schemas: settingSchemas(),
  });
  existing.close();
  const { registry: reg } = registry();
  const result = reg.importTenant({
    id: 'acme',
    hosts: ['Acme.RF.example'],
    config: cfg,
    env: { OLD_STORE_KEY: oldKey },
  });
  expect(result.keyFrom).toBe('environment');
  const tenant = await reg.byHost('acme.rf.example');
  expect(tenant?.id).toBe('acme');
  // The tenant is given its own data key under the name its config uses, and no platform variable.
  expect(tenant?.env.OLD_STORE_KEY).toBe(oldKey);
  expect(Object.keys(tenant?.env ?? {})).toEqual(['OLD_STORE_KEY']);
  openConfiguredStore(tenant?.config ?? cfg, tenant?.env ?? {})?.close();
});

test('the platform file holds neither the old key nor the platform key in the clear', () => {
  const oldKey = newKey();
  const { registry: reg } = registry();
  reg.importTenant({
    id: 'acme',
    hosts: ['a.example'],
    config: withStore('acme'),
    env: { OLD_STORE_KEY: oldKey },
  });
  const bytes = readFileSync(join(dir, 'platform.db'));
  expect(bytes.includes(Buffer.from(oldKey))).toBe(false);
  expect(bytes.includes(Buffer.from(PLATFORM_KEY))).toBe(false);
  expect(bytes.includes(Buffer.from(oldKey, 'base64'))).toBe(false);
});

test('a key that does not open the existing store is refused, and nothing is kept', async () => {
  const cfg = withStore('acme');
  openStore({ path: cfg.store?.path ?? '', key: readKey(newKey(), 'K'), schemas: settingSchemas() }).close();
  const { registry: reg } = registry();
  expect(() =>
    reg.importTenant({ id: 'acme', hosts: ['a.example'], config: cfg, env: { OLD_STORE_KEY: newKey() } }),
  ).toThrow(ConfigError);
  expect(await reg.get('acme')).toBeNull();
  // A store that is there with no key given cannot be imported either; a store not there yet gets a new key.
  expect(() => reg.importTenant({ id: 'acme', hosts: ['a.example'], config: cfg, env: {} })).toThrow(
    /key is needed/,
  );
  const fresh = reg.importTenant({ id: 'fresh', hosts: ['f.example'], config: withStore('fresh'), env: {} });
  expect(fresh.keyFrom).toBe('new');
  expect(fresh.tenant.env.OLD_STORE_KEY).toMatch(/^[A-Za-z0-9+/]{43}=$/);
});

test('a key that is not a key is refused in words that name the variable and never hold its value', () => {
  const { registry: reg } = registry();
  try {
    reg.importTenant({
      id: 'acme',
      hosts: ['a.example'],
      config: withStore('acme'),
      env: { OLD_STORE_KEY: 'hunter2-not-a-key' },
    });
    expect.unreachable();
  } catch (error) {
    expect((error as Error).message).toMatch(/OLD_STORE_KEY/);
    expect((error as Error).message).not.toMatch(/hunter2/);
  }
});

test('the registry refuses a duplicate id, host or store file, whether it is listed in the file or kept in the store', async () => {
  const listed: Tenant = {
    id: 'listed',
    name: 'Listed',
    status: 'active',
    hosts: ['listed.example'],
    config: withStore('listed'),
    env: {},
  };
  const { registry: reg } = registry([listed]);
  const base = { config: withStore('x'), env: { OLD_STORE_KEY: newKey() } };
  reg.importTenant({ id: 'one', hosts: ['one.example'], ...base });
  expect(() =>
    reg.importTenant({ id: 'one', hosts: ['two.example'], config: withStore('y'), env: base.env }),
  ).toThrow(/already a tenant "one"/);
  expect(() =>
    reg.importTenant({ id: 'listed', hosts: ['z.example'], config: withStore('z'), env: base.env }),
  ).toThrow(/listed in the platform config file/);
  expect(() =>
    reg.importTenant({ id: 'two', hosts: ['ONE.example'], config: withStore('y'), env: base.env }),
  ).toThrow(/host one.example already belongs to the tenant "one"/);
  expect(() =>
    reg.importTenant({ id: 'two', hosts: ['listed.example'], config: withStore('y'), env: base.env }),
  ).toThrow(/tenant "listed", listed in the platform config file/);
  expect(() =>
    reg.importTenant({ id: 'two', hosts: ['two.example'], config: base.config, env: base.env }),
  ).toThrow(/share one/);
  expect(() =>
    reg.importTenant({ id: 'two', hosts: ['two.example'], config: listed.config, env: base.env }),
  ).toThrow(/share a store file/);
  expect((await reg.list()).map((one) => one.id)).toEqual(['listed', 'one']);
});

test('what reaches the machine, a bad id and a bad host are refused', () => {
  const { registry: reg } = registry();
  const local = { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } };
  const env = {};
  expect(() =>
    reg.importTenant({ id: 'a', hosts: ['a.x'], config: config({ identity: local }), env }),
  ).toThrow(/local identity/);
  expect(() => reg.importTenant({ id: 'Bad_Id', hosts: ['a.x'], config: config(), env })).toThrow(
    /tenant id/,
  );
  expect(() => reg.importTenant({ id: 'default', hosts: ['a.x'], config: config(), env })).toThrow(
    /single-tenant/,
  );
  expect(() => reg.importTenant({ id: 'a', hosts: [], config: config(), env })).toThrow(/at least one host/);
  expect(() => reg.importTenant({ id: 'a', hosts: ['a.x:8443'], config: config(), env })).toThrow(
    /not a host name/,
  );
  expect(() => reg.importTenant({ id: 'a', hosts: ['*.x'], config: config(), env })).toThrow(
    /not a host name/,
  );
});

test('an imported tenant is given the platform variables its config names, and no others', async () => {
  const cfg = config({
    tracker: {
      kind: 'jira',
      baseUrl: 'https://example.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap: { 'To Do': 'ready' },
    },
  });
  const { registry: reg } = registry();
  const result = reg.importTenant({ id: 'acme', hosts: ['a.example'], config: cfg, env: {} });
  expect(result.passEnv).toEqual(['JIRA_EMAIL', 'JIRA_TOKEN']);
  expect(result.tenant.env).toEqual({ JIRA_TOKEN: 'tok' });
  expect(result.tenant.env.PLATFORM_ONLY).toBeUndefined();
});

test('the same tenant object is handed back until it changes, then a new one, so the server knows to build it again', async () => {
  const { registry: reg } = registry();
  reg.importTenant({ id: 'acme', hosts: ['a.example'], config: config(), env: {} });
  const first = await reg.get('acme');
  expect(await reg.byHost('a.example')).toBe(first);
  const summary = reg.setStatus('acme', 'suspended');
  expect(summary.status).toBe('suspended');
  const second = await reg.get('acme');
  expect(second).not.toBe(first);
  expect(second?.status).toBe('suspended');
  reg.setStatus('acme', 'active');
  expect((await reg.get('acme'))?.status).toBe('active');
});

test('a tenant listed in the file is changed in the file, and an unknown one is said not to exist', () => {
  const listed: Tenant = {
    id: 'listed',
    name: 'L',
    status: 'active',
    hosts: ['l.example'],
    config: config(),
    env: {},
  };
  const { registry: reg } = registry([listed]);
  expect(() => reg.setStatus('listed', 'suspended')).toThrow(/change it there/);
  expect(() => reg.setStatus('nobody', 'suspended')).toThrow(/no tenant "nobody"/);
});

test('an imported tenant that carried an OIDC sign-in keeps its earlier cookie for one session length', () => {
  const oidc = {
    kind: 'oidc',
    issuer: 'https://idp.example',
    clientId: 'c',
    clientSecretEnv: 'CS',
    sessionSecretEnv: 'SS',
    sessionHours: 2,
    redirectUri: 'https://a.rf.example/auth/callback',
  };
  const { registry: reg } = registry([], () => 1_000_000);
  const result = reg.importTenant({
    id: 'acme',
    hosts: ['a.rf.example'],
    config: config({ identity: oidc }),
    env: {},
  });
  expect(result.carryOverUntil).toBe(1_000_000 + 2 * 3_600_000);
  expect(result.tenant.carryOverUntil).toBe(result.carryOverUntil);
  const plain = reg.importTenant({ id: 'plain', hosts: ['p.example'], config: config(), env: {} });
  expect(plain.carryOverUntil).toBeNull();
  expect(plain.tenant.carryOverUntil).toBeUndefined();
});

test('summaries say where each tenant is kept and read no config, and a record that cannot be built is left out of the list', async () => {
  const { registry: reg, store } = registry();
  reg.importTenant({ id: 'acme', hosts: ['a.example'], config: config(), env: {} });
  store.insert(
    {
      id: 'broken',
      name: 'B',
      hosts: ['b.example'],
      config: '{"tracker":{"kind":"nonsense"}}',
      passEnv: [],
      storePath: null,
      legacySessionsUntil: null,
    },
    null,
  );
  expect(reg.summaries().map((one) => [one.id, one.source])).toEqual([
    ['acme', 'platform store'],
    ['broken', 'platform store'],
  ]);
  expect((await reg.list()).map((one) => one.id)).toEqual(['acme']);
  await expect(reg.byHost('b.example')).rejects.toThrow(/stored config of the tenant "broken" is not valid/);
});

test('a tenant may not be imported as "platform": that is the platform admin sign-in', () => {
  const { registry: reg } = registry();
  expect(() =>
    reg.importTenant({ id: 'platform', hosts: ['p.example'], config: withStore('p'), env: {} }),
  ).toThrow(ConfigError);
});

test('a tenant purged and made again under the same id is the new one, never the old one kept in memory', async () => {
  const { registry: reg, store } = registry();
  reg.importTenant({ id: 'acme', hosts: ['old.example'], config: withStore('acme'), env: {} });
  const old = await reg.get('acme');
  expect(old?.hosts).toEqual(['old.example']);
  store.setDeleted('acme', true);
  store.purge('acme');
  reg.importTenant({ id: 'acme', hosts: ['new.example'], config: withStore('acme'), env: {} });
  const made = await reg.byHost('new.example');
  expect(made?.hosts).toEqual(['new.example']);
  // A new data key, not the old tenant's.
  expect(made?.env.OLD_STORE_KEY).not.toBe(old?.env.OLD_STORE_KEY);
});

const jiraConfig = (tokenEnv: string) =>
  config({
    tracker: {
      kind: 'jira',
      baseUrl: 'https://example.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv },
      statusMap: { 'To Do': 'ready' },
    },
  });

test('an import that names a variable the platform itself reads is refused, naming the variable, and nothing is kept', async () => {
  const { registry: reg } = registry([], undefined, { ownEnv: ['RF_SESSION_SECRET'] });
  expect(() =>
    reg.importTenant({ id: 'acme', hosts: ['a.example'], config: jiraConfig('RF_SESSION_SECRET'), env: {} }),
  ).toThrow(/RF_SESSION_SECRET.*belongs to the platform/);
  expect(await reg.get('acme')).toBeNull();
});

test('with an allow-list an import may name only what it lists; without one the importer is trusted', async () => {
  const { registry: listed } = registry([], undefined, { passableEnv: ['JIRA_'] });
  expect(() =>
    listed.importTenant({ id: 'acme', hosts: ['a.example'], config: jiraConfig('OTHER_TOKEN'), env: {} }),
  ).toThrow(/OTHER_TOKEN.*not one a tenant may be passed/);
  expect(
    listed.importTenant({ id: 'acme', hosts: ['a.example'], config: jiraConfig('JIRA_TOKEN'), env: {} })
      .passEnv,
  ).toEqual(['JIRA_EMAIL', 'JIRA_TOKEN']);
  const { registry: open } = registry([], undefined, {});
  expect(
    open.importTenant({ id: 'beta', hosts: ['b.example'], config: jiraConfig('OTHER_TOKEN'), env: {} })
      .passEnv,
  ).toContain('OTHER_TOKEN');
});

test('a stored tenant whose record still lists a variable the platform reads is not given it', async () => {
  const { registry: before, store } = registry();
  before.importTenant({ id: 'acme', hosts: ['a.example'], config: jiraConfig('JIRA_TOKEN'), env: {} });
  const guarded = new PlatformTenantRegistry({
    store,
    env: { JIRA_TOKEN: 'tok', JIRA_EMAIL: 'e' },
    ownEnv: ['jira_token'],
    logError: () => undefined,
  });
  const tenant = await guarded.get('acme');
  expect(tenant?.env).toEqual({ JIRA_EMAIL: 'e' });
});
