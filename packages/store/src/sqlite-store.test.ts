import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { newKey, readKey, seal } from './seal.js';
import { openMemoryStore, openStore, STORE_SCHEMA_VERSION } from './sqlite-store.js';
import {
  type Actor,
  MAX_AUDIT_KEPT,
  SettingRejectedError,
  type Store,
  StoreError,
  VaultError,
} from './store.js';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const ada: Actor = { name: 'Ada Admin', email: 'ada@example.com' };
const bob: Actor = { name: 'Bob Boss', email: 'bob@example.com' };
const MARKER = 'MARKER-s3cret-7f3a9c';

const schemas = () =>
  new Map<string, z.ZodType>([
    ['days', z.number().int().min(1).max(90)],
    ['names', z.array(z.string().min(1).max(20)).max(3)],
    ['limits', z.strictObject({ a: z.number().int().nullable().default(1), b: z.number().int().optional() })],
  ]);

const key = () => readKey(newKey(), 'K');
const tmpPath = () => join(mkdtempSync(join(tmpdir(), 'rf-store-')), 'store.db');
function clock(start = '2026-11-24T09:00:00.000Z') {
  let at = new Date(start).getTime();
  return () => {
    at += 1000;
    return new Date(at);
  };
}
const memory = (over: Partial<Parameters<typeof openMemoryStore>[0]> = {}): Store =>
  openMemoryStore({ key: key(), schemas: schemas(), now: clock(), ...over });

function reason(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    if (error instanceof StoreError) return error.reason;
    throw error;
  }
  return 'no error';
}

// --- settings ---

test('a new store holds no overrides, no secrets and no history', () => {
  const store = memory();
  expect(store.settings.all()).toEqual({ overrides: [], problems: [] });
  expect(store.vault.list()).toEqual([]);
  expect(store.audit.list()).toEqual([]);
});

test('a setting that is set is read back with who set it and when', () => {
  const store = memory();
  const set = store.settings.set('days', 7, ada);
  expect(set).toEqual({ key: 'days', value: 7, by: ada, at: '2026-11-24T09:00:02.000Z' });
  expect(store.settings.all().overrides).toEqual([set]);
});

test('what is kept is what the schema made of the value, defaults filled in', () => {
  const store = memory();
  expect(store.settings.set('limits', {}, ada).value).toEqual({ a: 1 });
  expect(store.settings.all().overrides[0]?.value).toEqual({ a: 1 });
});

test('setting again replaces, and removing returns to nothing', () => {
  const store = memory();
  store.settings.set('days', 7, ada);
  store.settings.set('days', 8, bob);
  expect(store.settings.all().overrides).toMatchObject([{ key: 'days', value: 8, by: bob }]);
  expect(store.settings.remove('days', ada)).toBe(true);
  expect(store.settings.all().overrides).toEqual([]);
  expect(store.settings.remove('days', ada)).toBe(false);
});

test('a key that is not in the registry is refused, whatever it is called', () => {
  const store = memory();
  for (const name of ['server.port', '__proto__', 'constructor', 'toString', 'days.x', '', 'days ']) {
    expect(() => store.settings.set(name, 7, ada)).toThrow(SettingRejectedError);
    expect(() => store.settings.remove(name, ada)).toThrow(SettingRejectedError);
  }
  expect(store.settings.all().overrides).toEqual([]);
  expect(store.audit.list()).toEqual([]);
});

test('a value the schema refuses is not kept, and the refusal says where and why', () => {
  const store = memory();
  let caught: SettingRejectedError | null = null;
  try {
    store.settings.set('limits', { a: 'many', extra: 1 }, ada);
  } catch (error) {
    caught = error as SettingRejectedError;
  }
  expect(caught).toBeInstanceOf(SettingRejectedError);
  expect(caught?.code).toBe('invalid');
  expect(caught?.issues.map((issue) => issue.path)).toEqual(expect.arrayContaining(['a', '']));
  // A field that is not part of the setting is said to be there, and not named: its name is the sender's text.
  expect(JSON.stringify(caught?.issues)).toMatch(/a field that is not part of this setting/);
  expect(JSON.stringify(caught?.issues)).not.toContain('extra');
  expect(store.settings.all().overrides).toEqual([]);
  expect(store.audit.list()).toEqual([]);
});

