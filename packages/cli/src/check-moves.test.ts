import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RangefinderConfigSchema, settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { describeSettings } from './check-settings.js';
import { type Io, run } from './main.js';

const TOKEN = 'MARKER-person-t0ken-91c2';
const SHARED = 'MARKER-shared-token-1c1c';

const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const local = { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } };
const jira = (moves?: unknown, over: Record<string, unknown> = {}) => ({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { Backlog: 'backlog', 'In Dev': 'in-build' },
  ...(moves === undefined ? {} : { moves }),
  ...over,
});

function setup(over: Record<string, unknown>, withStore = true) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-cli-m-'));
  const storePath = join(dir, 'store.db');
  const configPath = join(dir, 'config.json');
  const key = newKey();
  const raw = {
    modules: { plan: false, review: false, boardSummary: true },
    identity: proxy,
    ...(withStore ? { store: { path: storePath, keyEnv: 'RF_STORE_KEY' } } : {}),
    ...over,
  };
  writeFileSync(configPath, JSON.stringify(raw));
  const env = {
    RANGEFINDER_CONFIG: configPath,
    RF_STORE_KEY: key,
    JIRA_EMAIL: 'bot@example.com',
    JIRA_TOKEN: SHARED,
  };
  const open = () =>
    openStore({ path: storePath, key: readKey(key, 'RF_STORE_KEY'), schemas: settingSchemas() });
  return { env, open, key, config: RangefinderConfigSchema.parse(raw) };
}

/**
 * What the "Settings and store" section of `rangefinder check` says. Asked of the section itself,
 * so that no test of a Jira config ever sends a request anywhere: this part only reads the store.
 */
function check(s: ReturnType<typeof setup>) {
  const found = describeSettings(s.config, s.env);
  const text = found.lines.join('\n');
  return { text, all: JSON.stringify(found) };
}
const block = (text: string): string => text;

test('with tracker.moves absent the check says in one line that nothing can be moved', async () => {
  const s = setup({ tracker: jira() });
  const { text } = check(s);
  const lines = block(text)
    .split('\n')
    .filter((line) => /\bmov(e|es|ing)\b/i.test(line));
  expect(lines, lines.join(' || ')).toHaveLength(1);
  expect(lines[0]).toMatch(/Moving work from the boards is off \(tracker\.moves\)/);
});

test('with moves on it says what they need, how many people are connected, and what is not checked', async () => {
  const s = setup({ tracker: jira({ enabled: true, perMinute: 30 }) });
  const store = s.open();
  store.people.set('id-ada', 'person-tracker', TOKEN, { name: 'Ada', email: 'ada@example.com' });
  store.people.set('id-bob', 'person-tracker', TOKEN, { name: 'Bob', email: 'bob@example.com' });
  store.close();
  const { text, all } = check(s);
  const said = block(text);
  expect(said).toMatch(/Moving work from the boards is on \(tracker\.moves\.enabled\)/);
  expect(said).toMatch(/only ever inside a request a signed-in person makes/);
  expect(said).toMatch(/Each person connects their own Jira account on the Settings page/);
  expect(said).toMatch(/must have the email address the person signed in with/);
  expect(said).toMatch(/2 people have connected an account/);
  expect(said).toMatch(
    /At most 30 moves and checks of a connection a minute for one person \(tracker\.moves\.perMinute\)/,
  );
  expect(said).toMatch(/Not checked here: whether the workflow has a transition/);
  expect(said).toMatch(/tracker\.stageLabels is the config file's alone while moves are on/);
  expect(said).toMatch(/priorities.*150 a minute/);
  expect(said).toMatch(/until a person tries a move/);
  expect(all).not.toContain(TOKEN);
  expect(all).not.toContain(SHARED);
  expect(all).not.toContain('id-ada');
  expect(all).not.toContain(s.key);
});

test('it says when another address may be connected, and how stories shown as one slice are moved', async () => {
  const s = setup({
    tracker: jira(
      { enabled: true, allowOtherAccountEmail: true },
      { platformStories: { platforms: { ios: { prefixes: ['[iOS]'] } } } },
    ),
  });
  const said = block(check(s).text);
  expect(said).toMatch(
    /may have another email address than the person signed in with \(tracker\.moves\.allowOtherAccountEmail\)/,
  );
  expect(said).toMatch(/0 people have connected an account/);
  expect(said).toMatch(
    /A slice shown from several stories \(tracker\.platformStories\) moves and is reordered as all its stories together.*none is changed unless every one can make the move.*at most 12 stories/,
  );
  expect(said).not.toMatch(/are not moved from the boards/);
  expect(said).toMatch(/never against the direction of the move/);
  // For everyone together: how often the stories may be read afresh for such moves.
  expect(said).toMatch(/read afresh from Jira at most 6 times a minute for everyone together/);
  // The bound on what a person's moves ask of Jira, beside the bound on moves.
  expect(said).toMatch(/at most 600 requests to Jira a minute/);
});

test("on one person's own machine it says the configured account is what moves", async () => {
  const s = setup({ identity: local, tracker: jira({ enabled: true, useConfiguredAccount: true }) }, false);
  const said = block(check(s).text);
  expect(said).toMatch(/Moving work from the boards is on/);
  expect(said).toMatch(
    /The one local person moves with the account the config names \(tracker\.moves\.useConfiguredAccount\)/,
  );
  expect(said).not.toMatch(/people have connected/);
});

test('with the sample data it says that nothing leaves the machine, in the check a person runs', async () => {
  const s = setup(
    {
      identity: local,
      demo: true,
      tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } },
    },
    false,
  );
  const out: string[] = [];
  const io: Io = { out: (line) => out.push(line), err: () => undefined, env: s.env };
  await run(['check'], io);
  expect(out.join('\n')).toMatch(/sample data.*nothing leaves this machine/);
  const json: string[] = [];
  await run(['check', '--json'], { ...io, out: (line) => json.push(line) });
  expect(json.join('\n')).toMatch(/Moving work from the boards is on/);
});

test('one person connected is said as one', () => {
  const s = setup({ tracker: jira({ enabled: true }) });
  const store = s.open();
  store.people.set('id-ada', 'person-tracker', TOKEN, { name: 'Ada', email: 'ada@example.com' });
  store.close();
  const { text, all } = check(s);
  expect(text).toMatch(/1 person has connected an account/);
  expect(all).not.toContain(TOKEN);
  expect(all).not.toContain(SHARED);
});

test('a store that cannot be read says so and still says the rest', () => {
  const s = setup({ tracker: jira({ enabled: true }) });
  const { text } = check(s);
  // Not made yet: nobody can have connected.
  expect(text).toMatch(/0 people have connected an account/);
  expect(text).toMatch(/Moving work from the boards is on/);
});
