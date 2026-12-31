import { AUDIT_LOG_COLUMNS_SQL } from './audit-log.js';
import type { Db } from './db.js';
import { SqlLeases } from './lease.js';
import { DEFAULT_POOL_MAX, PgDb, type PostgresLocation } from './pg-db.js';
import {
  PLATFORM_SHARED_WITH_POSTGRES,
  type PlatformStore,
  type PlatformStoreOptions,
  SqlitePlatformStore,
} from './platform-store.js';
import { SCIM_MIGRATION_SQL } from './scim.js';
import { open, seal } from './seal.js';
import { SESSIONS_MIGRATION_SQL } from './sessions.js';
import {
  type OpenStoreOptions,
  SHARED_WITH_POSTGRES,
  SqliteStore,
  STORE_SCHEMA_VERSION,
} from './sqlite-store.js';
import { type Store, StoreError } from './store.js';

/**
 * The same two stores, kept in Postgres: one schema for the platform store and one for each
 * tenant's. The classes that hold every rule (SqliteStore, SqlitePlatformStore: the names are
 * from where they began) run over the `Db` seam, so this file holds only what differs: how a
 * schema is made, checked and brought up to date, and the tables in Postgres's own words.
 * docs/design/clustering.md says why a schema each, and what is and is not tested.
 */

type Migration = { version: number; sql: string };

/** The history cannot be rewritten: the same two rules as the SQLite file's triggers, as functions. */
const AUDIT_TRIGGERS = `
  CREATE FUNCTION audit_no_update() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN RAISE EXCEPTION 'the history is append-only' USING ERRCODE = 'P0001'; END $f$;
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit FOR EACH ROW EXECUTE FUNCTION audit_no_update();
  CREATE FUNCTION audit_no_delete() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN RAISE EXCEPTION 'the history is append-only' USING ERRCODE = 'P0001'; END $f$;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit FOR EACH ROW EXECUTE FUNCTION audit_no_delete();
  CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit FOR EACH STATEMENT EXECUTE FUNCTION audit_no_delete();
`;

/**
 * The tenant store's tables as Postgres has them. The same versions and the same columns as the
 * SQLite list (a test compares them, table by table); BLOB is BYTEA, an autoincrementing id is an
 * identity column, and the history's two triggers are functions.
 */
