import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { openPostgresStore } from './pg-store.js';
import { newKey, readKey } from './seal.js';
import { openStore } from './sqlite-store.js';
import {
  type Actor,
  MAX_AUDIT_KEPT,
  SettingRejectedError,
  type Store,
  StoreError,
  VaultError,
} from './store.js';
import { dropTestSchemas, rawDb, TEST_POSTGRES_URL, testLocation, testSchema } from './test-support/pg.js';

/**
 * One suite for the tenant store, run on both of its homes: a SQLite file and a Postgres schema.
 * The Postgres half needs a server (RANGEFINDER_TEST_POSTGRES_URL: the "check" job in CI has one),
 * and is skipped, by name, where there is none.
 */

const ada: Actor = { name: 'Ada Admin', email: 'ada@example.com' };
const bob: Actor = { name: 'Bob Boss', email: 'bob@example.com' };
const schemas = () =>
  new Map<string, z.ZodType>([
    ['days', z.number().int().min(1).max(90)],
    ['names', z.array(z.string().min(1).max(20)).max(3)],
  ]);
const keyOf = () => readKey(newKey(), 'K');
const clock = () => {
  let at = new Date('2026-11-24T09:00:00.000Z').getTime();
  return () => {
    at += 1000;
    return new Date(at);
  };
};

interface Opener {
  /** A place for one store, the same place each time it is asked of the same `home`. */
  home(): {
    open(over?: { key?: Buffer | null; readOnly?: boolean }): Store;
    raw(sql: string): void;
    drop?: () => void;
  };
}

const sqliteHome: Opener['home'] = () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-backends-')), 'store.db');
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  return {
    open: (over = {}) =>
      openStore({
        path,
        key: over.key === undefined ? keyOf() : over.key,
        schemas: schemas(),
        now: clock(),
        readOnly: over.readOnly,
      }),
    raw: (sql) => {
      const db = new DatabaseSync(path);
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
    },
  };
};

const postgresHome: Opener['home'] = () => {
  const schema = testSchema('store');
  return {
    open: (over = {}) =>
      openPostgresStore({
        postgres: testLocation(schema),
        key: over.key === undefined ? keyOf() : over.key,
        schemas: schemas(),
        now: clock(),
        readOnly: over.readOnly,
      }),
    raw: (sql) => {
      const db = rawDb(schema);
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
    },
  };
};

afterAll(() => dropTestSchemas());

const reason = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof StoreError) return error.reason;
    throw error;
  }
  return 'no error';
};

