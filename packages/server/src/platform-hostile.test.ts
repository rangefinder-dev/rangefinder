import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  composeLive,
  FilePlatformAuditLog,
  HostTenantResolver,
  InMemoryPlatformAuditLog,
  PlatformAdmin,
  PlatformConfigSchema,
  PlatformTenantRegistry,
  settingSchemas,
  TokenBucketLimiter,
} from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, openPlatformStore, readKey } from '@rangefinder-dev/store';
import type { Hono } from 'hono';
import { afterAll, describe, expect, test } from 'vitest';
import { createApp } from './app.js';
import { createPlatformApp } from './platform-app.js';
import { as, harness, SIGNUP_HOST } from './signup-test-support.js';
import { createTenantHost } from './tenants.js';

/**
 * Hostile input to the multi-tenant surface: the platform admin's app (/platform-api), the sign-up host
 * (/signup-api, /tenant-signin), a tenant's own settings routes (/api/tenant-settings*, /api/secrets*)
 * and the host a request is addressed to. As in route-hostile.test.ts, the routes are found from the
 * routers, so a route added later is covered with no edit here. Whatever is sent, the answer is a
 * client error or a refusal in JSON: never a 5xx, never a stack trace, and never a secret, whether it
 * was planted in the system or pasted into the request.
 */

const PAT = 'pat@platform.example';
const BOSS = 'boss@acme.example';
/** A value that must not come back out of anything: planted in the environment and the vault, and pasted into bodies. */
const SENTINEL = 'ghp_SENTINEL-0123456789abcdefghijklmnopqrstuv';
const VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
const PROXY = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};

const BODIES: Array<[string, string]> = [
  ['empty', ''],
  ['not JSON', '{not json'],
  ['truncated', '{"a":'],
  ['null', 'null'],
  ['a string', '"text"'],
  ['a number', '42'],
  ['an array', '[1,2,3]'],
  ['an array of objects', '[{"a":1}]'],
  ['an empty object', '{}'],
  ['deeply nested', `${'{"a":'.repeat(500)}1${'}'.repeat(500)}`],
  [
    'a prototype key',
    '{"__proto__":{"admin":true},"constructor":{"prototype":{"x":1}},"sections":{"__proto__":{"admin":true}}}',
  ],
  [
    'wrong types',
    '{"id":{"x":1},"hosts":"x","admins":[1],"config":[],"identity":null,"name":false,"slug":42,"sections":[],"version":"1","confirm":[]}',
  ],
  ['control characters', '{"name":"\\u0000\\u001b[31m\\u202e","slug":"\\u0000","id":"\\u0000"}'],
  [
    'a secret where a name belongs',
    JSON.stringify({
      name: SENTINEL,
      slug: SENTINEL,
      id: SENTINEL,
      hosts: [SENTINEL],
      admins: [SENTINEL],
      confirm: SENTINEL,
      baseUrl: SENTINEL,
      projectKey: SENTINEL,
      auth: { emailEnv: SENTINEL, tokenEnv: SENTINEL },
      sections: {
        tracker: { kind: 'jira', baseUrl: SENTINEL, auth: { emailEnv: SENTINEL, tokenEnv: SENTINEL } },
      },
      version: 1,
    }),
  ],
];

type Result = { status: number; text: string };

