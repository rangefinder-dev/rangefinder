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
  type FakeGitLabOptions,
  fakeGitLab,
  TOKEN,
} from '../../adapter-gitlab/src/test-support/fake-gitlab.js';
import { createApp } from './app.js';

/**
 * The Settings page's help for a deployment on GitLab, through the real routes, against the
 * stand-in for GitLab (its API shapes were written from memory and are not checked against a real one).
 */

const ADA = 'ada.admin@example.com';
const BOB = 'bob@example.com';

function seed() {
  const s = sampleSourceControl();
  const first = s.repos[0];
  if (!first) throw new Error('no sample');
  s.repos.push({ ...structuredClone(first), repo: 'insurer/mobile/ios-app', defaultBranch: 'develop' });
  s.repos.push({ ...structuredClone(first), repo: 'other-group/secret' });
  return s;
}

function harness(
  fake: FakeGitLabOptions = {},
  repos = ['insurer/claims-service', 'insurer/ios-app'],
  over: Record<string, unknown> = {},
) {
  const gitlab = fakeGitLab(seed(), fake);
  const file: RangefinderConfig = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    sourceControl: { kind: 'gitlab', baseUrl: BASE, tokenEnv: 'GL_TOKEN', repos },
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
    { GL_TOKEN: TOKEN },
    { store, outbound: { fetch: gitlab.fetch, wrapAgent: (agent) => agent } },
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
    gitlab,
    live,
    get: (who: string | null, path: string) => call(who, path),
    put: (who: string, path: string, value: unknown) =>
      call(who, path, { method: 'PUT', body: JSON.stringify({ value }) }),
  };
}

test('the settings say which code host this is and what it can help with', async () => {
  const got = await harness().get(BOB, '/api/settings');
  expect(got.body.sourceControl).toEqual({
    label: 'GitLab',
    repos: true,
    mainLine: true,
    admins: true,
    drift: true,
  });
  const memory = harness({}, undefined, { sourceControl: { kind: 'memory' } });
  expect((await memory.get(BOB, '/api/settings')).body.sourceControl).toEqual({
    label: null,
    repos: false,
    mainLine: false,
    admins: false,
    drift: false,
  });
});

test('the repos suggestion is for an admin, lists the groups the file names and no other, and only reads', async () => {
  const h = harness({ archived: ['insurer/ios-app'] });
  expect((await h.get(BOB, '/api/settings/suggest/repos')).status).toBe(403);
  expect((await h.get(null, '/api/settings/suggest/repos')).status).toBe(401);
  const got = await h.get(ADA, '/api/settings/suggest/repos');
  expect(got.status).toBe(200);
  expect(got.body.cut).toBe(false);
  expect(got.body.repos).toContain('insurer/mobile/ios-app');
  expect(got.body.repos).not.toContain('insurer/ios-app');
  expect(got.body.repos.some((one: string) => one.startsWith('other-group/'))).toBe(false);
  expect(h.gitlab.calls.every((call) => call.method === 'GET')).toBe(true);
  expect(h.gitlab.forbidden).toEqual([]);
  expect(got.text).not.toContain(TOKEN);
});

test('hostile rows from GitLab are refused, and a failure says nothing of the token or the address', async () => {
  const h = harness({
    extraListed: [{ path_with_namespace: 'insurer/../../etc' }, { path_with_namespace: 'intruder/x' }, 7],
  });
  const got = await h.get(ADA, '/api/settings/suggest/repos');
  expect(got.status).toBe(200);
  expect(got.body.repos.every((one: string) => one.startsWith('insurer/') && !one.includes('..'))).toBe(true);
  h.gitlab.failNext(500);
  const failed = await h.get(ADA, '/api/settings/suggest/repos');
  expect(failed.status).toBeGreaterThanOrEqual(400);
  expect(failed.text).not.toContain(TOKEN);
  expect(failed.text).not.toContain('gitlab.example');
});

test('the main line suggestion uses each listed project’s default branch', async () => {
  const h = harness({}, ['insurer/claims-service', 'insurer/mobile/ios-app']);
  expect((await h.get(BOB, '/api/settings/suggest/main-line')).status).toBe(403);
  const got = await h.get(ADA, '/api/settings/suggest/main-line');
  expect(got.status).toBe(200);
  expect(got.body.branches).toEqual(['develop', 'main']);
  expect(got.body.repos).toContainEqual({ repo: 'insurer/mobile/ios-app', branch: 'develop' });
});