test('a stored value that no longer fits is left out and reported, and the rest are still read', () => {
  const path = tmpPath();
  const k = key();
  const first = openStore({ path, key: k, schemas: schemas(), now: clock() });
  first.settings.set('days', 80, ada);
  first.settings.set('names', ['x'], ada);
  first.close();
  // A later version narrows one setting and drops the other: the rows are still there.
  const narrower = new Map<string, z.ZodType>([['days', z.number().int().max(30)]]);
  const later = openStore({ path, key: k, schemas: narrower, now: clock() });
  const { overrides, problems } = later.settings.all();
  expect(overrides).toEqual([]);
  expect(problems.map((problem) => problem.key).sort()).toEqual(['days', 'names']);
  expect(problems.find((problem) => problem.key === 'names')?.message).toMatch(/no longer a setting/);
  // Still removable: that is how an admin clears the problem.
  expect(later.settings.remove('days', ada)).toBe(true);
  expect(later.settings.remove('names', ada)).toBe(true);
  expect(later.settings.all()).toEqual({ overrides: [], problems: [] });
  later.close();
});

test('a stored value that is not JSON at all is reported, never thrown', () => {
  const path = tmpPath();
  const k = key();
  openStore({ path, key: k, schemas: schemas(), now: clock() }).close();
  const raw = new DatabaseSync(path);
  raw
    .prepare('INSERT INTO settings (key, value, who_name, who_email, at) VALUES (?, ?, ?, ?, ?)')
    .run('days', '{not json', 'x', 'x@example.com', '2026-01-01T00:00:00.000Z');
  raw.close();
  const store = openStore({ path, key: k, schemas: schemas(), now: clock() });
  expect(store.settings.all()).toMatchObject({ overrides: [], problems: [{ key: 'days' }] });
  store.close();
});

// --- audit ---

test('every change is in the history, newest first, with the value before and after', () => {
  const store = memory();
  store.settings.set('days', 7, ada);
  store.settings.set('days', 8, bob);
  store.settings.remove('days', ada);
  expect(store.audit.list()).toMatchObject([
    { kind: 'setting', target: 'days', action: 'remove', by: ada, before: '8', after: null },
    { kind: 'setting', target: 'days', action: 'set', by: bob, before: '7', after: '8' },
    { kind: 'setting', target: 'days', action: 'set', by: ada, before: null, after: '7' },
  ]);
});

test('the history is bounded: so many rows at most, whatever is asked for', () => {
  const store = memory();
  for (let n = 1; n <= 12; n += 1) store.settings.set('days', n, ada);
  expect(store.audit.list(5)).toHaveLength(5);
  expect(store.audit.list(5)[0]?.after).toBe('12');
  expect(store.audit.list(0)).toHaveLength(1);
  expect(store.audit.list(1_000_000).length).toBeLessThanOrEqual(500);
  expect(store.audit.list(Number.NaN)).toHaveLength(12);
});

test('a name or email longer than a person has is cut, not refused', () => {
  const store = memory();
  const long = { name: 'n'.repeat(5000), email: `${'e'.repeat(5000)}@example.com` };
  store.settings.set('days', 7, long);
  const [entry] = store.audit.list();
  expect(entry?.by.name.length).toBeLessThanOrEqual(200);
  expect(entry?.by.email.length).toBeLessThanOrEqual(254);
});

test('two stores on one file writing the same key by turns lose neither change from the history', () => {
  const path = tmpPath();
  const k = key();
  const one = openStore({ path, key: k, schemas: schemas(), now: clock() });
  const two = openStore({ path, key: k, schemas: schemas(), now: clock() });
  for (let n = 0; n < 20; n += 1)
    (n % 2 === 0 ? one : two).settings.set('days', n + 1, n % 2 === 0 ? ada : bob);
  const history = one.audit.list(100);
  expect(history).toHaveLength(20);
  // Each change saw the one before it: the chain of before and after has no gap.
  const oldestFirst = [...history].reverse();
  oldestFirst.forEach((entry, at) => {
    expect(entry.after).toBe(String(at + 1));
    expect(entry.before).toBe(at === 0 ? null : String(at));
  });
  expect(two.settings.all().overrides[0]?.value).toBe(20);
  one.close();
  two.close();
});

test('writes sent at the same moment are each in the history', async () => {
  const store = memory();
  await Promise.all(
    Array.from({ length: 10 }, (_, n) =>
      Promise.resolve().then(() => store.settings.set('days', n + 1, ada)),
    ),
  );
  expect(store.audit.list(100)).toHaveLength(10);
});

// --- vault ---

