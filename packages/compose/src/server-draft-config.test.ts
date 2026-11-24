import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { StoredOverride } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { assertSafeToServe } from './compose.js';
import { loadConfig, RangefinderConfigSchema, serverDraftPatterns } from './config.js';
import { effectiveConfig, SETTINGS, settingOf, settingsAsConfig } from './settings.js';

const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const serverDraft = (over: Record<string, unknown> = {}) => ({
  dir: '/clones',
  allowedModelHosts: ['api.model.example'],
  allowedGitHosts: ['git.example.com'],
  allowedRepos: ['acme/*'],
  ...over,
});
const raw = (over: Record<string, unknown> = {}, root: Record<string, unknown> = {}) => ({
  modules: { plan: true, review: false, boardSummary: false },
  tracker: { kind: 'memory' },
  identity: proxy,
  server: { host: '0.0.0.0', port: 4400 },
  store: { path: '/data/rangefinder-store.db', keyEnv: 'RANGEFINDER_STORE_KEY' },
  plan: { serverDraft: serverDraft(over) },
  ...root,
});
const problems = (config: unknown): string =>
  (RangefinderConfigSchema.safeParse(config).error?.issues ?? [])
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
const parsed = (over: Record<string, unknown> = {}) => RangefinderConfigSchema.parse(raw(over));

test('plan.serverDraft is allowed with a sign-in proxy on any host: that is what it is for', () => {
  const config = parsed();
  expect(config.plan.serverDraft).toMatchObject({
    dir: '/clones',
    maxRepos: 10,
    maxRepoBytes: 500_000_000,
    timeoutSeconds: 300,
    limits: { perPersonPerDay: 20, perDay: 100 },
    model: null,
    repos: {},
    gitSecret: null,
  });
  expect(serverDraftPatterns(config.plan.serverDraft as never)).toEqual([
    { host: 'git.example.com', owner: 'acme', repo: null },
  ]);
});

test('it needs a store, and cannot be set beside plan.draft', () => {
  expect(problems(raw({}, { store: undefined }))).toContain('plan.serverDraft: needs a store');
  expect(
    problems(raw({}, { plan: { serverDraft: serverDraft(), draft: { checkouts: { a: '/a' } } } })),
  ).toContain('cannot be set together with plan.draft');
});

test('the directory for clones is not the root, not home, and apart from the store', () => {
  expect(problems(raw({ dir: '/' }))).toContain('plan.serverDraft.dir');
  expect(problems(raw({ dir: homedir() }))).toContain(
    'must not be the filesystem root or the home directory',
  );
  expect(problems(raw({ dir: 'clones' }))).toContain('must be an absolute path');
  expect(problems(raw({ dir: '/data' }))).toContain("apart from the store's directory");
  expect(problems(raw({ dir: '/data/clones' }))).toContain("apart from the store's directory");
  expect(problems(raw({ dir: '/data/../data/clones' }))).toContain("apart from the store's directory");
  // The store inside the clones is as bad as the clones beside the store.
  expect(problems(raw({ dir: '/srv' }, { store: { path: '/srv/store/s.db', keyEnv: 'K' } }))).toContain(
    "apart from the store's directory",
  );
  expect(problems(raw({ dir: '/database' }))).toBe('');
});

test('hosts are exact host names: no scheme, port, path, upper case or number address', () => {
  for (const host of [
    'https://api.model.example',
    'api.model.example:443',
    'api.model.example/v1',
    'API.model.example',
    '10.0.0.1',
    'localhost',
    '*.example.com',
    '',
  ]) {
    expect(problems(raw({ allowedModelHosts: [host] })), host).toContain(
      'plan.serverDraft.allowedModelHosts.0',
    );
    expect(problems(raw({ allowedGitHosts: [host], allowedRepos: [] })), host).toContain(
      'plan.serverDraft.allowedGitHosts.0',
    );
  }
  expect(problems(raw({ allowedModelHosts: [] }))).toContain('needs at least one host');
  expect(problems(raw({ allowedModelHosts: undefined }))).toContain('plan.serverDraft.allowedModelHosts');
});

test('allowed repos are patterns, refused by position and never echoed', () => {
  const said = problems(raw({ allowedRepos: ['acme/*', 'acme/app-*', '*/*', 'acme/x.git', 'SECRET%2f/x'] }));
  expect(said).toContain('plan.serverDraft.allowedRepos.1');
  expect(said).toContain('plan.serverDraft.allowedRepos.2');
  expect(said).toContain('plan.serverDraft.allowedRepos.3');
  expect(said).toContain('plan.serverDraft.allowedRepos.4');
  expect(said).not.toContain('allowedRepos.0');
  expect(said).not.toContain('app-');
  expect(said).not.toContain('SECRET');
  // With two hosts, a pattern must say which.
  const two = { allowedGitHosts: ['git.example.com', 'code.example.org'] };
  expect(problems(raw({ ...two, allowedRepos: ['acme/*'] }))).toContain('needs a host in front');
  expect(problems(raw({ ...two, allowedRepos: ['code.example.org/acme/*'] }))).toBe('');
  expect(problems(raw({ allowedRepos: ['evil.example.com/acme/*'] }))).toContain('not in allowedGitHosts');
  // Absent or empty: valid, and nothing can be cloned.
  expect(parsed({ allowedRepos: undefined }).plan.serverDraft?.allowedRepos).toEqual([]);
});