/** A safe answer: no server error, and nothing of the machinery or of any secret in the words. */
function expectSafe(result: Result, what = '') {
  expect(result.status, `${what}: ${result.text.slice(0, 200)}`).toBeLessThan(500);
  expect(result.text).not.toMatch(
    /\n\s+at .*\(|node_modules|\.ts:\d+|SyntaxError|TypeError|ZodError|SQLITE|better-sqlite/,
  );
  expect(result.text).not.toContain(SENTINEL);
}

function routesOf(app: Hono<never>, keep: (path: string) => boolean) {
  const list = [
    ...new Set(
      app.routes
        .filter((route) => route.method !== 'ALL' && !route.path.includes('*') && keep(route.path))
        .map((route) => `${route.method} ${route.path}`),
    ),
  ].sort();
  const verbs = new Map<string, Set<string>>();
  for (const route of list) {
    const [method = '', path = ''] = route.split(' ');
    verbs.set(path, (verbs.get(path) ?? new Set()).add(method));
  }
  return { list, verbs };
}

const split = (route: string) => {
  const [method = 'GET', path = ''] = route.split(' ');
  return { method, path };
};
const sendsBody = (method: string) => /^(POST|PUT|PATCH|DELETE)$/.test(method);

/** What each router serves, in one place: a surface is the app, how to call it, and which of its routes to try. */
interface Surface {
  name: string;
  routes: ReturnType<typeof routesOf>;
  /** Fill the parameters of a path with a value. */
  fill: (path: string, value: string) => string;
  call: (method: string, path: string, init?: { body?: string; contentType?: string }) => Promise<Result>;
  /** Paths that take a body and are limited in size, with the limit. */
  limit: number;
  /** Routes where a body is not expected at all (the sign-in steps). */
  skipBody?: (route: string) => boolean;
  /** Routes that are not tried with a hostile body because a body is not read. */
  exact?: boolean;
}

// ---------- the platform admin's app ----------

function platformSurface(): Surface {
  const dir = mkdtempSync(join(tmpdir(), 'rf-phostile-'));
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  const env = { TENANT_ACME_SECRET: SENTINEL };
  const registry = new PlatformTenantRegistry({ store, env, reservedHosts: ['platform.rf.example'] });
  const file = PlatformConfigSchema.parse({
    store: { path: join(dir, 'platform.db'), keyEnv: 'K' },
    platform: { adminHost: 'platform.rf.example', admins: [PAT], identity: PROXY },
  });
  const access = file.platform;
  if (!access) throw new Error('no platform section');
  const admin = new PlatformAdmin({
    store,
    registry,
    audit: new FilePlatformAuditLog(join(dir, 'audit.jsonl')),
    tenantsDir: join(dir, 'tenants'),
    adminHost: access.adminHost,
    env,
    platformKeyEnv: 'K',
  });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const app = createPlatformApp({
    admin,
    identity,
    signIn: {
      begin: async () => ({ redirectTo: 'https://login.example/', setCookies: [] }),
      finish: async () => ({ failed: 'nope', setCookies: [] }),
      end: () => [],
    },
    access,
    adminHost: access.adminHost,
    health: { health: () => ({ held: false, scheduleRunning: false, lastError: null }) },
    // The cases below are many: a limit that stopped them would stop them testing what a route reads.
    rotateLimiter: new TokenBucketLimiter({ perMinute: 1_000_000, burst: 1_000_000 }),
    logError: () => {},
  });
  const ready = admin.create(
    { name: 'Pat', email: PAT },
    {
      id: 'acme',
      hosts: ['acme.rf.example'],
      admins: [BOSS],
      identity: PROXY,
      config: { tracker: { kind: 'none' } },
    },
  );
  return {
    name: 'platform admin app',
    routes: routesOf(app, (path) => path.startsWith('/platform-api') || path.startsWith('/auth')),
    fill: (path, value) => path.replace(':id', value),
    limit: 64 * 1024,
    call: async (method, path, init = {}) => {
      await ready;
      const res = await app.request(path, {
        method,
        headers: {
          host: 'platform.rf.example',
          'x-test-email': PAT,
          ...(init.body === undefined ? {} : { 'content-type': init.contentType ?? 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: init.body }),
      });
      return { status: res.status, text: await res.text() };
    },
    skipBody: (route) => route.includes('/auth/'),
  };
}

// ---------- the sign-up host ----------

function signupSurface(): Surface {
  const h = harness({}, {}, { SIGNUP_SECRET: SENTINEL });
  const person = as('ada@acme.example');
  return {
    name: 'sign-up host',
    routes: routesOf(
      h.app,
      (path) => path.startsWith('/signup-api') || path === '/tenant-signin' || path.startsWith('/auth'),
    ),
    fill: (path, value) => path.replace(/:\w+/g, value),
    limit: 8 * 1024,
    call: async (method, path, init = {}) => {
      // A fresh page token each time, as the page would hold, so a write gets past the token check and is read.
      const me = (await (
        await h.app.request('/signup-api/me', { headers: { host: SIGNUP_HOST, ...person } })
      ).json()) as {
        csrf: string;
      };
      const res = await h.app.request(path, {
        method,
        headers: {
          host: SIGNUP_HOST,
          ...person,
          'x-csrf-token': me.csrf,
          ...(init.body === undefined ? {} : { 'content-type': init.contentType ?? 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: init.body }),
      });
      return { status: res.status, text: await res.text() };
    },
    skipBody: (route) => route.includes('/auth/'),
  };
}

// ---------- a tenant's settings routes, through the real tenant host ----------

async function tenantSurface(): Promise<{
  surface: Surface;
  host: ReturnType<typeof createTenantHost>;
  close: () => Promise<void>;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'rf-thostile-'));
  const platformStore = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  const registry = new PlatformTenantRegistry({
    store: platformStore,
    env: {},
    reservedHosts: ['platform.rf.example'],
  });
  const admin = new PlatformAdmin({
    store: platformStore,
    registry,
    audit: new InMemoryPlatformAuditLog(),
    tenantsDir: join(dir, 'tenants'),
    adminHost: 'platform.rf.example',
    platformKeyEnv: 'K',
    env: {},
  });
  await admin.create(
    { name: 'Pat', email: PAT },
    {
      id: 'acme',
      hosts: ['acme.rf.example'],
      admins: [BOSS],
      identity: PROXY,
      config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } },
    },
  );
  const vault = openMemoryStore({ key: readKey(newKey(), 'T'), schemas: settingSchemas() });
  vault.vault.set('PLANTED_SECRET', SENTINEL, { name: 'Pat', email: PAT });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const buildApp = (tenant: { id: string; config: Parameters<typeof composeLive>[0] }) => {
    const live = composeLive(tenant.config, {}, { store: vault, tenant: tenant.id, logError: () => {} });
    const app = createApp(
      { ...live.deps(), identity },
      {
        live,
        logError: () => {},
        tenantSettings: admin.settingsFor(tenant.id),
        // The rate limit is tested on its own; here every hostile request must reach its handler.
        checkLimiter: { take: () => ({ ok: true as const }) },
      },
    );
    return { app, live: { ...live, close: () => undefined } };
  };
  const host = createTenantHost({
    resolver: new HostTenantResolver(registry),
    build: buildApp,
    logError: () => {},
  });
  const acme = await registry.get('acme');
  if (!acme) throw new Error('no tenant');
  const probe = buildApp(acme).app;
  return {
    host,
    surface: {
      name: "a tenant's settings and secrets",
      routes: routesOf(
        probe,
        (path) => path.startsWith('/api/tenant-settings') || path.startsWith('/api/secrets'),
      ),
      fill: (path, value) => path.replace(/:\w+/g, value),
      limit: 1_000_000,
      call: async (method, path, init = {}) => {
        const res = await host.app.request(`http://acme.rf.example${path}`, {
          method,
          headers: {
            host: 'acme.rf.example',
            'x-test-email': BOSS,
            ...(init.body === undefined ? {} : { 'content-type': init.contentType ?? 'application/json' }),
          },
          ...(init.body === undefined ? {} : { body: init.body }),
        });
        return { status: res.status, text: await res.text() };
      },
    },
    close: async () => {
      await host.close();
      platformStore.close();
    },
  };
}

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const close of closers) await close();
});

