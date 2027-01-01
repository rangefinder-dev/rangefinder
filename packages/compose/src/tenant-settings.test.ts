import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { PlatformAdmin } from './platform-admin.js';
import { InMemoryPlatformAuditLog } from './platform-audit.js';
import { PlatformTenantRegistry } from './tenant-registry.js';
import { TenantSettingsError, TenantSettingsService } from './tenant-settings.js';

const PAT = { name: 'Pat Platform', email: 'pat@platform.example' };
const BOSS = { name: 'Bo Boss', email: 'boss@acme.example' };
const PROXY = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const OIDC = {
  kind: 'oidc',
  issuer: 'https://idp.example',
  clientId: 'client-1',
  clientSecretEnv: 'ACME_CLIENT_SECRET',
  sessionSecretEnv: 'ACME_SESSION_SECRET',
  redirectUri: 'https://acme.rf.example/auth/callback',
};
const JIRA = {
  kind: 'jira',
  baseUrl: 'https://acme.atlassian.example',
  projectKey: 'ABC',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { Done: 'released' },
};
const SECRETS = ['JIRA_EMAIL', 'JIRA_TOKEN', 'ACME_CLIENT_SECRET', 'ACME_SESSION_SECRET'];

let dir: string;
let store: PlatformStore;
let audit: InMemoryPlatformAuditLog;
let admin: PlatformAdmin;
let hostsChecked: string[];

/** A provider that answers as the issuer it was asked from. */
const provider = (asked: string[] = []): typeof fetch =>
  (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    asked.push(url);
    const issuer = url.replace('/.well-known/openid-configuration', '');
    return new Response(
      JSON.stringify({
        issuer,
        jwks_uri: `${issuer}/keys`,
        id_token_signing_alg_values_supported: ['RS256'],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

function build(
  over: {
    signup?: boolean;
    passable?: string[];
    fetch?: typeof fetch;
    checkHost?: (host: string) => Promise<void>;
  } = {},
) {
  const registry = new PlatformTenantRegistry({ store, env: {}, reservedHosts: ['platform.rf.example'] });
  admin = new PlatformAdmin({
    store,
    registry,
    audit,
    tenantsDir: join(dir, 'tenants'),
    adminHost: 'platform.rf.example',
    ...(over.signup ? { signupHost: 'signup.rf.example' } : {}),
    platformKeyEnv: 'RF_PLATFORM_KEY',
    env: { ACME_TOKEN: 'set', ACME_UNSET: '' },
    ownEnv: ['RF_SESSION_SECRET'],
    passableEnv: over.passable ?? ['ACME_'],
    tenantSettings: {
      checkHost: async (host) => {
        hostsChecked.push(host);
        await (over.checkHost ?? (async () => undefined))(host);
      },
      fetchFor: () => over.fetch ?? provider(),
      resolve: async () => ['93.184.216.34'],
    },
  });
}

async function makeTenant(id = 'acme', over: Record<string, unknown> = {}) {
  await admin.create(PAT, {
    id,
    hosts: [`${id}.rf.example`],
    admins: [`boss@${id}.example`],
    identity: PROXY,
    config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } },
    ...over,
  });
}

async function refused(work: Promise<unknown>): Promise<TenantSettingsError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof TenantSettingsError) return error;
    throw error;
  }
  throw new Error('was not refused');
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rf-tsettings-'));
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  audit = new InMemoryPlatformAuditLog();
  hostsChecked = [];
  build();
  await makeTenant();
});
afterEach(() => store.close());

test('the editable document holds the editable sections only, and no secret', async () => {
  const view = admin.settingsFor('acme').read(SECRETS);
  expect(Object.keys(view.sections).sort()).toEqual(
    ['admins', 'agent', 'identity', 'modules', 'notifier', 'sourceControl', 'tracker'].sort(),
  );
  for (const hidden of ['store', 'server', 'plan', 'demo']) expect(view.sections).not.toHaveProperty(hidden);
  expect(view).toMatchObject({ version: 1, hosts: ['acme.rf.example'], history: [] });
  expect(view.passable).toEqual({ names: [], prefixes: ['ACME_'] });
});

test('a change to the connections is saved, takes a new version, keeps the old one and is audited', async () => {
  const editor = admin.settingsFor('acme');
  const saved = await editor.save(
    BOSS,
    { sections: { tracker: JIRA, sourceControl: { kind: 'none' } }, version: 1 },
    SECRETS,
  );
  expect(saved.version).toBe(2);
  expect(saved.sections.tracker).toMatchObject({ kind: 'jira', baseUrl: 'https://acme.atlassian.example' });
  expect(saved.history).toHaveLength(1);
  expect(saved.history[0]).toMatchObject({ seq: 1, by: BOSS, sections: ['tracker'] });
  // The tenant is rebuilt by the host from the record's new version; the record is the one place it is kept.
  expect(JSON.parse(store.get('acme')?.config ?? '{}').tracker.kind).toBe('jira');
  const entries = await audit.list({ tenant: 'acme', action: 'tenant.settings-saved' });
  expect(entries).toHaveLength(1);
  // The platform's log does not name the tenant's person; the tenant's own history does.
  expect(entries[0]?.by).toEqual({ name: 'A tenant admin', email: 'tenant:acme' });
  expect(JSON.stringify(entries)).not.toContain(BOSS.email);
  expect(entries[0]?.detail).toEqual({ sections: 'tracker', changed: 1 });
  expect(JSON.stringify(entries)).not.toContain('atlassian');
});

