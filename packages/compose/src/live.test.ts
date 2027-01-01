import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JiraTracker } from '@rangefinder-dev/adapter-jira';
import { newKey, openMemoryStore, readKey, type Store } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { ConfigError, type RangefinderConfig, RangefinderConfigSchema } from './config.js';
import { composeLive, openConfiguredStore, secretResolver, tenantEnv } from './live.js';
import { settingSchemas } from './settings.js';

const MARKER = 'MARKER-s3cret-7f3a9c';
const ada = { name: 'Ada', email: 'ada@example.com' };
const base = (over: Record<string, unknown> = {}): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
    ...over,
  });
const jira = (tracker: Record<string, unknown> = {}, over: Record<string, unknown> = {}): RangefinderConfig =>
  base({
    tracker: {
      kind: 'jira',
      baseUrl: 'https://example.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap: { 'To Do': 'ready' },
      defects: {},
      ...tracker,
    },
    ...over,
  });
const jiraEnv = { JIRA_EMAIL: 'bot@example.com', JIRA_TOKEN: 'token-value' };
const memoryStore = (): Store => openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
const tmpPath = () => join(mkdtempSync(join(tmpdir(), 'rf-live-')), 'store.db');
const withStore = (path: string) => ({ store: { path, keyEnv: 'RF_STORE_KEY' } });

function configError(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    if (error instanceof ConfigError) return error.message;
    throw error;
  }
  return '';
}

// --- with no store ---

test('with no store configured, everything is as the file says and nothing is opened', () => {
  const live = composeLive(base(), {});
  expect(live.store).toBeNull();
  expect(live.deps().config).toEqual(base());
  expect(live.settings().settings.every((setting) => setting.source === 'file')).toBe(true);
  expect(live.storeProblem()).toBeNull();
  // The same Deps each time: nothing is rebuilt per request.
  expect(live.deps()).toBe(live.deps());
});

// --- settings take effect without a restart ---

test('a setting changed in the store is in the config of the next request, and gone again when removed', () => {
  const store = memoryStore();
  const live = composeLive(base(), {}, { store });
  expect(live.deps().config.board.releasedWithinDays).toBe(14);
  store.settings.set('board.releasedWithinDays', 3, ada);
  expect(live.deps().config.board.releasedWithinDays).toBe(3);
  expect(live.settings().settings.find((s) => s.key === 'board.releasedWithinDays')).toMatchObject({
    source: 'app',
    by: ada,
  });
  store.settings.remove('board.releasedWithinDays', ada);
  expect(live.deps().config.board.releasedWithinDays).toBe(14);
});

test('while nothing changes, the same Deps are handed out and the tracker is not rebuilt', () => {
  const store = memoryStore();
  const live = composeLive(jira(), jiraEnv, { store });
  const first = live.deps();
  expect(live.deps()).toBe(first);
  // A board setting changes the config, and leaves the tracker that is already built alone.
  store.settings.set('board.upstreamLimit', 2, ada);
  const second = live.deps();
  expect(second).not.toBe(first);
  expect(second.tracker).toBe(first.tracker);
  expect(second.identity).toBe(first.identity);
});

test('a stored status map replaces the file’s, and removing it returns to the file’s', () => {
  const store = memoryStore();
  const live = composeLive(jira({ writes: { enabled: true } }), jiraEnv, { store });
  store.settings.set('tracker.statusMap', { Parked: 'backlog', 'In Build': 'in-build' }, ada);
  expect(live.deps().config.tracker).toMatchObject({
    statusMap: { Parked: 'backlog', 'In Build': 'in-build' },
  });
  store.settings.remove('tracker.statusMap', ada);
  expect(live.deps().config.tracker).not.toMatchObject({ statusMap: { Parked: 'backlog' } });
});

