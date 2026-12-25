import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { RangefinderConfigSchema } from './config.js';
import { PlatformAdmin, PlatformAdminError, TENANT_STORE_KEY_ENV } from './platform-admin.js';
import { InMemoryPlatformAuditLog, type PlatformAuditLog } from './platform-audit.js';
import type { Tenant } from './tenant.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

const ME = { name: 'Pat Platform', email: 'pat@platform.example' };
const ADMIN_HOST = 'platform.rf.example';
const PLATFORM_KEY_ENV = 'RF_PLATFORM_KEY';

const identity = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const config = { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'memory' } };
const newTenant = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  hosts: [`${id}.rf.example`],
  admins: [`boss@${id}.example`],
  identity,
  config,
  ...over,
});

let dir: string;
let store: PlatformStore;
let audit: InMemoryPlatformAuditLog;
let admin: PlatformAdmin;
let registry: PlatformTenantRegistry;

function build(
  fixed: readonly Tenant[] = [],
  log: PlatformAuditLog = audit,
  env: Record<string, string> = {},
  rules: { passableEnv?: string[]; ownEnv?: string[] } = {},
) {
  registry = new PlatformTenantRegistry({ store, fixed, env, reservedHosts: [ADMIN_HOST] });
  admin = new PlatformAdmin({
    store,
    registry,
    audit: log,
    tenantsDir: join(dir, 'tenants'),
    adminHost: ADMIN_HOST,
    env,
    platformKeyEnv: PLATFORM_KEY_ENV,
    ...rules,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-padmin-'));
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  audit = new InMemoryPlatformAuditLog();
  build();
});
afterEach(() => store.close());

const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PlatformAdminError) return error;
    throw error;
  }
  throw new Error('was not refused');
};

test('a tenant is made, found by its host, given its own data key, and the act is audited', async () => {
  const view = await admin.create(ME, newTenant('acme', { name: 'Acme' }));
  expect(view).toMatchObject({
    id: 'acme',
    name: 'Acme',
    status: 'active',
    hosts: ['acme.rf.example'],
    source: 'platform store',
    identityKind: 'trusted-proxy',
    adminCount: 1,
  });
  const tenant = await registry.byHost('acme.rf.example');
  expect(tenant?.config.admins).toEqual(['boss@acme.example']);
  expect(tenant?.config.store?.path).toBe(join(dir, 'tenants', 'acme.db'));
  // Its own key, under the name its config gives, and none of the platform's.
  expect(Buffer.from(tenant?.env[TENANT_STORE_KEY_ENV] ?? '', 'base64')).toHaveLength(32);
  expect(Object.keys(tenant?.env ?? {})).toEqual([TENANT_STORE_KEY_ENV]);
  const [entry] = await admin.audit();
  expect(entry).toMatchObject({
    action: 'tenant.created',
    tenant: 'acme',
    by: ME,
    detail: { hosts: 1, admins: 1, identity: 'trusted-proxy' },
  });
});

test('what the platform admin is shown holds no config, no admin address and no key', async () => {
  await admin.create(ME, newTenant('acme'));
  const shown = JSON.stringify([await admin.list(), await admin.get('acme'), await admin.audit()]);
  expect(shown).not.toContain('boss@acme.example');
  expect(shown).not.toContain('jwksUrl');
  expect(shown).not.toContain('proxy.example');
  expect(shown).not.toContain(store.dataKeyOf('acme')?.toString('base64') ?? 'no key');
});

test('the names of the variables a tenant is passed are shown, with whether each is set, never a value', async () => {
  build([], audit, { ACME_TOKEN: 'super-secret-value' }, { passableEnv: ['ACME_TOKEN'] });
  const view = await admin.create(
    ME,
    newTenant('beta', { config: { ...config, notifier: { kind: 'webhook', urlEnv: 'ACME_TOKEN' } } }),
  );
  expect(view.env).toEqual([{ name: 'ACME_TOKEN', set: true }]);
  expect(JSON.stringify(view)).not.toContain('super-secret-value');
  expect((await registry.get('beta'))?.env.ACME_TOKEN).toBe('super-secret-value');
});

