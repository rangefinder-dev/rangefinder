import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { openPostgresStore } from './pg-store.js';
import { newKey, readKey } from './seal.js';
import { openStore } from './sqlite-store.js';
import { type Actor, SettingRejectedError, type Store, StoreError, VaultError } from './store.js';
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

    describe('sessions and who is deactivated', () => {
      const t0 = new Date('2026-12-01T09:00:00.000Z');
      const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
      const limits = { absoluteMs: 0, idleMs: 0 };
      const begin = (store: Store, sid: string, who: string, email: string, hours = 8) =>
        store.sessions.start({
          sid,
          who,
          email,
          name: email,
          at: t0.toISOString(),
          expiresAt: new Date(t0.getTime() + hours * 3_600_000).toISOString(),
        });

      test('a session stands until it ends, is revoked, is idle too long or passes its lifetime', () => {
        const store = fresh().open();
        begin(store, 'sid-a', 'id-ada', 'Ada@Example.com');
        expect(store.sessions.check('sid-a', limits, at(5))).toBe('ok');
        expect(store.sessions.check('sid-unknown', limits, at(5))).toBe('unknown');
        // Idle: not used for 30 minutes against a 20 minute limit.
        expect(store.sessions.check('sid-a', { absoluteMs: 0, idleMs: 20 * 60_000 }, at(40))).toBe('idle');
        // Used again within the limit, so still fine and the idle clock restarts.
        expect(store.sessions.check('sid-a', { absoluteMs: 0, idleMs: 20 * 60_000 }, at(15))).toBe('ok');
        expect(store.sessions.check('sid-a', { absoluteMs: 0, idleMs: 20 * 60_000 }, at(30))).toBe('ok');
        // Absolute: a limit shorter than the record's own end applies at once.
        expect(store.sessions.check('sid-a', { absoluteMs: 60 * 60_000, idleMs: 0 }, at(61))).toBe('expired');
        expect(store.sessions.check('sid-a', limits, at(8 * 60 + 1))).toBe('expired');
        store.close();
      });

      test('the cookie value is not kept, and a session is listed by the person, newest first', () => {
        const place = fresh();
        const store = place.open();
        const id = begin(store, 'sid-secret-value', 'id-ada', 'ada@example.com');
        expect(id).toMatch(/^[0-9a-f]{32}$/);
        begin(store, 'sid-b', 'id-bob', 'bob@example.com');
        const listed = store.sessions.list({ who: 'id-ada' }, at(1));
        expect(listed.map((one) => one.id)).toEqual([id]);
        expect(JSON.stringify(listed)).not.toContain('sid-secret-value');
        expect(store.sessions.list({ email: 'BOB@example.com' }, at(1))).toHaveLength(1);
        expect(store.sessions.list({}, at(1))).toHaveLength(2);
        store.close();
      });

      test("an admin ends one session, one person's sessions, or every session, and an ended one is not active", () => {
        const store = fresh().open();
        const a = begin(store, 'sid-a', 'id-ada', 'ada@example.com');
        begin(store, 'sid-a2', 'id-ada', 'ada@example.com');
        begin(store, 'sid-b', 'id-bob', 'bob@example.com');
        expect(store.sessions.revoke(a, { email: 'root@example.com' }, 'revoked-by-admin', at(1))).toBe(true);
        expect(store.sessions.revoke(a, { email: 'root@example.com' }, 'revoked-by-admin', at(1))).toBe(
          false,
        );
        expect(store.sessions.check('sid-a', limits, at(2))).toBe('revoked');
        expect(
          store.sessions.revokeFor(
            'ada@example.com',
            { email: 'root@example.com' },
            'revoked-by-admin',
            at(2),
          ),
        ).toBe(1);
        expect(store.sessions.check('sid-b', limits, at(2))).toBe('ok');
        expect(store.sessions.revokeAll({ email: 'root@example.com' }, 'signed-out-everywhere', at(3))).toBe(
          1,
        );
        expect(store.sessions.list({}, at(4))).toEqual([]);
        const all = store.sessions.list({ includeEnded: true }, at(4));
        expect(all.map((one) => one.revokedBy)).toEqual([
          'root@example.com',
          'root@example.com',
          'root@example.com',
        ]);
        store.close();
      });

      test('everyone but one session can be ended, and a person signs out their own', () => {
        const store = fresh().open();
        const keep = begin(store, 'sid-a', 'id-ada', 'ada@example.com');
        begin(store, 'sid-a2', 'id-ada', 'ada@example.com');
        expect(
          store.sessions.revokeFor(
            'ada@example.com',
            { email: 'ada@example.com' },
            'revoked-by-person',
            at(1),
            keep,
          ),
        ).toBe(1);
        expect(store.sessions.check('sid-a', limits, at(2))).toBe('ok');
        expect(store.sessions.end('sid-a', at(2))).toBe(true);
        expect(store.sessions.end('sid-a', at(2))).toBe(false);
        expect(store.sessions.check('sid-a', limits, at(3))).toBe('revoked');
        store.close();
      });

      test("deactivating ends the person's sessions in the same step, and can be undone", () => {
        const place = fresh();
        const store = place.open();
        begin(store, 'sid-a', 'id-ada', 'ada@example.com');
        expect(store.access.isDeactivated('ada@example.com')).toBe(false);
        expect(store.access.deactivate('Ada@Example.com', ada, at(1))).toEqual({
          sessionsEnded: 1,
          already: false,
        });
        expect(store.access.isDeactivated('ADA@example.com')).toBe(true);
        expect(store.access.deactivate('ada@example.com', ada, at(2))).toEqual({
          sessionsEnded: 0,
          already: true,
        });
        expect(store.sessions.check('sid-a', limits, at(2))).toBe('revoked');
        expect(store.access.list().map((one) => [one.email, one.by.email])).toEqual([
          ['ada@example.com', 'ada@example.com'],
        ]);
        store.close();
        const again = place.open();
        expect(again.access.isDeactivated('ada@example.com')).toBe(true);
        expect(again.access.reactivate('ada@example.com', ada)).toBe(true);
        expect(again.access.reactivate('ada@example.com', ada)).toBe(false);
        expect(again.access.isDeactivated('ada@example.com')).toBe(false);
        again.close();
      });

      test('sessions that ended long ago are let go as new ones begin, and active ones never are', () => {
        const store = fresh().open();
        const old = begin(store, 'sid-old', 'id-ada', 'ada@example.com', 1);
        const live = store.sessions.start({
          sid: 'sid-live',
          who: 'id-bob',
          email: 'bob@example.com',
          name: 'Bob',
          at: new Date(t0.getTime() + 40 * 86_400_000).toISOString(),
          expiresAt: new Date(t0.getTime() + 41 * 86_400_000).toISOString(),
        });
        const kept = store.sessions.list({ includeEnded: true }, at(0)).map((one) => one.id);
        expect(kept).toEqual([live]);
        expect(kept).not.toContain(old);
        store.close();
      });

      test('a store opened for reading cannot start or end a session', () => {
        const place = fresh();
        place.open().close();
        const reader = place.open({ readOnly: true });
        expect(reason(() => begin(reader, 'sid-x', 'id-ada', 'ada@example.com'))).toBe('read-only');
        expect(reader.sessions.check('sid-x', limits, at(1))).toBe('unknown');
        reader.close();
      });
    });

    test('the audit log: one chain over settings, sessions and people, verified, pruned by age, never capped', () => {
      const place = fresh();
      const store = place.open();
      store.settings.set('days', 7, ada);
      store.sessions.start({
        sid: 'sid-x',
        who: 'id-ada',
        email: ada.email,
        name: ada.name,
        at: '2026-11-24T09:00:00.000Z',
        expiresAt: '2026-11-25T09:00:00.000Z',
        mfa: false,
      });
      store.access.deactivate(bob.email, ada, new Date('2026-11-24T10:00:00.000Z'));
      store.access.reactivate(bob.email, ada);
      store.audit.record({ action: 'move.made', by: ada, target: 'CLAIM-1', detail: { to: 'planning' } });
      const all = store.audit.since({ limit: 100 });
      expect(all.map((row) => row.action)).toEqual([
        'setting.set',
        'session.signed-in',
        'person.deactivated',
        'person.reactivated',
        'move.made',
      ]);
      expect(all[1]?.detail).toEqual({ mfa: false });
      expect(store.audit.page({ person: 'BOB@example.com' }).rows).toHaveLength(2);
      expect(store.audit.verify()).toMatchObject({ ok: true, checked: 5, unchained: 0, anchored: false });
      // A row cannot be changed or removed from behind the store.
      expect(() => place.raw("UPDATE audit SET target = 'x'")).toThrow();
      expect(() => place.raw('DELETE FROM audit')).toThrow();
      // Pruning by age leaves a chain that still verifies, from the last row removed.
      expect(store.audit.prune(1, new Date('2026-12-30T00:00:00.000Z'))).toEqual({ removed: 5 });
      expect(store.audit.verify()).toMatchObject({ ok: true, anchored: true });
      store.audit.record({ action: 'person.reactivated', by: ada, target: 'later@example.com' });
      expect(store.audit.verify()).toMatchObject({ ok: true, checked: 2, anchored: true });
      store.close();
      // And a change behind the store is found, where it was made.
      const again = place.open();
      place.raw(`DROP TRIGGER audit_no_update${name === 'postgres' ? ' ON audit' : ''}`);
      place.raw("UPDATE audit SET target = 'forged' WHERE target = 'later@example.com'");
      expect(again.audit.verify().broken?.reason).toBe('content-changed');
      again.close();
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
      again.close();
    });
  });
}
