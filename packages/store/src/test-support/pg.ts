import { randomBytes } from 'node:crypto';
import { PgDb, type PostgresLocation } from '../pg-db.js';

/**
 * A Postgres for the tests that need one. Nothing here starts a server: the tests run against the
 * one named by RANGEFINDER_TEST_POSTGRES_URL (CI gives the "check" job a service container; a
 * developer points it at a local server). Where it is not set, the tests that need it are skipped
 * and say so. Every test works in a schema of its own, dropped afterwards, so the server's other
 * data is never touched.
 */
export const TEST_POSTGRES_URL = process.env.RANGEFINDER_TEST_POSTGRES_URL?.trim() || undefined;

const made: string[] = [];

/** A schema name no other test uses. */
export function testSchema(prefix = 't'): string {
  const name = `rf_test_${prefix}_${randomBytes(5).toString('hex')}`;
  made.push(name);
  return name;
}

export function testLocation(schema: string, over: Partial<PostgresLocation> = {}): PostgresLocation {
  if (!TEST_POSTGRES_URL) throw new Error('RANGEFINDER_TEST_POSTGRES_URL is not set');
  return { url: TEST_POSTGRES_URL, schema, poolMax: 4, create: true, ...over };
}

/** A raw handle on a schema, for what a test must do behind the store's back (try to rewrite the history). */
export function rawDb(schema: string): PgDb {
  if (!TEST_POSTGRES_URL) throw new Error('RANGEFINDER_TEST_POSTGRES_URL is not set');
  return new PgDb({ url: TEST_POSTGRES_URL, schema, poolMax: 4 });
}

/** Drops every schema `testSchema` handed out. Call from afterAll. */
export function dropTestSchemas(): void {
  if (!TEST_POSTGRES_URL || made.length === 0) return;
  const db = rawDb('public');
  try {
    for (const name of made.splice(0)) db.exec(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
  } finally {
    db.close();
  }
}
