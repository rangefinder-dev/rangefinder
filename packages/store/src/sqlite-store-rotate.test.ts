import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { z } from 'zod';
import { newKey, open, readKey, seal } from './seal.js';
import {
  openStore,
  rotateStoreKey,
  SEALED_COLUMNS,
  storeOpensWith,
  UNSEALED_COLUMNS,
} from './sqlite-store.js';
import { MAX_SECRET_VALUE_BYTES, MAX_SECRETS, StoreError } from './store.js';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const ada = { name: 'Ada Admin', email: 'ada@example.com' };
const key = () => readKey(newKey(), 'K');
const dirOf = () => mkdtempSync(join(tmpdir(), 'rf-rotate-'));
const schemas = new Map<string, z.ZodType>();
/** Every sealed value in a file and nothing else (opening a file notes the time in meta: that is not a sealed value). */
function sha(path: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  const hash = createHash('sha256');
  for (const sql of [
    'SELECT name, sealed, purpose FROM secrets ORDER BY name',
    'SELECT who, purpose, sealed FROM people ORDER BY who, purpose',
    "SELECT value FROM meta WHERE name = 'key-check'",
  ]) {
    for (const row of db.prepare(sql).all())
      hash.update(
        JSON.stringify(
          Object.values(row).map((v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : v)),
        ),
      );
  }
  db.close();
  return hash.digest('hex');
}
const fileSha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** A store at a path with a secret of each purpose, a person's token and a plain value. */
function fill(path: string, k: Buffer) {
  const store = openStore({ path, key: k, schemas });
  store.vault.set('MODEL_KEY', 'sk-model-1', ada, 'model-key');
  store.vault.set('GIT_TOKEN', 'ghp-git-1', ada, 'git-token');
  store.vault.set('OTHER_ONE', 'other-1', ada);
  store.people.set('person-1', 'person-tracker', 'tracker-token-1', ada);
  store.people.set('person-2', 'person-github', 'github-token-2', ada);
  store.close();
}

function readAll(path: string, k: Buffer) {
  const store = openStore({ path, key: k, schemas });
  try {
    return {
      model: store.vault.reveal('MODEL_KEY'),
      git: store.vault.reveal('GIT_TOKEN'),
      other: store.vault.reveal('OTHER_ONE'),
      p1: store.people.reveal('person-1', 'person-tracker'),
      p2: store.people.reveal('person-2', 'person-github'),
    };
  } finally {
    store.close();
  }
}

const EXPECTED = {
  model: 'sk-model-1',
  git: 'ghp-git-1',
  other: 'other-1',
  p1: 'tracker-token-1',
  p2: 'github-token-2',
};

test('every secret and every person token opens with the new key afterwards, and nothing opens with the old', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  const newOne = key();
  fill(path, oldKey);
  const done = rotateStoreKey({ path, oldKey, newKey: newOne });
  expect(done).toMatchObject({
    dryRun: false,
    alreadySealed: false,
    secrets: 3,
    people: 2,
    peopleDropped: 0,
  });
  expect(done.vacuumed).toBe(true);
  expect(readAll(path, newOne)).toEqual(EXPECTED);
  expect(() => openStore({ path, key: oldKey, schemas })).toThrow(/not the one this store was made with/);
  expect(storeOpensWith(path, newOne)).toBe('yes');
  expect(storeOpensWith(path, oldKey)).toBe('no');
});

test('a dry run counts, checks that everything opens, and changes not one byte', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  fill(path, oldKey);
  const before = fileSha(path);
  const done = rotateStoreKey({ path, oldKey, newKey: key(), dryRun: true });
  expect(done).toMatchObject({ dryRun: true, secrets: 3, people: 2, peopleDropped: 0, vacuumed: false });
  expect(fileSha(path)).toBe(before);
  expect(readAll(path, oldKey)).toEqual(EXPECTED);
});

test('run again after it finished, it finds the store already sealed and changes nothing', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  const newOne = key();
  fill(path, oldKey);
  rotateStoreKey({ path, oldKey, newKey: newOne });
  const before = sha(path);
  const again = rotateStoreKey({ path, oldKey, newKey: newOne });
  expect(again).toMatchObject({ alreadySealed: true, secrets: 3, people: 2 });
  expect(sha(path)).toBe(before);
  expect(readAll(path, newOne)).toEqual(EXPECTED);
});

