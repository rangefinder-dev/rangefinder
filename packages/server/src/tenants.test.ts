import { type SourceControlSeed, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import {
  composeLive,
  defaultTenant,
  HostTenantResolver,
  InMemoryTenantRegistry,
  RangefinderConfigSchema,
  SingleTenantResolver,
  settingSchemas,
  type Tenant,
  type TenantResolver,
} from '@rangefinder-dev/compose';
import { currentTenantId, oneAtATime, runInTenant } from '@rangefinder-dev/ports';
import { newKey, openMemoryStore, readKey, type Store } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeGitHub, PERSON_TOKEN, TOKEN } from '../../adapter-github/src/test-support/fake-github.js';
// The stand-ins for Jira and GitHub are the adapters' own test support, which no package exports.
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';
import { BOARD_SEND_PAUSE_MS } from './board-send.js';
import { createTenantHost, type TenantHost, type TenantRuntime } from './tenants.js';

const JSON_HEADERS = { 'content-type': 'application/json' };
const NOW = Date.parse('2026-11-23T00:00:00.000Z');

const slice = (key: string, title: string) => ({
  key,
  title,
  stage: 'ready' as const,
  featureKey: null,
  owningTeam: 'claims',
  intent: '',
  examples: [],
  blockers: [],
  updatedAt: '2026-11-20T10:00:00.000Z',
});

function seededGithub(owner: string, repo: string): SourceControlSeed {
  const seed = sampleSourceControl();
  const template = seed.repos[0];
  if (!template) throw new Error('no repo');
  return { ...seed, repos: [{ ...template, repo: `${owner}/${repo}`, pullRequests: [] }] };
}

/** What one tenant has behind it: its own Jira, its own GitHub, its own people, its own chat. */
interface World {
  id: string;
  host: string;
  jira: ReturnType<typeof fakeJira>;
  github: ReturnType<typeof fakeGitHub>;
  chat: string[];
  config: ReturnType<typeof configFor>;
  admin: string;
  token: string;
}

function configFor(id: string, owner: string, repo: string) {
  return RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: {
      kind: 'jira',
      baseUrl: `https://${id}.atlassian.net`,
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap: Object.fromEntries(
        Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
      ),
      owningTeamField: TEAM_FIELD,
    },
    sourceControl: { kind: 'github', tokenEnv: 'GITHUB_TOKEN', repos: [`${owner}/${repo}`] },
    notifier: { kind: 'webhook', urlEnv: 'CHAT_URL' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: `https://proxy.${id}.example/keys`,
      issuer: `https://proxy.${id}.example`,
      audience: 'rangefinder',
    },
    admins: [`admin@${id}.example`],
  });
}

function world(id: string, owner: string, repo: string, token: string, keys: string[]): World {
  return {
    id,
    host: `${id}.rf.example`,
    jira: fakeJira(
      { features: [], slices: keys.map((key) => slice(key, `Slice of ${id}: ${key}`)), tasks: [] } as never,
      { pageSize: 100, now: () => NOW },
    ),
    github: fakeGitHub(seededGithub(owner, repo)),
    chat: [],
    config: configFor(id, owner, repo),
    admin: `admin@${id}.example`,
    token,
  };
}

const storeOf = (): Store => openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });

let worlds: World[] = [];
let stores = new Map<string, Store>();
let host: TenantHost;
let clock = 1_000_000;

/** Every outside call of every tenant goes through here, to that tenant's own stand-in. */
function outside(input: unknown, init?: RequestInit): Promise<Response> {
  const url = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url,
  );
  const headers = new Headers(init?.headers);
  for (const w of worlds) {
    // The stand-in answers for one fixed address; which tenant's it is, is decided here, by host.
    if (url.host === `${w.id}.atlassian.net`) {
      return w.jira.fetch(`https://example.atlassian.net${url.pathname}${url.search}`, init);
    }
    if (url.origin === 'https://api.github.com' && headers.get('authorization') === `Bearer ${w.token}`) {
      return w.github.fetch(url.href, init);
    }
    if (url.host === `chat.${w.id}.example`) {
      w.chat.push(String(init?.body ?? ''));
      return Promise.resolve(new Response('ok'));
    }
  }
  throw new Error(`a call that no tenant should make: ${url.origin}`);
}

