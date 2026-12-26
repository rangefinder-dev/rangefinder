import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { PlatformAdmin } from './platform-admin.js';
import { InMemoryPlatformAuditLog } from './platform-audit.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

/**
 * Findings of the second security review (docs/design/multi-tenancy.md, "Security review 2"):
 * what a tenant's own admin may name or learn about the platform and about other tenants.
 */

const PAT = { name: 'Pat Platform', email: 'pat@platform.example' };
const PROXY = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const jira = (emailEnv: string, tokenEnv: string) => ({
  kind: 'jira',
  baseUrl: 'https://acme.atlassian.example',
  projectKey: 'ABC',
  auth: { emailEnv, tokenEnv },
  statusMap: { Done: 'released' },
});

let dir: string;
let store: PlatformStore;
let admin: PlatformAdmin;

async function makeTenant(id: string) {
  await admin.create(PAT, {
    id,
    hosts: [`${id}.rf.example`],
    admins: [`boss@${id}.example`],
    identity: PROXY,
    config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } },
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rf-sr2-'));
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  const registry = new PlatformTenantRegistry({ store, env: {}, reservedHosts: ['platform.rf.example'] });
  admin = new PlatformAdmin({
    store,
    registry,
    audit: new InMemoryPlatformAuditLog(),
    tenantsDir: join(dir, 'tenants'),
    adminHost: 'platform.rf.example',
    platformKeyEnv: 'RF_PLATFORM_KEY',
    env: { ACME_EMAIL: 'x', ACME_CORP_TOKEN: 'belongs-to-acme-corp', ACME_CORP_EMAIL: 'y' },
    passableEnv: ['ACME_', 'ACME_CORP_'],
    tenantSettings: { fetchFor: () => undefined },
  });
  await makeTenant('acme');
  await makeTenant('acme-corp');
});
afterEach(() => store.close());

const BOSS = { name: 'Bo Boss', email: 'boss@acme.example' };

test('a tenant may not name a variable that belongs to a tenant with a longer name sharing its prefix', async () => {
  const editor = admin.settingsFor('acme');
  // Own prefix: fine (control).
  const fine = await editor.validate(BOSS, { tracker: jira('ACME_EMAIL', 'ACME_EMAIL') }, []);
  expect(fine.problems).toEqual([]);
  // acme-corp's prefix is ACME_CORP_, which also starts with acme's ACME_.
  const stolen = await editor.validate(BOSS, { tracker: jira('ACME_EMAIL', 'ACME_CORP_TOKEN') }, []);
  expect(stolen.ok).toBe(false);
  expect(stolen.secrets.find((one) => one.name === 'ACME_CORP_TOKEN')?.source).not.toBe('platform');
  // The tenant it belongs to still may.
  const own = await admin
    .settingsFor('acme-corp')
    .validate(
      { name: 'C', email: 'boss@acme-corp.example' },
      { tracker: jira('ACME_CORP_EMAIL', 'ACME_CORP_TOKEN') },
      [],
    );
  expect(own.problems).toEqual([]);
});

test("a tenant is not told the passable names and prefixes that are another tenant's", () => {
  const view = admin.settingsFor('acme').read([]);
  const text = JSON.stringify(view.passable);
  expect(text).not.toContain('ACME_CORP_');
  const other = admin.settingsFor('acme-corp').read([]);
  expect(JSON.stringify(other.passable)).toContain('ACME_CORP_');
});
