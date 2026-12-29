import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  composeLive,
  FilePlatformAuditLog,
  type Live,
  PlatformAdmin,
  PlatformTenantRegistry,
  type RangefinderConfig,
  RangefinderConfigSchema,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { MeResponseSchema } from '@rangefinder-dev/core';
import { newKey, openMemoryStore, openPlatformStore, readKey, type Store } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { type OnboardingResponse, onboardingFor } from './onboarding.js';

const ADA = 'ada.admin@example.com';
const BOB = 'bob@example.com';
const JSON_HEADERS = { 'content-type': 'application/json' };
const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const jiraTracker = {
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { 'To Do': 'ready', 'In Progress': 'in-build' },
};
const memoryStore = (): Store => openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });

const config = (over: Record<string, unknown> = {}): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: false },
    tracker: { kind: 'none' },
    identity: proxy,
    admins: [ADA],
    ...over,
  });

/** An app whose signed-in person is whoever the x-test-email header names: what an identity proxy does. */
function harness(
  file: RangefinderConfig,
  store: Store | null = memoryStore(),
  env: Record<string, string> = {},
) {
  const live = composeLive(file, env, { store, logError: () => {} });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const app = createApp({ ...live.deps(), identity }, { live, logError: () => {} });
  const as =
    (email: string | null) =>
    async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (email) headers.set('x-test-email', email);
      const res = await app.request(path, { ...init, headers });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null, text };
    };
  return { live, store, ada: as(ADA), bob: as(BOB), nobody: as(null) };
}

const step = (answer: OnboardingResponse, id: string) => {
  const found = answer.steps.find((one) => one.id === id);
  if (!found) throw new Error(`no step ${id}`);
  return found;
};

test('only an admin can read the checklist, and nobody signed in reads nothing', async () => {
  const h = harness(config());
  expect((await h.nobody('/api/onboarding')).status).toBe(401);
  expect((await h.bob('/api/onboarding')).status).toBe(403);
  expect((await h.ada('/api/onboarding')).status).toBe(200);
});

test('a new deployment with nothing connected lists every step, with what is not done and what must come first', async () => {
  const h = harness(config());
  const { body } = await h.ada('/api/onboarding');
  const answer = body as OnboardingResponse;
  expect(answer.steps.map((one) => one.id)).toEqual([
    'jira',
    'github',
    'confluence',
    'status-map',
    'platform-stories',
    'admins',
    'identity',
    'drift',
    'setup-check',
  ]);
  expect(step(answer, 'jira')).toMatchObject({ state: 'todo', where: 'file', optional: false });
  expect(step(answer, 'github').state).toBe('todo');
  expect(step(answer, 'confluence')).toMatchObject({ state: 'todo', optional: true });
  // These need Jira (or GitHub) first, and say so.
  expect(step(answer, 'status-map')).toMatchObject({ state: 'blocked', note: 'Connect Jira first.' });
  expect(step(answer, 'drift').state).toBe('blocked');
  expect(step(answer, 'setup-check').state).toBe('run');
  // One admin and a real sign-in: a second admin is still to do; the sign-in is in place.
  expect(step(answer, 'admins').state).toBe('todo');
  expect(step(answer, 'identity')).toMatchObject({ state: 'done', note: 'Sign-in is by trusted-proxy.' });
  expect(answer).toMatchObject({ dismissed: false, canDismiss: true, done: 1, total: 5 });
  // Each step points at a page in the app.
  for (const one of answer.steps) expect(one.link.to).toMatch(/^\/(check|settings)/);
});

test('with Bitbucket for the code, the code step is done and says Bitbucket, and links to the Setup check', async () => {
  const h = harness(
    config({
      tracker: jiraTracker,
      sourceControl: { kind: 'bitbucket', tokenEnv: 'BB_TOKEN', repos: ['example/web'] },
    }),
    memoryStore(),
    { JIRA_EMAIL: 'a@example.com', JIRA_TOKEN: 'x', BB_TOKEN: 'x' },
  );
  const answer = (await h.ada('/api/onboarding')).body as OnboardingResponse;
  expect(step(answer, 'github')).toMatchObject({
    state: 'done',
    title: 'Connect Bitbucket',
    note: 'Bitbucket is connected.',
    link: { to: '/check' },
  });
});

