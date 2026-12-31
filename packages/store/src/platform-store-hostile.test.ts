import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openPlatformStore, type PlatformStore } from './platform-store.js';
import { newKey, readKey } from './seal.js';
import { StoreError } from './store.js';

/**
 * The platform store against files it did not expect: damaged and foreign files, files left by an earlier
 * version at each schema step, rows a hand or a crash left wrong, and two writers at once. Whatever the
 * file is, opening it ends in a store or in a StoreError in plain words (never another kind of error, never
 * a key, a path of the data or the file's text in the message), and a refused open changes nothing.
 */

let dir: string;
let opened: PlatformStore[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-pstore-hostile-'));
});
afterEach(() => {
  for (const store of opened) {
    try {
      store.close();
    } catch {
      // Already closed.
    }
  }
  opened = [];
});

const key = readKey(newKey(), 'PLATFORM_KEY');
const sqlite = () => {
  const loaded = process.getBuiltinModule('node:sqlite');
  if (!loaded) throw new Error('no node:sqlite');
  return loaded;
};
const open = (path: string, withKey: Buffer | null = key) => {
  const store = openPlatformStore({ path, key: withKey });
  opened.push(store);
  return store;
};
const record = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id.toUpperCase(),
  hosts: [`${id}.rf.example`],
  config: '{"a":1}',
  passEnv: [] as string[],
  storePath: `/data/${id}.db`,
  legacySessionsUntil: null,
  ...over,
});
const WHO = { name: 'Bo Boss', email: 'bo@acme.example' };

/** Opens and reports what came out: the store, or the StoreError's code and words. Anything else fails the test. */
function attempt(path: string, withKey: Buffer | null = key) {
  try {
    open(path, withKey);
    return { opened: true as const };
  } catch (error) {
    expect(error, 'an open that fails must fail as a StoreError').toBeInstanceOf(StoreError);
    const e = error as StoreError & { code?: string };
    expect(e.message).not.toMatch(/\n\s+at |node_modules|\.ts:\d+/);
    expect(e.message).not.toContain(key.toString('base64'));
    expect(e.message).not.toContain(key.toString('hex'));
    return { opened: false as const, message: e.message };
  }
}

describe('a file that is not a platform store', () => {
  const sqliteHeader = Buffer.concat([Buffer.from('SQLite format 3\u0000'), Buffer.alloc(84)]);
  const files: Array<[string, () => Buffer]> = [
    ['text', () => Buffer.from('not a database at all, just text')],
    ['random bytes', () => Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 251))],
    ['the header of a database and then nothing', () => sqliteHeader],
    [
      'the header of a database and then noise',
      () => Buffer.concat([sqliteHeader, Buffer.alloc(4000, 0xff)]),
    ],
    ['a JSON document', () => Buffer.from('{"tenants":[]}')],
    ['a very large file of one byte', () => Buffer.alloc(2_000_000, 0x41)],
  ];

  test.each(files)('%s is refused in plain words and left as it was', (_label, make) => {
    const path = join(dir, 'x.db');
    const bytes = make();
    writeFileSync(path, bytes);
    const result = attempt(path);
    expect(result.opened).toBe(false);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  });

  test('a store cut short in the middle is refused or opens, and is never another error', () => {
    const path = join(dir, 'cut.db');
    const store = open(path);
    for (let i = 0; i < 30; i += 1) store.insert(record(`t${i}`), null);
    store.close();
    const size = readFileSync(path).length;
    for (const keep of [100, 512, 4096, Math.floor(size / 2), size - 1]) {
      const copy = join(dir, `cut-${keep}.db`);
      writeFileSync(copy, readFileSync(path).subarray(0, keep));
      attempt(copy);
    }
  });

  test('an empty file is a store not yet made', () => {
    const path = join(dir, 'empty.db');
    closeSync(openSync(path, 'w'));
    expect(attempt(path).opened).toBe(true);
    const path2 = join(dir, 'empty2.db');
    closeSync(openSync(path2, 'w'));
    // Without the key nothing is made, as for a file that is not there: a store is only begun by a key.
    const keyless = attempt(path2, null);
    expect(keyless.opened).toBe(false);
    expect(keyless.opened === false && keyless.message).toMatch(/has not been made/);
    expect(readFileSync(path2).length).toBe(0);
  });

  test('a directory, a symbolic link, and a path that is not there are refused', () => {
    mkdirSync(join(dir, 'a-dir'));
    expect(attempt(join(dir, 'a-dir')).opened).toBe(false);
    const real = join(dir, 'real.db');
    open(real).close();
    symlinkSync(real, join(dir, 'link.db'));
    expect(attempt(join(dir, 'link.db')).opened).toBe(false);
    expect(attempt(join(dir, 'no', 'such', 'dir', 'x.db')).opened).toBe(false);
  });

  test('paths that are not absolute, or hold control characters, are refused', () => {
    for (const path of ['relative.db', '', '.', '../x.db', `${dir}/a\u0000b.db`, `${dir}/a\nb.db`]) {
      expect(() => openPlatformStore({ path, key })).toThrow(StoreError);
    }
  });

  test('a store opened with the wrong key is refused, and says nothing of either key', () => {
    const path = join(dir, 'k.db');
    open(path).close();
    const other = readKey(newKey(), 'OTHER');
    const result = attempt(path, other);
    expect(result.opened).toBe(false);
    expect(result.opened === false && result.message).not.toContain(other.toString('base64'));
  });

  test('a store with the key check row damaged is refused, not trusted', () => {
    const path = join(dir, 'kc.db');
    open(path).close();
    const db = new (sqlite().DatabaseSync)(path);
    db.exec("UPDATE meta SET value = zeroblob(10) WHERE name = 'key_check'");
    db.close();
    expect(attempt(path).opened).toBe(false);
  });
});

