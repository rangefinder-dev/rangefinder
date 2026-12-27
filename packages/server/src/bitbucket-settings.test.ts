import { sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import {
  composeLive,
  type Live,
  type RangefinderConfig,
  RangefinderConfigSchema,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import {
  BASE,
  type FakeBitbucketOptions,
  fakeBitbucket,
  TOKEN,
} from '../../adapter-bitbucket/src/test-support/fake-bitbucket.js';
import { createApp } from './app.js';

/**
 * The Settings page's help for a deployment on Bitbucket Cloud, through the real routes, against the
 * stand-in for Bitbucket (its API shapes were written from memory and are not checked against a real one).
 */

const ADA = 'ada.admin@example.com';
const BOB = 'bob@example.com';

function seed() {
  const s = sampleSourceControl();
  const first = s.repos[0];
  if (!first) throw new Error('no sample');
  s.repos.push({ ...structuredClone(first), repo: 'insurer/new-service', defaultBranch: 'develop' });
  s.repos.push({ ...structuredClone(first), repo: 'other-space/secret' });
  return s;
}

function harness(
  fake: FakeBitbucketOptions = {},
  repos = ['insurer/claims-service', 'insurer/ios-app'],
  over: Record<string, unknown> = {},
) {
  const bitbucket = fakeBitbucket(seed(), fake);
  const file: RangefinderConfig = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    sourceControl: { kind: 'bitbucket', baseUrl: BASE, tokenEnv: 'BB_TOKEN', repos },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    admins: [ADA],
    ...over,
  });
  const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const live: Live = composeLive(
    file,
    { BB_TOKEN: TOKEN },
    { store, outbound: { fetch: bitbucket.fetch, wrapAgent: (agent) => agent } },
  );
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const app = createApp({ ...live.deps(), identity }, { live, logError: () => {} });
  const call = async (who: string | null, path: string, init: RequestInit = {}) => {
    const headers = new Headers({ 'content-type': 'application/json', ...(init.headers ?? {}) });
    if (who) headers.set('x-test-email', who);
    const res = await app.request(path, { ...init, headers });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {}
    // biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived
    return { status: res.status, body: body as any, text };
  };
  return {
    bitbucket,
    live,
    get: (who: string | null, path: string) => call(who, path),
    put: (who: string, path: string, value: unknown) =>
      call(who, path, { method: 'PUT', body: JSON.stringify({ value }) }),
  };
}

test('the settings say which code host this is and what it can help with', async () => {
  const got = await harness().get(BOB, '/api/settings');
  expect(got.body.sourceControl).toEqual({
    label: 'Bitbucket',
    repos: true,
    mainLine: true,
    admins: true,
    drift: true,
  });
});

test('the repos suggestion is for an admin, lists the workspaces the file names and no other, and only reads', async () => {
  const h = harness();
  expect((await h.get(BOB, '/api/settings/suggest/repos')).status).toBe(403);
  expect((await h.get(null, '/api/settings/suggest/repos')).status).toBe(401);
  const got = await h.get(ADA, '/api/settings/suggest/repos');
  expect(got.status).toBe(200);
  expect(got.body.cut).toBe(false);
  expect(got.body.repos).toContain('insurer/new-service');
  expect(got.body.repos.some((one: string) => one.startsWith('other-space/'))).toBe(false);
  expect(h.bitbucket.calls.every((call) => call.method === 'GET')).toBe(true);
  expect(h.bitbucket.forbidden).toEqual([]);
  expect(got.text).not.toContain(TOKEN);
});

test('hostile rows from Bitbucket are refused, and a failure says nothing of the token or the address', async () => {
  const h = harness({
    extraListed: [{ full_name: 'insurer/../../etc' }, { full_name: 'intruder/x' }, { full_name: 'a/b/c' }, 7],
  });
  const got = await h.get(ADA, '/api/settings/suggest/repos');
  expect(got.status).toBe(200);
  expect(got.body.repos.every((one: string) => /^insurer\/[^/]+$/.test(one) && !one.includes('..'))).toBe(
    true,
  );
  h.bitbucket.failNext(500);
  const failed = await h.get(ADA, '/api/settings/suggest/repos');
  expect(failed.status).toBeGreaterThanOrEqual(400);
  expect(failed.text).not.toContain(TOKEN);
  expect(failed.text).not.toContain('bitbucket.example');
});

