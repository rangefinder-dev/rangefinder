import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { z } from 'zod';
import {
  AUDIT_ACTION_NAMES,
  AUDIT_CATALOG,
  AuditEventError,
  auditActionOf,
  hashOf,
  legacyActionOf,
} from './audit-log.js';
import { newKey, readKey } from './seal.js';
import { openMemoryStore, openStore } from './sqlite-store.js';
import type { Actor, Store } from './store.js';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const ada: Actor = { name: 'Ada Admin', email: 'ada@example.com' };
const bob: Actor = { name: 'Bob Boss', email: 'bob@example.com' };
const SECRET_VALUE = 'MARKER-s3cret-value-91ab';
const DAY = 86_400_000;
const T0 = new Date('2026-12-01T09:00:00.000Z');

const schemas = () => new Map<string, z.ZodType>([['days', z.number().int().min(1).max(90)]]);
const key = () => readKey(newKey(), 'K');
const tmpPath = () => join(mkdtempSync(join(tmpdir(), 'rf-audit-log-')), 'store.db');

/** A clock that moves on a second at each look, from a given start. */
function clock(start = T0) {
  let at = start.getTime();
  return {
    now: () => {
      at += 1000;
      return new Date(at);
    },
    jump: (ms: number) => {
      at += ms;
    },
  };
}

function made(start = T0): { store: Store; clock: ReturnType<typeof clock> } {
  const c = clock(start);
  return { store: openMemoryStore({ key: key(), schemas: schemas(), now: c.now }), clock: c };
}

const rowsOf = (store: Store) => store.audit.since({ limit: 1000 });

// --- the catalog ---

test('the catalog is a fixed list: unique lower case names, each with a summary and named facts', () => {
  expect(new Set(AUDIT_ACTION_NAMES).size).toBe(AUDIT_CATALOG.length);
  for (const entry of AUDIT_CATALOG) {
    expect(entry.action).toMatch(/^[a-z][a-z-]*\.[a-z][a-z-]*$/);
    expect(entry.summary.length).toBeGreaterThan(10);
    for (const name of Object.keys(entry.detail)) expect(name).toMatch(/^[a-zA-Z][a-zA-Z0-9]{0,30}$/);
  }
  expect(auditActionOf('person.deactivated')?.who).toBe('admin');
  // Looked up in a Map: an inherited name is no action.
  expect(auditActionOf('constructor')).toBeUndefined();
  expect(auditActionOf('__proto__')).toBeUndefined();
});

test('a row is refused for an action that is not in the catalog, or a fact the action does not name', () => {
  const { store } = made();
  expect(() => store.audit.record({ action: 'nothing.happened' as never, by: ada })).toThrow(AuditEventError);
  expect(() =>
    store.audit.record({ action: 'person.reactivated', by: ada, detail: { password: 'x' } }),
  ).toThrow(/does not name a fact/);
  expect(() =>
    store.audit.record({ action: 'move.made', by: ada, detail: { to: { a: 1 } as never } }),
  ).toThrow(AuditEventError);
  expect(store.audit.stats().rows).toBe(0);
});

test('an event row keeps who, what, to what and when, as plain bounded text', () => {
  const { store } = made();
  const row = store.audit.record({
    action: 'move.made',
    by: ada,
    target: `CLAIM-12\nforged line ${'x'.repeat(500)}`,
    detail: { to: 'planning', kind: 'slice' },
  });
  expect(row).toMatchObject({ action: 'move.made', by: ada, detail: { to: 'planning', kind: 'slice' } });
  expect(row.at).toMatch(/^2026-12-01T09:00:0\d\.000Z$/);
  expect(row.target?.includes('\n')).toBe(false);
  expect((row.target ?? '').length).toBeLessThanOrEqual(200);
  expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
});

// --- the writer is the one the rest of the store uses ---