test('a failure before the commit leaves the store exactly as it was, sealed under the old key, and a re-run completes', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  const newOne = key();
  fill(path, oldKey);
  const before = sha(path);
  expect(() =>
    rotateStoreKey({
      path,
      oldKey,
      newKey: newOne,
      beforeCommit: () => {
        throw new Error('power cut');
      },
    }),
  ).toThrow();
  expect(sha(path)).toBe(before);
  expect(readAll(path, oldKey)).toEqual(EXPECTED);
  expect(rotateStoreKey({ path, oldKey, newKey: newOne }).alreadySealed).toBe(false);
  expect(readAll(path, newOne)).toEqual(EXPECTED);
});

test('a failure just after the commit leaves a store that opens with the new key, and a re-run finds it sealed', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  const newOne = key();
  fill(path, oldKey);
  expect(() =>
    rotateStoreKey({
      path,
      oldKey,
      newKey: newOne,
      afterCommit: () => {
        throw new Error('power cut');
      },
    }),
  ).toThrow();
  expect(readAll(path, newOne)).toEqual(EXPECTED);
  expect(rotateStoreKey({ path, oldKey, newKey: newOne }).alreadySealed).toBe(true);
});

test('a wrong current key, the same key, a bad length and a missing file are refused with nothing changed', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  fill(path, oldKey);
  const before = sha(path);
  expect(() => rotateStoreKey({ path, oldKey: key(), newKey: key() })).toThrow(
    /not the one this store was made with/,
  );
  expect(() => rotateStoreKey({ path, oldKey, newKey: oldKey })).toThrow(/same as the current/);
  expect(() => rotateStoreKey({ path, oldKey, newKey: Buffer.alloc(5) })).toThrow(/32 bytes/);
  expect(() => rotateStoreKey({ path: join(dirOf(), 'none.db'), oldKey, newKey: key() })).toThrow(StoreError);
  expect(sha(path)).toBe(before);
});

test('a store that never held a secret is rotated, and then opens with the new key only', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  const newOne = key();
  openStore({ path, key: oldKey, schemas }).close();
  expect(rotateStoreKey({ path, oldKey, newKey: newOne })).toMatchObject({ secrets: 0, people: 0 });
  openStore({ path, key: newOne, schemas }).close();
  expect(() => openStore({ path, key: oldKey, schemas })).toThrow(/not the one this store was made with/);
});

test('a store with no key check (never opened with a key) is given one under the new key', () => {
  const path = join(dirOf(), 's.db');
  openStore({ path, key: null, schemas }).close();
  const newOne = key();
  expect(storeOpensWith(path, newOne)).toBe('unchecked');
  rotateStoreKey({ path, oldKey: key(), newKey: newOne });
  expect(storeOpensWith(path, newOne)).toBe('yes');
});

test('a full vault of the largest secrets is sealed again whole, and every one still reads', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  const newOne = key();
  const store = openStore({ path, key: oldKey, schemas });
  const value = (n: number) => `${String(n).padStart(4, '0')}-`.padEnd(MAX_SECRET_VALUE_BYTES, 'x');
  for (let n = 0; n < MAX_SECRETS; n++) store.vault.set(`SECRET_${n}`, value(n), ada);
  for (let n = 0; n < 300; n++) store.people.set(`person-${n}`, 'person-tracker', `token-${n}`, ada);
  store.close();
  const done = rotateStoreKey({ path, oldKey, newKey: newOne });
  expect(done).toMatchObject({ secrets: MAX_SECRETS, people: 300, peopleDropped: 0 });
  const after = openStore({ path, key: newOne, schemas });
  for (let n = 0; n < MAX_SECRETS; n++) expect(after.vault.reveal(`SECRET_${n}`)).toBe(value(n));
  for (let n = 0; n < 300; n++)
    expect(after.people.reveal(`person-${n}`, 'person-tracker')).toBe(`token-${n}`);
  after.close();
});

