import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, lstatSync, openSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  AUDIT_LOG_COLUMNS_SQL,
  AUDIT_SYSTEM_ACTOR,
  AuditEventError,
  type AuditEventInput,
  type AuditLogRow,
  type AuditRowInput,
  appendAudit,
  auditLogOn,
  checkEvent,
  legacyActionOf,
} from './audit-log.js';
import type { Db } from './db.js';
import {
  MAX_SCIM_GROUPS,
  MAX_SCIM_PEOPLE_KEPT,
  newScimId,
  SCIM_MIGRATION_SQL,
  type ScimStore,
  ScimStoreError,
  scimActorOf,
  scimOn,
} from './scim.js';
import { open, seal } from './seal.js';
import { accessOn, MAX_DEACTIVATED, SESSIONS_MIGRATION_SQL, sessionIdOf, sessionsOn } from './sessions.js';
import {
  type Actor,
  type AuditAction,
  type AuditEntry,
  DEFAULT_AUDIT_LISTED,
  isPersonPurpose,
  isSecretName,
  isSecretPurpose,
  JOB_STATES,
  type JobRecord,
  type JobState,
  MAX_ACTOR_EMAIL_CHARS,
  MAX_ACTOR_NAME_CHARS,
  MAX_AUDIT_LISTED,
  MAX_JOB_NAME_CHARS,
  MAX_JOB_REASON_CHARS,
  MAX_JOB_RESULT_CHARS,
  MAX_JOB_SUBJECT_CHARS,
  MAX_JOBS_KEPT,
  MAX_PEOPLE,
  MAX_PERSON_ID_CHARS,
  MAX_SECRET_VALUE_BYTES,
  MAX_SECRETS,
  MAX_SETTING_JSON_CHARS,
  MAX_TOKEN_CIDRS,
  MAX_TOKEN_LABEL_CHARS,
  MAX_TOKENS,
  PERSON_PURPOSES,
  type PersonPurpose,
  SECRET_PURPOSES,
  type SecretPurpose,
  type SecretSummary,
  type SettingIssue,
  SettingRejectedError,
  type SettingSchemas,
  type Store,
  type StoredOverride,
  StoreError,
  type StoreProblem,
  TOKEN_KINDS,
  type TokenKind,
  type TokenRecord,
  VaultError,
} from './store.js';

/** The newest schema this code knows. A store that names a later one is refused, never guessed at. */
export const STORE_SCHEMA_VERSION = 10;

/** "RFND", so that a store is told from any other SQLite file before anything in it is believed. */
const APPLICATION_ID = 0x52464e44;
/**
 * How long to wait for another process that holds the file. A read is asked on every request, so
 * it gives up quickly: a file locked from outside must cost a short wait, not a hung server. A
 * write is a person pressing Save, and may wait longer; it is still bounded.
 */
const READ_BUSY_TIMEOUT_MS = 250;
const WRITE_BUSY_TIMEOUT_MS = 3000;
/** Walking a long log takes longer than a settings read; it is still bounded. */
const VERIFY_BUSY_TIMEOUT_MS = 2000;
const TABLES = ['meta', 'settings', 'secrets', 'audit'] as const;
/** Tables added by a later version: looked for only once that version's migration has run. */
const TABLES_SINCE: readonly { version: number; table: string }[] = [
  { version: 3, table: 'usage' },
  { version: 4, table: 'people' },
  { version: 5, table: 'error_journal' },
  { version: 6, table: 'agent_jobs' },
  { version: 7, table: 'sessions' },
  { version: 7, table: 'deactivated' },
  { version: 8, table: 'audit_meta' },
  { version: 9, table: 'api_tokens' },
  { version: 10, table: 'scim_users' },
  { version: 10, table: 'scim_groups' },
  { version: 10, table: 'scim_group_members' },
];
/** No deployment has this many settings; a file that says so is not read without end. */
const MAX_SETTING_ROWS = 1000;
const MAX_ISSUES = 10;
/** The journal is small by design; these keep a damaged file from being read without end. */
const MAX_JOURNAL_BACKEND_CHARS = 100;
const MAX_JOURNAL_MESSAGE_CHARS = 600;
const MAX_JOURNAL_ROWS = 1000;
const MAX_ISSUE_CHARS = 300;

/** The history was kept to its newest rows by count at first (version 2). Version 8 replaced that with retention by age. */
const FIRST_AUDIT_CAP = 5000;

/**
 * The history cannot be rewritten: a change to a row is refused by the database itself. A row can be
 * deleted only while a prune has named the number it may go up to, in the log's own bookkeeping
 * (version 8: by age, from the oldest, never by count).
 */
