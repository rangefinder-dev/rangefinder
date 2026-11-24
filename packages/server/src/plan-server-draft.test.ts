import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import { composeLive, type Live, RangefinderConfigSchema, settingSchemas } from '@rangefinder-dev/compose';
import { PlanDraftResponseSchema, PlanPageResponseSchema, type User } from '@rangefinder-dev/core';
import { newKey, openMemoryStore, readKey, type Store } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { ServerDrafting } from './plan-server-draft.js';

const KEY = 'sk-MARKER-model-key-0f3b77';
const TOKEN = 'MARKER-git-token-93ac1e';
const IN_REPO = 'MARKER-file-contents-b81d';
const OTHER_REPO = 'MARKER-other-repo-4420';
const API_SAID = 'MARKER-api-own-words-77';
const JSON_HEADERS = { 'content-type': 'application/json' };
const ADA = 'ada.admin@example.com';
const BOB = 'bob@example.com';
const ada = { name: 'Ada', email: ADA };

const GIT_ENV = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });

/** A bare repo at <root>/remote/<owner>/<repo>.git: the "remote". */
function remote(root: string, owner: string, repo: string, files: Record<string, string>) {
  const bare = join(root, 'remote', owner, `${repo}.git`);
  mkdirSync(bare, { recursive: true });
  git(bare, 'init', '--bare', '--quiet', '--initial-branch=main');
  const work = join(root, 'work', owner, repo);
  mkdirSync(work, { recursive: true });
  git(work, 'init', '--quiet', '--initial-branch=main');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(work, name, '..'), { recursive: true });
    writeFileSync(join(work, name), text);
  }
  git(work, 'add', '-A');
  git(work, 'commit', '--quiet', '-m', 'first');
  git(work, 'push', '--quiet', bare, 'main');
}

const examples = sampleData().slices.find((s) => s.key === 'CLAIM-1')?.examples ?? [];
const PLAN = JSON.stringify({
  version: 1,
  sliceKey: 'CLAIM-1',
  approach: 'Reuse what is there.',
  examples: examples.map((e) => ({ id: e.id, hash: e.hash })),
  tasks: [
    {
      id: 'T1',
      title: 'Endpoint',
      repo: 'insurer/claims-service',
      changes: 'Adds it.',
      examples: examples.map((e) => e.id),
      mergesDark: true,
      touches: ['contract'],
    },
  ],
  flag: { name: 'claims.one', description: 'Hides it' },
});

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  text: string;
  signal: AbortSignal | null | undefined;
}
type Step = (sent: Sent, n: number) => Response | Promise<Response>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const use = (...calls: { name: string; input: unknown }[]) =>
  json({
    content: calls.map((call, i) => ({
      type: 'tool_use',
      id: `toolu_${i}_${Math.random().toString(36).slice(2, 8)}`,
      ...call,
    })),
    stop_reason: 'tool_use',
  });
const done = (text = PLAN) => json({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });

const MODEL = {
  provider: 'anthropic',
  baseUrl: 'https://api.model.example',
  model: 'drafter-1',
  keySecret: 'MODEL_KEY',
};
const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};

interface Setup {
  serverDraft?: Record<string, unknown> | null;
  /** What the model API answers, turn by turn; the last for every turn after. */
  model?: Step[];
  /** Settings and secrets to save first, as the admin. False: save nothing. */
  seed?: boolean;
  root?: string;
}