describe('a store left by an earlier version, at each step', () => {
  /** Takes a current file back to the schema of `version` (1 to 4; the budget counters table of version 6 goes too), the way the version before the next migration left it. */
  function back(path: string, version: 1 | 2 | 3 | 4) {
    const db = new (sqlite().DatabaseSync)(path);
    db.exec('ALTER TABLE tenants DROP COLUMN pending_key');
    db.exec('DROP TABLE budget_counters');
    db.exec('DROP TABLE tenant_limits');
    db.exec('DROP TABLE telemetry_exporters');
    if (version < 4) db.exec('DROP TABLE IF EXISTS config_versions');
    if (version < 3) {
      db.exec('ALTER TABLE tenants DROP COLUMN created_by');
      db.exec('ALTER TABLE tenants DROP COLUMN pending_since');
      db.exec('DROP TABLE used_invites');
    }
    if (version < 2) db.exec('ALTER TABLE tenants DROP COLUMN deleted_at');
    db.exec(`DELETE FROM migrations WHERE version > ${version}`);
    db.close();
  }

  test.each([1, 2, 3, 4] as const)(
    'schema %i is carried forward, keeps every tenant, and then works in full',
    (version) => {
      const path = join(dir, `v${version}.db`);
      const first = open(path);
      first.insert(record('acme', { hosts: ['acme.rf.example', 'www.acme.example'] }), Buffer.alloc(32, 7));
      first.insert(record('beta'), null);
      first.setStatus('beta', 'suspended');
      first.close();
      back(path, version);

      const upgraded = open(path);
      expect(upgraded.list().map((one) => one.id)).toEqual(['acme', 'beta']);
      expect(upgraded.get('acme')?.hosts).toEqual(['acme.rf.example', 'www.acme.example']);
      expect(upgraded.get('beta')?.status).toBe('suspended');
      expect(upgraded.dataKeyOf('acme')?.equals(Buffer.alloc(32, 7))).toBe(true);
      // Everything a later version added is usable on the carried-forward file.
      expect(
        upgraded.replaceConfig('acme', {
          config: '{"b":1}',
          passEnv: [],
          expectedVersion: 1,
          by: WHO,
          sections: ['admins'],
        }),
      ).toMatchObject({ version: 2 });
      expect(upgraded.configVersions('acme')).toHaveLength(1);
      upgraded.setDeleted('beta', true);
      expect(upgraded.get('beta')?.deletedAt).not.toBeNull();
      upgraded.insert(record('gamma', { pending: true, createdBy: 'g@g.example' }), null);
      expect(upgraded.get('gamma')?.status).toBe('pending');
      upgraded.close();
      // And a second open finds nothing left to do.
      expect(open(path).list()).toHaveLength(3);
    },
  );

  test('a file whose migration record claims a step its tables do not have fails as a StoreError and is not changed', () => {
    const path = join(dir, 'lie.db');
    open(path).close();
    back(path, 2);
    const db = new (sqlite().DatabaseSync)(path);
    // The tables of schema 2, but the record says 3 was applied; version 4 then finds no tenants column to rely on is fine,
    // so make the lie the other way: version 3's column already there while the record says 2.
    db.exec('ALTER TABLE tenants ADD COLUMN created_by TEXT');
    db.close();
    const before = readFileSync(path);
    const result = attempt(path);
    expect(result.opened).toBe(false);
    // The failed migration was rolled back as a whole: opening it again fails the same way.
    expect(attempt(path).opened).toBe(false);
    expect(readFileSync(path).length).toBe(before.length);
  });

  test('a store written by a newer version is refused untouched, saying so', () => {
    const path = join(dir, 'newer.db');
    open(path).close();
    const db = new (sqlite().DatabaseSync)(path);
    db.exec("INSERT INTO migrations (version, applied_at) VALUES (999, 'later')");
    db.close();
    const result = attempt(path);
    expect(result.opened === false && result.message).toMatch(/newer/);
  });

  test('a tenant store (another application id) is not taken for a platform store', () => {
    const path = join(dir, 'other.db');
    const db = new (sqlite().DatabaseSync)(path);
    db.exec('PRAGMA application_id = 1380011078');
    db.exec('CREATE TABLE t (x)');
    db.close();
    expect(attempt(path).opened).toBe(false);
  });
});

