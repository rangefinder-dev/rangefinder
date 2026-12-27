import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, expect, test } from 'vitest';
import { RangefinderConfigSchema } from './config.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

// Regressions from the security review of multi-tenancy (docs/design/multi-tenancy.md, "Security review").

let stores: PlatformStore[] = [];
afterEach(() => {
  for (const store of stores) store.close();
  stores = [];
});

const oidc = (secretEnv: string) => ({
  kind: 'oidc',
  issuer: 'https://idp.example',
  // One client per tenant: the same one is refused on its own, before the secrets are compared.
  clientId: `client-${secretEnv}`,
  clientSecretEnv: 'CS',
  sessionSecretEnv: secretEnv,
  sessionHours: 2,
  redirectUri: 'https://a.rf.example/auth/callback',
});
const config = (secretEnv: string) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: oidc(secretEnv),
  });

function registryWith(env: Record<string, string>, now: () => number) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-sec-'));
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'PK') });
  stores.push(store);
  return new PlatformTenantRegistry({ store, env, logError: () => undefined, now });
}

test('two imported tenants may not share a session secret while their old cookies are still accepted', () => {
  // The old (pre-tenant) cookie has no tenant in its name or key. Two tenants that both honour it,
  // and hold the same secret, would let a session made for one open the other.
  let at = 1_000_000;
  const reg = registryWith(
    { SS_A: 'x'.repeat(40), SS_B: 'x'.repeat(40), SS_C: 'y'.repeat(40), CS: 'c' },
    () => at,
  );
  reg.importTenant({ id: 'acme', hosts: ['a.rf.example'], config: config('SS_A'), env: {} });
  expect(() =>
    reg.importTenant({ id: 'globex', hosts: ['g.rf.example'], config: config('SS_B'), env: {} }),
  ).toThrow(/session secret/);
  // A different secret is fine, and so is the same one once the first tenant's carry-over has run out.
  reg.importTenant({ id: 'initech', hosts: ['i.rf.example'], config: config('SS_C'), env: {} });
  at += 3 * 3_600_000;
  reg.importTenant({ id: 'globex', hosts: ['g.rf.example'], config: config('SS_B'), env: {} });
});

const repoFile = (name: string): string => readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8');
const patterns = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim().replace(/\/$/, ''))
    .filter((line) => line !== '' && !line.startsWith('#'));

test('the image build context leaves out what the repository keeps out: real configs, and environment files', () => {
  // The Dockerfile copies the whole context, then ships /app/config. A real config kept in
  // config/local (git ignores it) would be baked into an image that can be pushed or shared.
  const ignored = patterns(repoFile('.dockerignore'));
  const kept = patterns(repoFile('.gitignore')).filter((line) => line.startsWith('config/'));
  expect(kept).toContain('config/local');
  for (const line of kept) expect(ignored, `.dockerignore must list ${line}`).toContain(line);
  expect(ignored).toContain('**/.env*');
});
