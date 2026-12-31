import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { looksInternal } from './check-settings.js';
import { type Io, run } from './main.js';

const MARKER = 'MARKER-s3cret-7f3a9c';
const ada = { name: 'Ada Admin', email: 'ada@example.com' };

function io(env: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value, all: () => [...out, ...err].join('\n') };
}

const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};

/** A config file in a directory of its own, with a store beside it unless told otherwise. */
function setup(over: Record<string, unknown> = {}, withStore = true) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-cli-'));
  const storePath = join(dir, 'store.db');
  const configPath = join(dir, 'config.json');
  const key = newKey();
  writeFileSync(
    configPath,
    JSON.stringify({
      modules: { plan: false, review: false, boardSummary: true },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      ...(withStore ? { store: { path: storePath, keyEnv: 'RF_STORE_KEY' } } : {}),
      ...over,
    }),
  );
  const env = { RANGEFINDER_CONFIG: configPath, RF_STORE_KEY: key };
  const open = () =>
    openStore({ path: storePath, key: readKey(key, 'RF_STORE_KEY'), schemas: settingSchemas() });
  return { dir, storePath, configPath, key, env, open };
}

// --- store new-key ---

test('store new-key prints one fresh key and nothing else, with no config needed', async () => {
  const t = io({});
  expect(await run(['store', 'new-key'], t.value)).toBe(0);
  expect(t.err).toEqual([]);
  expect(t.out).toHaveLength(1);
  expect(Buffer.from(t.out[0] ?? '', 'base64')).toHaveLength(32);
  const again = io({});
  await run(['store', 'new-key'], again.value);
  expect(again.out[0]).not.toBe(t.out[0]);
});

test('store with anything but new-key is a usage error', async () => {
  for (const args of [['store'], ['store', 'show-key'], ['store', 'new-key', 'extra']]) {
    const t = io({});
    expect(await run(args, t.value)).toBe(2);
  }
});

// --- settings export ---