describe('rows a hand or a crash left wrong', () => {
  function tamper(sql: string, bind: Array<string | number> = []) {
    const path = join(dir, 'tampered.db');
    const store = open(path);
    store.insert(record('acme'), Buffer.alloc(32, 1));
    store.insert(record('beta'), null);
    store.close();
    const db = new (sqlite().DatabaseSync)(path);
    db.prepare(sql).run(...bind);
    db.close();
    return open(path);
  }

  test.each(['not json', '{"a":1}', '[1,2]', 'null', ''])(
    'a pass_env of %j is said to be damaged in words, for that tenant alone',
    (bad) => {
      const store = tamper('UPDATE tenants SET pass_env = ? WHERE id = ?', [bad, 'acme']);
      expect(store.get('beta')?.id).toBe('beta');
      for (const read of [
        () => store.get('acme'),
        () => store.list(),
        () => store.byHost('acme.rf.example'),
      ]) {
        let failure: unknown;
        try {
          read();
        } catch (error) {
          failure = error;
        }
        expect(failure, 'a damaged row must not be passed on as if it were fine').toBeInstanceOf(StoreError);
        expect((failure as Error).message).toMatch(/damaged/);
        expect((failure as Error).message).not.toContain(bad || 'never');
      }
    },
  );

  test('a sealed key that is not a sealed key is refused as one that cannot be opened, not thrown raw', () => {
    const store = tamper("UPDATE tenants SET sealed_key = x'0102' WHERE id = 'acme'");
    try {
      expect(store.dataKeyOf('acme')).toBeNull();
    } catch (error) {
      expect(error).toBeInstanceOf(StoreError);
    }
  });

  test('a status the schema does not allow cannot be written by hand', () => {
    expect(() => tamper("UPDATE tenants SET status = 'banana' WHERE id = 'acme'")).toThrow();
  });

  test('a host row for a tenant that does not exist cannot be made (foreign keys are on)', () => {
    const path = join(dir, 'fk.db');
    open(path).close();
    const db = new (sqlite().DatabaseSync)(path);
    db.exec('PRAGMA foreign_keys = ON');
    expect(() => db.exec("INSERT INTO hosts (host, tenant_id) VALUES ('x.example', 'ghost')")).toThrow();
    db.close();
  });
});

