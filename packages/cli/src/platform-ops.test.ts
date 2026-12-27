// Two things a platform deployment does by itself at start: refuses a second process on the same
// platform store, and keeps what tenants spent of their budgets across a restart. Fakes only.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformLimitsFromFile } from '@rangefinder-dev/compose';
import { acquireStoreLock, newKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';
import { openPlatform } from './tenants-command.js';

const TENANT = `
modules: { plan: false, review: false, boardSummary: false }
tracker: { kind: memory }
identity:
  kind: trusted-proxy
  header: x-proxy-assertion
  jwksUrl: https://proxy.example/keys
  issuer: https://proxy.example
  audience: rangefinder
`;

function platformFile(extra = '') {
  const dir = mkdtempSync(join(tmpdir(), 'rf-platform-ops-'));
  writeFileSync(join(dir, 'acme.yaml'), TENANT);
  const file = join(dir, 'platform.yaml');
  writeFileSync(
    file,
    `server: { host: 127.0.0.1, port: 4599 }
store: { path: ${join(dir, 'platform.db')}, keyEnv: PLATFORM_KEY }
tenants:
  - { id: acme, hosts: [acme.rf.example], config: acme.yaml }
${extra}`,
  );
  return { dir, file, store: join(dir, 'platform.db') };
}

const env = () => ({ PLATFORM_KEY: newKey().toString('base64') });

test('a second process on the same platform store is refused to start, with the reason', async () => {
  const { file, store } = platformFile();
  const values = env();
  // The store is made by the first open; another live process (this one's parent) holds the lock.
  openPlatform(file, values, 'needed').close();
  const held = acquireStoreLock(store, { pid: process.ppid, isAlive: () => true });
  try {
    const err: string[] = [];
    const io: Io = { out: () => undefined, err: (line) => err.push(line), env: values };
    expect(await run(['serve', '--platform', file], io)).toBe(4);
    expect(err.join('\n')).toMatch(/Another Rangefinder process/);
    expect(err.join('\n')).toMatch(/not supported/);
  } finally {
    held.release();
  }
});

test('what a tenant spent of its budgets is still spent after a restart', async () => {
  const { file } = platformFile(`limits:\n  outboundPerHour: 2\n  pinConnections: false\n`);
  const values = env();
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response('ok')) as typeof fetch;
  try {
    const attempt = async (n: number): Promise<boolean[]> => {
      const opened = openPlatform(file, values, 'needed');
      const limits = platformLimitsFromFile(opened.platform.file.limits);
      if (!limits || !opened.store) throw new Error('no limits or store');
      const counts = limits.persistTo(opened.store);
      const controls = limits.outboundFor('acme');
      const results: boolean[] = [];
      for (let i = 0; i < n; i += 1) {
        results.push(
          (await controls?.fetch('https://93.184.216.34/x').then(
            () => true,
            () => false,
          )) ?? false,
        );
      }
      counts.stop();
      opened.close();
      return results;
    };
    expect(await attempt(1)).toEqual([true]);
    // A restart: one more is allowed, then the budget of two an hour is used up, as if nothing stopped.
    expect(await attempt(3)).toEqual([true, false, false]);
  } finally {
    globalThis.fetch = real;
  }
});
