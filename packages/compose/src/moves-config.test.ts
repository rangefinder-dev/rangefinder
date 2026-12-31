import { expect, test } from 'vitest';
import { compose, makeTracker } from './compose.js';
import { RangefinderConfigSchema } from './config.js';
import { movesOf } from './moves.js';

const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const local = { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } };
const jira = (moves?: unknown) => ({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { Backlog: 'backlog' },
  ...(moves === undefined ? {} : { moves }),
});
const store = { path: '/data/rangefinder-store.db', keyEnv: 'RANGEFINDER_STORE_KEY' };
const raw = (root: Record<string, unknown>) => ({
  modules: { plan: false, review: false, boardSummary: true },
  identity: proxy,
  server: { host: '0.0.0.0', port: 4400 },
  ...root,
});
const problems = (config: unknown): string =>
  (RangefinderConfigSchema.safeParse(config).error?.issues ?? [])
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
const env = { JIRA_EMAIL: 'bot@example.com', JIRA_TOKEN: 'MARKER-shared-token-1c1c' };

test('left out, or not enabled, moves are off and nothing is built for them', () => {
  for (const moves of [undefined, {}, { enabled: false, useConfiguredAccount: true }]) {
    const config = RangefinderConfigSchema.parse(raw({ tracker: jira(moves), store }));
    expect(movesOf(config)).toBeNull();
    const made = makeTracker(config, env);
    expect(made.trackerMoves).toBeNull();
    expect(made.configuredAccount).toBeNull();
  }
  expect(compose(RangefinderConfigSchema.parse(raw({ tracker: jira() })), env).trackerMoves).toBeNull();
});

test("moves on a shared server need a store to keep each person's connection in", () => {
  expect(problems(raw({ tracker: jira({ enabled: true }) }))).toContain('tracker.moves: needs a store');
  expect(problems(raw({ tracker: jira({ enabled: true }), store }))).toBe('');
  const config = RangefinderConfigSchema.parse(raw({ tracker: jira({ enabled: true }), store }));
  expect(movesOf(config)).toMatchObject({ enabled: true, perMinute: 60 });
  const made = makeTracker(config, env);
  expect(made.trackerMoves).not.toBeNull();
  // The account the config names is never handed to anything that moves.
  expect(made.configuredAccount).toBeNull();
});

test('the configured account may move only for the one local person: with any other identity it is a config error', () => {
  expect(problems(raw({ tracker: jira({ enabled: true, useConfiguredAccount: true }), store }))).toContain(
    'tracker.moves.useConfiguredAccount: is only for identity.kind local',
  );
  const own = raw({
    tracker: jira({ enabled: true, useConfiguredAccount: true }),
    identity: local,
    server: { host: '127.0.0.1', port: 4400 },
  });
  // On their own machine, with the configured account, no store is needed: nothing is kept.
  expect(problems(own)).toBe('');
  const made = makeTracker(RangefinderConfigSchema.parse(own), env);
  expect(made.trackerMoves).not.toBeNull();
  expect(made.configuredAccount).not.toBeNull();
});

test('a config that got past the check is still given no configured account unless identity is local', () => {
  const config = RangefinderConfigSchema.parse(raw({ tracker: jira({ enabled: true }), store }));
  // As if the check had been skipped: the flag is forced on beside a proxy identity.
  const forced = {
    ...config,
    tracker: { ...config.tracker, moves: { ...movesOf(config), useConfiguredAccount: true } },
  } as typeof config;
  expect(makeTracker(forced, env).configuredAccount).toBeNull();
});

test("the sample data has no accounts: its moves are the one local person's, and say so in the file", () => {
  expect(problems(raw({ tracker: { kind: 'memory', moves: { enabled: true } }, identity: local }))).toContain(
    'tracker.moves.useConfiguredAccount: must be true for the sample data',
  );
  const demo = raw({
    tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } },
    identity: local,
    demo: true,
  });
  expect(problems(demo)).toBe('');
  const made = makeTracker(RangefinderConfigSchema.parse(demo), {});
  expect(made.trackerMoves).not.toBeNull();
  expect(problems({ ...demo, identity: proxy, demo: false })).toContain('is only for identity.kind local');
});

test('tracker.moves takes no setting it does not know', () => {
  expect(problems(raw({ tracker: jira({ enabled: true, schedule: 'nightly' }), store }))).toContain(
    'tracker.moves',
  );
  expect(problems(raw({ tracker: { kind: 'none', moves: { enabled: true } } }))).not.toBe('');
});

