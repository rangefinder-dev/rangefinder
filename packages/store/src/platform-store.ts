import { chmodSync, closeSync, lstatSync, openSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Db } from './db.js';
import { type Leases, MemoryLeases } from './lease.js';
import { open, seal } from './seal.js';
import { StoreError } from './store.js';

/**
 * The platform store: one SQLite file, apart from every tenant's own store, holding the list of
 * tenants a deployment serves (id, name, status, host names, the tenant's config as text) and each
 * tenant's data key, sealed under the platform key. It holds nothing of any tenant's work, and no
 * secret in the clear: a tenant's secrets are in that tenant's own store, which only its data key opens.
 */

/** "RFPL", so that this file is told from a tenant's store (which is "RFND") before anything in it is believed. */
const APPLICATION_ID = 0x5246504c;
export const PLATFORM_SCHEMA_VERSION = 8;
const BUSY_TIMEOUT_MS = 3000;
const KEY_CHECK_NAME = 'platform:key-check';
const KEY_CHECK_VALUE = 'rangefinder-platform';
const DATA_KEY_BYTES = 32;
/** More than any deployment has; a file that says otherwise is not read without end. */
const MAX_TENANTS = 10_000;

const MIGRATIONS: readonly { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE meta (name TEXT PRIMARY KEY, value BLOB NOT NULL);
      CREATE TABLE tenants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'suspended')),
        config TEXT NOT NULL,
        pass_env TEXT NOT NULL,
        store_path TEXT UNIQUE,
        legacy_until INTEGER,
        sealed_key BLOB,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE hosts (host TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id));
    `,
  },
  {
    // A tenant deleted from the platform page is kept (suspended, with its hosts and key) until it is purged.
    version: 2,
    sql: 'ALTER TABLE tenants ADD COLUMN deleted_at TEXT;',
  },
  {
    // Self-service sign-up: who asked for a tenant, whether it still waits for approval (while it does
    // its stored status stays "suspended", so nothing that only looks at status serves it), and which
    // invitation codes were used (by hash: a code itself is never kept).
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
    // The configs a tenant's own admins replaced from the app, so that a save can be taken back.
    // A config holds names of secrets and never a secret. Only the last few are kept.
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
  {
    // A tenant's data key while it is being changed: the new key, sealed under the platform key like
    // the current one, kept beside it until the tenant's own store has been sealed under it. Null
    // when no rotation is under way.
    version: 5,
    sql: 'ALTER TABLE tenants ADD COLUMN pending_key BLOB;',
  },
  {
    // How much of each budget window a tenant has used (outbound calls an hour, model calls a day),
    // so that a restart does not give every tenant a fresh budget. Counts and times only; `name` is
    // the budget ("outbound", "models") and `key` the tenant id. A row is dropped when its window ends.
    version: 6,
    sql: `
      CREATE TABLE budget_counters (
        name TEXT NOT NULL,
        key TEXT NOT NULL,
        window_start INTEGER NOT NULL,
        used INTEGER NOT NULL,
        PRIMARY KEY (name, key)
      );
    `,
  },
  {
    // The limits a platform admin set for one tenant, as JSON text (numbers only). A tenant with no
    // row has the platform's own limits.
    version: 7,
    sql: `
      CREATE TABLE tenant_limits (
        tenant_id TEXT PRIMARY KEY,
        limits TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    // Where telemetry goes and what came of sending it (docs/design/telemetry.md): one row per
    // exporter, "platform" or a tenant's id. The endpoint is the HOST only, never a path, a query or
    // a header; the counters are cumulative across restarts; the last status is one fixed word.
    version: 8,
    sql: `
      CREATE TABLE telemetry_exporters (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        endpoint_host TEXT NOT NULL,
        sampling REAL NOT NULL,
        signals TEXT NOT NULL,
        set_by TEXT NOT NULL,
        set_at TEXT NOT NULL,
        suspended INTEGER NOT NULL DEFAULT 0,
        suspended_by TEXT,
        suspended_at TEXT,
        sent INTEGER NOT NULL DEFAULT 0,
        dropped INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        attributes_dropped INTEGER NOT NULL DEFAULT 0,
        last_status TEXT NOT NULL DEFAULT 'not-sent',
        last_at TEXT
      );
    `,
  },
];

/** How many replaced configs are kept for a tenant, newest first out. */
export const CONFIG_VERSIONS_KEPT = 5;

/** A tenant as the platform store keeps it. `config` is the tenant's config as JSON text: the store does not read it. */
export interface TenantRecord {
  id: string;
  name: string;
  /** "pending": made by self-service sign-up and not yet approved; it answers nothing until it is. */
  status: 'active' | 'suspended' | 'pending';
  hosts: string[];
  config: string;
  /** Who asked for it through sign-up (lower case address), or null for a tenant a platform admin made. */
  createdBy: string | null;
  /** When it began to wait for approval (ISO 8601), or null when it is not waiting. */
  pendingSince: string | null;
  /** Names (never values) of platform environment variables this tenant may read. */
  passEnv: string[];
  /** The tenant's own store file, kept here so that two tenants can be refused one file. */
  storePath: string | null;
  /** Until when the old, pre-tenant session cookie is still accepted (milliseconds since the epoch), or null. */
  legacySessionsUntil: number | null;
  /** Whether a sealed data key is held. */
  hasDataKey: boolean;
  /** Whether a change of the data key was begun and not finished (a new key is held beside the current one). */
  rotationPending: boolean;
  /** When it was deleted (ISO 8601), or null. A deleted tenant is suspended and kept until it is purged. */
  deletedAt: string | null;
  /** Counts up with every change, so that a runtime built from an older one is known to be stale. */
  version: number;
  /** When the record was made (ISO 8601). A tenant purged and made again under the same id has another one. */
  createdAt: string;
}

export interface NewTenantRecord {
  id: string;
  name: string;
  hosts: readonly string[];
  config: string;
  passEnv: readonly string[];
  storePath: string | null;
  legacySessionsUntil: number | null;
  /** Made by self-service sign-up: who asked (lower case address). */
  createdBy?: string | null;
  /** Made by sign-up and held for a platform admin to approve. */
  pending?: boolean;
  /** The hash of the invitation code used, kept so that a single-use code cannot be used twice. */
  inviteHash?: string;
}