const platform = platformSurface();
const signup = signupSurface();
const tenant = await tenantSurface();
closers.push(tenant.close);

for (const surface of [platform, signup, tenant.surface]) {
  describe(`${surface.name}`, () => {
    const { list, verbs } = surface.routes;
    const tryBody = list.filter((route) => sendsBody(split(route).method) && !surface.skipBody?.(route));
    const withParams = list.filter((route) => route.includes(':'));

    test('there are routes to try', () => expect(list.length).toBeGreaterThan(2));

    describe('the wrong verb', () => {
      const served = (verb: string, concrete: string) =>
        list.some((route) => {
          const { method, path } = split(route);
          return method === verb && new RegExp(`^${path.replace(/:\w+/g, '[^/]+')}$`).test(concrete);
        });
      const cases = [...verbs].flatMap(([path]) =>
        VERBS.filter((verb) => !served(verb, surface.fill(path, 'acme'))).map(
          (verb) => [verb, path] as const,
        ),
      );
      test.each(cases)('%s %s is not served as another verb would be', async (verb, path) => {
        const result = await surface.call(
          verb,
          surface.fill(path, 'acme'),
          sendsBody(verb) ? { body: '{}' } : {},
        );
        expectSafe(result, `${verb} ${path}`);
        expect([404, 405]).toContain(result.status);
      });
    });

    // A refusal of the person would make every case below pass without testing the route.
    test.each(tryBody)('%s is reached by the person the cases below are sent as', async (route) => {
      const { method, path } = split(route);
      const result = await surface.call(method, surface.fill(path, 'acme'), { body: '{}' });
      expect([401, 403]).not.toContain(result.status);
    });

    describe('bodies that are not what the route takes', () => {
      const cases = tryBody.flatMap((route) => BODIES.map(([label, body]) => [route, label, body] as const));
      test.each(cases)('%s with %s is refused in plain JSON', async (route, _label, body) => {
        const { method, path } = split(route);
        expectSafe(await surface.call(method, surface.fill(path, 'acme'), { body }), route);
      });
      test.each(tryBody)('%s with a body that says it is plain text is not a server error', async (route) => {
        const { method, path } = split(route);
        expectSafe(
          await surface.call(method, surface.fill(path, 'acme'), {
            body: '{"a":1}',
            contentType: 'text/plain',
          }),
          route,
        );
      });
    });

    describe('a body past the limit', () => {
      const sized = tryBody.filter((route) => split(route).method !== 'DELETE' || surface.limit < 1_000_000);
      test.each(sized)('%s is refused as too large', async (route) => {
        const { method, path } = split(route);
        const result = await surface.call(method, surface.fill(path, 'acme'), {
          body: JSON.stringify({ text: 'a'.repeat(surface.limit + 100) }),
        });
        expect(result.status).toBe(413);
        expect(JSON.parse(result.text)).toEqual({ error: 'too_large' });
      });
    });

    describe.runIf(withParams.length > 0)('path parameters built to break out', () => {
      const hostile = [
        '..%2F..%2Fetc%2Fpasswd',
        '%00',
        '%2e%2e',
        encodeURIComponent("'; DROP TABLE tenants; --"),
        encodeURIComponent('" OR 1=1 --'),
        encodeURIComponent('<script>alert(1)</script>'),
        encodeURIComponent('A'.repeat(5000)),
        encodeURIComponent('\u202e\u0000\n\r'),
        '__proto__',
        'constructor',
        'toString',
        '%',
        '%zz',
      ];
      const cases = withParams.flatMap((route) => hostile.map((value) => [route, value] as const));
      test.each(cases)('%s with %s is not a server error', async (route, value) => {
        const { method, path } = split(route);
        const result = await surface.call(
          method,
          surface.fill(path, value),
          sendsBody(method) ? { body: '{}' } : {},
        );
        expectSafe(result, route);
      });
    });

    describe('query strings built to break out', () => {
      const gets = list.filter((route) => route.startsWith('GET '));
      const queries = [
        '?tenant=%00',
        '?tenant=__proto__&action=constructor',
        `?tenant=${'A'.repeat(5000)}`,
        '?limit=-1',
        '?limit=NaN',
        '?limit=1e999',
        '?slug=%00&state=%00',
        '?a=1&a=2&a=3',
        `?slug=${encodeURIComponent(SENTINEL)}&tenant=${encodeURIComponent(SENTINEL)}&state=${encodeURIComponent(SENTINEL)}`,
      ];
      const cases = gets.flatMap((route) => queries.map((query) => [route, query] as const));
      test.each(cases)('%s%s is not a server error', async (route, query) => {
        const { path } = split(route);
        expectSafe(await surface.call('GET', `${surface.fill(path, 'acme')}${query}`), route);
      });
    });
  });
}

