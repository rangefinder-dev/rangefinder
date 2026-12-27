import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ConfigError, RangefinderConfigSchema } from './config.js';
import { firstIdentityClash, normaliseIssuer, oidcClientKey } from './identity-clash.js';
import { PlatformAdmin, PlatformAdminError } from './platform-admin.js';
import { InMemoryPlatformAuditLog } from './platform-audit.js';
import { loadPlatform } from './platform-config.js';
import type { Tenant } from './tenant.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

const ME = { name: 'Pat Platform', email: 'pat@platform.example' };
const ADMIN_HOST = 'platform.rf.example';
const PROXY = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const oidc = (over: Record<string, unknown> = {}) => ({
  kind: 'oidc',
  issuer: 'https://idp.example',
  clientId: 'client-1',
  clientSecretEnv: 'SOME_CLIENT_SECRET',
  sessionSecretEnv: 'SOME_SESSION_SECRET',
  redirectUri: 'https://one.rf.example/auth/callback',
  ...over,
});
const base = { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } };

let dir: string;
let store: PlatformStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-clash-'));
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
});
afterEach(() => store.close());

test('issuers are compared ignoring case, a trailing slash, a default port, a query and a fragment', () => {
  const same = normaliseIssuer('https://idp.example/tenant');
  for (const alike of [
    'https://IdP.Example/Tenant',
    'https://idp.example/tenant/',
    'https://idp.example/tenant//',
    'https://idp.example:443/tenant',
    ' https://idp.example/tenant ',
    'https://idp.example/tenant?x=1#y',
  ]) {
    expect(normaliseIssuer(alike), alike).toBe(same);
  }
  expect(normaliseIssuer('https://idp.example/other')).not.toBe(same);
  expect(normaliseIssuer('https://other.example/tenant')).not.toBe(same);
});

test('only OpenID Connect sign-ins have a client key, and the client id is compared ignoring case', () => {
  expect(oidcClientKey(PROXY)).toBeNull();
  expect(oidcClientKey({ kind: 'platform' })).toBeNull();
  expect(oidcClientKey(undefined)).toBeNull();
  expect(oidcClientKey(oidc())).toBe(
    oidcClientKey(oidc({ clientId: 'CLIENT-1', issuer: 'https://IDP.example/' })),
  );
  expect(oidcClientKey(oidc())).not.toBe(oidcClientKey(oidc({ clientId: 'client-2' })));
  expect(
    firstIdentityClash([
      { id: 'a', identity: oidc() },
      { id: 'b', identity: PROXY },
    ]),
  ).toBeNull();
  expect(
    firstIdentityClash([
      { id: 'a', identity: oidc() },
      { id: 'b', identity: oidc({ issuer: 'https://idp.example/' }) },
    ]),
  ).toEqual(['a', 'b']);
});

const write = (name: string, text: string): string => {
  const path = join(dir, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
};
const tenantYaml = (issuer: string, clientId: string) => `
modules: { plan: false, review: false, boardSummary: false }
tracker: { kind: none }
identity:
  kind: oidc
  issuer: ${issuer}
  clientId: ${clientId}
  clientSecretEnv: A_CLIENT_SECRET
  sessionSecretEnv: A_SESSION_SECRET
  redirectUri: https://a.rf.example/auth/callback
`;

test('a platform file whose two tenants share an issuer and client id is refused, naming both tenants', () => {
  write('a.yaml', tenantYaml('https://idp.example', 'client-1'));
  write('b.yaml', tenantYaml('https://IDP.example/', 'Client-1'));
  const path = write(
    'platform.yaml',
    `
server: { host: 127.0.0.1, port: 4500 }
tenants:
  - { id: acme, hosts: [acme.rf.example], config: a.yaml }
  - { id: globex, hosts: [globex.rf.example], config: b.yaml }
`,
  );
  let said = '';
  try {
    loadPlatform(path, {});
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    said = (error as Error).message;
  }
  expect(said).toContain('"acme"');
  expect(said).toContain('"globex"');
  expect(said).not.toContain('client-1');
});

test('a platform file whose tenants have different clients, or no OIDC, loads', () => {
  write('a.yaml', tenantYaml('https://idp.example', 'client-1'));
  write('b.yaml', tenantYaml('https://idp.example', 'client-2'));
  const path = write(
    'platform.yaml',
    `
server: { host: 127.0.0.1, port: 4500 }
tenants:
  - { id: acme, hosts: [acme.rf.example], config: a.yaml }
  - { id: globex, hosts: [globex.rf.example], config: b.yaml }
`,
  );
  expect(loadPlatform(path, {}).tenants).toHaveLength(2);
});

const listed = (identity: unknown): Tenant => ({
  id: 'fixed',
  name: 'Fixed',
  status: 'active',
  hosts: ['fixed.rf.example'],
  config: RangefinderConfigSchema.parse({ ...base, identity, admins: ['a@fixed.example'] }),
  env: {},
});

function admin(fixed: readonly Tenant[] = []) {
  const registry = new PlatformTenantRegistry({
    store,
    fixed,
    env: {},
    reservedHosts: [ADMIN_HOST],
    logError: () => undefined,
  });
  return {
    registry,
    admin: new PlatformAdmin({
      store,
      registry,
      audit: new InMemoryPlatformAuditLog(),
      tenantsDir: join(dir, 'tenants'),
      adminHost: ADMIN_HOST,
      platformKeyEnv: 'RF_PLATFORM_KEY',
      passableEnv: ['ONE_', 'TWO_'],
    }),
  };
}
const made = (id: string, identity: unknown) => ({
  id,
  hosts: [`${id}.rf.example`],
  admins: [`boss@${id}.example`],
  identity,
  config: base,
});
const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PlatformAdminError) return error;
    throw error;
  }
  throw new Error('was not refused');
};