test('a tracker setting rebuilds the Jira tracker with it, and nothing else', () => {
  const store = memoryStore();
  const live = composeLive(jira({ writes: { enabled: true } }), jiraEnv, { store });
  const first = live.deps();
  store.settings.set('tracker.stageLabels', { committed: 'rf-committed' }, ada);
  const second = live.deps();
  expect(second.tracker).toBeInstanceOf(JiraTracker);
  expect(second.tracker).not.toBe(first.tracker);
  expect(second.trackerWriter).not.toBeNull();
  expect(second.trackerWriter).not.toBe(first.trackerWriter);
  expect(second.config.tracker).toMatchObject({ stageLabels: { committed: 'rf-committed' } });
  expect(second.identity).toBe(first.identity);
  expect(second.clock).toBe(first.clock);
  // Back to the file's value: rebuilt once more, then left alone.
  store.settings.remove('tracker.stageLabels', ada);
  const third = live.deps();
  expect(third.tracker).not.toBe(second.tracker);
  expect(live.deps().tracker).toBe(third.tracker);
});

test('a tenant whose connection names secrets not yet in its vault still answers, and is built with them once they are set', () => {
  const store = memoryStore();
  // The connection is in the config but neither secret is saved.
  const live = composeLive(jira(), {}, { store, tenant: 'acme', logError: () => undefined });
  expect(live.deps().tracker).not.toBeInstanceOf(JiraTracker);
  expect(live.settings().config.tracker).toMatchObject({ kind: 'jira' });
  expect(live.storeProblem()).toMatch(/names a secret that is not set/);
  // One of the two: still answering, still said.
  store.vault.set('JIRA_TOKEN', 'token-value', ada);
  expect(live.deps().tracker).not.toBeInstanceOf(JiraTracker);
  expect(live.storeProblem()).toMatch(/names a secret that is not set/);
  store.vault.set('JIRA_EMAIL', 'bot@example.com', ada);
  expect(live.deps().tracker).toBeInstanceOf(JiraTracker);
  expect(live.storeProblem()).toBeNull();
  // And it stays built.
  expect(live.deps().tracker).toBe(live.deps().tracker);
});

test('a tenant whose deployments name a secret not yet set still answers, and reads them once it is set', () => {
  const store = memoryStore();
  store.vault.set('JIRA_EMAIL', 'bot@example.com', ada);
  store.vault.set('JIRA_TOKEN', 'token-value', ada);
  const live = composeLive(
    jira(
      {},
      {
        deployments: {
          kind: 'github',
          apiUrl: 'https://api.github.com',
          tokenEnv: 'DEP_TOKEN',
          repos: ['acme/app'],
        },
      },
    ),
    {},
    { store, tenant: 'acme', logError: () => undefined },
  );
  expect(() => live.deps()).not.toThrow();
  // It says which: the secret and the setting that names it, never a value.
  expect(live.storeProblem()).toMatch(/\(DEP_TOKEN, named by deployments\.tokenEnv\)/);
  store.vault.set('DEP_TOKEN', 'dep-token-value', ada);
  expect(live.deps().tracker).toBeInstanceOf(JiraTracker);
  expect(live.storeProblem()).toBeNull();
});

test('a secret saved for another purpose is said to be that, with what to do, and is used once saved again', () => {
  const store = memoryStore();
  store.vault.set('JIRA_EMAIL', 'bot@example.com', ada);
  store.vault.set('JIRA_TOKEN', 'token-value', ada);
  store.vault.set('DEP_TOKEN', 'dep-token-value', ada, 'model-key');
  const live = composeLive(
    jira(
      {},
      {
        deployments: {
          kind: 'github',
          apiUrl: 'https://api.github.com',
          tokenEnv: 'DEP_TOKEN',
          repos: ['acme/app'],
        },
      },
    ),
    {},
    { store, tenant: 'acme', logError: () => undefined },
  );
  expect(() => live.deps()).not.toThrow();
  const said = live.storeProblem() ?? '';
  expect(said).toMatch(/DEP_TOKEN, named by deployments\.tokenEnv is saved, but for another purpose/);
  expect(said).toContain('A connection');
  expect(said).not.toContain('dep-token-value');
  store.vault.set('DEP_TOKEN', 'dep-token-value', ada, 'other');
  expect(live.deps().tracker).toBeInstanceOf(JiraTracker);
  expect(live.storeProblem()).toBeNull();
});