function tenantOf(w: World, over: Partial<Tenant> = {}): Tenant {
  return {
    id: w.id,
    name: w.id,
    status: 'active',
    hosts: [w.host],
    config: w.config,
    // Each tenant's secrets are its own: the process environment is not consulted for any of them.
    env: {
      JIRA_EMAIL: `bot@${w.id}.example`,
      JIRA_TOKEN: `jira-token-${w.id}`,
      GITHUB_TOKEN: w.token,
      CHAT_URL: `https://chat.${w.id}.example/hook`,
    },
    ...over,
  };
}

/** The person is whoever x-test-email says, as an identity-aware proxy would say. */
const identity = {
  identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
    const email = headers['x-test-email'];
    return email ? { id: email, name: email, email, emailVerified: true } : null;
  },
};

function build(tenant: Tenant): TenantRuntime {
  const store = storeOf();
  stores.set(tenant.id, store);
  const live = composeLive(tenant.config, tenant.env, {
    store,
    tenant: tenant.id,
    now: () => clock,
    logError: () => undefined,
  });
  const app = createApp(
    { ...live.deps(), identity },
    { live, logError: () => undefined, boardSend: { now: () => clock } },
  );
  return { app, live };
}

beforeEach(() => {
  clock = 1_000_000;
  stores = new Map();
  worlds = [
    world('acme', 'acme', 'alpha', TOKEN, ['CLAIM-1', 'CLAIM-2']),
    world('globex', 'globex', 'beta', PERSON_TOKEN, ['CLAIM-1', 'CLAIM-9']),
  ];
  vi.stubGlobal('fetch', outside);
  const registry = new InMemoryTenantRegistry(worlds.map((w) => tenantOf(w)));
  host = createTenantHost({ resolver: new HostTenantResolver(registry), build, logError: () => undefined });
});

afterEach(async () => {
  await host.close();
  vi.unstubAllGlobals();
});

const [acme, globex] = [() => worlds[0] as World, () => worlds[1] as World];

function as(w: World, email: string | null = w.admin) {
  const call = (method: string, path: string, body?: unknown) =>
    host.app.request(`https://${w.host}${path}`, {
      method,
      headers: {
        host: w.host,
        ...(email ? { 'x-test-email': email } : {}),
        ...(body === undefined ? {} : JSON_HEADERS),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    get: call.bind(null, 'GET'),
    put: (path: string, body: unknown) => call('PUT', path, body),
    post: (path: string, body: unknown) => call('POST', path, body),
  };
}

// --- finding the tenant ---

test('a host no tenant has is refused, and a suspended tenant answers nothing, but the health check needs no tenant', async () => {
  const stranger = await host.app.request('https://nobody.rf.example/api/me', {
    headers: { host: 'nobody.rf.example' },
  });
  expect(stranger.status).toBe(404);
  expect(await stranger.json()).toEqual({ error: 'unknown_tenant' });
  const health = await host.app.request('https://nobody.rf.example/healthz', {
    headers: { host: 'nobody.rf.example' },
  });
  expect(health.status).toBe(200);

  const suspended = createTenantHost({
    resolver: new HostTenantResolver(new InMemoryTenantRegistry([tenantOf(acme(), { status: 'suspended' })])),
    build,
  });
  const res = await suspended.app.request(`https://${acme().host}/api/me`, {
    headers: { host: acme().host },
  });
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ error: 'tenant_suspended' });
  expect(suspended.held()).toEqual([]);
});

test('the host decides the tenant, and the port and the letter case of the Host header do not', async () => {
  const res = await host.app.request(`https://${acme().host}/api/me`, {
    headers: { host: `${acme().host.toUpperCase()}:8443`, 'x-test-email': acme().admin },
  });
  expect(res.status).toBe(200);
  expect(host.held()).toEqual(['acme']);
});