test('a secret can be set, replaced, listed by name and deleted; the list never holds a value', () => {
  const store = memory();
  expect(store.vault.set('MODEL_KEY', MARKER, ada)).toBe('set');
  expect(store.vault.set('MODEL_KEY', `${MARKER}-2`, bob)).toBe('replaced');
  const listed = store.vault.list();
  expect(listed).toEqual([{ name: 'MODEL_KEY', purpose: 'other', by: bob, at: expect.any(String) }]);
  expect(JSON.stringify(listed)).not.toContain(MARKER);
  expect(store.vault.reveal('MODEL_KEY')).toBe(`${MARKER}-2`);
  expect(store.vault.delete('MODEL_KEY', ada)).toBe(true);
  expect(store.vault.delete('MODEL_KEY', ada)).toBe(false);
  expect(store.vault.reveal('MODEL_KEY')).toBeNull();
  expect(store.vault.list()).toEqual([]);
});

test('the history says a secret was set, replaced and deleted, and never what it was', () => {
  const store = memory();
  store.vault.set('A_SECRET', MARKER, ada);
  store.vault.set('A_SECRET', `${MARKER}-again`, ada);
  store.vault.delete('A_SECRET', bob);
  const history = store.audit.list();
  expect(history.map((entry) => [entry.kind, entry.target, entry.action, entry.before, entry.after])).toEqual(
    [
      ['secret', 'A_SECRET', 'delete', null, null],
      ['secret', 'A_SECRET', 'replace', null, null],
      ['secret', 'A_SECRET', 'set', null, null],
    ],
  );
  expect(JSON.stringify(history)).not.toContain(MARKER);
});

test('the file on disk holds no secret in the clear', () => {
  const path = tmpPath();
  const store = openStore({ path, key: key(), schemas: schemas(), now: clock() });
  store.vault.set('A_SECRET', MARKER, ada);
  store.close();
  expect(readFileSync(path).includes(MARKER)).toBe(false);
});

test('a secret name must look like the name of an environment variable', () => {
  const store = memory();
  for (const name of [
    '',
    '1ABC',
    'has space',
    'A-B',
    'A.B',
    'é',
    'A'.repeat(101),
    MARKER,
    // Upper case only: a name is shown to everyone and kept for good, so it is plainly a name.
    'lower_case',
    'Mixed_Case',
    '_LEADING',
    '__proto__',
    'constructor',
  ]) {
    let message = '';
    try {
      store.vault.set(name, 'v', ada);
    } catch (error) {
      expect(error).toBeInstanceOf(VaultError);
      message = (error as Error).message;
    }
    expect(message).not.toBe('');
    // A secret pasted where the name goes is refused without being repeated.
    if (name.length > 3) expect(message).not.toContain(name);
  }
  expect(store.vault.set('A', 'v', ada)).toBe('set');
  expect(store.vault.set(`A${'9_'.repeat(49)}Z`, 'v', ada)).toBe('set');
  expect(store.vault.list()).toHaveLength(2);
});