test('the platform admin cannot create a second tenant with the same issuer and client id (409 conflict naming both)', async () => {
  const a = admin();
  await a.admin.create(
    ME,
    made('one', oidc({ clientSecretEnv: 'ONE_SECRET', sessionSecretEnv: 'ONE_SESSION' })),
  );
  const error = await refusal(
    a.admin.create(
      ME,
      made(
        'two',
        oidc({
          issuer: 'https://IDP.example/',
          clientSecretEnv: 'TWO_SECRET',
          sessionSecretEnv: 'TWO_SESSION',
        }),
      ),
    ),
  );
  expect(error.code).toBe('conflict');
  expect(error.message).toContain('"one"');
  expect(error.message).toContain('"two"');
  expect(store.get('two')).toBeNull();
});

test("an edit that would give a tenant another one's client is refused, and an edit of the same tenant is not", async () => {
  const a = admin();
  await a.admin.create(
    ME,
    made('one', oidc({ clientSecretEnv: 'ONE_SECRET', sessionSecretEnv: 'ONE_SESSION' })),
  );
  await a.admin.create(ME, made('two', PROXY));
  const error = await refusal(
    a.admin.edit(ME, 'two', {
      identity: oidc({
        clientId: 'CLIENT-1',
        clientSecretEnv: 'TWO_SECRET',
        sessionSecretEnv: 'TWO_SESSION',
      }),
    }),
  );
  expect(error.code).toBe('conflict');
  expect(error.message).toContain('"two"');
  expect(JSON.parse(store.get('two')?.config ?? '{}').identity.kind).toBe('trusted-proxy');
  // The tenant that has it can change its own settings (and keep the same client).
  const kept = await a.admin.edit(ME, 'one', { name: 'One' });
  expect(kept.name).toBe('One');
  await a.admin.edit(ME, 'one', {
    identity: oidc({ clientSecretEnv: 'ONE_SECRET', sessionSecretEnv: 'ONE_SESSION', sessionHours: 4 }),
  });
});

test('a tenant listed in the platform file wins: a tenant made here with its client is refused', async () => {
  const a = admin([listed(oidc({ redirectUri: 'https://fixed.rf.example/auth/callback' }))]);
  const error = await refusal(
    a.admin.create(
      ME,
      made('newer', oidc({ clientSecretEnv: 'ONE_SECRET', sessionSecretEnv: 'ONE_SESSION' })),
    ),
  );
  expect(error.code).toBe('conflict');
  expect(error.message).toContain('"fixed"');
  expect(error.message).toContain('"newer"');
});

test('a stored tenant that shares a client with a tenant listed in the file stops start-up, naming both', () => {
  const a = admin();
  store.insert(
    {
      id: 'stored',
      name: 'Stored',
      hosts: ['stored.rf.example'],
      config: JSON.stringify({ ...base, identity: oidc(), admins: ['b@stored.example'] }),
      passEnv: [],
      storePath: null,
      legacySessionsUntil: null,
    },
    null,
  );
  expect(a.registry).toBeDefined();
  expect(
    () => new PlatformTenantRegistry({ store, fixed: [listed(oidc())], env: {}, logError: () => undefined }),
  ).toThrow(/"fixed".*"stored"|"stored".*"fixed"/);
});

test('two stored tenants that already share a client are logged once at start, not refused', () => {
  for (const id of ['s1', 's2']) {
    store.insert(
      {
        id,
        name: id,
        hosts: [`${id}.rf.example`],
        config: JSON.stringify({ ...base, identity: oidc(), admins: [`b@${id}.example`] }),
        passEnv: [],
        storePath: null,
        legacySessionsUntil: null,
      },
      null,
    );
  }
  const lines: string[] = [];
  new PlatformTenantRegistry({ store, env: {}, logError: (line) => lines.push(line) });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('"s1"');
  expect(lines[0]).toContain('"s2"');
  expect(lines[0]).not.toContain('client-1');
});

test('importing a tenant whose sign-in another has is refused', () => {
  const a = admin([listed(oidc())]);
  expect(() =>
    a.registry.importTenant({
      id: 'imported',
      hosts: ['imported.rf.example'],
      config: RangefinderConfigSchema.parse({ ...base, identity: oidc(), admins: ['c@imported.example'] }),
      env: {},
    }),
  ).toThrow(/"imported" and "fixed"|"fixed" and "imported"/);
});
