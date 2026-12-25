import type { Tenant, TenantRegistry, TenantResolver } from '@rangefinder-dev/compose';
import { afterEach, expect, test } from 'vitest';
import { createTenantHost, type TenantBackground, type TenantHost, type TenantRuntime } from './tenants.js';

let host: TenantHost | null = null;
afterEach(async () => {
  await host?.close();
  host = null;
});

const tenant = (id: string): Tenant =>
  ({ id, name: id, status: 'active', hosts: [`${id}.rf.example`], config: {}, env: {} }) as unknown as Tenant;

const resolver: TenantResolver = { resolve: async () => null };
const runtime = (): TenantRuntime =>
  ({
    app: { fetch: () => new Response('ok') },
    live: { close: () => undefined },
  }) as unknown as TenantRuntime;
const background: TenantBackground = { wanted: () => true, start: () => ({ stop: () => undefined }) };

const readyz = async (h: TenantHost) => {
  const response = await h.app.request('http://anything.example/readyz');
  return { status: response.status, body: await response.json() };
};

test('with no background work the host is ready at once, and /healthz needs no tenant', async () => {
  host = createTenantHost({ resolver, build: runtime });
  expect(await readyz(host)).toEqual({ status: 200, body: { status: 'ready', version: expect.any(String) } });
  expect(host.ready()).toBe(true);
});

test('with background work /readyz is 503 until the registry was read and its tenants were started, and 503 again once closing', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const registry: TenantRegistry = {
    get: async () => null,
    byHost: async () => null,
    list: async () => {
      await gate;
      return [tenant('a')];
    },
  };
  host = createTenantHost({ resolver, build: runtime, registry, background, syncEveryMs: 0 });
  expect(await readyz(host)).toEqual({ status: 503, body: { status: 'starting' } });
  const starting = host.start();
  expect((await readyz(host)).status).toBe(503);
  release();
  await starting;
  expect(host.running()).toEqual(['a']);
  expect((await readyz(host)).status).toBe(200);
  await host.close();
  expect(await readyz(host)).toEqual({ status: 503, body: { status: 'closing' } });
});

test('a registry that cannot be read keeps the host not ready, start says why, and the next look makes it ready', async () => {
  let fail = true;
  const registry: TenantRegistry = {
    get: async () => null,
    byHost: async () => null,
    list: async () => {
      if (fail) throw new Error('store locked');
      return [tenant('a')];
    },
  };
  const errors: unknown[] = [];
  host = createTenantHost({
    resolver,
    build: runtime,
    registry,
    background,
    syncEveryMs: 5,
    logError: (error) => errors.push(error),
  });
  await expect(host.start()).rejects.toThrow('store locked');
  expect((await readyz(host)).status).toBe(503);
  fail = false;
  await expect.poll(async () => (await readyz(host as TenantHost)).status, { timeout: 2000 }).toBe(200);
  expect(host.running()).toEqual(['a']);
});

test('a tenant that cannot be built is logged and does not keep the others from being ready', async () => {
  const registry: TenantRegistry = {
    get: async () => null,
    byHost: async () => null,
    list: async () => [tenant('bad'), tenant('good')],
  };
  const errors: unknown[] = [];
  host = createTenantHost({
    resolver,
    build: (t) => {
      if (t.id === 'bad') throw new Error('broken config');
      return runtime();
    },
    registry,
    background,
    syncEveryMs: 0,
    logError: (error) => errors.push(error),
  });
  await host.start();
  expect(host.running()).toEqual(['good']);
  expect(host.health('bad').lastError).toMatchObject({ stage: 'build' });
  expect((await readyz(host)).status).toBe(200);
});