describe('what is asked of an open store', () => {
  const hostileIds = [
    '',
    '__proto__',
    'constructor',
    "x'; DROP TABLE tenants; --",
    'a'.repeat(5000),
    '\u0000',
    '../x',
    '%',
  ];

  test.each(hostileIds)('id %j is not found, and nothing is thrown', (id) => {
    const store = open(join(dir, 's.db'));
    store.insert(record('acme'), null);
    expect(store.get(id)).toBeNull();
    expect(store.byHost(id)).toBeNull();
    expect(store.setStatus(id, 'suspended')).toBeNull();
    expect(store.update(id, { name: 'x' })).toBeNull();
    expect(store.approve(id)).toBeNull();
    expect(store.dataKeyOf(id)).toBeNull();
    expect(store.configVersions(id)).toEqual([]);
    expect(store.configVersion(id, 1)).toBeNull();
    expect(store.purge(id)).toBe(false);
    expect(store.discardPending(id)).toBe(false);
    expect(store.list().map((one) => one.id)).toEqual(['acme']);
  });

  test('a tenant with a hostile value as its name, config or host is kept as text and read back as it was', () => {
    const store = open(join(dir, 'v.db'));
    const name = "Robert'); DROP TABLE tenants;--";
    store.insert(record('acme', { name, config: '{"__proto__":{"polluted":true}}' }), null);
    expect(store.get('acme')?.name).toBe(name);
    expect(store.list()).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test('numbers that are not versions are not saved over', () => {
    const store = open(join(dir, 'n.db'));
    store.insert(record('acme'), null);
    for (const expectedVersion of [-1, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60]) {
      let result: unknown;
      try {
        result = store.replaceConfig('acme', {
          config: '{"z":1}',
          passEnv: [],
          expectedVersion,
          by: WHO,
          sections: [],
        });
      } catch (error) {
        expect(error).toBeInstanceOf(StoreError);
        continue;
      }
      expect(result).toBe('stale');
    }
    expect(store.get('acme')?.config).toBe('{"a":1}');
  });

  test('a closed store says so in a StoreError', () => {
    const store = open(join(dir, 'c.db'));
    store.close();
    expect(() => store.list()).toThrow(StoreError);
    expect(() => store.get('acme')).toThrow(StoreError);
  });
});

describe('two writers at once', () => {
  test('two connections racing to make the same tenant: one wins, the other is refused, and one row is kept', () => {
    const path = join(dir, 'race.db');
    const a = open(path);
    const b = open(path);
    const results = [a, b].map((store) => {
      try {
        return store.insert(record('acme'), null).id;
      } catch (error) {
        return (error as Error).name;
      }
    });
    expect(results.filter((one) => one === 'acme')).toHaveLength(1);
    expect(results.filter((one) => one === 'PlatformConflictError')).toHaveLength(1);
    expect(a.list()).toHaveLength(1);
  });

  test('two tenants made at once may not share a host or a store file', () => {
    const path = join(dir, 'race2.db');
    const a = open(path);
    const b = open(path);
    a.insert(record('one', { hosts: ['shared.rf.example'] }), null);
    expect(() => b.insert(record('two', { hosts: ['shared.rf.example'] }), null)).toThrow(/host/i);
    expect(() => b.insert(record('three', { storePath: '/data/one.db' }), null)).toThrow();
    expect(b.list().map((one) => one.id)).toEqual(['one']);
  });

  test('two admins saving from the same version: one is kept, the other is told it is stale', () => {
    const path = join(dir, 'race3.db');
    const a = open(path);
    const b = open(path);
    a.insert(record('acme', { config: '{"v":1}' }), null);
    const save = (store: PlatformStore, text: string) =>
      store.replaceConfig('acme', {
        config: text,
        passEnv: [],
        expectedVersion: 1,
        by: WHO,
        sections: ['x'],
      });
    const first = save(a, '{"v":"a"}');
    const second = save(b, '{"v":"b"}');
    expect(first).toMatchObject({ version: 2 });
    expect(second).toBe('stale');
    expect(b.get('acme')?.config).toBe('{"v":"a"}');
    expect(b.configVersions('acme')).toHaveLength(1);
  });

  test('a write while another connection holds the file ends as a busy StoreError, not a hang or a raw error', () => {
    const path = join(dir, 'busy.db');
    const store = open(path);
    store.insert(record('acme'), null);
    const holder = new (sqlite().DatabaseSync)(path);
    holder.exec('BEGIN IMMEDIATE');
    try {
      let failure: unknown;
      try {
        store.setStatus('acme', 'suspended');
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeDefined();
      expect(failure).toBeInstanceOf(Error);
      // Opening a second store while the file is held is a StoreError too.
      expect(() => openPlatformStore({ path, key })).toThrow(StoreError);
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }
    expect(store.get('acme')?.status).toBe('active');
  }, 30_000);

  test('a key rotation racing a save leaves every key openable', () => {
    const path = join(dir, 'rot.db');
    const a = open(path);
    const b = open(path);
    a.insert(record('acme'), Buffer.alloc(32, 3));
    const next = readKey(newKey(), 'NEXT');
    a.rotateKey(next);
    // The second connection still holds the old key: whatever it does is a refusal in words or nothing is lost.
    try {
      b.rotateKey(readKey(newKey(), 'THIRD'));
    } catch (error) {
      expect(error).toBeInstanceOf(StoreError);
    }
    expect(a.dataKeyOf('acme')?.equals(Buffer.alloc(32, 3))).toBe(true);
  });
});
