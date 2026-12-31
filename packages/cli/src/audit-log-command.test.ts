import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';

function io(env: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value, all: () => [...out, ...err].join('\n') };
}

function setup(withStore = true) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-auditlog-cli-'));
  const storePath = join(dir, 'store.db');
  const configPath = join(dir, 'config.json');
  const key = newKey();
  writeFileSync(
    configPath,
    JSON.stringify({
      modules: { plan: false, review: false, boardSummary: false },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      ...(withStore ? { store: { path: storePath, keyEnv: 'RF_STORE_KEY' } } : {}),
    }),
  );
  const open = () =>
    openStore({ path: storePath, key: readKey(key, 'RF_STORE_KEY'), schemas: settingSchemas() });
  return { storePath, env: { RANGEFINDER_CONFIG: configPath, RF_STORE_KEY: key }, open };
}

const ada = { name: 'Ada', email: 'ada@example.com' };

test('verify says the chain holds, and export prints the rows with no value in them', async () => {
  const { env, open } = setup();
  const store = open();
  store.audit.record({ action: 'move.made', by: ada, target: 'KEY-1', detail: { to: 'ready' } });
  store.audit.record({ action: 'move.made', by: ada, target: 'KEY-2', detail: { to: 'done' } });
  store.close();
  const verify = io(env);
  expect(await run(['audit-log', 'verify'], verify.value)).toBe(0);
  expect(verify.all()).toContain('The audit log holds: 2 rows checked');
  const csv = io(env);
  expect(await run(['audit-log', 'export'], csv.value)).toBe(0);
  expect(csv.out[0]).toBe('id,at,action,by_name,by_email,target,detail,hash,prev_hash,tenant');
  expect(csv.out).toHaveLength(3);
  const json = io(env);
  expect(await run(['audit-log', 'export', '--format', 'json'], json.value)).toBe(0);
  expect(JSON.parse(json.out.join('\n')).map((r: { target: string }) => r.target)).toEqual([
    'KEY-1',
    'KEY-2',
  ]);
});

test('verify names the first broken row and exits 6', async () => {
  const { env, open, storePath } = setup();
  const store = open();
  for (const n of [1, 2, 3]) {
    store.audit.record({ action: 'move.made', by: ada, target: `KEY-${n}`, detail: { to: 'ready' } });
  }
  const second = store.audit.since({}).find((row) => row.target === 'KEY-2');
  store.close();
  const db = new DatabaseSync(storePath);
  db.exec('DROP TRIGGER IF EXISTS audit_no_update');
  db.prepare("UPDATE audit SET target = 'KEY-X' WHERE id = ?").run(second?.id ?? 0);
  db.close();
  const verify = io(env);
  expect(await run(['audit-log', 'verify'], verify.value)).toBe(6);
  expect(verify.all()).toContain(`row ${second?.id}`);
  const json = io(env);
  expect(await run(['audit-log', 'verify', '--json'], json.value)).toBe(6);
  expect(JSON.parse(json.out.join('\n')).broken.id).toBe(second?.id);
});

test('without a store, or with a bad sub-command, it says so', async () => {
  const none = setup(false);
  const a = io(none.env);
  expect(await run(['audit-log', 'verify'], a.value)).toBe(0);
  expect(a.all()).toContain('No store is set up');
  const b = io(none.env);
  expect(await run(['audit-log', 'delete'], b.value)).not.toBe(0);
  const c = io(setup().env);
  expect(await run(['audit-log', 'export', '--format', 'xml'], c.value)).not.toBe(0);
});
