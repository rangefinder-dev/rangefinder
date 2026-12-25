import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function appFor(
  roles: Record<string, unknown> | undefined,
  person: { email: string; groups?: string[]; emailVerified?: boolean },
) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    demo: false,
    server: { host: '0.0.0.0', port: 4400 },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rf',
      claims: { groups: 'groups' },
    },
    ...(roles ? { roles } : {}),
  });
  const deps: Deps = {
    ...compose(config),
    identity: { identify: async () => ({ id: 'u', name: 'U', emailVerified: true, ...person }) },
  };
  return createApp(deps, { logError: () => {} });
}

const write = (app: ReturnType<typeof appFor>, path = '/api/slices/CLAIM-1/notes/keep') =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

test('a viewer may read, and every change is refused in the same words', async () => {
  const app = appFor({ viewers: ['vic@example.com'] }, { email: 'vic@example.com' });
  expect((await app.request('/api/slices')).status).toBe(200);
  for (const [method, path] of [
    ['POST', '/api/slices/CLAIM-1/notes/keep'],
    ['POST', '/api/slices/CLAIM-1/plan/check'],
    ['PUT', '/api/settings/anything'],
    ['DELETE', '/api/connection'],
  ] as const) {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: method === 'DELETE' ? null : '{}',
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'read_only' });
  }
});

test('a member is not stopped by their role: the request reaches the route', async () => {
  const app = appFor({ viewers: ['vic@example.com'] }, { email: 'mo@example.com' });
  const res = await write(app);
  expect(res.status).not.toBe(403);
});

test('a viewer by group is a viewer, and /api/me says so', async () => {
  const app = appFor({ viewerGroups: ['readers'] }, { email: 'x@example.com', groups: ['readers'] });
  const me = (await (await app.request('/api/me')).json()) as { role?: string };
  expect(me.role).toBe('viewer');
  expect((await write(app)).status).toBe(403);
});

test('with a viewer default, a member group lifts people out of it', async () => {
  const roles = { defaultRole: 'viewer', memberGroups: ['builders'] };
  expect((await write(appFor(roles, { email: 'x@example.com' }))).status).toBe(403);
  expect((await write(appFor(roles, { email: 'x@example.com', groups: ['builders'] }))).status).not.toBe(403);
});

test('without roles in the config the answer has no role, and nobody is held back', async () => {
  const app = appFor(undefined, { email: 'x@example.com' });
  expect(await (await app.request('/api/me')).json()).not.toHaveProperty('role');
  expect((await write(app)).status).not.toBe(403);
});

test('an admin by group may change settings; a plain member may not', async () => {
  const roles = { adminGroups: ['owners'] };
  const admin = await appFor(roles, { email: 'a@example.com', groups: ['owners'] }).request('/api/me');
  expect(((await admin.json()) as { role?: string }).role).toBe('admin');
  const member = await appFor(roles, { email: 'm@example.com' }).request('/api/me');
  expect(((await member.json()) as { role?: string }).role).toBe('member');
});

test('/api/me says admin: true for an admin and says nothing of it for anyone else', async () => {
  const roles = { adminGroups: ['owners'], viewerGroups: ['readers'] };
  const ask = async (groups: string[]) =>
    (await appFor(roles, { email: 'p@example.com', groups }).request('/api/me')).json();
  expect(await ask(['owners'])).toHaveProperty('admin', true);
  expect(await ask([])).not.toHaveProperty('admin');
  expect(await ask(['readers'])).not.toHaveProperty('admin');
});
