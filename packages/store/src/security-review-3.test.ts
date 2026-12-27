import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { acquireStoreLock } from './platform-lock.js';

/** Findings of the third security review (docs/design/multi-tenancy.md, "Security review 3"): the lock file. */

const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-lock-review-'));
  return { dir, store: join(dir, 'platform.db'), lock: join(dir, 'platform.db.lock') };
};
const old = (path: string) => utimesSync(path, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));

test.each([0, -1, 1.5, 4_294_967_296])(
  'a lock that names process %s is not a process: it counts as unreadable, so it ends and is not held for ever',
  (pid) => {
    const { store, lock } = fresh();
    // pid 0 and -1 are "every process" to the operating system: asking if one is running says yes.
    writeFileSync(lock, JSON.stringify({ pid, host: 'host-a', token: 'x' }));
    old(lock);
    acquireStoreLock(store, { hostname: 'host-a', pid: 200 }).release();
    expect(existsSync(lock)).toBe(false);
  },
);

test('a link left at the lock name is replaced, never written through', () => {
  const { dir, store, lock } = fresh();
  const victim = join(dir, 'victim.txt');
  writeFileSync(victim, 'keep me\n');
  symlinkSync(victim, lock);
  const held = acquireStoreLock(store, { hostname: 'host-a', pid: 200 });
  expect(readFileSync(victim, 'utf8')).toBe('keep me\n');
  expect(lstatSync(lock).isSymbolicLink()).toBe(false);
  held.release();
});

test('a link that points nowhere is not written through either', () => {
  const { dir, store, lock } = fresh();
  const target = join(dir, 'not-there.txt');
  symlinkSync(target, lock);
  acquireStoreLock(store, { hostname: 'host-a', pid: 200 }).release();
  expect(existsSync(target)).toBe(false);
});
