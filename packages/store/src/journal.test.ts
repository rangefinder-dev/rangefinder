// The diagnostics journal in the store: kept across a reopen, bounded in count and age, nothing else about an error.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newKey, readKey } from './seal.js';
import { openMemoryStore, openStore } from './sqlite-store.js';
import { UNDO_AUDIT_LOG_SQL } from './test-support/undo-audit-log.js';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const keep = { notBefore: '2026-01-01T00:00:00Z', perBackend: 3, backends: 2 };
const tmpPath = () => join(mkdtempSync(join(tmpdir(), 'rf-journal-')), 'store.db');
const at = (n: number) => `2026-06-01T00:00:${String(n).padStart(2, '0')}Z`;

test('errors kept are still there when the store is opened again, oldest first', () => {
  const path = tmpPath();
  const key = readKey(newKey(), 'K');
  const first = openStore({ path, key, schemas: new Map() });
  first.journal.add({ backend: 'tracker', at: at(1), message: 'a' }, keep);
  first.journal.add({ backend: 'tracker', at: at(2), message: 'b' }, keep);
  first.close();
  const second = openStore({ path, key, schemas: new Map() });
  expect(second.journal.list(keep.notBefore).map((one) => one.message)).toEqual(['a', 'b']);
  second.close();
});

test('a reading command sees the errors of the file without changing it', () => {
  const path = tmpPath();
  const key = readKey(newKey(), 'K');
  const writer = openStore({ path, key, schemas: new Map() });
  writer.journal.add({ backend: 'tracker', at: at(1), message: 'a' }, keep);
  writer.close();
  const reader = openStore({ path, key: null, schemas: new Map(), readOnly: true });
  expect(reader.journal.list(keep.notBefore)).toHaveLength(1);
  reader.close();
});

test('only the newest few of a backend are kept', () => {
  const store = openMemoryStore({ key: null, schemas: new Map() });
  for (let n = 1; n <= 5; n++) store.journal.add({ backend: 'tracker', at: at(n), message: `m${n}` }, keep);
  expect(store.journal.list(keep.notBefore).map((one) => one.message)).toEqual(['m3', 'm4', 'm5']);
});

test('only the most recently heard backends are kept', () => {
  const store = openMemoryStore({ key: null, schemas: new Map() });
  store.journal.add({ backend: 'a', at: at(1), message: 'a' }, keep);
  store.journal.add({ backend: 'b', at: at(2), message: 'b' }, keep);
  store.journal.add({ backend: 'c', at: at(3), message: 'c' }, keep);
  expect(store.journal.list(keep.notBefore).map((one) => one.backend)).toEqual(['b', 'c']);
});

test('what is older than the time given is dropped when one is added, and not listed', () => {
  const store = openMemoryStore({ key: null, schemas: new Map() });
  store.journal.add({ backend: 'tracker', at: '2026-01-02T00:00:00Z', message: 'old' }, keep);
  expect(store.journal.list('2026-03-01T00:00:00Z')).toEqual([]);
  store.journal.add(
    { backend: 'tracker', at: at(1), message: 'new' },
    { ...keep, notBefore: '2026-03-01T00:00:00Z' },
  );
  expect(store.journal.list(keep.notBefore).map((one) => one.message)).toEqual(['new']);
});

test('a long message is cut, and the table holds nothing but backend, time and message', () => {
  const path = tmpPath();
  const store = openStore({ path, key: readKey(newKey(), 'K'), schemas: new Map() });
  store.journal.add({ backend: 'tracker', at: at(1), message: 'x'.repeat(5000) }, keep);
  expect(store.journal.list(keep.notBefore)[0]?.message).toHaveLength(600);
  store.close();
  const raw = new DatabaseSync(path);
  expect(
    raw
      .prepare('PRAGMA table_info(error_journal)')
      .all()
      .map((c) => c.name),
  ).toEqual(['id', 'backend', 'at', 'message']);
  raw.close();
});

test('a store made before the journal gains it on the next open and keeps what it had', () => {
  const path = tmpPath();
  const key = readKey(newKey(), 'K');
  const made = openStore({ path, key, schemas: new Map() });
  made.close();
  const raw = new DatabaseSync(path);
  raw.exec(
    UNDO_AUDIT_LOG_SQL +
      'DROP TABLE sessions; DROP TABLE deactivated; DROP TABLE agent_jobs; DROP TABLE error_journal; DELETE FROM migrations WHERE version >= 5;',
  );
  raw.close();
  const again = openStore({ path, key, schemas: new Map() });
  again.journal.add({ backend: 'tracker', at: at(1), message: 'a' }, keep);
  expect(again.journal.list(keep.notBefore)).toHaveLength(1);
  again.close();
});