/** A tenant may not share an id, a host name or a store file with another. Says which, in plain words. */
export class PlatformConflictError extends Error {
  readonly what: 'id' | 'host' | 'store-path' | 'invite';
  constructor(what: 'id' | 'host' | 'store-path' | 'invite', message: string) {
    super(message);
    this.name = 'PlatformConflictError';
    this.what = what;
  }
}

/** What can change about a tenant after it was made. Left out: unchanged. */
export interface TenantPatch {
  name?: string;
  hosts?: readonly string[];
  config?: string;
  passEnv?: readonly string[];
}

/** A config that a save replaced: when, by whom, and which sections of it changed. The text is read apart. */
export interface ConfigVersionSummary {
  /** Counts up for the tenant; the newest is the highest. */
  seq: number;
  /** When the config was replaced (ISO 8601). */
  at: string;
  by: { name: string; email: string };
  /** The names of the sections the replacing save changed. */
  sections: string[];
}

export interface ReplaceConfigRequest {
  config: string;
  passEnv: readonly string[];
  /** The record's `version` the caller read: a save over a newer one is refused, so that two admins do not overwrite each other. */
  expectedVersion: number;
  by: { name: string; email: string };
  sections: readonly string[];
}

export interface PlatformStoreOptions {
  path: string;
  /** The platform key (32 bytes). Left out, the store can be read and tenants suspended or resumed, but nothing sealed is touched. */
  key: Buffer | null;
  now?: () => Date;
}

export interface PlatformStore {
  list(): TenantRecord[];
  get(id: string): TenantRecord | null;
  byHost(host: string): TenantRecord | null;
  /** Adds a tenant. With a data key, it is sealed under the platform key and kept beside the record. */
  insert(record: NewTenantRecord, dataKey: Buffer | null): TenantRecord;
  setStatus(id: string, status: 'active' | 'suspended'): TenantRecord | null;
  /** Changes a tenant's name, hosts, config or passEnv in one step. Null when there is no such tenant; refuses a host another tenant has. */
  update(id: string, patch: TenantPatch): TenantRecord | null;
  /** Approves a tenant made by sign-up that waits: it becomes active. Null when there is no such tenant, or it is not waiting. */
  approve(id: string): TenantRecord | null;
  /** Removes a tenant made by sign-up that still waits (it never ran, so nothing of it exists). False when it is not waiting. */
  discardPending(id: string): boolean;
  /** Whether an invitation code (by hash) was used. */
  inviteUsed(hash: string): boolean;
  /**
   * Replaces a tenant's config (and the names it may be passed) for a save made by the tenant's own
   * admin, keeping the config it replaces among the last `CONFIG_VERSIONS_KEPT`, in one step. Null
   * when there is no such tenant, or it is deleted; "stale" when the record has changed since
   * `expectedVersion`. Touches nothing else of the record: not its name, hosts, status or key.
   */
  replaceConfig(id: string, request: ReplaceConfigRequest): TenantRecord | null | 'stale';
  /** The configs a tenant's saves replaced, newest first. No config text. */
  configVersions(id: string): ConfigVersionSummary[];
  /** One replaced config, by its `seq`, with the names it was passed. Null when it is gone. */
  configVersion(id: string, seq: number): { config: string; passEnv: string[] } | null;
  /** Deletes a tenant in the first, kept way: it is suspended and marked, with its hosts and key. Restoring clears the mark and leaves it suspended. */
  setDeleted(id: string, deleted: boolean): TenantRecord | null;
  /** Removes a tenant that was deleted: its record, its hosts and its sealed key (so its store file can no longer be opened). False when it was not deleted first. */
  purge(id: string): boolean;
  /** The tenant's data key, opened with the platform key. Null when the tenant has none. */
  dataKeyOf(id: string): Buffer | null;
  /** The new data key of a rotation that was begun and not finished, opened with the platform key. Null when there is none. */
  pendingDataKeyOf(id: string): Buffer | null;
  /**
   * Phase one of changing a tenant's data key: keeps `candidate`, sealed under the platform key, as
   * the tenant's pending key, in one transaction. When a pending key is already held (an earlier
   * rotation did not finish) it is kept and returned and `candidate` is ignored, so a re-run goes on
   * with the key the tenant's store may already have been sealed under. Throws when the tenant has no
   * data key. The current key is not changed.
   */
  beginDataKeyRotation(id: string, candidate: Buffer): Buffer;
  /**
   * Phase two: the pending key becomes the current one and the pending key is cleared, in one
   * transaction, with the record's version raised so that a runtime built from the old key is
   * built again. False when there is no pending key.
   */
  promoteDataKey(id: string): boolean;
  /**
   * Seals every tenant's data key again under `newKey`, in one transaction: all of them change or
   * none do. The key the store was opened with must be the current one. Each re-sealed key is read
   * back from the file and opened with the new key, and must be the same key as before, before the
   * transaction is allowed to commit. With `dryRun` all of that is done and then rolled back, so
   * nothing is changed. No tenant's own store is read or written. After a real rotation this
   * store object uses the new key.
   */
  rotateKey(newKey: Buffer, options?: { dryRun?: boolean }): KeyRotation;
  /**
   * Replaces the saved use of one budget (`name`) with `rows`, in one transaction: a key not in
   * `rows` is forgotten. At most `MAX_BUDGET_ROWS` rows are kept (the newest windows).
   */
  saveBudgetCounters(name: string, rows: readonly BudgetCounterRow[]): void;
  /** What `saveBudgetCounters` last saved for `name`. */
  loadBudgetCounters(name: string): BudgetCounterRow[];
  /** The limits set for each tenant, as the JSON text that was saved. The store does not read them. */
  allTenantLimits(): { tenantId: string; limits: string }[];
  /** Saves (or, with null, takes away) the limits of one tenant. False when there is no such tenant. */
  setTenantLimits(id: string, limits: string | null): boolean;
  /** Every exporter the store knows (the platform's, and each tenant's), by id. */
  telemetryExporters(): TelemetryExporterRecord[];
  /**
   * Records how an exporter is set: its host (never a path or a header), kind, whether it is on,
   * its sampling, which signals, and who set it and when. The counters and a platform admin's
   * suspension are kept as they were. A tenant's row needs the tenant to exist.
   */
  setTelemetryExporter(setting: TelemetryExporterSetting): boolean;
  /** Forgets an exporter (a tenant took theirs away). */
  removeTelemetryExporter(id: string): boolean;
  /** Adds what an exporter sent, dropped and failed since it was last recorded, and sets what the last send came to. */
  addTelemetryCounters(id: string, delta: TelemetryCounterDelta): boolean;
  /** The platform admin's kill switch for one exporter: while suspended it sends nothing. */
  suspendTelemetryExporter(id: string, suspended: boolean, by: string): boolean;
  /**
   * Names that one process holds at a time. In a file store they are this process's own (a file has
   * one process); in the Postgres store they are shared by every process on it.
   */
  readonly leases: Leases;
  close(): void;
}

