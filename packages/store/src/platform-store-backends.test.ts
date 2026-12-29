import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { openPostgresPlatformStore } from './pg-store.js';
import { openPlatformStore, PlatformConflictError, type PlatformStore } from './platform-store.js';
import { newKey, readKey } from './seal.js';
import { StoreError } from './store.js';
import { dropTestSchemas, TEST_POSTGRES_URL, testLocation, testSchema } from './test-support/pg.js';

/** One suite for the platform store, on a SQLite file and on a Postgres schema (skipped, by name, with no server). */

const WHO = { name: 'Ada Admin', email: 'ada@example.com' };
const record = (id: string, over: Partial<Parameters<PlatformStore['insert']>[0]> = {}) => ({
  id,
  name: id.toUpperCase(),
  hosts: [`${id}.rf.example`],
  config: '{"a":1}',
  passEnv: [],
  storePath: `/data/${id}.db`,
  legacySessionsUntil: null,
  ...over,
});

type Opener = () => (key: Buffer | null) => PlatformStore;
const sqliteOpener: Opener = () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-pbackends-')), 'platform.db');
  return (key) => openPlatformStore({ path, key });
};
const postgresOpener: Opener = () => {
  const schema = testSchema('platform');
  return (key) => openPostgresPlatformStore({ postgres: testLocation(schema), key });
};

afterAll(() => dropTestSchemas());

