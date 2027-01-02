import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  composeLive,
  HostTenantResolver,
  InMemoryPlatformAuditLog,
  PlatformAdmin,
  PlatformTenantRegistry,
  settingSchemas,
} from '@rangefinder-dev/compose';
import {
  newKey,
  openMemoryStore,
  openPlatformStore,
  type PlatformStore,
  readKey,
} from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeJira } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';
import { createTenantHost, type TenantHost } from './tenants.js';

/**
 * A tenant's own admins change their tenant's settings from the app, through the real tenant host
 * and the real platform store: the saved record is what the next request is built from. One
 * tenant's admin is a stranger to another's, and no secret is ever in an answer or a log line.
 */

const PAT = { name: 'Pat', email: 'pat@platform.example' };
const PROXY = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const JIRA = {
  kind: 'jira',
  baseUrl: 'https://acme.atlassian.example',
  projectKey: 'ABC',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { Done: 'released' },
};
const JSON_HEADERS = { 'content-type': 'application/json' };
const TOKEN_VALUE = 'jira-token-value-that-must-never-leave-the-vault';

let dir: string;
let platformStore: PlatformStore;
let audit: InMemoryPlatformAuditLog;
let admin: PlatformAdmin;
let host: TenantHost;
let errors: unknown[];
let lines: string[];
const vaults = new Map<string, ReturnType<typeof openMemoryStore>>();

const identity = {
  identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
    const email = headers['x-test-email'];
    return email ? { id: email, name: email, email, emailVerified: true } : null;
  },
};

async function makeTenant(id: string) {
  await admin.create(PAT, {
    id,
    hosts: [`${id}.rf.example`],
    admins: [`boss@${id}.example`],
    identity: PROXY,
    config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } },
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rf-tsroutes-'));
  platformStore = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  audit = new InMemoryPlatformAuditLog();
  errors = [];
  lines = [];
  vi.spyOn(console, 'error').mockImplementation((...args) => void lines.push(args.join(' ')));
  vi.spyOn(console, 'log').mockImplementation((...args) => void lines.push(args.join(' ')));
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
  });
  await makeTenant('acme');
  await makeTenant('beta');
  vaults.clear();
  host = createTenantHost({
    resolver: new HostTenantResolver(registry),
    build: (tenant) => {
      // Each tenant's own vault, kept across rebuilds as the tenant's store file is.
      let vault = vaults.get(tenant.id);
      if (!vault) {
        vault = openMemoryStore({ key: readKey(newKey(), 'T'), schemas: settingSchemas() });
        vaults.set(tenant.id, vault);
      }
      const live = composeLive(tenant.config, {}, { store: vault, tenant: tenant.id, logError: () => {} });
      const app = createApp(
        { ...live.deps(), identity },
        {
          live,
          logError: (error) => errors.push(error),
          tenantSettings: admin.settingsFor(tenant.id),
        },
      );
      return { app, live: { ...live, close: () => undefined } };
    },
    logError: (error) => errors.push(error),
  });
});
afterEach(async () => {
  await host.close();
  platformStore.close();
  vi.restoreAllMocks();
});