test('with Azure Repos for the code, the code step is done and says Azure Repos, and links to the Setup check', async () => {
  const h = harness(
    config({
      tracker: jiraTracker,
      sourceControl: {
        kind: 'azure-repos',
        baseUrl: 'https://dev.azure.com/example-organisation',
        tokenEnv: 'AZ_TOKEN',
        repos: ['example/web'],
      },
    }),
    memoryStore(),
    { JIRA_EMAIL: 'a@example.com', JIRA_TOKEN: 'x', AZ_TOKEN: 'x' },
  );
  const answer = (await h.ada('/api/onboarding')).body as OnboardingResponse;
  expect(step(answer, 'github')).toMatchObject({
    state: 'done',
    title: 'Connect Azure Repos',
    note: 'Azure Repos is connected.',
    link: { to: '/check' },
  });
});

test('with GitLab for the code, the code step is done and says GitLab, and links to the Setup check', async () => {
  const h = harness(
    config({
      tracker: jiraTracker,
      sourceControl: { kind: 'gitlab', tokenEnv: 'GL_TOKEN', repos: ['example/group/web'] },
    }),
    memoryStore(),
    { JIRA_EMAIL: 'a@example.com', JIRA_TOKEN: 'x', GL_TOKEN: 'x' },
  );
  const answer = (await h.ada('/api/onboarding')).body as OnboardingResponse;
  expect(step(answer, 'github')).toMatchObject({
    state: 'done',
    title: 'Connect GitLab',
    note: 'GitLab is connected.',
    link: { to: '/check' },
  });
});

test('with Jira, GitHub, Confluence and two admins set, the steps read as done, from the settings now in use', async () => {
  const h = harness(
    config({
      tracker: jiraTracker,
      sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['example/web'] },
      documents: {
        kind: 'confluence',
        baseUrl: 'https://example.atlassian.net',
        emailEnv: 'CONF_EMAIL',
        tokenEnv: 'CONF_TOKEN',
        allowedSpaces: ['DOCS'],
      },
      admins: [ADA, 'second.admin@example.com'],
    }),
    memoryStore(),
    {
      JIRA_EMAIL: 'a@example.com',
      JIRA_TOKEN: 'x',
      GH_TOKEN: 'x',
      CONF_EMAIL: 'a@example.com',
      CONF_TOKEN: 'x',
    },
  );
  const answer = (await h.ada('/api/onboarding')).body as OnboardingResponse;
  for (const id of ['jira', 'github', 'confluence', 'status-map', 'admins', 'identity']) {
    expect(step(answer, id).state, id).toBe('done');
  }
  expect(step(answer, 'status-map').note).toBe('2 Jira statuses are placed in a stage.');
  expect(step(answer, 'platform-stories')).toMatchObject({ state: 'todo', optional: true });
  expect(step(answer, 'drift').state).toBe('run');
  expect(answer).toMatchObject({ done: 5, total: 5 });
});

test('a status map saved in the app counts: the list reads the settings in use, not the file alone', () => {
  const store = memoryStore();
  const h = harness(config({ tracker: jiraTracker }), store, {
    JIRA_EMAIL: 'a@example.com',
    JIRA_TOKEN: 'x',
  });
  store.settings.set(
    'tracker.statusMap',
    { A: 'ready', B: 'ready', C: 'in-build' },
    { name: 'Ada', email: ADA },
  );
  const answer = onboardingFor(h.live, { id: ADA, name: 'Ada', email: ADA, emailVerified: true });
  expect(step(answer, 'status-map').note).toBe('3 Jira statuses are placed in a stage.');
});

