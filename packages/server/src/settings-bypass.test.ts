import { composeLive, RangefinderConfigSchema, settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// Tier 2 values the schema might pass but that the file's bounds, or what the value is used for,
// must refuse: an admin's session may not widen what Rangefinder reads.

import type { Store } from '@rangefinder-dev/store';

const ADA = 'ada.admin@example.com';
const JSON_HEADERS = { 'content-type': 'application/json' };

const stored = (store: Store, key: string) => store.settings.all().overrides.find((one) => one.key === key);

function setup() {
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: true, boardSummary: false, operate: true },
    tracker: { kind: 'memory' },
    sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['Acme/web', 'acme/api'] },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    admins: [ADA],
  });
  const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const live = composeLive(config, { GH_TOKEN: 'ghp_x' }, { store, logError: () => {} });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const app = createApp({ ...live.deps(), identity }, { live, logError: () => {} });
  const put = async (key: string, value: unknown) => {
    const res = await app.request(`/api/settings/${key}`, {
      method: 'PUT',
      headers: { ...JSON_HEADERS, 'x-test-email': ADA },
      body: JSON.stringify({ value }),
    });
    return { status: res.status, body: (await res.json()) as { error?: string } };
  };
  return { live, store, put };
}

test.each([
  ['an owner the file does not list', ['acme/api', 'other/thing']],
  ['an owner that only starts like a listed one', ['acme-evil/web']],
  ['an owner that only ends like a listed one', ['evil-acme/web']],
  ['a name that climbs out of the repo', ['acme/..']],
  ['a name with a further segment', ['acme/web/extra']],
  ['a name with a space or a newline', ['acme/we b']],
  ['a name with a newline', ['acme/web\nother/thing']],
  ['an owner written with a look-alike letter', ['acmе/web']],
  ['no repo at all', []],
  ['the same repo twice in other letter case', ['acme/web', 'ACME/WEB']],
  ['a plain string in place of a list', 'acme/web'],
  ['a list holding what is not a name', ['acme/web', 5, null, { a: 1 }]],
  ['more than 500 repos', Array.from({ length: 501 }, (_, n) => `acme/r${n}`)],
])('sourceControl.repos refuses %s, and nothing is kept', async (_, value) => {
  const { put, store, live } = setup();
  const done = await put('sourceControl.repos', value);
  expect(done.status).toBe(400);
  expect(stored(store, 'sourceControl.repos')).toBeUndefined();
  expect(
    live.deps().config.sourceControl.kind === 'github' && live.deps().config.sourceControl.repos,
  ).toEqual(['Acme/web', 'acme/api']);
});

test('sourceControl.repos accepts more repos of the listed owners, in any letter case of the owner', async () => {
  const { put, live } = setup();
  expect((await put('sourceControl.repos', ['ACME/new', 'acme/api'])).status).toBe(200);
  const config = live.deps().config.sourceControl;
  expect(config.kind === 'github' && config.repos).toEqual(['ACME/new', 'acme/api']);
});

test('a stored repo outside the file’s owners, put in the store by another route, is not used', async () => {
  const { store, live } = setup();
  store.settings.set('sourceControl.repos', ['acme/api', 'other/thing'], {
    name: 'x',
    email: 'x@example.com',
  });
  const config = live.deps().config.sourceControl;
  expect(config.kind === 'github' && config.repos).toEqual(['Acme/web', 'acme/api']);
});

test.each([
  ['a branch that climbs out', ['../../etc']],
  ['a branch that is an option for git', ['--upload-pack=x']],
  ['a branch with a newline', ['main\nother']],
  ['a branch with a space', ['my branch']],
  ['a branch with two dots', ['a..b']],
  ['a branch with a question mark or a colon', ['a?b', 'a:b']],
  ['a branch that is very long', ['a'.repeat(201)]],
  ['no branch', []],
  ['eleven branches', Array.from({ length: 11 }, (_, n) => `b${n}`)],
  ['an empty name', ['']],
  ['a plain string', 'main'],
])('operate.mainLine refuses %s', async (_, value) => {
  const { put, store } = setup();
  expect((await put('operate.mainLine', value)).status).toBe(400);
  expect(stored(store, 'operate.mainLine')).toBeUndefined();
});

test('operate.mainLine takes ordinary branch names, including ones with a slash', async () => {
  const { put, live } = setup();
  expect((await put('operate.mainLine', ['main', 'release/2026.1', 'v1_x+y'])).status).toBe(200);
  expect(live.deps().config.operate?.mainLine).toEqual(['main', 'release/2026.1', 'v1_x+y']);
});
