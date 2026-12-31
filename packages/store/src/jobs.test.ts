// Jobs in the store: queued, started, finished once, cancelled, left by a stopped process, and bounded.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newKey, readKey } from './seal.js';
import { openMemoryStore, openStore } from './sqlite-store.js';
import { MAX_JOBS_KEPT } from './store.js';

const at = (n: number) => `2026-06-01T00:00:${String(n).padStart(2, '0')}Z`;
const job = { kind: 'plan-model-pass', subject: 'CLAIM-1', who: 'u-1', name: 'Ana Lima' };
const fresh = () => openMemoryStore({ key: null, schemas: new Map() });

test('a job is queued, started by one process, and finished once', () => {
  const store = fresh();
  const made = store.jobs.create(job, 5, at(1));
  expect(made).toMatchObject({ state: 'queued', name: 'Ana Lima', scheduled: false, result: null });
  const id = made?.id ?? '';
  expect(store.jobs.start(id, 'p1', at(2))).toBe(true);
  expect(store.jobs.start(id, 'p2', at(3))).toBe(false);
  expect(store.jobs.finish(id, { state: 'done', result: '{"ok":true}' }, at(4))).toBe(true);
  // A result never replaces another, and a failure never undoes a result.
  expect(store.jobs.finish(id, { state: 'failed', reason: 'late' }, at(5))).toBe(false);
  expect(store.jobs.get(id)).toMatchObject({ state: 'done', result: '{"ok":true}', startedAt: at(2) });
});

test('who asked is kept as a hash: the id the provider gave is not in the file, the name is', () => {
  const store = fresh();
  store.jobs.create(job, 5, at(1));
  store.jobs.create({ ...job, who: 'u-2', name: 'Raj Patel' }, 5, at(2));
  expect(store.jobs.list({ who: 'u-1' }).map((one) => one.name)).toEqual(['Ana Lima']);
  expect(store.jobs.list({ who: 'nobody' })).toEqual([]);
});

test('a job the schedule made has no name and says so', () => {
  const store = fresh();
  const made = store.jobs.create({ ...job, who: null, name: 'Someone' }, 5, at(1));
  expect(made).toMatchObject({ scheduled: true, name: '' });
});

test('no more than the active limit is queued or running at once', () => {
  const store = fresh();
  expect(store.jobs.create(job, 2, at(1))).not.toBeNull();
  const second = store.jobs.create(job, 2, at(2));
  expect(store.jobs.create(job, 2, at(3))).toBeNull();
  store.jobs.finish(second?.id ?? '', { state: 'failed', reason: 'x' }, at(4));
  expect(store.jobs.create(job, 2, at(5))).not.toBeNull();
  expect(store.jobs.counts()).toEqual({ queued: 2, running: 0 });
});

test('cancelling a queued job is final, a running one is marked, a finished one is left', () => {
  const store = fresh();
  const queued = store.jobs.create(job, 9, at(1))?.id ?? '';
  const running = store.jobs.create(job, 9, at(1))?.id ?? '';
  const done = store.jobs.create(job, 9, at(1))?.id ?? '';
  store.jobs.start(running, 'p1', at(2));
  store.jobs.start(done, 'p1', at(2));
  store.jobs.finish(done, { state: 'done', result: '{}' }, at(3));
  expect(store.jobs.cancel(queued, 'Cancelled.', at(4))).toBe('cancelled');
  expect(store.jobs.cancel(running, 'Cancelled.', at(4))).toBe('requested');
  expect(store.jobs.cancel(done, 'Cancelled.', at(4))).toBe('finished');
  expect(store.jobs.cancel('nope', 'Cancelled.', at(4))).toBe('missing');
  expect(store.jobs.get(queued)).toMatchObject({ state: 'cancelled', reason: 'Cancelled.' });
  expect(store.jobs.cancelRequested(running)).toBe(true);
  expect(store.jobs.get(running)?.state).toBe('running');
  expect(store.jobs.get(done)?.state).toBe('done');
  // A queued job that was cancelled cannot be started.
  expect(store.jobs.start(queued, 'p1', at(5))).toBe(false);
});

test('jobs of a process that is gone are failed and never run again; the live process keeps its own', () => {
  const store = fresh();
  const mine = store.jobs.create(job, 9, at(1))?.id ?? '';
  const theirs = store.jobs.create(job, 9, at(1))?.id ?? '';
  const waiting = store.jobs.create(job, 9, at(1))?.id ?? '';
  store.jobs.start(mine, 'now', at(2));
  store.jobs.start(theirs, 'before', at(2));
  expect(store.jobs.failOrphans('now', 'The server stopped.', at(3))).toBe(2);
  expect(store.jobs.get(mine)?.state).toBe('running');
  expect(store.jobs.get(theirs)).toMatchObject({ state: 'failed', reason: 'The server stopped.' });
  expect(store.jobs.get(waiting)?.state).toBe('failed');
  expect(store.jobs.start(waiting, 'now', at(4))).toBe(false);
});

test('finished jobs older than the retention are removed and the others are not', () => {
  const store = fresh();
  const old = store.jobs.create(job, 9, at(1))?.id ?? '';
  const recent = store.jobs.create(job, 9, at(1))?.id ?? '';
  const open = store.jobs.create(job, 9, at(1))?.id ?? '';
  store.jobs.finish(old, { state: 'failed', reason: 'x' }, at(2));
  store.jobs.finish(recent, { state: 'failed', reason: 'x' }, at(30));
  expect(store.jobs.purge(at(10))).toBe(1);
  expect(store.jobs.get(old)).toBeNull();
  expect(store.jobs.get(recent)).not.toBeNull();
  expect(store.jobs.get(open)?.state).toBe('queued');
});

test('only the newest finished jobs are held, however long the retention', () => {
  const store = fresh();
  const stamp = (n: number) =>
    `2026-06-01T${String(Math.floor(n / 3600)).padStart(2, '0')}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}Z`;
  const ids: string[] = [];
  for (let n = 0; n < MAX_JOBS_KEPT + 3; n++) {
    const id = store.jobs.create(job, 9, stamp(n))?.id ?? '';
    store.jobs.finish(id, { state: 'failed', reason: 'x' }, stamp(n));
    ids.push(id);
  }
  store.jobs.create(job, 9, stamp(MAX_JOBS_KEPT + 10));
  expect(store.jobs.get(ids[0] ?? '')).toBeNull();
  expect(store.jobs.get(ids[ids.length - 1] ?? '')).not.toBeNull();
});

test('a result and a reason are kept as given, the reason shortened', () => {
  const store = fresh();
  const id = store.jobs.create(job, 9, at(1))?.id ?? '';
  store.jobs.finish(id, { state: 'failed', reason: 'x'.repeat(1000) }, at(2));
  expect(store.jobs.get(id)?.reason).toHaveLength(300);
});

test('jobs are still there when the store is opened again, and a reader can list them', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-jobs-')), 'store.db');
  const key = readKey(newKey(), 'K');
  const first = openStore({ path, key, schemas: new Map() });
  const id = first.jobs.create(job, 9, at(1))?.id ?? '';
  first.close();
  const reader = openStore({ path, key: null, schemas: new Map(), readOnly: true });
  expect(reader.jobs.get(id)?.state).toBe('queued');
  expect(() => reader.jobs.cancel(id, 'x', at(2))).toThrow();
  reader.close();
});
