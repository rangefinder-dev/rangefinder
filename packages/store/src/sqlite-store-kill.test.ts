import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { z } from 'zod';
import { newKey, readKey } from './seal.js';
import { openStore, rotateStoreKey } from './sqlite-store.js';

/**
 * The process really dies (SIGKILL, so no handler, no rollback call, no cleanup) in the middle of
 * sealing a store again, and the file is read afterwards by a new process: the proof that what is
 * left is what SQLite's own journal leaves, which is a whole old store or a whole new one. The code
 * under test is the store's own source, with its types removed, run in a child process.
 */

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const schemas = new Map<string, z.ZodType>();
const ada = { name: 'Ada', email: 'ada@example.com' };
const key = () => readKey(newKey(), 'K');

let work: string;
beforeAll(() => {
  // Inside the package, so that the child finds the same modules (zod) the package does.
  work = mkdtempSync(join(import.meta.dirname, '..', '.kill-'));
  for (const name of ['seal', 'store', 'sessions', 'scim', 'audit-log', 'sqlite-store']) {
    const code = readFileSync(join(import.meta.dirname, `${name}.ts`), 'utf8');
    writeFileSync(join(work, `${name}.js`), stripTypeScriptTypes(code));
  }
  writeFileSync(join(work, 'package.json'), '{"type":"module"}');
  writeFileSync(
    join(work, 'child.js'),
    `import { rotateStoreKey } from './sqlite-store.js';
const die = () => process.kill(process.pid, 'SIGKILL');
const at = process.env.DIE_AT;
rotateStoreKey({
  path: process.env.STORE_PATH,
  oldKey: Buffer.from(process.env.OLD_KEY, 'base64'),
  newKey: Buffer.from(process.env.NEW_KEY, 'base64'),
  ...(at === 'before-commit' ? { beforeCommit: die } : {}),
  ...(at === 'after-commit' ? { afterCommit: die } : {}),
});
`,
  );
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

function filled(): { path: string; oldKey: Buffer } {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-kill-')), 's.db');
  const oldKey = key();
  const store = openStore({ path, key: oldKey, schemas });
  for (let n = 0; n < 40; n++) store.vault.set(`SECRET_${n}`, `value-${n}`.padEnd(3000, 'y'), ada);
  for (let n = 0; n < 20; n++) store.people.set(`p-${n}`, 'person-tracker', `tok-${n}`, ada);
  store.close();
  return { path, oldKey };
}

function killedAt(point: 'before-commit' | 'after-commit', path: string, oldKey: Buffer, newKey: Buffer) {
  mkdirSync(join(path, '..'), { recursive: true });
  const run = spawnSync(process.execPath, [join(work, 'child.js')], {
    env: {
      PATH: process.env.PATH ?? '',
      DIE_AT: point,
      STORE_PATH: path,
      OLD_KEY: oldKey.toString('base64'),
      NEW_KEY: newKey.toString('base64'),
    },
    encoding: 'utf8',
  });
  expect(run.signal).toBe('SIGKILL');
}

function readsAll(path: string, k: Buffer): boolean {
  const store = openStore({ path, key: k, schemas });
  try {
    for (let n = 0; n < 40; n++) {
      if (store.vault.reveal(`SECRET_${n}`) !== `value-${n}`.padEnd(3000, 'y')) return false;
    }
    for (let n = 0; n < 20; n++) {
      if (store.people.reveal(`p-${n}`, 'person-tracker') !== `tok-${n}`) return false;
    }
    return true;
  } finally {
    store.close();
  }
}

test('a process killed with the new values written and not committed leaves the store whole under the old key, and a re-run completes', () => {
  const { path, oldKey } = filled();
  const next = key();
  killedAt('before-commit', path, oldKey, next);
  // A hot journal is there for the next opener to roll back.
  expect(readdirSync(join(path, '..')).some((name) => name.endsWith('-journal'))).toBe(true);
  expect(readsAll(path, oldKey)).toBe(true);
  expect(() => openStore({ path, key: next, schemas })).toThrow(/not the one this store was made with/);
  expect(rotateStoreKey({ path, oldKey, newKey: next })).toMatchObject({
    secrets: 40,
    people: 20,
    alreadySealed: false,
  });
  expect(readsAll(path, next)).toBe(true);
});

test('a process killed just after the commit leaves the store whole under the new key, and a re-run finds it sealed', () => {
  const { path, oldKey } = filled();
  const next = key();
  killedAt('after-commit', path, oldKey, next);
  expect(readsAll(path, next)).toBe(true);
  expect(() => openStore({ path, key: oldKey, schemas })).toThrow(/not the one this store was made with/);
  expect(rotateStoreKey({ path, oldKey, newKey: next })).toMatchObject({ alreadySealed: true });
  const db = new DatabaseSync(path, { readOnly: true });
  expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
  db.close();
});
