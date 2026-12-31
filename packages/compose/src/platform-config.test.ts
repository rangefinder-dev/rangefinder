import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { ConfigError } from './config.js';
import { PlatformLimits } from './limits.js';
import {
  describePassable,
  envNamesOf,
  loadPlatform,
  PlatformConfigSchema,
  pickEnv,
  platformLimitsFromFile,
  platformOwnEnv,
  refuseEnv,
} from './platform-config.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-platform-config-'));
});

const TENANT_CONFIG = `
modules: { plan: false, review: false, boardSummary: true }
tracker: { kind: memory }
identity:
  kind: trusted-proxy
  header: x-proxy-assertion
  jwksUrl: https://proxy.example/keys
  issuer: https://proxy.example
  audience: rangefinder
`;
const write = (name: string, text: string): string => {
  const path = join(dir, name);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
};

test('a platform file lists tenants by id, hosts and the path of their own config, relative to the file', () => {
  write('tenants/acme.yaml', TENANT_CONFIG);
  write('globex.yaml', TENANT_CONFIG);
  const path = write(
    'platform.yaml',
    `
server: { host: 127.0.0.1, port: 4500 }
maxHeld: 7
tenants:
  - id: acme
    name: Acme
    hosts: [acme.rf.example]
    config: tenants/acme.yaml
  - id: globex
    hosts: [globex.rf.example, rf.globex.example]
    config: ${join(dir, 'globex.yaml')}
`,
  );
  const loaded = loadPlatform(path, { SECRET: 'x' });
  expect(loaded.file.server.port).toBe(4500);
  expect(loaded.file.maxHeld).toBe(7);
  expect(loaded.tenants.map((one) => [one.id, one.name, one.status, one.hosts])).toEqual([
    ['acme', 'Acme', 'active', ['acme.rf.example']],
    ['globex', 'globex', 'active', ['globex.rf.example', 'rf.globex.example']],
  ]);
  expect(loaded.tenants[0]?.config.tracker.kind).toBe('memory');
});

test('a tenant reads only the variables its entry names, and never the rest of the platform environment', () => {
  write('a.yaml', TENANT_CONFIG);
  const path = write(
    'platform.yaml',
    'tenants:\n  - { id: acme, hosts: [acme.example], config: a.yaml, passEnv: [JIRA_TOKEN, ABSENT] }',
  );
  const { tenants } = loadPlatform(path, { JIRA_TOKEN: 'tok', PLATFORM_SECRET: 'nope' });
  expect(tenants[0]?.env).toEqual({ JIRA_TOKEN: 'tok' });
  expect(pickEnv({ A: '1', B: '2' }, ['A'])).toEqual({ A: '1' });
});

test('a tenant whose store key is not passed to it is refused, in words that name the setting', () => {
  write('a.yaml', `${TENANT_CONFIG}store: { path: /data/acme.db, keyEnv: ACME_KEY }\n`);
  const path = write('platform.yaml', 'tenants:\n  - { id: acme, hosts: [acme.example], config: a.yaml }');
  expect(() => loadPlatform(path, {})).toThrow(
    /ACME_KEY \(store\.keyEnv\), which must be listed in its passEnv/,
  );
});

test('two tenants may not share an id, a host, or a store file, and what reaches the machine is refused', () => {
  write('a.yaml', `${TENANT_CONFIG}store: { path: /data/one.db, keyEnv: K }\n`);
  write('b.yaml', `${TENANT_CONFIG}store: { path: /data/one.db, keyEnv: K }\n`);
  write('demo.yaml', `${TENANT_CONFIG}demo: true\n`);
  const entry = (id: string, host: string, file: string) =>
    `  - { id: ${id}, hosts: [${host}], config: ${file}, passEnv: [K] }`;
  const platform = (...entries: string[]) => write('p.yaml', `tenants:\n${entries.join('\n')}`);
  expect(() => loadPlatform(platform(entry('a', 'a.x', 'a.yaml'), entry('a', 'b.x', 'b.yaml')), {})).toThrow(
    /already a tenant "a"/,
  );
  expect(() => loadPlatform(platform(entry('a', 'a.x', 'a.yaml'), entry('b', 'a.x', 'b.yaml')), {})).toThrow(
    /host a.x already belongs/,
  );
  expect(() => loadPlatform(platform(entry('a', 'a.x', 'a.yaml'), entry('b', 'b.x', 'b.yaml')), {})).toThrow(
    /share a store file/,
  );
  expect(() => loadPlatform(platform(entry('d', 'd.x', 'demo.yaml')), {})).toThrow(/demo/);
});

