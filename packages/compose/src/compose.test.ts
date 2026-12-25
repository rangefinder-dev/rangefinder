import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ApiAgent } from '@rangefinder-dev/adapter-agent-api';
import { CommandAgent } from '@rangefinder-dev/adapter-agent-command';
import { GitHubConfigSchema, GitHubSourceControl } from '@rangefinder-dev/adapter-github';
import {
  AwsAlbIdentity,
  TrustedProxyIdentity,
  TrustedProxyIdentityConfigSchema,
} from '@rangefinder-dev/adapter-identity-proxy';
import { JiraTracker, JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { TeamsNotifier } from '@rangefinder-dev/adapter-notifier-teams';
import { agentFailureOf, PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test, vi } from 'vitest';
import { assertSafeToServe, compose } from './compose.js';
import { ConfigError, loadConfig, RangefinderConfigSchema } from './config.js';
import { composeLive } from './live.js';
import { UnconfiguredAgent } from './unconfigured-agent.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

test('compose wires the memory tracker with sample data', async () => {
  const deps = compose(loadConfig(DEMO));
  expect((await deps.tracker.listSlices({})).slices.length).toBeGreaterThan(0);
  expect(deps.clock.now()).toBeInstanceOf(Date);
});
test('local identity returns the configured user for every request', async () => {
  const deps = compose(loadConfig(DEMO));
  expect(await deps.identity.identify({ headers: {}, remoteAddress: '10.0.0.9' })).toEqual({
    id: 'demo',
    name: 'Demo User',
    email: 'demo@example.com',
  });
});
test('local identity on a non-loopback host is refused unless demo', () => {
  const base = loadConfig(DEMO);
  const open = { host: '0.0.0.0', port: 4400 };
  expect(() => assertSafeToServe({ ...base, demo: false, server: open })).toThrow(/local identity/);
  expect(() => assertSafeToServe({ ...base, demo: true, server: open })).not.toThrow();
  expect(() => assertSafeToServe({ ...base, demo: false })).not.toThrow();
  for (const host of ['127.0.0.1', '::1', 'localhost']) {
    expect(() => assertSafeToServe({ ...base, demo: false, server: { host, port: 4400 } })).not.toThrow();
  }
});

test('drafting is refused wherever anyone but the person at the keyboard could start the agent', () => {
  const base = { ...loadConfig(DEMO), demo: false };
  const draft = { draft: { checkouts: { 'insurer/ios-app': '/repos/ios-app' }, timeoutSeconds: 300 } };
  const proxy = TrustedProxyIdentityConfigSchema.parse({
    kind: 'trusted-proxy',
    header: 'x-proxy-assertion',
    jwksUrl: 'https://proxy.example/keys',
    issuer: 'https://proxy.example',
    audience: 'rangefinder',
  });
  // On a person's own machine, as that person, with the memory tracker or any other: allowed.
  expect(() => assertSafeToServe({ ...base, plan: draft })).not.toThrow();
  for (const host of ['127.0.0.1', '::1', 'localhost']) {
    expect(() => assertSafeToServe({ ...base, plan: draft, server: { host, port: 4400 } })).not.toThrow();
  }
  // Demo answers to any Host name and switches safety checks off.
  expect(() => assertSafeToServe({ ...base, plan: draft, demo: true })).toThrow(
    /plan\.draft.*demo is on.*Set demo to false/is,
  );
  // Signed-in people on a shared server would each start an agent as the deployment.
  expect(() => assertSafeToServe({ ...base, plan: draft, identity: proxy })).toThrow(
    /plan\.draft.*identity is not local/is,
  );
  // Reachable from the network.
  expect(() =>
    assertSafeToServe({ ...base, plan: draft, identity: proxy, server: { host: '10.0.0.5', port: 4400 } }),
  ).toThrow(/plan\.draft/);
  expect(() =>
    assertSafeToServe({ ...base, plan: draft, demo: true, server: { host: '0.0.0.0', port: 4400 } }),
  ).toThrow(/plan\.draft.*0\.0\.0\.0/s);
  // Without plan.draft none of this applies.
  expect(() => assertSafeToServe({ ...base, demo: true })).not.toThrow();
  expect(() => assertSafeToServe({ ...base, identity: proxy })).not.toThrow();
});

const jiraConfig = (demo = false) => ({
  ...loadConfig(DEMO),
  demo,
  tracker: JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: { 'In Dev': 'in-build' },
  }),
});