async function call(
  tenant: string,
  email: string | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; text: string; json: Record<string, unknown> }> {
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

const ACME = 'boss@acme.example';
const BETA = 'boss@beta.example';

test('a tenant with no live tracker is told what is missing, to everyone in it', async () => {
  const admin = await call('acme', ACME, 'GET', '/api/me');
  expect(admin.json.setup).toEqual({ missing: ['tracker'] });
  const other = await call('acme', 'someone@acme.example', 'GET', '/api/me');
  expect(other.json.setup).toEqual({ missing: ['tracker'] });
});

test('an admin sees the settings of their own tenant, and the page is offered to them alone', async () => {
  const me = await call('acme', ACME, 'GET', '/api/me');
  expect(me.json.tenantSettings).toBe(true);
  expect((await call('acme', 'someone@acme.example', 'GET', '/api/me')).json.tenantSettings).toBeUndefined();
  const read = await call('acme', ACME, 'GET', '/api/tenant-settings');
  expect(read.status).toBe(200);
  expect(read.json).toMatchObject({ version: 1, hosts: ['acme.rf.example'], vault: true });
  expect((read.json.sections as Record<string, unknown>).admins).toEqual([ACME]);
  expect(read.json.sections).not.toHaveProperty('store');
});

test('a person who is not an admin of the tenant is refused every route, and nothing is changed', async () => {
  const stranger = 'someone@acme.example';
  for (const [method, path, body] of [
    ['GET', '/api/tenant-settings', undefined],
    ['POST', '/api/tenant-settings/check', { sections: { admins: [stranger] } }],
    ['PUT', '/api/tenant-settings', { sections: { admins: [stranger] }, version: 1 }],
    ['POST', '/api/tenant-settings/revert', { version: 1 }],
  ] as const) {
    expect((await call('acme', stranger, method, path, body)).status, `${method} ${path}`).toBe(403);
    expect((await call('acme', null, method, path, body)).status, `${method} ${path}`).toBe(401);
  }
  expect(platformStore.get('acme')?.version).toBe(1);
});

test('saving changes the tenant that answers the next request, with no restart', async () => {
  const before = await call('acme', ACME, 'GET', '/api/me');
  expect(before.status).toBe(200);
  const saved = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { admins: [ACME, 'second@acme.example'] },
    version: 1,
  });
  expect(saved.status).toBe(200);
  expect(saved.json.version).toBe(2);
  // The new admin is let in by the runtime built from the new record.
  const second = await call('acme', 'second@acme.example', 'GET', '/api/tenant-settings');
  expect(second.status).toBe(200);
  expect(second.json.version).toBe(2);
  expect(host.held()).toContain('acme');
});

test('a change that does not fit says where and why, and changes nothing', async () => {
  const bad = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { admins: [] },
    version: 1,
  });
  expect(bad.status).toBe(400);
  expect(bad.json.error).toBe('invalid_settings');
  expect(bad.json.issues).toEqual([expect.objectContaining({ path: 'admins' })]);
  const outside = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { store: { path: '/tmp/x.db', keyEnv: 'K' } },
    version: 1,
  });
  expect(outside.status).toBe(400);
  expect(platformStore.get('acme')?.version).toBe(1);
  const notJson = await host.app.request('http://acme.rf.example/api/tenant-settings', {
    method: 'PUT',
    headers: { host: 'acme.rf.example', 'x-test-email': ACME },
    body: '{}',
  });
  expect(notJson.status).toBe(415);
  const extra = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { admins: [ACME] },
    version: 1,
    tenant: 'beta',
  });
  expect(extra.status).toBe(400);
});

test('two admins saving at once: the second is told to reload, and the first is kept', async () => {
  await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { admins: [ACME, 'a@acme.example'] },
    version: 1,
  });
  const late = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { admins: [ACME, 'b@acme.example'] },
    version: 1,
  });
  expect(late.status).toBe(409);
  expect(late.json.error).toBe('stale');
});

test('one step back, and the history lists who changed what, with no values', async () => {
  await call('acme', ACME, 'PUT', '/api/secrets/JIRA_TOKEN', { value: TOKEN_VALUE });
  await call('acme', ACME, 'PUT', '/api/secrets/JIRA_EMAIL', { value: 'robot@acme.example' });
  await call('acme', ACME, 'PUT', '/api/tenant-settings', { sections: { tracker: JIRA }, version: 1 });
  const read = await call('acme', ACME, 'GET', '/api/tenant-settings');
  expect(read.json.history).toEqual([
    expect.objectContaining({ seq: 1, sections: ['tracker'], by: expect.objectContaining({ email: ACME }) }),
  ]);
  const back = await call('acme', ACME, 'POST', '/api/tenant-settings/revert', { version: 2 });
  expect(back.status).toBe(200);
  expect((back.json.sections as Record<string, unknown>).tracker).toEqual({ kind: 'none' });
  expect(
    (await call('acme', ACME, 'POST', '/api/tenant-settings/revert', { seq: 42, version: 3 })).status,
  ).toBe(404);
});