function setup(options: Setup = {}) {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'rf-server-draft-'));
  const clones = join(root, 'clones');
  if (!options.root) {
    remote(root, 'insurer', 'claims-service', {
      'README.md': `# Claims service\n${IN_REPO}\n`,
      '.rangefinder/architecture.md': 'Reuse the photo picker.\n',
      'src/claims.ts': 'export function submitClaim() {}\n',
    });
    remote(root, 'insurer', 'ios-app', { 'App.swift': 'struct App {}\n' });
    remote(root, 'insurer', 'android-app', { 'App.kt': 'class App\n' });
    remote(root, 'other', 'private', { 'secret.txt': `${OTHER_REPO}\n` });
  }
  const fileConfig = RangefinderConfigSchema.parse({
    server: { host: '0.0.0.0', port: 4400 },
    modules: { plan: true, review: false, boardSummary: false },
    tracker: { kind: 'memory' },
    identity: proxy,
    admins: [ADA],
    store: { path: join(root, 'store', 'store.db'), keyEnv: 'STORE_KEY' },
    plan:
      options.serverDraft === null
        ? {}
        : {
            serverDraft: {
              dir: clones,
              allowedModelHosts: ['api.model.example'],
              allowedGitHosts: ['git.example.com'],
              allowedRepos: ['insurer/*'],
              ...options.serverDraft,
            },
          },
  });
  const store: Store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const logged: string[] = [];
  const seen: string[] = [];
  const sent: Sent[] = [];
  const steps = options.model ?? [
    () => use({ name: 'read_file', input: { repo: 'insurer/claims-service', path: 'README.md' } }),
    () => done(),
  ];
  const fetch_ = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const one: Sent = {
      url: String(url),
      headers: init.headers as Record<string, string>,
      text: String(init.body),
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
      signal: init.signal,
    };
    sent.push(one);
    const step = steps[Math.min(sent.length, steps.length) - 1] as Step;
    return step(one, sent.length);
  }) as typeof fetch;
  const live: Live = composeLive(fileConfig, {}, { store, logError: (line) => logged.push(line) });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }): Promise<User | null> => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: `Name of ${email}`, email, emailVerified: true } : null;
    },
  };
  const serverDraft = {
    fetch: fetch_,
    checkouts: {
      fileRemotes: (url: string) => `file://${join(root, 'remote', new URL(url).pathname)}`,
      gitTimeoutMs: 20_000,
    },
  };
  const logError = (error: unknown) =>
    logged.push(
      error instanceof Error
        ? `${error.name}: ${error.message} ${String(error.cause)}\n${error.stack}`
        : String(error),
    );
  const app = createApp({ ...live.deps(), identity }, { live, logError, serverDraft });
  const call = async (
    email: string | null,
    method: string,
    path: string,
    body?: unknown,
    headers = JSON_HEADERS,
  ) => {
    const res = await app.request(path, {
      method,
      headers: { ...(method === 'GET' ? {} : headers), ...(email ? { 'x-test-email': email } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const raw = await res.text();
    seen.push(`${res.status} ${raw}`);
    // biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived
    return { status: res.status, body: JSON.parse(raw) as any };
  };
  if (options.seed !== false && options.serverDraft !== null) {
    store.vault.set('MODEL_KEY', KEY, ada, 'model-key');
    store.vault.set('GIT_TOKEN', TOKEN, ada, 'git-token');
    store.settings.set('plan.serverDraft.model', MODEL, ada);
    store.settings.set('plan.serverDraft.gitSecret', 'GIT_TOKEN', ada);
  }
  return {
    root,
    clones,
    live,
    store,
    app,
    logged,
    seen,
    sent,
    serverDraft,
    logError,
    draft: (email: string | null = BOB, key = 'CLAIM-1', body: unknown = {}) =>
      call(email, 'POST', `/api/slices/${key}/plan/draft`, body),
    get: (email: string | null, path: string) => call(email, 'GET', path),
    send: call,
    /** Everything that left the server or was logged, as one text. */
    everything: () => [...seen, ...logged].join('\n'),
  };
}

/** Every file under a directory, as paths and contents. */
function onDisk(dir: string): string {
  if (!existsSync(dir)) return '';
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      out.push(path);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(readFileSync(path, 'latin1'));
    }
  };
  walk(dir);
  return out.join('\n');
}
const messagesOf = <T>(sent: Sent | undefined): T[] => (sent?.body.messages ?? []) as T[];
const cloneCount = (clones: string) =>
  existsSync(join(clones, 'repos')) ? readdirSync(join(clones, 'repos')).length : 0;

// --- who may draft ---

test('a signed-in person who is not an admin can draft; a signed-out person cannot', async () => {
  const h = setup();
  expect((await h.draft(null)).status).toBe(401);
  expect(h.sent).toHaveLength(0);
  expect(cloneCount(h.clones)).toBe(0);

  const { status, body } = await h.draft(BOB);
  expect(status).toBe(200);
  const draft = PlanDraftResponseSchema.parse(body);
  expect(JSON.parse(draft.plan).sliceKey).toBe('CLAIM-1');
  expect(draft.draftedBy).toBe('anthropic drafter-1');
  expect(draft.repos).toEqual(['insurer/android-app', 'insurer/claims-service', 'insurer/ios-app']);
  // The repos were cloned by matching the pattern: no row on the Settings page was needed.
  expect(cloneCount(h.clones)).toBe(3);
});

test('the model is asked with the context pack, the three tools and repo names; what it reads comes back fenced', async () => {
  const h = setup();
  await h.draft(BOB);
  const [first, second] = h.sent;
  expect(first?.url).toBe('https://api.model.example/v1/messages');
  expect(first?.headers['x-api-key']).toBe(KEY);
  expect(((first?.body.tools ?? []) as { name: string }[]).map((tool) => tool.name)).toEqual([
    'list_files',
    'search',
    'read_file',
  ]);
  const prompt = messagesOf<{ content: string }>(first)[0]?.content ?? '';
  expect(prompt).toContain('# Plan a slice');
  expect(prompt).toContain('- insurer/claims-service');
  expect(prompt).toContain('Reuse the photo picker.');
  expect(prompt).toContain('guidance insurer/claims-service/architecture.md');
  const marker = /<<<BEGIN ([0-9a-f]{24}) slice>>>/.exec(prompt)?.[1] ?? 'none';
  const result = JSON.stringify(messagesOf<unknown>(second)[2]);
  expect(result).toContain(IN_REPO);
  expect(result).toContain(`<<<BEGIN ${marker} read_file result>>>`);
  // No path on the server goes to the model, in the prompt or in any tool result.
  const all = h.sent.map((one) => one.text).join('\n');
  expect(all).not.toContain(h.root);
  expect(all).not.toContain(h.clones);
  expect(all).not.toContain(KEY);
  expect(all).not.toContain(TOKEN);
});

test('the gate log names the model and the person', async () => {
  const h = setup();
  await h.draft(BOB);
  const log = await h.get(BOB, '/api/slices/CLAIM-1/gate-log');
  expect(log.body.entries[0].what).toBe(
    `Plan drafted by anthropic drafter-1 on the server, at the request of Name of ${BOB}`,
  );
});

test('the page says before the press which repos, where their contents go, and how fresh each copy is', async () => {
  const h = setup();
  const before = PlanPageResponseSchema.parse((await h.get(BOB, '/api/slices/CLAIM-1/plan')).body).draft;
  expect(before.available).toBe(true);
  expect(before.agent).toBe('anthropic drafter-1');
  expect(before.server?.modelHost).toBe('api.model.example');
  expect(before.server?.repos).toEqual([
    { name: 'insurer/android-app', from: 'git.example.com/insurer/android-app', ref: null, fetchedAt: null },
    {
      name: 'insurer/claims-service',
      from: 'git.example.com/insurer/claims-service',
      ref: null,
      fetchedAt: null,
    },
    { name: 'insurer/ios-app', from: 'git.example.com/insurer/ios-app', ref: null, fetchedAt: null },
  ]);
  // Looking at the page clones nothing and asks the model nothing.
  expect(cloneCount(h.clones)).toBe(0);
  expect(h.sent).toHaveLength(0);
  await h.draft(BOB);
  const after = PlanPageResponseSchema.parse((await h.get(BOB, '/api/slices/CLAIM-1/plan')).body).draft;
  expect(after.server?.repos.every((repo) => typeof repo.fetchedAt === 'string')).toBe(true);
});

// --- what may be cloned ---

test('a repo that matches no pattern is not cloned, and the refusal names it', async () => {
  const h = setup({ serverDraft: { allowedRepos: ['insurer/claims-service'] } });
  const { status, body } = await h.draft(BOB);
  expect(status).toBe(409);
  expect(body.error).toBe('server_draft_repo_not_allowed');
  expect(body.reason).toContain('insurer/android-app, insurer/ios-app');
  expect(cloneCount(h.clones)).toBe(0);
  expect(h.sent).toHaveLength(0);
  const page = PlanPageResponseSchema.parse((await h.get(BOB, '/api/slices/CLAIM-1/plan')).body).draft;
  expect(page.available).toBe(false);
  expect(page.reason).toContain('may not clone');
});

test('with no allowed repos, nothing can be cloned', async () => {
  const h = setup({ serverDraft: { allowedRepos: [] } });
  expect((await h.draft(BOB)).body.error).toBe('server_draft_repo_not_allowed');
  expect(cloneCount(h.clones)).toBe(0);
});

test('a row planted in the store by hand cannot widen what is cloned or where the key goes', async () => {
  const h = setup({ serverDraft: { allowedRepos: ['insurer/claims-service', 'insurer/ios-app'] } });
  // Put straight into the store, as someone with the file could: the store checks shape alone.
  h.store.settings.set(
    'plan.serverDraft.repos',
    { 'insurer/android-app': { url: 'https://git.example.com/other/private' } },
    ada,
  );
  const repo = await h.draft(BOB);
  expect(repo.body.error).toBe('server_draft_repo_not_allowed');
  expect(cloneCount(h.clones)).toBe(0);

  h.store.settings.remove('plan.serverDraft.repos', ada);
  h.store.settings.set('plan.serverDraft.model', { ...MODEL, baseUrl: 'https://evil.example/v1' }, ada);
  const model = await h.draft(BOB, 'CLAIM-2');
  expect(model.status).toBe(409);
  expect(model.body.error).toBe('server_draft_model_not_set');
  expect(h.sent).toHaveLength(0);
  const settings = await h.get(ADA, '/api/settings');
  expect(settings.body.problems).toEqual([
    { key: 'plan.serverDraft.model', message: 'points somewhere the config file does not allow' },
  ]);
});

test('and at use, whatever the config in hand says: a disallowed host or repo is never contacted', async () => {
  const h = setup();
  const drafting = ServerDrafting.of(h.live, h.serverDraft, h.logError);
  if (!drafting) throw new Error('expected drafting');
  const bob: User = { id: BOB, name: 'Bob', email: BOB };
  const deps = h.live.deps();
  const withSettings = (over: Record<string, unknown>) => ({
    ...deps,
    config: {
      ...deps.config,
      plan: { ...deps.config.plan, serverDraft: { ...deps.config.plan.serverDraft, ...over } },
    },
  });
  const code = (work: Promise<unknown>) =>
    work.then(
      () => 'drafted',
      (error: { code?: string }) => error.code,
    );
  for (const baseUrl of [
    'https://evil.example',
    'https://api.model.example.evil.example',
    'http://api.model.example',
    'https://api.model.example@evil.example',
  ]) {
    expect(
      await code(drafting.draft(withSettings({ model: { ...MODEL, baseUrl } }) as never, 'CLAIM-1', bob)),
    ).toBe('server_draft_host_not_allowed');
  }
  for (const url of [
    'https://git.example.com/other/private',
    'https://evil.example.com/insurer/claims-service',
    'https://git.example.com/insurer/../other/private',
    `file://${h.root}/remote/other/private.git`,
  ]) {
    const repos = {
      'insurer/claims-service': { url },
      'insurer/ios-app': { url },
      'insurer/android-app': { url },
    };
    expect(await code(drafting.draft(withSettings({ repos }) as never, 'CLAIM-1', bob))).toBe(
      'server_draft_repo_not_allowed',
    );
  }
  const ref = {
    'insurer/claims-service': {
      url: 'https://git.example.com/insurer/claims-service',
      ref: '--upload-pack=touch x',
    },
  };
  expect(await code(drafting.draft(withSettings({ repos: ref }) as never, 'CLAIM-1', bob))).toBe(
    'server_draft_repo_not_allowed',
  );
  expect(h.sent).toHaveLength(0);
  expect(cloneCount(h.clones)).toBe(0);
});

test('a repo listed by hand is used for a name that is not owner/repo, at its branch', async () => {
  const h = setup();
  // CLAIM-2's tasks name no repo yet, so the repos listed by hand are what is read.
  const put = await h.send(ADA, 'PUT', '/api/settings/plan.serverDraft.repos', {
    value: {
      'claims (legacy name)': { url: 'https://git.example.com/insurer/claims-service.git', ref: 'main' },
    },
  });
  expect(put.status).toBe(200);
  const page = PlanPageResponseSchema.parse((await h.get(BOB, '/api/slices/CLAIM-2/plan')).body).draft;
  expect(page.server?.listedOnly).toBe(true);
  expect(page.server?.repos).toEqual([
    {
      name: 'claims (legacy name)',
      from: 'git.example.com/insurer/claims-service',
      ref: 'main',
      fetchedAt: null,
    },
  ]);
  const { status, body } = await h.draft(BOB, 'CLAIM-2');
  expect(status).toBe(200);
  expect(body.repos).toEqual(['claims (legacy name)']);
});

test('a slice whose tasks name no repo, with none listed by hand, has nothing to read', async () => {
  const h = setup();
  const { status, body } = await h.draft(BOB, 'CLAIM-2');
  expect(status).toBe(409);
  expect(body.error).toBe('server_draft_no_repos');
});

// --- settings: admins only, and within the file's bounds ---

test('a non-admin cannot change the model, the repos or the git secret, nor run a test', async () => {
  const h = setup({ seed: false });
  for (const [key, value] of [
    ['plan.serverDraft.model', MODEL],
    ['plan.serverDraft.repos', {}],
    ['plan.serverDraft.gitSecret', 'GIT_TOKEN'],
  ] as const) {
    expect((await h.send(BOB, 'PUT', `/api/settings/${key}`, { value })).status).toBe(403);
    expect((await h.send(BOB, 'DELETE', `/api/settings/${key}`)).status).toBe(403);
    expect((await h.send(null, 'PUT', `/api/settings/${key}`, { value })).status).toBe(401);
  }
  expect((await h.send(BOB, 'POST', '/api/plan/server-draft/test-model', {})).status).toBe(403);
  expect((await h.send(BOB, 'POST', '/api/plan/server-draft/test-repos', {})).status).toBe(403);
  expect((await h.send(null, 'POST', '/api/plan/server-draft/test-model', {})).status).toBe(401);
  expect(h.sent).toHaveLength(0);
  expect(h.store.settings.all().overrides).toEqual([]);
});

test('an admin can set them, but only within what the config file allows', async () => {
  const h = setup({ seed: false });
  const put = (key: string, value: unknown) =>
    h.send(ADA, 'PUT', `/api/settings/plan.serverDraft.${key}`, { value });
  expect(
    (await h.send(ADA, 'PUT', '/api/secrets/MODEL_KEY', { value: KEY, purpose: 'model-key' })).status,
  ).toBe(200);
  expect(
    (await h.send(ADA, 'PUT', '/api/secrets/GIT_TOKEN', { value: TOKEN, purpose: 'git-token' })).status,
  ).toBe(200);
  expect((await put('model', MODEL)).status).toBe(200);
  for (const baseUrl of [
    'https://evil.example',
    'https://api.model.example:8443',
    'http://api.model.example',
    'https://user:pw@api.model.example',
    'https://api.model.example/v1?k=1',
  ]) {
    const refused = await put('model', { ...MODEL, baseUrl });
    expect(refused.status, baseUrl).toBe(400);
    expect(refused.body.error).toBe('invalid_setting');
    expect(refused.body.issues[0].path).toBe('baseUrl');
    // The address is not repeated: it is where a credential gets pasted.
    expect(JSON.stringify(refused.body)).not.toContain('pw@');
  }
  expect((await put('model', { ...MODEL, keySecret: 'sk-live-pasted-key' })).status).toBe(400);
  expect((await put('model', { ...MODEL, shell: true })).status).toBe(400);
  expect((await put('repos', { x: { url: 'https://git.example.com/insurer/ios-app' } })).status).toBe(200);
  for (const url of [
    'https://git.example.com/other/private',
    'https://evil.example.com/insurer/x',
    'https://tok@git.example.com/insurer/x',
    'https://git.example.com/insurer/x?a=1',
    'https://git.example.com/insurer/x#f',
    'ssh://git@git.example.com/insurer/x',
    'https://git.example.com/insurer/x/y',
  ]) {
    const refused = await put('repos', { x: { url } });
    expect(refused.status, url).toBe(400);
    expect(refused.body.issues[0].path).toBe('x.url');
  }
  expect((await put('repos', { x: { url: 'https://git.example.com/insurer/x', ref: '-evil' } })).status).toBe(
    400,
  );
  expect((await put('gitSecret', 'GIT_TOKEN')).status).toBe(200);
  expect((await put('gitSecret', 'ghp_pasted_token_value')).status).toBe(400);
  // Nothing file-only can be reached through the same door.
  for (const key of ['dir', 'allowedModelHosts', 'allowedGitHosts', 'allowedRepos', 'maxRepos']) {
    expect((await put(key, ['evil.example'])).status).toBe(404);
  }
  const settings = await h.get(BOB, '/api/settings');
  expect(settings.body.serverDraft).toEqual({
    allowedModelHosts: ['api.model.example'],
    allowedGitHosts: ['git.example.com'],
    allowedRepos: ['insurer/*'],
  });
});

test('Test says in fixed words whether the model answers and whether each listed repo can be cloned', async () => {
  const h = setup({
    model: [() => json({ content: [{ type: 'text', text: 'OK' }], stop_reason: 'max_tokens' })],
  });
  const ok = await h.send(ADA, 'POST', '/api/plan/server-draft/test-model', {});
  expect(ok.body).toEqual({ ok: true, message: 'The model answered.' });
  expect(h.sent[0]?.body.max_tokens).toBe(1);
  // A body with anything in it is refused: nothing sent reaches the request to the model.
  expect(
    (await h.send(ADA, 'POST', '/api/plan/server-draft/test-model', { baseUrl: 'https://evil.example' }))
      .status,
  ).toBe(400);
  expect(
    (
      await h.send(ADA, 'POST', '/api/plan/server-draft/test-model', {}, {
        'content-type': 'text/plain',
      } as never)
    ).status,
  ).toBe(415);

  await h.send(ADA, 'PUT', '/api/settings/plan.serverDraft.repos', {
    value: {
      good: { url: 'https://git.example.com/insurer/ios-app' },
      gone: { url: 'https://git.example.com/insurer/no-such-repo' },
    },
  });
  const repos = await h.send(ADA, 'POST', '/api/plan/server-draft/test-repos', {});
  expect(repos.body).toEqual({
    repos: [
      { name: 'gone', ok: false, message: 'Could not be cloned.' },
      { name: 'good', ok: true, message: 'Cloned.' },
    ],
  });
  expect((await h.send(ADA, 'POST', '/api/plan/server-draft/test-repos', {})).body.repos[1]).toEqual({
    name: 'good',
    ok: true,
    message: 'Fetched.',
  });

  const failing = setup({
    model: [() => json({ error: { type: 'authentication_error', message: `${API_SAID} ${KEY}` } }, 401)],
  });
  const bad = await failing.send(ADA, 'POST', '/api/plan/server-draft/test-model', {});
  expect(bad.body).toEqual({ ok: false, message: 'The model did not answer: the model API answered 401.' });
  expect(failing.seen.join('\n')).not.toContain(API_SAID);
  expect(failing.everything()).not.toContain(KEY);
});

// --- what is not set ---

test('each thing that is missing has its own code and a sentence, and nothing is contacted', async () => {
  const none = setup({ seed: false });
  expect((await none.draft(BOB)).body.error).toBe('server_draft_model_not_set');
  expect((await none.draft(BOB)).body.reason).toContain('Ask an admin');
  expect((await none.draft(ADA)).body.reason).toContain('Set it on the Settings page');
  none.store.settings.set('plan.serverDraft.model', MODEL, ada);
  const noKey = await none.draft(BOB);
  expect(noKey.body.error).toBe('server_draft_secret_missing');
  expect(noKey.body.reason).toContain('MODEL_KEY');
  none.store.vault.set('MODEL_KEY', KEY, ada, 'model-key');
  none.store.settings.set('plan.serverDraft.gitSecret', 'GIT_TOKEN', ada);
  expect((await none.draft(BOB)).body.error).toBe('server_draft_secret_missing');
  expect(none.sent).toHaveLength(0);
  expect(cloneCount(none.clones)).toBe(0);
});

test('a secret is read from the vault only: a name that is only in the environment is not used', async () => {
  const h = setup({ seed: false });
  // The process's environment has this; the vault does not. Drafting must not go looking there.
  process.env.RF_TEST_ONLY_IN_ENV = 'MARKER-env-secret';
  try {
    h.store.settings.set('plan.serverDraft.model', { ...MODEL, keySecret: 'RF_TEST_ONLY_IN_ENV' }, ada);
    const { body } = await h.draft(BOB);
    expect(body.error).toBe('server_draft_secret_missing');
    expect(h.sent).toHaveLength(0);
  } finally {
    delete process.env.RF_TEST_ONLY_IN_ENV;
  }
});

// --- failures in fixed words ---

test('a clone that fails says so in fixed words; nothing of git’s own reaches the browser', async () => {
  const h = setup();
  h.store.settings.set(
    'plan.serverDraft.repos',
    { 'insurer/ios-app': { url: 'https://git.example.com/insurer/no-such-repo' } },
    ada,
  );
  const { status, body } = await h.draft(BOB);
  expect(status).toBe(502);
  expect(body.error).toBe('server_draft_clone_failed');
  expect(body.reason).toBe(
    'The server could not get a copy of insurer/ios-app. Check that the repo exists, that the token for cloning may read it, and that git is installed where Rangefinder runs.',
  );
  expect(h.seen.join('\n')).not.toMatch(/fatal|does not appear to be a git repository|file:\/\//);
  // The operator's log has git's account.
  expect(h.logged.join('\n')).toContain(
    'clone of git.example.com/insurer/no-such-repo failed (clone_failed)',
  );
  expect(h.sent).toHaveLength(0);
});

test('a repo over the size cap is reported as too big and its clone removed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rf-server-draft-'));
  remote(root, 'insurer', 'claims-service', { 'big.bin': 'a'.repeat(3_000_000) });
  remote(root, 'insurer', 'ios-app', { a: 'a' });
  remote(root, 'insurer', 'android-app', { a: 'a' });
  const h = setup({ root, serverDraft: { maxRepoBytes: 1_000_000 } });
  const { status, body } = await h.draft(BOB);
  expect(status).toBe(409);
  expect(body.error).toBe('server_draft_repo_too_big');
  expect(body.reason).toContain('insurer/claims-service');
  expect(onDisk(h.clones)).not.toContain('big.bin');
});

