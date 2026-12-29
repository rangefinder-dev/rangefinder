import type { Db } from './db.js';

/**
 * Leases: a name that one holder has at a time, for a while.
 *
 * Two uses, both for more than one process on one store (docs/design/clustering.md):
 *   - `acquire` is a lease that is kept by renewing it before it runs out: "this process is the one
 *     that runs X". If the holder stops renewing (it died, or lost the store), the lease runs out
 *     and another may take it. No process is the leader of anything else.
 *   - `claim` is a lease that is taken once and not renewed: "this process runs the job for this
 *     slot". The job's name carries the slot (`digest@2026-12-30`); the first to claim runs it, and
 *     nobody, including the claimant again, claims it a second time until it runs out.
 *
 * Time comes from one place for everyone who shares the lease: the database's own clock for the
 * Postgres store (so two machines whose clocks differ still agree on who holds what), and the
 * process's clock for the in-memory kind (one process, nobody to disagree with).
 */
export interface Leases {
  /** Takes the lease, or renews it when `holder` already has it. True when `holder` has it afterwards. */
  acquire(name: string, holder: string, ttlMs: number): boolean;
  /** Takes the lease only when nobody has it, even if `holder` held it before. True when it was taken. */
  claim(name: string, holder: string, ttlMs: number): boolean;
  /** Gives the lease up, if `holder` has it. True when it did. */
  release(name: string, holder: string): boolean;
  /** Who has it now, or null. */
  holder(name: string): string | null;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9:_.@/-]{0,199}$/;
const MAX_TTL_MS = 7 * 24 * 3600 * 1000;
/** A lease that ran out more than this long ago is forgotten, so that per-slot names do not pile up. */
const FORGET_AFTER_MS = 24 * 3600 * 1000;

function check(name: string, holder: string, ttlMs?: number): void {
  if (!NAME.test(name))
    throw new RangeError('A lease name is letters, digits and : _ . @ / - only, up to 200 long.');
  if (holder.length < 1 || holder.length > 200)
    throw new RangeError('A lease holder is 1 to 200 characters.');
  if (ttlMs !== undefined && (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL_MS)) {
    throw new RangeError('A lease lasts between 1 millisecond and 7 days.');
  }
}

/** Leases kept in this process. For the SQLite store (one process by construction) and for tests. */
export class MemoryLeases implements Leases {
  readonly #held = new Map<string, { holder: string; until: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  #live(name: string): { holder: string; until: number } | undefined {
    const one = this.#held.get(name);
    if (one && one.until <= this.#now()) {
      this.#held.delete(name);
      return undefined;
    }
    return one;
  }

  acquire(name: string, holder: string, ttlMs: number): boolean {
    check(name, holder, ttlMs);
    const one = this.#live(name);
    if (one && one.holder !== holder) return false;
    this.#held.set(name, { holder, until: this.#now() + ttlMs });
    return true;
  }

  claim(name: string, holder: string, ttlMs: number): boolean {
    check(name, holder, ttlMs);
    if (this.#live(name)) return false;
    this.#held.set(name, { holder, until: this.#now() + ttlMs });
    return true;
  }

  release(name: string, holder: string): boolean {
    check(name, holder);
    const one = this.#live(name);
    if (!one || one.holder !== holder) return false;
    this.#held.delete(name);
    return true;
  }

  holder(name: string): string | null {
    check(name, 'x');
    return this.#live(name)?.holder ?? null;
  }
}

/** The database's clock, in milliseconds since the epoch. */
const DB_NOW = '(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint';

/**
 * Leases kept in a table (`leases`) of the Postgres store, so that every process on the store sees
 * the same ones. Each call is one statement, so two at once are decided by the database. `now`, for
 * tests, replaces the database's clock with a number.
 */
export class SqlLeases implements Leases {
  readonly #db: Db;
  readonly #now: () => string;

  constructor(db: Db, now?: () => number) {
    this.#db = db;
    this.#now = now ? () => String(Math.trunc(now())) : () => DB_NOW;
  }

  #take(name: string, holder: string, ttlMs: number, renew: boolean): boolean {
    check(name, holder, ttlMs);
    const now = this.#now();
    this.#db.prepare(`DELETE FROM leases WHERE expires_at < ${now} - ${FORGET_AFTER_MS}`).run();
    const changes = this.#db
      .prepare(
        `INSERT INTO leases (name, holder, expires_at) VALUES (?, ?, ${now} + ?)
         ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
         WHERE leases.expires_at <= ${now}${renew ? ' OR leases.holder = excluded.holder' : ''}`,
      )
      .run(name, holder, ttlMs).changes;
    return Number(changes) > 0;
  }

  acquire(name: string, holder: string, ttlMs: number): boolean {
    return this.#take(name, holder, ttlMs, true);
  }

  claim(name: string, holder: string, ttlMs: number): boolean {
    return this.#take(name, holder, ttlMs, false);
  }

  release(name: string, holder: string): boolean {
    check(name, holder);
    return (
      Number(this.#db.prepare('DELETE FROM leases WHERE name = ? AND holder = ?').run(name, holder).changes) >
      0
    );
  }

  holder(name: string): string | null {
    check(name, 'x');
    const row = this.#db
      .prepare(`SELECT holder FROM leases WHERE name = ? AND expires_at > ${this.#now()}`)
      .get(name);
    return row ? String(row.holder) : null;
  }
}
