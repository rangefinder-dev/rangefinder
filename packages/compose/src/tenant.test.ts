import { expect, test } from 'vitest';
import { RangefinderConfigSchema } from './config.js';
import {
  defaultTenant,
  hostOf,
  InMemoryTenantRegistry,
  notForSharedHosting,
  SingleTenantResolver,
  type Tenant,
} from './tenant.js';

const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const config = (over: Record<string, unknown> = {}) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: proxy,
    ...over,
  });
const tenant = (id: string, over: Partial<Tenant> = {}): Tenant => ({
  id,
  name: id,
  status: 'active',
  hosts: [`${id}.example`],
  config: config(),
  env: {},
  ...over,
});

test('the host of a Host header has no port and no capitals', () => {
  expect(hostOf('Acme.Example:8443')).toBe('acme.example');
  expect(hostOf('[::1]:4400')).toBe('[::1]');
  expect(hostOf('  ')).toBe('');
});

test('a registry finds a tenant by id and by host, whatever the letter case', async () => {
  const registry = new InMemoryTenantRegistry([tenant('acme', { hosts: ['Acme.Example'] })]);
  expect((await registry.byHost('ACME.example'))?.id).toBe('acme');
  expect(await registry.byHost('other.example')).toBeNull();
  expect((await registry.get('acme'))?.name).toBe('acme');
  expect(await registry.get('nope')).toBeNull();
  expect(await registry.list()).toHaveLength(1);
});

test('a tenant other than the default may not ask for what reaches the machine itself', () => {
  const registry = new InMemoryTenantRegistry();
  const local = { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } };
  expect(() => registry.add(tenant('a', { config: config({ identity: local }) }))).toThrow(/local identity/);
  expect(() => registry.add(tenant('b', { config: config({ demo: true }) }))).toThrow(/demo/);
  // The default tenant is the existing deployment: what it was allowed before, it is allowed now.
  expect(() => registry.add({ ...defaultTenant(config({ identity: local })) })).not.toThrow();
  expect(notForSharedHosting(config())).toBeNull();
});

test('the default tenant answers every request, and a duplicate id is refused', async () => {
  const one = defaultTenant(config(), { A: 'b' });
  expect(await new SingleTenantResolver(one).resolve()).toBe(one);
  const registry = new InMemoryTenantRegistry([tenant('acme')]);
  expect(() => registry.add(tenant('acme', { hosts: ['x.example'] }))).toThrow(/already a tenant/);
});