test('the names a config uses are passed through only when they are secrets of the tenant or platform-listed', async () => {
  const editor = admin.settingsFor('acme');
  const config = { ...JIRA, auth: { ...JIRA.auth, tokenEnv: 'ACME_TOKEN' } };
  const check = await editor.validate(BOSS, { tracker: config }, ['JIRA_EMAIL']);
  expect(check.ok).toBe(true);
  expect(check.secrets).toEqual(
    expect.arrayContaining([
      { name: 'JIRA_EMAIL', path: 'tracker.auth.emailEnv', source: 'secret' },
      { name: 'ACME_TOKEN', path: 'tracker.auth.tokenEnv', source: 'platform' },
    ]),
  );
  // A name that is neither a secret nor passed would stop the tenant being built, so it is refused until it is set.
  const missing = await editor.validate(BOSS, { tracker: JIRA }, ['JIRA_EMAIL']);
  expect(missing.ok).toBe(false);
  expect(missing.problems.map((one) => one.path)).toEqual(['tracker.auth.tokenEnv']);
  expect(missing.problems[0]?.message).toContain('Add it under Secrets first');
  expect(missing.secrets).toContainEqual({
    name: 'JIRA_TOKEN',
    path: 'tracker.auth.tokenEnv',
    source: 'missing',
  });
  // A platform-listed name that the platform has not set is no better.
  const unset = await editor.validate(
    BOSS,
    { tracker: { ...JIRA, auth: { ...JIRA.auth, tokenEnv: 'ACME_UNSET' } } },
    ['JIRA_EMAIL'],
  );
  expect(unset.ok).toBe(false);
  await editor.save(BOSS, { sections: { tracker: config }, version: 1 }, ['JIRA_EMAIL']);
  // Only the platform-listed name is passed from the platform's environment; the tenant's own secrets are in its vault.
  expect(store.get('acme')?.passEnv).toEqual(['ACME_TOKEN']);
});

test('a name the platform itself reads can never be used, even if it is also a secret of the tenant', async () => {
  const editor = admin.settingsFor('acme');
  const check = await editor.validate(
    BOSS,
    { tracker: { ...JIRA, auth: { ...JIRA.auth, tokenEnv: 'RF_PLATFORM_KEY' } } },
    ['RF_PLATFORM_KEY'],
  );
  expect(check.ok).toBe(false);
  expect(check.problems[0]?.path).toBe('tracker.auth.tokenEnv');
  const other = await editor.validate(
    BOSS,
    { tracker: { ...JIRA, auth: { ...JIRA.auth, tokenEnv: 'rf_session_secret' } } },
    [],
  );
  expect(other.ok).toBe(false);
  expect(JSON.stringify(check)).not.toMatch(/secret value|password/);
});

test('only the editable sections can be sent: a tenant admin cannot reach its limits, store, hosts or id', async () => {
  const editor = admin.settingsFor('acme');
  for (const key of [
    'store',
    'server',
    'id',
    'hosts',
    'name',
    'status',
    'limits',
    'plan',
    'demo',
    'handoff',
  ]) {
    const check = await editor.validate(BOSS, { [key]: { path: '/etc/x' } }, []);
    expect(check.ok, key).toBe(false);
    expect(check.problems[0]?.message).toContain('kept by the platform');
  }
  const before = store.get('acme');
  await refused(
    editor.save(BOSS, { sections: { store: { path: '/tmp/x.db', keyEnv: 'K' } }, version: 1 }, []),
  );
  expect(store.get('acme')).toEqual(before);
});

test('a config with no admin cannot be saved, and an admin leaving themselves out is warned', async () => {
  const editor = admin.settingsFor('acme');
  const none = await refused(editor.save(BOSS, { sections: { admins: [] }, version: 1 }, []));
  expect(none.code).toBe('invalid_config');
  expect(none.problems[0]?.path).toBe('admins');
  const check = await editor.validate(BOSS, { admins: ['someone@acme.example'] }, []);
  expect(check.ok).toBe(true);
  expect(check.warnings.join(' ')).toContain('not in the admins list');
});

test('what reaches the server itself is refused, as for a tenant made by the platform admin', async () => {
  const editor = admin.settingsFor('acme');
  const local = await editor.validate(
    BOSS,
    { identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@x.example' } } },
    [],
  );
  expect(local.ok).toBe(false);
  expect(local.problems.map((one) => one.message).join(' ')).toContain('shared server');
});

test('a sign-in change cannot be saved before it is checked, and is saved after a check that worked', async () => {
  const asked: string[] = [];
  build({ fetch: provider(asked) });
  const editor = admin.settingsFor('acme');
  const sections = { identity: OIDC };
  const unchecked = await refused(editor.save(BOSS, { sections, version: 1 }, SECRETS));
  expect(unchecked.problems[0]?.path).toBe('identity');
  expect(unchecked.problems[0]?.message).toContain('checked first');
  expect(store.get('acme')?.version).toBe(1);
  const check = await editor.validate(BOSS, sections, SECRETS);
  expect(check).toMatchObject({ ok: true, signIn: 'checked', changed: ['identity'] });
  expect(asked).toEqual(['https://idp.example/.well-known/openid-configuration']);
  const saved = await editor.save(BOSS, { sections, version: 1 }, SECRETS);
  expect(saved.sections.identity).toMatchObject({ kind: 'oidc', clientId: 'client-1' });
  // The check holds for exactly what was checked: a different sign-in needs its own.
  const changed = { identity: { ...OIDC, clientId: 'client-2' } };
  expect((await refused(editor.save(BOSS, { sections: changed, version: 2 }, SECRETS))).code).toBe(
    'invalid_config',
  );
});

test('a sign-in whose provider does not answer, or answers as another, is refused with plain words', async () => {
  build({
    fetch: (async () =>
      new Response(
        JSON.stringify({ issuer: 'https://other.example', jwks_uri: 'https://other.example/k' }),
      )) as typeof fetch,
  });
  const editor = admin.settingsFor('acme');
  const other = await editor.validate(BOSS, { identity: OIDC }, SECRETS);
  expect(other).toMatchObject({ ok: false, signIn: 'failed' });
  expect(other.problems[0]?.message).toContain('another issuer');
  build({
    fetch: (async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.1:443 token=abc');
    }) as typeof fetch,
  });
  const down = await admin.settingsFor('acme').validate(BOSS, { identity: OIDC }, SECRETS);
  expect(down.ok).toBe(false);
  // The words of the failure are fixed: nothing of the connection error is repeated.
  expect(JSON.stringify(down)).not.toContain('ECONNREFUSED');
  expect(JSON.stringify(down)).not.toContain('token=abc');
});

test('a sign-in that names secrets that are not set, or a callback on another host, would lock everyone out and is refused', async () => {
  const editor = admin.settingsFor('acme');
  const noSecrets = await editor.validate(BOSS, { identity: OIDC }, []);
  expect(noSecrets.ok).toBe(false);
  expect(noSecrets.signIn).toBe('unchanged');
  expect(noSecrets.problems.map((one) => one.path)).toEqual(
    expect.arrayContaining(['identity.clientSecretEnv', 'identity.sessionSecretEnv']),
  );
  const elsewhere = await editor.validate(
    BOSS,
    { identity: { ...OIDC, redirectUri: 'https://beta.rf.example/auth/callback' } },
    SECRETS,
  );
  expect(elsewhere.ok).toBe(false);
  expect(elsewhere.problems.find((one) => one.path === 'identity.redirectUri')?.message).toContain(
    'acme.rf.example',
  );
});

