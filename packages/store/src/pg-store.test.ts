import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { PgDb, SCHEMA_NAME, toPostgres } from './pg-db.js';
import {
  openPostgresPlatformStore,
  openPostgresStore,
  PG_PLATFORM_MIGRATIONS,
  PG_STORE_MIGRATIONS,
} from './pg-store.js';
import { openPlatformStore, PLATFORM_SHARED_WITH_POSTGRES } from './platform-store.js';
import { newKey, readKey } from './seal.js';
import { openStore, SHARED_WITH_POSTGRES } from './sqlite-store.js';
import { StoreError } from './store.js';
import { dropTestSchemas, rawDb, TEST_POSTGRES_URL, testLocation, testSchema } from './test-support/pg.js';

afterAll(() => dropTestSchemas());

const keyOf = () => readKey(newKey(), 'K');
const none = new Map<string, z.ZodType>();
const reason = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof StoreError) return error.reason;
    throw error;
  }
  return 'no error';
};

describe('what needs no server', () => {
  test('a parameter mark becomes a numbered one, outside quotes only', () => {
    expect(toPostgres('SELECT 1 FROM t WHERE a = ? AND b = ? LIMIT ?')).toBe(
      'SELECT 1 FROM t WHERE a = $1 AND b = $2 LIMIT $3',
    );
    expect(
      toPostgres(
        "INSERT INTO meta (name, value) VALUES ('what?', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
      ),
    ).toBe(
      "INSERT INTO meta (name, value) VALUES ('what?', $1) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
    );
    expect(toPostgres('SELECT "a?b", ?')).toBe('SELECT "a?b", $1');
    expect(toPostgres("SELECT 'it''s ?', ?")).toBe("SELECT 'it''s ?', $1");
  });

  test('a schema name is lower case letters, digits and underscores, so quoting it is never in question', () => {
    for (const good of ['rf_platform', 'rf_t_acme', 'a1']) expect(SCHEMA_NAME.test(good)).toBe(true);
    for (const bad of ['', 'Rf', '1a', 'a-b', 'a"b', 'a;b', 'public.x', 'a'.repeat(64)]) {
      expect(SCHEMA_NAME.test(bad)).toBe(false);
    }
    expect(() => new PgDb({ url: 'postgres://u@127.0.0.1:1/x', schema: 'a"; DROP', poolMax: 1 })).toThrow(
      StoreError,
    );
  });

  test('a server that cannot be reached is one plain sentence, with no address, user or password in it', () => {
    let message = '';
    try {
      openPostgresStore({
        postgres: { url: 'postgres://someone:hunter2-MARKER@127.0.0.1:1/secretdb', schema: 'rf_x' },
        key: keyOf(),
        schemas: none,
      });
    } catch (error) {
      expect(error).toBeInstanceOf(StoreError);
      expect((error as StoreError).reason).toBe('unreadable');
      message = (error as Error).message;
    }
    expect(message).toMatch(/could not be reached/);
    for (const leak of ['hunter2', 'MARKER', 'someone', '127.0.0.1', 'secretdb'])
      expect(message).not.toContain(leak);
  });

  test('the Postgres tables are the SQLite file tables, version for version', () => {
    expect(PG_STORE_MIGRATIONS.map((one) => one.version)).toEqual(
      SHARED_WITH_POSTGRES.migrations.map((one) => one.version),
    );
    const shared = PLATFORM_SHARED_WITH_POSTGRES.migrations.map((one) => one.version);
    // What only Postgres has, and so is not in the file: leases (7). The file's later migrations
    // (tenant limits, telemetry exporters) come after it in Postgres, under the next numbers, because 7 was already used.
    const pgOnly = [7];
    const pgShared = PG_PLATFORM_MIGRATIONS.map((one) => one.version).filter((v) => !pgOnly.includes(v));
    expect(pgShared).toHaveLength(shared.length);
    expect(pgShared.slice(0, 6)).toEqual(shared.slice(0, 6));
    expect(pgShared.slice(6)).toEqual([8, 9]);
    expect(shared.slice(6)).toEqual([7, 8]);
    expect(PG_PLATFORM_MIGRATIONS.filter((one) => pgOnly.includes(one.version))).toHaveLength(1);
  });
});

/** Tables and columns of a SQLite file, as name, whether it may be empty, and a kind of type. */
function sqliteShape(path: string): Map<string, string[]> {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    const out = new Map<string, string[]>();
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all();
    for (const { name } of tables) {
      const columns = db.prepare(`PRAGMA table_info("${String(name)}")`).all();
      out.set(
        String(name),
        columns.map((c) => {
          const type = String(c.type).toUpperCase();
          const kind = type.startsWith('INT') ? 'int' : type === 'BLOB' ? 'bytes' : 'text';
          // An INTEGER PRIMARY KEY is never empty in SQLite's own words, but is reported as nullable.
          const notNull = Number(c.notnull) === 1 || Number(c.pk) > 0;
          return `${String(c.name)}:${kind}:${notNull ? 'required' : 'optional'}`;
        }),
      );
    }
    return out;
  } finally {
    db.close();
  }
}