test('a bad file says where, and a tenant config that is bad says which tenant', () => {
  expect(() => PlatformConfigSchema.parse({})).toThrow(/lists no tenant/);
  write('bad.yaml', 'tracker: { kind: nonsense }');
  const path = write('p.yaml', 'tenants:\n  - { id: acme, hosts: [a.example], config: bad.yaml }');
  expect(() => loadPlatform(path, {})).toThrow(/^Tenant "acme": Config file .*bad\.yaml is invalid/);
  expect(() => loadPlatform(write('q.yaml', 'tenants: []\nsurprise: 1'), {})).toThrow(
    /surprise: unknown setting/,
  );
  expect(() =>
    loadPlatform(write('r.yaml', 'tenants:\n  - { id: Acme, hosts: [A.example:8443], config: x }'), {}),
  ).toThrow(ConfigError);
  expect(() => loadPlatform(join(dir, 'missing.yaml'), {})).toThrow(/Cannot read platform config file/);
  expect(() => loadPlatform(join(dir, 'p.txt'), {})).toThrow(/must end in/);
});

test('the names of the variables a config reads are found by their names alone, and never their values', () => {
  const found = envNamesOf({
    tracker: { auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' } },
    store: { path: '/x', keyEnv: 'KEY' },
    list: [{ urlEnv: 'CHAT' }],
    plain: 'NOT_A_NAME_FIELD',
    badEnv: 'has spaces',
  });
  expect(found).toEqual(['CHAT', 'JIRA_EMAIL', 'JIRA_TOKEN', 'KEY']);
});

const ADMIN_FILE = {
  store: { path: '/var/rf/platform.db', keyEnv: 'RF_PLATFORM_KEY' },
  platform: {
    adminHost: 'platform.rf.example',
    admins: ['Pat@Platform.example', 'pat@platform.example'],
    identity: {
      kind: 'trusted-proxy',
      header: 'x-platform-assertion',
      jwksUrl: 'https://platform-proxy.example/keys',
      issuer: 'https://platform-proxy.example',
      audience: 'rangefinder-platform',
    },
  },
};

test('a platform file may name the platform admin: its own host, its own sign-in and its admins', () => {
  const parsed = PlatformConfigSchema.parse(ADMIN_FILE);
  expect(parsed.platform?.adminHost).toBe('platform.rf.example');
  expect(parsed.platform?.admins).toEqual(['pat@platform.example']);
  expect(parsed.platform?.identity.kind).toBe('trusted-proxy');
});

test('the platform admin needs the platform store, a real sign-in, and for OIDC a callback of its own', () => {
  const base = {
    store: { path: '/var/rf/platform.db', keyEnv: 'RF_PLATFORM_KEY' },
    platform: {
      adminHost: 'platform.rf.example',
      admins: ['pat@platform.example'],
      identity: {
        kind: 'oidc',
        issuer: 'https://login.example',
        clientId: 'x',
        clientSecretEnv: 'A',
        sessionSecretEnv: 'B',
      },
    },
  };
  const issues = (value: unknown) => {
    const result = PlatformConfigSchema.safeParse(value);
    return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
  };
  expect(issues(base)).toContain('platform.identity.redirectUri');
  expect(
    issues({
      ...base,
      platform: {
        ...base.platform,
        identity: { ...base.platform.identity, redirectUri: 'https://platform.rf.example/auth/callback' },
      },
    }),
  ).toEqual([]);
  const { store: _store, ...noStore } = base;
  expect(issues({ ...noStore, tenants: [] })).toContain('platform');
  const local = {
    ...base.platform,
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  };
  expect(issues({ ...base, platform: local }).length).toBeGreaterThan(0);
  expect(issues({ ...base, platform: { ...base.platform, admins: [] } })).toContain('platform.admins');
});

test('no tenant may answer to the platform admin host', () => {
  write('a.yaml', TENANT_CONFIG);
  const path = write(
    'platform.yaml',
    `
store: { path: /var/rf/platform.db, keyEnv: RF_PLATFORM_KEY }
platform:
  adminHost: acme.rf.example
  admins: [pat@platform.example]
  identity:
    kind: trusted-proxy
    header: x-platform-assertion
    jwksUrl: https://platform-proxy.example/keys
    issuer: https://platform-proxy.example
    audience: rangefinder-platform
tenants:
  - id: acme
    hosts: [acme.rf.example]
    config: a.yaml
`,
  );
  expect(() => loadPlatform(path, {})).toThrow(/platform admin host/);
});

const oidcPlatform = (passableEnv?: string[]) => ({
  store: { path: '/var/rf/platform.db', keyEnv: 'RF_PLATFORM_KEY' },
  platform: {
    adminHost: 'platform.rf.example',
    admins: ['pat@platform.example'],
    identity: {
      kind: 'oidc',
      issuer: 'https://login.example',
      clientId: 'x',
      clientSecretEnv: 'RF_CLIENT_SECRET',
      sessionSecretEnv: 'RF_SESSION_SECRET',
      redirectUri: 'https://platform.rf.example/auth/callback',
    },
    ...(passableEnv ? { passableEnv } : {}),
  },
});

test('platform.passableEnv is empty by default, and holds names or prefixes that end in an underscore', () => {
  const parsed = PlatformConfigSchema.parse(oidcPlatform());
  expect(parsed.platform?.passableEnv).toEqual([]);
  expect(PlatformConfigSchema.parse(oidcPlatform(['TENANT_', 'ACME_TOKEN'])).platform?.passableEnv).toEqual([
    'TENANT_',
    'ACME_TOKEN',
  ]);
  for (const bad of ['has space', '1abc', 'A_', '']) {
    expect(PlatformConfigSchema.safeParse(oidcPlatform([bad])).success).toBe(false);
  }
});

test("a platform.passableEnv entry that is the platform's own variable is refused at load, naming it", () => {
  for (const own of ['RF_PLATFORM_KEY', 'RF_SESSION_SECRET', 'rf_client_secret']) {
    const result = PlatformConfigSchema.safeParse(oidcPlatform(['TENANT_', own]));
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path.join('.')).toBe('platform.passableEnv.1');
      expect(result.error.issues[0]?.message).toContain(own);
    }
  }
});