test('putting the list away is the one setting, saved as any setting is, and the list reads it back', async () => {
  const h = harness(config());
  const me = async () => MeResponseSchema.parse((await h.ada('/api/me')).body);
  expect((await me()).onboarding).toBe(true);
  const put = await h.ada('/api/settings/onboarding.dismissed', {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ value: true }),
  });
  expect(put.status).toBe(200);
  expect(((await h.ada('/api/onboarding')).body as OnboardingResponse).dismissed).toBe(true);
  expect((await me()).onboarding).toBeUndefined();
  // Still readable, and it can be offered again.
  expect((await h.ada('/api/onboarding')).status).toBe(200);
  const back = await h.ada('/api/settings/onboarding.dismissed', { method: 'DELETE', headers: JSON_HEADERS });
  expect(back.status).toBe(200);
  expect((await me()).onboarding).toBe(true);
  // Only an admin can put it away.
  const refused = await h.bob('/api/settings/onboarding.dismissed', {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ value: true }),
  });
  expect(refused.status).toBe(403);
});

test('reading the checklist writes nothing: the store holds no change afterwards', async () => {
  const h = harness(config());
  await h.ada('/api/onboarding');
  await h.ada('/api/onboarding');
  expect(h.store?.audit.list(10) ?? []).toEqual([]);
});

test('it is offered only to an admin, only where it can be put away, and never in a demo', async () => {
  const bob = harness(config());
  expect(MeResponseSchema.parse((await bob.bob('/api/me')).body).onboarding).toBeUndefined();
  // A single-tenant deployment with no store reads the list, but is not nagged with it.
  const noStore = harness(config(), null);
  const answer = (await noStore.ada('/api/onboarding')).body as OnboardingResponse;
  expect(answer.canDismiss).toBe(false);
  expect(MeResponseSchema.parse((await noStore.ada('/api/me')).body).onboarding).toBeUndefined();
});

test('a single-tenant deployment with local sign-in reads the list too: the one local person is the admin', async () => {
  const h = harness(
    config({
      identity: { kind: 'local', user: { id: 'u', name: 'Me', email: 'me@example.com' } },
      admins: [],
    }),
  );
  const local = h.live.file.identity.kind === 'local' ? h.live.file.identity.user : null;
  if (!local) throw new Error('not local');
  const answer = onboardingFor(h.live, local);
  expect(step(answer, 'identity')).toMatchObject({ state: 'todo' });
  expect(step(answer, 'admins')).toMatchObject({ state: 'done' });
});

test('a tenant the platform admin made with no settings of its own starts, and its first admin reads the checklist', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-onboarding-'));
  const platformStore = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  try {
    const registry = new PlatformTenantRegistry({
      store: platformStore,
      env: {},
      reservedHosts: ['platform.rf.example'],
    });
    const admin = new PlatformAdmin({
      store: platformStore,
      registry,
      audit: new FilePlatformAuditLog(join(dir, 'platform-audit.jsonl')),
      tenantsDir: join(dir, 'tenants'),
      adminHost: 'platform.rf.example',
      env: {},
      platformKeyEnv: 'RF_PLATFORM_KEY',
    });
    await admin.create(
      { name: 'Pat', email: 'pat@platform.example' },
      { id: 'newco', hosts: ['newco.rf.example'], admins: [ADA], identity: proxy },
    );
    const tenant = await registry.get('newco');
    if (!tenant) throw new Error('no tenant');
    // Built as a request builds it: its own store and data key, and nothing connected.
    const live: Live = composeLive(tenant.config, tenant.env, { tenant: tenant.id, logError: () => {} });
    try {
      const identity = {
        identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
          const email = headers['x-test-email'];
          return email ? { id: email, name: email, email, emailVerified: true } : null;
        },
      };
      const app = createApp({ ...live.deps(), identity }, { live, logError: () => {} });
      const get = async (path: string) => {
        const res = await app.request(path, { headers: { 'x-test-email': ADA } });
        return { status: res.status, body: await res.json() };
      };
      const me = await get('/api/me');
      expect(me.status).toBe(200);
      expect(MeResponseSchema.parse(me.body)).toMatchObject({ admin: true, onboarding: true });
      const list = await get('/api/onboarding');
      expect(list.status).toBe(200);
      expect(step(list.body as OnboardingResponse, 'jira').state).toBe('todo');
      expect((list.body as OnboardingResponse).canDismiss).toBe(true);
      // Every page that works with nothing connected answers with data and not an error.
      expect((await get('/api/slices')).status).toBe(200);
      expect((await get('/api/settings')).status).toBe(200);
      expect((await get('/api/check/sections')).status).toBe(200);
    } finally {
      live.close();
    }
  } finally {
    platformStore.close();
  }
});

