import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  composeLive,
  InMemoryPlatformAuditLog,
  PlatformAdmin,
  PlatformLimits,
  PlatformTenantRegistry,
  type RangefinderConfig,
  RangefinderConfigSchema,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, openPlatformStore, readKey } from '@rangefinder-dev/store';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApp } from './app.js';

/**
 * On a shared server a tenant's admin chooses the addresses its connections point at, and the Setup
 * check, the suggestion buttons, the drift check and the diagnostics all reach out to them with the
 * tenant's own credentials. Every one of them must go through the tenant's guarded fetch (the deny
 * list, the pinned connection, the budgets), so that none of them can be used to probe an internal
 * address. Here every address is one that must never be connected to; nothing may be.
 */

const ADMIN = 'boss@acme.example';
const ENV = {
  JIRA_EMAIL: 'ada@example.com',
  JIRA_TOKEN: 'jira-token-value',
  GH_TOKEN: 'gh-token-value',
  GL_TOKEN: 'gl-token-value',
  BB_TOKEN: 'bb-token-value',
  AZ_TOKEN: 'az-token-value',
  CE: 'ada@example.com',
  CT: 'confluence-token-value',
  OIDC_SECRET: 'oidc-secret-value-0123456789',
  OIDC_SESSION: 'oidc-session-secret-value-0123456789abcdef',
};
const PROXY = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};

/** Addresses that are inside a network, written the ways a person may write them. */
const PRIVATE_HOSTS = [
  '169.254.169.254',
  '10.1.2.3',
  '192.168.0.10',
  '127.0.0.1',
  'localhost',
  '[::1]',
  '[::ffff:7f00:1]',
  '2130706433',
  // A public-looking name that the resolver answers with a private address (rebinding, as far as the deny list can tell).
  'inside.rebind.example',
];

const resolve = async (host: string): Promise<string[]> =>
  host.endsWith('rebind.example') ? ['10.9.9.9'] : ['93.184.216.34'];

let globalFetch: ReturnType<typeof vi.spyOn>;
let connected: string[];
beforeEach(() => {
  connected = [];
  // The global fetch must never be used for a tenant's address: if it is, this answers, and the test says so.
  globalFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    return new Response('{}', { status: 200 });
  });
});
afterEach(() => {
  globalFetch.mockRestore();
});

function limitsWith(over: ConstructorParameters<typeof PlatformLimits>[0] = {}): PlatformLimits {
  return new PlatformLimits({
    denyPrivate: { resolve },
    // A connection that is made at all is recorded: none may be.
    pinConnections: {
      request: ((options: { hostname?: string; host?: string }) => {
        connected.push(String(options.hostname ?? options.host));
        throw new Error('a connection was made');
      }) as never,
    },
    ...over,
  });
}

function tenantConfig(
  host: string,
  source: 'github' | 'gitlab' | 'bitbucket' | 'azure-repos',
): RangefinderConfig {
  const sources = {
    github: { kind: 'github', apiUrl: `https://${host}`, tokenEnv: 'GH_TOKEN', repos: ['org/repo'] },
    gitlab: { kind: 'gitlab', baseUrl: `https://${host}/api/v4`, tokenEnv: 'GL_TOKEN', repos: ['org/repo'] },
    bitbucket: {
      kind: 'bitbucket',
      baseUrl: `https://${host}/2.0`,
      tokenEnv: 'BB_TOKEN',
      repos: ['org/repo'],
    },
    'azure-repos': {
      kind: 'azure-repos',
      baseUrl: `https://${host}/example-org`,
      tokenEnv: 'AZ_TOKEN',
      repos: ['org/repo'],
    },
  } as const;
  return RangefinderConfigSchema.parse({
    modules: { plan: true, review: true, boardSummary: true, specify: true },
    tracker: {
      kind: 'jira',
      baseUrl: `https://${host}`,
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap: { 'In Dev': 'in-build' },
    },
    sourceControl: sources[source],
    documents: {
      kind: 'confluence',
      baseUrl: `https://${host}`,
      emailEnv: 'CE',
      tokenEnv: 'CT',
      allowedSpaces: ['ONE'],
    },
    identity: {
      kind: 'oidc',
      // A provider's address must be a public name: this one answers with a private address.
      issuer: 'https://idp.rebind.example/t1',
      redirectUri: 'https://acme.rf.example/auth/callback',
      clientId: 'rangefinder',
      clientSecretEnv: 'OIDC_SECRET',
      sessionSecretEnv: 'OIDC_SESSION',
      allowedEmailDomains: ['example.com'],
    },
    admins: [ADMIN],
  });
}