/** The words a send can come to, as the exporter records them. */
export const TELEMETRY_STATUS_WORDS = [
  'ok',
  'partial',
  'rejected',
  'server-error',
  'unreachable',
  'timeout',
  'refused',
  'not-sent',
] as const;
export type TelemetryStatusWord = (typeof TELEMETRY_STATUS_WORDS)[number];

export interface TelemetryExporterSetting {
  /** "platform", or a tenant's id. */
  id: string;
  kind: 'platform' | 'tenant';
  enabled: boolean;
  /** The collector's host (and port) and nothing else. */
  endpointHost: string;
  sampling: number;
  signals: { metrics: boolean; traces: boolean; logs: boolean };
  /** Who set it: an address, or "config file" for the platform's. */
  setBy: string;
  /** ISO 8601. */
  setAt: string;
}

export interface TelemetryExporterRecord extends TelemetryExporterSetting {
  suspended: boolean;
  suspendedBy: string | null;
  suspendedAt: string | null;
  sent: number;
  dropped: number;
  failed: number;
  attributesDropped: number;
  lastStatus: TelemetryStatusWord;
  lastAt: string | null;
}

export interface TelemetryCounterDelta {
  sent: number;
  dropped: number;
  failed: number;
  attributesDropped: number;
  lastStatus: TelemetryStatusWord;
  lastAt: string | null;
}

/** One key's use of a budget: when its window began (milliseconds since the epoch) and what it spent. */
export interface BudgetCounterRow {
  key: string;
  windowStart: number;
  used: number;
}
/** More than any deployment has tenants; a file that holds more is read no further. */
export const MAX_BUDGET_ROWS = 20_000;

/** What a rotation did (or, for a dry run, would do). Ids only: never a key. */
export interface KeyRotation {
  dryRun: boolean;
  /** Tenants whose data key was sealed again, in id order. */
  rotated: string[];
  /** Tenants that hold no data key, so there was nothing to seal. */
  withoutKey: string[];
}

function sqlite(): typeof import('node:sqlite') {
  const loaded = process.getBuiltinModule('node:sqlite');
  if (!loaded)
    throw new StoreError('unreadable', 'This version of Node has no node:sqlite, which the store needs.');
  return loaded;
}

const sealedAs = (id: string): string => `tenant:${id}:data-key`;
const pendingSealedAs = (id: string): string => `tenant:${id}:pending-data-key`;

/** Opens the platform store, making it when it is not there and a key is given. */
export function openPlatformStore(options: PlatformStoreOptions): PlatformStore {
  const { path } = options;
  if (!isAbsolute(path) || /[\u0000-\u001f]/.test(path)) {
    throw new StoreError('unreadable', 'The platform store path must be an absolute path to a file.');
  }
  let exists = false;
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      throw new StoreError(
        'unreadable',
        `The platform store path ${path} is a symbolic link. It holds sealed keys and is opened only at a path that is the file itself.`,
      );
    }
    if (!stat.isFile()) throw new StoreError('unreadable', `The platform store path ${path} is not a file.`);
    exists = true;
  } catch (error) {
    if (error instanceof StoreError) throw error;
    const code = (error as { code?: string } | null)?.code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      throw new StoreError('unreadable', `The platform store file ${path} cannot be looked at.`);
    }
  }
  if (!exists) {
    if (options.key === null) {
      throw new StoreError('absent', 'The platform store has not been made yet: "tenants import" makes it.');
    }
    try {
      closeSync(openSync(path, 'wx', 0o600));
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== 'EEXIST') {
        throw new StoreError(
          'unreadable',
          `The platform store file ${path} cannot be made: its directory must exist and be writable.`,
        );
      }
    }
  }
  let db: DatabaseSync | null = null;
  try {
    db = new (sqlite().DatabaseSync)(path);
    try {
      chmodSync(path, 0o600);
    } catch {
      // Not ours to change (a mounted volume); the open succeeded, which is what matters.
    }
    prepare(db, options.key);
    return new SqlitePlatformStore(db, options.key, options.now ?? (() => new Date()));
  } catch (error) {
    try {
      db?.close();
    } catch {
      // Nothing was open.
    }
    if (error instanceof StoreError) throw error;
    const code = (error as { errcode?: unknown } | null)?.errcode;
    const primary = typeof code === 'number' ? code & 0xff : -1;
    if (primary === 5 || primary === 6)
      throw new StoreError('busy', 'The platform store was busy for too long. Try again.');
    if (primary === 11 || primary === 26) {
      throw new StoreError(
        'damaged',
        'The platform store file is not a database, or is damaged: restore it from a backup.',
      );
    }
    throw new StoreError('unreadable', 'The platform store could not be used.');
  }
}