test('a proxy sign-in change is also held until checked, and says it cannot be tried from here', async () => {
  const editor = admin.settingsFor('acme');
  const sections = { identity: { ...PROXY, audience: 'another' } };
  await refused(editor.save(BOSS, { sections, version: 1 }, []));
  const check = await editor.validate(BOSS, sections, []);
  expect(check.ok).toBe(true);
  expect(check.warnings.join(' ')).toContain('cannot be tried from here');
  await editor.save(BOSS, { sections, version: 1 }, []);
});

test('addresses typed by the tenant are checked against the platform deny list, only for what changed', async () => {
  build({
    checkHost: async (host) => {
      if (host.startsWith('10.') || host === 'internal.example') throw new Error('refused');
    },
  });
  const editor = admin.settingsFor('acme');
  const check = await editor.validate(
    BOSS,
    { tracker: { ...JIRA, baseUrl: 'https://internal.example' } },
    SECRETS,
  );
  expect(check.ok).toBe(false);
  expect(check.problems[0]?.message).toContain('internal.example');
  expect(hostsChecked).toEqual(['internal.example']);
  hostsChecked.length = 0;
  const admins = await editor.validate(BOSS, { admins: ['boss@acme.example', 'two@acme.example'] }, []);
  expect(admins.ok).toBe(true);
  expect(hostsChecked).toEqual([]);
});

test('a save over settings someone else changed first is refused', async () => {
  const editor = admin.settingsFor('acme');
  await editor.save(BOSS, { sections: { admins: ['boss@acme.example', 'a@acme.example'] }, version: 1 }, []);
  const late = await refused(
    editor.save(BOSS, { sections: { admins: ['boss@acme.example', 'b@acme.example'] }, version: 1 }, []),
  );
  expect(late.code).toBe('stale');
  expect(JSON.parse(store.get('acme')?.config ?? '{}').admins).toEqual([
    'boss@acme.example',
    'a@acme.example',
  ]);
});

test('one step back puts the earlier settings back, keeps what it replaced, and is audited', async () => {
  const editor = admin.settingsFor('acme');
  await editor.save(BOSS, { sections: { tracker: JIRA }, version: 1 }, SECRETS);
  const back = await editor.revert(BOSS, { version: 2 }, SECRETS);
  expect(back.sections.tracker).toEqual({ kind: 'none' });
  expect(back.version).toBe(3);
  // The revert is itself undoable: the settings it replaced are the newest earlier version.
  expect(back.history.map((one) => one.seq)).toEqual([2, 1]);
  const forward = await editor.revert(BOSS, { version: 3 }, SECRETS);
  expect(forward.sections.tracker).toMatchObject({ kind: 'jira' });
  expect((await audit.list({ action: 'tenant.settings-reverted' })).length).toBe(2);
  const none = admin.settingsFor('acme');
  expect(none.read([]).history.length).toBe(3);
});

test('there is nothing to go back to, or a version that is gone, in plain words', async () => {
  const editor = admin.settingsFor('acme');
  expect((await refused(editor.revert(BOSS, { version: 1 }, []))).code).toBe('no_such_version');
  expect((await refused(editor.revert(BOSS, { seq: 99, version: 1 }, []))).code).toBe('no_such_version');
});

test('five earlier versions are kept, not more', async () => {
  const editor = admin.settingsFor('acme');
  let version = 1;
  for (let n = 0; n < 7; n++) {
    const saved = await editor.save(
      BOSS,
      { sections: { admins: ['boss@acme.example', `n${n}@acme.example`] }, version },
      [],
    );
    version = saved.version;
  }
  expect(editor.read([]).history).toHaveLength(5);
});

test('an editor is bound to its own tenant: it cannot read, write or revert another', async () => {
  await makeTenant('beta');
  const a = admin.settingsFor('acme');
  await a.save(BOSS, { sections: { tracker: JIRA }, version: 1 }, SECRETS);
  const betaBefore = store.get('beta');
  expect(a.read([]).hosts).toEqual(['acme.rf.example']);
  expect(a.read([]).sections.tracker).toMatchObject({ kind: 'jira' });
  expect(admin.settingsFor('beta').read([]).sections.tracker).toEqual({ kind: 'none' });
  await a.revert(BOSS, { version: 2 }, []);
  expect(store.get('beta')).toEqual(betaBefore);
  expect(admin.settingsFor('beta').read([]).history).toEqual([]);
});

test('a tenant listed in the platform file, a deleted one and an unknown one cannot be edited from the app', async () => {
  const unknown = admin.settingsFor('nobody');
  expect(() => unknown.read([])).toThrow(TenantSettingsError);
  await admin.remove(PAT, 'acme', { confirm: 'acme' });
  expect(() => admin.settingsFor('acme').read([])).toThrow(/deleted/);
});

test('nothing of a value is in the audit log, the history list or an error', async () => {
  const editor = admin.settingsFor('acme');
  const tokenLike = 'sekret-token-value-123';
  // A value mistaken for a name is refused by the schema, and never repeated.
  const wrong = await refused(
    editor.save(
      BOSS,
      { sections: { tracker: { ...JIRA, auth: { ...JIRA.auth, tokenEnv: `${tokenLike} !` } } }, version: 1 },
      [],
    ),
  );
  expect(JSON.stringify(wrong.problems)).not.toContain(tokenLike);
  await editor.save(BOSS, { sections: { tracker: JIRA }, version: 1 }, SECRETS);
  expect(JSON.stringify(await audit.list({}))).not.toContain('JIRA_TOKEN');
});

test('the service can be made without a platform admin, and refuses what is not a tenant of the store', async () => {
  const registry = new PlatformTenantRegistry({ store, env: {} });
  const service = new TenantSettingsService({ store, registry, audit });
  expect(() => service.forTenant('acme').read([])).not.toThrow();
  expect(() => service.forTenant('zzz').read([])).toThrow(TenantSettingsError);
});

test("a new platform variable must start with the tenant's own prefix, so a shared prefix cannot reach another tenant", async () => {
  build({ passable: ['TENANT_'] });
  const editor = admin.settingsFor('acme');
  const other = await editor.validate(
    BOSS,
    { tracker: { ...JIRA, auth: { ...JIRA.auth, tokenEnv: 'TENANT_GLOBEX_TOKEN' } } },
    ['JIRA_EMAIL'],
  );
  expect(other.ok).toBe(false);
  expect(other.secrets.find((one) => one.name === 'TENANT_GLOBEX_TOKEN')?.source).toBe('missing');
});