test('a bad request is refused with where it is wrong, and nothing is made or audited', async () => {
  const bad = await refusal(admin.create(ME, newTenant('Bad Id')));
  expect(bad.code).toBe('invalid');
  const noTracker = await refusal(
    admin.create(ME, newTenant('acme', { config: { tracker: { kind: 'jira' } } })),
  );
  expect(noTracker).toMatchObject({ code: 'invalid_config' });
  expect(noTracker.problems.some((one) => one.path.startsWith('tracker'))).toBe(true);
  const local = await refusal(
    admin.create(
      ME,
      newTenant('acme', {
        identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      }),
    ),
  );
  expect(local.message).toContain('local identity');
  const noAdmin = await refusal(admin.create(ME, newTenant('acme', { admins: [] })));
  expect(noAdmin.code).toBe('invalid');
  expect(await registry.get('acme')).toBeNull();
  expect(await admin.audit()).toEqual([]);
});

test('a tenant made with no settings of its own has no tracker and every module off, and is a real tenant', async () => {
  for (const given of [{ config: {} }, { config: undefined }]) {
    const id = given.config ? 'empty' : 'absent';
    const made = await admin.create(ME, { ...newTenant(id), ...given, config: given.config });
    expect(made).toMatchObject({ id, status: 'active', identityKind: 'trusted-proxy' });
    const held = await registry.get(id);
    expect(held?.config.tracker).toEqual({ kind: 'none' });
    expect(held?.config.modules).toMatchObject({ plan: false, review: false, boardSummary: false });
    expect(held?.config.store).toBeDefined();
  }
});

test('the ids and hosts that belong to the platform, and a store of its own choosing, are refused', async () => {
  expect((await refusal(admin.create(ME, newTenant('platform')))).message).toContain('kept for the platform');
  expect((await refusal(admin.create(ME, newTenant('default')))).code).toBe('invalid');
  expect((await refusal(admin.create(ME, newTenant('acme', { hosts: [ADMIN_HOST] })))).code).toBe('conflict');
  const withStore = newTenant('acme', { config: { ...config, store: { path: '/tmp/x.db', keyEnv: 'K' } } });
  expect((await refusal(admin.create(ME, withStore))).message).toContain('leave "store" out');
  const passingKey = newTenant('acme', {
    config: { ...config, notifier: { kind: 'webhook', urlEnv: PLATFORM_KEY_ENV } },
  });
  expect((await refusal(admin.create(ME, passingKey))).message).toContain(PLATFORM_KEY_ENV);
});

test('two tenants may not share an id or a host, and an old settings file in the way is not reused', async () => {
  await admin.create(ME, newTenant('acme'));
  expect((await refusal(admin.create(ME, newTenant('acme', { hosts: ['other.rf.example'] })))).code).toBe(
    'conflict',
  );
  const clash = await refusal(admin.create(ME, newTenant('beta', { hosts: ['acme.rf.example'] })));
  expect(clash).toMatchObject({ code: 'conflict' });
  expect(clash.message).toContain('"acme"');
  writeFileSync(join(dir, 'tenants', 'gamma.db'), 'left behind');
  expect((await refusal(admin.create(ME, newTenant('gamma')))).message).toContain('still on disk');
  expect(await registry.get('gamma')).toBeNull();
});

test('a tenant is renamed, moved, given a new sign-in and new admins, each change in its own audit entry', async () => {
  await admin.create(ME, newTenant('acme'));
  const before = store.get('acme')?.version ?? 0;
  const view = await admin.edit(ME, 'acme', {
    name: 'Acme Ltd',
    hosts: ['New.rf.example', 'second.rf.example'],
    admins: ['one@acme.example', 'two@acme.example'],
    identity: { ...identity, audience: 'changed' },
  });
  expect(view).toMatchObject({
    name: 'Acme Ltd',
    hosts: ['new.rf.example', 'second.rf.example'],
    adminCount: 2,
  });
  expect(store.get('acme')?.version).toBeGreaterThan(before);
  const tenant = await registry.byHost('new.rf.example');
  expect(tenant?.config.identity).toMatchObject({ audience: 'changed' });
  expect(await registry.byHost('acme.rf.example')).toBeNull();
  const actions = (await admin.audit()).map((entry) => entry.action).reverse();
  expect(actions).toEqual([
    'tenant.created',
    'tenant.renamed',
    'tenant.hosts-changed',
    'tenant.config-changed',
    'tenant.admins-changed',
  ]);
});

test("an edit with nothing in it, with a bad sign-in, or onto another tenant's host changes nothing", async () => {
  await admin.create(ME, newTenant('acme'));
  await admin.create(ME, newTenant('beta'));
  expect((await refusal(admin.edit(ME, 'acme', {}))).code).toBe('invalid');
  expect((await refusal(admin.edit(ME, 'acme', { identity: { kind: 'nonsense' } }))).code).toBe(
    'invalid_config',
  );
  expect((await refusal(admin.edit(ME, 'acme', { name: 'X', hosts: ['beta.rf.example'] }))).code).toBe(
    'conflict',
  );
  expect((await refusal(admin.edit(ME, 'acme', { hosts: [ADMIN_HOST] }))).code).toBe('conflict');
  expect((await refusal(admin.edit(ME, 'nobody', { name: 'X' }))).code).toBe('not_found');
  expect(store.get('acme')?.name).toBe('acme');
  expect((await admin.audit()).map((entry) => entry.action)).toEqual(['tenant.created', 'tenant.created']);
});