test('settings export prints the values in use as YAML that fits the config file', async () => {
  const s = setup();
  const store = s.open();
  store.settings.set('board.upstreamLimit', 4, ada);
  store.settings.set(
    'board.limits',
    { ready: 2, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
    ada,
  );
  store.vault.set('A_SECRET', MARKER, ada);
  store.close();
  const t = io(s.env);
  expect(await run(['settings', 'export'], t.value)).toBe(0);
  const text = t.out.join('\n');
  expect(parseYaml(text)).toEqual({
    board: {
      limits: { ready: 2, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 },
      releasedWithinDays: 14,
      upstreamLimit: 4,
      selectedLimit: null,
      shapedLimit: 1,
      reviewLimit: 3,
    },
    operate: { mainLine: ['main', 'master'] },
    agentJobs: { maxConcurrent: 2, retentionDays: 14 },
    api: { defaultRatePerMinute: 60, tokenMaxDays: 365 },
    scim: { memberGroups: [], viewerGroups: [] },
  });
  // It says which of them were changed in the app, as comments.
  expect(text).toMatch(/# board\.upstreamLimit: changed in the app by Ada Admin/);
  expect(t.all()).not.toContain(MARKER);
  expect(t.all()).not.toContain(s.key);
});

test('settings export with no store prints what the file gives', async () => {
  const s = setup({ board: { releasedWithinDays: 30 } }, false);
  const t = io(s.env);
  expect(await run(['settings', 'export'], t.value)).toBe(0);
  expect(parseYaml(t.out.join('\n')).board.releasedWithinDays).toBe(30);
});

test('settings export needs no key, and a name that tries to add lines to it cannot', async () => {
  const s = setup();
  const store = s.open();
  store.settings.set('board.upstreamLimit', 4, {
    name: 'Eve\ndemo: true\nadmins: [eve@example.com]',
    email: 'e@example.com',
  });
  store.close();
  const t = io({ RANGEFINDER_CONFIG: s.configPath });
  expect(await run(['settings', 'export'], t.value)).toBe(0);
  const parsed = parseYaml(t.out.join('\n'));
  expect(Object.keys(parsed)).toEqual(['board', 'operate', 'agentJobs', 'api', 'scim']);
  expect(t.out.every((line) => !/^(demo|admins)/.test(line))).toBe(true);
});

test('settings with anything but export is a usage error', async () => {
  for (const args of [['settings'], ['settings', 'import'], ['settings', 'export', 'x']]) {
    expect(await run(args, io(setup().env).value)).toBe(2);
  }
});

// --- the other commands use the values in use ---

test('a command that reads the board uses what was changed in the app', async () => {
  const s = setup();
  const store = s.open();
  store.settings.set(
    'board.limits',
    { ready: 1, 'in-build': 1, 'in-review': null, handover: null, 'in-testing': 1 },
    ada,
  );
  store.close();
  const t = io(s.env);
  expect(await run(['board', '--json'], t.value)).toBe(0);
  const board = JSON.parse(t.out.join('\n'));
  expect(JSON.stringify(board)).toMatch(/"limit":1/);
});

test('a command stops, saying why, when the store it should read is damaged', async () => {
  const s = setup();
  writeFileSync(s.storePath, 'not a database '.repeat(500));
  const t = io(s.env);
  expect(await run(['slices'], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/store\.path.*damaged/s);
  expect(t.out).toEqual([]);
});

// --- check ---

const checkText = async (env: Record<string, string | undefined>) => {
  const t = io(env);
  const code = await run(['check'], t.value);
  return { code, text: t.out.join('\n'), all: t.all() };
};
const settingsBlock = (text: string): string => {
  const from = text.indexOf('Settings and store:');
  const rest = text.slice(from);
  return rest.slice(0, rest.indexOf('\n\n'));
};

test('check says there is no store when none is configured, and how many admins there are', async () => {
  const s = setup({ identity: proxy, admins: ['a@example.com', 'b@example.com'] }, false);
  const { code, text } = await checkText(s.env);
  expect(code).toBe(0);
  const block = settingsBlock(text);
  expect(block).toMatch(/Settings and store: not configured/);
  expect(block).toMatch(/No store is configured/);
  expect(block).toMatch(/2 admins are listed/);
  expect(block).toMatch(/must say the email address is verified.*identity\.adminsNeedVerifiedEmail/);
  const off = setup(
    { identity: { ...proxy, adminsNeedVerifiedEmail: false }, admins: ['a@example.com'] },
    false,
  );
  expect(settingsBlock((await checkText(off.env)).text)).toMatch(
    /1 admin is listed.*identity\.adminsNeedVerifiedEmail is off/,
  );
});

test('check says nobody can change settings when no admin is listed, and that a local person can', async () => {
  const none = await checkText(setup({ identity: proxy }).env);
  expect(settingsBlock(none.text)).toMatch(/No admins are listed.*nobody can change/s);
  const local = await checkText(setup().env);
  expect(settingsBlock(local.text)).toMatch(/Identity is local: the one local person is the admin/);
});

test('check on a store not yet made says so and is not a problem', async () => {
  const s = setup();
  const { code, text } = await checkText(s.env);
  expect(code).toBe(0);
  const block = settingsBlock(text);
  expect(block).toMatch(/Settings and store: ok/);
  expect(block).toContain(s.storePath);
  expect(block).toMatch(/has not been made yet/);
  expect(block).toMatch(/RF_STORE_KEY is set and is the right shape/);
});

test('check lists each setting changed in the app and who changed it, and counts the secrets', async () => {
  const s = setup();
  const store = s.open();
  store.settings.set('board.upstreamLimit', 4, ada);
  store.settings.set('board.releasedWithinDays', 30, {
    name: 'Bob\u001b[31m Boss\nProblem: fake',
    email: 'bob@example.com',
  });
  store.vault.set('A_SECRET', MARKER, ada);
  store.vault.set('B_SECRET', `${MARKER}-b`, ada);
  store.close();
  const { code, text, all } = await checkText(s.env);
  expect(code).toBe(0);
  const block = settingsBlock(text);
  expect(block).toMatch(/can be read/);
  expect(block).toMatch(/the key fits/i);
  expect(block).toMatch(/2 settings are changed in the app/);
  expect(block).toMatch(/board\.upstreamLimit: changed by Ada Admin \(ada@example\.com\) on \d{4}-\d\d-\d\d/);
  // A name is one line of plain text, whatever it holds.
  expect(block).toMatch(/board\.releasedWithinDays: changed by Bob \[31m Boss Problem: fake/);
  expect(block.split('\n').some((line) => /^\s*Problem: fake/.test(line))).toBe(false);
  expect(block).toMatch(/2 secrets are in the vault/);
  expect(all).not.toContain(MARKER);
  expect(all).not.toContain(s.key);
});

test('check --json carries the same and no secret', async () => {
  const s = setup();
  const store = s.open();
  store.vault.set('A_SECRET', MARKER, ada);
  store.close();
  const t = io(s.env);
  expect(await run(['check', '--json'], t.value)).toBe(0);
  const report = JSON.parse(t.out.join('\n'));
  expect(report.sections.map((one: { name: string }) => one.name)).toContain('settings');
  expect(t.all()).not.toContain(MARKER);
  expect(t.all()).not.toContain(s.key);
});

test('check points out a stored value that no longer fits, and it is a problem', async () => {
  const s = setup();
  const store = s.open();
  store.settings.set('tracker.stageLabels', { committed: 'rf-committed' }, ada);
  store.close();
  const { code, text } = await checkText(s.env);
  expect(code).toBe(1);
  const block = settingsBlock(text);
  expect(block).toMatch(/Settings and store: problem/);
  expect(block).toMatch(/Problem: .*tracker\.stageLabels/);
  expect(block).toMatch(/To fix: /);
});

test('check says when the key is missing, or is not a key, without showing it', async () => {
  const s = setup();
  s.open().close();
  const missing = await checkText({ RANGEFINDER_CONFIG: s.configPath });
  expect(missing.code).toBe(1);
  expect(settingsBlock(missing.text)).toMatch(/Problem: .*RF_STORE_KEY is not set/);
  // The settings are still read: they need no key.
  expect(settingsBlock(missing.text)).toMatch(/can be read/);
  const bad = 'hunter2-hunter2-hunter2';
  const wrongShape = await checkText({ RANGEFINDER_CONFIG: s.configPath, RF_STORE_KEY: bad });
  expect(wrongShape.code).toBe(1);
  expect(wrongShape.all).not.toContain(bad);
  expect(settingsBlock(wrongShape.text)).toMatch(/32 bytes/);
});

test("check says when the key is a key but not this store's", async () => {
  const s = setup();
  s.open().close();
  const other = newKey();
  const { code, text, all } = await checkText({ RANGEFINDER_CONFIG: s.configPath, RF_STORE_KEY: other });
  expect(code).toBe(1);
  expect(settingsBlock(text)).toMatch(/Problem: .*not the one this store was made with/);
  expect(all).not.toContain(other);
});

test('check says when the store file is damaged, or is not a store, and still checks the rest', async () => {
  const s = setup();
  writeFileSync(s.storePath, 'not a database '.repeat(500));
  const { code, text } = await checkText(s.env);
  expect(code).toBe(1);
  expect(settingsBlock(text)).toMatch(/Problem: .*damaged/);
  expect(text).toMatch(/Tracker: ok/);
});

test('check points out a store file that others on the machine can read', async () => {
  const s = setup();
  s.open().close();
  chmodSync(s.storePath, 0o644);
  const { code, text } = await checkText(s.env);
  expect(code).toBe(1);
  expect(settingsBlock(text)).toMatch(/Problem: .*can be read by other users/);
});

test("check reads the tracker with the settings in use, not the file's alone", async () => {
  const s = setup({ board: { releasedWithinDays: 14 } });
  const store = s.open();
  store.settings.set('board.releasedWithinDays', 1, ada);
  store.close();
  const { text } = await checkText(s.env);
  // Whatever it says about released slices, it does not fail, and the store section names the change.
  expect(text).toMatch(/Tracker: ok/);
  expect(settingsBlock(text)).toMatch(/board\.releasedWithinDays: changed by Ada Admin/);
});

// --- check: drafting on the server ---

const serverDraft = (dir: string, over: Record<string, unknown> = {}) => ({
  modules: { plan: true, review: false, boardSummary: true },
  plan: {
    serverDraft: {
      dir: join(dir, '..', 'clones-of-check-test'),
      allowedModelHosts: ['api.model.example'],
      allowedGitHosts: ['git.example.com'],
      allowedRepos: ['acme/*'],
      ...over,
    },
  },
});

test('check says how drafting on the server stands, and never a secret', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-cli-sd-'));
  const s = setup(serverDraft(dir));
  const store = s.open();
  store.vault.set('MODEL_KEY', MARKER, ada, 'model-key');
  store.vault.set('GIT_TOKEN', MARKER, ada, 'other');
  store.settings.set(
    'plan.serverDraft.model',
    {
      provider: 'anthropic',
      baseUrl: 'https://api.model.example',
      model: 'drafter-1',
      keySecret: 'MODEL_KEY',
    },
    ada,
  );
  store.settings.set('plan.serverDraft.gitSecret', 'GIT_TOKEN', ada);
  store.close();
  const t = io({ ...s.env, PATH: process.env.PATH });
  await run(['check'], t.value);
  const all = t.all();
  expect(all).toContain('Drafting plans on the server is set up (plan.serverDraft)');
  expect(all).toContain('A model API may be at: api.model.example');
  expect(all).toContain('acme/*');
  expect(all).toContain('lets any signed-in person have the server clone any repo of that owner');
  expect(all).toContain('The model is drafter-1 (anthropic); its key is the secret MODEL_KEY.');
  // It is there, but kept for something else: that is as good as not there.
  expect(all).toContain(
    'The secret GIT_TOKEN, named as the token for cloning, is not in the vault as one kept for that (purpose git-token).',
  );
  expect(all).toContain('MODEL_KEY (model-key)');
  expect(all).toContain('At most 20 plans a day are drafted for one person and 100 for everyone');
  expect(all).toContain('Hosts in the two allow-lists are trusted as written');
  expect(all).not.toContain('looks like a name inside a private network');
  expect(all).toContain('is done on the server (plan.serverDraft)');
  expect(all).not.toContain(MARKER);
});

test('check says that nothing can be cloned when no repos are allowed, and when git is missing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-cli-sd-'));
  const s = setup(serverDraft(dir, { allowedRepos: [] }));
  const t = io({ ...s.env, PATH: dir });
  await run(['check'], t.value);
  expect(t.all()).toContain('no repo can be cloned: plan.serverDraft.allowedRepos is empty or left out');
  expect(t.all()).toContain('git is not on the PATH');
  expect(t.all()).toContain('No model is chosen yet');
});