test('a secret named by the settings is read from the tenant vault; its value is in no answer, log or error', async () => {
  // The tenant sets its secret through the vault route, as before. Only its name is ever shown again.
  const put = await call('acme', ACME, 'PUT', '/api/secrets/JIRA_TOKEN', {
    value: TOKEN_VALUE,
    purpose: 'other',
  });
  expect(put.status).toBe(200);
  await call('acme', ACME, 'PUT', '/api/secrets/JIRA_EMAIL', {
    value: 'robot@acme.example',
    purpose: 'other',
  });
  const answers = [put.text];
  const check = await call('acme', ACME, 'POST', '/api/tenant-settings/check', {
    sections: { tracker: JIRA },
  });
  answers.push(check.text);
  expect(check.json).toMatchObject({ ok: true });
  expect(check.json.secrets).toEqual(
    expect.arrayContaining([{ name: 'JIRA_TOKEN', path: 'tracker.auth.tokenEnv', source: 'secret' }]),
  );
  const saved = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { tracker: JIRA },
    version: 1,
  });
  answers.push(saved.text);
  answers.push((await call('acme', ACME, 'GET', '/api/tenant-settings')).text);
  answers.push((await call('acme', ACME, 'GET', '/api/secrets')).text);
  answers.push((await call('acme', ACME, 'GET', '/api/audit')).text);
  answers.push((await call('acme', ACME, 'GET', '/api/settings')).text);
  answers.push(
    (
      await call('acme', ACME, 'PUT', '/api/tenant-settings', {
        sections: { tracker: { ...JIRA, projectKey: 'no' } },
        version: 2,
      })
    ).text,
  );
  for (const text of answers) expect(text).not.toContain(TOKEN_VALUE);
  expect(JSON.stringify(await audit.list({}))).not.toContain(TOKEN_VALUE);
  expect(JSON.stringify(platformStore.list())).not.toContain(TOKEN_VALUE);
  expect(platformStore.get('acme')?.config).not.toContain(TOKEN_VALUE);
  expect(lines.join('\n')).not.toContain(TOKEN_VALUE);
  expect(JSON.stringify(errors.map((error) => String(error)))).not.toContain(TOKEN_VALUE);
});

test('an admin of one tenant can read nothing of another, and cannot change it', async () => {
  await call('acme', ACME, 'PUT', '/api/secrets/JIRA_TOKEN', { value: TOKEN_VALUE });
  await call('acme', ACME, 'PUT', '/api/tenant-settings', { sections: { tracker: JIRA }, version: 1 });
  const betaBefore = platformStore.get('beta');
  // On the other tenant's host, with this tenant's admin: a stranger.
  for (const [method, path, body] of [
    ['GET', '/api/tenant-settings', undefined],
    ['GET', '/api/secrets', undefined],
    ['PUT', '/api/tenant-settings', { sections: { admins: [ACME] }, version: 1 }],
    ['POST', '/api/tenant-settings/revert', { version: 1 }],
  ] as const) {
    const result = await call('beta', ACME, method, path, body);
    expect(result.status, `${method} ${path}`).toBe(403);
    expect(result.text).not.toContain('atlassian');
  }
  expect(platformStore.get('beta')).toEqual(betaBefore);
  // Beta's own admin sees beta's settings and beta's (empty) vault.
  const own = await call('beta', BETA, 'GET', '/api/tenant-settings');
  expect((own.json.sections as Record<string, unknown>).tracker).toEqual({ kind: 'none' });
  expect(own.text).not.toContain('acme.atlassian');
  expect((await call('beta', BETA, 'GET', '/api/secrets')).json.secrets).toEqual([]);
  // Beta's admin saves beta only.
  await call('beta', BETA, 'PUT', '/api/tenant-settings', {
    sections: { admins: [BETA, 'x@beta.example'] },
    version: 1,
  });
  expect(JSON.parse(platformStore.get('acme')?.config ?? '{}').admins).toEqual([ACME]);
});