test("while moves are on, the labels that say a stage are the file's alone: a stored value is left out and said", async () => {
  const { effectiveConfig } = await import('./settings.js');
  const stored = {
    overrides: [
      {
        key: 'tracker.stageLabels',
        value: { committed: 'everyone-watches-this' },
        by: { name: 'Ada', email: 'ada@example.com' },
        at: '2026-11-24T00:00:00.000Z',
      },
    ],
    problems: [],
  };
  const fileLabels = { committed: 'rf-committed' };
  const on = RangefinderConfigSchema.parse(
    raw({ tracker: { ...jira({ enabled: true }), stageLabels: fileLabels }, store }),
  );
  const held = effectiveConfig(on, stored);
  // For reading as well as for moving: the boards and a move go by the same labels.
  expect(held.config.tracker.kind === 'jira' && held.config.tracker.stageLabels).toEqual(fileLabels);
  expect(held.problems).toEqual([
    { key: 'tracker.stageLabels', message: 'is changed in the app but does not apply here' },
  ]);
  const setting = held.settings.find((one) => one.key === 'tracker.stageLabels');
  expect(setting).toMatchObject({ applies: false, source: 'file', value: null });
  expect(setting?.whyNot).toBe(
    'It is set in the config file while moves are on (tracker.moves): a move writes these labels to Jira as the person who makes it, so which labels they are is not something the app can change. The config file has: committed is rf-committed.',
  );
  // With moves off it is a setting like any other, as it was.
  const off = RangefinderConfigSchema.parse(raw({ tracker: { ...jira(), stageLabels: fileLabels }, store }));
  const before = effectiveConfig(off, stored);
  expect(before.config.tracker.kind === 'jira' && before.config.tracker.stageLabels).toEqual({
    committed: 'everyone-watches-this',
  });
  expect(before.problems).toEqual([]);
});

test('the labels the file has are said by the stage as it is now written: selected', async () => {
  const { effectiveConfig } = await import('./settings.js');
  for (const spelling of ['being-shaped', 'being-sliced']) {
    const on = RangefinderConfigSchema.parse(
      raw({ tracker: { ...jira({ enabled: true }), stageLabels: { [spelling]: 'rf-shaping' } }, store }),
    );
    const setting = effectiveConfig(on, { overrides: [], problems: [] }).settings.find(
      (one) => one.key === 'tracker.stageLabels',
    );
    expect(setting?.whyNot).toMatch(/The config file has: selected is rf-shaping\.$/);
  }
});

test('every other setting the app can change is still one with moves on', async () => {
  const { effectiveConfig } = await import('./settings.js');
  const on = RangefinderConfigSchema.parse(
    raw({ tracker: { ...jira({ enabled: true }), defects: {} }, store }),
  );
  const applies = effectiveConfig(on, { overrides: [], problems: [] })
    .settings.filter((setting) => setting.applies)
    .map((setting) => setting.key);
  expect(applies).toEqual([
    'board.limits',
    'board.releasedWithinDays',
    'board.upstreamLimit',
    'board.selectedLimit',
    'board.shapedLimit',
    'board.reviewLimit',
    'tracker.defects.urgentPriorities',
    'tracker.statusMap',
    'tracker.owningTeamField',
    'tracker.flaggedField',
    'tracker.sliceOwnerField',
    'tracker.teamIds',
    'operate.mainLine',
    'agentJobs.maxConcurrent',
    'agentJobs.retentionDays',
    'agentJobs.paused',
    'onboarding.dismissed',
    'api.tokenMaxDays',
    'api.defaultRatePerMinute',
    'scim.memberGroups',
    'scim.viewerGroups',
    'scim.maxPeople',
    'tenantTelemetry',
    'auditLog.retentionDays',
    'auditLog.stream',
  ]);
});

test('authoring is off by default, and switching it on needs moves on too', () => {
  const withAuthoring = (authoring: unknown, moves?: unknown) =>
    raw({ tracker: { ...jira(moves), authoring }, store });
  expect(RangefinderConfigSchema.safeParse(raw({ tracker: jira(), store })).success).toBe(true);
  expect(RangefinderConfigSchema.safeParse(withAuthoring({ enabled: false })).success).toBe(true);
  expect(problems(withAuthoring({ enabled: true }))).toContain('tracker.authoring.enabled');
  expect(RangefinderConfigSchema.safeParse(withAuthoring({ enabled: true }, { enabled: true })).success).toBe(
    true,
  );
  expect(
    RangefinderConfigSchema.safeParse(withAuthoring({ enabled: true, extra: 1 }, { enabled: true })).success,
  ).toBe(false);
});

const oauth = {
  clientId: 'client-1',
  clientSecretEnv: 'ATLASSIAN_SECRET',
  cloudId: '11111111-2222-3333-4444-555555555555',
};