test('a secret saved before purposes were (sealed under its name alone) is read, sealed the new way, and still reads', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  const newOne = key();
  openStore({ path, key: oldKey, schemas }).close();
  const db = new DatabaseSync(path);
  db.prepare(
    "INSERT INTO secrets (name, sealed, purpose, who_name, who_email, at) VALUES ('OLD_ONE', ?, 'other', 'a', 'a@a.example', '2026-01-01T00:00:00.000Z')",
  ).run(seal(oldKey, 'secret:OLD_ONE', 'from-before'));
  db.close();
  rotateStoreKey({ path, oldKey, newKey: newOne });
  const after = openStore({ path, key: newOne, schemas });
  expect(after.vault.reveal('OLD_ONE')).toBe('from-before');
  after.close();
});

test('a secret that does not open (changed by hand) stops the rotation before anything is written, and names the secret and not its value', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  fill(path, oldKey);
  const db = new DatabaseSync(path);
  db.exec("UPDATE secrets SET sealed = zeroblob(40) WHERE name = 'GIT_TOKEN'");
  db.close();
  const before = sha(path);
  let message = '';
  try {
    rotateStoreKey({ path, oldKey, newKey: key() });
  } catch (error) {
    message = String((error as Error).message);
  }
  expect(message).toContain('GIT_TOKEN');
  expect(message).toContain('Nothing was changed');
  expect(message).not.toContain('ghp-git-1');
  expect(sha(path)).toBe(before);
});

test('a person token read before the sealing named the person by hash is read as before and sealed the new way', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  openStore({ path, key: oldKey, schemas }).close();
  const hashed = createHash('sha256').update('person:person-9').digest('hex');
  const db = new DatabaseSync(path);
  db.prepare(
    "INSERT INTO people (who, purpose, sealed, at, refused) VALUES (?, 'person-tracker', ?, 'x', 0)",
  ).run(hashed, seal(oldKey, 'person:person-tracker:person-9', 'legacy-token'));
  db.close();
  // A dry run says what would be lost.
  expect(rotateStoreKey({ path, oldKey, newKey: key(), dryRun: true })).toMatchObject({
    people: 0,
    peopleDropped: 1,
  });
  // Reading it seals it the new way, so a rotation can move it.
  const store = openStore({ path, key: oldKey, schemas });
  expect(store.people.reveal('person-9', 'person-tracker')).toBe('legacy-token');
  store.close();
  const newOne = key();
  expect(rotateStoreKey({ path, oldKey, newKey: newOne })).toMatchObject({ people: 1, peopleDropped: 0 });
  const after = openStore({ path, key: newOne, schemas });
  expect(after.people.reveal('person-9', 'person-tracker')).toBe('legacy-token');
  after.close();
});

test('a person token that was never read since the old way is removed by a rotation, and counted', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  const newOne = key();
  openStore({ path, key: oldKey, schemas }).close();
  const db = new DatabaseSync(path);
  db.prepare(
    "INSERT INTO people (who, purpose, sealed, at, refused) VALUES ('h1', 'person-tracker', ?, 'x', 0)",
  ).run(seal(oldKey, 'person:person-tracker:someone', 'legacy'));
  db.close();
  expect(rotateStoreKey({ path, oldKey, newKey: newOne })).toMatchObject({ people: 0, peopleDropped: 1 });
  const after = openStore({ path, key: newOne, schemas });
  expect(after.people.count('person-tracker')).toBe(0);
  after.close();
});

test('the old ciphertext is not left in the file after the rotation (the file is rewritten)', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  fill(path, oldKey);
  const db = new DatabaseSync(path);
  const old = db.prepare("SELECT sealed FROM secrets WHERE name = 'MODEL_KEY'").get()?.sealed as Uint8Array;
  db.close();
  expect(readFileSync(path).includes(Buffer.from(old))).toBe(true);
  rotateStoreKey({ path, oldKey, newKey: key() });
  expect(readFileSync(path).includes(Buffer.from(old))).toBe(false);
  // No journal is left beside it either.
  expect(readdirSync(join(path, '..')).filter((name) => name.endsWith('-journal'))).toEqual([]);
});

