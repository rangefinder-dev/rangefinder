import {
  defaultTenant,
  RangefinderConfigSchema,
  type Tenant,
  type TenantRegistry,
  type TenantResolver,
} from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { createTenantHost, type TenantBackground, TenantBusyError, type TenantRuntime } from './tenants.js';
import { waitUntil } from './wait-until-test-support.js';

/**
 * Holding a tenant still (`quiesce`): its new requests are refused 503 tenant_busy, its scheduled
 * work stops, the requests it was answering finish first, its runtime is let go, and `release`
 * lets it be built again. With fake runtimes: this is the bookkeeping, not a database.
 */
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

function setup(options: { quiesceMs?: number; status?: Tenant['status'] } = {}) {
  const make = (id: string): Tenant => ({
    ...defaultTenant(config, {}),
    id,
    name: id,
    hosts: [`${id}.example`],
    status: options.status ?? 'active',
  });
  const tenants = new Map([
    ['a.example', make('a')],
    ['b.example', make('b')],
  ]);
  const resolver: TenantResolver = { resolve: async ({ host }) => tenants.get(host) ?? null };
  const registry: TenantRegistry = {
    get: async (id) => [...tenants.values()].find((one) => one.id === id) ?? null,
    byHost: async (host) => tenants.get(host) ?? null,
    list: async () => [...tenants.values()],
  };
  const log: string[] = [];
  const gates: Array<() => void> = [];
  const builds = new Map<string, number>();
  const closes = new Map<string, number>();
  const build = (tenant: Tenant): TenantRuntime => {
    builds.set(tenant.id, (builds.get(tenant.id) ?? 0) + 1);
    return {
      app: {
        fetch: (request: Request) =>
          new URL(request.url).pathname === '/slow'
            ? new Promise<Response>((done) => gates.push(() => done(new Response('ok'))))
            : new Response('ok'),
      },
      live: { close: () => closes.set(tenant.id, (closes.get(tenant.id) ?? 0) + 1) },
    } as unknown as TenantRuntime;
  };
  const stopped: string[] = [];
  const background: TenantBackground = {
    wanted: () => true,
    start: (tenant) => {
      log.push(`start ${tenant.id}`);
      return { stop: () => stopped.push(tenant.id) };
    },
  };
  const host = createTenantHost({
    resolver,
    build,
    registry,
    background,
    syncEveryMs: 0,
    ...(options.quiesceMs !== undefined ? { quiesceMs: options.quiesceMs } : {}),
  });
  const get = (id: string, path = '/x') => host.app.request(path, { headers: { host: `${id}.example` } });
  return { host, get, gates, builds, closes, stopped, log, tenants };
}

test('a held tenant answers 503 tenant_busy with a Retry-After, another tenant is served, and release brings it back built anew', async () => {
  const { host, get, builds, closes } = setup();
  expect((await get('a')).status).toBe(200);
  expect(builds.get('a')).toBe(1);
  const hold = await host.quiesce('a');
  // Its runtime was let go and closed at once.
  expect(host.held()).not.toContain('a');
  expect(closes.get('a')).toBe(1);
  const refused = await get('a');
  expect(refused.status).toBe(503);
  expect(await refused.json()).toEqual({ error: 'tenant_busy' });
  expect(refused.headers.get('retry-after')).toBe('5');
  // Refused requests build nothing.
  expect(builds.get('a')).toBe(1);
  expect((await get('b')).status).toBe(200);
  hold.release();
  expect((await get('a')).status).toBe(200);
  expect(builds.get('a')).toBe(2);
});

test('it waits for the requests the tenant is answering before it lets the runtime go, and holds new ones off meanwhile', async () => {
  const { host, get, gates, closes } = setup();
  const slow = get('a', '/slow');
  await waitUntil(() => gates.length === 1, 'the slow request to reach the runtime');
  let held = false;
  const holding = host.quiesce('a').then((hold) => {
    held = true;
    return hold;
  });
  // A new request is turned away once the hold has begun: that, not a pause, says it has.
  let refused: Response | undefined;
  await waitUntil(async () => {
    refused = await get('a');
    return refused.status === 503;
  }, 'new requests to be turned away');
  // Still waiting; the runtime is open.
  expect(held).toBe(false);
  expect(closes.get('a') ?? 0).toBe(0);
  expect(refused?.status).toBe(503);
  gates[0]?.();
  expect((await slow).status).toBe(200);
  const hold = await holding;
  expect(closes.get('a')).toBe(1);
  hold.release();
});

test('when the requests do not end in time it throws, changes nothing, and the tenant carries on with the same runtime', async () => {
  const { host, get, gates, builds, closes } = setup({ quiesceMs: 30 });
  const slow = get('a', '/slow');
  await waitUntil(() => gates.length === 1, 'the slow request to reach the runtime');
  await expect(host.quiesce('a')).rejects.toBeInstanceOf(TenantBusyError);
  expect(closes.get('a') ?? 0).toBe(0);
  // Served again, by the runtime it had.
  gates[0]?.();
  expect((await slow).status).toBe(200);
  expect((await get('a')).status).toBe(200);
  expect(builds.get('a')).toBe(1);
  // And it can be held later.
  const hold = await host.quiesce('a');
  hold.release();
});

test('a second hold on the same tenant is refused while the first stands, and a hold on another tenant is not', async () => {
  const { host } = setup();
  const first = await host.quiesce('a');
  await expect(host.quiesce('a')).rejects.toBeInstanceOf(TenantBusyError);
  const other = await host.quiesce('b');
  other.release();
  first.release();
  // Released twice is harmless, and the tenant can be held again.
  first.release();
  (await host.quiesce('a')).release();
});

test('its scheduled work is stopped, and the look through the registry does not build it again until it is released', async () => {
  const { host, get, stopped, builds, log } = setup();
  await host.start();
  expect(host.running().sort()).toEqual(['a', 'b']);
  expect(builds.get('a')).toBe(1);
  const hold = await host.quiesce('a');
  expect(stopped).toEqual(['a']);
  await host.sync();
  await host.sync();
  expect(builds.get('a')).toBe(1);
  expect(host.running()).toEqual(['b']);
  expect((await get('a')).status).toBe(503);
  hold.release();
  await host.sync();
  expect(builds.get('a')).toBe(2);
  expect(host.running().sort()).toEqual(['a', 'b']);
  expect(log.filter((line) => line === 'start a')).toHaveLength(2);
  await host.close();
});

test('a suspended tenant can be held and released, and stays as suspended as it was', async () => {
  const { host, get } = setup({ status: 'suspended' });
  const hold = await host.quiesce('a');
  // The answer for a suspended tenant is the suspended one, not the busy one.
  expect(await (await get('a')).json()).toEqual({ error: 'tenant_suspended' });
  hold.release();
  expect(await (await get('a')).json()).toEqual({ error: 'tenant_suspended' });
});

test('a tenant never asked for, or one that does not exist, can be held and released too', async () => {
  const { host } = setup();
  (await host.quiesce('a')).release();
  (await host.quiesce('nobody')).release();
});