test('a saved setting that names a secret not yet in the vault does not stop the requests that would set it', () => {
  const store = memoryStore();
  store.vault.set('JIRA_EMAIL', 'bot@example.com', ada);
  store.vault.set('JIRA_TOKEN', 'token-value', ada);
  const live = composeLive(jira(), {}, { store, tenant: 'acme' });
  const first = live.deps();
  expect(live.storeProblem()).toBeNull();
  // The connection is saved while its email secret is not there.
  store.vault.delete('JIRA_EMAIL', ada);
  store.settings.set('tracker.stageLabels', { committed: 'rf-committed' }, ada);
  expect(() => live.deps()).not.toThrow();
  expect(live.deps().tracker).toBe(first.tracker);
  expect(live.storeProblem()).toMatch(/names a secret that is not set/);
  // Setting the secret is accepted, and the next request is built with it.
  store.vault.set('JIRA_EMAIL', 'bot@example.com', ada);
  const rebuilt = live.deps();
  expect(rebuilt.tracker).not.toBe(first.tracker);
  expect(rebuilt.config.tracker).toMatchObject({ stageLabels: { committed: 'rf-committed' } });
  expect(live.storeProblem()).toBeNull();
});

test("turning signing on in the app rebuilds the tracker with the key from the tenant's vault, and off again removes it", () => {
  const store = memoryStore();
  store.vault.set('NOTE_KEY', 'a-first-signing-key-of-more-than-32-chars', ada);
  const live = composeLive(
    jira({ writes: { enabled: true }, noteSigning: { keyEnv: 'NOTE_KEY' } }),
    jiraEnv,
    {
      store,
      tenant: 'acme',
    },
  );
  expect(live.deps().tracker.verifyNotes).toBeUndefined();
  store.settings.set('tracker.noteSigning.enabled', true, ada);
  expect(live.deps().tracker.verifyNotes).toBeTypeOf('function');
  expect(live.deps().config.tracker).toMatchObject({ noteSigning: { enabled: true } });
  store.settings.set('tracker.noteSigning.enabled', false, ada);
  expect(live.deps().tracker.verifyNotes).toBeUndefined();
});

