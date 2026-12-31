import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeLive, RangefinderConfigSchema, settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { ErrorBodySchema, V1_ROUTES } from './api-v1.js';
import { createApp } from './app.js';
import { openApiDocument, openApiJson } from './openapi.js';

/** A parsed reply whose shape the test checks by looking. */
type Loose = { [key: string]: Loose };

const COMMITTED = fileURLToPath(new URL('../../../docs/api/openapi.json', import.meta.url));
const ADA = 'ada.admin@example.com';

function build() {
  const dir = mkdtempSync(join(tmpdir(), 'rf-openapi-'));
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true, release: true, reporting: true },
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    admins: [ADA],
    store: { path: join(dir, 'store.db'), keyEnv: 'STORE_KEY' },
    api: { tokens: true },
  });
  const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const live = composeLive(config, {}, { store, logError: () => {} });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  return createApp({ ...live.deps(), identity }, { live, logError: () => {} });
}

const app = build();
const admin = { 'x-test-email': ADA };

test('the document is OpenAPI 3.1 and says the API is read-only and versioned', () => {
  const doc = openApiDocument() as Loose;
  expect(doc.openapi).toBe('3.1.0');
  expect(doc.info.version).toMatch(/^1\./);
  expect(doc.info.description).toContain('Stability');
  for (const [path, item] of Object.entries<Loose>(doc.paths)) {
    expect(path.startsWith('/api/v1/')).toBe(true);
    expect(Object.keys(item)).toEqual(['get']);
    expect(item.get.responses['429'].headers['Retry-After']).toBeDefined();
    expect(item.get.responses['200'].headers['RateLimit-Limit']).toBeDefined();
  }
});

test('it is served to a signed-in admin and to nobody else', async () => {
  expect((await app.request('/api/openapi.json')).status).toBe(401);
  expect(
    (await app.request('/api/openapi.json', { headers: { 'x-test-email': 'bob@example.com' } })).status,
  ).toBe(403);
  const res = await app.request('/api/openapi.json', { headers: admin });
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(openApiJson());
});

test('the copy committed under docs/api is the one the code makes (UPDATE_OPENAPI=1 rewrites it)', () => {
  if (process.env.UPDATE_OPENAPI === '1') writeFileSync(COMMITTED, openApiJson());
  // Compared as data: the formatter may lay the file out differently from JSON.stringify.
  expect(JSON.parse(readFileSync(COMMITTED, 'utf8'))).toEqual(JSON.parse(openApiJson()));
});

test('every route the app registers under /api/v1 is in the document, and every path in the document is a route', () => {
  const registered = [
    ...new Set(
      app.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/v1/')).map((r) => r.path),
    ),
  ].sort();
  const described = V1_ROUTES.map((r) => r.path).sort();
  expect(registered).toEqual(described);
  const doc = openApiDocument() as Loose;
  expect(Object.keys(doc.paths).sort()).toEqual(
    described.map((p) => p.replace(/:([A-Za-z]+)/g, '{$1}')).sort(),
  );
});

test('what each route really answers fits the schema the document gives it', async () => {
  const concrete = (path: string) => path.replace(':key', 'CLAIM-1').replace(/:\w+/g, 'X');
  for (const route of V1_ROUTES) {
    const res = await app.request(concrete(route.path), { headers: admin });
    const body = await res.json();
    if (res.status === 200) {
      const checked = route.response.safeParse(body);
      expect(
        checked.success,
        `${route.id}: ${checked.success ? '' : JSON.stringify(checked.error.issues).slice(0, 400)}`,
      ).toBe(true);
    } else {
      // A route that has nothing to say here (a module off, no such release) says so in the error shape.
      expect(ErrorBodySchema.safeParse(body).success, `${route.id} ${res.status}`).toBe(true);
    }
  }
  // The routes this sample data does answer, so the check above is not empty.
  const answered = await Promise.all(
    [
      '/api/v1/me',
      '/api/v1/slices',
      '/api/v1/slices/CLAIM-1',
      '/api/v1/slices/CLAIM-1/tasks',
      '/api/v1/board',
      '/api/v1/reports/flow',
      '/api/v1/reports/report',
      '/api/v1/release',
      '/api/v1/releases',
      '/api/v1/audit',
    ].map(async (path) => (await app.request(path, { headers: admin })).status),
  );
  expect(answered.filter((status) => status === 200).length).toBeGreaterThanOrEqual(8);
});

test('every error answers in the one error shape, with a code', async () => {
  const bad = await app.request('/api/v1/slices?limit=0', { headers: admin });
  expect(ErrorBodySchema.parse(await bad.json()).error.code).toBe('bad_limit');
});
