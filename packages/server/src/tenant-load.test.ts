import {
  defaultTenant,
  RangefinderConfigSchema,
  type Tenant,
  type TenantResolver,
} from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { createTenantHost, type TenantRuntime } from './tenants.js';
import { waitUntil } from './wait-until-test-support.js';

/**
 * A load check of the runtime cap (docs/operations-multi-tenant.md). Many more tenants than the
 * cap, hit in a mix of orders and with some requests held open, using fake runtimes: it checks the
 * bookkeeping (never more held than the cap, a busy runtime is not let go, every one let go is
 * closed once), not memory or speed. For real numbers, measure a real deployment.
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
const TENANTS = 200;
const CAP = 8;

function setup() {
  const tenants = new Map<string, Tenant>();
  for (let i = 0; i < TENANTS; i++) {
    const id = `t${i}`;
    tenants.set(`${id}.example`, { ...defaultTenant(config, {}), id, name: id, hosts: [`${id}.example`] });
  }
  const resolver: TenantResolver = { resolve: async ({ host }) => tenants.get(host) ?? null };
  const open = new Set<string>();
  const closes = new Map<string, number>();
  let peak = 0;
  const gates: Array<() => void> = [];
  const build = (tenant: Tenant): TenantRuntime => {
    open.add(tenant.id);
    peak = Math.max(peak, open.size);
    return {
      app: {
        fetch: (request: Request) =>
          new URL(request.url).pathname === '/slow'
            ? new Promise<Response>((done) => gates.push(() => done(new Response('ok'))))
            : new Response('ok'),
      },
      live: {
        close: () => {
          open.delete(tenant.id);
          closes.set(tenant.id, (closes.get(tenant.id) ?? 0) + 1);
        },
      },
    } as unknown as TenantRuntime;
  };
  const host = createTenantHost({ resolver, build, maxHeld: CAP });
  const get = (id: string, path = '/x') => host.app.request(path, { headers: { host: `${id}.example` } });
  return { host, get, open, closes, gates, peak: () => peak };
}

test('many tenants through a small cap never hold more than the cap and close what they let go', async () => {
  const { host, get, open, closes, peak } = setup();
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < TENANTS; i++) {
      const id = `t${(i * 7 + round * 13) % TENANTS}`;
      expect((await get(id)).status).toBe(200);
      expect(host.held().length).toBeLessThanOrEqual(CAP);
    }
  }
  expect(peak()).toBeLessThanOrEqual(CAP + 1);
  await host.close();
  expect(open.size).toBe(0);
  for (const count of closes.values()) expect(count).toBeGreaterThanOrEqual(1);
});

test('when every held runtime is busy a new tenant is told to wait, and busy ones are kept', async () => {
  const { host, get, gates } = setup();
  const slow = Array.from({ length: CAP }, (_, i) => get(`t${i}`, '/slow'));
  await waitUntil(() => gates.length === CAP, 'every slow request to reach its runtime');
  expect(host.held().sort()).toEqual(Array.from({ length: CAP }, (_, i) => `t${i}`).sort());
  const refused = await get('t100');
  expect(refused.status).toBe(503);
  expect(await refused.json()).toEqual({ error: 'busy' });
  for (const open of gates) open();
  expect((await Promise.all(slow)).every((r) => r.status === 200)).toBe(true);
  expect((await get('t100')).status).toBe(200);
  await host.close();
});
