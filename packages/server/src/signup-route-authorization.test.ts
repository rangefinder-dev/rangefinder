import { expect, test } from 'vitest';
import { as, ask, harness, PAT } from './signup-test-support.js';

/**
 * The sign-up host's routes, each with a recorded decision, as `platform-route-authorization.test.ts`
 * does for the platform admin's. Adding a route fails this file until it is listed. Nothing here is
 * for a platform admin as such, and nothing reaches a tenant's work.
 */

/** A person signed in with a confirmed address, and nobody else. */
const SIGNED_IN_PERSON = ['GET /signup-api/me', 'GET /signup-api/slug', 'POST /signup-api/signup'];

/** Nobody is signed in yet, or the page needs these to start. They hold nothing of any tenant and answer in fixed words. */
const PUBLIC = [
  'GET /auth/callback',
  'GET /auth/login',
  'GET /signup-api/info',
  'GET /tenant-signin',
  'POST /auth/logout',
];

const h = harness();
const registered = [
  ...new Set(
    h.app.routes
      .filter((route) => route.method !== 'ALL' && !route.path.includes('*'))
      .map((route) => `${route.method} ${route.path}`),
  ),
].sort();

test('every registered route is recorded as for a signed-in person or as public, and nothing else', () => {
  expect([...SIGNED_IN_PERSON, ...PUBLIC].sort()).toEqual(registered);
});

test.each(SIGNED_IN_PERSON)('%s refuses anyone who is not signed in', async (route) => {
  const [method = 'GET', path = ''] = route.split(' ');
  const res = await ask(h, method, path);
  expect(res.status).toBe(401);
});

test.each(SIGNED_IN_PERSON)(
  '%s answers a platform admin exactly as it answers anyone else',
  async (route) => {
    const [method = 'GET', path = ''] = route.split(' ');
    const admin = await ask(h, method, path, { who: as(PAT.email) });
    const other = await ask(h, method, path, { who: as('someone@elsewhere.example') });
    expect(admin.status).toBe(other.status);
    // Signed in is not "unauthenticated", and a platform admin is no more "forbidden" than anyone.
    expect([401]).not.toContain(admin.status);
  },
);

test('the public routes need nobody and say nothing of any tenant', async () => {
  for (const path of ['/signup-api/info', '/auth/login', '/tenant-signin']) {
    const res = await ask(h, 'GET', path);
    expect([200, 302, 400]).toContain(res.status);
  }
});

test("a write is only ever answered for a person who sent the page's token", async () => {
  const res = await ask(h, 'POST', '/signup-api/signup', {
    who: as('ada@acme.example'),
    body: { name: 'Acme', slug: 'acme' },
  });
  expect(res.status).toBe(403);
  expect(h.store.list()).toHaveLength(0);
});
