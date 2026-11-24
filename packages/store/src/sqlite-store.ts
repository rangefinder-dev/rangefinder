import { createHash } from 'node:crypto';
import { chmodSync, closeSync, lstatSync, openSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { open, seal } from './seal.js';
import {
  type Actor,
  type AuditAction,
  type AuditEntry,
  DEFAULT_AUDIT_LISTED,
  isPersonPurpose,
  isSecretName,
  isSecretPurpose,
  MAX_ACTOR_EMAIL_CHARS,
  MAX_ACTOR_NAME_CHARS,
  MAX_AUDIT_KEPT,
  MAX_AUDIT_LISTED,
  MAX_PEOPLE,
  MAX_PERSON_ID_CHARS,
  MAX_SECRET_VALUE_BYTES,
  MAX_SECRETS,
  MAX_SETTING_JSON_CHARS,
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
  VaultError,
} from './store.js';

/** The newest schema this code knows. A store that names a later one is refused, never guessed at. */
export const STORE_SCHEMA_VERSION = 4;

/** "RFND", so that a store is told from any other SQLite file before anything in it is believed. */
const APPLICATION_ID = 0x52464e44;
/**
 * How long to wait for another process that holds the file. A read is asked on every request, so
 * it gives up quickly: a file locked from outside must cost a short wait, not a hung server. A
 * write is a person pressing Save, and may wait longer; it is still bounded.
 */
const READ_BUSY_TIMEOUT_MS = 250;
const WRITE_BUSY_TIMEOUT_MS = 3000;
const TABLES = ['meta', 'settings', 'secrets', 'audit'] as const;
/** Tables added by a later version: looked for only once that version's migration has run. */
const TABLES_SINCE: readonly { version: number; table: string }[] = [
  { version: 3, table: 'usage' },
  { version: 4, table: 'people' },
];
/** No deployment has this many settings; a file that says so is not read without end. */
const MAX_SETTING_ROWS = 1000;
const MAX_ISSUES = 10;
const MAX_ISSUE_CHARS = 300;

/**
 * The history cannot be rewritten: a change to a row is refused by the database itself, and so is
 * the deletion of any of the newest MAX_AUDIT_KEPT rows. Only rows older than those can go, which
 * is what keeps the file from growing without end (version 2).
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
        WHEN OLD.id > (SELECT MAX(id) FROM audit) - ${MAX_AUDIT_KEPT}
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

class SqliteStore implements Store {
  readonly #schemas: SettingSchemas;
  readonly #key: Buffer | null;
  readonly #readOnly: boolean;
  readonly #now: () => Date;
  #db: DatabaseSync | null;

  constructor(db: DatabaseSync, options: OpenStoreOptions) {
    this.#db = db;
    this.#schemas = options.schemas;
    this.#key = options.key;
    this.#readOnly = options.readOnly === true;
    this.#now = options.now ?? (() => new Date());
  }

  get hasKey(): boolean {
    return this.#key !== null;
  }

  #open(): DatabaseSync {
    if (!this.#db) throw new StoreError('unreadable', 'The store has been closed.');
    return this.#db;
  }

  #read<T>(doing: string, work: (db: DatabaseSync) => T, wait = READ_BUSY_TIMEOUT_MS): T {
    const db = this.#open();
    try {
      db.exec(`PRAGMA busy_timeout = ${wait}`);
      return work(db);
    } catch (error) {
      if (error instanceof VaultError || error instanceof SettingRejectedError) throw error;
      throw storeError(error, doing);
    }
  }

  /**
   * One change, whole or not at all. IMMEDIATE takes the write lock before the old value is read,
   * so of two writers the second waits and then sees what the first left: neither change is lost
   * from the history, and each records the value it really replaced.
   */
  #write<T>(doing: string, work: (db: DatabaseSync) => T): T {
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

  #record(
    db: DatabaseSync,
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
    db.prepare(
      'INSERT INTO audit (at, who_name, who_email, kind, target, action, before, after) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(entry.at, entry.by.name, entry.by.email, entry.kind, entry.target, entry.action, before, after);
    // In the same transaction as the row just added: the oldest go as the newest arrive. The
    // trigger lets exactly these rows be deleted and no others.
    db.prepare('DELETE FROM audit WHERE id <= (SELECT MAX(id) FROM audit) - ?').run(MAX_AUDIT_KEPT);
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

  readonly audit: Store['audit'] = {
    list: (limit = DEFAULT_AUDIT_LISTED) => {
      const asked = Number.isFinite(limit) ? Math.trunc(limit) : DEFAULT_AUDIT_LISTED;
      const bounded = Math.min(MAX_AUDIT_LISTED, Math.max(1, asked));
      return this.#read('reading the history', (db) =>
        db
          .prepare(
            'SELECT id, at, who_name, who_email, kind, target, action, before, after FROM audit ORDER BY id DESC LIMIT ?',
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
        ).run(hashed, purpose, seal(key, personSealedAs(who, purpose), value), at);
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
        const value =
          row.sealed instanceof Uint8Array ? open(key, personSealedAs(who, purpose), row.sealed) : null;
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
           ON CONFLICT (what, day, who) DO UPDATE SET count = count + 1`,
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
 * What a person's value is sealed as: the purpose and the person's own id together. The prefix is
 * not one any secret of the vault is sealed under ("secret:..."), so neither opens as the other.
 */
const personSealedAs = (who: string, purpose: PersonPurpose): string => `person:${purpose}:${who}`;

/** A person as the counts keep them: a hash of exactly what the identity provider gave, so nothing of them is kept. */
const whoOf = (who: string): string => createHash('sha256').update(`who:${who}`).digest('hex');

function usageOf(db: DatabaseSync, what: string, day: string, who: string): { person: number; all: number } {
  const person = db
    .prepare('SELECT count AS n FROM usage WHERE what = ? AND day = ? AND who = ?')
    .get(what, day, who);
  const all = db
    .prepare('SELECT COALESCE(SUM(count), 0) AS n FROM usage WHERE what = ? AND day = ?')
    .get(what, day);
  return { person: Number(person?.n ?? 0), all: Number(all?.n ?? 0) };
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