function postgresShape(schema: string): Map<string, string[]> {
  const db = rawDb(schema);
  try {
    const rows = db
      .prepare(
        `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
         WHERE table_schema = ? ORDER BY table_name, ordinal_position`,
      )
      .all(schema);
    const out = new Map<string, string[]>();
    for (const row of rows) {
      const type = String(row.data_type);
      const kind = type === 'bytea' ? 'bytes' : type === 'integer' || type === 'bigint' ? 'int' : 'text';
      const list = out.get(String(row.table_name)) ?? [];
      list.push(`${String(row.column_name)}:${kind}:${row.is_nullable === 'NO' ? 'required' : 'optional'}`);
      out.set(String(row.table_name), list);
    }
    return out;
  } finally {
    db.close();
  }
}

describe.skipIf(TEST_POSTGRES_URL === undefined)('against a Postgres server', () => {
  test('the tenant store has the same tables and columns as the SQLite file', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rf-parity-')), 'store.db');
    openStore({ path, key: keyOf(), schemas: none }).close();
    const schema = testSchema('parity');
    openPostgresStore({ postgres: testLocation(schema), key: keyOf(), schemas: none }).close();
    const sqlite = sqliteShape(path);
    const postgres = postgresShape(schema);
    // The only thing Postgres has more is the marker of what kind of store it is, which is a row, not a table.
    expect([...postgres.keys()].sort()).toEqual([...sqlite.keys()].sort());
    for (const [table, columns] of sqlite) expect(postgres.get(table), table).toEqual(columns);
  });

  test('the platform store has the same tables and columns as the SQLite file, and the leases besides', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'rf-parity-')), 'platform.db');
    openPlatformStore({ path, key: keyOf() }).close();
    const schema = testSchema('parity');
    openPostgresPlatformStore({ postgres: testLocation(schema), key: keyOf() }).close();
    const sqlite = sqliteShape(path);
    const postgres = postgresShape(schema);
    expect([...postgres.keys()].sort()).toEqual([...sqlite.keys(), 'leases'].sort());
    for (const [table, columns] of sqlite) expect(postgres.get(table), table).toEqual(columns);
  });

  test('the telemetry exporters are kept, counted up and forgotten in Postgres as in the file', () => {
    const schema = testSchema('telemetry');
    const key = keyOf();
    const store = openPostgresPlatformStore({ postgres: testLocation(schema), key });
    const setting = {
      id: 'platform',
      kind: 'platform' as const,
      enabled: true,
      endpointHost: 'collector.example.test:4318',
      sampling: 0.25,
      signals: { metrics: true, traces: false, logs: true },
      setBy: 'config file',
      setAt: '2026-12-30T00:00:00.000Z',
    };
    expect(store.setTelemetryExporter(setting)).toBe(true);
    expect(
      store.addTelemetryCounters('platform', {
        sent: 5,
        dropped: 1,
        failed: 2,
        attributesDropped: 3,
        lastStatus: 'partial',
        lastAt: '2026-12-30T00:01:00.000Z',
      }),
    ).toBe(true);
    expect(store.suspendTelemetryExporter('platform', true, 'ada@example.com')).toBe(true);
    store.close();
    const again = openPostgresPlatformStore({ postgres: testLocation(schema), key });
    const [row] = again.telemetryExporters();
    expect(row).toMatchObject({
      ...setting,
      sent: 5,
      dropped: 1,
      failed: 2,
      attributesDropped: 3,
      lastStatus: 'partial',
      suspended: true,
      suspendedBy: 'ada@example.com',
    });
    expect(again.removeTelemetryExporter('platform')).toBe(true);
    expect(again.telemetryExporters()).toEqual([]);
    again.close();
  });

  test('two stores in two schemas of one database cannot see each other', () => {
    const [a, b] = [testSchema('wall'), testSchema('wall')] as [string, string];
    const key = keyOf();
    const first = openPostgresStore({
      postgres: testLocation(a),
      key,
      schemas: new Map([['days', z.number()]]),
    });
    const second = openPostgresStore({
      postgres: testLocation(b),
      key: keyOf(),
      schemas: new Map([['days', z.number()]]),
    });
    first.settings.set('days', 3, { name: 'a', email: 'a@example.com' });
    first.vault.set('A_SECRET', 'MARKER-a', { name: 'a', email: 'a@example.com' });
    expect(second.settings.all().overrides).toEqual([]);
    expect(second.vault.list()).toEqual([]);
    expect(second.audit.list()).toEqual([]);
    // Nor does one tenant's key open the other's: the key check is in each schema.
    first.close();
    second.close();
    expect(reason(() => openPostgresStore({ postgres: testLocation(b), key, schemas: none }))).toBe(
      'wrong-key',
    );
    // A raw handle on one schema finds only that schema's tables, because its search path is that schema alone.
    const raw = rawDb(b);
    expect(raw.prepare('SELECT COUNT(*) AS n FROM secrets').get()?.n).toBe(0);
    raw.close();
  });

  test('a schema that is another kind of store, newer, or missing a table is refused and left as it was', () => {
    const schema = testSchema('refuse');
    const key = keyOf();
    openPostgresPlatformStore({ postgres: testLocation(schema), key }).close();
    // A platform schema is not a tenant store.
    expect(reason(() => openPostgresStore({ postgres: testLocation(schema), key, schemas: none }))).toBe(
      'not-a-store',
    );
    const tenant = testSchema('refuse');
    openPostgresStore({ postgres: testLocation(tenant), key, schemas: none }).close();
    expect(reason(() => openPostgresPlatformStore({ postgres: testLocation(tenant), key }))).toBe(
      'not-a-store',
    );
    // A schema that Rangefinder did not make.
    const foreign = testSchema('refuse');
    const raw = rawDb('public');
    raw.exec(`CREATE SCHEMA "${foreign}"`);
    raw.close();
    const other = rawDb(foreign);
    other.exec('CREATE TABLE somebody_elses (id INTEGER)');
    other.close();
    expect(reason(() => openPostgresStore({ postgres: testLocation(foreign), key, schemas: none }))).toBe(
      'not-a-store',
    );
    // Newer than this code.
    const db = rawDb(tenant);
    db.exec("INSERT INTO migrations (version, applied_at) VALUES (99, 'later')");
    expect(reason(() => openPostgresStore({ postgres: testLocation(tenant), key, schemas: none }))).toBe(
      'newer',
    );
    db.exec('DELETE FROM migrations WHERE version = 99');
    db.exec('DROP TABLE usage');
    expect(reason(() => openPostgresStore({ postgres: testLocation(tenant), key, schemas: none }))).toBe(
      'damaged',
    );
    db.close();
  });

  test('a schema that is not there is absent for a reader, and is not made unless asked', () => {
    const schema = testSchema('absent');
    expect(
      reason(() =>
        openPostgresStore({ postgres: testLocation(schema), key: null, schemas: none, readOnly: true }),
      ),
    ).toBe('absent');
    expect(
      reason(() =>
        openPostgresStore({ postgres: testLocation(schema, { create: false }), key: keyOf(), schemas: none }),
      ),
    ).toBe('absent');
    expect(reason(() => openPostgresPlatformStore({ postgres: testLocation(schema), key: null }))).toBe(
      'absent',
    );
  });

  test('two writers on one store take turns: the second waits for the first to finish', () => {
    const schema = testSchema('turns');
    openPostgresStore({ postgres: testLocation(schema), key: keyOf(), schemas: none }).close();
    const first = rawDb(schema);
    const second = rawDb(schema);
    first.exec('BEGIN IMMEDIATE');
    // The second cannot begin while the first has not finished: it gives up with "busy", not a hang or a mix.
    expect(reason(() => second.exec('BEGIN IMMEDIATE'))).toBe('busy');
    first.exec('COMMIT');
    second.exec('BEGIN IMMEDIATE');
    second.exec('ROLLBACK');
    first.close();
    second.close();
  }, 30_000);

  test('a store that is opened at the same moment by several is made once and works for all', () => {
    const schema = testSchema('race');
    const key = keyOf();
    const many = [1, 2, 3].map(() =>
      openPostgresStore({ postgres: testLocation(schema), key, schemas: none }),
    );
    for (const store of many) expect(store.settings.all()).toEqual({ overrides: [], problems: [] });
    for (const store of many) store.close();
  });

  test('a failed change leaves nothing behind', () => {
    const schema = testSchema('atomic');
    const store = openPostgresStore({
      postgres: testLocation(schema),
      key: keyOf(),
      schemas: new Map([['days', z.number()]]),
    });
    store.settings.set('days', 1, { name: 'a', email: 'a@example.com' });
    const raw = rawDb(schema);
    raw.exec('BEGIN IMMEDIATE');
    raw.exec("INSERT INTO settings (key, value, who_name, who_email, at) VALUES ('x', '1', 'a', 'b', 'c')");
    raw.exec('ROLLBACK');
    expect(raw.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'x'").get()?.n).toBe(0);
    raw.close();
    store.close();
  });
});