test('a tenant admin cannot change their tenant limits, status, hosts or id by any route here', async () => {
  const before = platformStore.get('acme');
  for (const sections of [
    { hosts: ['evil.example'] },
    { status: 'active' },
    { id: 'beta' },
    { limits: { perTenantRequestsPerMinute: 1000000 } },
    { server: { host: '0.0.0.0', port: 80 } },
  ]) {
    expect((await call('acme', ACME, 'PUT', '/api/tenant-settings', { sections, version: 1 })).status).toBe(
      400,
    );
    expect((await call('acme', ACME, 'POST', '/api/tenant-settings/check', { sections })).json.ok).toBe(
      false,
    );
  }
  const after = platformStore.get('acme');
  expect(after).toEqual(before);
});

test('where the deployment has no platform admin to save through, the routes say so plainly and the page is not offered', async () => {
  const live = composeLive(
    (await new PlatformTenantRegistry({ store: platformStore, env: {} }).get('acme'))?.config as never,
    {},
    {
      store: openMemoryStore({ key: readKey(newKey(), 'T'), schemas: settingSchemas() }),
      logError: () => {},
    },
  );
  const app = createApp({ ...live.deps(), identity }, { live, logError: () => {} });
  const headers = { 'x-test-email': ACME };
  const read = await app.request('/api/tenant-settings', { headers });
  expect(read.status).toBe(404);
  expect(await read.json()).toEqual({ error: 'not_available' });
  const me = await (await app.request('/api/me', { headers })).json();
  expect(me).not.toHaveProperty('tenantSettings');
});

test('settings that name a secret that is not set are refused, and a secret the settings use cannot be deleted', async () => {
  const early = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { tracker: JIRA },
    version: 1,
  });
  expect(early.status).toBe(400);
  expect(JSON.stringify(early.json.issues)).toContain('Add it under Secrets first');
  await call('acme', ACME, 'PUT', '/api/secrets/JIRA_TOKEN', { value: TOKEN_VALUE });
  await call('acme', ACME, 'PUT', '/api/secrets/JIRA_EMAIL', { value: 'robot@acme.example' });
  expect(
    (await call('acme', ACME, 'PUT', '/api/tenant-settings', { sections: { tracker: JIRA }, version: 1 }))
      .status,
  ).toBe(200);
  const kept = await call('acme', ACME, 'DELETE', '/api/secrets/JIRA_TOKEN', {});
  expect(kept.status).toBe(409);
  expect(kept.json.error).toBe('secret_in_use');
  expect((await call('acme', ACME, 'GET', '/api/secrets')).text).toContain('JIRA_TOKEN');
  // Replacing is always allowed; so is deleting one nothing uses.
  expect(
    (await call('acme', ACME, 'PUT', '/api/secrets/JIRA_TOKEN', { value: `${TOKEN_VALUE}2` })).status,
  ).toBe(200);
  await call('acme', ACME, 'PUT', '/api/secrets/SPARE', { value: 'x' });
  expect((await call('acme', ACME, 'DELETE', '/api/secrets/SPARE', {})).status).toBe(200);
});

test('the check routes, which make the server reach out to addresses an admin typed, are limited per admin', async () => {
  const sections = { admins: [ACME] };
  const statuses: number[] = [];
  for (let i = 0; i < 40; i += 1) {
    statuses.push((await call('acme', ACME, 'POST', '/api/tenant-settings/check', { sections })).status);
  }
  expect(statuses).toContain(429);
  expect(statuses.slice(0, 5).every((status) => status === 200)).toBe(true);
  // The Setup check is held to the same limit.
  const setup: number[] = [];
  for (let i = 0; i < 40; i += 1) setup.push((await call('acme', ACME, 'GET', '/api/check')).status);
  expect(setup).toContain(429);
  // Another tenant's admin has a bucket of their own.
  expect(
    (await call('beta', BETA, 'POST', '/api/tenant-settings/check', { sections: { admins: [BETA] } })).status,
  ).toBe(200);
});