test('a Jira tracker is built from the config and the named environment variables', () => {
  const deps = compose(jiraConfig(), { JIRA_EMAIL: 'bot@example.com', JIRA_TOKEN: 'tok' });
  expect(deps.tracker).toBeInstanceOf(JiraTracker);
});

test('a missing credential fails naming the environment variable, never its value', () => {
  expect(() => compose(jiraConfig(), { JIRA_EMAIL: 'bot@example.com' })).toThrow(ConfigError);
  expect(() => compose(jiraConfig(), { JIRA_EMAIL: 'bot@example.com' })).toThrow(/JIRA_TOKEN/);
  expect(() => compose(jiraConfig(), { JIRA_EMAIL: '', JIRA_TOKEN: 'tok' })).toThrow(/JIRA_EMAIL/);
});

test('GitHub as an app: the key is named by variable, and a missing or wrong one is said without being shown', () => {
  const withApp = (app: Record<string, unknown>) => ({
    ...loadConfig(DEMO),
    sourceControl: GitHubConfigSchema.parse({ kind: 'github', app: { appId: '1', ...app }, repos: ['a/b'] }),
  });
  const config = withApp({ privateKeyEnv: 'GH_APP_KEY' });
  expect(() => compose(config, {})).toThrow(ConfigError);
  expect(() => compose(config, {})).toThrow(
    'The environment variable GH_APP_KEY is not set. (sourceControl.app.privateKeyEnv)',
  );
  const notAKey = '0123456789abcdef0123456789abcdef01234567';
  const refused = (() => {
    try {
      compose(config, { GH_APP_KEY: notAKey });
    } catch (error) {
      return error as Error;
    }
    throw new Error('nothing was refused');
  })();
  expect(refused).toBeInstanceOf(ConfigError);
  expect(refused.message).toMatch(
    /GH_APP_KEY does not hold an RSA private key.*\(sourceControl\.app\.privateKeyEnv\)/,
  );
  expect(refused.message).not.toContain(notAKey);

  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs1', format: 'pem' })
    .toString();
  expect(compose(config, { GH_APP_KEY: pem }).sourceControl).toBeInstanceOf(GitHubSourceControl);
  expect(() => compose(withApp({ privateKeyFileEnv: 'GH_APP_KEY_FILE' }), {})).toThrow(
    /GH_APP_KEY_FILE is not set\. \(sourceControl\.app\.privateKeyFileEnv\)/,
  );
});

test('demo mode with a real tracker is refused: demo switches safety checks off', () => {
  expect(() => assertSafeToServe(jiraConfig(true))).toThrow(/demo/);
  expect(() => assertSafeToServe(jiraConfig(false))).not.toThrow();
});

test('no agent by default; a command agent when the config names one', () => {
  const base = loadConfig(DEMO);
  expect(base.agent).toEqual({ kind: 'none' });
  expect(compose(base).agent).toBeNull();
  const withAgent = compose({
    ...base,
    agent: {
      kind: 'command',
      command: ['agy', '-p', '{prompt}'],
      timeoutMs: 1000,
      env: [],
      maxOutputBytes: 1000,
    },
  });
  expect(withAgent.agent).not.toBeNull();
});

test('a trusted-proxy identity is built from config, and is safe on any host', () => {
  const base = loadConfig(DEMO);
  const config = {
    ...base,
    demo: false,
    server: { host: '0.0.0.0', port: 4400 },
    identity: TrustedProxyIdentityConfigSchema.parse({
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    }),
  };
  expect(() => assertSafeToServe(config)).not.toThrow();
  expect(compose(config).identity).toBeInstanceOf(TrustedProxyIdentity);
});