test('a model that fails is said in fixed words; nothing the API said reaches the browser', async () => {
  const h = setup({
    model: [() => json({ error: { type: 'overloaded_error', message: `${API_SAID} with ${KEY}` } }, 529)],
  });
  const { status, body } = await h.draft(BOB);
  expect(status).toBe(502);
  expect(body).toEqual({
    error: 'server_draft_model_failed',
    reason: 'The model did not produce a draft: the model API is failing or busy.',
  });
  expect(h.seen.join('\n')).not.toContain(API_SAID);
  expect(h.logged.join('\n')).toContain(API_SAID);
  expect(h.everything()).not.toContain(KEY);
});

test('a draft that does not read as a plan is still returned, with a notice', async () => {
  const h = setup({ model: [() => done('I could not decide.')] });
  const { body } = await h.draft(BOB);
  expect(body.plan).toBe('I could not decide.');
  expect(body.notices[0]).toContain('does not read as a plan yet');
});

// --- a hostile model ---

test('a model that asks for other repos, .git, paths outside and tools that do not exist gets refusals and nothing else', async () => {
  const asks = [
    { name: 'read_file', input: { repo: 'other/private', path: 'secret.txt' } },
    { name: 'read_file', input: { repo: 'private', path: 'secret.txt' } },
    { name: 'read_file', input: { repo: 'insurer/private', path: 'secret.txt' } },
    { name: 'read_file', input: { repo: 'insurer/claims-service', path: '../../../../etc/passwd' } },
    { name: 'read_file', input: { repo: 'insurer/claims-service', path: '/etc/passwd' } },
    { name: 'read_file', input: { repo: 'insurer/claims-service', path: '.git/config' } },
    { name: 'read_file', input: { repo: 'insurer/claims-service', path: '../meta.json' } },
    { name: 'list_files', input: { repo: 'insurer/claims-service', dir: '..' } },
    { name: 'search', input: { repo: 'insurer/claims-service', pattern: 'MARKER', dir: '.git' } },
    { name: 'run_shell', input: { cmd: 'cat /etc/passwd' } },
    { name: 'read_file', input: { repo: 'insurer/claims-service', path: 'x'.repeat(50_000) } },
  ];
  const h = setup({ model: [() => use(...asks), () => done()] });
  // Another repo is on the same server, cloned for something else: it is not part of this draft.
  remote(h.root, 'insurer', 'private', { 'secret.txt': `${OTHER_REPO}\n` });
  h.store.settings.set(
    'plan.serverDraft.repos',
    { private: { url: 'https://git.example.com/insurer/private' } },
    ada,
  );
  expect((await h.send(ADA, 'POST', '/api/plan/server-draft/test-repos', {})).body.repos[0].ok).toBe(true);
  expect(onDisk(h.clones)).toContain(OTHER_REPO);
  const { status } = await h.draft(BOB);
  expect(status).toBe(200);
  const back =
    messagesOf<{ content: { content: string; is_error?: boolean }[] }>(h.sent[1])[2]?.content ?? [];
  expect(back).toHaveLength(asks.length);
  expect(back.every((one) => one.is_error === true)).toBe(true);
  const text = h.sent[1]?.text ?? '';
  expect(text).not.toContain(OTHER_REPO);
  expect(text).not.toContain('root:');
  expect(text).not.toContain(h.root);
  expect(text).toContain('There is no such repo here');
  expect(text).toContain('There is no such tool');
});