test('a registry refuses two tenants that share a host or a store file', () => {
  const a = tenantOf(acme());
  const registry = new InMemoryTenantRegistry([a]);
  expect(() => registry.add({ ...tenantOf(globex()), hosts: [acme().host] })).toThrow(/already belongs/);
  const withStore = (id: string, host: string): Tenant => ({
    ...tenantOf(globex(), { id, hosts: [host] }),
    config: { ...globex().config, store: { path: '/data/one.db', keyEnv: 'STORE_KEY' } },
  });
  registry.add(withStore('one', 'one.example'));
  expect(() => registry.add(withStore('two', 'two.example'))).toThrow(/share a store file/);
  expect(() => registry.add({ ...a, id: 'Bad_Id', hosts: [] })).toThrow(/tenant id/);
});

// --- what each tenant reads ---

test('two tenants with different Jira and GitHub never see each other: same keys, different slices, and every call goes to its own site', async () => {
  const a = await (await as(acme()).get('/api/slices')).json();
  const g = await (await as(globex()).get('/api/slices')).json();
  const titles = (body: { slices: Array<{ title: string }> }) => body.slices.map((s) => s.title).sort();
  expect(titles(a)).toEqual(['Slice of acme: CLAIM-1', 'Slice of acme: CLAIM-2']);
  expect(titles(g)).toEqual(['Slice of globex: CLAIM-1', 'Slice of globex: CLAIM-9']);

  // CLAIM-9 is globex's alone; asking acme for it finds nothing, and asking acme for CLAIM-1 gives acme's.
  expect((await as(acme()).get('/api/slices/CLAIM-9')).status).toBe(404);
  const one = await (await as(acme()).get('/api/slices/CLAIM-1')).json();
  expect(one.slice.title).toBe('Slice of acme: CLAIM-1');

  // Each tenant's Jira was asked with its own account, and nothing was asked of the other's.
  for (const w of [acme(), globex()]) {
    expect(w.jira.requests.length).toBeGreaterThan(0);
    for (const r of w.jira.requests) {
      const auth = new Headers(r.init.headers).get('authorization') ?? '';
      expect(Buffer.from(auth.replace('Basic ', ''), 'base64').toString()).toBe(
        `bot@${w.id}.example:jira-token-${w.id}`,
      );
    }
  }

  // The code host is asked about each tenant's own repos, with its own credential, and no other.
  for (const w of [acme(), globex()]) expect((await as(w).get('/api/board/columns')).status).toBe(200);
  const asked = (w: World) => w.github.calls.map((call) => call.path).join('\n');
  expect(acme().github.calls.length).toBeGreaterThan(0);
  expect(globex().github.calls.length).toBeGreaterThan(0);
  expect(asked(acme())).toContain('/repos/acme/alpha');
  expect(asked(acme())).not.toContain('globex');
  expect(asked(globex())).toContain('/repos/globex/beta');
  expect(asked(globex())).not.toContain('acme');
});

test('a tenant builds from its own secrets only: a variable the platform has is not used for it', async () => {
  vi.stubEnv('GITHUB_TOKEN', TOKEN);
  vi.stubEnv('JIRA_TOKEN', 'platform-token');
  const bare = tenantOf(acme(), { env: {} });
  const only = createTenantHost({
    resolver: new HostTenantResolver(new InMemoryTenantRegistry([bare])),
    build: (t) => buildFrom(t),
    logError: () => undefined,
  });
  const res = await only.app.request(`https://${acme().host}/api/me`, { headers: { host: acme().host } });
  // Its own secrets are not set, so it is built without the connections that name them (it still answers,
  // so that the secrets can be set), and what the platform has is not what it signs in or reads with.
  expect(res.status).toBe(401);
  vi.unstubAllEnvs();

  function buildFrom(t: Tenant): TenantRuntime {
    const live = composeLive(t.config, t.env, { store: null, tenant: t.id, logError: () => undefined });
    return { app: createApp(live.deps(), { live, logError: () => undefined }), live };
  }
});