describe("changing a tenant's data key: hostile input", () => {
  const route = (id: string) => `/platform-api/tenants/${id}/rotate-key`;
  const confirms: Array<[string, unknown]> = [
    ['the planted secret as the confirmation', SENTINEL],
    ['another tenant', 'beta'],
    ['the id in another case', 'ACME'],
    ['the id with a space', ' acme '],
    ['the id with a null byte', 'acme\u0000'],
    ['a very long string', 'a'.repeat(5000)],
    ['an object', { toString: 'acme' }],
    ['an array holding the id', ['acme']],
    ['a prototype key', { __proto__: { confirm: 'acme' } }],
  ];
  test.each(confirms)(
    '%s is refused with a client error, nothing is said of it and nothing is changed',
    async (_label, confirm) => {
      const refused = await platform.call('POST', route('acme'), { body: JSON.stringify({ confirm }) });
      expectSafe(refused, 'rotate-key');
      expect([400, 413]).toContain(refused.status);
      // And nothing was done: a dry run still finds the tenant as it was, with no pending change.
      const after = await platform.call('POST', route('acme'), {
        body: JSON.stringify({ confirm: 'acme', dryRun: true }),
      });
      expect(after.status).toBe(200);
      expect(JSON.parse(after.text)).toMatchObject({ rotation: { dryRun: true, resumed: false } });
    },
  );
  test.each([
    '..%2F..%2Fetc%2Fpasswd',
    '%00',
    encodeURIComponent("'; DROP TABLE tenants; --"),
    encodeURIComponent('A'.repeat(5000)),
    'default',
    'platform',
    'signup',
  ])('the id %s is a 404 or a refusal in JSON, never a server error', async (id) => {
    const result = await platform.call('POST', route(id), {
      body: JSON.stringify({ confirm: decodeURIComponent(id) }),
    });
    expectSafe(result, id);
    expect([400, 404]).toContain(result.status);
  });
  test('the dry run of a real tenant says counts and no value, and none of the planted secrets', async () => {
    const result = await platform.call('POST', route('acme'), {
      body: JSON.stringify({ confirm: 'acme', dryRun: true }),
    });
    expect(result.status).toBe(200);
    expectSafe(result, 'dry run');
    expect(Object.keys((JSON.parse(result.text) as { rotation: object }).rotation).sort()).toEqual([
      'alreadySealed',
      'dryRun',
      'noStoreFile',
      'people',
      'peopleDropped',
      'resumed',
      'secrets',
      'vacuumed',
    ]);
  });
});