test('sign-in, sign-out, ending sessions, deactivation and reactivation each write a row in the same step', () => {
  const { store } = made();
  const start = (sid: string, who: Actor) =>
    store.sessions.start({
      sid,
      who: `id-${who.name}`,
      email: who.email,
      name: who.name,
      at: T0.toISOString(),
      expiresAt: new Date(T0.getTime() + DAY).toISOString(),
      mfa: true,
    });
  const idA = start('sid-a', ada);
  start('sid-b', bob);
  start('sid-b2', bob);
  const at = new Date(T0.getTime() + 60_000);
  expect(store.sessions.end('sid-a', at)).toBe(true);
  expect(store.sessions.end('sid-a', at)).toBe(false);
  expect(store.sessions.revoke(idA, ada, 'revoked-by-admin', at)).toBe(false);
  expect(store.sessions.revokeFor(bob.email, ada, 'revoked-by-admin', at)).toBe(2);
  expect(store.sessions.revokeAll(ada, 'revoked-by-admin', at)).toBe(0);
  expect(store.access.deactivate(bob.email, ada, at)).toEqual({ sessionsEnded: 0, already: false });
  expect(store.access.deactivate(bob.email, ada, at).already).toBe(true);
  expect(store.access.reactivate(bob.email, ada)).toBe(true);
  expect(store.access.reactivate(bob.email, ada)).toBe(false);

  expect(rowsOf(store).map((row) => [row.action, row.by.email, row.target, row.detail])).toEqual([
    ['session.signed-in', 'ada@example.com', null, { mfa: true }],
    ['session.signed-in', 'bob@example.com', null, { mfa: true }],
    ['session.signed-in', 'bob@example.com', null, { mfa: true }],
    ['session.signed-out', 'ada@example.com', null, {}],
    ['session.revoked', 'ada@example.com', 'bob@example.com', { reason: 'revoked-by-admin', count: 2 }],
    ['person.deactivated', 'ada@example.com', 'bob@example.com', { sessionsEnded: 0 }],
    ['person.reactivated', 'ada@example.com', 'bob@example.com', {}],
  ]);
  // The cookie's value is in none of it.
  expect(JSON.stringify(rowsOf(store))).not.toContain('sid-a');
});

test('settings, secrets and connections write their history row as a log row too, and the log never holds a value', () => {
  const { store } = made();
  store.settings.set('days', 7, ada);
  store.settings.remove('days', ada);
  store.vault.set('MODEL_KEY', SECRET_VALUE, ada, 'model-key');
  store.vault.set('MODEL_KEY', `${SECRET_VALUE}2`, ada, 'model-key');
  store.vault.delete('MODEL_KEY', ada);
  store.people.set('id-ada', 'person-tracker', SECRET_VALUE, ada);
  store.people.delete('id-ada', 'person-tracker', ada);
  const rows = rowsOf(store);
  expect(rows.map((row) => [row.action, row.target])).toEqual([
    ['setting.set', 'days'],
    ['setting.removed', 'days'],
    ['secret.set', 'MODEL_KEY'],
    ['secret.replaced', 'MODEL_KEY'],
    ['secret.removed', 'MODEL_KEY'],
    ['connection.set', 'person-tracker'],
    ['connection.removed', 'person-tracker'],
  ]);
  expect(rows[2]?.detail).toEqual({ purpose: 'model-key' });
  // A setting's value is in the settings history, for admins, and in none of the log's rows.
  expect(JSON.stringify(rows)).not.toContain(SECRET_VALUE);
  expect(JSON.stringify(rows)).not.toContain('"before"');
  expect(store.audit.list().map((entry) => entry.kind)).toEqual([
    'connection',
    'connection',
    'secret',
    'secret',
    'secret',
    'setting',
    'setting',
  ]);
});