test('check says nothing of drafting on the server where it is not set up', async () => {
  const s = setup();
  const t = io(s.env);
  await run(['check'], t.value);
  expect(t.all()).not.toContain('plan.serverDraft');
});

test('check warns about allowed hosts that look like names inside a private network', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-cli-sd-'));
  const s = setup(
    serverDraft(dir, {
      allowedModelHosts: ['llm.corp.internal', 'api.model.example'],
      allowedGitHosts: ['git.local'],
      allowedRepos: ['acme/*'],
    }),
  );
  const t = io({ ...s.env, PATH: process.env.PATH });
  await run(['check'], t.value);
  expect(t.all()).toContain('Warning: llm.corp.internal looks like a name inside a private network.');
  expect(t.all()).toContain('Warning: git.local looks like a name inside a private network.');
  expect(t.all()).not.toContain('Warning: api.model.example');
});

test('the private-network test: single labels and the usual endings, and nothing else', () => {
  for (const host of [
    'gitlab',
    'git.internal',
    'llm.local',
    'a.b.lan',
    'x.corp',
    'x.home.arpa',
    'x.localhost',
  ]) {
    expect(looksInternal(host), host).toBe(true);
  }
  for (const host of ['github.com', 'api.anthropic.com', 'internal.example.com', 'local.dev.example.org']) {
    expect(looksInternal(host), host).toBe(false);
  }
});

test('plan draft under plan.serverDraft says that drafting is started from the page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-cli-sd-'));
  const s = setup(serverDraft(dir));
  const t = io(s.env);
  expect(await run(['plan', 'draft', 'CLAIM-1'], t.value)).toBe(1);
  expect(t.all()).toContain('Plans are drafted on the server here (plan.serverDraft)');
  expect(t.all()).toContain('press "Draft a plan"');
  expect(t.all()).not.toContain('is not set up');
  expect(t.out).toEqual([]);
});