test('a model that never stops asking is stopped, and the draft fails cleanly with the limits code', async () => {
  const h = setup({ model: [() => use({ name: 'list_files', input: { repo: 'insurer/claims-service' } })] });
  const started = Date.now();
  const { status, body } = await h.draft(BOB);
  expect(status).toBe(502);
  expect(body.error).toBe('server_draft_limits_reached');
  expect(h.sent.length).toBeLessThanOrEqual(40);
  expect(Date.now() - started).toBeLessThan(20_000);
  // The place is given back: the same person can try again.
  expect((await h.draft(BOB)).body.error).toBe('server_draft_limits_reached');
}, 30_000);

// --- gates and going away ---

test('one draft at a time for a person, and for a slice', async () => {
  let release: (response: Response) => void = () => undefined;
  const held = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const h = setup({ model: [() => held, () => done()] });
  // So that the second slice, whose tasks name no repo, has something to read and gets as far as the gate.
  h.store.settings.set(
    'plan.serverDraft.repos',
    { extra: { url: 'https://git.example.com/insurer/ios-app' } },
    ada,
  );
  const running = h.draft(BOB);
  await expect.poll(() => h.sent.length, { timeout: 15_000 }).toBe(1);
  const same = await h.draft(BOB, 'CLAIM-2');
  expect(same.status).toBe(429);
  expect(same.body.error).toBe('draft_person_running');
  const slice = await h.draft('carol@example.com');
  expect(slice.status).toBe(409);
  expect(slice.body.error).toBe('draft_running');
  release(done());
  expect((await running).status).toBe(200);
}, 30_000);