for (const [name, opener, run] of [
  ['sqlite', sqliteOpener, true],
  ['postgres', postgresOpener, TEST_POSTGRES_URL !== undefined],
] as const) {
  describe.skipIf(!run)(`the platform store on ${name}`, () => {
    const fresh = () => {
      const open = opener();
      const key = readKey(newKey(), 'PLATFORM_KEY');
      return { open, key, store: open(key) };
    };

    test('a tenant is kept, and found by id and by host, after a reopen', () => {
      const { open, key, store } = fresh();
      store.insert(record('acme', { hosts: ['Acme.RF.example', 'acme.other.example'] }), null);
      store.close();
      const again = open(key);
      expect(again.get('acme')).toMatchObject({
        id: 'acme',
        status: 'active',
        hasDataKey: false,
        version: 1,
      });
      expect(again.byHost('ACME.other.example')?.id).toBe('acme');
      expect(again.byHost('nobody.example')).toBeNull();
      expect(again.get('acme')?.hosts).toEqual(['acme.other.example', 'acme.rf.example']);
      again.close();
    });

    test('a data key opens only with the platform key and only for its own tenant', () => {
      const { open, key, store } = fresh();
      const dataKey = readKey(newKey(), 'DATA');
      store.insert(record('acme'), dataKey);
      expect(store.dataKeyOf('acme')?.equals(dataKey)).toBe(true);
      expect(store.dataKeyOf('nobody')).toBeNull();
      store.close();
      expect(() => open(readKey(newKey(), 'OTHER'))).toThrow(/not the one/);
      const keyless = open(null);
      expect(keyless.get('acme')).toMatchObject({ hasDataKey: true });
      expect(() => keyless.dataKeyOf('acme')).toThrow(/platform key is needed/);
      keyless.close();
      open(key).close();
    });

    test('two tenants may not share an id, a host or a store, and nothing is half kept', () => {
      const { store } = fresh();
      store.insert(record('acme'), null);
      expect(() =>
        store.insert(record('acme', { hosts: ['x.example'], storePath: '/data/x.db' }), null),
      ).toThrow(PlatformConflictError);
      expect(() => store.insert(record('two', { hosts: ['a.example', 'ACME.rf.example'] }), null)).toThrow(
        /already belongs to the tenant "acme"/,
      );
      expect(() => store.insert(record('three', { storePath: '/data/acme.db' }), null)).toThrow(/share one/);
      expect(store.list().map((one) => one.id)).toEqual(['acme']);
      expect(store.byHost('a.example')).toBeNull();
      store.close();
    });

    test('a status, an edit and a replaced config each count the version up, in one step', () => {
      const { store } = fresh();
      store.insert(record('acme', { config: '{"v":1}' }), null);
      expect(store.setStatus('acme', 'suspended')).toMatchObject({ status: 'suspended', version: 2 });
      expect(store.update('acme', { name: 'Acme Ltd', hosts: ['new.rf.example'] })).toMatchObject({
        name: 'Acme Ltd',
        hosts: ['new.rf.example'],
        version: 3,
      });
      expect(store.byHost('acme.rf.example')).toBeNull();
      const saved = store.replaceConfig('acme', {
        config: '{"v":2}',
        passEnv: ['A_TOKEN'],
        expectedVersion: 3,
        by: WHO,
        sections: ['tracker'],
      });
      expect(saved).toMatchObject({ config: '{"v":2}', passEnv: ['A_TOKEN'], version: 4 });
      expect(
        store.replaceConfig('acme', { config: '{}', passEnv: [], expectedVersion: 3, by: WHO, sections: [] }),
      ).toBe('stale');
      expect(store.configVersion('acme', 1)).toEqual({ config: '{"v":1}', passEnv: [] });
      expect(store.configVersions('acme')).toHaveLength(1);
      store.close();
    });

    test('a tenant is purged only after it was deleted, taking its key and hosts, and its id can be used again', () => {
      const { store } = fresh();
      store.insert(record('acme'), readKey(newKey(), 'DATA'));
      expect(store.purge('acme')).toBe(false);
      store.setDeleted('acme', true);
      expect(store.setStatus('acme', 'active')?.status).toBe('suspended');
      expect(store.purge('acme')).toBe(true);
      expect(store.get('acme')).toBeNull();
      expect(store.dataKeyOf('acme')).toBeNull();
      expect(store.insert(record('acme'), null).version).toBe(1);
      store.close();
    });

    test('a sign-up waits, is approved, and its invitation code is used once, by hash', () => {
      const { store } = fresh();
      store.insert(
        record('wait', { createdBy: 'a@example.com', pending: true, inviteHash: 'h1' } as never),
        null,
      );
      expect(store.get('wait')).toMatchObject({ status: 'pending', createdBy: 'a@example.com' });
      expect(store.inviteUsed('h1')).toBe(true);
      expect(store.inviteUsed('h2')).toBe(false);
      expect(store.approve('wait')).toMatchObject({ status: 'active', pendingSince: null });
      store.close();
    });

    test('a rotation of the platform key seals every data key again; a dry run changes nothing; a wrong key changes nothing', () => {
      const { open, key, store } = fresh();
      const one = readKey(newKey(), 'DATA');
      store.insert(record('acme'), one);
      store.insert(record('plain'), null);
      const next = readKey(newKey(), 'NEXT');
      expect(store.rotateKey(next, { dryRun: true })).toMatchObject({
        dryRun: true,
        rotated: ['acme'],
        withoutKey: ['plain'],
      });
      expect(store.rotateKey(next)).toMatchObject({ dryRun: false, rotated: ['acme'] });
      expect(store.dataKeyOf('acme')?.equals(one)).toBe(true);
      store.close();
      expect(() => open(key)).toThrow(/not the one/);
      const again = open(next);
      expect(again.dataKeyOf('acme')?.equals(one)).toBe(true);
      again.close();
    });

    test('a data key is changed in two phases, and the pending one survives until it is made current', () => {
      const { store } = fresh();
      const current = readKey(newKey(), 'DATA');
      const candidate = readKey(newKey(), 'NEW');
      store.insert(record('acme'), current);
      expect(store.beginDataKeyRotation('acme', candidate).equals(candidate)).toBe(true);
      expect(store.get('acme')?.rotationPending).toBe(true);
      expect(store.dataKeyOf('acme')?.equals(current)).toBe(true);
      expect(store.promoteDataKey('acme')).toBe(true);
      expect(store.dataKeyOf('acme')?.equals(candidate)).toBe(true);
      expect(store.get('acme')?.rotationPending).toBe(false);
      store.close();
    });

    test('what was spent of a budget is kept per key, replaced as a whole, and gone with a purged tenant', () => {
      const { store } = fresh();
      store.insert(record('acme'), null);
      store.saveBudgetCounters('outbound', [
        { key: 'acme', windowStart: 1_700_000_000_000, used: 5 },
        { key: 'other', windowStart: 1_700_000_100_000, used: 2 },
      ]);
      expect(store.loadBudgetCounters('outbound').map((row) => [row.key, row.used])).toEqual([
        ['other', 2],
        ['acme', 5],
      ]);
      store.saveBudgetCounters('outbound', [{ key: 'acme', windowStart: 1_700_000_000_000, used: 6 }]);
      expect(store.loadBudgetCounters('outbound')).toEqual([
        { key: 'acme', windowStart: 1_700_000_000_000, used: 6 },
      ]);
      expect(store.loadBudgetCounters('models')).toEqual([]);
      store.setDeleted('acme', true);
      store.purge('acme');
      expect(store.loadBudgetCounters('outbound')).toEqual([]);
      store.close();
    });

    test('a store not made yet is absent without a key', () => {
      const open = opener();
      expect(() => open(null)).toThrow(StoreError);
      expect(() => open(null)).toThrow(/has not been made/);
    });
  });
}