test("a connection cannot be pointed at the tenant's own sign-in secret or store key", async () => {
  const editor = admin.settingsFor('acme');
  await editor.save(BOSS, { sections: { identity: OIDC }, version: 1 }, SECRETS).catch(() => undefined);
  const check = await editor.validate(
    BOSS,
    { identity: OIDC, tracker: { ...JIRA, auth: { ...JIRA.auth, tokenEnv: 'ACME_SESSION_SECRET' } } },
    SECRETS,
  );
  expect(check.ok).toBe(false);
  expect(check.problems.some((one) => one.path === 'tracker.auth.tokenEnv')).toBe(true);
});

test('a second tenant on the same provider and client is refused, whatever the email domains, with a 409-kind error naming both', async () => {
  await makeTenant('globex');
  const one = admin.settingsFor('globex');
  const sameClient = { ...OIDC, redirectUri: 'https://globex.rf.example/auth/callback' };
  const first = await one.validate(BOSS, { identity: sameClient }, SECRETS);
  expect(first.ok).toBe(true);
  await one.save(
    { name: 'G', email: 'boss@globex.example' },
    { sections: { identity: sameClient }, version: 1 },
    SECRETS,
  );
  const clash = await admin.settingsFor('acme').validate(BOSS, { identity: OIDC }, SECRETS);
  expect(clash.ok).toBe(false);
  const message = clash.problems.find((p) => p.path === 'identity.clientId')?.message ?? '';
  expect(message).toContain('"acme"');
  expect(message).toContain('"globex"');
  // Email domains do not make two tenants one provider's: the same people could still get into both.
  const apart = await admin
    .settingsFor('acme')
    .validate(BOSS, { identity: { ...OIDC, allowedEmailDomains: ['acme.example'] } }, SECRETS);
  expect(apart.ok).toBe(false);
  // A save is refused with its own code, which the server answers 409.
  const error = await refused(
    admin.settingsFor('acme').save(BOSS, { sections: { identity: OIDC }, version: 1 }, SECRETS),
  );
  expect(error.code).toBe('identity_clash');
  expect(JSON.stringify(error.problems)).not.toContain('client-1');
});

test('the same provider written with another case, a trailing slash or a client id in other case is the same one', async () => {
  await makeTenant('globex');
  const one = admin.settingsFor('globex');
  const sameClient = { ...OIDC, redirectUri: 'https://globex.rf.example/auth/callback' };
  await one.validate(BOSS, { identity: sameClient }, SECRETS);
  await one.save(
    { name: 'G', email: 'boss@globex.example' },
    { sections: { identity: sameClient }, version: 1 },
    SECRETS,
  );
  for (const alike of [
    { issuer: 'https://IDP.Example/' },
    { issuer: 'https://idp.example///' },
    { issuer: 'https://idp.example:443' },
    { clientId: 'CLIENT-1' },
  ]) {
    const check = await admin
      .settingsFor('acme')
      .validate(BOSS, { identity: { ...OIDC, ...alike } }, SECRETS);
    expect(check.ok, JSON.stringify(alike)).toBe(false);
  }
  const other = await admin
    .settingsFor('acme')
    .validate(BOSS, { identity: { ...OIDC, clientId: 'client-2' } }, SECRETS);
  expect(other.ok).toBe(true);
});

test('the platform sign-in can be kept and its members list changed, but only where the server offers it', async () => {
  build({ signup: true });
  await makeTenant('globex', { identity: { kind: 'platform' } });
  const editor = admin.settingsFor('globex');
  const GLOBEX = { name: 'G', email: 'boss@globex.example' };
  expect(editor.read([]).platformSignIn).toBe(true);
  const members = { members: { emails: ['Pat@Globex.example'], domains: ['globex.example'] } };
  const done = await editor.save(GLOBEX, { sections: members, version: 1 }, []);
  expect(done.sections.members).toEqual({ emails: ['pat@globex.example'], domains: ['globex.example'] });
  const bad = await editor.validate(GLOBEX, { members: { emails: ['not an address'] } }, []);
  expect(bad.ok).toBe(false);
  // Leaving it for a provider needs the provider to be tried first.
  const unchecked = await editor
    .save(GLOBEX, { sections: { identity: OIDC }, version: 2 }, SECRETS)
    .catch((e) => e);
  expect(unchecked).toMatchObject({ code: 'invalid_config' });
  expect(JSON.stringify(unchecked.problems)).toContain('must be checked first');
});

test('the platform sign-in cannot be chosen where the server does not offer it', async () => {
  const check = await admin.settingsFor('acme').validate(BOSS, { identity: { kind: 'platform' } }, []);
  expect(check.ok).toBe(false);
  expect(check.problems.some((p) => p.path === 'identity.kind')).toBe(true);
});

test('a GitHub token that is typed and not saved is read like a save would read it, before its repositories are listed', async () => {
  const editor = admin.settingsFor('acme');
  const candidate = { apiUrl: 'https://api.github.com', tokenEnv: 'GH_TOKEN' };
  const read = await editor.probeGithub(BOSS, candidate, [...SECRETS, 'GH_TOKEN']);
  expect(read).toEqual({ apiUrl: 'https://api.github.com', tokenEnv: 'GH_TOKEN' });
  // Nothing was saved by asking.
  expect(store.get('acme')?.version).toBe(1);
  // A secret that is not set is refused beside its setting.
  const missing = await refused(editor.probeGithub(BOSS, candidate, SECRETS));
  expect(missing.code).toBe('invalid_config');
  expect(missing.problems).toEqual([
    expect.objectContaining({ path: 'sourceControl.tokenEnv', message: expect.stringContaining('GH_TOKEN') }),
  ]);
  // Not an address.
  const internal = await refused(
    editor.probeGithub(BOSS, { ...candidate, apiUrl: 'nowhere' }, [...SECRETS, 'GH_TOKEN']),
  );
  expect(internal.code).toBe('invalid_config');
});