test('the sample tracker is never rebuilt: what was written to it in memory is kept', () => {
  const store = memoryStore();
  const live = composeLive(base(), {}, { store });
  const first = live.deps();
  store.settings.set(
    'board.limits',
    { ready: 1, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
    ada,
  );
  expect(live.deps().tracker).toBe(first.tracker);
  expect(live.deps().trackerWriter).toBe(first.trackerWriter);
});

test("a stored value that does not fit is reported and the file's value is used", () => {
  const store = memoryStore();
  const live = composeLive(base(), {}, { store });
  store.settings.set('tracker.stageLabels', { committed: 'x' }, ada);
  expect(live.deps().config).toEqual(base());
  expect(live.settings().problems).toMatchObject([{ key: 'tracker.stageLabels' }]);
});

test("a store that stops answering leaves the file's values in use, says so once, and recovers", () => {
  const errors: string[] = [];
  let broken = false;
  const real = memoryStore();
  const store: Store = {
    ...real,
    hasKey: true,
    settings: {
      ...real.settings,
      all: () => {
        if (broken) throw new Error(`disk on fire ${MARKER}`);
        return real.settings.all();
      },
    },
  };
  let at = 1_000_000;
  const live = composeLive(base(), {}, { store, logError: (line) => errors.push(line), now: () => at });
  real.settings.set('board.releasedWithinDays', 3, ada);
  expect(live.deps().config.board.releasedWithinDays).toBe(3);
  broken = true;
  expect(live.deps().config.board.releasedWithinDays).toBe(14);
  expect(live.deps().config.board.releasedWithinDays).toBe(14);
  expect(live.storeProblem()).toMatch(/could not be read/);
  expect(errors).toHaveLength(1);
  expect(errors.join()).not.toContain(MARKER);
  broken = false;
  // It is not asked again straight away: a store in trouble is given a few seconds.
  expect(live.deps().config.board.releasedWithinDays).toBe(14);
  at += 6000;
  expect(live.deps().config.board.releasedWithinDays).toBe(3);
  expect(live.storeProblem()).toBeNull();
});

// --- opening the configured store ---

test('the configured store is opened with the key the environment holds, and made when missing', () => {
  const path = tmpPath();
  const env = { RF_STORE_KEY: newKey() };
  const store = openConfiguredStore(base(withStore(path)), env);
  store?.vault.set('A_SECRET', MARKER, ada);
  store?.close();
  const again = openConfiguredStore(base(withStore(path)), env);
  expect(again?.vault.reveal('A_SECRET')).toBe(MARKER);
  again?.close();
  expect(openConfiguredStore(base(), env)).toBeNull();
});

test("a store with no key, or a key that is not one, stops start-up by the variable's name alone", () => {
  const config = base(withStore(tmpPath()));
  expect(configError(() => openConfiguredStore(config, {}))).toMatch(/RF_STORE_KEY.*store\.keyEnv/);
  const bad = 'this-is-not-a-key-but-could-be-a-password';
  const message = configError(() => openConfiguredStore(config, { RF_STORE_KEY: bad }));
  expect(message).toMatch(/RF_STORE_KEY/);
  expect(message).toMatch(/32 bytes/);
  expect(message).not.toContain(bad);
  const short = Buffer.alloc(31, 1).toString('base64');
  expect(configError(() => openConfiguredStore(config, { RF_STORE_KEY: short }))).not.toContain(short);
});

test('a store that cannot be used stops start-up and says which setting names it', () => {
  const garbage = tmpPath();
  writeFileSync(garbage, 'not a database '.repeat(500));
  const env = { RF_STORE_KEY: newKey() };
  expect(configError(() => composeLive(base(withStore(garbage)), env))).toMatch(/store\.path.*damaged/s);

  const path = tmpPath();
  openConfiguredStore(base(withStore(path)), env)?.close();
  const other = newKey();
  const message = configError(() => composeLive(base(withStore(path)), { RF_STORE_KEY: other }));
  expect(message).toMatch(/key is not the one/);
  expect(message).not.toContain(other);

  expect(configError(() => composeLive(base(withStore('/nowhere/at/all/store.db')), env))).toMatch(
    /store\.path/,
  );
});

test('a command that only reads needs no key, makes no file, and reads what is stored', () => {
  const path = tmpPath();
  const config = base(withStore(path));
  // Not made yet: as if there were no store.
  const before = composeLive(config, {}, { mode: 'read' });
  expect(before.store).toBeNull();
  expect(before.deps().config.board.releasedWithinDays).toBe(14);
  const store = openConfiguredStore(config, { RF_STORE_KEY: newKey() });
  store?.settings.set('board.releasedWithinDays', 9, ada);
  store?.close();
  const after = composeLive(config, {}, { mode: 'read' });
  expect(after.deps().config.board.releasedWithinDays).toBe(9);
  expect(after.store?.hasKey).toBe(false);
  after.close();
});

// --- one place to ask for a secret ---

test('a secret is looked for in the vault first and then in the environment', () => {
  const store = memoryStore();
  store.vault.set('IN_BOTH', 'from-the-vault', ada);
  store.vault.set('ONLY_VAULT', 'vault-only', ada);
  const secretOf = secretResolver(store, { IN_BOTH: 'from-the-env', ONLY_ENV: 'env-only', EMPTY: '' });
  expect(secretOf('IN_BOTH')).toBe('from-the-vault');
  expect(secretOf('ONLY_VAULT')).toBe('vault-only');
  expect(secretOf('ONLY_ENV')).toBe('env-only');
  expect(secretOf('EMPTY')).toBeUndefined();
  expect(secretOf('NOWHERE')).toBeUndefined();
  // Deleting from the vault returns to the environment's.
  store.vault.delete('IN_BOTH', ada);
  expect(secretOf('IN_BOTH')).toBe('from-the-env');
});

test("only a name shaped like a variable's is ever looked up", () => {
  const secretOf = secretResolver(memoryStore(), { 'has space': 'x', PATH: '/bin' });
  for (const name of [
    'has space',
    '',
    'a-b',
    '__proto__',
    'constructor',
    'toString',
    '1X',
    'hasOwnProperty',
  ]) {
    expect(secretOf(name)).toBeUndefined();
  }
  expect(secretOf('PATH')).toBe('/bin');
});

test('a variable with a lower-case name is still read from the environment: only the vault needs upper case', () => {
  const store = memoryStore();
  const secretOf = secretResolver(store, { jira_token: 'env-value', _private: 'p' });
  expect(secretOf('jira_token')).toBe('env-value');
  expect(secretOf('_private')).toBe('p');
  expect(() => store.vault.set('jira_token', 'v', ada)).toThrow();
});

test('with no store, or a store without its key, the environment alone answers', () => {
  expect(secretResolver(null, { A: 'env' })('A')).toBe('env');
  const path = tmpPath();
  const config = base(withStore(path));
  const store = openConfiguredStore(config, { RF_STORE_KEY: newKey() });
  store?.vault.set('A', 'vault', ada);
  store?.close();
  const keyless = composeLive(config, { A: 'env' }, { mode: 'read' });
  expect(keyless.secretOf('A')).toBe('env');
  keyless.close();
});

test('a vault row that cannot be read is an error naming the secret, never a quiet fall back to the environment', () => {
  // A row sealed under another name is what a swapped or damaged row looks like.
  const path = tmpPath();
  const config = base(withStore(path));
  const env = { RF_STORE_KEY: newKey(), BROKEN: `env-${MARKER}` };
  const first = openConfiguredStore(config, env);
  first?.vault.set('BROKEN', MARKER, ada);
  first?.vault.set('OTHER', `${MARKER}-other`, ada);
  first?.close();
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const raw = new DatabaseSync(path);
  raw.exec(
    "UPDATE secrets SET sealed = (SELECT sealed FROM secrets WHERE name = 'OTHER') WHERE name = 'BROKEN'",
  );
  raw.close();
  const live = composeLive(config, env);
  const message = configError(() => live.secretOf('BROKEN'));
  expect(message).toMatch(/BROKEN/);
  expect(message).not.toContain(MARKER);
  live.close();
});

test("another program's database, or a store from a newer version, stops start-up and is left untouched", () => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const env = { RF_STORE_KEY: newKey() };
  const foreign = tmpPath();
  const theirs = new DatabaseSync(foreign);
  theirs.exec('CREATE TABLE notes (body TEXT)');
  theirs.close();
  expect(configError(() => composeLive(base(withStore(foreign)), env))).toMatch(/did not make/);
  const still = new DatabaseSync(foreign);
  expect(still.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([
    { name: 'notes' },
  ]);
  still.close();

  const newer = tmpPath();
  openConfiguredStore(base(withStore(newer)), env)?.close();
  const raw = new DatabaseSync(newer);
  raw.exec("INSERT INTO migrations (version, applied_at) VALUES (99, '2030-01-01T00:00:00.000Z')");
  raw.close();
  expect(configError(() => composeLive(base(withStore(newer)), env))).toMatch(/newer version/);
  // A command that only reads stops for the same reason.
  expect(configError(() => composeLive(base(withStore(newer)), {}, { mode: 'read' }))).toMatch(
    /newer version/,
  );
});

test('a store locked from outside costs one short wait, not one per request, and the last values read stay in use', () => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const path = tmpPath();
  const config = base(withStore(path));
  const env = { RF_STORE_KEY: newKey() };
  const errors: string[] = [];
  let at = 1_000_000;
  const live = composeLive(config, env, { logError: (line) => errors.push(line), now: () => at });
  live.store?.settings.set('board.releasedWithinDays', 3, ada);
  expect(live.deps().config.board.releasedWithinDays).toBe(3);

  const other = new DatabaseSync(path);
  other.exec('BEGIN EXCLUSIVE');
  try {
    const first = Date.now();
    // Not the file's 14: what was last read is still the best answer while the file is only locked.
    expect(live.deps().config.board.releasedWithinDays).toBe(3);
    expect(Date.now() - first).toBeLessThan(900);
    const next = Date.now();
    for (let n = 0; n < 20; n += 1) expect(live.deps().config.board.releasedWithinDays).toBe(3);
    expect(Date.now() - next).toBeLessThan(100);
    expect(live.storeProblem()).toMatch(/locked/);
    expect(errors).toHaveLength(1);
    // A few seconds on it is asked again, once.
    at += 6000;
    const again = Date.now();
    live.deps();
    live.deps();
    expect(Date.now() - again).toBeLessThan(900);
    expect(errors).toHaveLength(1);
  } finally {
    other.exec('ROLLBACK');
    other.close();
  }
  at += 6000;
  expect(live.deps().config.board.releasedWithinDays).toBe(3);
  expect(live.storeProblem()).toBeNull();
  live.close();
});