test("the platform's own variables are its store key and its sign-in and session secrets", () => {
  const file = PlatformConfigSchema.parse(oidcPlatform(['TENANT_']));
  expect(platformOwnEnv(file)).toEqual(['RF_CLIENT_SECRET', 'RF_PLATFORM_KEY', 'RF_SESSION_SECRET']);
  expect(describePassable(['TENANT_', 'B', 'A', 'X_'])).toEqual({
    names: ['A', 'B'],
    prefixes: ['TENANT_', 'X_'],
  });
});

test('refuseEnv puts the platform first, then the allow-list, and names one variable only', () => {
  const rules = { passable: ['TENANT_', 'EXACT'], own: ['RF_PLATFORM_KEY', 'TENANT_OWN'] };
  expect(refuseEnv(['TENANT_A', 'EXACT'], rules)).toBeNull();
  expect(refuseEnv(['TENANT_OWN'], rules)).toMatch(/TENANT_OWN.*belongs to the platform/);
  expect(refuseEnv(['TENANT_A', 'NOPE', 'OTHER'], rules)).toMatch(/NOPE/);
  expect(refuseEnv(['TENANT_A', 'NOPE', 'OTHER'], rules)).not.toMatch(/OTHER|TENANT_A/);
  expect(refuseEnv(['ANYTHING'], { passable: undefined, own: [] })).toBeNull();
  expect(refuseEnv(['ANYTHING'], { passable: [], own: [] })).toMatch(/ANYTHING/);
  expect(refuseEnv(['MINE'], { passable: [], own: [], except: ['MINE'] })).toBeNull();
});

const SERVER = 'server: { host: 127.0.0.1, port: 4500 }';
const parseFile = (extra: string) =>
  PlatformConfigSchema.safeParse(parseYaml(`${SERVER}\nstore: { path: /d/p.db, keyEnv: K }\n${extra}`));