test('a Jira connection that is typed and not saved is read like a save would read it, before its statuses are looked up', async () => {
  const editor = admin.settingsFor('acme');
  const candidate = {
    baseUrl: JIRA.baseUrl,
    projectKey: JIRA.projectKey,
    auth: JIRA.auth,
  };
  const read = await editor.probeJira(BOSS, candidate, SECRETS);
  expect(read).toMatchObject({ kind: 'jira', baseUrl: JIRA.baseUrl, projectKey: 'ABC' });
  // Nothing was saved by asking.
  expect(JSON.parse(store.get('acme')?.config ?? '{}').tracker.kind).toBe('none');
  expect(store.get('acme')?.version).toBe(1);

  // A secret that is not set is refused beside its setting, though nothing would be saved.
  const missing = await refused(editor.probeJira(BOSS, candidate, ['JIRA_EMAIL']));
  expect(missing.code).toBe('invalid_config');
  expect(missing.problems).toEqual([
    expect.objectContaining({
      path: 'tracker.auth.tokenEnv',
      message: expect.stringContaining('JIRA_TOKEN'),
    }),
  ]);
  // Not a Jira Cloud address, and not a project key.
  const bad = await refused(
    editor.probeJira(BOSS, { ...candidate, baseUrl: 'nowhere', projectKey: 'no' }, SECRETS),
  );
  expect(bad.problems.map((one) => one.path)).toEqual(
    expect.arrayContaining(['tracker.baseUrl', 'tracker.projectKey']),
  );
  // A name the platform itself reads is never usable.
  const own = await refused(
    editor.probeJira(BOSS, { ...candidate, auth: { ...candidate.auth, tokenEnv: 'RF_SESSION_SECRET' } }, [
      ...SECRETS,
      'RF_SESSION_SECRET',
    ]),
  );
  expect(own.problems[0]?.message).toContain('belongs to the platform');
});

test('the lookup checks the address against the platform deny list even when it is what is saved', async () => {
  build({
    checkHost: async (host) => {
      if (host === 'internal.example') throw new Error('refused');
    },
  });
  const editor = admin.settingsFor('acme');
  const bad = await refused(
    editor.probeJira(
      BOSS,
      { baseUrl: 'https://internal.example', projectKey: 'ABC', auth: JIRA.auth },
      SECRETS,
    ),
  );
  expect(bad.problems[0]?.message).toContain('internal.example');
});

test('an empty status map is refused with a message that says what to do, and a map that is not empty saves', async () => {
  const editor = admin.settingsFor('acme');
  const check = await editor.validate(BOSS, { tracker: { ...JIRA, statusMap: {} } }, SECRETS);
  expect(check.ok).toBe(false);
  expect(check.problems).toEqual([
    {
      path: 'tracker.statusMap',
      message: expect.stringMatching(/Choose a stage for at least one Jira status.*Read statuses from Jira/),
    },
  ]);
  expect((await editor.validate(BOSS, { tracker: JIRA }, SECRETS)).ok).toBe(true);
});

test('the settings say which stages a status may be mapped to', () => {
  const view = admin.settingsFor('acme').read(SECRETS);
  expect(view.statusStages).toContain('in-build');
  expect(view.statusStages).toContain('selected');
  expect(view.statusStages).not.toContain('being-sliced');
});

test('GitHub and Confluence: what is required and left empty is refused at the setting the page has a box for', async () => {
  const editor = admin.settingsFor('acme');
  const github = await editor.validate(
    BOSS,
    {
      sourceControl: { kind: 'github', apiUrl: 'https://api.github.com', tokenEnv: 'ACME_TOKEN', repos: [] },
    },
    SECRETS,
  );
  expect(github.problems.map((one) => one.path)).toEqual(['sourceControl.repos']);
  const noToken = await editor.validate(
    BOSS,
    { sourceControl: { kind: 'github', apiUrl: 'https://api.github.com', tokenEnv: '', repos: ['a/b'] } },
    SECRETS,
  );
  expect(noToken.problems.map((one) => one.path)).toEqual(['sourceControl.tokenEnv']);
  const confluence = await editor.validate(
    BOSS,
    {
      documents: {
        kind: 'confluence',
        baseUrl: 'https://acme.atlassian.example',
        emailEnv: '',
        tokenEnv: '',
        allowedSpaces: [],
      },
    },
    SECRETS,
  );
  expect(confluence.problems.map((one) => one.path).sort()).toEqual([
    'documents.allowedSpaces',
    'documents.emailEnv',
    'documents.tokenEnv',
  ]);
});