test('connecting with Atlassian needs a callback, a store and a Jira tracker, and names its secret only', () => {
  const withOauth = (extra: Record<string, unknown> = {}) =>
    raw({ tracker: jira({ enabled: true, oauth: { ...oauth, ...extra } }), store });
  expect(problems(withOauth())).toContain('tracker.moves.oauth.redirectUri: is needed');
  expect(problems(withOauth({ redirectUri: 'https://rf.example/api/connection/oauth/callback' }))).toBe('');
  expect(problems(withOauth({ redirectUri: 'http://localhost:4400/api/connection/oauth/callback' }))).toBe(
    '',
  );
  expect(problems(withOauth({ redirectUri: 'http://rf.example/api/connection/oauth/callback' }))).toContain(
    'redirectUri',
  );
  expect(problems(withOauth({ redirectUri: 'https://rf.example/elsewhere' }))).toContain('redirectUri');
  expect(problems(withOauth({ clientSecret: 'a-secret-pasted-in-the-file' }))).not.toBe('');
  expect(
    problems(
      raw({
        tracker: jira({ enabled: true, oauth }),
        store,
        server: { host: '0.0.0.0', port: 4400, publicUrl: 'https://rf.example' },
      }),
    ),
  ).toBe('');
});

test('connecting with Atlassian builds a client from the secret the environment holds, and refuses to start without it', () => {
  const config = RangefinderConfigSchema.parse(
    raw({
      tracker: jira({
        enabled: true,
        oauth: { ...oauth, redirectUri: 'https://rf.example/api/connection/oauth/callback' },
      }),
      store,
    }),
  );
  expect(() => makeTracker(config, env)).toThrow(/ATLASSIAN_SECRET/);
  const made = makeTracker(config, { ...env, ATLASSIAN_SECRET: 'MARKER-client-secret-9c9c' });
  expect(made.trackerMoves?.oauth).not.toBeNull();
  const without = RangefinderConfigSchema.parse(raw({ tracker: jira({ enabled: true }), store }));
  expect(makeTracker(without, env).trackerMoves?.oauth).toBeNull();
});

const gh = (userAuth: unknown, extra: Record<string, unknown> = {}) =>
  raw({
    tracker: { kind: 'none' },
    sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['acme/app'], userAuth },
    ...extra,
  });
const ghAuth = { clientId: 'Iv23liabc123', clientSecretEnv: 'GITHUB_CLIENT_SECRET' };

test('connecting with GitHub needs a callback and a store, and names its secret only', () => {
  expect(problems(gh(ghAuth, { store }))).toContain('sourceControl.userAuth.redirectUri: is needed');
  expect(problems(gh(ghAuth))).toContain('sourceControl.userAuth: needs a store');
  const callback = 'https://rf.example/api/connection/github/callback';
  expect(problems(gh({ ...ghAuth, redirectUri: callback }, { store }))).toBe('');
  expect(
    problems(
      gh({ ...ghAuth, redirectUri: 'http://localhost:4400/api/connection/github/callback' }, { store }),
    ),
  ).toBe('');
  // The callback is this server's own path, over https (or localhost).
  expect(
    problems(gh({ ...ghAuth, redirectUri: 'http://rf.example/api/connection/github/callback' }, { store })),
  ).toContain('userAuth.redirectUri');
  expect(problems(gh({ ...ghAuth, redirectUri: 'https://rf.example/elsewhere' }, { store }))).toContain(
    'userAuth.redirectUri',
  );
  // A secret pasted where the variable's name belongs is refused, and is not repeated.
  const pasted = problems(gh({ ...ghAuth, clientSecretEnv: 'ghs_secret-value.123' }, { store }));
  expect(pasted).toContain('clientSecretEnv');
  expect(pasted).not.toContain('ghs_secret-value.123');
});

test('a public address stands in for the callback', () => {
  expect(problems(gh(ghAuth, { store, server: { publicUrl: 'https://rf.example' } }))).toBe('');
});

test('the Jira site’s id may be left out: it is read from tracker.baseUrl', () => {
  const { cloudId: _left, ...withoutId } = oauth;
  const callback = 'https://rf.example/api/connection/oauth/callback';
  expect(
    problems(
      raw({ tracker: jira({ enabled: true, oauth: { ...withoutId, redirectUri: callback } }), store }),
    ),
  ).toBe('');
  expect(
    problems(
      raw({
        tracker: jira({ enabled: true, oauth: { ...oauth, cloudId: 'x', redirectUri: callback } }),
        store,
      }),
    ),
  ).toContain('cloudId');
});