test('limits is optional, may be "off", or a section whose every field is optional', () => {
  expect(parseFile('').success).toBe(true);
  expect(parseFile('limits: off').success).toBe(true);
  expect(parseFile('limits: {}').success).toBe(true);
  const full = parseFile(`limits:
  perTenantRequestsPerMinute: 600
  platformRequestsPerMinute: 6000
  adminRequestsPerMinute: 60
  unknownHostPerMinute: 80
  outboundPerHour: 5000
  modelCallsPerDay: 500
  pinConnections: false
  allowHosts: [jira.corp.example]`);
  expect(full.success).toBe(true);
});

test('limits refuses a mistake: unknown field, zero, a fraction, or a bad host', () => {
  expect(parseFile('limits: { perTenantRequests: 5 }').success).toBe(false);
  expect(parseFile('limits: { perTenantRequestsPerMinute: 0 }').success).toBe(false);
  expect(parseFile('limits: { outboundPerHour: 1.5 }').success).toBe(false);
  expect(parseFile('limits: { allowHosts: [Jira.Example:80] }').success).toBe(false);
  expect(parseFile('limits: on').success).toBe(false);
});

test('platformLimitsFromFile: no section gives the defaults, "off" gives none, fields override only themselves', () => {
  expect(platformLimitsFromFile(undefined)).toBeInstanceOf(PlatformLimits);
  // Default tenant request limit: burst 200. An override of 3 a minute has a burst of 5.
  const at = 0;
  const own = platformLimitsFromFile({ perTenantRequestsPerMinute: 3 }, () => at) as PlatformLimits;
  const verdicts = Array.from({ length: 6 }, () => own.admit('acme').ok);
  expect(verdicts).toEqual([true, true, true, true, true, false]);
  const defaults = platformLimitsFromFile(undefined, () => at) as PlatformLimits;
  expect(Array.from({ length: 200 }, () => defaults.admit('acme').ok).every(Boolean)).toBe(true);
  expect(defaults.admit('acme').ok).toBe(false);
  // A field left out keeps its default: outbound and the deny list are still there.
  expect(own.outboundFor('acme')).toBeDefined();
  expect(platformLimitsFromFile({ allowHosts: ['jira.corp.example'] })?.outboundFor('acme')).toBeDefined();
});

test('"limits: off" turns off the request limits and the budgets but keeps the deny list for addresses a tenant controls', async () => {
  const off = platformLimitsFromFile('off') as PlatformLimits;
  expect(off).toBeInstanceOf(PlatformLimits);
  // No request limit at all.
  expect(Array.from({ length: 5000 }, () => off.admit('acme').ok).every(Boolean)).toBe(true);
  // But a tenant's fetch refuses an internal address, and the address check says so too.
  const outbound = off.outboundFor('acme');
  expect(outbound).toBeDefined();
  await expect(outbound?.fetch('https://169.254.169.254/latest/meta-data')).rejects.toThrow(
    /not a public one/,
  );
  await expect(off.assertReachable('10.0.0.5')).rejects.toThrow();
  // The default tenant (a single config file) is not touched.
  expect(off.outboundFor('default')).toBeUndefined();
});

test('unsafeAllowPrivateTenantUrls is the one switch that lifts the deny list, with or without "limits: off"', async () => {
  expect(platformLimitsFromFile('off', undefined, { unsafeAllowPrivateTenantUrls: true })).toBeUndefined();
  expect(platformLimitsFromFile('off', undefined, { unsafeAllowPrivateTenantUrls: false })).toBeInstanceOf(
    PlatformLimits,
  );
  const lifted = platformLimitsFromFile({ outboundPerHour: 5 }, undefined, {
    unsafeAllowPrivateTenantUrls: true,
  }) as PlatformLimits;
  await expect(lifted.assertReachable('10.0.0.5')).resolves.toBeUndefined();
  const kept = platformLimitsFromFile({ outboundPerHour: 5 }) as PlatformLimits;
  await expect(kept.assertReachable('10.0.0.5')).rejects.toThrow();
  expect(parseFile('unsafeAllowPrivateTenantUrls: true').success).toBe(true);
  expect(parseFile('unsafeAllowPrivateTenantUrls: yes please').success).toBe(false);
});