test('suspend and resume are seen by the registry at once and audited; a deleted tenant cannot be resumed', async () => {
  await admin.create(ME, newTenant('acme'));
  expect((await admin.suspend(ME, 'acme')).status).toBe('suspended');
  expect((await registry.get('acme'))?.status).toBe('suspended');
  expect((await admin.resume(ME, 'acme')).status).toBe('active');
  await admin.remove(ME, 'acme', { confirm: 'acme' });
  expect((await refusal(admin.resume(ME, 'acme'))).code).toBe('deleted');
  expect((await refusal(admin.edit(ME, 'acme', { name: 'X' }))).code).toBe('deleted');
  expect((await admin.restore(ME, 'acme')).status).toBe('suspended');
  expect((await admin.resume(ME, 'acme')).status).toBe('active');
  expect((await admin.audit()).map((entry) => entry.action).reverse()).toEqual([
    'tenant.created',
    'tenant.suspended',
    'tenant.resumed',
    'tenant.deleted',
    'tenant.restored',
    'tenant.resumed',
  ]);
});

test('deleting takes the id typed, is soft first, and purging is a second step that takes the id again', async () => {
  await admin.create(ME, newTenant('acme'));
  expect((await refusal(admin.remove(ME, 'acme', {}))).code).toBe('confirm_mismatch');
  expect((await refusal(admin.remove(ME, 'acme', { confirm: 'Acme' }))).code).toBe('confirm_mismatch');
  expect((await refusal(admin.purge(ME, 'acme', { confirm: 'acme' }))).code).toBe('not_deleted');
  const deleted = await admin.remove(ME, 'acme', { confirm: 'acme' });
  expect(deleted.status).toBe('deleted');
  expect(deleted.deletedAt).not.toBeNull();
  // Kept: key and hosts are still there, and the host still answers (suspended, not unknown).
  expect(store.dataKeyOf('acme')).not.toBeNull();
  expect((await registry.byHost('acme.rf.example'))?.status).toBe('suspended');
  expect((await refusal(admin.purge(ME, 'acme', { confirm: 'wrong' }))).code).toBe('confirm_mismatch');
  expect(await admin.purge(ME, 'acme', { confirm: 'acme' })).toEqual({ id: 'acme', purged: true });
  expect(store.get('acme')).toBeNull();
  expect(store.dataKeyOf('acme')).toBeNull();
  expect(await registry.byHost('acme.rf.example')).toBeNull();
  expect((await admin.audit())[0]).toMatchObject({ action: 'tenant.purged', tenant: 'acme' });
});

test('a tenant listed in the platform file is shown, and cannot be changed from here', async () => {
  const listed: Tenant = {
    id: 'fixed',
    name: 'Fixed',
    status: 'active',
    hosts: ['fixed.rf.example'],
    config: RangefinderConfigSchema.parse({
      ...config,
      identity,
      admins: ['a@fixed.example', 'b@fixed.example'],
    }),
    env: {},
  };
  build([listed]);
  expect(await admin.get('fixed')).toMatchObject({ source: 'config file', adminCount: 2, status: 'active' });
  for (const act of [
    () => admin.suspend(ME, 'fixed'),
    () => admin.edit(ME, 'fixed', { name: 'X' }),
    () => admin.remove(ME, 'fixed', { confirm: 'fixed' }),
  ]) {
    expect((await refusal(act())).code).toBe('listed_in_file');
  }
  expect((await refusal(admin.create(ME, newTenant('beta', { hosts: ['fixed.rf.example'] })))).code).toBe(
    'conflict',
  );
});

test('an act whose audit entry cannot be written says so, in words that name no path', async () => {
  const broken: PlatformAuditLog = {
    record: async () => {
      throw new Error('EACCES /secret/path');
    },
    list: async () => [],
  };
  build([], broken);
  const failed = await refusal(admin.create(ME, newTenant('acme')));
  expect(failed.code).toBe('audit_failed');
  expect(failed.message).not.toContain('/secret');
});

const webhook = (urlEnv: string) => ({ ...config, notifier: { kind: 'webhook', urlEnv } });

