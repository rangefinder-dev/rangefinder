import {
  defaultTenant,
  HostTenantResolver,
  hostOf as hostOfRequest,
  InMemoryTenantRegistry,
  PlatformLimits,
  RangefinderConfigSchema,
  SingleTenantResolver,
  type Tenant,
} from '@rangefinder-dev/compose';
import { expect, test, vi } from 'vitest';
import { createTenantHost, type TenantRuntime } from './tenants.js';

const config = RangefinderConfigSchema.parse({
  modules: { plan: false, review: false, boardSummary: true },
  tracker: { kind: 'memory' },
  identity: {
    kind: 'trusted-proxy',
    header: 'x-proxy-assertion',
    jwksUrl: 'https://proxy.example/keys',
    issuer: 'https://proxy.example',
    audience: 'rangefinder',
  },
});

function tenant(id: string, hosts: string[]): Tenant {
  const base = defaultTenant(config, {});
  return { ...base, id, name: id, hosts, config };
}

function host(limits: PlatformLimits | undefined, tenants: Tenant[], single?: Tenant) {
  const build = vi.fn(
    (): TenantRuntime =>
      ({
        app: { fetch: () => new Response('ok') },
        live: { close: () => undefined },
      }) as unknown as TenantRuntime,
  );
  const registry = new InMemoryTenantRegistry(tenants);
  const tenantHost = createTenantHost({
    resolver: single ? new SingleTenantResolver(single) : new HostTenantResolver(registry),
    build,
    ...(limits ? { limits } : {}),
  });
  const get = (name: string) => tenantHost.app.request('/x', { headers: { host: name } });
  return { get, build };
}

test('a tenant over its request limit gets 429 with Retry-After, and others are unaffected', async () => {
  const limits = new PlatformLimits({ tenantRequests: { perMinute: 1, burst: 2 } });
  const { get } = host(limits, [tenant('acme', ['acme.example']), tenant('globex', ['globex.example'])]);
  expect((await get('acme.example')).status).toBe(200);
  expect((await get('acme.example')).status).toBe(200);
  const refused = await get('acme.example');
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  expect(await refused.json()).toEqual({ error: 'rate_limited' });
  expect((await get('globex.example')).status).toBe(200);
});

test('requests on unknown hosts are limited and answered 429 once the limit is used', async () => {
  const limits = new PlatformLimits({
    unknownHosts: { all: { perMinute: 1, burst: 2 }, perHost: { perMinute: 1, burst: 5 } },
  });
  const { get } = host(limits, [tenant('acme', ['acme.example'])]);
  // A tenant's host, seen once, is known: the unknown-host limit does not touch it.
  expect((await get('acme.example')).status).toBe(200);
  expect((await get('nobody.example')).status).toBe(404);
  expect((await get('other.example')).status).toBe(404);
  expect((await get('third.example')).status).toBe(429);
  expect((await get('acme.example')).status).toBe(200);
});

test('with no limits the host behaves as before, and a refused request builds nothing', async () => {
  const { get, build } = host(undefined, [tenant('acme', ['acme.example'])]);
  for (let i = 0; i < 300; i++) expect((await get('acme.example')).status).toBe(200);
  expect(build).toHaveBeenCalledTimes(1);
  const limited = host(new PlatformLimits({ tenantRequests: { perMinute: 1, burst: 1 } }), [
    tenant('acme', ['acme.example']),
  ]);
  await limited.get('acme.example');
  await limited.get('acme.example');
  expect(limited.build).toHaveBeenCalledTimes(1);
});

test('the default tenant is not limited by the defaults', async () => {
  const limits = PlatformLimits.withDefaults({ tenantRequests: { perMinute: 1, burst: 1 } });
  const { get } = host(limits, [], defaultTenant(config, {}));
  for (let i = 0; i < 50; i++) expect((await get('anything.example')).status).toBe(200);
});