export const PG_STORE_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE meta (name TEXT PRIMARY KEY, value BYTEA NOT NULL);
      CREATE TABLE settings (
        key TEXT PRIMARY KEY, value TEXT NOT NULL,
        who_name TEXT NOT NULL, who_email TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE TABLE secrets (
        name TEXT PRIMARY KEY, sealed BYTEA NOT NULL,
        who_name TEXT NOT NULL, who_email TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE TABLE audit (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at TEXT NOT NULL,
        who_name TEXT NOT NULL, who_email TEXT NOT NULL,
        kind TEXT NOT NULL, target TEXT NOT NULL, action TEXT NOT NULL,
        before TEXT, after TEXT
      );
      ${AUDIT_TRIGGERS}
    `,
  },
  {
    version: 2,
    sql: `
      CREATE OR REPLACE FUNCTION audit_no_delete() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF TG_LEVEL = 'STATEMENT' THEN
          RAISE EXCEPTION 'the history is append-only' USING ERRCODE = 'P0001';
        END IF;
        IF OLD.id > (SELECT MAX(id) FROM audit) - 5000 THEN
          RAISE EXCEPTION 'the history is append-only' USING ERRCODE = 'P0001';
        END IF;
        RETURN OLD;
      END $f$;
    `,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE secrets ADD COLUMN purpose TEXT NOT NULL DEFAULT 'other';
      CREATE TABLE usage (
        what TEXT NOT NULL, day TEXT NOT NULL, who TEXT NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY (what, day, who)
      );
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE people (
        who TEXT NOT NULL, purpose TEXT NOT NULL, sealed BYTEA NOT NULL, at TEXT NOT NULL,
        refused INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (who, purpose)
      );
    `,
  },
  {
    version: 5,
    sql: `
      CREATE TABLE error_journal (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        backend TEXT NOT NULL, at TEXT NOT NULL, message TEXT NOT NULL
      );
    `,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE agent_jobs (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, subject TEXT NOT NULL, state TEXT NOT NULL,
        who TEXT, who_name TEXT NOT NULL, created_at TEXT NOT NULL,
        started_at TEXT, finished_at TEXT, cancel_requested INTEGER NOT NULL DEFAULT 0,
        owner TEXT, reason TEXT, result TEXT
      );
      CREATE INDEX agent_jobs_state ON agent_jobs (state);
      CREATE INDEX agent_jobs_created ON agent_jobs (created_at);
    `,
  },
  { version: 7, sql: SESSIONS_MIGRATION_SQL },
  {
    // The audit log's columns and bookkeeping, and the delete rule by what a prune has named (see audit-log.ts).
    version: 8,
    sql: `
      ${AUDIT_LOG_COLUMNS_SQL}
      CREATE OR REPLACE FUNCTION audit_no_delete() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF TG_LEVEL = 'STATEMENT' THEN
          RAISE EXCEPTION 'the history is append-only' USING ERRCODE = 'P0001';
        END IF;
        IF OLD.id > COALESCE((SELECT CAST(value AS BIGINT) FROM audit_meta WHERE name = 'prune_through'), 0) THEN
          RAISE EXCEPTION 'the history is append-only' USING ERRCODE = 'P0001';
        END IF;
        RETURN OLD;
      END $f$;
    `,
  },
  {
    version: 9,
    sql: `
      CREATE TABLE IF NOT EXISTS api_tokens (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, scopes TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
        created_by_name TEXT NOT NULL, created_by_email TEXT NOT NULL, expires_at TEXT NOT NULL,
        first_used_at TEXT, last_used_at TEXT, revoked_at TEXT,
        revoked_by_name TEXT, revoked_by_email TEXT,
        rate_per_minute INTEGER NOT NULL, cidrs TEXT NOT NULL
      );
    `,
  },
  { version: 10, sql: SCIM_MIGRATION_SQL },
];

/** The platform store's tables as Postgres has them, with `leases` after them (SQLite keeps leases in memory). */
export const PG_PLATFORM_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE meta (name TEXT PRIMARY KEY, value BYTEA NOT NULL);
      CREATE TABLE tenants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'suspended')),
        config TEXT NOT NULL,
        pass_env TEXT NOT NULL,
        store_path TEXT UNIQUE,
        legacy_until BIGINT,
        sealed_key BYTEA,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE hosts (host TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id));
    `,
  },
  { version: 2, sql: 'ALTER TABLE tenants ADD COLUMN deleted_at TEXT;' },
  {
    version: 3,
    sql: `
      ALTER TABLE tenants ADD COLUMN created_by TEXT;
      ALTER TABLE tenants ADD COLUMN pending_since TEXT;
      CREATE TABLE used_invites (
        code_hash TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        used_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE config_versions (
        tenant_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        config TEXT NOT NULL,
        pass_env TEXT NOT NULL,
        by_name TEXT NOT NULL,
        by_email TEXT NOT NULL,
        at TEXT NOT NULL,
        sections TEXT NOT NULL,
        PRIMARY KEY (tenant_id, seq)
      );
    `,
  },
  { version: 5, sql: 'ALTER TABLE tenants ADD COLUMN pending_key BYTEA;' },
  {
    version: 6,
    sql: `
      CREATE TABLE budget_counters (
        name TEXT NOT NULL,
        key TEXT NOT NULL,
        window_start BIGINT NOT NULL,
        used BIGINT NOT NULL,
        PRIMARY KEY (name, key)
      );
    `,
  },
  {
    // Only here: a lease is one process's claim on a name, and means something only where more than one process shares the store.
    version: 7,
    sql: `
      CREATE TABLE leases (
        name TEXT PRIMARY KEY,
        holder TEXT NOT NULL,
        expires_at BIGINT NOT NULL
      );
    `,
  },
  {
    version: 8,
    sql: `
      CREATE TABLE tenant_limits (
        tenant_id TEXT PRIMARY KEY,
        limits TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    // The same table as the file's version 8 (platform-store.ts), in Postgres's types.
    version: 9,
    sql: `
      CREATE TABLE telemetry_exporters (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        endpoint_host TEXT NOT NULL,
        sampling DOUBLE PRECISION NOT NULL,
        signals TEXT NOT NULL,
        set_by TEXT NOT NULL,
        set_at TEXT NOT NULL,
        suspended INTEGER NOT NULL DEFAULT 0,
        suspended_by TEXT,
        suspended_at TEXT,
        sent BIGINT NOT NULL DEFAULT 0,
        dropped BIGINT NOT NULL DEFAULT 0,
        failed BIGINT NOT NULL DEFAULT 0,
        attributes_dropped BIGINT NOT NULL DEFAULT 0,
        last_status TEXT NOT NULL DEFAULT 'not-sent',
        last_at TEXT
      );
    `,
  },
];

/** The newest platform schema version in Postgres (the SQLite file's own is PLATFORM_SCHEMA_VERSION). */
export const PG_PLATFORM_SCHEMA_VERSION = 9;

const MARKER_STORE = 'RFND';
const MARKER_PLATFORM = 'RFPL';
const PG_STORE_SCHEMA_VERSION = STORE_SCHEMA_VERSION;

interface SchemaSpec {
  marker: string;
  /** Said in a sentence: "The store", "The platform store". */
  what: string;
  migrations: readonly Migration[];
  version: number;
  required: (current: number) => readonly string[];
  /** After the migrations, in the same transaction: the proof that the key fits. */
  afterMigrate: (db: Db, state: { fresh: boolean; readOnly: boolean }) => void;
  /** Refuses a fresh schema when it may not be made (a read, or no key). */
  mayMake: boolean;
  absent: string;
}

const hasTable = (db: Db, schema: string, table: string): boolean =>
  db.prepare('SELECT 1 AS one FROM pg_tables WHERE schemaname = ? AND tablename = ?').get(schema, table) !==
  undefined;

/**
 * Makes a schema, or checks and brings up to date the one that is there, in one transaction taken
 * under the schema's advisory lock: of several processes starting at once, the first migrates and
 * the rest wait, then find nothing to do.
 */
function prepareSchema(
  db: PgDb,
  spec: SchemaSpec,
  create: boolean,
  readOnly: boolean,
  now: () => Date,
): void {
  const schema = db.schema;
  const exists = db
    .prepare('SELECT 1 AS one FROM information_schema.schemata WHERE schema_name = ?')
    .get(schema);
  if (!exists) {
    if (readOnly || !create || !spec.mayMake) throw new StoreError('absent', spec.absent);
    try {
      db.exec(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    } catch {
      // Another process made it at the same moment; the checks below say whether it is usable.
    }
  }
  if (!readOnly) db.exec('BEGIN IMMEDIATE');
  try {
    const n = Number(
      db.prepare('SELECT COUNT(*) AS n FROM pg_tables WHERE schemaname = ?').get(schema)?.n ?? 0,
    );
    const fresh = n === 0;
    if (fresh && (readOnly || !spec.mayMake)) throw new StoreError('absent', spec.absent);
    if (!fresh) {
      const mark = hasTable(db, schema, 'meta')
        ? db.prepare("SELECT value FROM meta WHERE name = 'application'").get()
        : undefined;
      if (!mark || Buffer.from(mark.value as Uint8Array).toString('utf8') !== spec.marker) {
        throw new StoreError(
          'not-a-store',
          `${spec.what} found a schema that Rangefinder did not make (or that is another kind of store). It has not been changed: point the setting at a schema of its own.`,
        );
      }
    } else {
      db.exec('CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    }
    if (!fresh && !hasTable(db, schema, 'migrations')) {
      throw new StoreError(
        'damaged',
        `${spec.what} is missing its record of migrations. It has not been changed: restore it from a backup.`,
      );
    }
    const found = db
      .prepare('SELECT COUNT(*) AS n, MIN(version) AS low, MAX(version) AS high FROM migrations')
      .get();
    const current = fresh ? 0 : Number(found?.high);
    if (!fresh && (Number(found?.n) === 0 || !Number.isInteger(current) || Number(found?.low) < 1)) {
      throw new StoreError(
        'damaged',
        `${spec.what} records a schema version that makes no sense. It has not been changed: restore it from a backup.`,
      );
    }
    if (current > spec.version) {
      throw new StoreError(
        'newer',
        `${spec.what} was written by a newer version of Rangefinder than this one (its schema is version ${current}; this one knows up to ${spec.version}). It has not been changed: run the newer version, or restore a backup made by this one.`,
      );
    }
    if (!fresh) {
      const missing = spec.required(current).filter((table) => !hasTable(db, schema, table));
      if (missing.length > 0) {
        throw new StoreError(
          'damaged',
          `${spec.what} is missing tables it should have (${missing.join(', ')}). It has not been changed: restore it from a backup.`,
        );
      }
    }
    if (current < spec.version && readOnly) {
      throw new StoreError(
        'absent',
        `${spec.what} is from an older version and has not been brought up to date yet: start the server once.`,
      );
    }
    const at = now().toISOString();
    for (const migration of spec.migrations) {
      if (migration.version <= current) continue;
      db.exec(migration.sql);
      db.prepare('INSERT INTO migrations (version, applied_at) VALUES (?, ?)').run(migration.version, at);
    }
    if (fresh) {
      db.prepare("INSERT INTO meta (name, value) VALUES ('application', ?)").run(
        Buffer.from(spec.marker, 'utf8'),
      );
    }
    spec.afterMigrate(db, { fresh, readOnly });
    if (!readOnly) db.exec('COMMIT');
  } catch (error) {
    if (!readOnly) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Not begun, or already over.
      }
    }
    throw error;
  }
}

export interface OpenPostgresStoreOptions extends Omit<OpenStoreOptions, 'path' | 'open'> {
  postgres: PostgresLocation;
}

/** Opens a tenant's (or a single-tenant server's) store in its Postgres schema, making the schema when `postgres.create` says so. */
export function openPostgresStore(options: OpenPostgresStoreOptions): Store {
  const { postgres } = options;
  const readOnly = options.readOnly === true;
  const now = options.now ?? (() => new Date());
  const db = new PgDb({
    url: postgres.url,
    schema: postgres.schema,
    poolMax: postgres.poolMax ?? DEFAULT_POOL_MAX,
  });
  try {
    prepareSchema(
      db,
      {
        marker: MARKER_STORE,
        what: 'The Postgres store',
        migrations: PG_STORE_MIGRATIONS,
        version: PG_STORE_SCHEMA_VERSION,
        required: (current) => [
          ...SHARED_WITH_POSTGRES.tables,
          ...SHARED_WITH_POSTGRES.tablesSince
            .filter((since) => since.version <= current)
            .map((since) => since.table),
        ],
        mayMake: true,
        absent: 'The store has not been made yet: it is made when the server first starts.',
        afterMigrate: (tx, { readOnly: reading }) => {
          const at = now().toISOString();
          if (!reading) {
            // Proof that it can be written, found out now and not when an admin first presses Save.
            tx.prepare(
              "INSERT INTO meta (name, value) VALUES ('opened', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
            ).run(Buffer.from(at, 'utf8'));
          }
          if (options.key) {
            const row = tx.prepare("SELECT value FROM meta WHERE name = 'key-check'").get();
            if (row === undefined) {
              if (!reading) {
                tx.prepare("INSERT INTO meta (name, value) VALUES ('key-check', ?)").run(
                  seal(options.key, 'meta:key-check', SHARED_WITH_POSTGRES.keyCheck),
                );
              }
            } else if (
              !(row.value instanceof Uint8Array) ||
              open(options.key, 'meta:key-check', row.value) !== SHARED_WITH_POSTGRES.keyCheck
            ) {
              throw new StoreError(
                'wrong-key',
                'The key is not the one this store was made with. Nothing has been changed: set the key the store was made with. Without it the secrets in the store cannot be read by anyone.',
              );
            }
          }
        },
      },
      postgres.create !== false,
      readOnly,
      now,
    );
    return new SqliteStore(db, { ...options, path: 'postgres' });
  } catch (error) {
    try {
      db.close();
    } catch {
      // Nothing was open.
    }
    throw error;
  }
}

export interface OpenPostgresPlatformStoreOptions extends Omit<PlatformStoreOptions, 'path'> {
  postgres: PostgresLocation;
}

/** Opens the platform store in its Postgres schema, making it when a key is given. */
export function openPostgresPlatformStore(options: OpenPostgresPlatformStoreOptions): PlatformStore {
  const { postgres } = options;
  const now = options.now ?? (() => new Date());
  const db = new PgDb({
    url: postgres.url,
    schema: postgres.schema,
    poolMax: postgres.poolMax ?? DEFAULT_POOL_MAX,
  });
  try {
    prepareSchema(
      db,
      {
        marker: MARKER_PLATFORM,
        what: 'The Postgres platform store',
        migrations: PG_PLATFORM_MIGRATIONS,
        version: PG_PLATFORM_SCHEMA_VERSION,
        required: () => ['meta', 'tenants', 'hosts'],
        // As with a file: only a key may begin one.
        mayMake: options.key !== null,
        absent: 'The platform store has not been made yet: "tenants import" makes it.',
        afterMigrate: (tx) => {
          const key = options.key;
          if (key === null) return;
          const row = tx.prepare("SELECT value FROM meta WHERE name = 'key_check'").get();
          if (!row) {
            tx.prepare("INSERT INTO meta (name, value) VALUES ('key_check', ?)").run(
              seal(
                key,
                PLATFORM_SHARED_WITH_POSTGRES.keyCheckName,
                PLATFORM_SHARED_WITH_POSTGRES.keyCheckValue,
              ),
            );
          } else if (
            open(key, PLATFORM_SHARED_WITH_POSTGRES.keyCheckName, row.value as Uint8Array) !==
            PLATFORM_SHARED_WITH_POSTGRES.keyCheckValue
          ) {
            throw new StoreError(
              'wrong-key',
              'The platform key is not the one this platform store was made with.',
            );
          }
        },
      },
      postgres.create !== false,
      false,
      now,
    );
    return new SqlitePlatformStore(db, options.key, now, new SqlLeases(db));
  } catch (error) {
    try {
      db.close();
    } catch {
      // Nothing was open.
    }
    throw error;
  }
}