function tenantApp(config: RangefinderConfig, limits: PlatformLimits | undefined) {
  const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const outbound = limits?.outboundFor('acme');
  const live = composeLive(config, ENV, { store, tenant: 'acme', ...(outbound ? { outbound } : {}) });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const app = createApp(
    { ...live.deps(), identity },
    {
      live,
      logError: () => undefined,
      check: { env: ENV },
      checkLimiter: { take: () => ({ ok: true as const }) },
    },
  );
  return {
    live,
    get: async (path: string) => {
      const res = await app.request(path, { headers: { 'x-test-email': ADMIN } });
      const text = await res.text();
      return { status: res.status, text };
    },
  };
}

const SUGGESTIONS = [
  'status-map',
  'admins',
  'identity?issuer=https://inside.rebind.example/t1',
  'board-limits',
  'platform-stories',
  'main-line',
  'repos',
  'team-ids',
  'fields',
];

describe.each(PRIVATE_HOSTS)('a tenant whose connections point at %s', (host) => {
  test.each(['github', 'gitlab', 'bitbucket', 'azure-repos'] as const)(
    'the Setup check, the suggestions, the drift check and the diagnostics connect to nothing (%s)',
    async (source) => {
      const { get, live } = tenantApp(tenantConfig(host, source), limitsWith());
      const sections = JSON.parse((await get('/api/check/sections')).text).sections as { name: string }[];
      expect(sections.map((s) => s.name)).toEqual(
        expect.arrayContaining(['tracker', 'source-control', 'documents']),
      );

      const whole = await get('/api/check');
      expect(whole.status).toBe(200);
      for (const { name } of sections) {
        expect((await get(`/api/check/section/${name}`)).status, name).toBe(200);
      }
      for (const path of SUGGESTIONS) {
        const answer = await get(`/api/settings/suggest/${path}`);
        // Unreachable is a plain 502 or an answer that says so; what matters is below: nothing was connected.
        expect([200, 502, 503], path).toContain(answer.status);
      }
      expect([200, 502, 503]).toContain((await get('/api/settings/drift')).status);
      expect((await get('/api/diagnostics')).status).toBe(200);

      expect(globalFetch, 'the global fetch was used for a tenant address').not.toHaveBeenCalled();
      expect(connected, 'a connection was made to a tenant address').toEqual([]);
      live.close();
    },
  );

  test('the sections that reach out say plainly that the address is not reached', async () => {
    const { get, live } = tenantApp(tenantConfig(host, 'github'), limitsWith());
    for (const name of ['tracker', 'source-control', 'documents']) {
      const { section } = JSON.parse((await get(`/api/check/section/${name}`)).text) as {
        section: { status: string; problems: { message: string; fix: string }[] };
      };
      expect(section.status, name).toBe('problem');
      // Said in plain words, the same whatever the address is: the page is no way to learn what lives there.
      if (name !== 'tracker') {
        expect(section.problems.map((p) => p.message).join(' '), name).toMatch(/could not be reached/);
      }
    }
    const identity = JSON.parse((await get('/api/check/section/identity')).text).section as {
      problems: unknown[];
    };
    expect(identity.problems.length).toBeGreaterThan(0);
    live.close();
  });
});

test('limits.allowHosts: a host the operator lists is reached by the check, and one beside it is not', async () => {
  const limits = limitsWith({ denyPrivate: { resolve, allowHosts: ['allowed.rebind.example'] } });
  const allowed = tenantApp(tenantConfig('allowed.rebind.example', 'gitlab'), limits);
  await allowed.get('/api/check/section/source-control');
  // The connection is made, because the operator said this name may be.
  expect(connected).toContain('allowed.rebind.example');
  allowed.live.close();
  connected = [];
  const other = tenantApp(tenantConfig('other.rebind.example', 'gitlab'), limits);
  await other.get('/api/check/section/source-control');
  expect(connected).toEqual([]);
  other.live.close();
});

test('single-tenant behaviour is unchanged: an operator-set private host (a self-managed GitLab) is reached', async () => {
  const { get, live } = tenantApp(tenantConfig('10.1.2.3', 'gitlab'), undefined);
  const { section } = JSON.parse((await get('/api/check/section/source-control')).text);
  expect(section.name).toBe('source-control');
  expect(globalFetch).toHaveBeenCalled();
  expect(globalFetch.mock.calls.some(([url]) => String(url).startsWith('https://10.1.2.3/api/v4'))).toBe(
    true,
  );
  live.close();
});