test('the settings history lists only what it always listed: sessions and the rest are not in it', () => {
  const { store } = made();
  store.settings.set('days', 3, ada);
  store.audit.record({ action: 'move.made', by: ada, target: 'CLAIM-1', detail: { to: 'proved' } });
  store.sessions.start({
    sid: 's',
    who: 'w',
    email: ada.email,
    name: ada.name,
    at: T0.toISOString(),
    expiresAt: new Date(T0.getTime() + DAY).toISOString(),
  });
  expect(store.audit.list()).toHaveLength(1);
  expect(store.audit.stats().rows).toBe(3);
});

test('legacy names: what settings rows are called in the log', () => {
  expect(legacyActionOf('setting', 'set')).toBe('setting.set');
  expect(legacyActionOf('secret', 'delete')).toBe('secret.removed');
  expect(legacyActionOf('connection', 'replace')).toBe('connection.replaced');
});

// --- reading ---

test('the log is read a page at a time, newest first, and filtered by action, person and dates', () => {
  const { store, clock: c } = made();
  store.settings.set('days', 1, ada);
  c.jump(2 * DAY);
  store.audit.record({ action: 'move.made', by: bob, target: 'CLAIM-1', detail: { to: 'planning' } });
  store.audit.record({ action: 'move.made', by: ada, target: 'CLAIM-2', detail: { to: 'proved' } });
  c.jump(2 * DAY);
  store.access.deactivate('BOB@example.com', ada, c.now());
  expect(store.audit.page({ limit: 2 })).toMatchObject({
    rows: [{ action: 'person.deactivated' }, { action: 'move.made', target: 'CLAIM-2' }],
  });
  const first = store.audit.page({ limit: 2 });
  expect(first.nextBefore).not.toBeNull();
  const next = store.audit.page({ limit: 2, before: first.nextBefore as number });
  expect(next.rows.map((row) => row.action)).toEqual(['move.made', 'setting.set']);
  expect(next.nextBefore).toBeNull();

  expect(store.audit.page({ action: 'move.made' }).rows).toHaveLength(2);
  // A row from before the catalog is found by the name it would have had.
  expect(store.audit.page({ action: 'setting.set' }).rows).toHaveLength(1);
  // A person: what they did, and what was done to them. Letter case is ignored.
  expect(store.audit.page({ person: 'BOB@example.com' }).rows.map((row) => row.action)).toEqual([
    'person.deactivated',
    'move.made',
  ]);
  const day1 = new Date(T0.getTime() + DAY).toISOString();
  const day3 = new Date(T0.getTime() + 3 * DAY).toISOString();
  expect(store.audit.page({ from: day1, to: day3 }).rows.map((row) => row.target)).toEqual([
    'CLAIM-2',
    'CLAIM-1',
  ]);
  // Walking forward, oldest first, for an export.
  const all = store.audit.since({ limit: 2 });
  expect(all.map((row) => row.action)).toEqual(['setting.set', 'move.made']);
  expect(
    store.audit.since({ after: (all[1] as { id: number }).id, limit: 10 }).map((row) => row.target),
  ).toEqual(['CLAIM-2', 'bob@example.com']);
});

test('a limit past the largest page is cut to it, and a nonsense limit is one row at least', () => {
  const { store } = made();
  for (let n = 0; n < 3; n += 1)
    store.audit.record({ action: 'person.reactivated', by: ada, target: `p${n}` });
  expect(store.audit.page({ limit: 100_000 }).rows).toHaveLength(3);
  expect(store.audit.page({ limit: -4 }).rows).toHaveLength(1);
  expect(store.audit.page({ limit: Number.NaN }).rows).toHaveLength(3);
});

// --- the chain ---

