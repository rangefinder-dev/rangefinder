import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';

const TOKEN = 'jira-tok-SECRET-0123456789';
const EMAIL = 'robot.account@tenant-corp.example';
const HOOK = 'https://hooks.tenant-corp.example/services/T0/B0/secretpath';

function io(env: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value };
}

const write = (lines: string[]): string => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-diag-')), 'config.yaml');
  writeFileSync(path, `${lines.join('\n')}\n`);
  return path;
};

const CONFIG = [
  'modules: { plan: false, review: false, boardSummary: false }',
  'tracker:',
  '  kind: jira',
  '  baseUrl: https://jira.tenant-corp.example',
  '  projectKey: SECRETPROJ',
  '  auth: { emailEnv: JIRA_EMAIL, tokenEnv: JIRA_TOKEN }',
  '  statusMap:',
  '    Tenant Private Status: in-build',
  'sourceControl: { kind: github, tokenEnv: GH_TOKEN, apiUrl: https://api.github.tenant-corp.example, repos: [tenant-corp/secret-repo] }',
  'notifier: { kind: webhook, urlEnv: HOOK_URL }',
  'identity: { kind: local, user: { id: u, name: Ada, email: ada@tenant-corp.example } }',
];
// The tokens are not set, so no check reaches a network: the secrets that are set are the email and the hook.
const ENV = { JIRA_EMAIL: EMAIL, HOOK_URL: HOOK, RANGEFINDER_VERSION: '1.2.3-test' };

test('prints one JSON bundle with versions, the config shape and the check, and no secret or address', async () => {
  const t = io(ENV);
  expect(await run(['diagnostics', '--config', write(CONFIG)], t.value)).toBe(0);
  const text = t.out.join('\n');
  const bundle = JSON.parse(text);
  expect(bundle.diagnosticsVersion).toBe(1);
  expect(bundle.versions.rangefinder).toBe('1.2.3-test');
  expect(bundle.config.tracker.kind).toBe('jira');
  expect(bundle.config.tracker.auth.tokenEnv).toBe('JIRA_TOKEN');
  expect(bundle.config.tracker.baseUrl).toBe('<address>');
  expect(bundle.config.tracker.projectKey).toBe('<text>');
  expect(bundle.check.sections.length).toBeGreaterThan(0);
  expect(bundle.recentErrors).toEqual({});
  for (const secret of [EMAIL, HOOK, 'tenant-corp', 'secretpath', 'Tenant Private Status']) {
    expect(text, secret).not.toContain(secret);
  }
});

test('a config that will not load is itself in the bundle, and the bundle still holds no secret', async () => {
  const t = io(ENV);
  const path = write([...CONFIG, `bogus: ${TOKEN}`]);
  expect(await run(['diagnostics', '--config', path], t.value)).toBe(0);
  const text = t.out.join('\n');
  const bundle = JSON.parse(text);
  expect(bundle.check.ok).toBe(false);
  expect(bundle.check.sections[0].problems[0].message).toBeTruthy();
  expect(text).not.toContain(TOKEN);
});

test('takes no arguments', async () => {
  const t = io(ENV);
  expect(await run(['diagnostics', 'extra'], t.value)).not.toBe(0);
  expect(t.err.join('\n')).toContain('diagnostics takes no arguments');
});

test('holds the errors the server kept in its store, read and not changed, as of the retention', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-diag-store-'));
  const path = join(dir, 'store.db');
  const key = newKey().toString('base64');
  const kept = openStore({ path, key: readKey(key, 'RF_KEY'), schemas: new Map() });
  const keep = { notBefore: '2000-01-01T00:00:00Z', perBackend: 10, backends: 12 };
  const recent = new Date().toISOString().slice(0, 19);
  kept.journal.add({ backend: 'tracker', at: `${recent}Z`, message: 'tracker answered 500' }, keep);
  kept.journal.add({ backend: 'tracker', at: '2020-01-01T00:00:00Z', message: 'long ago' }, keep);
  kept.close();
  const config = write([
    ...CONFIG,
    `store: { path: ${path}, keyEnv: RF_KEY }`,
    'diagnostics: { retentionDays: 3 }',
  ]);
  const t = io({ ...ENV, RF_KEY: key });
  expect(await run(['diagnostics', '--config', config], t.value)).toBe(0);
  const bundle = JSON.parse(t.out.join('\n'));
  // The one inside the three days is there; the one from 2020 is older than the retention.
  expect(bundle.recentErrors.tracker.map((one: { message: string }) => one.message)).toEqual([
    'tracker answered 500',
  ]);
});