test('the history of changes is not touched by a rotation, and holds no secret', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  fill(path, oldKey);
  const history = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    const rows = JSON.stringify(db.prepare('SELECT * FROM audit ORDER BY id').all());
    db.close();
    return rows;
  };
  const before = history();
  rotateStoreKey({ path, oldKey, newKey: key() });
  expect(history()).toBe(before);
  for (const value of Object.values(EXPECTED)) expect(before).not.toContain(value);
});

// The registry of sealed places ---------------------------------------------------------------

test('every binary column of the schema is either registered as sealed, and so sealed again by a rotation, or registered as holding nothing sealed', () => {
  const path = join(dirOf(), 's.db');
  openStore({ path, key: key(), schemas }).close();
  const db = new DatabaseSync(path);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((row) => String(row.name));
  const binary: string[] = [];
  for (const table of tables) {
    for (const column of db.prepare(`PRAGMA table_info(${table})`).all()) {
      if (String(column.type).toUpperCase() === 'BLOB') binary.push(`${table}.${String(column.name)}`);
    }
  }
  const known = new Set([...SEALED_COLUMNS, ...UNSEALED_COLUMNS].map((one) => `${one.table}.${one.column}`));
  const unknown = binary.filter((one) => !known.has(one));
  expect(
    unknown,
    `A binary column was added (${unknown.join(', ')}). If it holds a sealed value, add it to SEALED_COLUMNS and make rotateStoreKey seal it again; if not, add it to UNSEALED_COLUMNS.`,
  ).toEqual([]);
  // And every registered place is a real column (a rename is not missed).
  for (const one of [...SEALED_COLUMNS, ...UNSEALED_COLUMNS])
    expect(binary).toContain(`${one.table}.${one.column}`);
  // Rows of meta are told apart by name: all that are there are registered.
  const names = db
    .prepare('SELECT name FROM meta')
    .all()
    .map((row) => String(row.name));
  const metaKnown = [...SEALED_COLUMNS, ...UNSEALED_COLUMNS]
    .filter((one) => one.table === 'meta')
    .map((one) => one.metaName);
  for (const name of names) expect(metaKnown, `a row "${name}" in meta is not registered`).toContain(name);
  db.close();
});

test('a rotation seals again every sealed cell the store can hold: nothing in a filled store opens with the old key afterwards', () => {
  const path = join(dirOf(), 's.db');
  const oldKey = key();
  fill(path, oldKey);
  rotateStoreKey({ path, oldKey, newKey: key() });
  const db = new DatabaseSync(path);
  for (const one of SEALED_COLUMNS) {
    const rows = db
      .prepare(
        `SELECT ${one.column} AS v FROM ${one.table}${one.metaName ? ` WHERE name = '${one.metaName}'` : ''}`,
      )
      .all();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const bytes = row.v as Uint8Array;
      // The first bytes of a sealed value are a nonce: any name would fail to open with the old key, whatever it was sealed as.
      for (const name of [
        'meta:key-check',
        'secret:model-key:MODEL_KEY',
        'secret:git-token:GIT_TOKEN',
        'secret:other:OTHER_ONE',
      ]) {
        expect(open(oldKey, name, bytes)).toBeNull();
      }
    }
  }
  db.close();
});

test('the places that seal a value are counted: a new call to seal() must be registered here and sealed again by rotateStoreKey', () => {
  const dir = join(import.meta.dirname);
  const sealCalls = (file: string) => (readFileSync(join(dir, file), 'utf8').match(/\bseal\(/g) ?? []).length;
  const sources = readdirSync(dir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
  const others = sources.filter(
    (name) => !['seal.ts', 'sqlite-store.ts', 'platform-store.ts', 'pg-store.ts'].includes(name),
  );
  expect(others.map((name) => [name, sealCalls(name)]).filter(([, n]) => n !== 0)).toEqual([]);
  // sqlite-store.ts: set (secret), people.set, the key check made at open, the person value sealed again on read,
  // and in rotateStoreKey: secret, person, key check. Seven. One more means a new sealed value.
  expect(sealCalls('sqlite-store.ts')).toBe(7);
  // pg-store.ts: the key check of a tenant store and of the platform store, made when the schema is made.
  // Changing the key of a store kept in Postgres is not built yet (docs/design/clustering.md), and the
  // commands that would do it refuse a Postgres store. When it is built, it seals these again.
  expect(sealCalls('pg-store.ts')).toBe(2);
});
