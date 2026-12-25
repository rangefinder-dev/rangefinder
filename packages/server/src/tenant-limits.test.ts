import {
  defaultTenant,
  HostTenantResolver,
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
  expect((await get('nobody.example')).status).toBe(404);
  expect((await get('other.example')).status).toBe(404);
  expect((await get('third.example')).status).toBe(429);
  // A known tenant is not touched by the unknown-host limit.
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