const MIGRATIONS: readonly { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE meta (name TEXT PRIMARY KEY, value BLOB NOT NULL);
      CREATE TABLE settings (
        key TEXT PRIMARY KEY, value TEXT NOT NULL,
        who_name TEXT NOT NULL, who_email TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE TABLE secrets (
        name TEXT PRIMARY KEY, sealed BLOB NOT NULL,
        who_name TEXT NOT NULL, who_email TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE TABLE audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
        who_name TEXT NOT NULL, who_email TEXT NOT NULL,
        kind TEXT NOT NULL, target TEXT NOT NULL, action TEXT NOT NULL,
        before TEXT, after TEXT
      );
      CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit
        BEGIN SELECT RAISE(ABORT, 'the history is append-only'); END;
      CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
        BEGIN SELECT RAISE(ABORT, 'the history is append-only'); END;
    `,
  },
  {
    version: 2,
    sql: `
      DROP TRIGGER audit_no_delete;
      CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
        WHEN OLD.id > (SELECT MAX(id) FROM audit) - ${FIRST_AUDIT_CAP}
        BEGIN SELECT RAISE(ABORT, 'the history is append-only'); END;
    `,
  },
  {
    // What each secret is for, and counts of things done in a day. A secret that was there before
    // purposes were is "other": it was never said to be a model's key or a git token, so it cannot
    // be named as one until it is set again.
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
    // What belongs to one person each: their own token for the tracker. A table of its own, so
    // that nothing which lists, names or reveals the vault's secrets can ever reach a row of it.
    // The person is a hash of their identity id; whether the outside system has since refused the
    // value is kept beside it, in the clear, because it is no secret.
    version: 4,
    sql: `
      CREATE TABLE people (
        who TEXT NOT NULL, purpose TEXT NOT NULL, sealed BLOB NOT NULL, at TEXT NOT NULL,
        refused INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (who, purpose)
      );
    `,
  },
  {
    // The diagnostics download's last errors of each backend, kept so that a restart does not lose
    // them. Only the adapters' own short causes, already cleaned of secrets and addresses before
    // they are written; bounded in count and age by whoever writes (see Store.journal).
    version: 5,
    sql: `
      CREATE TABLE error_journal (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        backend TEXT NOT NULL, at TEXT NOT NULL, message TEXT NOT NULL
      );
    `,
  },
  {
    // Runs of a model or an agent that are started, left, and collected later. What was asked (a
    // kind and a subject, never a prompt), who asked (a hash, and the name as it was), where it
    // stands, and the result as text. The process that runs a job is recorded, so that a job whose
    // process is gone is told from one that is running (see Store.jobs).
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
  {
    // Sessions kept on the server, so that they can be listed and ended early, and the list of
    // people who have been deactivated (see sessions.ts). Only a hash of a session's cookie value is kept.
    version: 7,
    sql: SESSIONS_MIGRATION_SQL,
  },
  {
    // The audit log (see audit-log.ts): the catalog's action name and facts on each row, a hash
    // chain over the rows, and the log's own bookkeeping. Rows from before are left as they were,
    // with no hash. The count cap on deleting is replaced by "only what a prune has named".
    version: 8,
    sql: `
      ${AUDIT_LOG_COLUMNS_SQL}
      DROP TRIGGER audit_no_delete;
      CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
        WHEN OLD.id > COALESCE((SELECT CAST(value AS INTEGER) FROM audit_meta WHERE name = 'prune_through'), 0)
        BEGIN SELECT RAISE(ABORT, 'the history is append-only'); END;
    `,
  },
  {
    // Access tokens for the public API and for provisioning. Only the SHA-256 of a token's secret is
    // kept, never the secret. The id is the public first part of the token.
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
  {
    // People and groups provisioned by an identity provider over SCIM (docs/scim.md). No password, ever.
    version: 10,
    sql: SCIM_MIGRATION_SQL,
  },
];

export interface OpenStoreOptions {
  /** An absolute path. The file is made, for its owner alone, when it is not there. */
  path: string;
  /** The master key (see readKey), or null to use everything but the vault's values. */
  key: Buffer | null;
  schemas: SettingSchemas;
  /** Open an existing store without changing it: nothing is made, migrated or written. */
  readOnly?: boolean;
  now?: () => Date;
  /** Opens the database, in place of node:sqlite's own. For tests. */
  open?: (location: string, options: { readOnly: boolean }) => DatabaseSync;
}

/**
 * `node:sqlite` is asked for only when a store is opened. Before Node 24 the module prints an
 * "experimental" warning the first time it is loaded; nothing is done to hide it, but a deployment
 * with no store never loads the module and so never sees it.
 */
function sqlite(): typeof import('node:sqlite') {
  const loaded = process.getBuiltinModule('node:sqlite');
  if (!loaded) {
    throw new StoreError('unreadable', 'This version of Node has no node:sqlite, which the store needs.');
  }
  return loaded;
}

/** SQLite's own result codes, the few that mean something a person can act on. */
function storeError(error: unknown, doing: string): StoreError {
  if (error instanceof StoreError) return error;
  const code = (error as { errcode?: unknown } | null)?.errcode;
  // The primary code is the low byte; the rest says which variety.
  const primary = typeof code === 'number' ? code & 0xff : -1;
  if (primary === 5 || primary === 6) {
    return new StoreError('busy', `The store was busy for too long while ${doing}. Try again.`);
  }
  if (primary === 8) {
    return new StoreError(
      'read-only',
      'The store file cannot be written to: its volume is read-only, or its file or directory is not writable by the user Rangefinder runs as. Rangefinder keeps changes and their history there, so it needs to write.',
    );
  }
  if (primary === 14) {
    return new StoreError(
      'unreadable',
      'The store file could not be opened: permission was refused, or its directory cannot be used. Check that the file and its directory belong to the user Rangefinder runs as.',
    );
  }
  if (primary === 11 || primary === 26) {
    return new StoreError(
      'damaged',
      'The store file is not a database, or is damaged: restore it from a backup, or move it aside to start an empty one.',
    );
  }
  // SQLite's own words are not repeated: what they hold for an unexpected failure is not known.
  return new StoreError('unreadable', `The store could not be used while ${doing}.`);
}

const text = (value: unknown, max: number): string => String(value ?? '').slice(0, max);
const actorOf = (name: unknown, email: unknown): Actor => ({
  name: text(name, MAX_ACTOR_NAME_CHARS),
  email: text(email, MAX_ACTOR_EMAIL_CHARS),
});

function tokenOf(row: Record<string, unknown>): TokenRecord {
  const list = (value: unknown, max: number): string[] => {
    try {
      const parsed: unknown = JSON.parse(text(value, 4000));
      return Array.isArray(parsed)
        ? parsed
            .filter((one): one is string => typeof one === 'string')
            .slice(0, max)
            .map((one) => text(one, 100))
        : [];
    } catch {
      return [];
    }
  };
  const orNull = (value: unknown): string | null => (typeof value === 'string' ? text(value, 40) : null);
  const kind: TokenKind = row.kind === 'scim' ? 'scim' : 'api';
  return {
    id: text(row.id, 24),
    kind,
    label: text(row.label, MAX_TOKEN_LABEL_CHARS),
    scopes: list(row.scopes, 20),
    createdAt: text(row.created_at, 40),
    createdBy: actorOf(row.created_by_name, row.created_by_email),
    expiresAt: text(row.expires_at, 40),
    firstUsedAt: orNull(row.first_used_at),
    lastUsedAt: orNull(row.last_used_at),
    revokedAt: orNull(row.revoked_at),
    revokedBy: typeof row.revoked_at === 'string' ? actorOf(row.revoked_by_name, row.revoked_by_email) : null,
    ratePerMinute: Number.isSafeInteger(Number(row.rate_per_minute)) ? Number(row.rate_per_minute) : 60,
    cidrs: list(row.cidrs, MAX_TOKEN_CIDRS),
  };
}

function issuesOf(error: {
  issues: readonly { path: PropertyKey[]; message: string; code?: string }[];
}): SettingIssue[] {
  return error.issues.slice(0, MAX_ISSUES).map((issue) => {
    const keys = (issue as { keys?: unknown }).keys;
    const message =
      issue.code === 'unrecognized_keys' && Array.isArray(keys)
        ? // That there is one, and not what it is called: its name is whatever the sender chose to write.
          `holds ${keys.length === 1 ? 'a field that is' : 'fields that are'} not part of this setting`
        : issue.message;
    return { path: text(issue.path.map(String).join('.'), 200), message: text(message, MAX_ISSUE_CHARS) };
  });
}

export class SqliteStore implements Store {
  readonly #schemas: SettingSchemas;
  readonly #key: Buffer | null;
  readonly #readOnly: boolean;
  readonly #now: () => Date;
  #db: Db | null;

  constructor(db: Db, options: OpenStoreOptions) {
    this.#db = db;
    this.#schemas = options.schemas;
    this.#key = options.key;
    this.#readOnly = options.readOnly === true;
    this.#now = options.now ?? (() => new Date());
  }

  get hasKey(): boolean {
    return this.#key !== null;
  }

  #open(): Db {
    if (!this.#db) throw new StoreError('unreadable', 'The store has been closed.');
    return this.#db;
  }

  #read<T>(doing: string, work: (db: Db) => T, wait = READ_BUSY_TIMEOUT_MS): T {
    const db = this.#open();
    try {
      db.exec(`PRAGMA busy_timeout = ${wait}`);
      return work(db);
    } catch (error) {
      if (
        error instanceof VaultError ||
        error instanceof SettingRejectedError ||
        error instanceof AuditEventError ||
        error instanceof ScimStoreError
      ) {
        throw error;
      }
      throw storeError(error, doing);
    }
  }

  /**
   * One change, whole or not at all. IMMEDIATE takes the write lock before the old value is read,
   * so of two writers the second waits and then sees what the first left: neither change is lost
   * from the history, and each records the value it really replaced.
   */
  #write<T>(doing: string, work: (db: Db) => T): T {
    if (this.#readOnly) throw new StoreError('read-only', 'The store was opened for reading only.');
    return this.#read(
      doing,
      (db) => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = work(db);
          db.exec('COMMIT');
          return result;
        } catch (error) {
          try {
            db.exec('ROLLBACK');
          } catch {
            // Nothing more to undo: the first failure is the one worth reporting.
          }
          throw error;
        }
      },
      WRITE_BUSY_TIMEOUT_MS,
    );
  }

  /** One row of the settings history, which is also a row of the audit log (same writer, same chain). */
  #record(
    db: Db,
    entry: {
      at: string;
      by: Actor;
      kind: 'setting' | 'secret' | 'connection';
      target: string;
      action: AuditAction;
    },
    before: string | null,
    after: string | null,
  ): void {
    const event = legacyActionOf(entry.kind, entry.action);
    appendAudit(db, {
      at: entry.at,
      by: entry.by,
      kind: entry.kind,
      target: entry.target,
      action: entry.action,
      before,
      after,
      event,
      // A secret's row says what it was for, and a setting's or a connection's says nothing more.
      detail: entry.kind === 'secret' && after !== null ? { purpose: after } : {},
    });
  }

  /** One row that is no settings history: sessions, people, work, the log itself. */
  #event(db: Db, input: AuditEventInput, at: string): AuditLogRow {
    const checked = checkEvent(input);
    const row: AuditRowInput = {
      at,
      by: actorOf(input.by.name, input.by.email),
      kind: 'event',
      target: checked.target ?? '',
      action: 'event',
      before: null,
      after: null,
      event: checked.action,
      detail: checked.detail,
    };
    return appendAudit(db, row);
  }

  readonly settings: Store['settings'] = {
    all: () =>
      this.#read('reading the settings', (db) => {
        const rows = db
          .prepare(
            `SELECT key, value, who_name, who_email, at FROM settings ORDER BY key LIMIT ${MAX_SETTING_ROWS}`,
          )
          .all();
        const overrides: StoredOverride[] = [];
        const problems: StoreProblem[] = [];
        for (const row of rows) {
          const key = text(row.key, 200);
          const schema = this.#schemas.get(key);
          if (!schema) {
            problems.push({ key, message: 'is no longer a setting that can be changed in the app' });
            continue;
          }
          const stored = row.value;
          let value: unknown;
          try {
            if (typeof stored !== 'string' || stored.length > MAX_SETTING_JSON_CHARS) throw new Error();
            value = JSON.parse(stored);
          } catch {
            problems.push({ key, message: 'cannot be read: what is stored is not a value' });
            continue;
          }
          const parsed = schema.safeParse(value);
          if (!parsed.success) {
            const why = issuesOf(parsed.error)
              .slice(0, 3)
              .map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message))
              .join('; ');
            problems.push({ key, message: text(`no longer fits the setting: ${why}`, MAX_ISSUE_CHARS) });
            continue;
          }
          overrides.push({
            key,
            value: parsed.data,
            by: actorOf(row.who_name, row.who_email),
            at: text(row.at, 40),
          });
        }
        return { overrides, problems };
      }),

    set: (key, value, by) => {
      const schema = typeof key === 'string' ? this.#schemas.get(key) : undefined;
      if (!schema) throw new SettingRejectedError('unknown_setting');
      const parsed = schema.safeParse(value);
      if (!parsed.success) throw new SettingRejectedError('invalid', issuesOf(parsed.error));
      const json = JSON.stringify(parsed.data);
      if (typeof json !== 'string' || json.length > MAX_SETTING_JSON_CHARS) {
        throw new SettingRejectedError('too_large');
      }
      const who = actorOf(by.name, by.email);
      return this.#write('saving a setting', (db) => {
        const at = this.#now().toISOString();
        const old = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
        db.prepare(
          `INSERT INTO settings (key, value, who_name, who_email, at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value, who_name = excluded.who_name,
             who_email = excluded.who_email, at = excluded.at`,
        ).run(key, json, who.name, who.email, at);
        const before = old === undefined ? null : text(old.value, MAX_SETTING_JSON_CHARS);
        this.#record(db, { at, by: who, kind: 'setting', target: key, action: 'set' }, before, json);
        return { key, value: parsed.data, by: who, at };
      });
    },

    remove: (key, by) => {
      const who = actorOf(by.name, by.email);
      const known = typeof key === 'string' && this.#schemas.has(key);
      return this.#write('removing a setting', (db) => {
        const old =
          typeof key === 'string'
            ? db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
            : undefined;
        // A row left by an older version can still be cleared; a name that is neither is refused.
        if (old === undefined) {
          if (!known) throw new SettingRejectedError('unknown_setting');
          return false;
        }
        const at = this.#now().toISOString();
        db.prepare('DELETE FROM settings WHERE key = ?').run(key);
        const before = text(old.value, MAX_SETTING_JSON_CHARS);
        this.#record(db, { at, by: who, kind: 'setting', target: key, action: 'remove' }, before, null);
        return true;
      });
    },
  };

  readonly sessions: Store['sessions'] = {
    start: (session) =>
      this.#write('starting a session', (db) => {
        const id = sessionsOn.start(db, session);
        this.#event(
          db,
          {
            action: 'session.signed-in',
            by: { name: session.name, email: session.email },
            ...(session.mfa === undefined || session.mfa === null ? {} : { detail: { mfa: session.mfa } }),
          },
          session.at,
        );
        return id;
      }),
    check: (sid, limits, now) => {
      const seen = this.#read('checking a session', (db) => sessionsOn.verdict(db, sid, limits, now));
      if (seen.verdict === 'ok' && seen.touch && !this.#readOnly) {
        try {
          this.#write('noting that a session was used', (db) => sessionsOn.touch(db, seen.id, now));
        } catch {
          // Busy: it is noted by the next request. The session itself stands.
        }
      }
      return seen.verdict;
    },
    list: (filter, now, limits) =>
      this.#read('listing sessions', (db) => sessionsOn.list(db, filter, now, limits)),
    revoke: (id, by, reason, now) =>
      this.#write('ending a session', (db) => {
        const held = db.prepare('SELECT email FROM sessions WHERE id = ?').get(id);
        const done = sessionsOn.revoke(db, id, by.email, reason, now);
        if (done) {
          this.#event(
            db,
            {
              action: 'session.revoked',
              by: { name: '', email: by.email },
              target: text(held?.email, MAX_ACTOR_EMAIL_CHARS),
              detail: { reason, count: 1 },
            },
            now.toISOString(),
          );
        }
        return done;
      }),
    revokeFor: (email, by, reason, now, exceptId) =>
      this.#write('ending sessions', (db) => {
        const ended = sessionsOn.revokeFor(db, email, by.email, reason, now, exceptId);
        if (ended > 0) {
          this.#event(
            db,
            {
              action: 'session.revoked',
              by: { name: '', email: by.email },
              target: text(email, MAX_ACTOR_EMAIL_CHARS),
              detail: { reason, count: ended },
            },
            now.toISOString(),
          );
        }
        return ended;
      }),
    revokeAll: (by, reason, now, exceptId) =>
      this.#write('ending sessions', (db) => {
        const ended = sessionsOn.revokeAll(db, by.email, reason, now, exceptId);
        if (ended > 0) {
          this.#event(
            db,
            {
              action: 'session.revoked',
              by: { name: '', email: by.email },
              detail: { reason, count: ended },
            },
            now.toISOString(),
          );
        }
        return ended;
      }),
    end: (sid, now) =>
      this.#write('signing out', (db) => {
        const id = sessionIdOf(sid);
        const held = db.prepare('SELECT email, name FROM sessions WHERE id = ?').get(id);
        const done = sessionsOn.revoke(db, id, 'system', 'signed-out', now);
        if (done && held) {
          this.#event(
            db,
            {
              action: 'session.signed-out',
              by: { name: text(held.name, 200), email: text(held.email, 254) },
            },
            now.toISOString(),
          );
        }
        return done;
      }),
  };

  /** Refuses a person from now on and ends their sessions, in the caller's transaction. */
  #deactivateIn(db: Db, email: string, by: Actor, now: Date): { sessionsEnded: number; already: boolean } {
    const lower = text(email, MAX_ACTOR_EMAIL_CHARS).replace(/[A-Z]/g, (c) => c.toLowerCase());
    const already = accessOn.isDeactivated(db, lower);
    if (!already) {
      const held = Number(db.prepare('SELECT COUNT(*) AS n FROM deactivated').get()?.n ?? 0);
      if (held >= MAX_DEACTIVATED) {
        throw new StoreError('unreadable', 'Too many people are deactivated: reactivate some first.');
      }
      const who = actorOf(by.name, by.email);
      db.prepare('INSERT INTO deactivated (email, at, by_name, by_email) VALUES (?, ?, ?, ?)').run(
        lower,
        now.toISOString(),
        who.name,
        who.email,
      );
    }
    const sessionsEnded = sessionsOn.revokeFor(db, lower, by.email, 'deactivated', now);
    if (!already) {
      this.#event(
        db,
        { action: 'person.deactivated', by, target: lower, detail: { sessionsEnded } },
        now.toISOString(),
      );
    }
    return { sessionsEnded, already };
  }

  #reactivateIn(db: Db, email: string, by: Actor, at: string): boolean {
    const lower = text(email, MAX_ACTOR_EMAIL_CHARS).replace(/[A-Z]/g, (c) => c.toLowerCase());
    const done = Number(db.prepare('DELETE FROM deactivated WHERE email = ?').run(lower).changes) === 1;
    if (done) this.#event(db, { action: 'person.reactivated', by, target: lower }, at);
    return done;
  }

  readonly access: Store['access'] = {
    deactivate: (email, by, now) =>
      this.#write('deactivating a person', (db) => this.#deactivateIn(db, email, by, now)),
    reactivate: (email, by) =>
      this.#write('reactivating a person', (db) =>
        this.#reactivateIn(db, email, by, this.#now().toISOString()),
      ),
    isDeactivated: (email) =>
      this.#read('checking who is deactivated', (db) =>
        accessOn.isDeactivated(db, text(email, MAX_ACTOR_EMAIL_CHARS)),
      ),
    list: () => this.#read('listing who is deactivated', (db) => accessOn.list(db)),
  };

  readonly scim: ScimStore = {
    listUsers: (query) => this.#read('listing provisioned people', (db) => scimOn.listUsers(db, query)),
    getUser: (id) => this.#read('reading a provisioned person', (db) => scimOn.getUser(db, id)),
    createUser: (given, by, maxPeople) =>
      this.#write('provisioning a person', (db) => {
        const state = { ...given, userName: given.userName.replace(/[A-Z]/g, (c) => c.toLowerCase()) };
        const at = this.#now().toISOString();
        const actor = scimActorOf(by);
        if (scimOn.getUserByName(db, state.userName)) throw new ScimStoreError('uniqueness');
        const kept = Number(db.prepare('SELECT COUNT(*) AS n FROM scim_users').get()?.n ?? 0);
        if (kept >= MAX_SCIM_PEOPLE_KEPT) throw new ScimStoreError('too-many');
        if (state.active && scimOn.activeCount(db) >= maxPeople) throw new ScimStoreError('limit');
        const id = newScimId();
        scimOn.insertUser(db, id, state, at);
        this.#event(
          db,
          {
            action: 'scim.user-provisioned',
            by: actor,
            target: state.userName,
            detail: { token: by.tokenId, active: state.active },
          },
          at,
        );
        // The existing path: an inactive person is refused at once, and an active one is let back in.
        if (state.active) this.#reactivateIn(db, state.userName, actor, at);
        else this.#deactivateIn(db, state.userName, actor, new Date(at));
        const made = scimOn.getUser(db, id);
        if (!made) throw new ScimStoreError('not-found');
        return made;
      }),
    updateUser: (id, state, by, maxPeople) =>
      this.#write('changing a provisioned person', (db) => {
        const at = this.#now().toISOString();
        const actor = scimActorOf(by);
        const before = scimOn.getUser(db, id);
        if (!before) throw new ScimStoreError('not-found');
        if (before.userName !== state.userName.replace(/[A-Z]/g, (c) => c.toLowerCase())) {
          throw new ScimStoreError('immutable');
        }
        if (state.active && !before.active && scimOn.activeCount(db) >= maxPeople) {
          throw new ScimStoreError('limit');
        }
        scimOn.saveUser(db, id, state, at);
        if (before.active && !state.active) {
          const done = this.#deactivateIn(db, before.userName, actor, new Date(at));
          this.#event(
            db,
            {
              action: 'scim.user-deactivated',
              by: actor,
              target: before.userName,
              detail: { token: by.tokenId, sessionsEnded: done.sessionsEnded },
            },
            at,
          );
        } else if (!before.active && state.active) {
          this.#reactivateIn(db, before.userName, actor, at);
          this.#event(
            db,
            {
              action: 'scim.user-reactivated',
              by: actor,
              target: before.userName,
              detail: { token: by.tokenId },
            },
            at,
          );
        }
        const after = scimOn.getUser(db, id);
        if (!after) throw new ScimStoreError('not-found');
        return after;
      }),
    listGroups: (query) => this.#read('listing provisioned groups', (db) => scimOn.listGroups(db, query)),
    getGroup: (id) => this.#read('reading a provisioned group', (db) => scimOn.getGroup(db, id)),
    createGroup: (state, by, role) =>
      this.#write('provisioning a group', (db) => {
        const at = this.#now().toISOString();
        if (db.prepare('SELECT 1 AS one FROM scim_groups WHERE display_name = ?').get(state.displayName)) {
          throw new ScimStoreError('uniqueness');
        }
        const held = Number(db.prepare('SELECT COUNT(*) AS n FROM scim_groups').get()?.n ?? 0);
        if (held >= MAX_SCIM_GROUPS) throw new ScimStoreError('too-many');
        const id = newScimId();
        db.prepare(
          'INSERT INTO scim_groups (id, display_name, external_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        ).run(id, state.displayName, state.externalId, at, at);
        scimOn.setMembers(db, id, state.memberIds);
        this.#event(
          db,
          {
            action: 'scim.group-mapped',
            by: scimActorOf(by),
            target: state.displayName,
            detail: { token: by.tokenId, role, members: new Set(state.memberIds).size },
          },
          at,
        );
        const made = scimOn.getGroup(db, id);
        if (!made) throw new ScimStoreError('not-found');
        return made;
      }),
    updateGroup: (id, state, by, role) =>
      this.#write('changing a provisioned group', (db) => {
        const at = this.#now().toISOString();
        const before = scimOn.getGroup(db, id);
        if (!before) throw new ScimStoreError('not-found');
        if (
          state.displayName !== before.displayName &&
          db.prepare('SELECT 1 AS one FROM scim_groups WHERE display_name = ?').get(state.displayName)
        ) {
          throw new ScimStoreError('uniqueness');
        }
        db.prepare(
          'UPDATE scim_groups SET display_name = ?, external_id = ?, updated_at = ? WHERE id = ?',
        ).run(state.displayName, state.externalId, at, id);
        scimOn.setMembers(db, id, state.memberIds);
        this.#event(
          db,
          {
            action: 'scim.group-mapped',
            by: scimActorOf(by),
            target: state.displayName,
            detail: { token: by.tokenId, role, members: new Set(state.memberIds).size },
          },
          at,
        );
        const after = scimOn.getGroup(db, id);
        if (!after) throw new ScimStoreError('not-found');
        return after;
      }),
    deleteGroup: (id, by, role) =>
      this.#write('removing a provisioned group', (db) => {
        const at = this.#now().toISOString();
        const before = scimOn.getGroup(db, id);
        if (!before) return false;
        db.prepare('DELETE FROM scim_group_members WHERE group_id = ?').run(id);
        db.prepare('DELETE FROM scim_groups WHERE id = ?').run(id);
        this.#event(
          db,
          {
            action: 'scim.group-mapped',
            by: scimActorOf(by),
            target: before.displayName,
            detail: { token: by.tokenId, role, members: 0 },
          },
          at,
        );
        return true;
      }),
    groupNamesOf: (email) =>
      this.#read('reading the groups of a person', (db) => scimOn.groupNamesOf(db, email)),
    summary: () => this.#read('counting provisioned people', (db) => scimOn.summary(db)),
  };

  readonly audit: Store['audit'] = {
    list: (limit = DEFAULT_AUDIT_LISTED) => {
      const asked = Number.isFinite(limit) ? Math.trunc(limit) : DEFAULT_AUDIT_LISTED;
      const bounded = Math.min(MAX_AUDIT_LISTED, Math.max(1, asked));
      return this.#read('reading the history', (db) =>
        db
          .prepare(
            "SELECT id, at, who_name, who_email, kind, target, action, before, after FROM audit WHERE kind IN ('setting', 'secret', 'connection') ORDER BY id DESC LIMIT ?",
          )
          .all(bounded)
          .map(
            (row): AuditEntry => ({
              id: Number(row.id),
              at: text(row.at, 40),
              by: actorOf(row.who_name, row.who_email),
              kind: row.kind === 'secret' ? 'secret' : row.kind === 'connection' ? 'connection' : 'setting',
              target: text(row.target, 200),
              action:
                (['set', 'remove', 'replace', 'delete'] as const).find((a) => a === row.action) ?? 'set',
              // A secret's row holds no value in either column: "after" holds what it was said to be for.
              before:
                row.kind === 'secret' || row.kind === 'connection' || row.before === null
                  ? null
                  : text(row.before, MAX_SETTING_JSON_CHARS),
              after:
                row.kind === 'secret' || row.kind === 'connection' || row.after === null
                  ? null
                  : text(row.after, MAX_SETTING_JSON_CHARS),
              purpose: row.kind === 'secret' && isSecretPurpose(row.after) ? row.after : null,
            }),
          ),
      );
    },
    record: (event) => {
      const at = this.#now().toISOString();
      return this.#write('writing the audit log', (db) => this.#event(db, event, at));
    },
    page: (query = {}) => this.#read('reading the audit log', (db) => auditLogOn.page(db, query)),
    since: (query = {}) => this.#read('reading the audit log', (db) => auditLogOn.since(db, query)),
    stats: () => this.#read('measuring the audit log', (db) => auditLogOn.stats(db)),
    verify: () => this.#read('checking the audit log', (db) => auditLogOn.verify(db), VERIFY_BUSY_TIMEOUT_MS),
    prune: (days, now) => {
      if (!Number.isFinite(days) || days < 1) return { removed: 0 };
      const cutoff = new Date(now.getTime() - Math.trunc(days) * 86_400_000).toISOString();
      return this.#write('removing old rows of the audit log', (db) => {
        const done = auditLogOn.prune(db, cutoff);
        if (done.removed > 0) {
          this.#event(
            db,
            {
              action: 'audit-log.pruned',
              by: AUDIT_SYSTEM_ACTOR,
              detail: { removed: done.removed, days: Math.trunc(days) },
            },
            now.toISOString(),
          );
        }
        return { removed: done.removed };
      });
    },
    streamThrough: () => this.#read('reading the audit stream', (db) => auditLogOn.streamThrough(db)),
    setStreamThrough: (id) =>
      this.#write('noting the audit stream', (db) => {
        if (id === null) auditLogOn.clearStreamThrough(db);
        else auditLogOn.setStreamThrough(db, id);
      }),
  };

  #vaultKey(): Buffer {
    if (!this.#key) {
      throw new VaultError(
        'no_key',
        'The vault has no key here, so secrets can be listed but not read or set.',
      );
    }
    return this.#key;
  }

  readonly vault: Store['vault'] = {
    list: () =>
      this.#read('listing the secrets', (db) =>
        db
          .prepare(
            `SELECT name, purpose, who_name, who_email, at FROM secrets ORDER BY name LIMIT ${MAX_SECRETS}`,
          )
          .all()
          .map(
            (row): SecretSummary => ({
              name: text(row.name, 200),
              // Anything else in the column was put there by hand: it is no purpose a setting takes.
              purpose: isSecretPurpose(row.purpose) ? row.purpose : 'other',
              by: actorOf(row.who_name, row.who_email),
              at: text(row.at, 40),
            }),
          ),
      ),

    set: (name, value, by, purpose = 'other') => {
      if (!isSecretPurpose(purpose)) {
        throw new VaultError(
          'bad_purpose',
          `A secret's purpose must be one of: ${SECRET_PURPOSES.join(', ')}.`,
        );
      }
      if (!isSecretName(name)) {
        // The name is not repeated: a secret pasted into the wrong box would be in the message.
        throw new VaultError(
          'bad_name',
          "A secret's name must look like the name of an environment variable: letters, digits and underscores, not starting with a digit, at most 100 characters.",
        );
      }
      const bytes = typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 0;
      if (bytes < 1 || bytes > MAX_SECRET_VALUE_BYTES) {
        throw new VaultError(
          'bad_value',
          `A secret's value must be text of 1 to ${MAX_SECRET_VALUE_BYTES} bytes.`,
        );
      }
      const key = this.#vaultKey();
      const who = actorOf(by.name, by.email);
      return this.#write('saving a secret', (db) => {
        const existed = db.prepare('SELECT 1 AS one FROM secrets WHERE name = ?').get(name) !== undefined;
        if (!existed) {
          const count = Number(db.prepare('SELECT COUNT(*) AS n FROM secrets').get()?.n ?? 0);
          if (count >= MAX_SECRETS) {
            throw new VaultError(
              'too_many',
              `The vault holds at most ${MAX_SECRETS} secrets: delete one first.`,
            );
          }
        }
        const at = this.#now().toISOString();
        db.prepare(
          `INSERT INTO secrets (name, sealed, purpose, who_name, who_email, at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (name) DO UPDATE SET sealed = excluded.sealed, purpose = excluded.purpose,
             who_name = excluded.who_name, who_email = excluded.who_email, at = excluded.at`,
          // The purpose is sealed in with the name: a row whose purpose is changed by hand no longer opens.
        ).run(name, seal(key, sealedAs(name, purpose), value), purpose, who.name, who.email, at);
        // The history says that it happened, to which name and for what purpose. The purpose is one
        // of a fixed list, checked above: there is still nowhere a value could go by mistake.
        const action = existed ? 'replace' : 'set';
        this.#record(db, { at, by: who, kind: 'secret', target: name, action }, null, purpose);
        return existed ? 'replaced' : 'set';
      });
    },

    delete: (name, by) => {
      if (!isSecretName(name)) return false;
      const who = actorOf(by.name, by.email);
      return this.#write('deleting a secret', (db) => {
        const removed = db.prepare('DELETE FROM secrets WHERE name = ?').run(name).changes;
        if (Number(removed) === 0) return false;
        const at = this.#now().toISOString();
        this.#record(db, { at, by: who, kind: 'secret', target: name, action: 'delete' }, null, null);
        return true;
      });
    },

    reveal: (name, wanted) => {
      if (!isSecretName(name)) return null;
      const key = this.#vaultKey();
      return this.#read('reading a secret', (db) => {
        const row = db.prepare('SELECT sealed, purpose FROM secrets WHERE name = ?').get(name);
        if (row === undefined) return null;
        const purpose: SecretPurpose = isSecretPurpose(row.purpose) ? row.purpose : 'other';
        if (wanted !== undefined && purpose !== wanted) {
          throw new VaultError(
            'wrong_purpose',
            `The secret ${name} is not kept for that purpose (${wanted}). Set it again with that purpose to use it so.`,
          );
        }
        let value = row.sealed instanceof Uint8Array ? open(key, sealedAs(name, purpose), row.sealed) : null;
        // A secret set before purposes were is "other", and was sealed under its name alone. Only
        // for "other": a row relabelled by hand as anything else finds no seal that fits.
        if (value === null && purpose === 'other' && row.sealed instanceof Uint8Array) {
          value = open(key, `secret:${name}`, row.sealed);
        }
        if (value === null) {
          throw new VaultError(
            'unreadable',
            `The secret ${name} could not be read: it was not sealed under this name with this key, or it has been changed. Set it again.`,
          );
        }
        return value;
      });
    },
  };

  readonly people: Store['people'] = {
    set: (who, purpose, value, by) => {
      if (!isPersonPurpose(purpose)) {
        throw new VaultError(
          'bad_purpose',
          `A person's value must be for one of: ${PERSON_PURPOSES.join(', ')}.`,
        );
      }
      if (!isPersonId(who))
        throw new VaultError('bad_name', 'The person has no usable id to keep a value under.');
      const bytes = typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 0;
      if (bytes < 1 || bytes > MAX_SECRET_VALUE_BYTES) {
        throw new VaultError('bad_value', `A value must be text of 1 to ${MAX_SECRET_VALUE_BYTES} bytes.`);
      }
      const key = this.#vaultKey();
      const actor = actorOf(by.name, by.email);
      const hashed = personOf(who);
      return this.#write("saving a person's value", (db) => {
        const existed =
          db.prepare('SELECT 1 AS one FROM people WHERE who = ? AND purpose = ?').get(hashed, purpose) !==
          undefined;
        if (!existed) {
          const count = Number(db.prepare('SELECT COUNT(*) AS n FROM people').get()?.n ?? 0);
          if (count >= MAX_PEOPLE) {
            throw new VaultError('too_many', `The store keeps a value for at most ${MAX_PEOPLE} people.`);
          }
        }
        const at = this.#now().toISOString();
        db.prepare(
          `INSERT INTO people (who, purpose, sealed, at, refused) VALUES (?, ?, ?, ?, 0)
           ON CONFLICT (who, purpose) DO UPDATE SET sealed = excluded.sealed, at = excluded.at, refused = 0`,
          // The person's own id and the purpose are sealed in: a row moved under another person,
          // or copied among the vault's secrets, finds no seal that fits.
        ).run(hashed, purpose, seal(key, personSealedAs(hashed, purpose), value), at);
        // Who, when and what for. The row has nowhere a value could go, and holds no identity id.
        const action = existed ? 'replace' : 'set';
        this.#record(db, { at, by: actor, kind: 'connection', target: purpose, action }, null, null);
        return existed ? 'replaced' : 'set';
      });
    },

    reveal: (who, purpose) => {
      if (!isPersonPurpose(purpose) || !isPersonId(who)) return null;
      const key = this.#vaultKey();
      return this.#read("reading a person's value", (db) => {
        const row = db
          .prepare('SELECT sealed FROM people WHERE who = ? AND purpose = ?')
          .get(personOf(who), purpose);
        if (row === undefined) return null;
        let value =
          row.sealed instanceof Uint8Array
            ? open(key, personSealedAs(personOf(who), purpose), row.sealed)
            : null;
        // A value kept before the sealing named the person by their hash was sealed under their own
        // id. It is read as before and, where the store may be written, sealed again the new way, so
        // that a change of the store's key can move it (the file holds only the hash).
        if (value === null && row.sealed instanceof Uint8Array) {
          value = open(key, legacyPersonSealedAs(who, purpose), row.sealed);
          if (value !== null && !this.#readOnly) {
            const upgraded = value;
            try {
              this.#write("sealing a person's value again", (db) => {
                db.prepare('UPDATE people SET sealed = ? WHERE who = ? AND purpose = ?').run(
                  seal(key, personSealedAs(personOf(who), purpose), upgraded),
                  personOf(who),
                  purpose,
                );
              });
            } catch {
              // The value was read; sealing it again is tried at the next read.
            }
          }
        }
        if (value === null) {
          throw new VaultError(
            'unreadable',
            'The value kept for this person could not be read: it was not sealed for them with this key, or it has been changed.',
          );
        }
        return value;
      });
    },

    delete: (who, purpose, by) => {
      if (!isPersonPurpose(purpose) || !isPersonId(who)) return false;
      const actor = actorOf(by.name, by.email);
      return this.#write("deleting a person's value", (db) => {
        const removed = db
          .prepare('DELETE FROM people WHERE who = ? AND purpose = ?')
          .run(personOf(who), purpose).changes;
        if (Number(removed) === 0) return false;
        const at = this.#now().toISOString();
        this.#record(
          db,
          { at, by: actor, kind: 'connection', target: purpose, action: 'delete' },
          null,
          null,
        );
        return true;
      });
    },

    count: (purpose) =>
      isPersonPurpose(purpose)
        ? this.#read('counting the people', (db) =>
            Number(db.prepare('SELECT COUNT(*) AS n FROM people WHERE purpose = ?').get(purpose)?.n ?? 0),
          )
        : 0,

    mark: (who, purpose, refused) => {
      if (!isPersonPurpose(purpose) || !isPersonId(who)) return;
      this.#write("marking a person's value", (db) => {
        db.prepare('UPDATE people SET refused = ? WHERE who = ? AND purpose = ?').run(
          refused ? 1 : 0,
          personOf(who),
          purpose,
        );
      });
    },

    status: (who, purpose) => {
      if (!isPersonPurpose(purpose) || !isPersonId(who)) return null;
      return this.#read("reading a person's value", (db) => {
        const row = db
          .prepare('SELECT at, refused FROM people WHERE who = ? AND purpose = ?')
          .get(personOf(who), purpose);
        return row === undefined ? null : { at: text(row.at, 40), refused: Number(row.refused) !== 0 };
      });
    },
  };

  readonly usage: Store['usage'] = {
    take: (use) =>
      this.#write('counting a use', (db) => {
        const who = whoOf(use.who);
        // Earlier days are of no use to anyone: gone as soon as a later day is counted.
        db.prepare('DELETE FROM usage WHERE what = ? AND day < ?').run(use.what, use.day);
        const { person, all } = usageOf(db, use.what, use.day, who);
        if (person >= use.perPerson) return { ok: false as const, limit: 'person' as const };
        if (all >= use.perDay) return { ok: false as const, limit: 'all' as const };
        db.prepare(
          `INSERT INTO usage (what, day, who, count) VALUES (?, ?, ?, 1)
           ON CONFLICT (what, day, who) DO UPDATE SET count = usage.count + 1`,
        ).run(use.what, use.day, who);
        return { ok: true as const };
      }),
    giveBack: (use) =>
      this.#write('counting a use', (db) => {
        db.prepare(
          'UPDATE usage SET count = count - 1 WHERE what = ? AND day = ? AND who = ? AND count > 0',
        ).run(use.what, use.day, whoOf(use.who));
      }),
    count: (use) => this.#read('reading the counts', (db) => usageOf(db, use.what, use.day, whoOf(use.who))),
  };

  readonly journal: Store['journal'] = {
    add: (entry, keep) =>
      this.#write('keeping an error', (db) => {
        const backend = entry.backend.slice(0, MAX_JOURNAL_BACKEND_CHARS);
        const message = entry.message.slice(0, MAX_JOURNAL_MESSAGE_CHARS);
        db.prepare('INSERT INTO error_journal (backend, at, message) VALUES (?, ?, ?)').run(
          backend,
          entry.at.slice(0, 40),
          message,
        );
        // Too old, then too many of one backend, then too many backends (the one longest quiet goes first).
        db.prepare('DELETE FROM error_journal WHERE at < ?').run(keep.notBefore);
        db.prepare(
          `DELETE FROM error_journal WHERE backend = ? AND id NOT IN (
             SELECT id FROM error_journal WHERE backend = ? ORDER BY id DESC LIMIT ?)`,
        ).run(backend, backend, Math.max(1, keep.perBackend));
        db.prepare(
          `DELETE FROM error_journal WHERE backend NOT IN (
             SELECT backend FROM error_journal GROUP BY backend ORDER BY MAX(id) DESC LIMIT ?)`,
        ).run(Math.max(1, keep.backends));
      }),
    list: (notBefore) =>
      this.#read('reading the errors', (db) =>
        db
          .prepare('SELECT backend, at, message FROM error_journal WHERE at >= ? ORDER BY id LIMIT ?')
          .all(notBefore, MAX_JOURNAL_ROWS)
          .map((row) => ({
            backend: text(row.backend, MAX_JOURNAL_BACKEND_CHARS),
            at: text(row.at, 40),
            message: text(row.message, MAX_JOURNAL_MESSAGE_CHARS),
          })),
      ),
  };

  readonly tokens: Store['tokens'] = {
    create: (token, by) => {
      const label = typeof token.label === 'string' ? token.label.trim() : '';
      if (label === '' || label.length > MAX_TOKEN_LABEL_CHARS || !TOKEN_KINDS.includes(token.kind)) {
        throw new StoreError('damaged', 'A token needs a label and a kind.');
      }
      if (!/^[0-9a-f]{64}$/.test(token.hash) || !/^[A-Za-z0-9]{6,24}$/.test(token.id)) {
        throw new StoreError('damaged', 'A token needs a public id and the SHA-256 of its secret.');
      }
      if (token.cidrs.length > MAX_TOKEN_CIDRS) {
        throw new StoreError('too-many', `A token may name at most ${MAX_TOKEN_CIDRS} source ranges.`);
      }
      const actor = actorOf(by.name, by.email);
      return this.#write('making a token', (db) => {
        const count = Number(db.prepare('SELECT COUNT(*) AS n FROM api_tokens').get()?.n ?? 0);
        if (count >= MAX_TOKENS) {
          throw new StoreError(
            'too-many',
            `The store keeps at most ${MAX_TOKENS} tokens: delete none, revoke and wait for the old to expire.`,
          );
        }
        const at = this.#now().toISOString();
        db.prepare(
          `INSERT INTO api_tokens (id, kind, label, scopes, hash, created_at, created_by_name, created_by_email,
             expires_at, rate_per_minute, cidrs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          token.id,
          token.kind,
          label,
          JSON.stringify(token.scopes),
          token.hash,
          at,
          actor.name,
          actor.email,
          token.expiresAt,
          token.ratePerMinute,
          JSON.stringify(token.cidrs),
        );
        // Who, which token and what it may do. The row never held the secret, and neither does this.
        this.#event(
          db,
          {
            action: token.kind === 'scim' ? 'scim.token-created' : 'token.created',
            by: actor,
            target: token.id,
            detail: {
              label,
              kind: token.kind,
              scopes: token.scopes.join(','),
              expiresAt: token.expiresAt,
            },
          },
          at,
        );
        const row = db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(token.id);
        return tokenOf(row as Record<string, unknown>);
      });
    },

    list: () =>
      this.#read('listing the tokens', (db) =>
        db
          .prepare(`SELECT * FROM api_tokens ORDER BY created_at DESC, id LIMIT ${MAX_TOKENS}`)
          .all()
          .map(tokenOf),
      ),

    find: (hash) => {
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return null;
      return this.#read('finding a token', (db) => {
        const row = db.prepare('SELECT * FROM api_tokens WHERE hash = ?').get(hash);
        return row ? tokenOf(row) : null;
      });
    },

    markUsed: (id, at) => {
      // A store opened to read cannot note a use: the use is still allowed, and nothing is written.
      if (this.#readOnly) return { first: false };
      return this.#write("noting a token's use", (db) => {
        const row = db
          .prepare('SELECT first_used_at, label, kind, scopes FROM api_tokens WHERE id = ?')
          .get(id);
        if (!row) return { first: false };
        const first = row.first_used_at === null;
        db.prepare(
          'UPDATE api_tokens SET last_used_at = ?, first_used_at = COALESCE(first_used_at, ?) WHERE id = ?',
        ).run(at, at, id);
        if (first) {
          this.#event(
            db,
            {
              action: 'token.first-used',
              by: { name: `Token ${id}`, email: '' },
              target: id,
              detail: { label: text(row.label, MAX_TOKEN_LABEL_CHARS), kind: text(row.kind, 10) },
            },
            at,
          );
        }
        return { first };
      });
    },

    revoke: (id, by, at) =>
      this.#write('revoking a token', (db) => {
        const when = at ?? this.#now().toISOString();
        const actor = actorOf(by.name, by.email);
        const row = db
          .prepare('SELECT label, kind FROM api_tokens WHERE id = ? AND revoked_at IS NULL')
          .get(id);
        if (!row) return false;
        db.prepare(
          'UPDATE api_tokens SET revoked_at = ?, revoked_by_name = ?, revoked_by_email = ? WHERE id = ?',
        ).run(when, actor.name, actor.email, id);
        this.#event(
          db,
          {
            action: row.kind === 'scim' ? 'scim.token-revoked' : 'token.revoked',
            by: actor,
            target: id,
            detail: { label: text(row.label, MAX_TOKEN_LABEL_CHARS), kind: text(row.kind, 10) },
          },
          when,
        );
        return true;
      }),

    countActive: (kind, now) =>
      this.#read('counting tokens', (db) =>
        Number(
          db
            .prepare(
              'SELECT COUNT(*) AS n FROM api_tokens WHERE kind = ? AND revoked_at IS NULL AND expires_at > ?',
            )
            .get(kind, now)?.n ?? 0,
        ),
      ),
  };

  readonly jobs: Store['jobs'] = {
    create: (job, maxActive, at) =>
      this.#write('queueing a job', (db) => {
        const active = Number(
          db.prepare("SELECT COUNT(*) AS n FROM agent_jobs WHERE state IN ('queued', 'running')").get()?.n ??
            0,
        );
        if (active >= maxActive) return null;
        // Finished jobs beyond the newest MAX_JOBS_KEPT go, whatever the retention says.
        db.prepare(
          `DELETE FROM agent_jobs WHERE state IN ('done', 'failed', 'cancelled') AND id NOT IN (
             SELECT id FROM agent_jobs WHERE state IN ('done', 'failed', 'cancelled')
             ORDER BY created_at DESC, rowid DESC LIMIT ?)`,
        ).run(MAX_JOBS_KEPT);
        const id = randomUUID();
        db.prepare(
          `INSERT INTO agent_jobs (id, kind, subject, state, who, who_name, created_at)
           VALUES (?, ?, ?, 'queued', ?, ?, ?)`,
        ).run(
          id,
          job.kind.slice(0, 60),
          job.subject.slice(0, MAX_JOB_SUBJECT_CHARS),
          job.who === null ? null : whoOf(job.who),
          job.who === null ? '' : job.name.slice(0, MAX_JOB_NAME_CHARS),
          at.slice(0, 40),
        );
        return jobOf(db.prepare('SELECT * FROM agent_jobs WHERE id = ?').get(id));
      }),
    get: (id) =>
      this.#read('reading a job', (db) => jobOf(db.prepare('SELECT * FROM agent_jobs WHERE id = ?').get(id))),
    list: (filter = {}) =>
      this.#read('reading the jobs', (db) => {
        const where: string[] = [];
        const values: (string | number)[] = [];
        if (filter.kind !== undefined) {
          where.push('kind = ?');
          values.push(filter.kind);
        }
        if (filter.subject !== undefined) {
          where.push('subject = ?');
          values.push(filter.subject);
        }
        if (filter.who !== undefined) {
          where.push('who = ?');
          values.push(whoOf(filter.who));
        }
        if (filter.state !== undefined) {
          where.push('state = ?');
          values.push(filter.state);
        }
        const limit = Math.min(200, Math.max(1, Math.trunc(filter.limit ?? 50)));
        return db
          .prepare(
            `SELECT * FROM agent_jobs ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
             ORDER BY created_at DESC, rowid DESC LIMIT ?`,
          )
          .all(...values, limit)
          .flatMap((row) => {
            const job = jobOf(row);
            return job ? [job] : [];
          });
      }),
    start: (id, owner, at) =>
      this.#write('starting a job', (db) => {
        const done = db
          .prepare(
            "UPDATE agent_jobs SET state = 'running', owner = ?, started_at = ? WHERE id = ? AND state = 'queued'",
          )
          .run(owner.slice(0, 80), at.slice(0, 40), id);
        return Number(done.changes) === 1;
      }),
    finish: (id, outcome, at) =>
      this.#write('finishing a job', (db) => {
        const done = db
          .prepare(
            `UPDATE agent_jobs SET state = ?, finished_at = ?, reason = ?, result = ?
             WHERE id = ? AND state IN ('queued', 'running')`,
          )
          .run(
            outcome.state,
            at.slice(0, 40),
            outcome.state === 'done' ? null : outcome.reason.slice(0, MAX_JOB_REASON_CHARS),
            outcome.state === 'done' ? outcome.result : null,
            id,
          );
        return Number(done.changes) === 1;
      }),
    cancel: (id, reason, at) =>
      this.#write('cancelling a job', (db) => {
        const row = db.prepare('SELECT state FROM agent_jobs WHERE id = ?').get(id);
        if (row === undefined) return 'missing' as const;
        if (row.state === 'queued') {
          db.prepare(
            "UPDATE agent_jobs SET state = 'cancelled', finished_at = ?, reason = ? WHERE id = ? AND state = 'queued'",
          ).run(at.slice(0, 40), reason.slice(0, MAX_JOB_REASON_CHARS), id);
          return 'cancelled' as const;
        }
        if (row.state === 'running') {
          db.prepare('UPDATE agent_jobs SET cancel_requested = 1 WHERE id = ?').run(id);
          return 'requested' as const;
        }
        return 'finished' as const;
      }),
    cancelRequested: (id) =>
      this.#read(
        'reading a job',
        (db) =>
          Number(db.prepare('SELECT cancel_requested AS c FROM agent_jobs WHERE id = ?').get(id)?.c ?? 0) ===
          1,
      ),
    owns: (id, who) =>
      this.#read(
        'reading a job',
        (db) =>
          db.prepare('SELECT 1 AS one FROM agent_jobs WHERE id = ? AND who = ?').get(id, whoOf(who)) !==
          undefined,
      ),
    failOrphans: (owner, reason, at) =>
      this.#write('failing jobs left by a stopped process', (db) => {
        const done = db
          .prepare(
            `UPDATE agent_jobs SET state = 'failed', finished_at = ?, reason = ?
             WHERE state IN ('queued', 'running') AND (owner IS NULL OR owner <> ?)`,
          )
          .run(at.slice(0, 40), reason.slice(0, MAX_JOB_REASON_CHARS), owner.slice(0, 80));
        return Number(done.changes);
      }),
    purge: (notBefore) =>
      this.#write('removing old jobs', (db) =>
        Number(
          db
            .prepare(
              "DELETE FROM agent_jobs WHERE state IN ('done', 'failed', 'cancelled') AND finished_at < ?",
            )
            .run(notBefore).changes,
        ),
      ),
    counts: () =>
      this.#read('counting the jobs', (db) => {
        const n = (state: string) =>
          Number(db.prepare('SELECT COUNT(*) AS n FROM agent_jobs WHERE state = ?').get(state)?.n ?? 0);
        return { queued: n('queued'), running: n('running') };
      }),
  };

  close(): void {
    const db = this.#db;
    this.#db = null;
    try {
      db?.close();
    } catch {
      // Already closed, or never properly open: either way there is nothing left to release.
    }
  }
}

/** What a secret is sealed as: its purpose and its name together, so neither can be changed apart from the value. */
const sealedAs = (name: string, purpose: SecretPurpose): string => `secret:${purpose}:${name}`;

const isPersonId = (who: unknown): who is string =>
  typeof who === 'string' && who.length >= 1 && who.length <= MAX_PERSON_ID_CHARS;

/** A person as their own value is filed: a hash of exactly the id the identity provider gave. */
const personOf = (who: string): string => createHash('sha256').update(`person:${who}`).digest('hex');

/**
 * What a person's value is sealed as: the purpose and the person as the table files them (the hash
 * of their id), so that a change of the store's key can seal every row again from what the file
 * holds. The prefix is not one any secret of the vault is sealed under ("secret:..."), so neither
 * opens as the other.
 */
const personSealedAs = (hashed: string, purpose: PersonPurpose): string => `person-v2:${purpose}:${hashed}`;
/** How a value was sealed before that: under the person's own id, which the file does not hold. Read, never written. */
const legacyPersonSealedAs = (who: string, purpose: PersonPurpose): string => `person:${purpose}:${who}`;

/** A person as the counts keep them: a hash of exactly what the identity provider gave, so nothing of them is kept. */
const whoOf = (who: string): string => createHash('sha256').update(`who:${who}`).digest('hex');

function usageOf(db: Db, what: string, day: string, who: string): { person: number; all: number } {
  const person = db
    .prepare('SELECT count AS n FROM usage WHERE what = ? AND day = ? AND who = ?')
    .get(what, day, who);
  const all = db
    .prepare('SELECT COALESCE(SUM(count), 0) AS n FROM usage WHERE what = ? AND day = ?')
    .get(what, day);
  return { person: Number(person?.n ?? 0), all: Number(all?.n ?? 0) };
}

/** A row of agent_jobs as the store hands it out; null for a row that is not one. */
function jobOf(row: Record<string, unknown> | undefined): JobRecord | null {
  if (row === undefined) return null;
  const state = String(row.state);
  if (!(JOB_STATES as readonly string[]).includes(state)) return null;
  const maybe = (value: unknown, max: number): string | null =>
    value === null || value === undefined ? null : text(value, max);
  return {
    id: text(row.id, 80),
    kind: text(row.kind, 60),
    subject: text(row.subject, MAX_JOB_SUBJECT_CHARS),
    state: state as JobState,
    name: text(row.who_name, MAX_JOB_NAME_CHARS),
    scheduled: row.who === null,
    createdAt: text(row.created_at, 40),
    startedAt: maybe(row.started_at, 40),
    finishedAt: maybe(row.finished_at, 40),
    cancelRequested: Number(row.cancel_requested) === 1,
    reason: maybe(row.reason, MAX_JOB_REASON_CHARS),
    result: maybe(row.result, MAX_JOB_RESULT_CHARS),
  };
}

const KEY_CHECK = 'rangefinder';

/** Brings a database up to this code's schema, or says why it will not be touched. */
function prepare(db: DatabaseSync, options: OpenStoreOptions): void {
  const readOnly = options.readOnly === true;
  db.exec(`PRAGMA busy_timeout = ${WRITE_BUSY_TIMEOUT_MS}`);
  // What is deleted (a secret, an override) is overwritten in the file, not merely unlinked.
  db.exec('PRAGMA secure_delete = ON');
  // Nothing in a store's own schema runs code; a file from elsewhere is not allowed to either.
  db.exec('PRAGMA trusted_schema = OFF');
  if (!readOnly) db.exec('BEGIN IMMEDIATE');
  try {
    const applicationId = Number(db.prepare('PRAGMA application_id').get()?.application_id ?? 0);
    const tables = Number(
      db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get()?.n ?? 0,
    );
    const fresh = applicationId === 0 && tables === 0;
    if (!fresh && applicationId !== APPLICATION_ID) {
      throw new StoreError(
        'not-a-store',
        'The store file is a database that Rangefinder did not make. It has not been changed: point store.path at a file of its own.',
      );
    }
    if (fresh && readOnly) {
      throw new StoreError(
        'absent',
        'The store has not been made yet: it is made when the server first starts.',
      );
    }
    if (!fresh) {
      // Cheap for a file this small, and the difference between a clear refusal and a crash later.
      const check = db.prepare('PRAGMA quick_check(1)').get();
      if (check?.quick_check !== 'ok') throw Object.assign(new Error('quick_check'), { errcode: 11 });
    }
    if (fresh) {
      db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
      db.exec('CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    }
    const has = (table: string): boolean =>
      db.prepare("SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
      undefined;
    const missingTables = (tables: readonly string[]): StoreError | null => {
      const missing = tables.filter((table) => !has(table));
      return missing.length === 0
        ? null
        : new StoreError(
            'damaged',
            `The store file is missing tables it should have (${missing.join(', ')}). It has not been changed: restore it from a backup, or move it aside to start an empty one.`,
          );
    };
    const noRecord = missingTables(['migrations']);
    if (noRecord) throw noRecord;
    const versions = db
      .prepare('SELECT COUNT(*) AS n, MIN(version) AS low, MAX(version) AS high FROM migrations')
      .get();
    const current = fresh ? 0 : Number(versions?.high);
    if (!fresh && (Number(versions?.n) === 0 || !Number.isInteger(current) || Number(versions?.low) < 1)) {
      throw new StoreError(
        'damaged',
        'The store file records a schema version that makes no sense, so what is in it cannot be trusted. It has not been changed: restore it from a backup, or move it aside to start an empty one.',
      );
    }
    if (current > STORE_SCHEMA_VERSION) {
      throw new StoreError(
        'newer',
        `The store was written by a newer version of Rangefinder than this one (its schema is version ${current}; this one knows up to ${STORE_SCHEMA_VERSION}). It has not been changed: run the newer version, or restore a backup made by this one.`,
      );
    }
    if (!fresh) {
      const gone = missingTables([
        ...TABLES,
        ...TABLES_SINCE.filter((since) => since.version <= current).map((since) => since.table),
      ]);
      if (gone) throw gone;
    }
    if (current < STORE_SCHEMA_VERSION && readOnly) {
      throw new StoreError(
        'absent',
        'The store is from an older version and has not been brought up to date yet: start the server once.',
      );
    }
    const now = (options.now ?? (() => new Date()))().toISOString();
    for (const migration of MIGRATIONS) {
      if (migration.version <= current) continue;
      db.exec(migration.sql);
      db.prepare('INSERT INTO migrations (version, applied_at) VALUES (?, ?)').run(migration.version, now);
    }
    if (!readOnly) {
      // Proof that the file can be written, found out now and not when an admin first presses
      // Save: a store on a read-only volume would otherwise look healthy until then.
      db.prepare(
        "INSERT INTO meta (name, value) VALUES ('opened', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
      ).run(Buffer.from(now, 'utf8'));
    }
    if (options.key) {
      // A value sealed when the store was first given a key: the wrong key is found out here, at
      // start-up, and not later when a secret is needed and cannot be read.
      const row = db.prepare("SELECT value FROM meta WHERE name = 'key-check'").get();
      if (row === undefined) {
        if (!readOnly) {
          db.prepare("INSERT INTO meta (name, value) VALUES ('key-check', ?)").run(
            seal(options.key, 'meta:key-check', KEY_CHECK),
          );
        }
      } else if (
        !(row.value instanceof Uint8Array) ||
        open(options.key, 'meta:key-check', row.value) !== KEY_CHECK
      ) {
        throw new StoreError(
          'wrong-key',
          'The key is not the one this store was made with. Nothing has been changed: set the key the store was made with. Without it the secrets in the store cannot be read by anyone.',
        );
      }
    }
    if (!readOnly) db.exec('COMMIT');
  } catch (error) {
    if (!readOnly) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The transaction never began, or is already gone.
      }
    }
    throw error;
  }
}

function openDatabase(location: string, options: OpenStoreOptions): Store {
  const readOnly = options.readOnly === true;
  let db: DatabaseSync | null = null;
  try {
    db = options.open
      ? options.open(location, { readOnly })
      : new (sqlite().DatabaseSync)(location, { readOnly });
    prepare(db, options);
    return new SqliteStore(db, options);
  } catch (error) {
    try {
      db?.close();
    } catch {
      // Nothing was open.
    }
    throw storeError(error, 'opening it');
  }
}

/**
 * Opens the store kept in a file, making it when it is not there.
 *
 * The file is made readable by its owner alone before anything is put in it. Journalling is left
 * as SQLite's default (a rollback journal, not WAL): writes are a handful a day, and one file is
 * simpler to back up and to keep private than three.
 */
export function openStore(options: OpenStoreOptions): Store {
  const { path } = options;
  const readOnly = options.readOnly === true;
  if (!isAbsolute(path) || /[\u0000-\u001f]/.test(path)) {
    throw new StoreError('unreadable', 'The store path must be an absolute path to a file.');
  }
  let exists = false;
  try {
    // lstat, not stat: the path itself is looked at, never what a link at it points to.
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      throw new StoreError(
        'unreadable',
        `The store path ${path} is a symbolic link. The store holds secrets and is opened only at a path that is the file itself: give the real path.`,
      );
    }
    if (!stat.isFile()) throw new StoreError('unreadable', `The store path ${path} is not a file.`);
    exists = true;
  } catch (error) {
    if (error instanceof StoreError) throw error;
    const code = (error as { code?: string } | null)?.code;
    if (code === 'EACCES' || code === 'EPERM') {
      throw new StoreError(
        'unreadable',
        `The store file ${path} cannot be looked at: permission was refused on its directory.`,
      );
    }
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      throw new StoreError('unreadable', `The store file ${path} cannot be read.`);
    }
  }
  if (!exists) {
    if (readOnly) {
      throw new StoreError(
        'absent',
        'The store has not been made yet: it is made when the server first starts.',
      );
    }
    try {
      // "x": never over a file, or through a link, that appeared in the meantime. It holds
      // secrets, so it is its owner's alone from the first byte.
      closeSync(openSync(path, 'wx', 0o600));
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
        throw new StoreError(
          'unreadable',
          `The store file ${path} cannot be made: permission was refused. Its directory must be writable by the user Rangefinder runs as.`,
        );
      }
      if (code !== 'EEXIST') {
        throw new StoreError(
          'unreadable',
          `The store file ${path} cannot be made: its directory must exist and be writable by Rangefinder.`,
        );
      }
    }
  }
  const store = openDatabase(path, options);
  if (!readOnly) {
    try {
      // Every time, whatever its mode was: a file made wider by hand or by a restore is narrowed again.
      chmodSync(path, 0o600);
    } catch {
      // Not ours to change: it is still used, and "rangefinder check" says what its mode is.
    }
  }
  return store;
}

/** The same store, kept in memory and gone when closed. For tests. */
export function openMemoryStore(options: Omit<OpenStoreOptions, 'path' | 'readOnly'>): Store {
  return openDatabase(':memory:', { ...options, path: ':memory:' });
}

// ---------------------------------------------------------------------------------------------
// Changing the key a store is sealed under
// ---------------------------------------------------------------------------------------------

/**
 * Every place in a store's file where a value is sealed under the store's key. `rotateStoreKey` seals
 * each of them again, and a test (sqlite-store-rotate.test.ts) fails when the schema has a binary
 * column that is in neither this list nor `UNSEALED_COLUMNS`, or a new call to the seal function appears
 * that is not counted. Adding a sealed column therefore means adding it here and to `rotateStoreKey`.
 */
export const SEALED_COLUMNS: readonly { table: string; column: string; metaName?: string; what: string }[] = [
  { table: 'secrets', column: 'sealed', what: "the vault's secrets" },
  { table: 'people', column: 'sealed', what: "each person's own tokens" },
  { table: 'meta', column: 'value', metaName: 'key-check', what: "the check that a key is the store's key" },
];

/** Binary columns that hold nothing sealed: named so that the test can tell them from a column someone forgot. */
export const UNSEALED_COLUMNS: readonly { table: string; column: string; metaName?: string; what: string }[] =
  [
    {
      table: 'meta',
      column: 'value',
      metaName: 'opened',
      what: 'the time the file was last opened for writing',
    },
  ];

export interface StoreKeyRotation {
  dryRun: boolean;
  /** The store was already sealed under the new key (an earlier rotation got as far as this file): nothing was changed. */
  alreadySealed: boolean;
  /** Vault secrets sealed again (or, for a dry run, that would be). */
  secrets: number;
  /** People's own tokens sealed again. */
  people: number;
  /** People's own tokens that were sealed in the first way, under an id the file does not keep, so they cannot be sealed again: removed (or, for a dry run, that would be). The people connect again. */
  peopleDropped: number;
  /** Whether the file was rewritten with VACUUM afterwards, so that free pages no longer hold the old ciphertext. */
  vacuumed: boolean;
}

export interface RotateStoreKeyOptions {
  path: string;
  oldKey: Buffer;
  newKey: Buffer;
  /** Check everything and change nothing: the file is opened for reading only. */
  dryRun?: boolean;
  now?: () => Date;
  /** For tests: called inside the transaction after the new values were written and checked, before it commits. Throw to stop. */
  beforeCommit?: () => void;
  /** For tests: called after the commit, before the file is rewritten. */
  afterCommit?: () => void;
}

/** Whether a store file is there. Refuses what is not a plain file, as `openStore` does. */
function storeFileExists(path: string): boolean {
  if (!isAbsolute(path) || /[\u0000-\u001f]/.test(path)) {
    throw new StoreError('unreadable', 'The store path must be an absolute path to a file.');
  }
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      throw new StoreError('unreadable', `The store path ${path} is a symbolic link: give the real path.`);
    }
    if (!stat.isFile()) throw new StoreError('unreadable', `The store path ${path} is not a file.`);
    return true;
  } catch (error) {
    if (error instanceof StoreError) throw error;
    const code = (error as { code?: string } | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw new StoreError('unreadable', `The store file ${path} cannot be looked at.`);
  }
}

/**
 * Whether `key` is the key a store file was sealed under, by its key check, reading only. "absent":
 * no file. "unchecked": a file that was never opened with a key, so it holds nothing sealed.
 */
export function storeOpensWith(path: string, key: Buffer): 'yes' | 'no' | 'absent' | 'unchecked' {
  if (!storeFileExists(path)) return 'absent';
  let db: DatabaseSync | null = null;
  try {
    db = new (sqlite().DatabaseSync)(path, { readOnly: true });
    db.exec(`PRAGMA busy_timeout = ${WRITE_BUSY_TIMEOUT_MS}`);
    const applicationId = Number(db.prepare('PRAGMA application_id').get()?.application_id ?? 0);
    if (applicationId !== APPLICATION_ID) {
      throw new StoreError('not-a-store', 'The file is a database that Rangefinder did not make.');
    }
    const row = db.prepare("SELECT value FROM meta WHERE name = 'key-check'").get();
    if (row === undefined) return 'unchecked';
    return row.value instanceof Uint8Array && open(key, 'meta:key-check', row.value) === KEY_CHECK
      ? 'yes'
      : 'no';
  } catch (error) {
    throw storeError(error, 'checking its key');
  } finally {
    try {
      db?.close();
    } catch {
      // Already closed.
    }
  }
}

const digestOf = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/**
 * Seals everything in a store's file that is sealed under `oldKey` again under `newKey`, in ONE
 * transaction: every secret, every person's token and the key check change together or not at all.
 * Before the commit each new value is read back from the file, opened with the new key and compared
 * with what it was; a mismatch rolls the whole change back.
 *
 * It can be run again after any failure. A file whose key check already opens with the new key was
 * sealed by an earlier run and is left as it is. A value that does not open with the old key stops
 * the run (nothing changed): the store is damaged there, or `oldKey` is not its key.
 *
 * After the commit the file is rewritten with VACUUM, so that free pages do not keep the old
 * ciphertext. That cannot reach a journal file the operating system has since deleted, or a copy of
 * the volume: it is a reduction, not a guarantee.
 */
export function rotateStoreKey(options: RotateStoreKeyOptions): StoreKeyRotation {
  const { path, oldKey, newKey } = options;
  const dryRun = options.dryRun === true;
  if (oldKey.length !== 32 || newKey.length !== 32) {
    throw new StoreError('unreadable', 'A store key must be 32 bytes.');
  }
  if (oldKey.equals(newKey)) {
    throw new StoreError('unreadable', 'The new store key is the same as the current one.');
  }
  if (!storeFileExists(path)) {
    throw new StoreError('absent', 'The store has not been made yet, so there is nothing to seal again.');
  }
  let db: DatabaseSync | null = null;
  let committed = false;
  const result: StoreKeyRotation = {
    dryRun,
    alreadySealed: false,
    secrets: 0,
    people: 0,
    peopleDropped: 0,
    vacuumed: false,
  };
  try {
    db = new (sqlite().DatabaseSync)(path, { readOnly: dryRun });
    // `prepare` brings an older file up to date (a real run) or refuses one that is not (a dry run), and
    // checks nothing about the key: that is done below, against both keys.
    prepare(db, {
      path,
      key: null,
      schemas: new Map(),
      readOnly: dryRun,
      ...(options.now ? { now: options.now } : {}),
    });
    db.exec(dryRun ? 'BEGIN' : 'BEGIN IMMEDIATE');
    try {
      const check = db.prepare("SELECT value FROM meta WHERE name = 'key-check'").get();
      let sealedUnder: 'old' | 'new' | 'none';
      if (check === undefined) sealedUnder = 'none';
      else if (!(check.value instanceof Uint8Array)) sealedUnder = 'none';
      else if (open(oldKey, 'meta:key-check', check.value) === KEY_CHECK) sealedUnder = 'old';
      else if (open(newKey, 'meta:key-check', check.value) === KEY_CHECK) sealedUnder = 'new';
      else {
        throw new StoreError(
          'wrong-key',
          'The current store key is not the one this store was made with. Nothing was changed.',
        );
      }
      const secretRows = db
        .prepare('SELECT name, sealed, purpose FROM secrets ORDER BY name LIMIT ?')
        .all(MAX_SECRETS + 1);
      const peopleRows = db
        .prepare('SELECT who, purpose, sealed FROM people ORDER BY who, purpose LIMIT ?')
        .all(MAX_PEOPLE + 1);
      if (secretRows.length > MAX_SECRETS || peopleRows.length > MAX_PEOPLE) {
        throw new StoreError(
          'damaged',
          'The store holds more sealed values than it ever lets be kept. Nothing was changed.',
        );
      }
      if (sealedUnder === 'none' && (secretRows.length > 0 || peopleRows.length > 0)) {
        throw new StoreError(
          'damaged',
          'The store holds sealed values but no key check, so its key cannot be told. Nothing was changed.',
        );
      }
      // Work out every new value first, from what the file holds now. Nothing is written until all are known.
      const from = sealedUnder === 'new' ? newKey : oldKey;
      const secrets: { name: string; plain: string; purpose: SecretPurpose; sealed: Buffer }[] = [];
      for (const row of secretRows) {
        const name = String(row.name);
        const purpose: SecretPurpose = isSecretPurpose(row.purpose) ? row.purpose : 'other';
        const sealed = row.sealed instanceof Uint8Array ? row.sealed : null;
        let plain = sealed ? open(from, sealedAs(name, purpose), sealed) : null;
        if (plain === null && purpose === 'other' && sealed) plain = open(from, `secret:${name}`, sealed);
        if (plain === null) {
          throw new StoreError(
            'unreadable',
            `The secret ${name} could not be read with the current store key: it was not sealed under this name with this key, or it has been changed. Delete it or set it again, then try again. Nothing was changed.`,
          );
        }
        secrets.push({ name, plain, purpose, sealed: seal(newKey, sealedAs(name, purpose), plain) });
      }
      const people: { who: string; purpose: PersonPurpose; plain: string; sealed: Buffer }[] = [];
      let dropped = 0;
      const droppedKeys: { who: string; purpose: string }[] = [];
      for (const row of peopleRows) {
        const who = String(row.who);
        const purpose = row.purpose;
        const sealed = row.sealed instanceof Uint8Array ? row.sealed : null;
        const plain =
          sealed && isPersonPurpose(purpose) ? open(from, personSealedAs(who, purpose), sealed) : null;
        if (plain === null || !isPersonPurpose(purpose)) {
          // Sealed under an id that the file does not keep (before person values were sealed under the hash), or damaged.
          dropped += 1;
          droppedKeys.push({ who, purpose: String(purpose) });
          continue;
        }
        people.push({ who, purpose, plain, sealed: seal(newKey, personSealedAs(who, purpose), plain) });
      }
      result.secrets = secrets.length;
      result.people = people.length;
      result.peopleDropped = dropped;
      result.alreadySealed = sealedUnder === 'new';
      if (sealedUnder === 'new') {
        // An earlier run got here: the values opened with the new key above, and nothing is left to do.
        result.peopleDropped = 0;
        db.exec('ROLLBACK');
        return result;
      }
      if (dryRun) {
        db.exec('ROLLBACK');
        return result;
      }
      for (const one of secrets) {
        db.prepare('UPDATE secrets SET sealed = ? WHERE name = ?').run(one.sealed, one.name);
      }
      for (const one of people) {
        db.prepare('UPDATE people SET sealed = ? WHERE who = ? AND purpose = ?').run(
          one.sealed,
          one.who,
          one.purpose,
        );
      }
      for (const gone of droppedKeys) {
        db.prepare('DELETE FROM people WHERE who = ? AND purpose = ?').run(gone.who, gone.purpose);
      }
      const checkValue = seal(newKey, 'meta:key-check', KEY_CHECK);
      db.prepare(
        "INSERT INTO meta (name, value) VALUES ('key-check', ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
      ).run(checkValue);
      // Read back from the file, opened with the new key, and the same as before: or nothing is kept.
      const after = db.prepare("SELECT value FROM meta WHERE name = 'key-check'").get();
      if (
        !(after?.value instanceof Uint8Array) ||
        open(newKey, 'meta:key-check', after.value) !== KEY_CHECK
      ) {
        throw new StoreError('wrong-key', 'The new key did not open the check value. Nothing was changed.');
      }
      for (const one of secrets) {
        const row = db.prepare('SELECT sealed FROM secrets WHERE name = ?').get(one.name);
        const back =
          row?.sealed instanceof Uint8Array
            ? open(newKey, sealedAs(one.name, one.purpose), row.sealed)
            : null;
        if (back === null || digestOf(back) !== digestOf(one.plain)) {
          throw new StoreError(
            'wrong-key',
            `The secret ${one.name} did not open with the new key after it was sealed. Nothing was changed.`,
          );
        }
      }
      for (const one of people) {
        const row = db
          .prepare('SELECT sealed FROM people WHERE who = ? AND purpose = ?')
          .get(one.who, one.purpose);
        const back =
          row?.sealed instanceof Uint8Array
            ? open(newKey, personSealedAs(one.who, one.purpose), row.sealed)
            : null;
        if (back === null || digestOf(back) !== digestOf(one.plain)) {
          throw new StoreError(
            'wrong-key',
            "A person's value did not open with the new key after it was sealed. Nothing was changed.",
          );
        }
      }
      // Nothing may be left that only the old key opens.
      const leftSecrets = db.prepare('SELECT COUNT(*) AS n FROM secrets').get();
      const leftPeople = db.prepare('SELECT COUNT(*) AS n FROM people').get();
      if (Number(leftSecrets?.n) !== secrets.length || Number(leftPeople?.n) !== people.length) {
        throw new StoreError(
          'damaged',
          'The number of sealed values changed while they were sealed again. Nothing was changed.',
        );
      }
      options.beforeCommit?.();
      db.exec('COMMIT');
      committed = true;
    } catch (error) {
      if (!committed) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Already ended.
        }
      }
      throw error;
    }
    options.afterCommit?.();
    try {
      // Free pages may still hold the old ciphertext (secure_delete overwrites what was deleted, not every page an update left behind).
      db.exec('VACUUM');
      result.vacuumed = true;
    } catch {
      // The rotation is done; the file is only not rewritten. Said in the result.
    }
    return result;
  } catch (error) {
    throw storeError(error, 'sealing it again');
  } finally {
    try {
      db?.close();
    } catch {
      // Already closed.
    }
  }
}

/** What the Postgres store (pg-store.ts) shares with this one: the same tables, and the same proof of the key. */
export const SHARED_WITH_POSTGRES = {
  tables: TABLES,
  tablesSince: TABLES_SINCE,
  keyCheck: KEY_CHECK,
  migrations: MIGRATIONS,
} as const;
