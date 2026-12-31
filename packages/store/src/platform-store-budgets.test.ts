import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { acquireStoreLock, StoreLockedError } from './platform-lock.js';
import {
  MAX_BUDGET_ROWS,
  openPlatformStore,
  PLATFORM_SCHEMA_VERSION,
  type PlatformStore,
} from './platform-store.js';
import { newKey, readKey } from './seal.js';

let dir: string;
let opened: PlatformStore[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-platform-budgets-'));
});
afterEach(() => {
  for (const store of opened) store.close();
  opened = [];
});
const key = readKey(newKey(), 'K');
const open = (path = join(dir, 'platform.db')) => {
  const store = openPlatformStore({ path, key });
  opened.push(store);
  return store;
};
const tenant = (id: string) => ({
  id,
  name: id,
  hosts: [`${id}.rf.example`],
  config: '{}',
  passEnv: [],
  storePath: null,
  legacySessionsUntil: null,
});

describe('the limits set for one tenant', () => {
  test('are kept across a reopened file, replaced, taken away, and gone with a purged tenant', () => {
    const path = join(dir, 'platform.db');
    const first = open(path);
    first.insert(tenant('acme'), null);
    first.insert(tenant('beta'), null);
    expect(first.setTenantLimits('acme', '{"modelCallsPerDay":3}')).toBe(true);
    expect(first.setTenantLimits('acme', '{"modelCallsPerDay":4}')).toBe(true);
    expect(first.setTenantLimits('beta', '{"outboundPerHour":9}')).toBe(true);
    expect(first.setTenantLimits('nobody', '{}')).toBe(false);
    first.close();
    const again = open(path);
    expect(again.allTenantLimits()).toEqual([
      { tenantId: 'acme', limits: '{"modelCallsPerDay":4}' },
      { tenantId: 'beta', limits: '{"outboundPerHour":9}' },
    ]);
    expect(again.setTenantLimits('beta', null)).toBe(true);
    again.setDeleted('acme', true);
    expect(again.purge('acme')).toBe(true);
    expect(again.allTenantLimits()).toEqual([]);
  });
});

describe('saved budget counts', () => {
  test('are kept across a reopened file, per budget', () => {
    const store = open();
    store.saveBudgetCounters('outbound', [{ key: 'acme', windowStart: 10, used: 4 }]);
    store.saveBudgetCounters('models', [{ key: 'acme', windowStart: 20, used: 1 }]);
    store.close();
    const again = open();
    expect(again.loadBudgetCounters('outbound')).toEqual([{ key: 'acme', windowStart: 10, used: 4 }]);
    expect(again.loadBudgetCounters('models')).toEqual([{ key: 'acme', windowStart: 20, used: 1 }]);
    expect(again.loadBudgetCounters('nothing')).toEqual([]);
  });

  test('a save replaces the whole budget: a key left out is forgotten', () => {
    const store = open();
    store.saveBudgetCounters('outbound', [
      { key: 'a', windowStart: 1, used: 1 },
      { key: 'b', windowStart: 2, used: 2 },
    ]);
    store.saveBudgetCounters('outbound', [{ key: 'b', windowStart: 2, used: 3 }]);
    expect(store.loadBudgetCounters('outbound')).toEqual([{ key: 'b', windowStart: 2, used: 3 }]);
  });

  test('values that make no sense are not stored, and the number of rows is bounded', () => {
    const store = open();
    store.saveBudgetCounters('outbound', [
      { key: 'neg', windowStart: 1, used: -1 },
      { key: 'frac', windowStart: 1.5, used: 1 },
      { key: 'nan', windowStart: 1, used: Number.NaN },
      { key: 'ok', windowStart: 1, used: 1 },
    ]);
    expect(store.loadBudgetCounters('outbound').map((row) => row.key)).toEqual(['ok']);
    const many = Array.from({ length: MAX_BUDGET_ROWS + 50 }, (_v, i) => ({
      key: `k${i}`,
      windowStart: i,
      used: 1,
    }));
    store.saveBudgetCounters('models', many);
    const kept = store.loadBudgetCounters('models');
    expect(kept).toHaveLength(MAX_BUDGET_ROWS);
    expect(kept[0]?.windowStart).toBe(MAX_BUDGET_ROWS + 49); // the newest windows win
  });

  test('a hostile key is data only', () => {
    const store = open();
    const key = `x'); DROP TABLE tenants;--`;
    store.saveBudgetCounters('outbound', [{ key, windowStart: 1, used: 1 }]);
    expect(store.loadBudgetCounters('outbound')[0]?.key).toBe(key);
    expect(store.list()).toEqual([]);
  });

  test('purging a tenant forgets its counts, and only its own', () => {
    const store = open();
    store.insert(tenant('acme'), null);
    store.insert(tenant('beta'), null);
    store.saveBudgetCounters('outbound', [
      { key: 'acme', windowStart: 1, used: 1 },
      { key: 'beta', windowStart: 1, used: 2 },
    ]);
    store.setDeleted('acme', true);
    store.purge('acme');
    expect(store.loadBudgetCounters('outbound').map((row) => row.key)).toEqual(['beta']);
  });

  test('a populated store of the version before is carried forward whole and then keeps counts', () => {
    const path = join(dir, 'v5.db');
    const first = open(path);
    first.insert(tenant('acme'), Buffer.alloc(32, 3));
    first.insert(tenant('beta'), null);
    first.close();
    const sqlite = process.getBuiltinModule('node:sqlite');
    if (!sqlite) throw new Error('no node:sqlite');
    const db = new sqlite.DatabaseSync(path);
    db.exec('DROP TABLE budget_counters');
    db.exec('DROP TABLE tenant_limits');
    db.exec('DROP TABLE telemetry_exporters');
    db.exec('DELETE FROM migrations WHERE version >= 6');
    db.close();

    const upgraded = open(path);
    expect(upgraded.list().map((one) => one.id)).toEqual(['acme', 'beta']);
    expect(upgraded.dataKeyOf('acme')?.equals(Buffer.alloc(32, 3))).toBe(true);
    upgraded.saveBudgetCounters('outbound', [{ key: 'acme', windowStart: 5, used: 5 }]);
    expect(upgraded.loadBudgetCounters('outbound')).toHaveLength(1);
    expect(PLATFORM_SCHEMA_VERSION).toBe(8);
    // Opening it again changes nothing: the step is not run twice.
    upgraded.close();
    expect(open(path).loadBudgetCounters('outbound')).toHaveLength(1);
  });
});

