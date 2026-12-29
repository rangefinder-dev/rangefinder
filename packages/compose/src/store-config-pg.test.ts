import { newKey } from '@rangefinder-dev/store';
import { afterAll, describe, expect, test } from 'vitest';
import { RangefinderConfigSchema } from './config.js';
import { openConfiguredStore } from './live.js';

/**
 * The configured store, in a real Postgres. Needs RANGEFINDER_TEST_POSTGRES_URL (the "check" job in CI
 * has a server); skipped, by name, where there is none. Each test works in a schema of its own.
 */
const URL = process.env.RANGEFINDER_TEST_POSTGRES_URL?.trim();
const made: string[] = [];
const schemaName = () => {
  const name = `rf_test_cfg_${Math.random().toString(16).slice(2, 10)}`;
  made.push(name);
  return name;
};
const config = (schema: string) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
    store: { kind: 'postgres', urlEnv: 'RF_DATABASE_URL', keyEnv: 'RF_STORE_KEY', schema, poolMax: 2 },
  });

afterAll(async () => {
  if (!URL || made.length === 0) return;
  const { PgDb } = await import('@rangefinder-dev/store');
  const db = new PgDb({ url: URL, schema: 'public', poolMax: 1 });
  for (const name of made) db.exec(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
  db.close();
});

describe.skipIf(!URL)('the configured store in Postgres', () => {
  test('it is made when the server first starts, keeps what is set, and is read by a reader that makes nothing', () => {
    const schema = schemaName();
    const env = { RF_STORE_KEY: newKey(), RF_DATABASE_URL: URL as string };
    expect(openConfiguredStore(config(schema), env, { mode: 'read' })).toBeNull();
    const store = openConfiguredStore(config(schema), env);
    store?.vault.set('A_TOKEN', 'value', { name: 'Ada', email: 'ada@example.com' });
    store?.close();
    const reader = openConfiguredStore(config(schema), env, { mode: 'read-with-key' });
    expect(reader?.vault.reveal('A_TOKEN')).toBe('value');
    reader?.close();
  });
});