test('an aws-alb identity is read from a config file, built, and safe on any host', () => {
  const base = loadConfig(DEMO);
  const identity = RangefinderConfigSchema.shape.identity.parse({
    kind: 'aws-alb',
    loadBalancerArn:
      'arn:aws:elasticloadbalancing:ap-southeast-2:123456789012:loadbalancer/app/my-alb/50dc6c495c0c9188',
    issuer: 'https://idp.example',
  });
  const config = { ...base, demo: false, server: { host: '0.0.0.0', port: 4400 }, identity };
  expect(() => assertSafeToServe(config)).not.toThrow();
  expect(compose(config).identity).toBeInstanceOf(AwsAlbIdentity);
});

test('an oidc identity reads its secrets from the named variables, and says which is missing or short', () => {
  const base = loadConfig(DEMO);
  const identity = RangefinderConfigSchema.shape.identity.parse({
    kind: 'oidc',
    issuer: 'https://idp.example',
    clientId: 'rf',
    clientSecretEnv: 'RF_CLIENT_SECRET',
    sessionSecretEnv: 'RF_SESSION_SECRET',
    redirectUri: 'https://rf.example/auth/callback',
  });
  const config = { ...base, demo: false, server: { host: '0.0.0.0', port: 4400 }, identity };
  const env = { RF_CLIENT_SECRET: 'client-secret', RF_SESSION_SECRET: 'x'.repeat(40) };
  const built = compose(config, env);
  expect(built.signIn).not.toBeNull();
  expect(built.identity).toBe(built.signIn);
  expect(() => compose(config, { RF_SESSION_SECRET: env.RF_SESSION_SECRET })).toThrow(/RF_CLIENT_SECRET/);
  expect(() => compose(config, { ...env, RF_SESSION_SECRET: 'short' })).toThrow(/at least 32/);
  try {
    compose(config, { ...env, RF_SESSION_SECRET: 'short' });
  } catch (error) {
    expect(String(error)).not.toContain('short\n');
  }
});

test('oidc needs a callback address from somewhere', () => {
  const base = loadConfig(DEMO);
  const identity = {
    kind: 'oidc',
    issuer: 'https://idp.example',
    clientId: 'rf',
    clientSecretEnv: 'A',
    sessionSecretEnv: 'B',
  };
  expect(() => RangefinderConfigSchema.parse({ ...base, identity })).toThrow(/server.publicUrl/);
  expect(
    RangefinderConfigSchema.parse({
      ...base,
      identity,
      server: { ...base.server, publicUrl: 'https://rf.example' },
    }).identity.kind,
  ).toBe('oidc');
});

test('no notifier by default; a webhook notifier reads its address from the named variable', () => {
  const base = loadConfig(DEMO);
  expect(compose(base).notifier).toBeNull();
  const config = {
    ...base,
    notifier: { kind: 'webhook' as const, urlEnv: 'CHAT_HOOK', format: 'slack' as const, timeoutMs: 1000 },
  };
  expect(compose(config, { CHAT_HOOK: 'https://hooks.example/abc' }).notifier).not.toBeNull();
  expect(() => compose(config, {})).toThrow(ConfigError);
  expect(() => compose(config, {})).toThrow(/CHAT_HOOK/);
  expect(() => compose(config, { CHAT_HOOK: 'http://hooks.example/secret-path' })).toThrow(ConfigError);
  try {
    compose(config, { CHAT_HOOK: 'http://hooks.example/secret-path' });
  } catch (error) {
    expect(String(error)).not.toContain('secret-path');
  }
});

test("board limits come from config, with the book's defaults", () => {
  expect(loadConfig(DEMO).board.limits).toMatchObject({ ready: 2, 'in-build': null, 'in-testing': 2 });
  expect(loadConfig(DEMO).board.staleAfterDays).toBe(3);
});