// --- settings, secrets, admins ---

test("settings, secrets and admins are each tenant's own", async () => {
  const limits = { ready: 7, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 };
  expect((await as(acme()).put('/api/settings/board.limits', { value: limits })).status).toBe(200);
  expect(
    (await as(acme()).put('/api/secrets/ACME_ONLY', { value: 'acme-secret-value', purpose: 'other' })).status,
  ).toBe(200);

  const read = async (w: World, path: string) => JSON.stringify(await (await as(w).get(path)).json());
  expect(await read(acme(), '/api/settings')).toContain('"source":"app"');
  expect(await read(acme(), '/api/secrets')).toContain('ACME_ONLY');
  expect(await read(globex(), '/api/settings')).not.toContain('"source":"app"');
  expect(await read(globex(), '/api/secrets')).not.toContain('ACME_ONLY');
  expect(await read(globex(), '/api/audit')).not.toContain('board.limits');

  // The stores are two, and the secret is in one only.
  expect(stores.get('acme')?.vault.reveal('ACME_ONLY')).toBe('acme-secret-value');
  expect(stores.get('globex')?.vault.reveal('ACME_ONLY')).toBeNull();
  expect(globex().jira.requests.length).toBeLessThan(acme().jira.requests.length + 1);

  // An admin of one is a stranger to the other: not an admin, and with no say over its settings.
  const crossed = await as(globex(), acme().admin).put('/api/settings/board.limits', { value: limits });
  expect(crossed.status).toBe(403);
  expect(await read(globex(), '/api/settings')).not.toContain('"source":"app"');
});

