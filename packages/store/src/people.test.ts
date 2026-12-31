import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newKey, readKey } from './seal.js';
import { openMemoryStore, openStore } from './sqlite-store.js';
import { type Actor, type Store, VaultError } from './store.js';
import { UNDO_AUDIT_LOG_SQL } from './test-support/undo-audit-log.js';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const ada: Actor = { name: 'Ada', email: 'ada@example.com' };
const bob: Actor = { name: 'Bob', email: 'bob@example.com' };
const MARKER = 'MARKER-person-t0ken-91c2';
const key = () => readKey(newKey(), 'K');
const tmpPath = () => join(mkdtempSync(join(tmpdir(), 'rf-people-')), 'store.db');
const memory = (): Store => openMemoryStore({ key: key(), schemas: new Map() });

function code(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    if (error instanceof VaultError) return error.code;
    throw error;
  }
  return 'no error';
}

test("a person's value is kept for that person and that purpose, and read back only so", () => {
  const store = memory();
  expect(store.people.reveal('id-ada', 'person-tracker')).toBeNull();
  expect(store.people.set('id-ada', 'person-tracker', MARKER, ada)).toBe('set');
  expect(store.people.reveal('id-ada', 'person-tracker')).toBe(MARKER);
  expect(store.people.reveal('id-bob', 'person-tracker')).toBeNull();
  expect(store.people.set('id-ada', 'person-tracker', 'another', ada)).toBe('replaced');
  expect(store.people.reveal('id-ada', 'person-tracker')).toBe('another');
});

test('only how many people hold one can be asked, never who or what', () => {
  const store = memory();
  expect(store.people.count('person-tracker')).toBe(0);
  store.people.set('id-ada', 'person-tracker', MARKER, ada);
  store.people.set('id-bob', 'person-tracker', MARKER, bob);
  expect(store.people.count('person-tracker')).toBe(2);
  // Nothing of it is among the secrets admins can list.
  expect(store.vault.list()).toEqual([]);
  expect(Object.keys(store.people).sort()).toEqual(['count', 'delete', 'mark', 'reveal', 'set', 'status']);
});

test('the history says who connected and disconnected, and never holds the value or the identity id', () => {
  const store = memory();
  store.people.set('id-ada', 'person-tracker', MARKER, ada);
  store.people.set('id-ada', 'person-tracker', MARKER, ada);
  expect(store.people.delete('id-ada', 'person-tracker', ada)).toBe(true);
  expect(store.people.delete('id-ada', 'person-tracker', ada)).toBe(false);
  const history = store.audit.list();
  expect(history.map((e) => [e.kind, e.target, e.action, e.by.email, e.before, e.after, e.purpose])).toEqual([
    ['connection', 'person-tracker', 'delete', 'ada@example.com', null, null, null],
    ['connection', 'person-tracker', 'replace', 'ada@example.com', null, null, null],
    ['connection', 'person-tracker', 'set', 'ada@example.com', null, null, null],
  ]);
  expect(JSON.stringify(history)).not.toContain(MARKER);
  expect(JSON.stringify(history)).not.toContain('id-ada');
  expect(store.people.reveal('id-ada', 'person-tracker')).toBeNull();
});

test('a purpose that is not one, an empty person and a value out of bounds are refused', () => {
  const store = memory();
  expect(code(() => store.people.set('id-ada', 'model-key' as never, MARKER, ada))).toBe('bad_purpose');
  expect(code(() => store.people.set('', 'person-tracker', MARKER, ada))).toBe('bad_name');
  expect(code(() => store.people.set('x'.repeat(1001), 'person-tracker', MARKER, ada))).toBe('bad_name');
  expect(code(() => store.people.set('id-ada', 'person-tracker', '', ada))).toBe('bad_value');
  expect(code(() => store.people.set('id-ada', 'person-tracker', 'x'.repeat(9000), ada))).toBe('bad_value');
  expect(store.people.reveal('id-ada', 'model-key' as never)).toBeNull();
  expect(store.people.count('person-tracker')).toBe(0);
});

test('a refusal by the tracker is remembered until the person connects again', () => {
  const store = memory();
  expect(store.people.status('id-ada', 'person-tracker')).toBeNull();
  store.people.set('id-ada', 'person-tracker', MARKER, ada);
  expect(store.people.status('id-ada', 'person-tracker')).toEqual({ at: expect.any(String), refused: false });
  store.people.mark('id-ada', 'person-tracker', true);
  expect(store.people.status('id-ada', 'person-tracker')?.refused).toBe(true);
  // Marking writes no history: it is the tracker's answer, not a person's act.
  expect(store.audit.list()).toHaveLength(1);
  store.people.set('id-ada', 'person-tracker', MARKER, ada);
  expect(store.people.status('id-ada', 'person-tracker')?.refused).toBe(false);
});

test('the file holds neither the value nor the identity id in the clear', () => {
  const path = tmpPath();
  const store = openStore({ path, key: key(), schemas: new Map() });
  store.people.set('id-ada-7781', 'person-tracker', MARKER, ada);
  store.close();
  const db = new DatabaseSync(path);
  const rows = db.prepare('SELECT * FROM people').all();
  db.close();
  expect(rows).toHaveLength(1);
  const flat = JSON.stringify(
    rows.map((row) => ({ ...row, sealed: Buffer.from(row.sealed as Uint8Array).toString('latin1') })),
  );
  expect(flat).not.toContain(MARKER);
  expect(flat).not.toContain('id-ada-7781');
});