test('a secret value is bounded, and a refusal never repeats it', () => {
  const store = memory();
  for (const value of ['', 'x'.repeat(8193), 7, null, { value: MARKER }]) {
    let caught: unknown;
    try {
      store.vault.set('A_SECRET', value as string, ada);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(VaultError);
    expect(String((caught as Error).message)).not.toContain(MARKER);
  }
  expect(store.vault.set('A_SECRET', 'x'.repeat(8192), ada)).toBe('set');
});

test('only so many secrets are kept', () => {
  const store = memory();
  for (let n = 0; n < 200; n += 1) store.vault.set(`S_${n}`, 'v', ada);
  expect(() => store.vault.set('ONE_MORE', 'v', ada)).toThrow(VaultError);
  // Replacing one that is there is still allowed.
  expect(store.vault.set('S_0', 'w', ada)).toBe('replaced');
});

test('a row moved under another name, or changed, fails clearly and gives nothing back', () => {
  const path = tmpPath();
  const k = key();
  const store = openStore({ path, key: k, schemas: schemas(), now: clock() });
  store.vault.set('ONE', `${MARKER}-one`, ada);
  store.vault.set('TWO', `${MARKER}-two`, ada);
  const raw = new DatabaseSync(path);
  const sealedOne = raw.prepare('SELECT sealed FROM secrets WHERE name = ?').get('ONE') as {
    sealed: Uint8Array;
  };
  raw.prepare('UPDATE secrets SET sealed = ? WHERE name = ?').run(sealedOne.sealed, 'TWO');
  raw.close();
  expect(store.vault.reveal('ONE')).toBe(`${MARKER}-one`);
  let message = '';
  try {
    store.vault.reveal('TWO');
  } catch (error) {
    expect(error).toBeInstanceOf(VaultError);
    message = (error as Error).message;
  }
  expect(message).toMatch(/TWO/);
  expect(message).not.toContain(MARKER);
  store.close();
});

test('without the key, settings are read and the vault says it has no key', () => {
  const path = tmpPath();
  const first = openStore({ path, key: key(), schemas: schemas(), now: clock() });
  first.settings.set('days', 7, ada);
  first.vault.set('A_SECRET', MARKER, ada);
  first.close();
  const keyless = openStore({ path, key: null, schemas: schemas(), readOnly: true });
  expect(keyless.settings.all().overrides).toMatchObject([{ key: 'days', value: 7 }]);
  expect(keyless.vault.list().map((secret) => secret.name)).toEqual(['A_SECRET']);
  expect(() => keyless.vault.reveal('A_SECRET')).toThrow(VaultError);
  expect(() => keyless.vault.set('B', 'v', ada)).toThrow(VaultError);
  expect(reason(() => keyless.settings.set('days', 8, ada))).toBe('read-only');
  keyless.close();
});

// --- the file ---

test('the file is created for its owner alone, and stays that way', () => {
  const path = tmpPath();
  const store = openStore({ path, key: key(), schemas: schemas() });
  store.settings.set('days', 7, ada);
  store.close();
  expect(statSync(path).mode & 0o777).toBe(0o600);
  // One made wider by hand is narrowed again when next opened to write.
  chmodSync(path, 0o644);
  openStore({ path, key: null, schemas: schemas() }).close();
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test('a path that is not absolute, or whose directory is missing, is refused', () => {
  expect(reason(() => openStore({ path: 'store.db', key: key(), schemas: schemas() }))).toBe('unreadable');
  expect(
    reason(() => openStore({ path: join(tmpPath(), 'missing', 'store.db'), key: key(), schemas: schemas() })),
  ).toBe('unreadable');
});

test('a store that is not there is not made by a reader', () => {
  const path = tmpPath();
  expect(reason(() => openStore({ path, key: null, schemas: schemas(), readOnly: true }))).toBe('absent');
  expect(() => statSync(path)).toThrow();
});

test('the wrong key is refused when the store is opened, before anything is served', () => {
  const path = tmpPath();
  const first = openStore({ path, key: key(), schemas: schemas() });
  first.vault.set('A_SECRET', MARKER, ada);
  first.close();
  expect(reason(() => openStore({ path, key: key(), schemas: schemas() }))).toBe('wrong-key');
});

test('a file that is something else, cut short or empty of sense is refused, and left as it was', () => {
  const garbage = tmpPath();
  writeFileSync(garbage, 'this is a text file, not a database\n'.repeat(200));
  expect(reason(() => openStore({ path: garbage, key: key(), schemas: schemas() }))).toBe('damaged');
  expect(readFileSync(garbage, 'utf8')).toMatch(/^this is a text file/);

  const cut = tmpPath();
  const k = key();
  const store = openStore({ path: cut, key: k, schemas: schemas() });
  for (let n = 0; n < 300; n += 1) store.settings.set('names', [`n${n}`], ada);
  store.close();
  truncateSync(cut, Math.floor(statSync(cut).size / 2));
  expect(reason(() => openStore({ path: cut, key: k, schemas: schemas() }))).toBe('damaged');
});

test("another program's database is refused and not written to", () => {
  const path = tmpPath();
  const other = new DatabaseSync(path);
  other.exec('CREATE TABLE settings (key TEXT, value TEXT); CREATE TABLE theirs (x)');
  other.close();
  const before = readFileSync(path);
  expect(reason(() => openStore({ path, key: key(), schemas: schemas() }))).toBe('not-a-store');
  expect(readFileSync(path).equals(before)).toBe(true);
});

test('a store written by a newer Rangefinder is refused', () => {
  const path = tmpPath();
  const k = key();
  openStore({ path, key: k, schemas: schemas() }).close();
  const raw = new DatabaseSync(path);
  raw
    .prepare('INSERT INTO migrations (version, applied_at) VALUES (?, ?)')
    .run(STORE_SCHEMA_VERSION + 1, '2030-01-01T00:00:00.000Z');
  raw.close();
  let message = '';
  try {
    openStore({ path, key: k, schemas: schemas() });
  } catch (error) {
    expect((error as StoreError).reason).toBe('newer');
    message = (error as Error).message;
  }
  expect(message).toMatch(/newer/);
});

test('an existing store opens again with everything in it', () => {
  const path = tmpPath();
  const k = key();
  const first = openStore({ path, key: k, schemas: schemas(), now: clock() });
  first.settings.set('days', 7, ada);
  first.vault.set('A_SECRET', MARKER, ada);
  first.close();
  const again = openStore({ path, key: k, schemas: schemas(), now: clock() });
  expect(again.settings.all().overrides).toMatchObject([{ key: 'days', value: 7 }]);
  expect(again.vault.reveal('A_SECRET')).toBe(MARKER);
  expect(again.audit.list()).toHaveLength(2);
  again.close();
});

test('a store that has been closed says so, and does not crash', () => {
  const store = memory();
  store.close();
  store.close();
  expect(reason(() => store.settings.all())).toBe('unreadable');
});

test('the history cannot be rewritten, even by something with the file open', () => {
  const path = tmpPath();
  const store = openStore({ path, key: key(), schemas: schemas(), now: clock() });
  store.settings.set('days', 7, ada);
  const raw = new DatabaseSync(path);
  expect(() => raw.exec("UPDATE audit SET who_name = 'someone else'")).toThrow(/append-only/);
  expect(() => raw.exec('DELETE FROM audit')).toThrow(/append-only/);
  raw.close();
  expect(store.audit.list()).toMatchObject([{ by: ada }]);
  store.close();
});

// --- after review ---

function failure(work: () => unknown): StoreError {
  try {
    work();
  } catch (error) {
    if (error instanceof StoreError) return error;
    throw error;
  }
  throw new Error('nothing was refused');
}

test('a store that cannot be written to is refused when it is opened, in words of its own', () => {
  const path = tmpPath();
  const k = key();
  openStore({ path, key: k, schemas: schemas() }).close();
  // What a file on a read-only volume looks like to SQLite: it opens, and the first write is refused.
  const refused = failure(() =>
    openStore({
      path,
      key: k,
      schemas: schemas(),
      open: (location) => new DatabaseSync(location, { readOnly: true }),
    }),
  );
  expect(refused.reason).toBe('read-only');
  expect(refused.message).toMatch(/cannot be written to/);
  expect(refused.message).not.toContain(k.toString('base64'));
});

test('a file Rangefinder is not permitted to open says so', () => {
  const path = tmpPath();
  openStore({ path, key: key(), schemas: schemas() }).close();
  const denied = Object.assign(new Error('unable to open database file'), { errcode: 14 });
  const refused = failure(() =>
    openStore({
      path,
      key: key(),
      schemas: schemas(),
      open: () => {
        throw denied;
      },
    }),
  );
  expect(refused.reason).toBe('unreadable');
  expect(refused.message).toMatch(/not permitted|permission/i);
  expect(refused.message).not.toMatch(/unable to open database file/);
});

test.skipIf(process.getuid?.() === 0)('a real file without permission says so', () => {
  const path = tmpPath();
  openStore({ path, key: key(), schemas: schemas() }).close();
  chmodSync(path, 0o000);
  const refused = failure(() => openStore({ path, key: key(), schemas: schemas(), readOnly: true }));
  expect(refused.message).toMatch(/not permitted|permission/i);
  chmodSync(path, 0o600);
});

test('a store with a table missing says that tables are missing, and which', () => {
  const path = tmpPath();
  const k = key();
  openStore({ path, key: k, schemas: schemas() }).close();
  const raw = new DatabaseSync(path);
  raw.exec('DROP TABLE secrets');
  raw.close();
  const refused = failure(() => openStore({ path, key: k, schemas: schemas() }));
  expect(refused.reason).toBe('damaged');
  expect(refused.message).toMatch(/missing.*secrets/);

  const none = tmpPath();
  openStore({ path: none, key: k, schemas: schemas() }).close();
  const gone = new DatabaseSync(none);
  gone.exec('DROP TABLE migrations');
  gone.close();
  expect(failure(() => openStore({ path: none, key: k, schemas: schemas() })).message).toMatch(
    /missing.*migrations/,
  );
});

test('a store whose version makes no sense says so, apart from one that is merely newer', () => {
  for (const version of [-3, 0]) {
    const path = tmpPath();
    const k = key();
    openStore({ path, key: k, schemas: schemas() }).close();
    const raw = new DatabaseSync(path);
    raw.exec('DELETE FROM migrations');
    if (version !== 0)
      raw.prepare('INSERT INTO migrations (version, applied_at) VALUES (?, ?)').run(version, 'x');
    raw.close();
    const refused = failure(() => openStore({ path, key: k, schemas: schemas() }));
    expect(refused.reason).toBe('damaged');
    expect(refused.message).toMatch(/version/);
    expect(refused.message).not.toMatch(/newer/);
  }
});

test('a store.path that is a symbolic link is refused, whether or not it leads anywhere', () => {
  const real = tmpPath();
  const k = key();
  openStore({ path: real, key: k, schemas: schemas() }).close();
  const link = join(mkdtempSync(join(tmpdir(), 'rf-store-')), 'link.db');
  symlinkSync(real, link);
  const dangling = join(mkdtempSync(join(tmpdir(), 'rf-store-')), 'dangling.db');
  symlinkSync(join(tmpdir(), 'rf-nowhere-at-all', 'x.db'), dangling);
  for (const path of [link, dangling]) {
    for (const readOnly of [false, true]) {
      const refused = failure(() => openStore({ path, key: k, schemas: schemas(), readOnly }));
      expect(refused.reason).toBe('unreadable');
      expect(refused.message).toMatch(/symbolic link/);
    }
  }
  // Nothing was made where the dangling link points.
  expect(() => statSync(join(tmpdir(), 'rf-nowhere-at-all', 'x.db'))).toThrow();
});

test("the file is its owner's alone after every open that may write, even when it was made wider in between", () => {
  const path = tmpPath();
  writeFileSync(path, '', { mode: 0o666 });
  chmodSync(path, 0o666);
  openStore({ path, key: key(), schemas: schemas() }).close();
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test('what is deleted is overwritten, not left in the file: secure_delete is on', () => {
  const seen: InstanceType<typeof DatabaseSync>[] = [];
  const store = openStore({
    path: tmpPath(),
    key: key(),
    schemas: schemas(),
    open: (location, options) => {
      const db = new DatabaseSync(location, options);
      seen.push(db);
      return db;
    },
  });
  expect(seen[0]?.prepare('PRAGMA secure_delete').get()).toEqual({ secure_delete: 1 });
  store.close();
});

test('a file locked by another program costs a reader a short wait and a clear refusal, not a hang', () => {
  const path = tmpPath();
  const k = key();
  const store = openStore({ path, key: k, schemas: schemas() });
  store.settings.set('days', 7, ada);
  const other = new DatabaseSync(path);
  other.exec('BEGIN EXCLUSIVE');
  try {
    const began = Date.now();
    expect(reason(() => store.settings.all())).toBe('busy');
    expect(Date.now() - began).toBeLessThan(900);
    // A write may wait longer, and is still bounded.
    const writing = Date.now();
    expect(reason(() => store.settings.set('days', 8, ada))).toBe('busy');
    expect(Date.now() - writing).toBeLessThan(5000);
  } finally {
    other.exec('ROLLBACK');
    other.close();
  }
  expect(store.settings.all().overrides).toMatchObject([{ value: 7 }]);
  store.close();
});

test('the history keeps its newest rows and no more; anything else that deletes or changes a row is still refused', () => {
  const path = tmpPath();
  const store = openStore({ path, key: key(), schemas: schemas(), now: clock() });
  const raw = new DatabaseSync(path);
  raw.exec('BEGIN');
  const insert = raw.prepare(
    "INSERT INTO audit (at, who_name, who_email, kind, target, action, before, after) VALUES ('t', 'n', 'e', 'setting', 'days', 'set', NULL, ?)",
  );
  for (let n = 1; n <= MAX_AUDIT_KEPT + 20; n += 1) insert.run(String(n));
  raw.exec('COMMIT');
  expect(MAX_AUDIT_KEPT).toBe(5000);
  // The next change prunes as it is recorded.
  store.settings.set('days', 7, ada);
  const count = () => Number(raw.prepare('SELECT COUNT(*) AS n FROM audit').get()?.n);
  expect(count()).toBe(MAX_AUDIT_KEPT);
  expect(store.audit.list(1)[0]).toMatchObject({ after: '7', by: ada });
  expect(
    raw.prepare('SELECT MIN(CAST(after AS INTEGER)) AS oldest FROM audit WHERE who_name = ?').get('n'),
  ).toEqual({
    oldest: 22,
  });
  // The rows that are kept cannot be deleted or changed by anything.
  expect(() => raw.exec('DELETE FROM audit')).toThrow(/append-only/);
  expect(() => raw.exec('DELETE FROM audit WHERE id = (SELECT MIN(id) FROM audit)')).toThrow(/append-only/);
  expect(() => raw.exec('DELETE FROM audit WHERE id = (SELECT MAX(id) FROM audit)')).toThrow(/append-only/);
  expect(() => raw.exec("UPDATE audit SET who_name = 'x' WHERE id = (SELECT MIN(id) FROM audit)")).toThrow(
    /append-only/,
  );
  expect(count()).toBe(MAX_AUDIT_KEPT);
  raw.close();
  store.close();
});

test('a store made before the history was bounded is brought up to date when opened', () => {
  const path = tmpPath();
  const k = key();
  const first = openStore({ path, key: k, schemas: schemas(), now: clock() });
  first.settings.set('days', 7, ada);
  first.close();
  // As version 1 left it: every delete refused, and no record of version 2.
  const raw = new DatabaseSync(path);
  raw.exec(`
    DROP TRIGGER audit_no_delete;
    CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit
      BEGIN SELECT RAISE(ABORT, 'the history is append-only'); END;
    DROP TABLE usage;
    DROP TABLE people;
    DROP TABLE error_journal;
    DROP TABLE agent_jobs;
    DROP TABLE sessions;
    DROP TABLE deactivated;
    ALTER TABLE secrets DROP COLUMN purpose;
    DELETE FROM migrations WHERE version >= 2;
  `);
  raw.close();
  expect(reason(() => openStore({ path, key: null, schemas: schemas(), readOnly: true }))).toBe('absent');
  const again = openStore({ path, key: k, schemas: schemas(), now: clock() });
  again.settings.set('days', 8, ada);
  expect(again.audit.list()).toHaveLength(2);
  again.close();
  const check = new DatabaseSync(path);
  expect(check.prepare('SELECT MAX(version) AS v FROM migrations').get()).toEqual({
    v: STORE_SCHEMA_VERSION,
  });
  expect(() => check.exec('DELETE FROM audit')).toThrow(/append-only/);
  check.close();
});

// --- what a secret is for ---

test('a secret has a purpose, listed and recorded, and "other" when none is said', () => {
  const store = memory();
  store.vault.set('MODEL_KEY', MARKER, ada, 'model-key');
  store.vault.set('GIT_TOKEN', MARKER, ada, 'git-token');
  store.vault.set('PLAIN', MARKER, ada);
  expect(store.vault.list().map((s) => [s.name, s.purpose])).toEqual([
    ['GIT_TOKEN', 'git-token'],
    ['MODEL_KEY', 'model-key'],
    ['PLAIN', 'other'],
  ]);
  const history = store.audit.list();
  expect(history.map((e) => [e.target, e.purpose, e.before, e.after])).toEqual([
    ['PLAIN', 'other', null, null],
    ['GIT_TOKEN', 'git-token', null, null],
    ['MODEL_KEY', 'model-key', null, null],
  ]);
  expect(JSON.stringify(history)).not.toContain(MARKER);
  expect(() => store.vault.set('X', 'v', ada, 'anything' as never)).toThrow(VaultError);
});

test('a secret is revealed for a purpose only when it is kept for exactly that', () => {
  const store = memory();
  store.vault.set('JIRA_TOKEN', MARKER, ada, 'other');
  store.vault.set('MODEL_KEY', 'the-model-key', ada, 'model-key');
  expect(store.vault.reveal('MODEL_KEY', 'model-key')).toBe('the-model-key');
  expect(store.vault.reveal('MODEL_KEY')).toBe('the-model-key');
  expect(store.vault.reveal('MISSING', 'model-key')).toBeNull();
  for (const [name, purpose] of [
    ['JIRA_TOKEN', 'model-key'],
    ['JIRA_TOKEN', 'git-token'],
    ['MODEL_KEY', 'git-token'],
    ['MODEL_KEY', 'other'],
  ] as const) {
    let thrown: unknown;
    try {
      store.vault.reveal(name, purpose);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(VaultError);
    expect((thrown as VaultError).code).toBe('wrong_purpose');
    expect((thrown as VaultError).message).not.toContain(MARKER);
  }
});

test('the purpose changes only by setting the secret again', () => {
  const store = memory();
  store.vault.set('KEY', 'first', ada, 'other');
  expect(() => store.vault.reveal('KEY', 'model-key')).toThrow(VaultError);
  expect(store.vault.set('KEY', 'second', bob, 'model-key')).toBe('replaced');
  expect(store.vault.reveal('KEY', 'model-key')).toBe('second');
  expect(store.audit.list()[0]).toMatchObject({ action: 'replace', purpose: 'model-key', by: bob });
});

test('a row relabelled by hand does not open: the purpose is sealed in with the value', () => {
  const path = tmpPath();
  const k = key();
  const store = openStore({ path, key: k, schemas: schemas() });
  store.vault.set('JIRA_TOKEN', MARKER, ada, 'other');
  store.vault.set('GIT_TOKEN', MARKER, ada, 'git-token');
  store.close();
  const db = new DatabaseSync(path);
  db.exec("UPDATE secrets SET purpose = 'model-key'");
  db.close();
  const again = openStore({ path, key: k, schemas: schemas() });
  for (const name of ['JIRA_TOKEN', 'GIT_TOKEN']) {
    let thrown: unknown;
    try {
      again.vault.reveal(name, 'model-key');
    } catch (error) {
      thrown = error;
    }
    expect((thrown as VaultError).code).toBe('unreadable');
    expect(String(thrown)).not.toContain(MARKER);
  }
  // A purpose that is none of the list is "other", and that does not open what was sealed as something else.
  const odd = new DatabaseSync(path);
  odd.exec("UPDATE secrets SET purpose = 'root' WHERE name = 'GIT_TOKEN'");
  odd.close();
  const third = openStore({ path, key: k, schemas: schemas() });
  expect(third.vault.list().find((s) => s.name === 'GIT_TOKEN')?.purpose).toBe('other');
  expect(() => third.vault.reveal('GIT_TOKEN')).toThrow(VaultError);
});

test('a store from before purposes is brought up to date: its secrets are "other" and still open', () => {
  const path = tmpPath();
  const k = key();
  // A version 2 store, made as that version made it: no purpose column, sealed under the name alone.
  const first = openStore({ path, key: k, schemas: schemas() });
  first.close();
  const db = new DatabaseSync(path);
  db.exec('DROP TABLE usage');
  db.exec('DROP TABLE people');
  db.exec('DROP TABLE error_journal');
  db.exec('DROP TABLE agent_jobs');
  db.exec('DROP TABLE sessions');
  db.exec('DROP TABLE deactivated');
  db.exec('ALTER TABLE secrets DROP COLUMN purpose');
  db.exec('DELETE FROM migrations WHERE version >= 3');
  db.prepare('INSERT INTO secrets (name, sealed, who_name, who_email, at) VALUES (?, ?, ?, ?, ?)').run(
    'OLD_SECRET',
    seal(k, 'secret:OLD_SECRET', 'old-value'),
    'Ada',
    'ada@example.com',
    '2026-11-20T00:00:00.000Z',
  );
  db.close();
  const store = openStore({ path, key: k, schemas: schemas() });
  expect(store.vault.list()).toMatchObject([{ name: 'OLD_SECRET', purpose: 'other' }]);
  expect(store.vault.reveal('OLD_SECRET')).toBe('old-value');
  expect(store.vault.reveal('OLD_SECRET', 'other')).toBe('old-value');
  expect(() => store.vault.reveal('OLD_SECRET', 'model-key')).toThrow(VaultError);
  store.close();
  // And relabelled by hand it opens as nothing.
  const hand = new DatabaseSync(path);
  hand.exec("UPDATE secrets SET purpose = 'git-token'");
  hand.close();
  const after = openStore({ path, key: k, schemas: schemas() });
  expect(() => after.vault.reveal('OLD_SECRET', 'git-token')).toThrow(VaultError);
});

// --- counts of a day ---

const use = (who: string, over: Record<string, unknown> = {}) => ({
  what: 'server-draft',
  day: '2026-11-24',
  who,
  perPerson: 2,
  perDay: 3,
  ...over,
});

test('uses are counted for a person and for everyone, and refused at either limit', () => {
  const store = memory();
  expect(store.usage.take(use('ada'))).toEqual({ ok: true });
  expect(store.usage.take(use('ada'))).toEqual({ ok: true });
  expect(store.usage.take(use('ada'))).toEqual({ ok: false, limit: 'person' });
  expect(store.usage.take(use('bob'))).toEqual({ ok: true });
  expect(store.usage.take(use('carol'))).toEqual({ ok: false, limit: 'all' });
  expect(store.usage.count(use('ada'))).toEqual({ person: 2, all: 3 });
  expect(store.usage.count(use('carol'))).toEqual({ person: 0, all: 3 });
  // Exactly as given: no folding of letter case, no trimming.
  expect(store.usage.count(use('Ada'))).toEqual({ person: 0, all: 3 });
  store.usage.giveBack(use('ada'));
  expect(store.usage.count(use('ada'))).toEqual({ person: 1, all: 2 });
  store.usage.giveBack(use('nobody'));
  expect(store.usage.count(use('ada'))).toEqual({ person: 1, all: 2 });
});

test('a new day starts the counts again, and they outlive a restart', () => {
  const path = tmpPath();
  const k = key();
  const first = openStore({ path, key: k, schemas: schemas() });
  first.usage.take(use('ada'));
  first.usage.take(use('ada'));
  first.close();
  const again = openStore({ path, key: k, schemas: schemas() });
  expect(again.usage.take(use('ada'))).toEqual({ ok: false, limit: 'person' });
  expect(again.usage.take(use('ada', { day: '2026-11-25' }))).toEqual({ ok: true });
  expect(again.usage.count(use('ada', { day: '2026-11-25' }))).toEqual({ person: 1, all: 1 });
  // Who it was is not kept as given.
  again.close();
  expect(readFileSync(path).includes(Buffer.from('ada'))).toBe(false);
});