test('without the guard the same check would reach out (the control for the tests above)', async () => {
  // A deployment with no limits at all is the single-tenant one: the check asks the global fetch, as before.
  const { get, live } = tenantApp(tenantConfig('jira.example', 'github'), undefined);
  await get('/api/check/section/tracker');
  expect(globalFetch).toHaveBeenCalled();
  live.close();
});

// --- Every route that can make the server reach out on a tenant admin's behalf, and the rest as a net. ---

/**
 * The routes that reach out to an address a tenant admin typed or configured, with what each is sent.
 * Adding a route that does so means adding it here (a route that is not listed is still swept below
 * with an empty body, which catches one that needs none). The test fails if one listed is gone.
 */
const OUTBOUND_ROUTES: Record<string, unknown> = {
  'GET /api/check': undefined,
  'GET /api/check/section/:name': undefined,
  'GET /api/check/symptoms': undefined,
  'GET /api/diagnostics': undefined,
  'GET /api/settings/drift': undefined,
  'GET /api/settings/suggest/admins': undefined,
  'GET /api/settings/suggest/board-limits': undefined,
  'GET /api/settings/suggest/fields': undefined,
  'GET /api/settings/suggest/identity': undefined,
  'GET /api/settings/suggest/main-line': undefined,
  'GET /api/settings/suggest/platform-stories': undefined,
  'GET /api/settings/suggest/repos': undefined,
  'GET /api/settings/suggest/status-map': undefined,
  'GET /api/settings/suggest/team-ids': undefined,
  'POST /api/board/send': {},
  'POST /api/connection/test': {},
  'POST /api/connection/github/test': {},
  'POST /api/tenant-settings/check': { sections: { tracker: { kind: 'none' } } },
  'POST /api/tenant-settings/github-repos': {
    apiUrl: 'https://169.254.169.254',
    tokenEnv: 'GITHUB_TOKEN',
  },
  'POST /api/tenant-settings/jira-statuses': {
    baseUrl: 'https://169.254.169.254',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  },
};

const sweepDir = mkdtempSync(join(tmpdir(), 'rf-check-guard-'));
const platformStore = openPlatformStore({ path: join(sweepDir, 'platform.db'), key: readKey(newKey(), 'K') });
const registry = new PlatformTenantRegistry({
  store: platformStore,
  env: {},
  reservedHosts: ['platform.rf.example'],
});
afterAll(() => platformStore.close());

async function sweepApp(limits: PlatformLimits) {
  const admin = new PlatformAdmin({
    store: platformStore,
    registry,
    audit: new InMemoryPlatformAuditLog(),
    tenantsDir: join(sweepDir, 'tenants'),
    adminHost: 'platform.rf.example',
    platformKeyEnv: 'K',
    env: {},
    // As the server wires it (cli/tenants-command.ts): the same deny list, and the tenant's own fetch.
    tenantSettings: {
      checkHost: (host) => limits.assertReachable(host),
      fetchFor: (id) => limits.outboundFor(id)?.fetch,
    },
  });
  if (!(await registry.get('acme'))) {
    await admin.create(
      { name: 'Pat', email: 'pat@platform.example' },
      {
        id: 'acme',
        hosts: ['acme.rf.example'],
        admins: [ADMIN],
        identity: PROXY,
        config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } },
      },
    );
  }
  const config = tenantConfig('169.254.169.254', 'github');
  const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const outbound = limits.outboundFor('acme');
  const live = composeLive(config, ENV, { store, tenant: 'acme', ...(outbound ? { outbound } : {}) });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const app = createApp(
    { ...live.deps(), identity },
    {
      live,
      logError: () => undefined,
      check: { env: ENV },
      tenantSettings: admin.settingsFor('acme'),
      checkLimiter: { take: () => ({ ok: true as const }) },
    },
  );
  return { app, live };
}

const concrete = (path: string) =>
  path
    .replace(':name', 'tracker')
    .replace(':owner', 'o')
    .replace(':repo', 'r')
    .replace(':number', '1')
    .replace(/:\w+(\{[^}]*\})?/g, 'X-1');