describe('the tenant routes: the planted secret is never read back', () => {
  test('listing the secrets gives names, not values', async () => {
    const result = await tenant.surface.call('GET', '/api/secrets');
    expect(result.status).toBe(200);
    expect(result.text).toContain('PLANTED_SECRET');
    expect(result.text).not.toContain(SENTINEL);
  });
  test('writing a secret does not give it back, and a hostile name is refused', async () => {
    const put = await tenant.surface.call('PUT', '/api/secrets/NEW_ONE', {
      body: JSON.stringify({ value: SENTINEL }),
    });
    expect(put.status).toBeLessThan(500);
    expect(put.text).not.toContain(SENTINEL);
    for (const name of ['__proto__', 'constructor', '..%2Fx', '%00', 'a%20b']) {
      expectSafe(
        await tenant.surface.call('PUT', `/api/secrets/${name}`, {
          body: JSON.stringify({ value: SENTINEL }),
        }),
        name,
      );
    }
  });
});

describe('weird Host headers', () => {
  const hosts = [
    '',
    ' ',
    'acme.rf.example.',
    'ACME.RF.EXAMPLE',
    'acme.rf.example:99999',
    'acme.rf.example:80:80',
    'acme.rf.example@evil.example',
    'evil.example\\@acme.rf.example',
    'acme.rf.example/../x',
    '[::1]',
    '[::1]:3000',
    '127.0.0.1',
    'localhost',
    '0',
    'a'.repeat(5000),
    'xn--acme-.rf.example',
    '__proto__',
    'constructor',
    'platform.rf.example.evil.example',
    'acme.rf.example, evil.example',
    '%61cme.rf.example',
  ];
  const probes = ['/api/me', '/api/tenant-settings', '/platform-api/tenants', '/signup-api/info', '/'];

  test.each(hosts.flatMap((host) => probes.map((path) => [host, path] as const)))(
    'Host %j asking for %s is answered without a server error and without another tenant',
    async (host, path) => {
      const res = await tenant.host.app.request(`http://acme.rf.example${path}`, {
        headers: { host, 'x-test-email': BOSS },
      });
      const text = await res.text();
      expectSafe({ status: res.status, text }, `${host} ${path}`);
      // Only the exact tenant host reaches a tenant, and /platform-api is nobody's but the platform host's.
      if (path === '/platform-api/tenants') expect(res.status).toBe(404);
      // The port is not part of the name, and nothing else is let through as the tenant's.
      const isAcme = /^acme\.rf\.example(:[^@/\\]*)?$/i.test(host);
      if (!isAcme && path === '/api/tenant-settings') expect(res.status).not.toBe(200);
    },
  );

  test('a repeated Host header, an absolute-form target and a forwarded host do not choose the tenant', async () => {
    const app = tenant.host.app;
    const res = await app.request('http://acme.rf.example/api/tenant-settings', {
      headers: { host: 'unknown.example', 'x-forwarded-host': 'acme.rf.example', 'x-test-email': BOSS },
    });
    expect(res.status).not.toBe(200);
  });
});
