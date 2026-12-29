// "rangefinder check --platform F --tenant ID": the Setup check for one tenant of a shared server,
// from the command line. Fakes only: nothing here reaches a real site.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Io, run } from './main.js';

const SECRET = 'jira-token-SECRET-0123456789';
const MEMORY_TENANT = `
modules: { plan: false, review: false, boardSummary: false }
tracker: { kind: memory }
identity:
  kind: trusted-proxy
  header: x-proxy-assertion
  jwksUrl: https://93.184.216.34/keys
  issuer: https://93.184.216.34
  audience: rangefinder
`;
const JIRA_TENANT = (host: string) => `
modules: { plan: false, review: false, boardSummary: false }
tracker:
  kind: jira
  baseUrl: https://${host}
  projectKey: CLAIM
  auth: { emailEnv: JIRA_EMAIL, tokenEnv: JIRA_TOKEN }
  statusMap: { In Dev: in-build }
identity:
  kind: trusted-proxy
  header: x-proxy-assertion
  jwksUrl: https://93.184.216.34/keys
  issuer: https://93.184.216.34
  audience: rangefinder
`;

function platform(tenants: Record<string, string>, extra = '') {
  const dir = mkdtempSync(join(tmpdir(), 'rf-check-tenant-'));
  const entries: string[] = [];
  for (const [id, yaml] of Object.entries(tenants)) {
    writeFileSync(join(dir, `${id}.yaml`), yaml);
    entries.push(
      `  - { id: ${id}, hosts: [${id}.rf.example], config: ${id}.yaml, passEnv: [JIRA_EMAIL, JIRA_TOKEN, ${id.toUpperCase()}_KEY] }`,
    );
  }
  const file = join(dir, 'platform.yaml');
  writeFileSync(
    file,
    `server: { host: 127.0.0.1, port: 4599 }
store: { path: ${join(dir, 'platform.db')}, keyEnv: PLATFORM_KEY }
limits: { pinConnections: false }
tenants:
${entries.join('\n')}
${extra}`,
  );
  return { dir, file };
}

const env = () => ({
  PLATFORM_KEY: newKey().toString('base64'),
  JIRA_EMAIL: 'robot@example.com',
  JIRA_TOKEN: SECRET,
});

function io(values: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  const target: Io = { out: (line) => out.push(line), err: (line) => err.push(line), env: values };
  return { target, out, err };
}

let fetched: string[];
let spy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetched = [];
  // Whatever is asked for is answered with nothing useful, and recorded: no real site is reached.
  spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => spy.mockRestore());

type Report = { ok: boolean; sections: { name: string; status: string; problems: { message: string }[] }[] };

test('checks the named tenant as its Setup check does, and prints the report', async () => {
  const { file } = platform({ acme: MEMORY_TENANT });
  const { target, out } = io(env());
  await run(['check', '--platform', file, '--tenant', 'acme', '--json'], target);
  const report = JSON.parse(out.join('\n')) as Report;
  expect(report.sections.find((s) => s.name === 'tracker')?.status).toBe('ok');
});

test("reaches out only through the tenant's guarded fetch: an address inside a network is refused, not connected to", async () => {
  const { file } = platform({ acme: JIRA_TENANT('169.254.169.254') });
  const { target, out, err } = io(env());
  const code = await run(['check', '--platform', file, '--tenant', 'acme', '--json'], target);
  const report = JSON.parse(out.join('\n')) as Report;
  expect(report.sections.find((s) => s.name === 'tracker')?.status).toBe('problem');
  expect(code).not.toBe(0);
  expect(fetched.filter((url) => url.includes('169.254'))).toEqual([]);
  // The secret the tenant was passed is in no word of the output.
  expect(out.join('\n') + err.join('\n')).not.toContain(SECRET);
});

test('an unknown tenant is said, and is a configuration failure', async () => {
  const { file } = platform({ acme: MEMORY_TENANT });
  const { target, out } = io(env());
  const code = await run(['check', '--platform', file, '--tenant', 'nobody', '--json'], target);
  expect(code).toBe(1);
  expect(out.join('\n')).toMatch(/There is no tenant .{1,3}nobody/);
});

test('says what is missing or cannot be combined, and does nothing', async () => {
  const { file, dir } = platform({ acme: MEMORY_TENANT });
  const cases: [string[], RegExp, Record<string, string | undefined>?][] = [
    [['check', '--tenant', 'acme'], /needs the platform config file/],
    [['check', '--platform', file, '--tenant', 'acme', '--config', join(dir, 'acme.yaml')], /not both/],
    [['check', '--platform', file, '--tenant', 'acme', '--agent'], /does not take --agent/],
    [['check', '--platform', file, '--tenant', 'acme', '--symptoms'], /does not take --tenant/],
  ];
  for (const [args, message] of cases) {
    const { target, err } = io(env());
    expect(await run(args, target), args.join(' ')).toBe(2);
    expect(err.join('\n')).toMatch(message);
  }
  expect(fetched).toEqual([]);
});

test('the platform file may come from RANGEFINDER_PLATFORM', async () => {
  const { file } = platform({ acme: MEMORY_TENANT });
  const { target, out } = io({ ...env(), RANGEFINDER_PLATFORM: file });
  await run(['check', '--tenant', 'acme', '--json'], target);
  expect((JSON.parse(out.join('\n')) as Report).sections.length).toBeGreaterThan(0);
});

test("reads the tenant's store and changes nothing in it; a store not made yet is not made", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-check-tenant-store-'));
  const storePath = join(dir, 'acme-store.db');
  const withStore = `${MEMORY_TENANT}store: { path: ${storePath}, keyEnv: ACME_KEY }\n`;
  const { file } = platform({ acme: withStore });
  const values = { ...env(), ACME_KEY: newKey().toString('base64') };

  // Not made yet: the check runs and leaves nothing behind.
  const first = io(values);
  await run(['check', '--platform', file, '--tenant', 'acme', '--json'], first.target);
  expect(existsSync(storePath)).toBe(false);

  // Made by the server (with a secret in its vault): the check reads it and the file is byte for byte the same.
  const made = openStore({ path: storePath, key: readKey(values.ACME_KEY, 'ACME_KEY'), schemas: new Map() });
  made.vault.set('JIRA_TOKEN', 'vault-token-value', { name: 'Ada', email: 'ada@example.com' });
  made.close();
  const digest = () => createHash('sha256').update(readFileSync(storePath)).digest('hex');
  const before = digest();
  const second = io(values);
  await run(['check', '--platform', file, '--tenant', 'acme', '--json'], second.target);
  expect(JSON.parse(second.out.join('\n')).sections.length).toBeGreaterThan(0);
  expect(digest()).toBe(before);
});