test('who could be an admin: group owners and maintainers by username and name, and it says an email is not there', async () => {
  const h = harness({
    members: {
      insurer: [
        { username: 'boss', name: 'Bo Boss', accessLevel: 50 },
        { username: 'maint', name: 'Mo Maintainer', accessLevel: 40 },
        { username: 'dev', name: 'Dee Developer', accessLevel: 30 },
      ],
    },
  });
  expect((await h.get(BOB, '/api/settings/suggest/admins')).status).toBe(403);
  const got = await h.get(ADA, '/api/settings/suggest/admins');
  expect(got.status).toBe(200);
  expect(got.body.sourceLabel).toBe('GitLab');
  expect(got.body.owners).toEqual([
    {
      org: 'insurer',
      logins: ['boss', 'maint'],
      people: [
        { login: 'boss', name: 'Bo Boss', role: 'owner' },
        { login: 'maint', name: 'Mo Maintainer', role: 'maintainer' },
      ],
      what: 'owners and maintainers',
    },
  ]);
  expect(got.body.notes.join(' ')).toContain('not email addresses');
  // Reading who runs the place changes nobody's role.
  expect(h.live.file.admins).toEqual([ADA]);
});

test('the drift check names an archived, renamed, moved and missing project, and a default branch that is not the main line', async () => {
  const h = harness(
    {
      archived: ['insurer/claims-service'],
      renamed: { 'insurer/ios-app': 'insurer/mobile/ios-app' },
      redirected: ['insurer/shifted'],
    },
    ['insurer/claims-service', 'insurer/ios-app', 'insurer/shifted', 'insurer/lost'],
    { operate: { mainLine: ['trunk'] } },
  );
  expect((await h.get(BOB, '/api/settings/drift')).status).toBe(403);
  const got = await h.get(ADA, '/api/settings/drift');
  expect(got.status).toBe(200);
  const said = got.body.items.map((one: { message: string }) => one.message).join('\n');
  expect(said).toContain('"insurer/claims-service" is archived');
  expect(said).toContain('"insurer/ios-app" was renamed or moved to "insurer/mobile/ios-app"');
  expect(said).toContain('"insurer/shifted" was renamed or moved');
  expect(said).toContain('"insurer/lost" was not found');
  expect(got.body.items).toContainEqual({
    area: 'operate.mainLine',
    message: 'No listed repo has "trunk" as its default branch.',
  });
  expect(got.body.compared.join(' ')).toContain('GitLab projects');
  expect(h.gitlab.calls.every((call) => call.method === 'GET')).toBe(true);
});

test('the drift check with nothing wrong finds nothing, and a main line that matches is not reported', async () => {
  const h = harness({}, ['insurer/claims-service'], { operate: { mainLine: ['main'] } });
  const got = await h.get(ADA, '/api/settings/drift');
  expect(got.body.items).toEqual([]);
  expect(got.body.compared.length).toBe(2);
});

test('a source control that cannot help gets a plain refusal from each suggestion, not an error', async () => {
  const h = harness({}, undefined, { sourceControl: { kind: 'memory' } });
  for (const path of ['repos', 'main-line']) {
    const got = await h.get(ADA, `/api/settings/suggest/${path}`);
    expect(got).toMatchObject({ status: 409, body: { error: 'setting_not_applicable' } });
  }
  const admins = await h.get(ADA, '/api/settings/suggest/admins');
  expect(admins.status).toBe(200);
  expect(admins.body.owners).toEqual([]);
  expect((await h.get(ADA, '/api/settings/drift')).body.notes.join(' ')).toContain(
    'Nothing could be compared',
  );
});

test('the projects are a setting for GitLab: subgroups and listed groups only, saved and then in use', async () => {
  const h = harness();
  const ok = await h.put(ADA, '/api/settings/sourceControl.repos', [
    'insurer/claims-service',
    'insurer/mobile/ios-app',
  ]);
  expect(ok.status).toBe(200);
  expect(h.live.deps().sourceControl?.listRepos?.()).toEqual([
    'insurer/claims-service',
    'insurer/mobile/ios-app',
  ]);
  const other = await h.put(ADA, '/api/settings/sourceControl.repos', ['intruder/x']);
  expect(other.status).toBe(400);
  const climbing = await h.put(ADA, '/api/settings/sourceControl.repos', ['insurer/../x']);
  expect(climbing.status).toBe(400);
  expect((await h.put(BOB, '/api/settings/sourceControl.repos', ['insurer/ok'])).status).toBe(403);
  const read = (await h.get(BOB, '/api/settings')).body.settings.find(
    (one: { key: string }) => one.key === 'sourceControl.repos',
  );
  expect(read).toMatchObject({ label: 'GitLab projects', applies: true });
});