test('every row stores a hash of its content and the previous row, from nothing at the start', () => {
  const { store } = made();
  const one = store.audit.record({ action: 'person.reactivated', by: ada, target: 'a@example.com' });
  const two = store.audit.record({ action: 'person.reactivated', by: ada, target: 'b@example.com' });
  expect(one.prevHash).toBeNull();
  expect(two.prevHash).toBe(one.hash);
  expect(two.hash).not.toBe(one.hash);
  expect(
    hashOf(one.hash, {
      at: two.at,
      name: ada.name,
      email: ada.email,
      kind: 'event',
      target: 'b@example.com',
      action: 'event',
      before: null,
      after: null,
      event: 'person.reactivated',
      detail: null,
    }),
  ).toBe(two.hash);
  expect(store.audit.verify()).toEqual({
    ok: true,
    checked: 2,
    unchained: 0,
    headId: two.id,
    headHash: two.hash,
    anchored: false,
    broken: null,
  });
  expect(store.audit.stats()).toMatchObject({ rows: 2, headId: two.id, headHash: two.hash, anchored: false });
});

function tampered(work: (raw: InstanceType<typeof DatabaseSync>) => void): Store {
  const path = tmpPath();
  const k = key();
  const c = clock();
  const store = openStore({ path, key: k, schemas: schemas(), now: c.now });
  for (let n = 1; n <= 5; n += 1) {
    store.audit.record({ action: 'person.reactivated', by: ada, target: `p${n}@example.com` });
  }
  store.close();
  const raw = new DatabaseSync(path);
  work(raw);
  raw.close();
  return openStore({ path, key: k, schemas: schemas(), now: c.now });
}

test('verify reports the first row whose content was changed behind the store', () => {
  const store = tampered((raw) => {
    raw.exec('DROP TRIGGER audit_no_update');
    raw.exec("UPDATE audit SET target = 'someone@example.com' WHERE id = 3");
  });
  expect(store.audit.verify()).toMatchObject({
    ok: false,
    checked: 2,
    broken: { id: 3, reason: 'content-changed' },
  });
  store.close();
});

test('verify reports the row after one that was taken out, and a stripped hash', () => {
  const removed = tampered((raw) => {
    raw.exec('DROP TRIGGER audit_no_delete');
    raw.exec('DELETE FROM audit WHERE id = 3');
  });
  expect(removed.audit.verify()).toMatchObject({ ok: false, broken: { id: 4, reason: 'link-broken' } });
  removed.close();
  const stripped = tampered((raw) => {
    raw.exec('DROP TRIGGER audit_no_update');
    raw.exec('UPDATE audit SET hash = NULL, prev_hash = NULL WHERE id = 2');
  });
  expect(stripped.audit.verify()).toMatchObject({ ok: false, broken: { id: 2, reason: 'hash-missing' } });
  stripped.close();
});

test('verify reports that the oldest rows were taken out when nothing says they were pruned', () => {
  const store = tampered((raw) => {
    raw.exec('DROP TRIGGER audit_no_delete');
    raw.exec('DELETE FROM audit WHERE id <= 2');
  });
  expect(store.audit.verify()).toMatchObject({ ok: false, broken: { id: 3, reason: 'start-mismatch' } });
  store.close();
});

test('rows from before the chain are counted and not covered, and the chain starts after them', () => {
  const path = tmpPath();
  const k = key();
  const first = openStore({ path, key: k, schemas: schemas() });
  first.close();
  const raw = new DatabaseSync(path);
  raw
    .prepare(
      "INSERT INTO audit (at, who_name, who_email, kind, target, action, before, after) VALUES ('2026-01-01T00:00:00.000Z', 'n', 'old@example.com', 'setting', 'days', 'set', NULL, '3')",
    )
    .run();
  raw.close();
  const store = openStore({ path, key: k, schemas: schemas() });
  expect(store.audit.page().rows[0]).toMatchObject({ action: 'setting.set', hash: null });
  store.settings.set('days', 4, ada);
  expect(store.audit.verify()).toMatchObject({ ok: true, checked: 1, unchained: 1 });
  store.close();
});

// --- retention ---