test("each audit entry says its tenant, and the default tenant's entries read as they always did", async () => {
  const limits = { ready: 7, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 };
  await as(acme()).put('/api/settings/board.limits', { value: limits });
  const mine = (await (await as(acme()).get('/api/audit')).json()) as {
    entries: Array<Record<string, unknown>>;
  };
  expect(mine.entries.length).toBeGreaterThan(0);
  expect(mine.entries.every((entry) => entry.tenant === 'acme')).toBe(true);

  const only = defaultTenant(acme().config, tenantOf(acme()).env);
  const alone = createTenantHost({
    resolver: new SingleTenantResolver(only),
    build: (tenant) => build(tenant),
    logError: () => undefined,
  });
  try {
    const call = (method: string, path: string, body?: unknown) =>
      alone.app.request(`https://any.rf.example${path}`, {
        method,
        headers: { host: 'any.rf.example', 'x-test-email': acme().admin, ...JSON_HEADERS },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    expect((await call('PUT', '/api/settings/board.limits', { value: limits })).status).toBe(200);
    const plain = (await (await call('GET', '/api/audit')).json()) as {
      entries: Array<Record<string, unknown>>;
    };
    expect(plain.entries.length).toBeGreaterThan(0);
    expect(plain.entries.some((entry) => 'tenant' in entry)).toBe(false);
  } finally {
    await alone.close();
  }
});

// --- limits and caches ---

test('a limit one tenant has used up is not used up for another', async () => {
  const post = async (w: World) => {
    const preview = (await (await as(w).get('/api/board/send')).json()) as { digest: string };
    return as(w).post('/api/board/send', { digest: preview.digest });
  };
  expect((await post(acme())).status).toBe(200);
  expect((await post(acme())).status).toBe(429);
  // Globex has not posted: its pause has not begun, and the message went to its own chat.
  expect((await post(globex())).status).toBe(200);
  expect(acme().chat).toHaveLength(1);
  expect(globex().chat).toHaveLength(1);
  clock += BOARD_SEND_PAUSE_MS;
  expect((await post(acme())).status).toBe(200);
});

test('the queue that orders writers to one note is a queue for each tenant', async () => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  const first = runInTenant('acme', () =>
    oneAtATime('CLAIM-1\u0001note', async () => {
      await held;
      order.push('acme-1');
    }),
  );
  // The same name in another tenant does not wait for the first.
  await runInTenant('globex', () => oneAtATime('CLAIM-1\u0001note', async () => order.push('globex')));
  expect(order).toEqual(['globex']);
  // The same name in the same tenant does.
  const second = runInTenant('acme', () => oneAtATime('CLAIM-1\u0001note', async () => order.push('acme-2')));
  await Promise.resolve();
  expect(order).toEqual(['globex']);
  release();
  await Promise.all([first, second]);
  expect(order).toEqual(['globex', 'acme-1', 'acme-2']);
  expect(currentTenantId()).toBe('default');
});

test('the tenant a request runs as is its own, whatever else is running', async () => {
  const seen: string[] = [];
  const probe = (id: string): TenantRuntime => ({
    app: {
      fetch: async () => {
        await new Promise((resolve) => setTimeout(resolve, id === 'acme' ? 15 : 1));
        seen.push(`${id}:${currentTenantId()}`);
        return new Response('ok');
      },
    },
    live: { close: () => undefined } as never,
  });
  const both = createTenantHost({
    resolver: new HostTenantResolver(new InMemoryTenantRegistry([tenantOf(acme()), tenantOf(globex())])),
    build: (t) => probe(t.id),
  });
  await Promise.all(
    [acme(), globex()].map((w) => both.app.request(`https://${w.host}/x`, { headers: { host: w.host } })),
  );
  expect(seen.sort()).toEqual(['acme:acme', 'globex:globex']);
});

// --- how many are held ---

test('only so many tenants are held at once: the one idle longest is let go, and its store closed; one that is busy is never let go', async () => {
  const closed: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let at = 0;
  const make = (t: Tenant): TenantRuntime => ({
    app: {
      fetch: async () => {
        if (t.id === 'acme') await gate;
        return new Response(t.id);
      },
    },
    live: { close: () => closed.push(t.id) } as never,
  });
  const third = { ...tenantOf(globex()), id: 'initech', hosts: ['initech.rf.example'] };
  const small = createTenantHost({
    resolver: new HostTenantResolver(
      new InMemoryTenantRegistry([tenantOf(acme()), tenantOf(globex()), third]),
    ),
    build: make,
    maxHeld: 2,
    now: () => ++at,
  });
  const ask = (h: string) => small.app.request(`https://${h}/x`, { headers: { host: h } });
  const slow = ask(acme().host);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect((await ask(globex().host)).status).toBe(200);
  // Two held, acme busy: globex is the one let go to make room.
  expect((await ask('initech.rf.example')).status).toBe(200);
  expect(small.held().sort()).toEqual(['acme', 'initech']);
  expect(closed).toEqual(['globex']);
  release();
  await slow;
  await small.close();
  expect(closed.sort()).toEqual(['acme', 'globex', 'initech']);
});

test('a tenant edited since it was built is built again from what it is now', async () => {
  const built: string[] = [];
  let current = tenantOf(acme());
  const resolver: TenantResolver = { resolve: async () => current };
  const edited = createTenantHost({
    resolver,
    build: (t) => {
      built.push(t.config.admins.join());
      return { app: { fetch: async () => new Response('ok') }, live: { close: () => undefined } as never };
    },
  });
  const ask = () => edited.app.request(`https://${acme().host}/x`, { headers: { host: acme().host } });
  await ask();
  await ask();
  expect(built).toHaveLength(1);
  current = { ...current, config: { ...current.config, admins: ['new@acme.example'] } };
  await ask();
  expect(built).toEqual([`admin@acme.example`, 'new@acme.example']);
});

test('the one tenant of an existing config answers every host, with the name it always had', async () => {
  const one = defaultTenant(acme().config, tenantOf(acme()).env);
  expect(one).toMatchObject({ id: 'default', hosts: [], status: 'active' });
});
