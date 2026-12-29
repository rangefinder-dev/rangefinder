import type { Db, DbStatement, SqlRow, SqlValue } from './db.js';
import { PgError, PgHub, type PgHubOptions } from './pg-bridge.js';
import { StoreError } from './store.js';

/**
 * One Postgres schema, seen through the `Db` seam. Every table the stores touch is found through
 * the schema's own name (the connection's `search_path` is that schema alone, never `public`), so a
 * statement that names a table can only reach this store's own.
 *
 * The stores' SQL is written once and runs on both databases. Three things differ and are turned
 * into their Postgres form here, and nothing else is:
 *   - `?` marks a parameter (Postgres numbers them);
 *   - `BEGIN IMMEDIATE` (SQLite: take the write lock before reading) becomes `BEGIN` followed by an
 *     advisory lock on this schema, so of two writers the second waits and then sees what the first
 *     left, exactly as the stores rely on;
 *   - `PRAGMA ...` (SQLite settings) does nothing.
 */

/** A schema name: lower case letters, digits and underscores, so that quoting it is never in question. */
export const SCHEMA_NAME = /^[a-z][a-z0-9_]{0,62}$/;

/** `?` to `$1`, `$2`, ... outside of string literals and quoted names. */
export function toPostgres(sql: string): string {
  let out = '';
  let n = 0;
  let quote: string | null = null;
  for (const char of sql) {
    if (quote) {
      if (char === quote) quote = null;
      out += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      out += char;
    } else if (char === '?') {
      n += 1;
      out += `$${n}`;
    } else out += char;
  }
  return out;
}

/** A PgError as the store's own words: the kind of failure and what to do, nothing the server said. */
export function storeErrorOfPg(error: unknown, doing: string): StoreError {
  if (error instanceof StoreError) return error;
  if (error instanceof PgError) {
    switch (error.failure) {
      case 'unreachable':
        return new StoreError(
          'unreadable',
          `The Postgres server could not be reached while ${doing}. Check that it is running and that the connection setting names the right server.`,
        );
      case 'auth':
        return new StoreError(
          'unreadable',
          `The Postgres server refused the sign-in while ${doing}. Check the user and password in the connection setting.`,
        );
      case 'busy':
        return new StoreError('busy', `The Postgres store was busy for too long while ${doing}. Try again.`);
      case 'denied':
        return new StoreError(
          'read-only',
          `The Postgres user may not do this while ${doing}: it needs to create its schema and write to it.`,
        );
      default:
        return new StoreError('unreadable', `The Postgres store could not be used while ${doing}.`);
    }
  }
  return new StoreError('unreadable', `The Postgres store could not be used while ${doing}.`);
}

export interface PgDbOptions extends PgHubOptions {
  schema: string;
}

export class PgDb implements Db {
  readonly schema: string;
  readonly #hub: PgHub;
  #tx: number | null = null;
  #open = true;

  constructor(options: PgDbOptions) {
    if (!SCHEMA_NAME.test(options.schema)) {
      throw new StoreError(
        'unreadable',
        'The Postgres schema name must be lower case letters, digits and underscores.',
      );
    }
    this.schema = options.schema;
    try {
      this.#hub = PgHub.acquire(options);
    } catch (error) {
      throw storeErrorOfPg(error, 'connecting');
    }
  }

  #send(text: string, values: SqlValue[] | null): { rows: SqlRow[]; count: number } {
    if (!this.#open) throw new StoreError('unreadable', 'The store has been closed.');
    try {
      const reply = this.#hub.request({ op: 'q', schema: this.schema, tx: this.#tx, text, values });
      return { rows: reply.rows ?? [], count: reply.count ?? 0 };
    } catch (error) {
      throw storeErrorOfPg(error, 'working with it');
    }
  }

  exec(sql: string): void {
    const word = sql.trim().replace(/;$/, '').replace(/\s+/g, ' ').toUpperCase();
    if (word.startsWith('PRAGMA ')) return;
    if (word === 'BEGIN IMMEDIATE' || word === 'BEGIN') {
      if (this.#tx !== null) throw new StoreError('unreadable', 'A change is already under way.');
      try {
        this.#tx =
          this.#hub.request({ op: 'begin', schema: this.schema, lock: word === 'BEGIN IMMEDIATE' }).tx ??
          null;
      } catch (error) {
        throw storeErrorOfPg(error, 'beginning a change');
      }
      return;
    }
    if (word === 'COMMIT' || word === 'ROLLBACK') {
      const tx = this.#tx;
      this.#tx = null;
      try {
        if (tx !== null) this.#hub.request({ op: 'end', tx, commit: word === 'COMMIT' });
      } catch (error) {
        throw storeErrorOfPg(error, 'finishing a change');
      }
      return;
    }
    this.#send(sql, null);
  }

  prepare(sql: string): DbStatement {
    const text = toPostgres(sql);
    const run = (params: SqlValue[]) => this.#send(text, params);
    return {
      get: (...params) => run(params).rows[0],
      all: (...params) => run(params).rows,
      run: (...params) => ({ changes: run(params).count }),
    };
  }

  close(): void {
    if (!this.#open) return;
    this.#open = false;
    const tx = this.#tx;
    this.#tx = null;
    try {
      if (tx !== null) this.#hub.request({ op: 'end', tx, commit: false });
    } catch {
      // The worker rolls back what it still holds when it closes.
    }
    this.#hub.release();
  }
}

/** The settings of a Postgres store, as the caller has read them (the connection string from its environment variable). */
export interface PostgresLocation {
  /** The connection string. Never logged, never in an error. */
  url: string;
  /** One schema per store: "rf_platform" for the platform store, "rf_t_<id>" for a tenant's. */
  schema: string;
  /** The most connections this process holds open (shared by every store in it). */
  poolMax?: number;
  /** Make the schema when it is not there. Left false, an absent schema is an absent store. */
  create?: boolean;
}

export const DEFAULT_POOL_MAX = 10;
