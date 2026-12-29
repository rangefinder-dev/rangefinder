import { newKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { ConfigError, RangefinderConfigSchema, StoreConfigSchema } from './config.js';
import { openConfiguredStore } from './live.js';
import { PlatformConfigSchema } from './platform-config.js';
import { notForSharedHosting } from './tenant.js';

/** The store setting: a file as always, or Postgres by `kind`. No server is needed for any of these. */

const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const base = (store: unknown, identity: unknown = proxy) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity,
    store,
  });
const postgres = { kind: 'postgres', urlEnv: 'RF_DATABASE_URL', keyEnv: 'RF_STORE_KEY' };

test('a store with no kind is a file, exactly as before', () => {
  const parsed = StoreConfigSchema.parse({ path: '/data/store.db', keyEnv: 'RF_STORE_KEY' });
  expect(parsed).toEqual({ path: '/data/store.db', keyEnv: 'RF_STORE_KEY' });
  expect(StoreConfigSchema.parse({ kind: 'sqlite', path: '/data/store.db', keyEnv: 'K' })).toMatchObject({
    kind: 'sqlite',
  });
});

test('a Postgres store names the variable that holds its connection string, with a schema and pool of its own by default', () => {
  expect(StoreConfigSchema.parse(postgres)).toEqual({ ...postgres, schema: 'rf_store', poolMax: 10 });
  expect(StoreConfigSchema.parse({ ...postgres, schema: 'rf_one', poolMax: 3 })).toMatchObject({
    schema: 'rf_one',
    poolMax: 3,
  });
});

test('a Postgres store is refused with a connection string written in, a path, a bad schema or a silly pool', () => {
  for (const bad of [
    { ...postgres, url: 'postgres://user:pw@host/db' },
    { ...postgres, password: 'x' },
    { ...postgres, path: '/data/store.db' },
    { ...postgres, urlEnv: 'postgres://user:pw@host/db' },
    { ...postgres, schema: 'Has-Capitals' },
    { ...postgres, schema: 'a"; drop' },
    { ...postgres, poolMax: 0 },
    { ...postgres, poolMax: 1000 },
    { kind: 'postgres', keyEnv: 'K' },
    { kind: 'mysql', urlEnv: 'U', keyEnv: 'K' },
  ]) {
    expect(StoreConfigSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});

test('a pasted connection string is not echoed back by the refusal', () => {
  const result = StoreConfigSchema.safeParse({ ...postgres, urlEnv: 'postgres://user:MARKER-pw@host/db' });
  expect(result.success).toBe(false);
  expect(JSON.stringify(result.error?.issues)).not.toContain('MARKER-pw');
});

test('a tenant of a shared server may not have a Postgres store, and a platform file may not either (yet)', () => {
  expect(notForSharedHosting(base(postgres))).toMatch(/Postgres/);
  expect(notForSharedHosting(base({ path: '/data/store.db', keyEnv: 'K' }))).toBeNull();
  const platform = PlatformConfigSchema.safeParse({ store: postgres, tenants: [] });
  expect(platform.success).toBe(false);
});

test('the connection string is read from its variable: missing is a plain refusal that names the variable', () => {
  const config = base(postgres);
  const env = { RF_STORE_KEY: newKey() };
  expect(() => openConfiguredStore(config, env)).toThrow(ConfigError);
  expect(() => openConfiguredStore(config, env)).toThrow(/RF_DATABASE_URL.*store\.urlEnv/);
});

test('a server that cannot be reached stops the app in words that hold no part of the connection string', () => {
  const config = base(postgres);
  const env = {
    RF_STORE_KEY: newKey(),
    RF_DATABASE_URL: 'postgres://someone:MARKER-pw@127.0.0.1:1/secretdb',
  };
  let message = '';
  try {
    openConfiguredStore(config, env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    message = (error as Error).message;
  }
  expect(message).toMatch(/schema rf_store \(store\.schema\) cannot be used/);
  for (const leak of ['MARKER-pw', 'someone', '127.0.0.1', 'secretdb']) expect(message).not.toContain(leak);
});