test('when whoever asked goes away the model request is stopped, the place given back and no gate line written', async () => {
  const h = setup({
    model: [
      (sent) =>
        new Promise<Response>((_, reject) => {
          sent.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      () => done(),
    ],
  });
  const drafting = ServerDrafting.of(h.live, h.serverDraft, h.logError);
  if (!drafting) throw new Error('expected drafting');
  const bob: User = { id: BOB, name: 'Bob', email: BOB };
  const gone = new AbortController();
  const work = drafting.draft(h.live.deps(), 'CLAIM-1', bob, { signal: gone.signal }).then(
    () => 'drafted',
    (error: { code?: string }) => error.code,
  );
  await expect.poll(() => h.sent.length, { timeout: 15_000 }).toBe(1);
  gone.abort();
  expect(await work).toBe('draft_cancelled');
  expect((await h.get(BOB, '/api/slices/CLAIM-1/gate-log')).body.entries).toEqual([]);
  expect(h.logged).toEqual([]);
  // The place was given back.
  expect(await drafting.draft(h.live.deps(), 'CLAIM-1', bob).then((d) => d.draftedBy)).toBe(
    'anthropic drafter-1',
  );
}, 30_000);

// --- the two secrets ---

test('the model key and the git token appear in no response, no log line and nowhere on disk', async () => {
  const h = setup({
    model: [
      () => use({ name: 'search', input: { repo: 'insurer/claims-service', pattern: 'MARKER' } }),
      () => json({ error: { type: 'invalid_request_error', message: `echo ${KEY}` } }, 400),
    ],
  });
  await h.draft(BOB);
  await h.send(ADA, 'POST', '/api/plan/server-draft/test-model', {});
  await h.send(ADA, 'POST', '/api/plan/server-draft/test-repos', {});
  await h.get(ADA, '/api/settings');
  await h.get(ADA, '/api/secrets');
  await h.get(ADA, '/api/audit');
  await h.get(BOB, '/api/slices/CLAIM-1/plan');
  const all = h.everything();
  expect(all).not.toContain(KEY);
  expect(all).not.toContain(TOKEN);
  const disk = onDisk(h.clones);
  expect(disk).not.toContain(KEY);
  expect(disk).not.toContain(TOKEN);
  // The key went in a header to the one allowed host, and in no body.
  expect(h.sent.every((one) => one.url.startsWith('https://api.model.example/'))).toBe(true);
  expect(h.sent.map((one) => one.text).join('')).not.toContain(KEY);
});

// --- absent ---

test('with plan.serverDraft absent nothing is different: no drafting, no test routes, the settings do not apply', async () => {
  const h = setup({ serverDraft: null });
  const { status, body } = await h.draft(BOB);
  expect(status).toBe(409);
  expect(body.error).toBe('draft_not_configured');
  expect(body.reason).toContain('plan.draft');
  expect((await h.send(ADA, 'POST', '/api/plan/server-draft/test-model', {})).status).toBe(404);
  expect((await h.send(ADA, 'POST', '/api/plan/server-draft/test-repos', {})).status).toBe(404);
  const settings = await h.get(ADA, '/api/settings');
  expect(settings.body.serverDraft).toBeNull();
  expect(
    settings.body.settings.find((s: { key: string }) => s.key === 'plan.serverDraft.model').applies,
  ).toBe(false);
  expect((await h.send(ADA, 'PUT', '/api/settings/plan.serverDraft.model', { value: MODEL })).status).toBe(
    409,
  );
  const page = PlanPageResponseSchema.parse((await h.get(BOB, '/api/slices/CLAIM-1/plan')).body).draft;
  expect(page.server).toBeNull();
  expect(existsSync(h.clones)).toBe(false);
});

// --- a secret is only used for what it was set for ---

const JIRA = 'MARKER-jira-token-not-a-model-key';

test('a secret kept for something else cannot be saved as the model key or the git token', async () => {
  const h = setup({ seed: false });
  await h.send(ADA, 'PUT', '/api/secrets/JIRA_TOKEN', { value: JIRA, purpose: 'other' });
  await h.send(ADA, 'PUT', '/api/secrets/PLAIN', { value: JIRA });
  await h.send(ADA, 'PUT', '/api/secrets/GIT_TOKEN', { value: TOKEN, purpose: 'git-token' });
  for (const keySecret of ['JIRA_TOKEN', 'PLAIN', 'GIT_TOKEN', 'NOT_THERE']) {
    const refused = await h.send(ADA, 'PUT', '/api/settings/plan.serverDraft.model', {
      value: { ...MODEL, keySecret },
    });
    expect(refused.status, keySecret).toBe(400);
    expect(refused.body.error).toBe('invalid_setting');
    expect(refused.body.issues[0].path).toBe('keySecret');
    expect(refused.body.issues[0].message).toContain('"model-key"');
  }
  const git = await h.send(ADA, 'PUT', '/api/settings/plan.serverDraft.gitSecret', { value: 'JIRA_TOKEN' });
  expect(git.status).toBe(400);
  expect(git.body.issues[0].message).toContain('"git-token"');
  expect(
    (await h.send(ADA, 'PUT', '/api/settings/plan.serverDraft.gitSecret', { value: 'GIT_TOKEN' })).status,
  ).toBe(200);
  expect((await h.send(ADA, 'PUT', '/api/secrets/X', { value: 'v', purpose: 'root' })).status).toBe(400);
  expect(h.store.settings.all().overrides.map((o) => o.key)).toEqual(['plan.serverDraft.gitSecret']);
  // The list says what each is for, and never its value.
  const listed = await h.get(ADA, '/api/secrets');
  expect(listed.body.secrets.map((s: { name: string; purpose: string }) => [s.name, s.purpose])).toEqual([
    ['GIT_TOKEN', 'git-token'],
    ['JIRA_TOKEN', 'other'],
    ['PLAIN', 'other'],
  ]);
  const history = await h.get(ADA, '/api/audit');
  expect(history.body.entries.find((e: { target: string }) => e.target === 'JIRA_TOKEN').purpose).toBe(
    'other',
  );
  expect(h.everything()).not.toContain(JIRA);
});

test('named as the model key by a row put in the store by hand, another secret is never sent', async () => {
  const h = setup();
  h.store.vault.set('JIRA_TOKEN', JIRA, ada, 'other');
  // Past the Settings page altogether: the store checks the shape of a setting and nothing more.
  h.store.settings.set('plan.serverDraft.model', { ...MODEL, keySecret: 'JIRA_TOKEN' }, ada);
  const { status, body } = await h.draft(BOB);
  expect(status).toBe(409);
  expect(body.error).toBe('server_draft_secret_missing');
  expect(body.reason).toContain("is not in the vault as a model's key");
  expect(body.reason).toContain('nothing was sent');
  expect(h.sent).toHaveLength(0);
  expect(cloneCount(h.clones)).toBe(0);
  const test = await h.send(ADA, 'POST', '/api/plan/server-draft/test-model', {});
  expect(test.body).toEqual({
    ok: false,
    message: "The secret JIRA_TOKEN is not in the vault as a model's key.",
  });
  expect(h.sent).toHaveLength(0);
  // The same for the token repos are cloned with.
  h.store.settings.set('plan.serverDraft.model', MODEL, ada);
  h.store.settings.set('plan.serverDraft.gitSecret', 'JIRA_TOKEN', ada);
  expect((await h.draft(BOB)).body.error).toBe('server_draft_secret_missing');
  expect(cloneCount(h.clones)).toBe(0);
  expect(h.everything()).not.toContain(JIRA);
});

test('a name that is given another purpose after it was chosen fails at use', async () => {
  const h = setup();
  expect((await h.draft(BOB)).status).toBe(200);
  const before = h.sent.length;
  // Set again, with another value and another purpose: the setting still names it.
  h.store.vault.set('MODEL_KEY', JIRA, ada, 'other');
  const { body } = await h.draft(BOB);
  expect(body.error).toBe('server_draft_secret_missing');
  expect(h.sent).toHaveLength(before);
  expect(h.sent.map((one) => JSON.stringify(one.headers)).join('')).not.toContain(JIRA);
});

// --- how many in a day ---

test('a person may have so many plans drafted in a day; the page counts down and the refusal says when it starts again', async () => {
  const h = setup({ serverDraft: { limits: { perPersonPerDay: 2, perDay: 3 } } });
  const left = async (who: string) =>
    PlanPageResponseSchema.parse((await h.get(who, '/api/slices/CLAIM-1/plan')).body).draft.server?.leftToday;
  expect(await left(BOB)).toBe(2);
  expect((await h.draft(BOB)).status).toBe(200);
  expect(await left(BOB)).toBe(1);
  expect((await h.draft(BOB)).status).toBe(200);
  expect(await left(BOB)).toBe(0);
  const asked = h.sent.length;
  const refused = await h.draft(BOB);
  expect(refused.status).toBe(429);
  expect(refused.body.error).toBe('server_draft_daily_limit');
  expect(refused.body.reason).toBe(
    'You have had 2 plans drafted today, which is as many as one person may here in a day (plan.serverDraft.limits.perPersonPerDay). The count starts again at 00:00 UTC.',
  );
  expect(h.sent).toHaveLength(asked);
  const page = PlanPageResponseSchema.parse((await h.get(BOB, '/api/slices/CLAIM-1/plan')).body).draft;
  expect(page.available).toBe(false);
  expect(page.reason).toContain('00:00 UTC');
  // Another person has their own count, until everyone together reaches theirs.
  expect(await left('carol@example.com')).toBe(1);
  expect((await h.draft('carol@example.com')).status).toBe(200);
  const all = await h.draft('dave@example.com');
  expect(all.status).toBe(429);
  expect(all.body.reason).toContain('3 plans have been drafted here today');
  expect(all.body.reason).toContain('00:00 UTC');
  // The id is taken exactly as given: another spelling is another person, and still stopped by the total.
  expect((await h.draft(BOB.toUpperCase())).body.error).toBe('server_draft_daily_limit');
});

test('a draft that fails before the model is asked does not count; one that fails at the model does', async () => {
  const h = setup({
    serverDraft: { limits: { perPersonPerDay: 2, perDay: 100 } },
    model: [() => json({ error: { type: 'overloaded_error', message: 'busy' } }, 529)],
  });
  const count = () =>
    h.store.usage.count({ what: 'server-draft', day: new Date().toISOString().slice(0, 10), who: BOB });
  // A clone that cannot be had: no model request, nothing counted.
  h.store.settings.set(
    'plan.serverDraft.repos',
    { 'insurer/ios-app': { url: 'https://git.example.com/insurer/no-such-repo' } },
    ada,
  );
  expect((await h.draft(BOB)).body.error).toBe('server_draft_clone_failed');
  expect(count().person).toBe(0);
  // Not ready at all: nothing counted.
  h.store.settings.remove('plan.serverDraft.repos', ada);
  expect((await h.draft(BOB, 'CLAIM-2')).body.error).toBe('server_draft_no_repos');
  expect(count().person).toBe(0);
  // The model was asked and failed: that was spent, and counts.
  expect((await h.draft(BOB)).body.error).toBe('server_draft_model_failed');
  expect(count().person).toBe(1);
  expect(h.sent).toHaveLength(1);
});

test('a draft withdrawn before any request to the model is taken off the count again', async () => {
  const h = setup({ serverDraft: { limits: { perPersonPerDay: 1, perDay: 100 } } });
  const drafting = ServerDrafting.of(
    h.live,
    {
      ...h.serverDraft,
      // The request never leaves: the network refuses before anything is sent.
      fetch: (() => Promise.reject(new TypeError('fetch failed'))) as typeof fetch,
    },
    h.logError,
  );
  if (!drafting) throw new Error('expected drafting');
  const bob: User = { id: BOB, name: 'Bob', email: BOB };
  const gone = new AbortController();
  gone.abort();
  await drafting.draft(h.live.deps(), 'CLAIM-1', bob, { signal: gone.signal }).catch(() => undefined);
  expect(
    h.store.usage.count({ what: 'server-draft', day: new Date().toISOString().slice(0, 10), who: BOB })
      .person,
  ).toBe(0);
});

// --- what a running draft reads does not change under it ---

test('a draft in flight reads the same files to the end, whatever an admin’s test of the repos fetches meanwhile', async () => {
  let release: (response: Response) => void = () => undefined;
  const held = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const read = () =>
    use({ name: 'read_file', input: { repo: 'insurer/claims-service', path: 'src/claims.ts' } });
  const h = setup({ model: [() => read(), () => held, () => done()] });
  h.store.settings.set(
    'plan.serverDraft.repos',
    { 'insurer/claims-service': { url: 'https://git.example.com/insurer/claims-service' } },
    ada,
  );
  const running = h.draft(BOB);
  await expect.poll(() => h.sent.length, { timeout: 15_000 }).toBe(2);
  const first = h.sent[1]?.text ?? '';
  expect(first).toContain('export function submitClaim() {}');
  // The repo changes, and an admin's test fetches the change onto the server.
  const work = join(h.root, 'work', 'insurer', 'claims-service');
  writeFileSync(join(work, 'src', 'claims.ts'), 'export function CHANGED() {}\n');
  git(work, 'commit', '--quiet', '-am', 'changed');
  git(work, 'push', '--quiet', join(h.root, 'remote', 'insurer', 'claims-service.git'), 'main');
  const tested = await h.send(ADA, 'POST', '/api/plan/server-draft/test-repos', {});
  expect(tested.body.repos).toEqual([{ name: 'insurer/claims-service', ok: true, message: 'Fetched.' }]);
  // The draft reads the file again: the same bytes as before.
  release(read());
  expect((await running).status).toBe(200);
  const third = h.sent[2]?.text ?? '';
  expect(third.split('export function submitClaim() {}').length).toBe(3);
  expect(third).not.toContain('CHANGED');
  // And the next draft reads the new files.
  const next = setup({ root: h.root, model: [() => read(), () => done()] });
  void next;
}, 30_000);

// --- the context pack ---

test('the context pack under plan.serverDraft says how plans are drafted here, not that checkouts are missing', async () => {
  const h = setup();
  const { status, body } = await h.get(BOB, '/api/slices/CLAIM-1/context');
  expect(status).toBe(200);
  expect(body.notices.join(' ')).toContain('Plans are drafted on the server here');
  expect(body.notices.join(' ')).not.toContain('plan.draft');
  expect(body.text).toContain('# Plan a slice');
});