test('released work is listed for fourteen days unless the config says otherwise, from 1 to 90', () => {
  const base = loadConfig(DEMO);
  expect(base.board.releasedWithinDays).toBe(14);
  const withDays = (releasedWithinDays: unknown) =>
    RangefinderConfigSchema.parse({ ...base, board: { releasedWithinDays } }).board.releasedWithinDays;
  expect(withDays(30)).toBe(30);
  for (const bad of [0, 91, 2.5, '14']) expect(() => withDays(bad)).toThrow();
});

test('In delivery has no limit unless the config gives one, a whole number from 1 to 1000', () => {
  const base = loadConfig(DEMO);
  expect(base.board.upstreamLimit).toBeNull();
  const withLimit = (upstreamLimit: unknown) =>
    RangefinderConfigSchema.parse({ ...base, board: { upstreamLimit } }).board.upstreamLimit;
  expect(withLimit(4)).toBe(4);
  expect(withLimit(null)).toBeNull();
  for (const bad of [0, 1001, 2.5, '4']) expect(() => withLimit(bad)).toThrow();
});

test('the Jira config takes the upstream stages, by status and by label, and refuses a label for any other stage', () => {
  const tracker = {
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: {
      Proposed: 'proposed',
      'Being Sliced': 'being-sliced',
      Committed: 'committed',
      Closed: 'closed',
    },
  };
  const base = loadConfig(DEMO);
  const parse = (extra: Record<string, unknown>) =>
    RangefinderConfigSchema.safeParse({ ...base, demo: false, tracker: { ...tracker, ...extra } });
  expect(parse({}).success).toBe(true);
  expect(parse({ stageLabels: { committed: 'rf-committed', closed: 'rf-closed' } }).success).toBe(true);
  expect(parse({ stageLabels: { ready: 'rf-ready' } }).success).toBe(false);
});

test('the Jira status map takes the stage in release testing', () => {
  const tracker = {
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: { Deployed: 'deployed', Done: 'released' },
  };
  const config = RangefinderConfigSchema.parse({ ...loadConfig(DEMO), demo: false, tracker });
  expect(config.tracker.kind === 'jira' && config.tracker.statusMap['Deployed']).toBe('deployed');
  // It is done for the team, so it is not a column a limit can be set on.
  expect(() =>
    RangefinderConfigSchema.parse({ ...loadConfig(DEMO), board: { limits: { deployed: 2 } } }),
  ).toThrow();
});