describe('every route that can reach out for a tenant', () => {
  test('the routes listed as reaching out are all registered, so a rename or removal is noticed', async () => {
    const { app, live } = await sweepApp(limitsWith());
    const registered = new Set(app.routes.map((route) => `${route.method} ${route.path}`));
    for (const route of Object.keys(OUTBOUND_ROUTES)) expect(registered.has(route), route).toBe(true);
    live.close();
  });

  test('none of them, nor any other route, connects anywhere when the tenant points at an internal address', async () => {
    const { app, live } = await sweepApp(limitsWith());
    const routes = [
      ...new Set(
        app.routes
          .filter((route) => route.method !== 'ALL' && route.path.startsWith('/api'))
          .map((route) => `${route.method} ${route.path}`),
      ),
    ].sort();
    expect(routes.length).toBeGreaterThan(50);
    for (const route of routes) {
      const [method = 'GET', path = ''] = route.split(' ');
      const body = route in OUTBOUND_ROUTES ? OUTBOUND_ROUTES[route] : {};
      const res = await app.request(`http://acme.rf.example${concrete(path)}`, {
        method,
        headers: {
          host: 'acme.rf.example',
          'x-test-email': ADMIN,
          ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
        },
        ...(method === 'GET' || method === 'DELETE' ? {} : { body: JSON.stringify(body ?? {}) }),
      });
      await res.text();
      expect(globalFetch, `${route} used the global fetch`).not.toHaveBeenCalled();
      expect(connected, `${route} connected`).toEqual([]);
    }
    live.close();
  });

  test('the GitHub repositories lookup is refused for an internal address, by the deny list and by the fetch beneath it', async () => {
    const limits = limitsWith();
    const { app, live } = await sweepApp(limits);
    const sent = await app.request('http://acme.rf.example/api/tenant-settings/github-repos', {
      method: 'POST',
      headers: { host: 'acme.rf.example', 'x-test-email': ADMIN, 'content-type': 'application/json' },
      body: JSON.stringify(OUTBOUND_ROUTES['POST /api/tenant-settings/github-repos']),
    });
    expect(sent.status).toBeGreaterThanOrEqual(400);
    await expect(
      live.listGithubReposOf({ apiUrl: 'https://169.254.169.254', tokenEnv: 'GITHUB_TOKEN' }),
    ).rejects.toThrow();
    expect(globalFetch).not.toHaveBeenCalled();
    expect(connected).toEqual([]);
    live.close();
  });

  test('the Jira statuses lookup is refused for an internal address, by the deny list and by the fetch beneath it', async () => {
    const limits = limitsWith();
    const { app, live } = await sweepApp(limits);
    const sent = await app.request('http://acme.rf.example/api/tenant-settings/jira-statuses', {
      method: 'POST',
      headers: { host: 'acme.rf.example', 'x-test-email': ADMIN, 'content-type': 'application/json' },
      body: JSON.stringify(OUTBOUND_ROUTES['POST /api/tenant-settings/jira-statuses']),
    });
    expect(sent.status).toBeGreaterThanOrEqual(400);
    // The layer beneath: even if a lookup were asked for with no address check before it.
    await expect(
      live.suggestStatusMapOf({
        kind: 'jira',
        baseUrl: 'https://169.254.169.254',
        projectKey: 'CLAIM',
        auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
        statusMap: { 'In Dev': 'in-build' },
      } as never),
    ).rejects.toThrow();
    expect(globalFetch).not.toHaveBeenCalled();
    expect(connected).toEqual([]);
    live.close();
  });

  test('the controls are kept on the Live, so that whatever reaches out for a tenant can ask for them', () => {
    const limits = limitsWith();
    const outbound = limits.outboundFor('acme');
    const live = composeLive(tenantConfig('jira.example', 'github'), ENV, {
      store: null,
      ...(outbound ? { outbound } : {}),
    });
    expect(live.outbound).toBe(outbound);
    expect(
      composeLive(tenantConfig('jira.example', 'github'), ENV, { store: null }).outbound,
    ).toBeUndefined();
  });
});

/**
 * The net under the net: server code builds no adapter and calls no fetch of its own, so nothing
 * there can reach out except through what a Live gives it. A new place that does is a decision to
 * make on purpose: add it here with the reason it is guarded.
 */
test('no server code outside the listed files builds an adapter or calls fetch itself', () => {
  const allowed: Record<string, string> = {
    // Takes the tenant's controls (`outbound`) and gives them to every compose() it makes.
    'check-parts.ts': 'compose with the tenant outbound controls',
    // The drafting model's API and git: refused for any tenant but the default (notForSharedHosting).
    'plan-server-draft.ts': 'plan.serverDraft is not served to a tenant',
  };
  const root = new URL('.', import.meta.url).pathname;
  const found: string[] = [];
  for (const file of readdirSync(root)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts') || file.endsWith('-test-support.ts')) continue;
    const text = readFileSync(join(root, file), 'utf8');
    if (
      /(^|[^.\w])fetch\((?!request: Request)|\bcompose\(|\.fromEnv\(|new (Jira|GitHub|GitLab|Bitbucket|AzureRepos|Confluence)\w*\(/m.test(
        text,
      )
    ) {
      found.push(file);
    }
  }
  expect(found.filter((file) => !(file in allowed)).sort()).toEqual([]);
});
