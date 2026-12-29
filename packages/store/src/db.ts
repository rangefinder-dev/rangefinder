/**
 * The seam under the stores: the small part of a SQL database that Rangefinder's two stores (the
 * tenant store and the platform store) use. SQLite's own `DatabaseSync` has exactly this shape, so
 * the SQLite stores pass it through unchanged; the Postgres stores (pg-db.ts) give the same shape
 * over a connection to a Postgres server. Everything above this line (what a setting is, how a
 * secret is sealed, what is refused) is one body of code that runs on either.
 *
 * It is synchronous on purpose, because the `Store` and `PlatformStore` ports are. How the
 * Postgres side stays synchronous, and what that costs, is in docs/design/clustering.md.
 */

/** What a statement may be given and what a column may come back as. */
export type SqlValue = null | number | bigint | string | Uint8Array;
export type SqlRow = Record<string, unknown>;

export interface DbStatement {
  /** The first row, or undefined when there is none. */
  get(...params: SqlValue[]): SqlRow | undefined;
  all(...params: SqlValue[]): SqlRow[];
  /** `changes` is how many rows were inserted, changed or deleted. */
  run(...params: SqlValue[]): { changes: number | bigint };
}

export interface Db {
  /** One or more statements with no parameters and no result. */
  exec(sql: string): void;
  /** `?` marks a parameter. */
  prepare(sql: string): DbStatement;
  close(): void;
}

/** Which database kept a store. */
export type StoreKind = 'sqlite' | 'postgres';