test('the platform admin host is limited on its own, and a refused request reaches no one', async () => {
  const served = vi.fn(() => new Response('platform'));
  const registry = new InMemoryTenantRegistry([tenant('acme', ['acme.example'])]);
  const tenantHost = createTenantHost({
    resolver: new HostTenantResolver(registry),
    build: () =>
      ({
        app: { fetch: () => new Response('ok') },
        live: { close: () => undefined },
      }) as unknown as TenantRuntime,
    limits: new PlatformLimits({ platformAdminRequests: { perMinute: 1, burst: 2 } }),
    platform: { host: 'platform.example', app: { fetch: served } },
  });
  const get = (name: string) => tenantHost.app.request('/platform-api/me', { headers: { host: name } });
  expect((await get('platform.example')).status).toBe(200);
  expect((await get('platform.example')).status).toBe(200);
  const refused = await get('platform.example');
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  expect(served).toHaveBeenCalledTimes(2);
  // Tenants do not feel it.
  expect((await tenantHost.app.request('/x', { headers: { host: 'acme.example' } })).status).toBe(200);
  await tenantHost.close();
});

test('once the unknown-host limit is used, more unknown hosts cost no registry lookup, and known hosts still get through', async () => {
  const registry = new InMemoryTenantRegistry([tenant('acme', ['acme.example'])]);
  const lookups = vi.fn((host: string) => registry.byHost(host));
  const tenantHost = createTenantHost({
    resolver: { resolve: async (request) => lookups(hostOfRequest(request.host)) },
    build: () =>
      ({
        app: { fetch: () => new Response('ok') },
        live: { close: () => undefined },
      }) as unknown as TenantRuntime,
    limits: new PlatformLimits({
      unknownHosts: { all: { perMinute: 1, burst: 3 }, perHost: { perMinute: 1, burst: 3 } },
    }),
  });
  const get = (name: string) => tenantHost.app.request('/x', { headers: { host: name } });
  // A known host is seen once, so it is remembered as known.
  expect((await get('acme.example')).status).toBe(200);
  for (const name of ['a.example', 'b.example', 'c.example']) expect((await get(name)).status).toBe(404);
  expect(lookups).toHaveBeenCalledTimes(4);
  // The whole allowance is spent: a flood of new names is refused before any lookup.
  for (let i = 0; i < 200; i++) expect((await get(`flood-${i}.example`)).status).toBe(429);
  expect((await get('a.example')).status).toBe(429);
  expect(lookups).toHaveBeenCalledTimes(4);
  // A tenant already known is not held back by it.
  expect((await get('acme.example')).status).toBe(200);
  expect(lookups).toHaveBeenCalledTimes(5);
  await tenantHost.close();
});

test('a host that stops being a tenant is counted as unknown again', async () => {
  let live = true;
  const acme = tenant('acme', ['acme.example']);
  const clock = 0;
  const tenantHost = createTenantHost({
    resolver: { resolve: async () => (live ? acme : null) },
    build: () =>
      ({
        app: { fetch: () => new Response('ok') },
        live: { close: () => undefined },
      }) as unknown as TenantRuntime,
    limits: new PlatformLimits({
      unknownHosts: { all: { perMinute: 1, burst: 2 }, perHost: { perMinute: 1, burst: 2 } },
    }),
    now: () => clock,
  });
  const get = () => tenantHost.app.request('/x', { headers: { host: 'acme.example' } });
  expect((await get()).status).toBe(200);
  live = false;
  expect([(await get()).status, (await get()).status, (await get()).status]).toEqual([404, 404, 429]);
  await tenantHost.close();
});

test('the hosts of the tenants in the registry are known from the first look, before any of them was asked', async () => {
  const registry = new InMemoryTenantRegistry([tenant('acme', ['acme.example'])]);
  const tenantHost = createTenantHost({
    resolver: new HostTenantResolver(registry),
    build: () =>
      ({
        app: { fetch: () => new Response('ok') },
        live: { close: () => undefined },
      }) as unknown as TenantRuntime,
    limits: new PlatformLimits({
      unknownHosts: { all: { perMinute: 1, burst: 1 }, perHost: { perMinute: 1, burst: 1 } },
    }),
    registry,
  });
  await tenantHost.sync();
  expect((await tenantHost.app.request('/x', { headers: { host: 'nobody.example' } })).status).toBe(404);
  expect((await tenantHost.app.request('/x', { headers: { host: 'other.example' } })).status).toBe(429);
  expect((await tenantHost.app.request('/x', { headers: { host: 'acme.example' } })).status).toBe(200);
  await tenantHost.close();
});