for (const [name, home, run] of [
  ['sqlite', sqliteHome, true],
  ['postgres', postgresHome, TEST_POSTGRES_URL !== undefined],
] as const) {
  describe.skipIf(!run)(`the tenant store on ${name}`, () => {
    // One key per home, so that a reopened store has the key it was made with.
    const fresh = () => {
      const place = home();
      const key = keyOf();
      return {
        ...place,
        open: (over: { key?: Buffer | null; readOnly?: boolean } = {}) => place.open({ key, ...over }),
      };
    };

    test('a new store is empty, and what is set is read back with who and when, after a reopen too', () => {
      const place = fresh();
      const first = place.open();
      expect(first.settings.all()).toEqual({ overrides: [], problems: [] });
      const set = first.settings.set('days', 7, ada);
      expect(set).toMatchObject({ key: 'days', value: 7, by: ada });
      first.close();
      const again = place.open();
      expect(again.settings.all().overrides).toEqual([set]);
      expect(again.settings.remove('days', bob)).toBe(true);
      expect(again.settings.remove('days', bob)).toBe(false);
      again.close();
    });

    test('a setting that is not one, or whose value is refused, is not kept', () => {
      const store = fresh().open();
      expect(() => store.settings.set('nope', 1, ada)).toThrow(SettingRejectedError);
      expect(() => store.settings.set('days', 1000, ada)).toThrow(SettingRejectedError);
      expect(store.settings.all().overrides).toEqual([]);
      expect(store.audit.list()).toEqual([]);
      store.close();
    });

    test('every change is in the history, newest first, with the value before and after', () => {
      const store = fresh().open();
      store.settings.set('days', 7, ada);
      store.settings.set('days', 9, bob);
      store.settings.remove('days', ada);
      const rows = store.audit.list();
      expect(rows.map((row) => [row.action, row.before, row.after])).toEqual([
        ['remove', '9', null],
        ['set', '7', '9'],
        ['set', null, '7'],
      ]);
      expect(rows.map((row) => row.id)).toEqual([...rows.map((row) => row.id)].sort((a, b) => b - a));
      store.close();
    });

    test('the vault keeps secrets sealed, by purpose, and never puts a value in the history', () => {
      const place = fresh();
      const store = place.open();
      expect(store.vault.set('API_TOKEN', 'MARKER-s3cret-1', ada, 'model-key')).toBe('set');
      expect(store.vault.set('API_TOKEN', 'MARKER-s3cret-2', ada, 'model-key')).toBe('replaced');
      expect(store.vault.reveal('API_TOKEN', 'model-key')).toBe('MARKER-s3cret-2');
      expect(() => store.vault.reveal('API_TOKEN', 'git-token')).toThrow(VaultError);
      expect(store.vault.reveal('NOT_THERE')).toBeNull();
      expect(store.vault.list()).toEqual([
        expect.objectContaining({ name: 'API_TOKEN', purpose: 'model-key' }),
      ]);
      expect(JSON.stringify(store.audit.list())).not.toContain('MARKER');
      store.close();
      const again = place.open();
      expect(again.vault.reveal('API_TOKEN', 'model-key')).toBe('MARKER-s3cret-2');
      expect(again.vault.delete('API_TOKEN', bob)).toBe(true);
      expect(again.vault.list()).toEqual([]);
      again.close();
    });

    test('the wrong key is refused at the door, and no key can list but not reveal', () => {
      const place = fresh();
      place.open().close();
      expect(reason(() => place.open({ key: keyOf() }))).toBe('wrong-key');
      const keyless = place.open({ key: null });
      expect(keyless.hasKey).toBe(false);
      expect(() => keyless.vault.reveal('X')).toThrow(VaultError);
      keyless.close();
    });

    test("a person's own value is kept apart, sealed to them, and its refusal marked", () => {
      const store = fresh().open();
      expect(store.people.set('person-1', 'person-tracker', 'MARKER-own', ada)).toBe('set');
      expect(store.people.reveal('person-1', 'person-tracker')).toBe('MARKER-own');
      expect(store.people.reveal('person-2', 'person-tracker')).toBeNull();
      expect(store.people.count('person-tracker')).toBe(1);
      expect(store.people.status('person-1', 'person-tracker')).toMatchObject({ refused: false });
      store.people.mark('person-1', 'person-tracker', true);
      expect(store.people.status('person-1', 'person-tracker')?.refused).toBe(true);
      expect(store.vault.list()).toEqual([]);
      expect(store.people.delete('person-1', 'person-tracker', ada)).toBe(true);
      expect(store.people.count('person-tracker')).toBe(0);
      store.close();
    });

    test('a count of the day takes the last place once, and gives it back', () => {
      const store = fresh().open();
      const use = (who: string) => ({
        what: 'server-draft',
        day: '2026-11-24',
        who,
        perPerson: 2,
        perDay: 3,
      });
      expect(store.usage.take(use('ada'))).toEqual({ ok: true });
      expect(store.usage.take(use('ada'))).toEqual({ ok: true });
      expect(store.usage.take(use('ada'))).toEqual({ ok: false, limit: 'person' });
      expect(store.usage.take(use('bob'))).toEqual({ ok: true });
      expect(store.usage.take(use('carol'))).toEqual({ ok: false, limit: 'all' });
      expect(store.usage.count(use('ada'))).toEqual({ person: 2, all: 3 });
      store.usage.giveBack(use('ada'));
      expect(store.usage.count(use('ada'))).toEqual({ person: 1, all: 2 });
      store.close();
    });

    test('the error journal keeps the newest few of each backend, oldest first', () => {
      const store = fresh().open();
      const keep = { notBefore: '2026-01-01T00:00:00Z', perBackend: 3, backends: 2 };
      for (let n = 1; n <= 5; n++) {
        store.journal.add({ backend: 'tracker', at: `2026-06-01T00:00:0${n}Z`, message: `m${n}` }, keep);
      }
      expect(store.journal.list(keep.notBefore).map((one) => one.message)).toEqual(['m3', 'm4', 'm5']);
      store.close();
    });

    test('a store opened for reading refuses to write, and one not made yet is absent', () => {
      const place = fresh();
      expect(reason(() => place.open({ readOnly: true }))).toBe('absent');
      place.open().close();
      const reader = place.open({ readOnly: true });
      expect(reason(() => reader.settings.set('days', 3, ada))).toBe('read-only');
      reader.close();
    });

    test('the history cannot be rewritten, nor its newest rows deleted, from behind the store', () => {
      const place = fresh();
      const store = place.open();
      store.settings.set('days', 7, ada);
      store.close();
      expect(() => place.raw("UPDATE audit SET who_name = 'someone else'")).toThrow();
      expect(() => place.raw('DELETE FROM audit')).toThrow();
      const again = place.open();
      expect(again.audit.list()).toHaveLength(1);
      expect(MAX_AUDIT_KEPT).toBeGreaterThan(1);
      again.close();
    });
  });
}