describe('the lock beside the platform store', () => {
  const path = () => join(dir, 'platform.db');
  const base = { hostname: 'host-a', isAlive: () => true };

  test('a second process on the same machine is refused, in plain words', () => {
    const first = acquireStoreLock(path(), { ...base, pid: 100 });
    const refused = (() => {
      try {
        acquireStoreLock(path(), { ...base, pid: 200 });
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(refused).toBeInstanceOf(StoreLockedError);
    expect((refused as Error).message).toMatch(/Another Rangefinder process \(process 100\)/);
    expect((refused as Error).message).toMatch(/not supported/);
    first.release();
  });

  test('released, it can be taken again; releasing twice is harmless', () => {
    const first = acquireStoreLock(path(), { ...base, pid: 100 });
    first.release();
    first.release();
    const second = acquireStoreLock(path(), { ...base, pid: 200 });
    second.release();
  });

  test('a lock left by a process that is gone is taken over', () => {
    acquireStoreLock(path(), { ...base, pid: 100 });
    const second = acquireStoreLock(path(), { ...base, pid: 200, isAlive: () => false });
    second.release();
  });

  test('a lock from another machine (a replaced container) is taken over', () => {
    acquireStoreLock(path(), { ...base, pid: 100 });
    acquireStoreLock(path(), { hostname: 'host-b', pid: 100, isAlive: () => true }).release();
  });

  test('a lock that names this very process is its own earlier life, and is taken over', () => {
    acquireStoreLock(path(), { ...base, pid: 1 });
    acquireStoreLock(path(), { ...base, pid: 1 }).release();
  });

  test('an unreadable lock holds for ten seconds (it may be half written), then is taken over', () => {
    writeFileSync(`${path()}.lock`, 'not json');
    expect(() => acquireStoreLock(path(), { ...base, pid: 2 })).toThrow(StoreLockedError);
    acquireStoreLock(path(), { ...base, pid: 2, now: () => Date.now() + 60_000 }).release();
  });

  test('releasing does not remove a lock that another process took since', () => {
    const first = acquireStoreLock(path(), { ...base, pid: 100 });
    // The first one's lock was taken over as stale (its process looked gone).
    const second = acquireStoreLock(path(), { ...base, pid: 200, isAlive: () => false });
    first.release();
    expect(() => acquireStoreLock(path(), { ...base, pid: 300 })).toThrow(StoreLockedError);
    second.release();
  });

  test('a store path that cannot hold a lock says so without naming anything else', () => {
    expect(() => acquireStoreLock(join(dir, 'missing', 'platform.db'), base)).toThrow(/lock file/);
  });
});