test('unknown settings and out-of-range bounds are refused', () => {
  expect(problems(raw({ shell: true }))).toContain('plan.serverDraft');
  expect(problems(raw({ maxRepos: 0 }))).toContain('maxRepos');
  expect(problems(raw({ maxRepos: 51 }))).toContain('maxRepos');
  expect(problems(raw({ maxRepoBytes: 10 }))).toContain('maxRepoBytes');
  expect(problems(raw({ timeoutSeconds: 901 }))).toContain('timeoutSeconds');
});

const MODEL = {
  provider: 'anthropic',
  baseUrl: 'https://api.model.example',
  model: 'some-model',
  keySecret: 'MODEL_KEY',
};

test("the file's own model and repos obey the file's own bounds", () => {
  expect(problems(raw({ model: MODEL }))).toBe('');
  expect(problems(raw({ model: { ...MODEL, baseUrl: 'https://evil.example' } }))).toContain(
    'plan.serverDraft.model.baseUrl',
  );
  expect(problems(raw({ model: { ...MODEL, keySecret: 'sk-live-not-a-name' } }))).toContain(
    'plan.serverDraft.model.keySecret',
  );
  expect(problems(raw({ model: { ...MODEL, keySecret: 'sk-live-not-a-name' } }))).not.toContain('sk-live');
  expect(problems(raw({ repos: { legacy: { url: 'https://git.example.com/acme/legacy' } } }))).toBe('');
  expect(problems(raw({ repos: { legacy: { url: 'https://git.example.com/other/legacy' } } }))).toContain(
    'plan.serverDraft.repos.legacy.url',
  );
  expect(problems(raw({ gitSecret: 'ghp_notaname' }))).toContain('plan.serverDraft.gitSecret');
});

// --- the three settings ---

const override = (key: string, value: unknown): StoredOverride => ({
  key,
  value,
  by: { name: 'Ada', email: 'ada@example.com' },
  at: '2026-11-24T09:00:00.000Z',
});
const effective = (config: ReturnType<typeof parsed>, ...overrides: StoredOverride[]) =>
  effectiveConfig(config, { overrides, problems: [] });
const setting = (found: ReturnType<typeof effective>, key: string) => {
  const one = found.settings.find((s) => s.key === key);
  if (!one) throw new Error(key);
  return one;
};

test('the model, the repos and the git secret are settings; the hosts, the patterns and the directory are not', () => {
  for (const key of ['plan.serverDraft.model', 'plan.serverDraft.repos', 'plan.serverDraft.gitSecret']) {
    expect(settingOf(key)).toBeDefined();
  }
  for (const key of [
    'plan.serverDraft',
    'plan.serverDraft.dir',
    'plan.serverDraft.allowedModelHosts',
    'plan.serverDraft.allowedGitHosts',
    'plan.serverDraft.allowedRepos',
    'plan.serverDraft.maxRepos',
    'plan.serverDraft.maxRepoBytes',
    'plan.serverDraft.timeoutSeconds',
    'plan.draft',
  ]) {
    expect(settingOf(key), key).toBeUndefined();
  }
  expect(SETTINGS.filter((s) => s.key.startsWith('plan.serverDraft')).map((s) => s.hint?.kind)).toEqual([
    'model',
    'repos',
    'secret-name',
  ]);
});

test('without plan.serverDraft in the file the three settings do not apply, and say why', () => {
  const none = RangefinderConfigSchema.parse(raw({}, { plan: {} }));
  const found = effective(none, override('plan.serverDraft.model', MODEL));
  const model = setting(found, 'plan.serverDraft.model');
  expect(model.applies).toBe(false);
  expect(model.whyNot).toContain('plan.serverDraft is not in the config file');
  expect(found.config.plan.serverDraft).toBeUndefined();
  expect(found.problems.map((p) => p.key)).toContain('plan.serverDraft.model');
});

test('a stored value is applied over the file, and exported in the shape of the file', () => {
  const repos = { legacy: { url: 'https://git.example.com/acme/legacy.git', ref: 'main' } };
  const found = effective(
    parsed(),
    override('plan.serverDraft.model', MODEL),
    override('plan.serverDraft.repos', repos),
    override('plan.serverDraft.gitSecret', 'GIT_TOKEN'),
  );
  expect(found.problems).toEqual([]);
  expect(found.config.plan.serverDraft).toMatchObject({
    model: MODEL,
    repos,
    gitSecret: 'GIT_TOKEN',
    dir: '/clones',
  });
  expect(setting(found, 'plan.serverDraft.model').source).toBe('app');
  expect(setting(found, 'plan.serverDraft.model').fileValue).toBeNull();
  const exported = settingsAsConfig(found.settings) as { plan: { serverDraft: Record<string, unknown> } };
  expect(exported.plan.serverDraft).toEqual({ model: MODEL, repos, gitSecret: 'GIT_TOKEN' });
  // And what is exported is something the file accepts.
  expect(problems(raw(exported.plan.serverDraft))).toBe('');
});