test('pruning is by age only: there is no count that decides what stays', () => {
  const { store, clock: c } = made();
  for (let n = 0; n < 6; n += 1) {
    store.audit.record({ action: 'person.reactivated', by: ada, target: `p${n}` });
    c.jump(10 * DAY);
  }
  // Rows are 10 days apart, oldest first, and now is 60 days on. Keep 35 days: the last three stay.
  const now = c.now();
  expect(store.audit.prune(35, now)).toEqual({ removed: 3 });
  const rows = rowsOf(store);
  expect(rows.map((row) => row.action)).toEqual([
    'person.reactivated',
    'person.reactivated',
    'person.reactivated',
    'audit-log.pruned',
  ]);
  expect(rows[3]).toMatchObject({ by: { name: 'Rangefinder' }, detail: { removed: 3, days: 35 } });
  expect(rows.slice(0, 3).map((row) => row.target)).toEqual(['p3', 'p4', 'p5']);
  // The chain still verifies from what is left, from the hash of the last row removed.
  expect(store.audit.verify()).toMatchObject({ ok: true, checked: 4, anchored: true });
  expect(store.audit.stats().anchored).toBe(true);
  // Nothing more is old enough.
  expect(store.audit.prune(35, now)).toEqual({ removed: 0 });
});

test('a log pruned empty goes on from its anchor, and a prune of fewer than one day does nothing', () => {
  const { store, clock: c } = made();
  const last = store.audit.record({ action: 'person.reactivated', by: ada, target: 'old' });
  c.jump(100 * DAY);
  expect(store.audit.prune(0, c.now())).toEqual({ removed: 0 });
  expect(store.audit.prune(Number.NaN, c.now())).toEqual({ removed: 0 });
  expect(store.audit.prune(30, c.now())).toEqual({ removed: 1 });
  const next = store.audit.record({ action: 'person.reactivated', by: ada, target: 'new' });
  expect(next.prevHash).not.toBeNull();
  expect(next.prevHash).not.toBe(last.hash);
  expect(store.audit.verify().ok).toBe(true);
  // Another prune later moves the anchor on.
  c.jump(100 * DAY);
  expect(store.audit.prune(30, c.now()).removed).toBe(2);
  expect(store.audit.verify()).toMatchObject({ ok: true, anchored: true });
});

test('a row can be deleted from behind the store only while a prune names it, and never changed', () => {
  const path = tmpPath();
  const store = openStore({ path, key: key(), schemas: schemas(), now: clock().now });
  store.audit.record({ action: 'person.reactivated', by: ada, target: 'a' });
  const raw = new DatabaseSync(path);
  expect(() => raw.exec('DELETE FROM audit')).toThrow(/append-only/);
  expect(() => raw.exec("UPDATE audit SET target = 'x'")).toThrow(/append-only/);
  expect(() => raw.exec("INSERT INTO audit_meta (name, value) VALUES ('prune_through', '1')")).not.toThrow();
  // Whoever can write the bookkeeping can delete: the chain is what shows it was done.
  expect(() => raw.exec('DELETE FROM audit')).not.toThrow();
  raw.close();
  store.close();
});

test('the stream cursor is kept, and cleared', () => {
  const { store } = made();
  expect(store.audit.streamThrough()).toBeNull();
  store.audit.setStreamThrough(12);
  expect(store.audit.streamThrough()).toBe(12);
  store.audit.setStreamThrough(null);
  expect(store.audit.streamThrough()).toBeNull();
});

test('a store opened for reading cannot write a row, and can verify', () => {
  const path = tmpPath();
  const k = key();
  const store = openStore({ path, key: k, schemas: schemas() });
  store.audit.record({ action: 'person.reactivated', by: ada, target: 'a' });
  store.close();
  const reader = openStore({ path, key: null, schemas: schemas(), readOnly: true });
  expect(reader.audit.verify().ok).toBe(true);
  expect(() => reader.audit.record({ action: 'person.reactivated', by: ada })).toThrow(/reading only/);
  reader.close();
});