describe('choosing a backend', () => {
  const GITHUB = { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['acme/service'] };

  test('the view carries the registry: every kind is listed with its status, and none is only planned', () => {
    const view = admin.settingsFor('acme').read(SECRETS);
    const kinds = view.backends.sourceControl.kinds;
    expect(kinds.find((one) => one.id === 'github')).toMatchObject({ status: 'available' });
    expect(kinds.filter((one) => one.status === 'planned')).toEqual([]);
    expect(kinds.find((one) => one.id === 'azure-repos')).toMatchObject({ status: 'available' });
    expect(kinds.find((one) => one.id === 'gitlab')).toMatchObject({ status: 'available' });
    expect(kinds.find((one) => one.id === 'bitbucket')).toMatchObject({ status: 'available' });
    const trackers = view.backends.tracker.kinds;
    expect(trackers.filter((one) => one.status === 'planned')).toEqual([]);
    expect(trackers.find((one) => one.id === 'jira-server')).toMatchObject({ status: 'available' });
    expect(trackers.find((one) => one.id === 'azure-boards')).toMatchObject({ status: 'available' });
    expect(Object.keys(view.backends).sort()).toEqual([
      'agent',
      'deployments',
      'documents',
      'flagService',
      'notifier',
      'observability',
      'sourceControl',
      'tracker',
    ]);
  });

  test.each([
    ['svn', 'sourceControl'],
    ['trac', 'tracker'],
  ])(
    '%s is a kind this server does not know: it is refused to check and to save, and nothing is kept',
    async (kind, section) => {
      const editor = admin.settingsFor('acme');
      const check = await editor.validate(BOSS, { [section]: { kind, tokenEnv: 'GH_TOKEN' } }, ['GH_TOKEN']);
      expect(check.ok).toBe(false);
      expect(check.problems).toEqual([
        {
          path: `${section}.kind`,
          message: expect.stringContaining('not a kind of backend this server knows'),
        },
      ]);
      const error = await refused(
        editor.save(BOSS, { sections: { [section]: { kind } }, version: 1 }, ['GH_TOKEN']),
      );
      expect(error.code).toBe('invalid_config');
      expect(store.get('acme')?.version).toBe(1);
    },
  );

  test('a kind the registry does not know is refused', async () => {
    const check = await admin.settingsFor('acme').validate(BOSS, { sourceControl: { kind: 'svn' } }, []);
    expect(check.ok).toBe(false);
    expect(check.problems[0]?.path).toBe('sourceControl.kind');
    expect(JSON.stringify(check)).not.toContain('"svn"');
  });

  test('a kind with a key it does not have is refused', async () => {
    const editor = admin.settingsFor('acme');
    await editor.save(BOSS, { sections: { sourceControl: GITHUB }, version: 1 }, ['GH_TOKEN']);
    const check = await editor.validate(BOSS, { sourceControl: { ...GITHUB, projectKey: 'ABC' } }, [
      'GH_TOKEN',
    ]);
    expect(check.ok).toBe(false);
    expect(check.problems[0]?.message).toContain('unknown setting: projectKey');
  });

  test("switching a notifier drops the old kind's settings, in the same save, and says so", async () => {
    const editor = admin.settingsFor('acme');
    const names = [...SECRETS, 'HOOK_URL'];
    await editor.save(
      BOSS,
      { sections: { notifier: { kind: 'webhook', urlEnv: 'HOOK_URL', format: 'teams' } }, version: 1 },
      names,
    );
    // A page that still sends the old kind's "format" with the new kind: it is left out, not refused.
    const check = await editor.validate(
      BOSS,
      { notifier: { kind: 'teams', urlEnv: 'HOOK_URL', format: 'teams' } },
      names,
    );
    expect(check.ok).toBe(true);
    expect(check.warnings.join(' ')).toContain('drops what was set for Webhook');
    expect(check.warnings.join(' ')).not.toContain('HOOK_URL');
    const saved = await editor.save(
      BOSS,
      { sections: { notifier: { kind: 'teams', urlEnv: 'HOOK_URL', format: 'teams' } }, version: 2 },
      names,
    );
    expect(saved.sections.notifier).toEqual({ kind: 'teams', urlEnv: 'HOOK_URL', timeoutMs: 10000 });
  });

  test('GitLab is a kind that can be chosen: its address goes through the deny list, its secret must be set, and a switch from GitHub drops what GitHub had', async () => {
    build({
      checkHost: async (host) => {
        if (host === 'internal.example') throw new Error('refused');
      },
    });
    const editor = admin.settingsFor('acme');
    const names = [...SECRETS, 'GH_TOKEN', 'GL_TOKEN'];
    await editor.save(BOSS, { sections: { sourceControl: GITHUB }, version: 1 }, names);
    const gitlab = {
      kind: 'gitlab',
      baseUrl: 'https://gitlab.example/api/v4',
      tokenEnv: 'GL_TOKEN',
      repos: ['acme/platform/service'],
    };
    // A page that still sends GitHub's own settings with the new kind: they are left out, and said so.
    const check = await editor.validate(
      BOSS,
      { sourceControl: { ...gitlab, apiUrl: 'https://api.github.com' } },
      names,
    );
    expect(check.ok).toBe(true);
    expect(check.warnings.join(' ')).toContain('drops what was set for GitHub');
    expect(check.warnings.join(' ')).not.toContain('GH_TOKEN');
    // The address is one the platform would refuse to reach, and the secret is not one that is set.
    const bad = await editor.validate(
      BOSS,
      { sourceControl: { ...gitlab, baseUrl: 'https://internal.example/api/v4' } },
      names,
    );
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]?.message).toContain('internal.example');
    const unset = await editor.validate(BOSS, { sourceControl: { ...gitlab, tokenEnv: 'GL_OTHER' } }, names);
    expect(unset.ok).toBe(false);
    expect(unset.problems[0]?.message).toContain('GL_OTHER');
    const saved = await editor.save(BOSS, { sections: { sourceControl: gitlab }, version: 2 }, names);
    expect(saved.sections.sourceControl).toMatchObject(gitlab);
    expect(JSON.stringify(saved.sections.sourceControl)).not.toContain('apiUrl');
  });

  test('Bitbucket is a kind that can be chosen: its address goes through the deny list, both secrets must be set, and repositories are workspace/repository', async () => {
    build({
      checkHost: async (host) => {
        if (host === 'internal.example') throw new Error('refused');
      },
    });
    const editor = admin.settingsFor('acme');
    const names = [...SECRETS, 'GH_TOKEN', 'BB_TOKEN', 'BB_USER'];
    await editor.save(BOSS, { sections: { sourceControl: GITHUB }, version: 1 }, names);
    const bitbucket = {
      kind: 'bitbucket',
      baseUrl: 'https://api.bitbucket.org/2.0',
      tokenEnv: 'BB_TOKEN',
      repos: ['acme/service'],
    };
    const check = await editor.validate(
      BOSS,
      { sourceControl: { ...bitbucket, apiUrl: 'https://api.github.com' } },
      names,
    );
    expect(check.ok).toBe(true);
    expect(check.warnings.join(' ')).toContain('drops what was set for GitHub');
    const bad = await editor.validate(
      BOSS,
      { sourceControl: { ...bitbucket, baseUrl: 'https://internal.example/2.0' } },
      names,
    );
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]?.message).toContain('internal.example');
    const unset = await editor.validate(
      BOSS,
      { sourceControl: { ...bitbucket, usernameEnv: 'BB_OTHER' } },
      names,
    );
    expect(unset.ok).toBe(false);
    expect(unset.problems[0]?.message).toContain('BB_OTHER');
    // GitLab's deeper paths are not Bitbucket's.
    const deep = await editor.validate(
      BOSS,
      { sourceControl: { ...bitbucket, repos: ['acme/group/service'] } },
      names,
    );
    expect(deep.ok).toBe(false);
    const withUser = { ...bitbucket, usernameEnv: 'BB_USER' };
    const saved = await editor.save(BOSS, { sections: { sourceControl: withUser }, version: 2 }, names);
    expect(saved.sections.sourceControl).toMatchObject(withUser);
    expect(JSON.stringify(saved.sections.sourceControl)).not.toContain('apiUrl');
  });

  test('Azure Repos is a kind that can be chosen: its address goes through the deny list, the token must be set, there is no user name, and repositories are project/repository', async () => {
    build({
      checkHost: async (host) => {
        if (host === 'internal.example') throw new Error('refused');
      },
    });
    const editor = admin.settingsFor('acme');
    const names = [...SECRETS, 'GH_TOKEN', 'AZ_TOKEN'];
    await editor.save(BOSS, { sections: { sourceControl: GITHUB }, version: 1 }, names);
    const azure = {
      kind: 'azure-repos',
      baseUrl: 'https://dev.azure.com/example-organisation',
      tokenEnv: 'AZ_TOKEN',
      repos: ['acme/service'],
    };
    const check = await editor.validate(
      BOSS,
      { sourceControl: { ...azure, apiUrl: 'https://api.github.com' } },
      names,
    );
    expect(check.ok).toBe(true);
    expect(check.warnings.join(' ')).toContain('drops what was set for GitHub');
    const bad = await editor.validate(
      BOSS,
      { sourceControl: { ...azure, baseUrl: 'https://internal.example/org' } },
      names,
    );
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]?.message).toContain('internal.example');
    const unset = await editor.validate(BOSS, { sourceControl: { ...azure, tokenEnv: 'AZ_OTHER' } }, names);
    expect(unset.ok).toBe(false);
    expect(unset.problems[0]?.message).toContain('AZ_OTHER');
    // GitLab's deeper paths are not Azure Repos'.
    const deep = await editor.validate(
      BOSS,
      { sourceControl: { ...azure, repos: ['acme/group/service'] } },
      names,
    );
    expect(deep.ok).toBe(false);
    const saved = await editor.save(BOSS, { sections: { sourceControl: azure }, version: 2 }, names);
    expect(saved.sections.sourceControl).toMatchObject(azure);
    expect(JSON.stringify(saved.sections.sourceControl)).not.toContain('apiUrl');
    // A personal access token is sent with no user name, so none is a setting.
    const user = await editor.validate(BOSS, { sourceControl: { ...azure, usernameEnv: 'AZ_TOKEN' } }, names);
    expect(user.ok).toBe(false);
    expect(user.problems[0]?.message).toContain('unknown setting: usernameEnv');
  });

  test('Azure Boards is a kind that can be chosen: its address goes through the deny list, its secret must be set, and a switch from Jira drops what Jira had', async () => {
    build({
      checkHost: async (host) => {
        if (host === 'internal.example') throw new Error('refused');
      },
    });
    const editor = admin.settingsFor('acme');
    const names = [...SECRETS, 'AZ_TOKEN'];
    await editor.save(BOSS, { sections: { tracker: JIRA }, version: 1 }, names);
    const azure = {
      kind: 'azure-boards',
      baseUrl: 'https://dev.azure.com/acme-org',
      project: 'Claims',
      tokenEnv: 'AZ_TOKEN',
    };
    const check = await editor.validate(BOSS, { tracker: { ...azure, projectKey: 'ABC' } }, names);
    expect(check.ok).toBe(true);
    expect(check.warnings.join(' ')).toContain('drops what was set for Jira');
    const bad = await editor.validate(
      BOSS,
      { tracker: { ...azure, baseUrl: 'https://internal.example/acme-org' } },
      names,
    );
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]?.message).toContain('internal.example');
    const unset = await editor.validate(BOSS, { tracker: { ...azure, tokenEnv: 'AZ_OTHER' } }, names);
    expect(unset.ok).toBe(false);
    expect(unset.problems[0]?.message).toContain('AZ_OTHER');
    const saved = await editor.save(BOSS, { sections: { tracker: azure }, version: 2 }, names);
    expect(saved.sections.tracker).toMatchObject(azure);
    expect(JSON.stringify(saved.sections.tracker)).not.toContain('projectKey');
  });

  test('Jira Server is a kind that can be chosen: its address goes through the deny list, its secret must be set, and a switch from Jira drops what Jira had', async () => {
    build({
      checkHost: async (host) => {
        if (host === 'internal.example') throw new Error('refused');
      },
    });
    const editor = admin.settingsFor('acme');
    const names = [...SECRETS, 'JS_TOKEN'];
    await editor.save(BOSS, { sections: { tracker: JIRA }, version: 1 }, names);
    const server = {
      kind: 'jira-server',
      baseUrl: 'https://jira.acme.example/jira',
      projectKey: 'CLAIM',
      tokenEnv: 'JS_TOKEN',
    };
    const fine = await editor.validate(BOSS, { tracker: server }, names);
    expect(fine.ok).toBe(true);
    expect(fine.warnings.join(' ')).toContain('drops what was set for Jira');
    const bad = await editor.validate(
      BOSS,
      { tracker: { ...server, baseUrl: 'https://internal.example/jira' } },
      names,
    );
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]?.message).toContain('internal.example');
    const unset = await editor.validate(BOSS, { tracker: { ...server, tokenEnv: 'JS_OTHER' } }, names);
    expect(unset.ok).toBe(false);
    expect(unset.problems[0]?.message).toContain('JS_OTHER');
    const saved = await editor.save(BOSS, { sections: { tracker: server }, version: 2 }, names);
    expect(saved.sections.tracker).toMatchObject(server);
    expect(JSON.stringify(saved.sections.tracker)).not.toContain('emailEnv');
  });

  test('deployments are a part of their own: GitHub or GitLab can be chosen, the address goes through the deny list, the token must be set, and turning it off drops it with a warning', async () => {
    build({
      checkHost: async (host) => {
        if (host === 'internal.example') throw new Error('refused');
      },
    });
    const editor = admin.settingsFor('acme');
    const names = [...SECRETS, 'DEP_TOKEN'];
    const github = {
      kind: 'github',
      apiUrl: 'https://api.github.com',
      tokenEnv: 'DEP_TOKEN',
      repos: ['acme/service'],
      productionEnvironments: ['production', 'live'],
    };
    expect((await editor.validate(BOSS, { deployments: github }, names)).ok).toBe(true);
    const bad = await editor.validate(
      BOSS,
      { deployments: { ...github, apiUrl: 'https://internal.example' } },
      names,
    );
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]?.message).toContain('internal.example');
    const unset = await editor.validate(BOSS, { deployments: { ...github, tokenEnv: 'DEP_OTHER' } }, names);
    expect(unset.ok).toBe(false);
    expect(unset.problems[0]?.message).toContain('DEP_OTHER');
    const saved = await editor.save(BOSS, { sections: { deployments: github }, version: 1 }, names);
    expect(saved.sections.deployments).toMatchObject(github);
    // GitLab in its place: what was set for GitHub is dropped, and said, without a value.
    const gitlab = {
      kind: 'gitlab',
      baseUrl: 'https://gitlab.com/api/v4',
      tokenEnv: 'DEP_TOKEN',
      repos: ['acme/group/service'],
    };
    const change = await editor.validate(
      BOSS,
      { deployments: { ...gitlab, apiUrl: 'https://api.github.com' } },
      names,
    );
    expect(change.ok).toBe(true);
    expect(change.warnings.join(' ')).toContain('from GitHub deployments');
    const off = await editor.validate(BOSS, { deployments: null }, names);
    expect(off.ok).toBe(true);
    expect(off.warnings.join(' ')).toContain('drops what was set for GitHub deployments');
    expect(JSON.stringify(off.warnings)).not.toContain('DEP_TOKEN');
  });

  test('switching the tracker to nothing leaves no secret name behind', async () => {
    const editor = admin.settingsFor('acme');
    await editor.save(BOSS, { sections: { tracker: JIRA }, version: 1 }, SECRETS);
    const check = await editor.validate(
      BOSS,
      { tracker: { kind: 'none', baseUrl: JIRA.baseUrl, auth: JIRA.auth } },
      SECRETS,
    );
    expect(check.ok).toBe(true);
    expect(check.secrets).toEqual([]);
    expect(check.warnings.join(' ')).toContain('Jira address');
    const saved = await editor.save(
      BOSS,
      { sections: { tracker: { kind: 'none', auth: JIRA.auth } }, version: 2 },
      SECRETS,
    );
    expect(saved.sections.tracker).toEqual({ kind: 'none' });
    expect(saved.secrets.filter((one) => one.path.startsWith('tracker.'))).toEqual([]);
  });

  test('LaunchDarkly is a flag service that can be chosen: its secret must be set, its address goes through the deny list, and turning it off warns what is dropped', async () => {
    build({
      checkHost: async (host) => {
        if (host === 'internal.example') throw new Error('refused');
      },
    });
    const editor = admin.settingsFor('acme');
    const names = [...SECRETS, 'LD_TOKEN'];
    const ld = { kind: 'launchdarkly', tokenEnv: 'LD_TOKEN', projectKey: 'acme-project' };
    expect((await editor.validate(BOSS, { flagService: ld }, names)).ok).toBe(true);
    const unset = await editor.validate(BOSS, { flagService: { ...ld, tokenEnv: 'LD_OTHER' } }, names);
    expect(unset.ok).toBe(false);
    expect(unset.problems[0]?.message).toContain('LD_OTHER');
    const bad = await editor.validate(
      BOSS,
      { flagService: { ...ld, baseUrl: 'https://internal.example' } },
      names,
    );
    expect(bad.ok).toBe(false);
    expect(bad.problems[0]?.message).toContain('internal.example');
    // A token pasted where its name belongs is refused, and no write method is a setting.
    const pasted = await editor.validate(BOSS, { flagService: { ...ld, tokenEnv: 'api-1234-abcd' } }, names);
    expect(pasted.ok).toBe(false);
    const saved = await editor.save(BOSS, { sections: { flagService: ld }, version: 1 }, names);
    expect(saved.sections.flagService).toMatchObject(ld);
    const off = await editor.validate(BOSS, { flagService: null }, names);
    expect(off.ok).toBe(true);
    expect(off.warnings.join(' ')).toContain('Turning off');
  });

  test('turning documents off warns what is dropped', async () => {
    const editor = admin.settingsFor('acme');
    const docs = {
      kind: 'confluence',
      baseUrl: 'https://acme.atlassian.example',
      emailEnv: 'JIRA_EMAIL',
      tokenEnv: 'JIRA_TOKEN',
      allowedSpaces: ['DOCS'],
    };
    await editor.save(BOSS, { sections: { documents: docs }, version: 1 }, SECRETS);
    const check = await editor.validate(BOSS, { documents: null }, SECRETS);
    expect(check.ok).toBe(true);
    expect(check.warnings.join(' ')).toContain('Turning off');
  });
  test('a tenant sets the agent over an API, naming the secret, and may not set a command agent', async () => {
    const editor = admin.settingsFor('acme');
    const names = [...SECRETS, 'MODEL_KEY'];
    const api = { kind: 'api', provider: 'anthropic', model: 'a-model-id', apiKeyEnv: 'MODEL_KEY' };
    const ok = await editor.validate(BOSS, { agent: api }, names);
    expect(ok.ok).toBe(true);
    expect(ok.changed).toContain('agent');
    expect(JSON.stringify(ok)).not.toContain('sk-');
    const command = await editor.validate(BOSS, { agent: { kind: 'command', preset: 'claude-code' } }, names);
    expect(command.ok).toBe(false);
    expect(JSON.stringify(command.problems)).toMatch(/not a kind of backend/);
    const unset = await editor.validate(BOSS, { agent: api }, SECRETS);
    expect(unset.ok).toBe(false);
    expect(unset.problems.map((one) => one.path)).toContain('agent.apiKeyEnv');
  });

  test('a tenant chooses where alerts and measures are read, and names the secret, never the token', async () => {
    const editor = admin.settingsFor('acme');
    const prometheus = {
      kind: 'prometheus',
      baseUrl: 'https://metrics.acme.example',
      tokenEnv: 'JIRA_TOKEN',
    };
    const saved = await editor.save(BOSS, { sections: { observability: prometheus }, version: 1 }, SECRETS);
    expect(saved.sections.observability).toMatchObject({ kind: 'prometheus', tokenEnv: 'JIRA_TOKEN' });
    expect(saved.secrets.find((one) => one.path === 'observability.tokenEnv')).toMatchObject({
      name: 'JIRA_TOKEN',
    });
    // A token pasted where its name goes is refused, and never repeated.
    const pasted = await editor.validate(
      BOSS,
      { observability: { ...prometheus, tokenEnv: 'a real token value 123' } },
      SECRETS,
    );
    expect(pasted.ok).toBe(false);
    expect(JSON.stringify(pasted)).not.toContain('a real token value 123');
    // An address that is not https is refused.
    expect(
      (
        await editor.validate(
          BOSS,
          { observability: { ...prometheus, baseUrl: 'http://m.acme.example' } },
          SECRETS,
        )
      ).ok,
    ).toBe(false);
    const off = await editor.validate(BOSS, { observability: null }, SECRETS);
    expect(off.ok).toBe(true);
    expect(off.warnings.join(' ')).toContain('Turning off');
  });
});