function prepare(db: DatabaseSync, key: Buffer | null): void {
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  db.exec('PRAGMA secure_delete = ON');
  db.exec('PRAGMA trusted_schema = OFF');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('BEGIN IMMEDIATE');
  try {
    const applicationId = Number(db.prepare('PRAGMA application_id').get()?.application_id ?? 0);
    const tables = Number(
      db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get()?.n ?? 0,
    );
    const fresh = applicationId === 0 && tables === 0;
    if (!fresh && applicationId !== APPLICATION_ID) {
      throw new StoreError(
        'not-a-store',
        'The platform store file is a database that this part of Rangefinder did not make (a tenant store is not a platform store). It has not been changed.',
      );
    }
    if (fresh && key === null) {
      // A file with nothing in it is a store not yet made: only a key may begin one, as for a path with no file.
      throw new StoreError('absent', 'The platform store has not been made yet: "tenants import" makes it.');
    }
    if (fresh) {
      db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
      db.exec('CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    }
    const high = fresh ? 0 : Number(db.prepare('SELECT MAX(version) AS v FROM migrations').get()?.v ?? 0);
    if (high > PLATFORM_SCHEMA_VERSION) {
      throw new StoreError(
        'newer',
        `The platform store was written by a newer version of Rangefinder (its schema is version ${high}; this one knows up to ${PLATFORM_SCHEMA_VERSION}). It has not been changed.`,
      );
    }
    for (const migration of MIGRATIONS) {
      if (migration.version <= high) continue;
      db.exec(migration.sql);
      db.prepare('INSERT INTO migrations (version, applied_at) VALUES (?, ?)').run(
        migration.version,
        new Date().toISOString(),
      );
    }
    if (key !== null) {
      const row = db.prepare("SELECT value FROM meta WHERE name = 'key_check'").get();
      if (!row) {
        db.prepare("INSERT INTO meta (name, value) VALUES ('key_check', ?)").run(
          seal(key, KEY_CHECK_NAME, KEY_CHECK_VALUE),
        );
      } else if (open(key, KEY_CHECK_NAME, row.value as Uint8Array) !== KEY_CHECK_VALUE) {
        throw new StoreError(
          'wrong-key',
          'The platform key is not the one this platform store was made with.',
        );
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Already ended.
    }
    throw error;
  }
}

type Row = Record<string, unknown>;

/** The names a tenant may be passed, as kept. A value that is not a list of names says the record is damaged, in words and without the value. */
function passEnvOf(id: string, stored: unknown): string[] {
  try {
    const value: unknown = JSON.parse(String(stored));
    if (Array.isArray(value) && value.every((one) => typeof one === 'string')) return value as string[];
  } catch {
    // Said below.
  }
  throw new StoreError(
    'damaged',
    `The platform store's record of the tenant "${id}" is damaged (its list of passed variables cannot be read): restore the store from a backup.`,
  );
}

export class SqlitePlatformStore implements PlatformStore {
  #db: Db | null;
  #key: Buffer | null;
  readonly #now: () => Date;

  readonly leases: Leases;

  constructor(db: Db, key: Buffer | null, now: () => Date, leases: Leases = new MemoryLeases()) {
    this.leases = leases;
    this.#db = db;
    this.#key = key;
    this.#now = now;
  }

  #open(): Db {
    if (!this.#db) throw new StoreError('unreadable', 'The platform store has been closed.');
    return this.#db;
  }

  #record(row: Row, db: Db): TenantRecord {
    const id = String(row.id);
    const hosts = db
      .prepare('SELECT host FROM hosts WHERE tenant_id = ? ORDER BY host')
      .all(id)
      .map((one) => String(one.host));
    return {
      id,
      name: String(row.name),
      status:
        row.pending_since !== null && row.pending_since !== undefined
          ? 'pending'
          : row.status === 'suspended'
            ? 'suspended'
            : 'active',
      hosts,
      config: String(row.config),
      createdBy: row.created_by === null || row.created_by === undefined ? null : String(row.created_by),
      pendingSince:
        row.pending_since === null || row.pending_since === undefined ? null : String(row.pending_since),
      passEnv: passEnvOf(id, row.pass_env),
      storePath: row.store_path === null ? null : String(row.store_path),
      legacySessionsUntil: row.legacy_until === null ? null : Number(row.legacy_until),
      hasDataKey: row.sealed_key !== null,
      rotationPending: row.pending_key !== null && row.pending_key !== undefined,
      deletedAt: row.deleted_at === null || row.deleted_at === undefined ? null : String(row.deleted_at),
      version: Number(row.version),
      createdAt: String(row.created_at),
    };
  }

  list(): TenantRecord[] {
    const db = this.#open();
    return db
      .prepare('SELECT * FROM tenants ORDER BY id LIMIT ?')
      .all(MAX_TENANTS)
      .map((row) => this.#record(row, db));
  }

  get(id: string): TenantRecord | null {
    const db = this.#open();
    const row = db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
    return row ? this.#record(row, db) : null;
  }

  byHost(host: string): TenantRecord | null {
    const db = this.#open();
    const row = db
      .prepare('SELECT t.* FROM tenants t JOIN hosts h ON h.tenant_id = t.id WHERE h.host = ?')
      .get(host.toLowerCase());
    return row ? this.#record(row, db) : null;
  }

  insert(record: NewTenantRecord, dataKey: Buffer | null): TenantRecord {
    const db = this.#open();
    if (dataKey !== null) {
      if (this.#key === null)
        throw new StoreError('unreadable', 'The platform key is needed to seal a tenant key.');
      if (dataKey.length !== DATA_KEY_BYTES)
        throw new StoreError('unreadable', 'A tenant key must be 32 bytes.');
    }
    const hosts = record.hosts.map((host) => host.toLowerCase());
    const at = this.#now().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (db.prepare('SELECT 1 AS one FROM tenants WHERE id = ?').get(record.id)) {
        throw new PlatformConflictError('id', `There is already a tenant "${record.id}".`);
      }
      for (const host of hosts) {
        const owner = db.prepare('SELECT tenant_id FROM hosts WHERE host = ?').get(host);
        if (owner) {
          throw new PlatformConflictError(
            'host',
            `The host ${host} already belongs to the tenant "${String(owner.tenant_id)}".`,
          );
        }
      }
      if (record.storePath !== null) {
        const owner = db.prepare('SELECT id FROM tenants WHERE store_path = ?').get(record.storePath);
        if (owner) {
          throw new PlatformConflictError(
            'store-path',
            `The tenant "${String(owner.id)}" already uses that store file; two tenants must not share one.`,
          );
        }
      }
      const sealed =
        dataKey !== null && this.#key !== null
          ? seal(this.#key, sealedAs(record.id), dataKey.toString('base64'))
          : null;
      if (record.inviteHash !== undefined) {
        if (db.prepare('SELECT 1 AS one FROM used_invites WHERE code_hash = ?').get(record.inviteHash)) {
          throw new PlatformConflictError('invite', 'That invitation code was already used.');
        }
        db.prepare('INSERT INTO used_invites (code_hash, tenant_id, used_at) VALUES (?, ?, ?)').run(
          record.inviteHash,
          record.id,
          at,
        );
      }
      db.prepare(
        'INSERT INTO tenants (id, name, status, config, pass_env, store_path, legacy_until, sealed_key, version, created_at, updated_at, created_by, pending_since) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)',
      ).run(
        record.id,
        record.name,
        record.pending === true ? 'suspended' : 'active',
        record.config,
        JSON.stringify(record.passEnv),
        record.storePath,
        record.legacySessionsUntil,
        sealed,
        at,
        at,
        record.createdBy ?? null,
        record.pending === true ? at : null,
      );
      for (const host of hosts)
        db.prepare('INSERT INTO hosts (host, tenant_id) VALUES (?, ?)').run(host, record.id);
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already ended.
      }
      throw error;
    }
    const made = this.get(record.id);
    if (!made) throw new StoreError('unreadable', 'The tenant was not kept.');
    return made;
  }

  setStatus(id: string, status: 'active' | 'suspended'): TenantRecord | null {
    const db = this.#open();
    // A tenant that waits for approval is approved (or rejected), never resumed.
    db.prepare(
      'UPDATE tenants SET status = ?, version = version + 1, updated_at = ? WHERE id = ? AND status <> ? AND deleted_at IS NULL AND pending_since IS NULL',
    ).run(status, this.#now().toISOString(), id, status);
    return this.get(id);
  }

  approve(id: string): TenantRecord | null {
    const db = this.#open();
    const changed = db
      .prepare(
        "UPDATE tenants SET status = 'active', pending_since = NULL, version = version + 1, updated_at = ? WHERE id = ? AND pending_since IS NOT NULL AND deleted_at IS NULL",
      )
      .run(this.#now().toISOString(), id).changes;
    return Number(changed) > 0 ? this.get(id) : null;
  }

  discardPending(id: string): boolean {
    const db = this.#open();
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT pending_since FROM tenants WHERE id = ?').get(id);
      if (!row || row.pending_since === null) {
        db.exec('ROLLBACK');
        return false;
      }
      db.prepare('DELETE FROM hosts WHERE tenant_id = ?').run(id);
      db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
      db.exec('COMMIT');
      return true;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already ended.
      }
      throw error;
    }
  }

  inviteUsed(hash: string): boolean {
    return Boolean(this.#open().prepare('SELECT 1 AS one FROM used_invites WHERE code_hash = ?').get(hash));
  }

  update(id: string, patch: TenantPatch): TenantRecord | null {
    const db = this.#open();
    const hosts = patch.hosts?.map((host) => host.toLowerCase());
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!db.prepare('SELECT 1 AS one FROM tenants WHERE id = ?').get(id)) {
        db.exec('ROLLBACK');
        return null;
      }
      if (hosts) {
        for (const host of hosts) {
          const owner = db.prepare('SELECT tenant_id FROM hosts WHERE host = ?').get(host);
          if (owner && String(owner.tenant_id) !== id) {
            throw new PlatformConflictError(
              'host',
              `The host ${host} already belongs to the tenant "${String(owner.tenant_id)}".`,
            );
          }
        }
        db.prepare('DELETE FROM hosts WHERE tenant_id = ?').run(id);
        for (const host of hosts)
          db.prepare('INSERT INTO hosts (host, tenant_id) VALUES (?, ?)').run(host, id);
      }
      db.prepare(
        'UPDATE tenants SET name = COALESCE(?, name), config = COALESCE(?, config), pass_env = COALESCE(?, pass_env), version = version + 1, updated_at = ? WHERE id = ?',
      ).run(
        patch.name ?? null,
        patch.config ?? null,
        patch.passEnv ? JSON.stringify(patch.passEnv) : null,
        this.#now().toISOString(),
        id,
      );
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already ended.
      }
      throw error;
    }
    return this.get(id);
  }

  replaceConfig(id: string, request: ReplaceConfigRequest): TenantRecord | null | 'stale' {
    const db = this.#open();
    const at = this.#now().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
      if (!row || (row.deleted_at !== null && row.deleted_at !== undefined)) {
        db.exec('ROLLBACK');
        return null;
      }
      if (Number(row.version) !== request.expectedVersion) {
        db.exec('ROLLBACK');
        return 'stale';
      }
      const last = db.prepare('SELECT MAX(seq) AS s FROM config_versions WHERE tenant_id = ?').get(id);
      const seq = Number(last?.s ?? 0) + 1;
      db.prepare(
        'INSERT INTO config_versions (tenant_id, seq, config, pass_env, by_name, by_email, at, sections) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        id,
        seq,
        String(row.config),
        String(row.pass_env),
        request.by.name,
        request.by.email,
        at,
        JSON.stringify(request.sections),
      );
      db.prepare('DELETE FROM config_versions WHERE tenant_id = ? AND seq <= ?').run(
        id,
        seq - CONFIG_VERSIONS_KEPT,
      );
      db.prepare(
        'UPDATE tenants SET config = ?, pass_env = ?, version = version + 1, updated_at = ? WHERE id = ?',
      ).run(request.config, JSON.stringify(request.passEnv), at, id);
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already ended.
      }
      throw error;
    }
    return this.get(id);
  }

  configVersions(id: string): ConfigVersionSummary[] {
    const db = this.#open();
    return db
      .prepare(
        'SELECT seq, at, by_name, by_email, sections FROM config_versions WHERE tenant_id = ? ORDER BY seq DESC LIMIT ?',
      )
      .all(id, CONFIG_VERSIONS_KEPT)
      .map((row) => ({
        seq: Number(row.seq),
        at: String(row.at),
        by: { name: String(row.by_name), email: String(row.by_email) },
        sections: JSON.parse(String(row.sections)) as string[],
      }));
  }

  configVersion(id: string, seq: number): { config: string; passEnv: string[] } | null {
    const db = this.#open();
    const row = db
      .prepare('SELECT config, pass_env FROM config_versions WHERE tenant_id = ? AND seq = ?')
      .get(id, seq);
    return row ? { config: String(row.config), passEnv: JSON.parse(String(row.pass_env)) as string[] } : null;
  }

  setDeleted(id: string, deleted: boolean): TenantRecord | null {
    const db = this.#open();
    const at = this.#now().toISOString();
    if (deleted) {
      db.prepare(
        "UPDATE tenants SET status = 'suspended', deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
      ).run(at, at, id);
    } else {
      db.prepare(
        'UPDATE tenants SET deleted_at = NULL, version = version + 1, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL',
      ).run(at, id);
    }
    return this.get(id);
  }

  purge(id: string): boolean {
    const db = this.#open();
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT deleted_at FROM tenants WHERE id = ?').get(id);
      if (!row || row.deleted_at === null) {
        db.exec('ROLLBACK');
        return false;
      }
      db.prepare('DELETE FROM hosts WHERE tenant_id = ?').run(id);
      db.prepare('DELETE FROM config_versions WHERE tenant_id = ?').run(id);
      db.prepare('DELETE FROM budget_counters WHERE key = ?').run(id);
      db.prepare('DELETE FROM tenant_limits WHERE tenant_id = ?').run(id);
      db.prepare("DELETE FROM telemetry_exporters WHERE id = ? AND kind = 'tenant'").run(id);
      db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
      db.exec('COMMIT');
      return true;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already ended.
      }
      throw error;
    }
  }

  dataKeyOf(id: string): Buffer | null {
    const db = this.#open();
    const row = db.prepare('SELECT sealed_key FROM tenants WHERE id = ?').get(id);
    if (!row || row.sealed_key === null) return null;
    if (this.#key === null)
      throw new StoreError('unreadable', 'The platform key is needed to open a tenant key.');
    const text = open(this.#key, sealedAs(id), row.sealed_key as Uint8Array);
    const key = text === null ? null : Buffer.from(text, 'base64');
    if (key === null || key.length !== DATA_KEY_BYTES) {
      throw new StoreError(
        'wrong-key',
        `The key of the tenant "${id}" could not be opened with the platform key.`,
      );
    }
    return key;
  }

  pendingDataKeyOf(id: string): Buffer | null {
    const db = this.#open();
    const row = db.prepare('SELECT pending_key FROM tenants WHERE id = ?').get(id);
    if (!row || row.pending_key === null || row.pending_key === undefined) return null;
    if (this.#key === null)
      throw new StoreError('unreadable', 'The platform key is needed to open a tenant key.');
    const text = open(this.#key, pendingSealedAs(id), row.pending_key as Uint8Array);
    const key = text === null ? null : Buffer.from(text, 'base64');
    if (key === null || key.length !== DATA_KEY_BYTES) {
      throw new StoreError(
        'wrong-key',
        `The new key of the tenant "${id}", held while its key is being changed, could not be opened with the platform key.`,
      );
    }
    return key;
  }

  beginDataKeyRotation(id: string, candidate: Buffer): Buffer {
    const db = this.#open();
    const platformKey = this.#key;
    if (platformKey === null)
      throw new StoreError('unreadable', 'The platform key is needed to change a tenant key.');
    if (candidate.length !== DATA_KEY_BYTES)
      throw new StoreError('unreadable', 'A tenant data key must be 32 bytes.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT sealed_key, pending_key FROM tenants WHERE id = ?').get(id);
      if (!row || row.sealed_key === null) {
        throw new StoreError('unreadable', `The tenant "${id}" holds no data key to change.`);
      }
      // Both must open under the platform key: a row that does not is a damaged store, said before anything is written.
      const current = open(platformKey, sealedAs(id), row.sealed_key as Uint8Array);
      if (current === null || Buffer.from(current, 'base64').length !== DATA_KEY_BYTES) {
        throw new StoreError(
          'wrong-key',
          `The key of the tenant "${id}" could not be opened with the platform key.`,
        );
      }
      let kept: Buffer;
      if (row.pending_key !== null && row.pending_key !== undefined) {
        const text = open(platformKey, pendingSealedAs(id), row.pending_key as Uint8Array);
        const held = text === null ? null : Buffer.from(text, 'base64');
        if (held === null || held.length !== DATA_KEY_BYTES) {
          throw new StoreError(
            'wrong-key',
            `The new key of the tenant "${id}", held while its key is being changed, could not be opened with the platform key.`,
          );
        }
        kept = held;
      } else {
        const text = candidate.toString('base64');
        if (text === current) {
          throw new StoreError('unreadable', 'The new data key is the same as the current one.');
        }
        db.prepare('UPDATE tenants SET pending_key = ? WHERE id = ?').run(
          seal(platformKey, pendingSealedAs(id), text),
          id,
        );
        // Read back from the file, opened, and the same key: or no commit.
        const back = db.prepare('SELECT pending_key FROM tenants WHERE id = ?').get(id);
        const again = back ? open(platformKey, pendingSealedAs(id), back.pending_key as Uint8Array) : null;
        if (again !== text) {
          throw new StoreError('wrong-key', 'The new data key did not open after it was sealed.');
        }
        kept = Buffer.from(candidate);
      }
      db.exec('COMMIT');
      return kept;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already ended.
      }
      throw error;
    }
  }

  promoteDataKey(id: string): boolean {
    const db = this.#open();
    const platformKey = this.#key;
    if (platformKey === null)
      throw new StoreError('unreadable', 'The platform key is needed to change a tenant key.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT pending_key FROM tenants WHERE id = ?').get(id);
      if (!row || row.pending_key === null || row.pending_key === undefined) {
        db.exec('ROLLBACK');
        return false;
      }
      const text = open(platformKey, pendingSealedAs(id), row.pending_key as Uint8Array);
      if (text === null || Buffer.from(text, 'base64').length !== DATA_KEY_BYTES) {
        throw new StoreError(
          'wrong-key',
          `The new key of the tenant "${id}", held while its key is being changed, could not be opened with the platform key.`,
        );
      }
      db.prepare(
        'UPDATE tenants SET sealed_key = ?, pending_key = NULL, version = version + 1, updated_at = ? WHERE id = ?',
      ).run(seal(platformKey, sealedAs(id), text), this.#now().toISOString(), id);
      const back = db.prepare('SELECT sealed_key, pending_key FROM tenants WHERE id = ?').get(id);
      const again = back ? open(platformKey, sealedAs(id), back.sealed_key as Uint8Array) : null;
      if (again !== text || back?.pending_key !== null) {
        throw new StoreError('wrong-key', 'The new data key did not open after it was made current.');
      }
      db.exec('COMMIT');
      return true;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already ended.
      }
      throw error;
    }
  }

  rotateKey(newKey: Buffer, options: { dryRun?: boolean } = {}): KeyRotation {
    const db = this.#open();
    const oldKey = this.#key;
    if (oldKey === null)
      throw new StoreError('unreadable', 'The current platform key is needed to rotate it.');
    if (newKey.length !== DATA_KEY_BYTES)
      throw new StoreError('unreadable', 'The new platform key must be 32 bytes.');
    if (newKey.equals(oldKey))
      throw new StoreError('unreadable', 'The new platform key is the same as the current one.');
    const dryRun = options.dryRun === true;
    const rotated: string[] = [];
    const withoutKey: string[] = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      // The store is opened with a key that was checked, but the file may have been changed since.
      const check = db.prepare("SELECT value FROM meta WHERE name = 'key_check'").get();
      if (!check || open(oldKey, KEY_CHECK_NAME, check.value as Uint8Array) !== KEY_CHECK_VALUE) {
        throw new StoreError(
          'wrong-key',
          'The platform key is not the one this platform store was made with.',
        );
      }
      const rows = db
        .prepare('SELECT id, sealed_key, pending_key FROM tenants ORDER BY id LIMIT ?')
        .all(MAX_TENANTS);
      const keys = new Map<string, string>();
      const pendingKeys = new Map<string, string>();
      for (const row of rows) {
        const id = String(row.id);
        if (row.sealed_key === null) {
          withoutKey.push(id);
          continue;
        }
        const text = open(oldKey, sealedAs(id), row.sealed_key as Uint8Array);
        if (text === null || Buffer.from(text, 'base64').length !== DATA_KEY_BYTES) {
          throw new StoreError(
            'wrong-key',
            `The key of the tenant "${id}" could not be opened with the current platform key. Nothing was changed.`,
          );
        }
        keys.set(id, text);
        // A data key that is being changed has its new key here too: it moves with the rest, or it would be lost.
        if (row.pending_key !== null && row.pending_key !== undefined) {
          const waiting = open(oldKey, pendingSealedAs(id), row.pending_key as Uint8Array);
          if (waiting === null || Buffer.from(waiting, 'base64').length !== DATA_KEY_BYTES) {
            throw new StoreError(
              'wrong-key',
              `The new key of the tenant "${id}", held while its key is being changed, could not be opened with the current platform key. Nothing was changed.`,
            );
          }
          pendingKeys.set(id, waiting);
        }
      }
      for (const [id, text] of keys) {
        db.prepare('UPDATE tenants SET sealed_key = ? WHERE id = ?').run(
          seal(newKey, sealedAs(id), text),
          id,
        );
        const waiting = pendingKeys.get(id);
        if (waiting !== undefined) {
          db.prepare('UPDATE tenants SET pending_key = ? WHERE id = ?').run(
            seal(newKey, pendingSealedAs(id), waiting),
            id,
          );
        }
        rotated.push(id);
      }
      db.prepare("UPDATE meta SET value = ? WHERE name = 'key_check'").run(
        seal(newKey, KEY_CHECK_NAME, KEY_CHECK_VALUE),
      );
      // Read back from the file, and opened with the new key: the same key as before, or no commit.
      const after = db.prepare("SELECT value FROM meta WHERE name = 'key_check'").get();
      if (!after || open(newKey, KEY_CHECK_NAME, after.value as Uint8Array) !== KEY_CHECK_VALUE) {
        throw new StoreError(
          'wrong-key',
          'The new platform key did not open the check value. Nothing was changed.',
        );
      }
      for (const [id, text] of keys) {
        const row = db.prepare('SELECT sealed_key, pending_key FROM tenants WHERE id = ?').get(id);
        const back = row?.sealed_key ? open(newKey, sealedAs(id), row.sealed_key as Uint8Array) : null;
        const waiting = pendingKeys.get(id);
        const waitingBack =
          waiting === undefined
            ? undefined
            : row?.pending_key
              ? open(newKey, pendingSealedAs(id), row.pending_key as Uint8Array)
              : null;
        if (back !== text || waitingBack !== waiting) {
          throw new StoreError(
            'wrong-key',
            `The key of the tenant "${id}" did not open with the new platform key after it was sealed. Nothing was changed.`,
          );
        }
      }
      db.exec(dryRun ? 'ROLLBACK' : 'COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already ended.
      }
      throw error;
    }
    if (!dryRun) this.#key = newKey;
    return { dryRun, rotated, withoutKey };
  }

  saveBudgetCounters(name: string, rows: readonly BudgetCounterRow[]): void {
    const db = this.#open();
    const kept = [...rows].sort((a, b) => b.windowStart - a.windowStart).slice(0, MAX_BUDGET_ROWS);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM budget_counters WHERE name = ?').run(name);
      const insert = db.prepare(
        'INSERT INTO budget_counters (name, key, window_start, used) VALUES (?, ?, ?, ?)',
      );
      for (const row of kept) {
        if (!Number.isSafeInteger(row.windowStart) || !Number.isSafeInteger(row.used) || row.used < 0)
          continue;
        insert.run(name, row.key, row.windowStart, row.used);
      }
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Already ended.
      }
      throw error;
    }
  }

  loadBudgetCounters(name: string): BudgetCounterRow[] {
    const db = this.#open();
    return db
      .prepare(
        'SELECT key, window_start, used FROM budget_counters WHERE name = ? ORDER BY window_start DESC LIMIT ?',
      )
      .all(name, MAX_BUDGET_ROWS)
      .map((row) => ({
        key: String(row.key),
        windowStart: Number(row.window_start),
        used: Number(row.used),
      }));
  }

  allTenantLimits(): { tenantId: string; limits: string }[] {
    return this.#open()
      .prepare('SELECT tenant_id, limits FROM tenant_limits ORDER BY tenant_id')
      .all()
      .map((row) => ({ tenantId: String(row.tenant_id), limits: String(row.limits) }));
  }

  setTenantLimits(id: string, limits: string | null): boolean {
    const db = this.#open();
    if (!db.prepare('SELECT 1 AS one FROM tenants WHERE id = ?').get(id)) return false;
    if (limits === null) {
      db.prepare('DELETE FROM tenant_limits WHERE tenant_id = ?').run(id);
    } else {
      db.prepare(
        'INSERT INTO tenant_limits (tenant_id, limits, updated_at) VALUES (?, ?, ?) ON CONFLICT (tenant_id) DO UPDATE SET limits = excluded.limits, updated_at = excluded.updated_at',
      ).run(id, limits, this.#now().toISOString());
    }
    return true;
  }

  telemetryExporters(): TelemetryExporterRecord[] {
    return this.#open()
      .prepare("SELECT * FROM telemetry_exporters ORDER BY CASE kind WHEN 'platform' THEN 0 ELSE 1 END, id")
      .all()
      .map((row) => {
        const status = String(row.last_status);
        const signals = String(row.signals).split(',');
        return {
          id: String(row.id),
          kind: row.kind === 'tenant' ? 'tenant' : 'platform',
          enabled: Number(row.enabled) === 1,
          endpointHost: String(row.endpoint_host),
          sampling: Number(row.sampling),
          signals: {
            metrics: signals.includes('metrics'),
            traces: signals.includes('traces'),
            logs: signals.includes('logs'),
          },
          setBy: String(row.set_by),
          setAt: String(row.set_at),
          suspended: Number(row.suspended) === 1,
          suspendedBy: row.suspended_by === null ? null : String(row.suspended_by),
          suspendedAt: row.suspended_at === null ? null : String(row.suspended_at),
          sent: Number(row.sent),
          dropped: Number(row.dropped),
          failed: Number(row.failed),
          attributesDropped: Number(row.attributes_dropped),
          lastStatus: (TELEMETRY_STATUS_WORDS as readonly string[]).includes(status)
            ? (status as TelemetryStatusWord)
            : 'not-sent',
          lastAt: row.last_at === null ? null : String(row.last_at),
        } satisfies TelemetryExporterRecord;
      });
  }

  setTelemetryExporter(setting: TelemetryExporterSetting): boolean {
    const db = this.#open();
    if (
      setting.kind === 'tenant' &&
      !db.prepare('SELECT 1 AS one FROM tenants WHERE id = ?').get(setting.id)
    ) {
      return false;
    }
    const signals = (['metrics', 'traces', 'logs'] as const)
      .filter((name) => setting.signals[name])
      .join(',');
    db.prepare(
      `INSERT INTO telemetry_exporters (id, kind, enabled, endpoint_host, sampling, signals, set_by, set_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, enabled = excluded.enabled,
         endpoint_host = excluded.endpoint_host, sampling = excluded.sampling, signals = excluded.signals,
         set_by = excluded.set_by, set_at = excluded.set_at`,
    ).run(
      setting.id,
      setting.kind,
      setting.enabled ? 1 : 0,
      setting.endpointHost.slice(0, 253),
      setting.sampling,
      signals,
      setting.setBy.slice(0, 254),
      setting.setAt,
    );
    return true;
  }

  removeTelemetryExporter(id: string): boolean {
    return Number(this.#open().prepare('DELETE FROM telemetry_exporters WHERE id = ?').run(id).changes) > 0;
  }

  addTelemetryCounters(id: string, delta: TelemetryCounterDelta): boolean {
    const whole = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
    return (
      Number(
        this.#open()
          .prepare(
            `UPDATE telemetry_exporters SET sent = sent + ?, dropped = dropped + ?, failed = failed + ?,
               attributes_dropped = attributes_dropped + ?, last_status = ?, last_at = ? WHERE id = ?`,
          )
          .run(
            whole(delta.sent),
            whole(delta.dropped),
            whole(delta.failed),
            whole(delta.attributesDropped),
            delta.lastStatus,
            delta.lastAt,
            id,
          ).changes,
      ) > 0
    );
  }

  suspendTelemetryExporter(id: string, suspended: boolean, by: string): boolean {
    return (
      Number(
        this.#open()
          .prepare(
            'UPDATE telemetry_exporters SET suspended = ?, suspended_by = ?, suspended_at = ? WHERE id = ?',
          )
          .run(
            suspended ? 1 : 0,
            suspended ? by.slice(0, 254) : null,
            suspended ? this.#now().toISOString() : null,
            id,
          ).changes,
      ) > 0
    );
  }

  close(): void {
    const db = this.#db;
    this.#db = null;
    try {
      db?.close();
    } catch {
      // Already closed.
    }
  }
}

/** What the Postgres platform store (pg-store.ts) shares with this one. */
export const PLATFORM_SHARED_WITH_POSTGRES = {
  keyCheckName: KEY_CHECK_NAME,
  keyCheckValue: KEY_CHECK_VALUE,
  migrations: MIGRATIONS,
} as const;
