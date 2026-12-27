import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FilePlatformAuditLog,
  PlatformAdmin,
  PlatformConfigSchema,
  PlatformTenantRegistry,
} from '@rangefinder-dev/compose';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createPlatformApp } from './platform-app.js';

const PAT = 'pat@platform.example';
const OUTSIDER = 'boss@acme.example';
const HOST = 'platform.rf.example';
const by = { name: 'Pat Platform', email: PAT };

let store: PlatformStore;
let audit: FilePlatformAuditLog;
let app: ReturnType<typeof createPlatformApp>;
let errors: unknown[];

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-audit-routes-'));
  errors = [];
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  const registry = new PlatformTenantRegistry({ store, env: {} });
  const file = PlatformConfigSchema.parse({
    store: { path: join(dir, 'platform.db'), keyEnv: 'K' },
    platform: {
      adminHost: HOST,
      admins: [PAT],
      identity: {
        kind: 'trusted-proxy',
        header: 'x-proxy-assertion',
        jwksUrl: 'https://proxy.example/keys',
        issuer: 'https://proxy.example',
        audience: 'rangefinder-platform',
      },
    },
  });
  const access = file.platform;
  if (!access) throw new Error('no platform section');
  expect(access.auditRetentionDays).toBe(365);
  audit = new FilePlatformAuditLog(join(dir, 'platform-audit.jsonl'), { retentionDays: 365 });
  const admin = new PlatformAdmin({
    store,
    registry,
    audit,
    tenantsDir: join(dir, 'tenants'),
    adminHost: HOST,
    platformKeyEnv: 'K',
  });
  app = createPlatformApp({
    admin,
    identity: {
      identify: async ({ headers }) => {
        const email = headers['x-test-email'];
        return email ? { id: email, name: email, email, emailVerified: true } : null;
      },
    },
    signIn: null,
    access,
    adminHost: HOST,
    health: { health: () => ({ held: false, scheduleRunning: false, lastError: null }) },
    logError: (error) => errors.push(error),
  });
  // The first request of a spell of use is recorded as a sign-in: entry 1 is always that.
  await get('/platform-api/me');
});
afterEach(() => store.close());

const get = (path: string, email: string | null = PAT) =>
  app.request(path, { headers: email ? { 'x-test-email': email } : {} });

async function fill(n: number) {
  for (let i = 0; i < n; i += 1) {
    await audit.record({
      by,
      action: i % 2 === 0 ? 'tenant.created' : 'tenant.suspended',
      tenant: i % 3 === 0 ? 'acme' : 'globex',
      detail: { n: i },
    });
  }
}

type Page = { entries: { id: number; tenant: string | null }[]; nextCursor: number | null };

test('the audit route pages with a cursor and a bounded page size', async () => {
  await fill(120);
  const first = (await (await get('/platform-api/audit?limit=50')).json()) as Page;
  expect(first.entries).toHaveLength(50);
  expect(first.entries[0]?.id).toBe(121);
  expect(first.nextCursor).toBe(72);
  const second = (await (
    await get(`/platform-api/audit?limit=50&cursor=${first.nextCursor}`)
  ).json()) as Page;
  expect(second.entries[0]?.id).toBe(71);
  const third = (await (
    await get(`/platform-api/audit?limit=50&cursor=${second.nextCursor}`)
  ).json()) as Page;
  expect(third.entries).toHaveLength(21);
  expect(third.nextCursor).toBeNull();
  const huge = (await (await get('/platform-api/audit?limit=9999')).json()) as Page;
  expect(huge.entries).toHaveLength(121);
});

test('it filters by tenant and by event type', async () => {
  await fill(30);
  const acme = (await (await get('/platform-api/audit?tenant=acme&action=tenant.created')).json()) as Page;
  expect(acme.entries.length).toBeGreaterThan(0);
  expect(acme.entries.every((entry) => entry.tenant === 'acme')).toBe(true);
});

test('a filter or cursor that is not valid is refused, never dropped', async () => {
  await fill(3);
  for (const query of [
    'tenant=Not%20A%20Tenant',
    'tenant=../etc',
    'action=tenant.exploded',
    'cursor=abc',
    'cursor=-1',
    'cursor=1e9',
    'cursor=99999999999999999999',
    'limit=abc',
    'limit=-3',
    'limit=1e3',
  ]) {
    const res = await get(`/platform-api/audit?${query}`);
    expect(res.status, query).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid' });
  }
});

test('only a platform admin may read or export the log', async () => {
  await fill(2);
  for (const path of ['/platform-api/audit', '/platform-api/audit/export']) {
    expect((await get(path, null)).status).toBe(401);
    expect((await get(path, OUTSIDER)).status).toBe(403);
  }
});

test('the CSV export streams every entry, with a header, as an attachment', async () => {
  await fill(250);
  const res = await get('/platform-api/audit/export?format=csv');
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/csv');
  expect(res.headers.get('content-disposition')).toMatch(
    /^attachment; filename="platform-audit-\d{4}-\d\d-\d\d\.csv"$/,
  );
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('cache-control')).toBe('no-store');
  const text = await res.text();
  const lines = text.split('\r\n').filter((line) => line !== '');
  expect(lines[0]).toBe('id,at,by_name,by_email,action,tenant,detail');
  expect(lines).toHaveLength(252);
  expect(lines[1]?.startsWith('1,')).toBe(true);
  expect(lines[251]?.startsWith('251,')).toBe(true);
});

test('an export that matches nothing is a header alone, and an empty JSON array', async () => {
  const none = '/platform-api/audit/export?tenant=nobody';
  expect(await (await get(none)).text()).toBe('id,at,by_name,by_email,action,tenant,detail\r\n');
  expect(await (await get(`${none}&format=json`)).text()).toBe('[]\n');
});

test('the JSON export is one valid array, filtered', async () => {
  await fill(40);
  const res = await get('/platform-api/audit/export?format=json&tenant=acme');
  expect(res.headers.get('content-type')).toContain('application/json');
  const all = (await res.json()) as { id: number; tenant: string }[];
  expect(all.length).toBeGreaterThan(0);
  expect(all.every((entry) => entry.tenant === 'acme')).toBe(true);
  expect(all.map((entry) => entry.id)).toEqual([...all.map((entry) => entry.id)].sort((a, b) => a - b));
});

test('a name that a spreadsheet would run as a formula is exported as text', async () => {
  await audit.record({
    by: { name: '=HYPERLINK("http://evil.example","x")', email: 'a@b.example' },
    action: 'platform.signed-in',
  });
  const text = await (await get('/platform-api/audit/export')).text();
  expect(text).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
  expect(text).not.toMatch(/,=HYPERLINK/);
});

test('a bad export request is refused', async () => {
  expect((await get('/platform-api/audit/export?format=xml')).status).toBe(400);
  expect((await get('/platform-api/audit/export?tenant=%3Cscript%3E')).status).toBe(400);
});

test('health carries the log size and retention', async () => {
  await fill(5);
  const health = (await (await get('/platform-api/health')).json()) as {
    audit?: { entries: number; bytes: number; retentionDays: number; oldestAt: string };
  };
  expect(health.audit).toMatchObject({ entries: 6, retentionDays: 365 });
  expect(health.audit?.bytes).toBeGreaterThan(100);
  expect(typeof health.audit?.oldestAt).toBe('string');
});