// --- the Jira lookup that builds the status map ---

const SITE = 'https://example.atlassian.net';
const LOOKUP = {
  baseUrl: SITE,
  projectKey: 'ABC',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
};

async function withFakeJira(run: (jira: ReturnType<typeof fakeJira>) => Promise<void>) {
  const jira = fakeJira({ features: [], slices: [], tasks: [] } as never, { statuses: ['Parked'] });
  vi.stubGlobal('fetch', jira.fetch);
  try {
    await run(jira);
  } finally {
    vi.unstubAllGlobals();
  }
}

const setSecrets = async () => {
  await call('acme', ACME, 'PUT', '/api/secrets/JIRA_TOKEN', { value: TOKEN_VALUE });
  await call('acme', ACME, 'PUT', '/api/secrets/JIRA_EMAIL', { value: 'robot@acme.example' });
};

test('an admin reads the statuses of their Jira project with the secrets they set, before anything is saved, and the map saves', async () => {
  await setSecrets();
  await withFakeJira(async (jira) => {
    const got = await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', LOOKUP);
    expect(got.status).toBe(200);
    const statuses = got.json.statuses as Array<{ status: string; stage: string | null }>;
    expect(statuses.map((one) => one.status)).toEqual(expect.arrayContaining(['Backlog', 'Parked']));
    // A name that says a stage is placed; one that says none is left for the person.
    expect(statuses.find((one) => one.status === 'Parked')?.stage).toBeNull();
    expect(got.json.unplaced).toEqual(expect.arrayContaining(['Parked']));
    expect(Object.keys(got.json.map as object).length).toBeGreaterThan(3);
    // It asked Jira as the account the secrets name, and nothing leaked back.
    const auth = new Headers(jira.requests[0]?.init.headers).get('authorization') ?? '';
    expect(Buffer.from(auth.replace('Basic ', ''), 'base64').toString()).toBe(
      `robot@acme.example:${TOKEN_VALUE}`,
    );
    expect(got.text).not.toContain(TOKEN_VALUE);
    // Nothing was saved by looking.
    expect(platformStore.get('acme')?.config).not.toContain('atlassian');

    // The map it suggested is a map that saves.
    const saved = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
      sections: { tracker: { ...JIRA, baseUrl: SITE, statusMap: got.json.map } },
      version: 1,
    });
    expect(saved.status).toBe(200);
  });
});

