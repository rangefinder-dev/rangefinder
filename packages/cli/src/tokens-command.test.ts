import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

function setup(extra: Record<string, unknown> = { api: { tokens: true } }) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-tokens-cli-'));
  const storePath = join(dir, 'store.db');
  const configPath = join(dir, 'config.json');
  const key = newKey();
  writeFileSync(
    configPath,
    JSON.stringify({
      modules: { plan: false, review: false, boardSummary: false },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      store: { path: storePath, keyEnv: 'RF_STORE_KEY' },
      ...extra,
    }),
  );
  const open = () =>
    openStore({ path: storePath, key: readKey(key, 'RF_STORE_KEY'), schemas: settingSchemas() });
  return { env: { RANGEFINDER_CONFIG: configPath, RF_STORE_KEY: key }, open };
}

const CREATE = [
  'tokens',
  'create',
  '--label',
  'dashboard',
  '--scope',
  'read:slices',
  '--scope',
  'read:board',
  '--days',
  '30',
];

test('create prints the token once, and list shows it without the token', async () => {
  const { env, open } = setup();
  const made = io(env);
  expect(await run(CREATE, made.value)).toBe(0);
  const token = made.out[0] ?? '';
  expect(token).toMatch(/^rft_[A-Za-z0-9]{12}_[A-Za-z0-9_-]{43}$/);
  expect(made.all()).toContain('only time it is shown');
  const listed = io(env);
  expect(await run(['tokens', 'list'], listed.value)).toBe(0);
  expect(listed.all()).toMatch(/active\s+api\s+dashboard\s+read:slices,read:board/);
  expect(listed.all()).not.toContain(token);
  expect(listed.all()).not.toContain(token.slice(17));
  const store = open();
  expect(JSON.stringify(store.audit.list(20))).not.toContain(token.slice(17));
  expect(store.audit.page({ action: 'token.created' }).rows).toHaveLength(1);
  expect(JSON.stringify(store.audit.page({ limit: 50 }))).not.toContain(token.slice(17));
  store.close();
});

test('list --json is a list of tokens with no secret, and revoke stops one', async () => {
  const { env } = setup();
  const made = io(env);
  await run(CREATE, made.value);
  const token = made.out[0] ?? '';
  const id = token.split('_')[1] ?? '';
  const json = io(env);
  await run(['tokens', 'list', '--json'], json.value);
  const parsed = JSON.parse(json.out.join('\n')) as { id: string; state: string }[];
  expect(parsed).toHaveLength(1);
  expect(parsed[0]).toMatchObject({ id, state: 'active' });
  expect(json.all()).not.toContain(token);
  const revoked = io(env);
  expect(await run(['tokens', 'revoke', id], revoked.value)).toBe(0);
  expect(revoked.all()).toContain('Revoked');
  const again = io(env);
  await run(['tokens', 'revoke', id], again.value);
  expect(again.all()).toContain('No active token');
  const after = io(env);
  await run(['tokens', 'list'], after.value);
  expect(after.all()).toMatch(/revoked/);
});

test('create is refused, in words, when tokens are off, a scope is not known, or there is no expiry', async () => {
  const off = setup({});
  const a = io(off.env);
  expect(await run(CREATE, a.value)).not.toBe(0);
  expect(a.all()).toContain('api.tokens: true');
  const { env } = setup();
  for (const [args, words] of [
    [['tokens', 'create', '--scope', 'read:slices', '--days', '30'], '--label'],
    [['tokens', 'create', '--label', 'x', '--days', '30'], 'at least one --scope'],
    [['tokens', 'create', '--label', 'x', '--scope', 'read:slices'], 'must expire'],
    [
      ['tokens', 'create', '--label', 'x', '--scope', 'write:slices', '--days', '30'],
      'Choose at least one scope',
    ],
    [['tokens', 'create', '--label', 'x', '--scope', 'read:slices', '--days', '366'], 'from 1 to 365'],
    [
      ['tokens', 'create', '--label', 'x', '--scope', 'read:slices', '--days', '30', '--cidr', 'nonsense'],
      'CIDR',
    ],
    [['tokens', 'frobnicate'], 'Unknown tokens command'],
    [['tokens', 'revoke'], 'exactly one token id'],
  ] as const) {
    const shell = io(env);
    expect(await run([...args], shell.value), args.join(' ')).not.toBe(0);
    expect(shell.all()).toContain(words);
  }
});

test('with no store there is nothing to list or make', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-tokens-cli-'));
  const configPath = join(dir, 'config.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      modules: { plan: false, review: false, boardSummary: false },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      api: { tokens: true },
    }),
  );
  const shell = io({ RANGEFINDER_CONFIG: configPath });
  await run(['tokens', 'list'], shell.value);
  expect(shell.all()).toContain('No store is set up');
});