test('by default no variable can be passed to a tenant made here, and the refusal names only the variable', async () => {
  build([], audit, { ACME_TOKEN: 'super-secret-value' });
  const refused = await refusal(admin.create(ME, newTenant('acme', { config: webhook('ACME_TOKEN') })));
  expect(refused.code).toBe('invalid_config');
  expect(refused.message).toContain('ACME_TOKEN');
  expect(refused.message).not.toContain('super-secret-value');
  expect(await registry.get('acme')).toBeNull();
  expect(await admin.audit()).toEqual([]);
});

test('a name or a prefix in platform.passableEnv is passable, and anything else is not', async () => {
  build([], audit, { TENANT_ACME_URL: 'u', OTHER_URL: 'o' }, { passableEnv: ['TENANT_', 'EXACT_NAME'] });
  expect((await admin.create(ME, newTenant('acme', { config: webhook('TENANT_ACME_URL') }))).env).toEqual([
    { name: 'TENANT_ACME_URL', set: true },
  ]);
  expect((await admin.create(ME, newTenant('beta', { config: webhook('EXACT_NAME') }))).env).toHaveLength(1);
  const refused = await refusal(admin.create(ME, newTenant('gamma', { config: webhook('OTHER_URL') })));
  expect(refused.message).toContain('OTHER_URL');
  // A prefix is a prefix, not a substring, and an exact name is not a prefix.
  expect((await refusal(admin.create(ME, newTenant('delta', { config: webhook('XTENANT_A') })))).code).toBe(
    'invalid_config',
  );
  expect(
    (await refusal(admin.create(ME, newTenant('delta', { config: webhook('EXACT_NAME_MORE') })))).code,
  ).toBe('invalid_config');
});

test("the platform's own variables are refused even when the allow-list would cover them", async () => {
  build(
    [],
    audit,
    {},
    { passableEnv: ['RF_', 'TENANT_'], ownEnv: ['RF_SESSION_SECRET', 'RF_CLIENT_SECRET'] },
  );
  for (const own of [PLATFORM_KEY_ENV, 'RF_SESSION_SECRET', 'rf_client_secret']) {
    const refused = await refusal(admin.create(ME, newTenant('acme', { config: webhook(own) })));
    expect(refused.code).toBe('invalid_config');
    expect(refused.message).toContain(own);
    expect(refused.message).toContain('belongs to the platform');
  }
  expect(await registry.get('acme')).toBeNull();
});

test('an edit is checked the same way, and a tenant left alone by an edit keeps what it had', async () => {
  build([], audit, { TENANT_A: 'a' }, { passableEnv: ['TENANT_'], ownEnv: ['RF_SESSION_SECRET'] });
  await admin.create(ME, newTenant('acme', { config: webhook('TENANT_A') }));
  const oidc = (secretEnv: string) => ({
    kind: 'oidc',
    issuer: 'https://idp.example',
    clientId: 'c',
    clientSecretEnv: secretEnv,
    sessionSecretEnv: secretEnv,
    redirectUri: 'https://acme.rf.example/auth/callback',
  });
  const refused = await refusal(admin.edit(ME, 'acme', { identity: oidc('RF_SESSION_SECRET') }));
  expect(refused.code).toBe('invalid_config');
  expect(refused.message).toContain('RF_SESSION_SECRET');
  const notListed = await refusal(admin.edit(ME, 'acme', { identity: oidc('NOT_LISTED') }));
  expect(notListed.message).toContain('NOT_LISTED');
  expect((await registry.get('acme'))?.config.identity.kind).toBe('trusted-proxy');
  const done = await admin.edit(ME, 'acme', { identity: oidc('TENANT_A') });
  expect(done.identityKind).toBe('oidc');
  // A rename does not re-read the config at all.
  expect((await admin.edit(ME, 'acme', { name: 'Renamed' })).name).toBe('Renamed');
});

test("the tenant's own data key needs no listing, and the form can ask what is passable", async () => {
  build([], audit, {}, { passableEnv: ['TENANT_', 'ONE_NAME', 'ANOTHER_'] });
  expect(admin.passable()).toEqual({ names: ['ONE_NAME'], prefixes: ['ANOTHER_', 'TENANT_'] });
  const made = await admin.create(ME, newTenant('acme'));
  expect(made.env).toEqual([]);
  expect(Object.keys((await registry.get('acme'))?.env ?? {})).toEqual([TENANT_STORE_KEY_ENV]);
  build();
  expect(admin.passable()).toEqual({ names: [], prefixes: [] });
});