test('a row planted in the store cannot point outside what the file allows', () => {
  const planted = effective(
    parsed(),
    override('plan.serverDraft.model', { ...MODEL, baseUrl: 'https://evil.example/v1' }),
    override('plan.serverDraft.repos', { x: { url: 'https://git.example.com/other/private' } }),
  );
  expect(planted.config.plan.serverDraft?.model).toBeNull();
  expect(planted.config.plan.serverDraft?.repos).toEqual({});
  expect(planted.problems).toEqual([
    { key: 'plan.serverDraft.model', message: 'points somewhere the config file does not allow' },
    { key: 'plan.serverDraft.repos', message: 'points somewhere the config file does not allow' },
  ]);
  for (const repos of [
    { x: { url: 'https://evil.example.com/acme/x' } },
    { x: { url: 'https://git.example.com.evil.example/acme/x' } },
    { x: { url: 'https://user:pw@git.example.com/acme/x' } },
    { x: { url: 'https://git.example.com/acme/x?token=1' } },
    { x: { url: 'https://git.example.com/acme/x/../../other/y' } },
    { x: { url: 'file:///etc' } },
    { x: { url: 'https://git.example.com/acme/x', ref: '--upload-pack=id' } },
  ]) {
    const found = effective(parsed(), override('plan.serverDraft.repos', repos));
    expect(found.config.plan.serverDraft?.repos, JSON.stringify(repos)).toEqual({});
  }
  // No stored row of any other name reaches the file-only part.
  const reach = effective(
    parsed(),
    override('plan.serverDraft.allowedModelHosts', ['evil.example']),
    override('plan.serverDraft', { allowedRepos: ['evil/*'] }),
    override('plan.serverDraft.dir', '/'),
  );
  expect(reach.config.plan.serverDraft).toEqual(parsed().plan.serverDraft);
  expect(reach.problems).toHaveLength(3);
});

test('a stored value of the wrong shape is left out', () => {
  for (const [key, value] of [
    ['plan.serverDraft.model', { ...MODEL, extra: 1 }],
    ['plan.serverDraft.model', { ...MODEL, provider: 'other' }],
    ['plan.serverDraft.model', { ...MODEL, keySecret: 'lower_case' }],
    ['plan.serverDraft.repos', { x: { url: 'https://git.example.com/acme/x', depth: 0 } }],
    ['plan.serverDraft.repos', []],
    ['plan.serverDraft.gitSecret', 'not a name'],
    ['plan.serverDraft.gitSecret', 7],
  ] as const) {
    const found = effective(parsed(), override(key, value));
    expect(found.config.plan.serverDraft, `${key} ${JSON.stringify(value)}`).toEqual(
      parsed().plan.serverDraft,
    );
    expect(found.problems).toHaveLength(1);
  }
  // Null is a value for the git secret: no token.
  const cleared = effective(parsed({ gitSecret: 'GIT_TOKEN' }), override('plan.serverDraft.gitSecret', null));
  expect(cleared.config.plan.serverDraft?.gitSecret).toBeNull();
});

test('the example server-draft config in the repo is valid, and can be served behind its sign-in', () => {
  const config = loadConfig(
    fileURLToPath(new URL('../../../config/example.server-draft.yaml', import.meta.url)),
  );
  expect(config.plan.serverDraft?.dir).toBe('/clones');
  expect(config.plan.serverDraft?.allowedRepos).toEqual(['your-org/*']);
  expect(config.plan.draft).toBeUndefined();
  expect(() => assertSafeToServe(config)).not.toThrow();
});

test('the limits on drafts in a day are file-only, with defaults, and bounded', () => {
  expect(parsed({ limits: { perPersonPerDay: 5 } }).plan.serverDraft?.limits).toEqual({
    perPersonPerDay: 5,
    perDay: 100,
  });
  expect(problems(raw({ limits: { perPersonPerDay: 0 } }))).toContain(
    'plan.serverDraft.limits.perPersonPerDay',
  );
  expect(problems(raw({ limits: { perDay: 10_001 } }))).toContain('plan.serverDraft.limits.perDay');
  expect(problems(raw({ limits: { perHour: 1 } }))).toContain('plan.serverDraft.limits');
  expect(settingOf('plan.serverDraft.limits')).toBeUndefined();
  expect(settingOf('plan.serverDraft.limits.perDay')).toBeUndefined();
});

test('the settings that name a secret say which purpose it must have', () => {
  expect(settingOf('plan.serverDraft.model')?.secrets?.(MODEL)).toEqual([
    { path: 'keySecret', name: 'MODEL_KEY', purpose: 'model-key' },
  ]);
  expect(settingOf('plan.serverDraft.gitSecret')?.secrets?.('GIT_TOKEN')).toEqual([
    { path: '', name: 'GIT_TOKEN', purpose: 'git-token' },
  ]);
  expect(settingOf('plan.serverDraft.gitSecret')?.secrets?.(null)).toEqual([]);
});