test('the GitHub repo list rebuilds source control with it, and a tracker setting does not', () => {
  const store = memoryStore();
  const file = jira({}, { sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['acme/web'] } });
  const live = composeLive(file, { ...jiraEnv, GH_TOKEN: 'gh-token' }, { store });
  const first = live.deps();
  expect(first.sourceControl?.listRepos?.()).toEqual(['acme/web']);
  store.settings.set('tracker.stageLabels', { committed: 'rf-committed' }, ada);
  expect(live.deps().sourceControl).toBe(first.sourceControl);
  store.settings.set('sourceControl.repos', ['acme/web', 'acme/api'], ada);
  const second = live.deps();
  expect(second.sourceControl).not.toBe(first.sourceControl);
  expect(second.sourceControl?.listRepos?.()).toEqual(['acme/web', 'acme/api']);
  // An owner the file does not list is left out, and the file's list stands.
  store.settings.set('sourceControl.repos', ['elsewhere/x'], ada);
  expect(live.deps().sourceControl?.listRepos?.()).toEqual(['acme/web']);
});

test('a tenant of a shared server reads the secrets its config names from its own vault first, and only those saved for no purpose', () => {
  const store = memoryStore();
  store.vault.set('JIRA_TOKEN', 'vault-token', ada);
  store.vault.set('MODEL_KEY', 'for-a-model', ada, 'model-key');
  const env = tenantEnv(store, {
    JIRA_TOKEN: 'platform-token',
    MODEL_KEY: 'platform-model',
    SHARED: 'passed',
    EMPTY: '',
  });
  expect(env.JIRA_TOKEN).toBe('vault-token');
  // A secret kept for another purpose is not handed to a connection: the platform's variable of that name is.
  expect(env.MODEL_KEY).toBe('platform-model');
  expect(env.SHARED).toBe('passed');
  expect(env.EMPTY).toBeUndefined();
  expect(env.NOWHERE).toBeUndefined();
  expect('JIRA_TOKEN' in env).toBe(true);
  expect('NOWHERE' in env).toBe(false);
  // Replaced and removed secrets are followed at once; nothing is copied.
  store.vault.set('JIRA_TOKEN', 'newer', ada);
  expect(env.JIRA_TOKEN).toBe('newer');
  store.vault.delete('JIRA_TOKEN', ada);
  expect(env.JIRA_TOKEN).toBe('platform-token');
});