test('an admin reads the Jira projects and the fields that could hold a team, with the secrets they set', async () => {
  await setSecrets();
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (url: string | URL) => {
    const at = String(url);
    seen.push(at);
    const body = at.includes('/project/search')
      ? {
          values: [
            { key: 'RAN', name: 'Rangefinder' },
            { key: 'bad key', name: 'x' },
          ],
        }
      : at.includes('/rest/api/3/field')
        ? [
            { id: 'customfield_10001', name: 'Team', schema: { type: 'team', custom: 'x:atlassian-team' } },
            { id: 'customfield_10002', name: 'Squad', schema: { type: 'string', custom: 'x:textfield' } },
            { id: 'customfield_10003', name: 'Notes', schema: { type: 'string', custom: 'x:textarea' } },
            { id: 'summary', name: 'Summary', schema: { type: 'string' } },
          ]
        : {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  try {
    const { projectKey: _unused, ...site } = LOOKUP;
    const projects = await call('acme', ACME, 'POST', '/api/tenant-settings/jira-list', {
      ...site,
      what: 'projects',
    });
    expect(projects.status).toBe(200);
    expect(projects.json.projects).toEqual([{ key: 'RAN', name: 'Rangefinder' }]);
    const fields = await call('acme', ACME, 'POST', '/api/tenant-settings/jira-list', {
      ...site,
      what: 'fields',
      projectKey: 'RAN',
    });
    expect(fields.status).toBe(200);
    expect(fields.json.fields).toEqual([
      { id: 'customfield_10002', name: 'Squad', kind: 'text' },
      { id: 'customfield_10001', name: 'Team', kind: 'team' },
    ]);
    expect(projects.text + fields.text).not.toContain(TOKEN_VALUE);
    // Teams need the project and a custom field to read them from.
    const bare = await call('acme', ACME, 'POST', '/api/tenant-settings/jira-list', {
      ...site,
      what: 'teams',
    });
    expect(bare.status).toBe(400);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('the Jira lists are for an admin alone and say which secret is missing', async () => {
  const body = { ...LOOKUP, what: 'projects' };
  expect(
    (await call('acme', 'someone@acme.example', 'POST', '/api/tenant-settings/jira-list', body)).status,
  ).toBe(403);
  const early = await call('acme', ACME, 'POST', '/api/tenant-settings/jira-list', body);
  expect(early.status).toBe(400);
  expect(JSON.stringify(early.json.issues)).toContain('Add it under Secrets first');
});

test('the lookup is for an admin of the tenant alone, and needs the secrets set first', async () => {
  expect((await call('acme', null, 'POST', '/api/tenant-settings/jira-statuses', LOOKUP)).status).toBe(401);
  expect(
    (await call('acme', 'someone@acme.example', 'POST', '/api/tenant-settings/jira-statuses', LOOKUP)).status,
  ).toBe(403);
  // Another tenant's admin has no say here.
  expect((await call('acme', BETA, 'POST', '/api/tenant-settings/jira-statuses', LOOKUP)).status).toBe(403);
  const early = await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', LOOKUP);
  expect(early.status).toBe(400);
  expect(JSON.stringify(early.json.issues)).toContain('Add it under Secrets first');
});

test('the lookup refuses what is not a Jira address, a platform variable it may not read, and extra fields', async () => {
  await setSecrets();
  const refused = await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', {
    ...LOOKUP,
    baseUrl: 'not an address',
  });
  expect(refused.status).toBe(400);
  expect(refused.json.error).toBe('invalid_settings');
  const platform = await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', {
    ...LOOKUP,
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'RF_PLATFORM_KEY' },
  });
  expect(platform.status).toBe(400);
  expect(
    (await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', { ...LOOKUP, extra: 1 })).status,
  ).toBe(400);
  expect((await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', {})).status).toBe(400);
});

test('when Jira does not accept the account or the project, the answer says which in plain words and no detail of Jira', async () => {
  await setSecrets();
  await withFakeJira(async (jira) => {
    jira.failNext(401);
    const denied = await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', LOOKUP);
    expect(denied.status).toBe(503);
    expect(denied.json.error).toBe('jira_unreachable');
    expect(JSON.stringify(denied.json.issues)).toContain('did not accept the account');
    jira.failNext(404);
    expect(
      JSON.stringify(
        (await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', LOOKUP)).json.issues,
      ),
    ).toContain('no such project');
    jira.failNext('network');
    expect(
      JSON.stringify(
        (await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', LOOKUP)).json.issues,
      ),
    ).toContain('could not be reached');
    for (const answer of [denied.text]) expect(answer).not.toContain('simulated failure');
  });
});

test('an empty status map is refused on save with a plain message that says what to do', async () => {
  await setSecrets();
  const empty = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { tracker: { ...JIRA, statusMap: {} } },
    version: 1,
  });
  expect(empty.status).toBe(400);
  expect(JSON.stringify(empty.json.issues)).toContain('Choose a stage for at least one Jira status');
  expect(JSON.stringify(empty.json.issues)).toContain('tracker.statusMap');
});

test('the lookup, which makes the server reach out to an address an admin typed, is limited per admin', async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 40; i += 1) {
    statuses.push((await call('acme', ACME, 'POST', '/api/tenant-settings/jira-statuses', LOOKUP)).status);
  }
  expect(statuses).toContain(429);
});

test('GET returns the backends of every category, each with its status, to an admin only', async () => {
  const read = await call('acme', ACME, 'GET', '/api/tenant-settings');
  const backends = read.json.backends as Record<
    string,
    { kinds: Array<{ id: string; status: string; fields: unknown[] }> }
  >;
  expect(Object.keys(backends).sort()).toEqual([
    'agent',
    'deployments',
    'documents',
    'flagService',
    'notifier',
    'observability',
    'sourceControl',
    'tracker',
  ]);
  const planned = (name: string) => backends[name]?.kinds.filter((one) => one.status === 'planned');
  // Every kind has an adapter now, so none is only planned.
  expect(planned('sourceControl')?.map((one) => one.id)).toEqual([]);
  expect(planned('tracker')?.map((one) => one.id)).toEqual([]);
  expect(backends.tracker?.kinds.find((one) => one.id === 'jira-server')?.status).toBe('available');
  expect(backends.tracker?.kinds.find((one) => one.id === 'azure-boards')?.status).toBe('available');
  expect(backends.sourceControl?.kinds.find((one) => one.id === 'azure-repos')?.status).toBe('available');
  expect(backends.sourceControl?.kinds.find((one) => one.id === 'github')?.fields.length).toBeGreaterThan(0);
  // Nothing of any tenant is in it, and a person who is not an admin is not told it.
  expect(read.text).not.toContain('acme.atlassian');
  const stranger = await call('acme', 'someone@acme.example', 'GET', '/api/tenant-settings');
  expect(stranger.status).toBe(403);
  expect(stranger.text).not.toContain('azure-boards');
});

test('an unknown backend is refused by check and by save, however the request is made', async () => {
  const before = platformStore.get('acme');
  let checked = 0;
  for (const section of [
    { tracker: { kind: 'trac' } },
    { tracker: { kind: 'trac', tokenEnv: 'GL_TOKEN' } },
    { sourceControl: { kind: 'cvs', tokenEnv: 'GL_TOKEN', repos: ['acme/x'] } },
    { sourceControl: { kind: 'svn' } },
    { sourceControl: { kind: ['github'] } },
    { sourceControl: { kind: 'GitHub ' } },
  ]) {
    // The check routes are rate limited, so only the first few are checked as well as saved.
    if (checked < 4) {
      checked += 1;
      const check = await call('acme', ACME, 'POST', '/api/tenant-settings/check', { sections: section });
      expect(check.status, JSON.stringify(section)).toBe(200);
      expect(check.json.ok).toBe(false);
    }
    const save = await call('acme', ACME, 'PUT', '/api/tenant-settings', { sections: section, version: 1 });
    expect(save.status, JSON.stringify(section)).toBe(400);
    expect(save.json.error).toBe('invalid_settings');
  }
  const named = await call('acme', ACME, 'POST', '/api/tenant-settings/check', {
    sections: { tracker: { kind: 'trac' } },
  });
  expect(JSON.stringify(named.json.problems)).toContain('not a kind of backend this server knows');
  expect(JSON.stringify(named.json)).not.toContain('"trac"');
  expect(platformStore.get('acme')).toEqual(before);
});

test('switching a backend drops the old one in the same save, and the check says what', async () => {
  await call('acme', ACME, 'PUT', '/api/secrets/HOOK_URL', { value: 'https://hooks.example/abc' });
  const first = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { notifier: { kind: 'webhook', urlEnv: 'HOOK_URL', format: 'slack' } },
    version: 1,
  });
  expect(first.status).toBe(200);
  const sections = { notifier: { kind: 'teams', urlEnv: 'HOOK_URL', format: 'slack' } };
  const check = await call('acme', ACME, 'POST', '/api/tenant-settings/check', { sections });
  expect(check.json.ok).toBe(true);
  expect(JSON.stringify(check.json.warnings)).toContain('drops what was set for Webhook');
  const saved = await call('acme', ACME, 'PUT', '/api/tenant-settings', { sections, version: 2 });
  expect(saved.status).toBe(200);
  expect((saved.json.sections as Record<string, unknown>).notifier).toEqual({
    kind: 'teams',
    urlEnv: 'HOOK_URL',
    timeoutMs: 10000,
  });
  expect(saved.text).not.toContain('hooks.example');
  // A key the kind does not have, sent with the kind it is already: refused, not dropped.
  const stray = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { notifier: { kind: 'teams', urlEnv: 'HOOK_URL', format: 'slack' } },
    version: 3,
  });
  expect(stray.status).toBe(400);
  expect(JSON.stringify(stray.json)).toContain('unknown setting: format');
});