test('the main line suggestion uses each listed repository’s main branch', async () => {
  const h = harness({}, ['insurer/claims-service', 'insurer/new-service']);
  expect((await h.get(BOB, '/api/settings/suggest/main-line')).status).toBe(403);
  const got = await h.get(ADA, '/api/settings/suggest/main-line');
  expect(got.status).toBe(200);
  expect(got.body.branches).toEqual(['develop', 'main']);
  expect(got.body.repos).toContainEqual({ repo: 'insurer/new-service', branch: 'develop' });
});

test('who could be an admin: workspace administrators by nickname and name, and it says an email is not there', async () => {
  const h = harness({
    members: {
      insurer: [
        { nickname: 'boss', displayName: 'Bo Boss', permission: 'owner' },
        { nickname: 'dev', displayName: 'Dee Developer', permission: 'collaborator' },
      ],
    },
  });
  expect((await h.get(BOB, '/api/settings/suggest/admins')).status).toBe(403);
  const got = await h.get(ADA, '/api/settings/suggest/admins');
  expect(got.status).toBe(200);
  expect(got.body.sourceLabel).toBe('Bitbucket');
  expect(got.body.owners).toEqual([
    {
      org: 'insurer',
      logins: ['boss'],
      people: [{ login: 'boss', name: 'Bo Boss', role: 'administrator' }],
      what: 'workspace administrators',
    },
  ]);
  expect(got.body.notes.join(' ')).toContain('not email addresses');
  // Reading who runs the place changes nobody's role.
  expect(h.live.file.admins).toEqual([ADA]);
});

test('the drift check names a renamed, moved and missing repository, and a main branch that is not the main line', async () => {
  const h = harness(
    {
      renamed: { 'insurer/ios-app': 'insurer/new-service' },
      redirected: ['insurer/shifted'],
    },
    ['insurer/claims-service', 'insurer/ios-app', 'insurer/shifted', 'insurer/lost'],
    { operate: { mainLine: ['trunk'] } },
  );
  expect((await h.get(BOB, '/api/settings/drift')).status).toBe(403);
  const got = await h.get(ADA, '/api/settings/drift');
  expect(got.status).toBe(200);
  const said = got.body.items.map((one: { message: string }) => one.message).join('\n');
  expect(said).toContain('"insurer/ios-app" was renamed or moved to "insurer/new-service"');
  expect(said).toContain('"insurer/shifted" was renamed or moved');
  expect(said).toContain('"insurer/lost" was not found');
  expect(said).not.toContain('archived');
  expect(got.body.items).toContainEqual({
    area: 'operate.mainLine',
    message: 'No listed repo has "trunk" as its default branch.',
  });
  expect(got.body.compared.join(' ')).toContain('Bitbucket repositories');
  expect(h.bitbucket.calls.every((call) => call.method === 'GET')).toBe(true);
});

test('the repositories are a setting for Bitbucket: workspace/repository and listed workspaces only, saved and then in use', async () => {
  const h = harness();
  const ok = await h.put(ADA, '/api/settings/sourceControl.repos', [
    'insurer/claims-service',
    'insurer/new-service',
  ]);
  expect(ok.status).toBe(200);
  expect(h.live.deps().sourceControl?.listRepos?.()).toEqual([
    'insurer/claims-service',
    'insurer/new-service',
  ]);
  expect((await h.put(ADA, '/api/settings/sourceControl.repos', ['intruder/x'])).status).toBe(400);
  expect((await h.put(ADA, '/api/settings/sourceControl.repos', ['insurer/../x'])).status).toBe(400);
  // GitLab's nested paths are not Bitbucket's.
  expect((await h.put(ADA, '/api/settings/sourceControl.repos', ['insurer/a/b'])).status).toBe(400);
  expect((await h.put(BOB, '/api/settings/sourceControl.repos', ['insurer/ok'])).status).toBe(403);
  const read = (await h.get(BOB, '/api/settings')).body.settings.find(
    (one: { key: string }) => one.key === 'sourceControl.repos',
  );
  expect(read).toMatchObject({ label: 'Bitbucket repositories', applies: true });
});
