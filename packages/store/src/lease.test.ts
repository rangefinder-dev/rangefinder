import { afterAll, describe, expect, test } from 'vitest';
import { type Leases, MemoryLeases, SqlLeases } from './lease.js';
import type { PgDb } from './pg-db.js';
import { openPostgresPlatformStore } from './pg-store.js';
import { newKey, readKey } from './seal.js';
import { dropTestSchemas, rawDb, TEST_POSTGRES_URL, testLocation, testSchema } from './test-support/pg.js';

/** One suite for leases, on the kind kept in memory and the kind kept in a Postgres table. */

afterAll(() => dropTestSchemas());

const T0 = 1_800_000_000_000;

interface Rig {
  leases: Leases;
  /** Another process on the same store, if the kind has one. */
  other?: Leases;
  advance(ms: number): void;
  close(): void;
}

const memoryRig = (): Rig => {
  let at = T0;
  const leases = new MemoryLeases(() => at);
  return { leases, other: leases, advance: (ms) => (at += ms), close: () => undefined };
};

const postgresRig = (): Rig => {
  const schema = testSchema('lease');
  openPostgresPlatformStore({ postgres: testLocation(schema), key: readKey(newKey(), 'K') }).close();
  let at = T0;
  const dbs = [rawDb(schema), rawDb(schema)] as PgDb[];
  return {
    leases: new SqlLeases(dbs[0] as PgDb, () => at),
    other: new SqlLeases(dbs[1] as PgDb, () => at),
    advance: (ms) => (at += ms),
    close: () => {
      for (const db of dbs) db.close();
    },
  };
};

for (const [name, rig, run] of [
  ['memory', memoryRig, true],
  ['postgres', postgresRig, TEST_POSTGRES_URL !== undefined],
] as const) {
  describe.skipIf(!run)(`leases kept in ${name}`, () => {
    test('one holder at a time, and the holder may renew', () => {
      const { leases, other, close } = rig();
      expect(leases.acquire('serve', 'a', 1000)).toBe(true);
      expect(leases.acquire('serve', 'a', 1000)).toBe(true);
      expect(other?.acquire('serve', 'b', 1000)).toBe(false);
      expect(other?.holder('serve')).toBe('a');
      close();
    });

    test('a lease that runs out is taken by the next to ask, and renewing keeps it', () => {
      const { leases, other, advance, close } = rig();
      leases.acquire('serve', 'a', 1000);
      advance(900);
      leases.acquire('serve', 'a', 1000);
      advance(900);
      expect(other?.acquire('serve', 'b', 1000)).toBe(false);
      advance(200);
      expect(leases.holder('serve')).toBeNull();
      expect(other?.acquire('serve', 'b', 1000)).toBe(true);
      expect(leases.acquire('serve', 'a', 1000)).toBe(false);
      close();
    });

    test('a claim is taken once, even by the one that made it, until it runs out', () => {
      const { leases, other, advance, close } = rig();
      expect(leases.claim('digest@2026-12-30', 'a', 5000)).toBe(true);
      expect(leases.claim('digest@2026-12-30', 'a', 5000)).toBe(false);
      expect(other?.claim('digest@2026-12-30', 'b', 5000)).toBe(false);
      expect(leases.claim('digest@2026-12-31', 'b', 5000)).toBe(true);
      advance(5001);
      expect(other?.claim('digest@2026-12-30', 'b', 5000)).toBe(true);
      close();
    });

    test('only the holder gives a lease up', () => {
      const { leases, other, close } = rig();
      leases.acquire('serve', 'a', 1000);
      expect(other?.release('serve', 'b')).toBe(false);
      expect(leases.release('serve', 'a')).toBe(true);
      expect(leases.release('serve', 'a')).toBe(false);
      expect(other?.acquire('serve', 'b', 1000)).toBe(true);
      close();
    });

    test('a name or a time that makes no sense is refused', () => {
      const { leases, close } = rig();
      expect(() => leases.acquire('', 'a', 1000)).toThrow(RangeError);
      expect(() => leases.acquire("x'; DROP TABLE leases; --", 'a', 1000)).toThrow(RangeError);
      expect(() => leases.acquire('serve', '', 1000)).toThrow(RangeError);
      expect(() => leases.acquire('serve', 'a', 0)).toThrow(RangeError);
      expect(() => leases.acquire('serve', 'a', 1.5)).toThrow(RangeError);
      close();
    });
  });
}

describe.skipIf(TEST_POSTGRES_URL === undefined)('leases on the database clock', () => {
  test('with no clock given, the database decides when a lease has run out', () => {
    const schema = testSchema('lease');
    const store = openPostgresPlatformStore({ postgres: testLocation(schema), key: readKey(newKey(), 'K') });
    expect(store.leases.acquire('serve', 'a', 60_000)).toBe(true);
    expect(store.leases.acquire('serve', 'b', 60_000)).toBe(false);
    expect(store.leases.claim('once', 'a', 1)).toBe(true);
    const until = Date.now() + 50;
    while (Date.now() < until) {
      // A lease of one millisecond is over by now: wait for the clock, not a timer.
    }
    expect(store.leases.holder('once')).toBeNull();
    store.close();
  });
});

describe('leases that are not on a store', () => {
  test('a file store has leases of its own, kept in this process', () => {
    const leases = new MemoryLeases();
    expect(leases.acquire('serve', 'a', 1000)).toBe(true);
    expect(leases.acquire('serve', 'b', 1000)).toBe(false);
  });
});