test("one tenant's vault is never read for another, and the default tenant keeps reading its environment alone", () => {
  const a = memoryStore();
  const b = memoryStore();
  a.vault.set('JIRA_TOKEN', 'a-token', ada);
  expect(tenantEnv(b, {}).JIRA_TOKEN).toBeUndefined();
  expect(tenantEnv(a, {}).JIRA_TOKEN).toBe('a-token');
  const store = memoryStore();
  store.vault.set('JIRA_TOKEN', 'in-the-vault', ada);
  // No tenant given, as one config file: the vault is not consulted for what the config names.
  expect(() => composeLive(jira(), {}, { store, logError: () => {} })).toThrow(/JIRA_EMAIL/);
  // As a tenant of a shared server it is, so both names resolve from the vault.
  store.vault.set('JIRA_EMAIL', 'bot@example.com', ada);
  expect(() => composeLive(jira(), {}, { store, tenant: 'acme', logError: () => {} })).not.toThrow();
});

test('a model key is read under the name the agent names, and only by that name; a connection never reads it', () => {
  const store = memoryStore();
  store.vault.set('MODEL_KEY', 'model-key-value', ada, 'model-key');
  store.vault.set('CLONE_TOKEN', 'clone-value', ada, 'git-token');
  const env = tenantEnv(store, {}, [], 'MODEL_KEY');
  expect(env.MODEL_KEY).toBe('model-key-value');
  // A connection naming it (no agent names it) does not get it.
  expect(tenantEnv(store, {}).MODEL_KEY).toBeUndefined();
  // A git token is read by a connection, as any secret kept for one is.
  expect(env.CLONE_TOKEN).toBe('clone-value');
});