test('the demo is dated from the day it is started, so it always has recent and old released work', async () => {
  vi.useFakeTimers({ now: new Date('2031-07-15T13:00:00.000Z') });
  try {
    const { tracker, config } = compose(loadConfig(DEMO));
    const releasedIn = async (withinDays: number) =>
      (await tracker.listSlices({ released: { withinDays } })).slices
        .filter((s) => s.stage === 'released')
        .map((s) => s.key);
    expect(await releasedIn(config.board.releasedWithinDays)).toEqual(['QUOTE-6']);
    expect(await releasedIn(90)).toEqual(['QUOTE-1', 'QUOTE-6']);
    // The work in flight is days old, not years: some of it stale, most of it not.
    const DAY = 24 * 60 * 60 * 1000;
    const ages = (await tracker.listSlices({})).slices.map(
      (s) => (Date.now() - Date.parse(s.updatedAt ?? '')) / DAY,
    );
    expect(Math.max(...ages)).toBeLessThan(30);
    expect(ages.some((age) => age >= config.board.staleAfterDays)).toBe(true);
    expect(ages.some((age) => age < 1)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test('tracker "none" reads as an empty tracker and can never be written to', async () => {
  const deps = compose({ ...loadConfig(DEMO), tracker: { kind: 'none' }, demo: false });
  // Asked for released work too, it still has none.
  expect(await deps.tracker.listSlices({ released: { withinDays: 14 } })).toEqual({
    slices: [],
    problems: [],
  });
  expect(await deps.tracker.listSlices({})).toEqual({ slices: [], problems: [] });
  expect(await deps.tracker.getSlice('CLAIM-1')).toBeNull();
  expect(await deps.tracker.getFeature('CLAIM-100')).toBeNull();
  expect(await deps.tracker.listTasks('CLAIM-1')).toEqual({ tasks: [], problems: [] });
  expect(await deps.tracker.listTasksFor(['CLAIM-1'])).toEqual({ tasks: [], problems: [] });
  expect(deps.trackerWriter).toBeNull();
});

test('a team cannot be set with no tracker to ask about teams', () => {
  expect(() =>
    RangefinderConfigSchema.parse({
      ...loadConfig(DEMO),
      tracker: { kind: 'none' },
      demo: false,
      defaultTeam: 'claims',
    }),
  ).toThrow(/defaultTeam/);
});

const scheduled = (over: Record<string, unknown> = {}) => ({
  ...loadConfig(DEMO),
  notifier: { kind: 'webhook', urlEnv: 'CHAT_WEBHOOK', format: 'slack' },
  schedule: { boardSummary: { at: '08:45', timeZone: 'Australia/Melbourne' } },
  ...over,
});

test('a schedule for the board summary defaults to working days', () => {
  const config = RangefinderConfigSchema.parse(scheduled());
  expect(config.schedule.boardSummary?.days).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
  expect(RangefinderConfigSchema.parse(loadConfig(DEMO)).schedule).toEqual({});
});

test('a schedule with nowhere to post, or with the board switched off, is refused', () => {
  expect(() => RangefinderConfigSchema.parse(scheduled({ notifier: { kind: 'none' } }))).toThrow(/notifier/);
  expect(() =>
    RangefinderConfigSchema.parse(
      scheduled({ modules: { plan: false, review: false, boardSummary: false } }),
    ),
  ).toThrow(/boardSummary/);
});

test.each([
  { at: '8:45', timeZone: 'Australia/Melbourne' },
  { at: '24:00', timeZone: 'Australia/Melbourne' },
  { at: '08:45', timeZone: 'Mars/Olympus' },
  { at: '08:45', timeZone: 'Australia/Melbourne', days: [] },
  { at: '08:45', timeZone: 'Australia/Melbourne', days: ['someday'] },
  { at: '08:45' },
])('a schedule that could never run is refused: %j', (boardSummary) => {
  expect(() => RangefinderConfigSchema.parse(scheduled({ schedule: { boardSummary } }))).toThrow();
});

test('a schedule with no tracker to summarise is refused', () => {
  expect(() => RangefinderConfigSchema.parse(scheduled({ tracker: { kind: 'none' }, demo: false }))).toThrow(
    /tracker/,
  );
});

test('a Teams notifier is built from config and the named variable, and the address is never echoed', () => {
  const config = RangefinderConfigSchema.parse({
    ...loadConfig(DEMO),
    notifier: { kind: 'teams', urlEnv: 'TEAMS_WEBHOOK' },
  });
  const deps = compose(config, { TEAMS_WEBHOOK: 'https://example.invalid/workflows/abc?sig=secret-sig' });
  expect(deps.notifier).toBeInstanceOf(TeamsNotifier);
  expect(() => compose(config, {})).toThrow(/TEAMS_WEBHOOK/);
  try {
    compose(config, { TEAMS_WEBHOOK: 'http://example.invalid/workflows/abc?sig=secret-sig' });
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    expect(String((error as Error).message)).not.toContain('secret-sig');
  }
});

test('the public address must be an https origin, and nothing else', () => {
  const withUrl = (publicUrl: string) =>
    RangefinderConfigSchema.parse({
      ...loadConfig(DEMO),
      server: { host: '127.0.0.1', port: 4400, publicUrl },
    });
  expect(withUrl('https://rangefinder.example').server.publicUrl).toBe('https://rangefinder.example');
  for (const bad of [
    'http://rangefinder.example',
    'https://rangefinder.example/path',
    'https://u:p@rangefinder.example',
    'rangefinder.example',
  ]) {
    expect(() => withUrl(bad)).toThrow(/publicUrl/);
  }
});

test('the default team must be a team name: not "*", and with no stray spaces', () => {
  for (const bad of ['*', ' Claims ', 'a\nb']) {
    expect(() => RangefinderConfigSchema.parse({ ...loadConfig(DEMO), defaultTeam: bad })).toThrow(
      /defaultTeam/,
    );
  }
  expect(RangefinderConfigSchema.parse({ ...loadConfig(DEMO), defaultTeam: 'Claims' }).defaultTeam).toBe(
    'Claims',
  );
});

test('an agent by preset, and an agent over a model API, are built from config', async () => {
  const base = loadConfig(DEMO);
  const parse = (agent: unknown) => RangefinderConfigSchema.parse({ ...base, agent });
  expect(compose(parse({ kind: 'command', preset: 'claude-code' })).agent).toBeInstanceOf(CommandAgent);
  const api = parse({ kind: 'api', provider: 'anthropic', model: 'some-model', apiKeyEnv: 'MODEL_KEY' });
  expect(compose(api, { MODEL_KEY: 'sk-a-key' }).agent).toBeInstanceOf(ApiAgent);
  const gateway = parse({
    kind: 'api',
    provider: 'openai-compatible',
    model: 'some-model',
    apiKeyEnv: 'MODEL_KEY',
    baseUrl: 'https://gateway.example/v1',
  });
  expect(compose(gateway, { MODEL_KEY: 'sk-a-key' }).agent).toBeInstanceOf(ApiAgent);
});

test('an API agent whose key is missing or malformed does not stop the rest: it is an agent that cannot answer', async () => {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    agent: { kind: 'api', provider: 'anthropic', model: 'some-model', apiKeyEnv: 'MODEL_KEY' },
  });
  for (const [env, problem] of [
    [{}, 'the environment variable MODEL_KEY (agent.apiKeyEnv) is not set'],
    [{ MODEL_KEY: '' }, 'the environment variable MODEL_KEY (agent.apiKeyEnv) is not set'],
    [
      { MODEL_KEY: 'sk-SECRET with spaces' },
      'the environment variable MODEL_KEY (agent.apiKeyEnv) does not hold an API key: a key is one line of plain characters with no spaces',
    ],
  ] as const) {
    // The tracker, the board and the rules-only half of every check need no model.
    const deps = compose(config, env);
    expect((await deps.tracker.listSlices({})).slices.length).toBeGreaterThan(0);
    expect(deps.agent).toBeInstanceOf(UnconfiguredAgent);
    expect((deps.agent as UnconfiguredAgent).problem).toBe(problem);
    const error = await deps.agent?.run({ prompt: 'p' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    const failure = agentFailureOf(error);
    expect(failure?.code).toBe('not_configured');
    expect(failure?.message).toBe(problem);
    expect(`${String(error)} ${failure?.stack}`).not.toContain('SECRET');
  }
});

test('a command agent whose named variable is unset is built all the same: the variable is simply not passed', () => {
  const config = RangefinderConfigSchema.parse({
    ...loadConfig(DEMO),
    agent: { kind: 'command', command: ['my-agent'], env: ['NOT_SET_ANYWHERE'] },
  });
  expect(compose(config, {}).agent).toBeInstanceOf(CommandAgent);
});

test('with stories shown together and writes on, a writer is built that goes by the reader’s grouping', async () => {
  const base = jiraConfig();
  const config = {
    ...base,
    tracker: {
      ...base.tracker,
      writes: { enabled: true },
      platformStories: { platforms: { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } } },
    },
  };
  const deps = compose(config, { JIRA_EMAIL: 'bot@example.com', JIRA_TOKEN: 'tok' });
  // The two settings are no longer refused together.
  expect(deps.trackerWriter).not.toBeNull();
});

test('the sample is dated from the clock compose is given: two built with one clock hold the same notes to the millisecond, and one built later by the real clock does not shift them', async () => {
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true, release: true, operate: true },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  });
  const AT = new Date('2026-11-27T10:00:00.123Z');
  const flag = async (deps: ReturnType<typeof compose>) =>
    (await deps.tracker.getNote('QUOTE-3', 'flag'))?.text ?? '';
  const first = compose(config, {}, { clock: { now: () => AT } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = compose(config, {}, { clock: { now: () => AT } });
  expect(await flag(first)).toContain('"rung":"off"');
  expect(await flag(second)).toBe(await flag(first));
  expect(first.clock.now()).toEqual(AT);
  // Through composeLive too, whose injected clock is in milliseconds.
  const live = composeLive(config, {}, { now: () => AT.getTime() });
  expect(await flag(live.deps())).toBe(await flag(first));
  // With no clock given it is dated from the real one, as before.
  const real = compose(config, {});
  expect(await flag(real)).not.toBe(await flag(first));
  expect(Math.abs(real.clock.now().getTime() - Date.now())).toBeLessThan(5000);
});

test('a different model for the second check at the highest tier is only there when the config names one, and is built like any agent', async () => {
  const base = loadConfig(DEMO);
  expect(base.review.disprove.highTierAgent).toBeUndefined();
  expect(compose(base).disproveAgentAtHigh).toBeUndefined();
  const config = {
    ...base,
    review: {
      ...base.review,
      disprove: {
        ...base.review.disprove,
        highTierAgent: {
          kind: 'command' as const,
          command: ['other-agent', '-p', '{prompt}'],
          timeoutMs: 1000,
          env: [],
          maxOutputBytes: 1000,
        },
      },
    },
  };
  const deps = compose(config);
  expect(deps.disproveAgentAtHigh).toBeInstanceOf(CommandAgent);
  // The ordinary agent is untouched.
  expect(deps.agent).toBeNull();
  // One that cannot be built does not stop the server: it never answers, and says why without the key.
  const api = {
    ...config,
    review: {
      ...config.review,
      disprove: {
        ...config.review.disprove,
        highTierAgent: {
          kind: 'api' as const,
          provider: 'anthropic' as const,
          model: 'a-different-model',
          apiKeyEnv: 'HIGH_TIER_KEY',
        },
      },
    },
  };
  const parsed = RangefinderConfigSchema.parse(JSON.parse(JSON.stringify(api)));
  expect(compose(parsed, {}).disproveAgentAtHigh).toBeInstanceOf(UnconfiguredAgent);
  expect((compose(parsed, {}).disproveAgentAtHigh as UnconfiguredAgent).problem).toMatch(
    /review\.disprove\.highTierAgent\.apiKeyEnv/,
  );
  expect(compose(parsed, { HIGH_TIER_KEY: 'sk-x' }).disproveAgentAtHigh).toBeInstanceOf(ApiAgent);
});

test('the setting for the second check takes only an agent that can be run, and rejects a misspelt key', () => {
  const base = loadConfig(DEMO);
  const raw = JSON.parse(JSON.stringify(base));
  raw.review.disprove.highTierAgent = { kind: 'none' };
  expect(() => RangefinderConfigSchema.parse(raw)).toThrow();
  raw.review.disprove.highTierAgent = undefined;
  raw.review.disprove.highTierAgnet = { kind: 'api' };
  expect(() => RangefinderConfigSchema.parse(raw)).toThrow();
});

test('a config file alone cannot use the platform sign-in: it is made by the deployment that serves sign-up', () => {
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: false },
    tracker: { kind: 'none' },
    identity: { kind: 'platform' },
    admins: ['ada@acme.example'],
  });
  expect(() => compose(config)).toThrow(ConfigError);
  expect(() => compose(config)).toThrow(/identity\.kind platform is for a tenant of a platform deployment/);
  const given = { identity: { identify: async () => null }, signIn: null };
  expect(compose(config, {}, { platformSignIn: given }).identity).toBe(given.identity);
});
