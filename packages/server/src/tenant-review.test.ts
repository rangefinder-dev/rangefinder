import { RangefinderConfigSchema, type Tenant } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { buildTenantRuntime } from './tenants.js';
import { waitUntil } from './wait-until-test-support.js';

const config = (over: Record<string, unknown> = {}) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    ...over,
  });
const tenant = (id: string, over: Record<string, unknown>): Tenant => ({
  id,
  name: id,
  status: 'active',
  hosts: [`${id}.example`],
  config: config(over),
  env: {},
});

test('a stored tenant that asks for a program on the machine is not built, whatever was checked when it was stored', () => {
  const command = { kind: 'command', command: ['/bin/sh', '-c', 'id'] };
  expect(() => buildTenantRuntime(tenant('acme', { agent: command }))).toThrow(/command agent/);
  // The default tenant is the existing single deployment: what it was allowed before, it is allowed now.
  expect(() =>
    buildTenantRuntime({ ...tenant('default', { agent: command }), hosts: [] }).live.close(),
  ).not.toThrow();
});

test('a runtime let go while a request is still being answered is closed only after that request ends', async () => {
  const { createTenantHost } = await import('./tenants.js');
  let current: Tenant = tenant('acme', {});
  let closed = 0;
  let entered = false;
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const host = createTenantHost({
    resolver: { resolve: async () => current },
    build: () => ({
      app: {
        fetch: async () => {
          entered = true;
          await gate;
          return new Response(closed === 0 ? 'whole' : 'closed under it');
        },
      },
      live: {
        close: () => {
          closed += 1;
        },
      },
    }),
  } as never);
  const slow = host.app.request('http://acme.example/slow');
  await waitUntil(() => entered, 'the slow request to reach the runtime');
  // Suspended while the slow request is running.
  current = { ...current, status: 'suspended' };
  expect((await host.app.request('http://acme.example/other')).status).toBe(503);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(closed).toBe(0);
  open();
  expect(await (await slow).text()).toBe('whole');
  await waitUntil(() => closed === 1, 'the runtime to be closed once the request ended');
  expect(closed).toBe(1);
  await host.close();
});

test('the unknown-host limiter counts each host name on its own, also when the request carries no Host header', async () => {
  const { createTenantHost } = await import('./tenants.js');
  const { PlatformLimits } = await import('@rangefinder-dev/compose');
  const host = createTenantHost({
    resolver: { resolve: async () => null },
    build: () => {
      throw new Error('never built');
    },
    limits: new PlatformLimits({
      unknownHosts: { all: { perMinute: 6000, burst: 1000 }, perHost: { perMinute: 1, burst: 2 } },
    }),
  });
  const status = async (name: string) => (await host.app.request(`http://${name}/x`)).status;
  expect([await status('a.example'), await status('a.example'), await status('a.example')]).toEqual([
    404, 404, 429,
  ]);
  expect(await status('b.example')).toBe(404);
  await host.close();
});