test('on a shared server the steps that are the file elsewhere are done in the app, under Connections, with no word of a file', () => {
  const h = harness(config());
  const user = { id: ADA, name: ADA, email: ADA, emailVerified: true };
  const alone = onboardingFor(h.live, user);
  const shared = onboardingFor(h.live, user, { tenantSettings: true });
  expect(alone.steps.filter((one) => one.where === 'file').map((one) => one.id)).toEqual([
    'jira',
    'github',
    'confluence',
    'platform-stories',
    'admins',
    'identity',
  ]);
  expect(shared.steps.filter((one) => one.where === 'file')).toEqual([]);
  for (const id of ['jira', 'github', 'confluence', 'platform-stories', 'admins', 'identity']) {
    expect(step(shared, id)).toMatchObject({
      where: 'app',
      link: { to: '/settings/connections', label: 'Open Connections' },
    });
    expect(step(shared, id).note).not.toMatch(/config file/);
  }
  expect(step(shared, 'jira').note).toBe('Jira is not connected yet. Change it under Settings, Connections.');
  // What is already the app's, and the checks, are as they were.
  expect(step(shared, 'status-map').link.to).toBe('/settings#setting-tracker-statusMap');
  expect(step(shared, 'setup-check').where).toBe('check');
  expect(shared.done).toBe(alone.done);
  expect(shared.total).toBe(alone.total);
});

test('with Azure Boards for the work, the tracker step is done and says Azure Boards, the states are counted, and stories are said to be Jira only', async () => {
  const h = harness(
    config({
      tracker: {
        kind: 'azure-boards',
        baseUrl: 'https://dev.azure.com/example-org',
        project: 'Claims',
        tokenEnv: 'AZ_TOKEN',
      },
    }),
    memoryStore(),
    { AZ_TOKEN: 'x' },
  );
  const answer = (await h.ada('/api/onboarding')).body as OnboardingResponse;
  expect(step(answer, 'jira')).toMatchObject({
    state: 'done',
    title: 'Connect Azure Boards',
    note: 'Azure Boards is connected.',
  });
  expect(step(answer, 'status-map')).toMatchObject({
    state: 'done',
    title: 'Say which Azure Boards state is which stage',
    note: '9 Azure Boards states are placed in a stage.',
  });
  expect(step(answer, 'platform-stories').note).toBe('Only a Jira tracker groups stories.');
});

test('with Jira Server for the work, the tracker step is done and says Jira Server, the statuses are counted, and stories are said to be Jira only', async () => {
  const h = harness(
    config({
      tracker: {
        kind: 'jira-server',
        baseUrl: 'https://jira.example.com',
        projectKey: 'CLAIM',
        tokenEnv: 'JS_TOKEN',
      },
    }),
    memoryStore(),
    { JS_TOKEN: 'x' },
  );
  const answer = (await h.ada('/api/onboarding')).body as OnboardingResponse;
  expect(step(answer, 'jira')).toMatchObject({
    state: 'done',
    title: 'Connect Jira Server',
    note: 'Jira Server is connected.',
  });
  expect(step(answer, 'status-map')).toMatchObject({
    state: 'done',
    title: 'Say which Jira Server status is which stage',
    note: '9 Jira Server statuses are placed in a stage.',
  });
  expect(step(answer, 'platform-stories').note).toBe('Only a Jira tracker groups stories.');
});
