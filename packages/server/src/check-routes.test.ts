import {
  ConfigError,
  composeLive,
  type RangefinderConfig,
  RangefinderConfigSchema,
} from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { checkSectionNames } from './check.js';

const SECRET = 'https://hooks.example/T0/hook-s3cret-value-7f3a9c';
const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const config = (over: Record<string, unknown> = {}): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: proxy,
    admins: ['ada.admin@example.com'],
    ...over,
  });

// biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived; each test says what it expects of it
type Body = any;

function harness(
  over: Record<string, unknown> = {},
  check: Parameters<typeof createApp>[1] = {},
  env: Record<string, string> = {},
) {
  const file = config(over);
  const live = composeLive(file, env, { store: null });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const app = createApp({ ...live.deps(), identity }, { live, logError: () => undefined, ...check });
  return async (
    email: string | null,
    path: string,
  ): Promise<{ status: number; body: Body; text: string }> => {
    const res = await app.request(path, { headers: email ? { 'x-test-email': email } : {} });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) };
  };
}

const ADMIN = 'ada.admin@example.com';

test('every check route is for admins only', async () => {
  const get = harness();
  for (const path of [
    '/api/check',
    '/api/check/sections',
    '/api/check/section/config',
    '/api/check/symptoms',
  ]) {
    expect((await get('someone.else@example.com', path)).status, path).toBe(403);
    expect((await get(null, path)).status, path).toBe(401);
  }
});

test('the sections follow the config, and each can be run on its own', async () => {
  const get = harness();
  const listed = await get(ADMIN, '/api/check/sections');
  expect(listed.status).toBe(200);
  const names = listed.body.sections.map((s: { name: string }) => s.name);
  expect(names).toEqual(checkSectionNames(config()));
  expect(names).not.toContain('release');
  for (const one of listed.body.sections) expect(one.title).toBeTruthy();

  const one = await get(ADMIN, '/api/check/section/tracker');
  expect(one.status).toBe(200);
  expect(one.body.section.name).toBe('tracker');
  expect(one.body.section.title).toBe('Tracker');
  expect(Array.isArray(one.body.section.problems)).toBe(true);
});

test('a section the config does not have is not found', async () => {
  const get = harness();
  expect((await get(ADMIN, '/api/check/section/release')).status).toBe(404);
  expect((await get(ADMIN, '/api/check/section/nonsense')).status).toBe(404);
});

test('the whole check gives every section, each problem with its fix', async () => {
  const get = harness();
  const all = await get(ADMIN, '/api/check');
  expect(all.status).toBe(200);
  expect(all.body.sections.map((s: { name: string }) => s.name)).toEqual(checkSectionNames(config()));
  for (const s of all.body.sections) {
    for (const p of s.problems) {
      expect(p.message).toBeTruthy();
      expect(p.fix).toBeTruthy();
    }
  }
});

test('one section that is slow does not hold up another', async () => {
  const get = harness(
    {},
    {
      check: {
        parts: (parts) => ({
          ...parts,
          tracker: () => new Promise(() => undefined) as never,
        }),
        sectionTimeoutMs: 50,
      },
    },
  );
  const [slow, other] = await Promise.all([
    get(ADMIN, '/api/check/section/tracker'),
    get(ADMIN, '/api/check/section/identity'),
  ]);
  expect(other.body.section.name).toBe('identity');
  expect(slow.status).toBe(200);
});

test('a secret the config names never appears in a result', async () => {
  const get = harness(
    { notifier: { kind: 'webhook', urlEnv: 'HOOK_URL' } },
    {
      check: {
        env: { HOOK_URL: SECRET },
        parts: (parts) => ({
          ...parts,
          notifier: () => {
            throw new ConfigError(`The address ${SECRET} was refused`);
          },
        }),
      },
    },
    { HOOK_URL: SECRET },
  );
  const one = await get(ADMIN, '/api/check/section/notifier');
  expect(one.body.section.problems.length).toBeGreaterThan(0);
  expect(one.text).not.toContain(SECRET);
  expect(one.text).toContain('[removed]');
  expect((await get(ADMIN, '/api/check')).text).not.toContain(SECRET);
});

test('the agent is never sent a prompt from the app', async () => {
  let ran = false;
  const get = harness(
    { agent: { kind: 'command', command: ['echo'] } },
    {
      check: {
        parts: (parts) => ({
          ...parts,
          agent: () => {
            ran = true;
            return { run: async () => ({ text: 'ready' }) } as never;
          },
        }),
      },
    },
  );
  const one = await get(ADMIN, '/api/check/section/agent');
  expect(one.status).toBe(200);
  expect(one.text).toContain('Not tested');
  expect(ran).toBe(true); // built to describe it, but never run
});

test('the symptoms are listed, and empty when the board is off', async () => {
  const get = harness();
  const got = await get(ADMIN, '/api/check/symptoms');
  expect(got.status).toBe(200);
  expect(got.body.symptoms.rows.length).toBeGreaterThan(0);
  expect(got.body.symptoms.note).toBeTruthy();

  const off = harness({ modules: { plan: false, review: false, boardSummary: false } });
  const none = await off(ADMIN, '/api/check/symptoms');
  expect(none.body).toEqual({ symptoms: null, warnings: [] });
});
