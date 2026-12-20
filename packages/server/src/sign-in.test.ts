import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import type { SignIn } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const PERSON = { id: 'u-1', email: 'ann@example.com', name: 'Ann' };

function setup() {
  const seen: { begin: (string | undefined)[]; finish: unknown[] } = { begin: [], finish: [] };
  let broken = false;
  const flow: SignIn = {
    async begin(returnTo) {
      seen.begin.push(returnTo);
      if (broken) throw new Error('provider down: secret detail');
      return { redirectTo: 'https://idp.example/authorize?x=1', setCookies: ['login=1; Path=/; HttpOnly'] };
    },
    async finish(query, cookie) {
      seen.finish.push({ query, cookie });
      if (query.code === 'good') {
        return {
          redirectTo: '/slices/RAN-1',
          setCookies: ['session=abc; Path=/; HttpOnly', 'login=; Max-Age=0'],
        };
      }
      return { failed: 'the provider refused the sign-in', setCookies: ['login=; Max-Age=0'] };
    },
    end: () => ['session=; Max-Age=0; Path=/'],
  };
  const deps: Deps = {
    ...compose(loadConfig(DEMO)),
    signIn: flow,
    identity: { identify: async (request) => (request.headers.cookie === 'session=abc' ? PERSON : null) },
  };
  return { app: createApp(deps, { logError: () => {} }), seen, breakIt: () => (broken = true) };
}

test('without a session the API says it is not signed in, and that signing in is the way forward', async () => {
  const { app } = setup();
  const res = await app.request('/api/me');
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: 'unauthenticated', signIn: true });
});

test('without a sign-in of its own the 401 says nothing about signing in', async () => {
  const app = createApp({ ...compose(loadConfig(DEMO)), identity: { identify: async () => null } });
  expect(await (await app.request('/api/me')).json()).toEqual({ error: 'unauthenticated' });
});

test('/auth/login sends the browser to the provider and sets the login cookie, passing on where to come back to', async () => {
  const { app, seen } = setup();
  const res = await app.request('/auth/login?returnTo=%2Fslices%2FRAN-1');
  expect(res.status).toBe(302);
  expect(res.headers.get('location')).toBe('https://idp.example/authorize?x=1');
  expect(res.headers.get('set-cookie')).toContain('login=1');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(seen.begin).toEqual(['/slices/RAN-1']);
});

test('a provider that cannot be reached is a plain page, and its error is not shown', async () => {
  const { app, breakIt } = setup();
  breakIt();
  const res = await app.request('/auth/login');
  expect(res.status).toBe(502);
  const text = await res.text();
  expect(text).toContain('could not be reached');
  expect(text).not.toContain('secret detail');
});

test('a good return sets the session and goes where the person was going', async () => {
  const { app, seen } = setup();
  const res = await app.request('/auth/callback?code=good&state=s', { headers: { cookie: 'login=1' } });
  expect(res.status).toBe(302);
  expect(res.headers.get('location')).toBe('/slices/RAN-1');
  expect(res.headers.getSetCookie()).toEqual(['session=abc; Path=/; HttpOnly', 'login=; Max-Age=0']);
  expect(seen.finish).toEqual([{ query: { code: 'good', state: 's', error: undefined }, cookie: 'login=1' }]);
});

test('a refused return says why in fixed words, clears the login cookie and offers to try again', async () => {
  const { app } = setup();
  const res = await app.request('/auth/callback?code=bad&state=s&error=<script>');
  expect(res.status).toBe(400);
  const text = await res.text();
  expect(text).toContain('Not signed in: the provider refused the sign-in.');
  expect(text).toContain('/auth/login');
  expect(text).not.toContain('<script>');
  expect(res.headers.getSetCookie()).toEqual(['login=; Max-Age=0']);
});

test('the session cookie signs the person in, and /api/me offers to sign out', async () => {
  const { app } = setup();
  const res = await app.request('/api/me', { headers: { cookie: 'session=abc' } });
  const body = (await res.json()) as { user: { name: string }; signOut?: true };
  expect(body.user.name).toBe('Ann');
  expect(body.signOut).toBe(true);
});

test('signing out clears the session; a page of another site cannot do it', async () => {
  const { app } = setup();
  const own = await app.request('http://rf.example/auth/logout', {
    method: 'POST',
    headers: { host: 'rf.example', origin: 'http://rf.example' },
  });
  expect(own.status).toBe(200);
  expect(own.headers.getSetCookie()).toEqual(['session=; Max-Age=0; Path=/']);
  const other = await app.request('http://rf.example/auth/logout', {
    method: 'POST',
    headers: { host: 'rf.example', origin: 'https://evil.example' },
  });
  expect(other.status).toBe(403);
  expect(other.headers.getSetCookie()).toEqual([]);
});

test('with a session in a cookie, no write may come from another site', async () => {
  const { app } = setup();
  for (const headers of [
    { 'sec-fetch-site': 'cross-site' },
    { origin: 'https://evil.example', host: 'rf.example' },
  ]) {
    const res = await app.request('http://rf.example/api/anything', {
      method: 'POST',
      headers: { cookie: 'session=abc', 'content-type': 'application/json', ...headers },
      body: '{}',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'cross_site' });
  }
});

test('reads from another site are not refused by this rule', async () => {
  const { app } = setup();
  const res = await app.request('/api/me', {
    headers: { cookie: 'session=abc', 'sec-fetch-site': 'cross-site' },
  });
  expect(res.status).toBe(200);
});

test('with no sign-in of its own there are no /auth routes', async () => {
  const app = createApp(compose(loadConfig(DEMO)));
  expect((await app.request('/auth/login')).status).toBe(404);
});