test('a sign-in that another tenant already has is a 409 that names both tenants and no client id', async () => {
  const oidc = (extra: Record<string, unknown> = {}) => ({
    kind: 'oidc',
    issuer: 'https://idp.example',
    clientId: 'shared-client',
    clientSecretEnv: 'ACME_CLIENT_SECRET',
    sessionSecretEnv: 'ACME_SESSION_SECRET',
    redirectUri: 'https://acme.rf.example/auth/callback',
    ...extra,
  });
  const beta = platformStore.get('beta');
  if (!beta) throw new Error('no beta');
  platformStore.update('beta', {
    config: JSON.stringify({
      ...JSON.parse(beta.config),
      identity: oidc({ redirectUri: 'https://beta.rf.example/auth/callback' }),
    }),
  });
  const saved = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
    sections: { identity: oidc({ issuer: 'https://IDP.example/', clientId: 'SHARED-CLIENT' }) },
    version: 1,
  });
  expect(saved.status).toBe(409);
  expect(saved.json.error).toBe('identity_clash');
  expect(saved.text).toContain('\\"acme\\" and \\"beta\\"');
  expect(saved.text).not.toMatch(/shared-client/i);
  // Nothing was saved.
  expect(JSON.parse(platformStore.get('acme')?.config ?? '{}').identity.kind).toBe('trusted-proxy');
});