test("one person's row moved under another person does not open", () => {
  const path = tmpPath();
  const k = key();
  const store = openStore({ path, key: k, schemas: new Map() });
  store.people.set('id-ada', 'person-tracker', MARKER, ada);
  store.people.set('id-bob', 'person-tracker', 'bobs-own', bob);
  store.close();
  const db = new DatabaseSync(path);
  // Bob's row is given Ada's sealed value, as someone with the file might try.
  db.exec('UPDATE people SET sealed = (SELECT sealed FROM people ORDER BY at LIMIT 1)');
  db.close();
  const again = openStore({ path, key: k, schemas: new Map() });
  const opened = ['id-ada', 'id-bob'].map((who) => {
    try {
      return again.people.reveal(who, 'person-tracker');
    } catch (error) {
      return (error as VaultError).code;
    }
  });
  // Exactly one of them still opens: the one whose own it is.
  expect(opened.filter((value) => value === MARKER)).toHaveLength(1);
  expect(opened.filter((value) => value === 'unreadable')).toHaveLength(1);
  again.close();
});

test("a person's row planted among the secrets does not open as a model's key, a git token or anything else", () => {
  const path = tmpPath();
  const k = key();
  const store = openStore({ path, key: k, schemas: new Map() });
  store.people.set('id-ada', 'person-tracker', MARKER, ada);
  store.vault.set('MODEL_KEY', 'real-model-key', ada, 'model-key');
  store.close();
  const db = new DatabaseSync(path);
  for (const [name, purpose] of [
    ['PLANTED_MODEL', 'model-key'],
    ['PLANTED_GIT', 'git-token'],
    ['PLANTED_OTHER', 'other'],
    ['PLANTED_PERSON', 'person-tracker'],
  ]) {
    db.prepare(
      "INSERT INTO secrets (name, sealed, purpose, who_name, who_email, at) SELECT ?, sealed, ?, 'x', 'x@example.com', at FROM people",
    ).run(name, purpose);
  }
  // And the other way: a secret an admin set, planted as a person's.
  db.exec("UPDATE people SET sealed = (SELECT sealed FROM secrets WHERE name = 'MODEL_KEY')");
  db.close();
  const again = openStore({ path, key: k, schemas: new Map() });
  for (const [name, purpose] of [
    ['PLANTED_MODEL', 'model-key'],
    ['PLANTED_GIT', 'git-token'],
    ['PLANTED_OTHER', 'other'],
    ['PLANTED_PERSON', undefined],
  ] as const) {
    expect(code(() => again.vault.reveal(name, purpose))).toBe('unreadable');
  }
  expect(code(() => again.people.reveal('id-ada', 'person-tracker'))).toBe('unreadable');
  again.close();
});

test('the secrets of the vault cannot be saved or asked for with the purpose of a person', () => {
  const store = memory();
  expect(code(() => store.vault.set('JIRA_TOKEN', MARKER, ada, 'person-tracker' as never))).toBe(
    'bad_purpose',
  );
  store.vault.set('JIRA_TOKEN', MARKER, ada, 'other');
  expect(code(() => store.vault.reveal('JIRA_TOKEN', 'person-tracker' as never))).toBe('wrong_purpose');
});

test('without the key a person can be counted and nothing more', () => {
  const path = tmpPath();
  const store = openStore({ path, key: key(), schemas: new Map() });
  store.people.set('id-ada', 'person-tracker', MARKER, ada);
  store.close();
  const reader = openStore({ path, key: null, schemas: new Map(), readOnly: true });
  expect(reader.people.count('person-tracker')).toBe(1);
  expect(code(() => reader.people.reveal('id-ada', 'person-tracker'))).toBe('no_key');
  reader.close();
});

test('a store from before people could connect is brought up to date and loses nothing', () => {
  const path = tmpPath();
  const k = key();
  const first = openStore({ path, key: k, schemas: new Map() });
  first.vault.set('MODEL_KEY', 'kept', ada, 'model-key');
  first.close();
  // As version 3 left it: no people table, and no record of version 4.
  const db = new DatabaseSync(path);
  db.exec('DROP TABLE people');
  db.exec(UNDO_AUDIT_LOG_SQL);
  db.exec('DROP TABLE error_journal');
  db.exec('DROP TABLE sessions');
  db.exec('DROP TABLE deactivated');
  db.exec('DROP TABLE agent_jobs');
  db.exec('DELETE FROM migrations WHERE version >= 4');
  db.close();
  const again = openStore({ path, key: k, schemas: new Map() });
  expect(again.vault.reveal('MODEL_KEY', 'model-key')).toBe('kept');
  expect(again.people.count('person-tracker')).toBe(0);
  again.people.set('id-ada', 'person-tracker', MARKER, ada);
  expect(again.people.reveal('id-ada', 'person-tracker')).toBe(MARKER);
  again.close();
});