test('a tenant that chooses Jira Server is read with its token, through the fake, and its work is on the list', async () => {
  const { fakeJiraServer, jiraServerSeed, TOKEN } = await import(
    '../../adapter-jira-server/src/test-support/fake-jira-server.js'
  );
  const slice = (key: string) => ({
    key,
    title: `Slice of acme: ${key}`,
    stage: 'ready' as const,
    featureKey: null,
    owningTeam: 'claims',
    intent: '',
    examples: [],
    blockers: [],
    updatedAt: '2026-11-20T10:00:00.000Z',
    rank: null,
  });
  const fake = fakeJiraServer(
    jiraServerSeed({ features: [], slices: [slice('X-1'), slice('X-2')], tasks: [] } as never),
    { pageSize: 100 },
  );
  vi.stubGlobal('fetch', fake.fetch);
  try {
    await call('acme', ACME, 'PUT', '/api/secrets/JS_TOKEN', { value: TOKEN });
    const saved = await call('acme', ACME, 'PUT', '/api/tenant-settings', {
      sections: {
        tracker: {
          kind: 'jira-server',
          baseUrl: 'https://jira.example/jira',
          projectKey: 'CLAIM',
          tokenEnv: 'JS_TOKEN',
        },
      },
      version: 1,
    });
    expect(saved.status, saved.text).toBe(200);
    const list = await call('acme', ACME, 'GET', '/api/slices');
    expect(list.status, list.text).toBe(200);
    expect((list.json.slices as Array<{ title: string }>).map((one) => one.title).sort()).toEqual([
      'Slice of acme: X-1',
      'Slice of acme: X-2',
    ]);
    expect(list.json.problems).toEqual([]);
    expect(list.text).not.toContain(TOKEN);
    expect(fake.forbidden).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});
