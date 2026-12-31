import { PrometheusConfigSchema } from '@rangefinder-dev/adapter-observability';
import type { StoredOverride } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { isAdmin } from './admins.js';
import { PlanServerDraftConfigSchema, type RangefinderConfig, RangefinderConfigSchema } from './config.js';
import {
  effectiveConfig,
  hintOf,
  SETTING_KEYS,
  SETTINGS,
  settingSchemas,
  settingsAsConfig,
} from './settings.js';

const base = (over: Record<string, unknown> = {}): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
    ...over,
  });
const jira = (tracker: Record<string, unknown> = {}): RangefinderConfig =>
  base({
    tracker: {
      kind: 'jira',
      baseUrl: 'https://example.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap: { 'To Do': 'ready' },
      ...tracker,
    },
  });
const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const ada = { name: 'Ada', email: 'ada@example.com' };
const override = (key: string, value: unknown): StoredOverride => ({
  key,
  value,
  by: ada,
  at: '2026-11-24T09:00:00.000Z',
});
const none = { overrides: [], problems: [] };
const find = (settings: ReturnType<typeof effectiveConfig>['settings'], key: string) => {
  const found = settings.find((setting) => setting.key === key);
  if (!found) throw new Error(`no setting ${key}`);
  return found;
};

// --- the registry ---

test('the registry is exactly the settings that may be changed in the app', () => {
  expect([...SETTING_KEYS].sort()).toEqual([
    'agentJobs.documentCheck.postProposals',
    'agentJobs.maxConcurrent',
    'agentJobs.paused',
    'agentJobs.retentionDays',
    'api.defaultRatePerMinute',
    'api.tokenMaxDays',
    'auditLog.retentionDays',
    'auditLog.stream',
    'board.limits',
    'board.releasedWithinDays',
    'board.reviewLimit',
    'board.selectedLimit',
    'board.shapedLimit',
    'board.upstreamLimit',
    'members.domains',
    'members.emails',
    'observability.queries',
    'onboarding.dismissed',
    'operate.mainLine',
    'plan.serverDraft.gitSecret',
    'plan.serverDraft.model',
    'plan.serverDraft.repos',
    'prActions.merges',
    'prActions.statusCheck',
    'scim.maxPeople',
    'scim.memberGroups',
    'scim.viewerGroups',
    'sourceControl.repos',
    'tenantTelemetry',
    'tracker.defects.urgentPriorities',
    'tracker.flaggedField',
    'tracker.noteSigning.enabled',
    'tracker.owningTeamField',
    'tracker.sliceOwnerField',
    'tracker.stageLabels',
    'tracker.statusMap',
    'tracker.teamIds',
  ]);
});

test('every entry has a label, a one-line description, a schema and a form hint that is not the fallback', () => {
  for (const setting of SETTINGS) {
    expect(setting.label.length).toBeGreaterThan(2);
    expect(setting.description).not.toMatch(/\n/);
    expect(setting.description.length).toBeGreaterThan(10);
    expect((setting.hint ?? hintOf(setting.schema)).kind).not.toBe('json');
    expect(settingSchemas().get(setting.key)).toBe(setting.schema);
  }
});

test('every entry reads from a config what it writes to it', () => {
  const samples: Record<string, unknown> = {
    'board.limits': { ready: 2, 'in-build': null, 'in-review': 9, handover: 1, 'in-testing': 5 },
    'board.releasedWithinDays': 30,
    'board.upstreamLimit': 7,
    'board.selectedLimit': 3,
    'board.shapedLimit': 3,
    'board.reviewLimit': 4,
    'tracker.defects.urgentPriorities': ['Blocker'],
    'tracker.stageLabels': { committed: 'rf-committed' },
    'tracker.statusMap': { Parked: 'backlog', 'In Build': 'in-build' },
    'tracker.owningTeamField': 'customfield_10001',
    'tracker.flaggedField': 'customfield_10021',
    'tracker.sliceOwnerField': 'customfield_10030',
    'tracker.teamIds': { Payments: '4f2c' },
    'tracker.noteSigning.enabled': true,
    'sourceControl.repos': ['acme/web', 'acme/api'],
    'operate.mainLine': ['trunk'],
    'observability.queries': [
      { name: 'checkout-errors', label: 'Checkout error rate', query: 'up', unit: 'req/s', mode: 'range' },
    ],
    'plan.serverDraft.model': {
      provider: 'anthropic',
      baseUrl: 'https://api.model.example',
      model: 'some-model',
      keySecret: 'MODEL_KEY',
    },
    'plan.serverDraft.repos': { legacy: { url: 'https://git.example.com/acme/legacy' } },
    'plan.serverDraft.gitSecret': 'GIT_TOKEN',
    'onboarding.dismissed': true,
    'prActions.merges': true,
    'prActions.statusCheck': true,
    'members.emails': ['ada@acme.example', 'bob@acme.example'],
    'members.domains': ['acme.example'],
    'api.tokenMaxDays': 90,
    'api.defaultRatePerMinute': 120,
    'scim.memberGroups': ['builders'],
    'scim.viewerGroups': ['readers'],
    'scim.maxPeople': 2000,
    tenantTelemetry: {
      enabled: true,
      endpoint: 'https://collector.example.test:4318',
      headers: true,
      signals: { metrics: true, traces: false, logs: true },
      sampling: 0.25,
    },
    'agentJobs.maxConcurrent': 3,
    'agentJobs.retentionDays': 30,
    'agentJobs.paused': true,
    'agentJobs.documentCheck.postProposals': true,
    'auditLog.retentionDays': 90,
    'auditLog.stream': { enabled: true, kind: 'webhook', url: 'https://siem.example.test/audit' },
  };
  const config0 = {
    ...jira({ defects: {}, noteSigning: { keyEnv: 'NOTE_KEY' } }),
    sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['acme/old'] },
    observability: PrometheusConfigSchema.parse({
      kind: 'prometheus',
      baseUrl: 'https://metrics.example.com',
    }),
    store: { path: '/data/store.db', keyEnv: 'STORE_KEY' },
    plan: {
      serverDraft: PlanServerDraftConfigSchema.parse({
        dir: '/clones',
        allowedModelHosts: ['api.model.example'],
        allowedGitHosts: ['git.example.com'],
        allowedRepos: ['acme/*'],
      }),
    },
  };
  for (const setting of SETTINGS) {
    // The members lists are only there for a tenant that signs in through the platform.
    const config = setting.key.startsWith('members.')
      ? { ...config0, identity: { kind: 'platform' } }
      : setting.key === 'agentJobs.documentCheck.postProposals'
        ? {
            ...config0,
            documents: {
              kind: 'confluence',
              baseUrl: 'https://wiki.example.com',
              allowedSpaces: ['ENG'],
              emailEnv: 'E',
              tokenEnv: 'T',
            },
            plan: { draft: { checkouts: { web: '/work/web' } } },
            agentJobs: {
              documentCheck: {
                documents: [{ name: 'design', link: 'https://wiki.example.com/x', repos: ['web'] }],
              },
            },
          }
        : config0;
    expect(Object.keys(samples)).toContain(setting.key);
    const value = setting.schema.parse(samples[setting.key]);
    const written = setting.write(config, value);
    expect(setting.read(written)).toEqual({ value });
    // Nothing else moved, and the config given was not changed.
    expect(setting.read(config)).not.toEqual({ value });
    expect(RangefinderConfigSchema.safeParse(JSON.parse(JSON.stringify(written))).success).toBe(true);
  }
});

test('the form hints come from the schemas themselves', () => {
  const hints = Object.fromEntries(SETTINGS.map((setting) => [setting.key, hintOf(setting.schema)]));
  expect(hints['board.releasedWithinDays']).toEqual({ kind: 'number', min: 1, max: 90, nullable: false });
  expect(hints['board.upstreamLimit']).toEqual({ kind: 'number', min: 1, max: 1000, nullable: true });
  expect(hints['board.shapedLimit']).toEqual({ kind: 'number', min: 1, max: 1000, nullable: true });
  expect(hints['board.limits']).toEqual({
    kind: 'number-map',
    keys: ['ready', 'in-build', 'in-review', 'handover', 'in-testing'],
    min: 1,
    max: 1000,
    nullable: true,
  });
  expect(hints['tracker.defects.urgentPriorities']).toEqual({
    kind: 'text-list',
    maxItems: 10,
    maxLength: 100,
  });
  expect(hints['tracker.stageLabels']).toEqual({
    kind: 'text-map',
    keys: ['proposed', 'being-sliced', 'sliced', 'committed', 'closed'],
  });
  expect(hintOf(z.strictObject({ a: z.boolean() }))).toEqual({ kind: 'json' });
});

// --- the effective config ---

test("with nothing stored, every setting is the file's own", () => {
  const file = base({ board: { releasedWithinDays: 21 } });
  const { config, settings, problems } = effectiveConfig(file, none);
  expect(config).toEqual(file);
  expect(problems).toEqual([]);
  expect(find(settings, 'board.releasedWithinDays')).toMatchObject({
    value: 21,
    fileValue: 21,
    source: 'file',
    by: null,
    at: null,
    applies: true,
  });
});

test("limits changed in the app are the team's: none of them is called the book's suggestion", () => {
  const file = base({ board: { limits: { ready: 5 } } });
  expect(file.board.suggestedLimits).toEqual(['in-testing']);
  const { config } = effectiveConfig(file, {
    overrides: [
      override('board.limits', {
        ready: 6,
        'in-build': 4,
        'in-review': null,
        handover: null,
        'in-testing': 3,
      }),
    ],
    problems: [],
  });
  expect(config.board.suggestedLimits).toEqual([]);
  // Another setting changed in the app leaves what the file left unset as it was.
  const other = effectiveConfig(file, { overrides: [override('board.upstreamLimit', 4)], problems: [] });
  expect(other.config.board.suggestedLimits).toEqual(['in-testing']);
});

test('a stored value overrides the file, and says who changed it and when', () => {
  const file = base({ board: { releasedWithinDays: 21 } });
  const { config, settings } = effectiveConfig(file, {
    overrides: [override('board.releasedWithinDays', 5), override('board.upstreamLimit', 4)],
    problems: [],
  });
  expect(config.board.releasedWithinDays).toBe(5);
  expect(config.board.upstreamLimit).toBe(4);
  // The file's config is not touched: removing the override returns to it.
  expect(file.board.releasedWithinDays).toBe(21);
  expect(find(settings, 'board.releasedWithinDays')).toMatchObject({
    value: 5,
    fileValue: 21,
    source: 'app',
    by: ada,
    at: '2026-11-24T09:00:00.000Z',
  });
  expect(find(settings, 'board.limits').source).toBe('file');
});

test("only the registry's own keys are ever changed, whatever a store holds", () => {
  const file = jira({ defects: {} });
  const { config, problems } = effectiveConfig(file, {
    overrides: [
      override('server.port', 1),
      override('demo', true),
      override('tracker.writes.enabled', true),
      override('tracker', { kind: 'memory' }),
      override('admins', ['mallory@example.com']),
      override('__proto__', { polluted: true }),
      override('constructor', {}),
      override('board', { limits: {} }),
      override('board.limits.ready', 1),
    ],
    problems: [],
  });
  expect(config).toEqual(file);
  expect(problems).toHaveLength(9);
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
});

test('a stored value that does not fit is left out here too, even if a store let it through', () => {
  const file = base();
  const { config, problems } = effectiveConfig(file, {
    overrides: [
      override('board.releasedWithinDays', 100_000),
      override('board.limits', { ready: 2, extra: 1 }),
    ],
    problems: [{ key: 'board.upstreamLimit', message: 'no longer fits the setting' }],
  });
  expect(config).toEqual(file);
  expect(problems.map((problem) => problem.key).sort()).toEqual([
    'board.limits',
    'board.releasedWithinDays',
    'board.upstreamLimit',
  ]);
});

test('the Jira settings apply to a Jira tracker and are built into its config', () => {
  const file = jira({ defects: {}, stageLabels: { proposed: 'rf-proposed' } });
  const { config, settings } = effectiveConfig(file, {
    overrides: [
      override('tracker.defects.urgentPriorities', ['Blocker']),
      override('tracker.stageLabels', { committed: 'rf-committed' }),
    ],
    problems: [],
  });
  if (config.tracker.kind !== 'jira') throw new Error('not jira');
  expect(config.tracker.defects).toEqual({ issueType: 'Bug', urgentPriorities: ['Blocker'] });
  expect(config.tracker.stageLabels).toEqual({ committed: 'rf-committed' });
  // Everything else about the connection is the file's.
  expect({ ...config.tracker, defects: undefined, stageLabels: undefined }).toEqual({
    ...file.tracker,
    defects: undefined,
    stageLabels: undefined,
  });
  expect(find(settings, 'tracker.stageLabels')).toMatchObject({
    fileValue: { proposed: 'rf-proposed' },
    value: { committed: 'rf-committed' },
  });
});

test('the status map applies to an Azure Boards tracker too, and the Jira-only settings say they do not', () => {
  const file = base({
    tracker: {
      kind: 'azure-boards',
      baseUrl: 'https://dev.azure.com/example-org',
      project: 'Claims',
      tokenEnv: 'AZ_TOKEN',
      statusMap: { New: 'proposed' },
    },
  });
  const { config, settings } = effectiveConfig(file, {
    overrides: [override('tracker.statusMap', { New: 'proposed', Active: 'in-build' })],
    problems: [],
  });
  if (config.tracker.kind !== 'azure-boards') throw new Error('not azure boards');
  expect(config.tracker.statusMap).toEqual({ New: 'proposed', Active: 'in-build' });
  expect(find(settings, 'tracker.statusMap')).toMatchObject({
    fileValue: { New: 'proposed' },
    value: { New: 'proposed', Active: 'in-build' },
  });
  expect(find(settings, 'tracker.stageLabels').whyNot).toMatch(/Jira/);
});

test('the status map applies to a Jira Server tracker too, and the Jira Cloud only settings say they do not', () => {
  const file = base({
    tracker: {
      kind: 'jira-server',
      baseUrl: 'https://jira.example.com',
      projectKey: 'CLAIM',
      tokenEnv: 'JS_TOKEN',
      statusMap: { Open: 'proposed' },
    },
  });
  const { config, settings } = effectiveConfig(file, {
    overrides: [override('tracker.statusMap', { Open: 'proposed', 'In Progress': 'in-build' })],
    problems: [],
  });
  if (config.tracker.kind !== 'jira-server') throw new Error('not jira server');
  expect(config.tracker.statusMap).toEqual({ Open: 'proposed', 'In Progress': 'in-build' });
  expect(find(settings, 'tracker.statusMap')).toMatchObject({
    fileValue: { Open: 'proposed' },
    value: { Open: 'proposed', 'In Progress': 'in-build' },
  });
  expect(find(settings, 'tracker.stageLabels').whyNot).toMatch(/Jira/);
});

test('a kept tracker.stageLabels that names the stage being-shaped is read as the one setting; the form still has one box for it', () => {
  for (const spelling of ['being-shaped', 'being-sliced']) {
    const { config, settings, problems } = effectiveConfig(jira(), {
      overrides: [override('tracker.stageLabels', { [spelling]: 'rf-shaping', committed: 'rf-committed' })],
      problems: [],
    });
    expect(problems).toEqual([]);
    expect(config.tracker.kind === 'jira' && config.tracker.stageLabels).toEqual({
      'being-sliced': 'rf-shaping',
      committed: 'rf-committed',
    });
    expect(find(settings, 'tracker.stageLabels')).toMatchObject({
      source: 'app',
      value: { 'being-sliced': 'rf-shaping', committed: 'rf-committed' },
      hint: { kind: 'text-map', keys: ['proposed', 'being-sliced', 'sliced', 'committed', 'closed'] },
    });
  }
  // Both at once is still left out and said.
  const both = effectiveConfig(jira(), {
    overrides: [override('tracker.stageLabels', { 'being-shaped': 'a', 'being-sliced': 'b' })],
    problems: [],
  });
  expect(both.problems).toEqual([{ key: 'tracker.stageLabels', message: 'no longer fits the setting' }]);
});

test('a setting that does not apply here says why, and a stored value for it changes nothing', () => {
  const memory = effectiveConfig(base(), {
    overrides: [override('tracker.stageLabels', { committed: 'x' })],
    problems: [],
  });
  expect(memory.config).toEqual(base());
  expect(find(memory.settings, 'tracker.stageLabels')).toMatchObject({
    applies: false,
    source: 'file',
    value: null,
  });
  expect(find(memory.settings, 'tracker.stageLabels').whyNot).toMatch(/Jira/);
  expect(memory.problems).toMatchObject([{ key: 'tracker.stageLabels' }]);
  // Defects are read only where the file says which issue type they are: the app cannot switch them on.
  const noDefects = effectiveConfig(jira(), {
    overrides: [override('tracker.defects.urgentPriorities', ['Blocker'])],
    problems: [],
  });
  expect(noDefects.config).toEqual(jira());
  expect(find(noDefects.settings, 'tracker.defects.urgentPriorities').whyNot).toMatch(/tracker\.defects/);
});

test('the effective values can be written out in the shape of the config file', () => {
  const { settings } = effectiveConfig(jira({ defects: {} }), {
    overrides: [override('board.upstreamLimit', 4)],
    problems: [],
  });
  expect(settingsAsConfig(settings)).toEqual({
    api: { defaultRatePerMinute: 60, tokenMaxDays: 365 },
    scim: { memberGroups: [], viewerGroups: [] },
    board: {
      // The book's suggestions are not written as limits: pasted into a file they stay suggestions.
      limits: { 'in-build': null, 'in-review': null, handover: null },
      releasedWithinDays: 14,
      upstreamLimit: 4,
      selectedLimit: null,
      shapedLimit: 1,
      reviewLimit: 3,
    },
    tracker: {
      defects: { urgentPriorities: ['Highest', 'High'] },
      stageLabels: {},
      statusMap: { 'To Do': 'ready' },
      teamIds: {},
      owningTeamField: null,
      flaggedField: null,
      sliceOwnerField: null,
    },
    operate: { mainLine: ['main', 'master'] },
    agentJobs: { maxConcurrent: 2, retentionDays: 14 },
  });
  // What does not apply is left out: pasting it into the file would be refused.
  expect(settingsAsConfig(effectiveConfig(base(), none).settings)).toEqual({
    api: { defaultRatePerMinute: 60, tokenMaxDays: 365 },
    scim: { memberGroups: [], viewerGroups: [] },
    board: expect.any(Object),
    operate: { mainLine: ['main', 'master'] },
    agentJobs: { maxConcurrent: 2, retentionDays: 14 },
  });
});

test('the first-run flag is written out only once it has been set from the app', () => {
  const unset = effectiveConfig(jira({ defects: {} }), none).settings;
  expect(settingsAsConfig(unset)).not.toHaveProperty('onboarding');
  const set = effectiveConfig(jira({ defects: {} }), {
    overrides: [override('onboarding.dismissed', true)],
    problems: [],
  }).settings;
  expect(settingsAsConfig(set)).toMatchObject({ onboarding: { dismissed: true } });
});

test("a limit nobody set is said to be the book's suggestion, not the file's; exported and read back it is still a suggestion", () => {
  const file = base({ board: { limits: { ready: 5 } } });
  const { settings } = effectiveConfig(file, none);
  expect(find(settings, 'board.limits')).toMatchObject({
    source: 'file',
    value: { ready: 5, 'in-build': null, 'in-review': null, handover: null, 'in-testing': 2 },
    suggested: ['in-testing'],
  });
  // No other setting has parts that are suggestions.
  expect(settings.filter((one) => one.suggested !== undefined).map((one) => one.key)).toEqual([
    'board.limits',
  ]);
  const exported = settingsAsConfig(settings) as { board: { limits: Record<string, number | null> } };
  expect(exported.board.limits).toEqual({ ready: 5, 'in-build': null, 'in-review': null, handover: null });
  // Export, then import: the same limits in use, the same ones suggested.
  const back = base({ board: exported.board });
  expect(back.board.limits).toEqual(file.board.limits);
  expect(back.board.suggestedLimits).toEqual(['in-testing']);
  // Limits saved from the app are every column's, and none of them is a suggestion.
  const app = effectiveConfig(file, {
    overrides: [
      override('board.limits', {
        ready: 6,
        'in-build': 4,
        'in-review': null,
        handover: null,
        'in-testing': 3,
      }),
    ],
    problems: [],
  });
  expect(find(app.settings, 'board.limits')).not.toHaveProperty('suggested');
  expect((settingsAsConfig(app.settings) as typeof exported).board.limits).toEqual({
    ready: 6,
    'in-build': 4,
    'in-review': null,
    handover: null,
    'in-testing': 3,
  });
  // With every limit set in the file there is nothing suggested to say.
  const set = effectiveConfig(
    base({ board: { limits: { ready: 5, 'in-build': 3, 'in-testing': 2 } } }),
    none,
  );
  expect(find(set.settings, 'board.limits')).not.toHaveProperty('suggested');
});

// --- config: admins and store ---

test('admins is a bounded list of email addresses, kept in lower case; absent means nobody', () => {
  expect(base().admins).toEqual([]);
  expect(base({ admins: ['Ada@Example.COM', 'ada@example.com', 'bob@example.com'] }).admins).toEqual([
    'ada@example.com',
    'bob@example.com',
  ]);
  for (const bad of [
    ['not an email'],
    'ada@example.com',
    [7],
    Array.from({ length: 201 }, (_, n) => `a${n}@example.com`),
    [`${'a'.repeat(250)}@example.com`],
  ]) {
    expect(RangefinderConfigSchema.safeParse({ ...base(), admins: bad }).success).toBe(false);
  }
});

test('store names an absolute path and the NAME of the variable holding the key', () => {
  expect(base().store).toBeUndefined();
  expect(base({ store: { path: '/data/store.db', keyEnv: 'RANGEFINDER_STORE_KEY' } }).store).toEqual({
    path: '/data/store.db',
    keyEnv: 'RANGEFINDER_STORE_KEY',
  });
  const pasted = 'q83vEjRWeJASNFZ4kKvN7wEjRWeJq83vEjRWeJASNFY=';
  for (const bad of [
    { path: 'store.db', keyEnv: 'K' },
    { path: '/data/store.db' },
    { path: '/data/store.db', keyEnv: pasted },
    { path: '/data/store.db', keyEnv: 'K', wal: true },
    { path: '/data/\nstore.db', keyEnv: 'K' },
  ]) {
    const parsed = RangefinderConfigSchema.safeParse({ ...base(), store: bad });
    expect(parsed.success).toBe(false);
    // A key pasted where its variable's name goes is refused without being repeated.
    expect(JSON.stringify(parsed.error?.issues)).not.toContain(pasted);
  }
});

test('a store cannot be set in demo mode', () => {
  const parsed = RangefinderConfigSchema.safeParse({
    ...base(),
    demo: true,
    store: { path: '/data/store.db', keyEnv: 'K' },
  });
  expect(parsed.success).toBe(false);
  expect(parsed.error?.issues[0]?.message).toMatch(/demo/);
});

// --- who is an admin ---

test('with local identity the one local person is an admin', () => {
  expect(isAdmin(base(), { email: 'u@example.com' })).toBe(true);
});

test('behind a proxy only the listed people are admins, and an empty list means nobody', () => {
  const nobody = base({ identity: proxy });
  expect(isAdmin(nobody, { email: 'ada@example.com' })).toBe(false);
  const config = base({ identity: proxy, admins: ['ada@example.com'] });
  expect(isAdmin(config, { email: 'ada@example.com', emailVerified: true })).toBe(true);
  expect(isAdmin(config, { email: 'bob@example.com', emailVerified: true })).toBe(false);
});

test('an address that differs only by letter case is the same person', () => {
  const config = base({ identity: proxy, admins: ['Ada.Admin@Example.com'] });
  expect(isAdmin(config, { email: 'ADA.ADMIN@EXAMPLE.COM', emailVerified: true })).toBe(true);
  expect(isAdmin(config, { email: 'ada.admin@example.com', emailVerified: true })).toBe(true);
});

test('a look-alike address is somebody else', () => {
  const config = base({ identity: proxy, admins: ['kate@example.com', 'ada@example.com'] });
  for (const other of [
    // The Kelvin sign lower-cases to an ordinary k in Unicode: it must not here.
    'Kate@example.com',
    // Cyrillic a, full-width letters, a dotless i's neighbour.
    'аda@example.com',
    'ａda@example.com',
    'ada@example.com ',
    ' ada@example.com',
    'ada@example.com\n',
    'ada@example.com.evil.example',
    'xada@example.com',
    'ada+x@example.com',
    'ada@example.co',
    'ada@exa­mple.com',
    'ad́a@example.com',
    '',
  ]) {
    expect(isAdmin(config, { email: other, emailVerified: true })).toBe(false);
  }
  expect(isAdmin(config, { email: undefined as unknown as string })).toBe(false);
});

// --- after review ---

test('the limits are saved whole: every column is given, so what was sent is what is stored', () => {
  const schema = settingSchemas().get('board.limits');
  const whole = { ready: 2, 'in-build': null, 'in-review': 9, handover: null, 'in-testing': 5 };
  expect(schema?.parse(whole)).toEqual(whole);
  for (const partial of [{}, { ready: 2 }, { ...whole, 'in-testing': undefined }]) {
    expect(schema?.safeParse(partial).success).toBe(false);
  }
  expect(schema?.safeParse({ ...whole, extra: 1 }).success).toBe(false);
  // The config file may still leave columns out: they take the book's defaults there.
  expect(base({ board: { limits: { ready: 2 } } }).board.limits.ready).toBe(2);
});

test('behind a proxy an admin must have signed in with an address the provider says is verified', () => {
  const config = base({ identity: proxy, admins: ['ada@example.com'] });
  expect(config.identity).toMatchObject({ adminsNeedVerifiedEmail: true });
  expect(isAdmin(config, { email: 'ada@example.com', emailVerified: true })).toBe(true);
  expect(isAdmin(config, { email: 'ada@example.com', emailVerified: false })).toBe(false);
  expect(isAdmin(config, { email: 'ada@example.com' })).toBe(false);
  expect(isAdmin(config, { email: 'ada@example.com', emailVerified: 'true' as unknown as boolean })).toBe(
    false,
  );
});

test('for a provider that does not say, the check can be switched off, deliberately and only in the file', () => {
  const config = base({
    identity: { ...proxy, adminsNeedVerifiedEmail: false },
    admins: ['ada@example.com'],
  });
  expect(isAdmin(config, { email: 'ada@example.com' })).toBe(true);
  expect(isAdmin(config, { email: 'bob@example.com', emailVerified: true })).toBe(false);
  expect(SETTING_KEYS.some((key) => key.startsWith('identity'))).toBe(false);
});

test('sourceControl.repos may use only owners the file already lists, and applies only to GitHub', () => {
  const github = base({
    sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['Acme/web'] },
  });
  const setting = SETTINGS.find((one) => one.key === 'sourceControl.repos');
  expect(setting?.check?.(github, ['acme/api', 'ACME/other'])).toEqual([]);
  expect(setting?.check?.(github, ['acme/api', 'elsewhere/x'])).toEqual([
    { path: '1', message: 'is not of an owner the config file lists in sourceControl.repos' },
  ]);
  expect(setting?.read(base())).toEqual({ whyNot: expect.stringContaining('none of them') });
});

test('the members lists apply only to a tenant that signs in through the platform, and say so otherwise', () => {
  const emails = SETTINGS.find((setting) => setting.key === 'members.emails');
  const domains = SETTINGS.find((setting) => setting.key === 'members.domains');
  if (!emails || !domains) throw new Error('missing');
  expect(emails.read(jira())).toMatchObject({ whyNot: expect.stringMatching(/signs people in another way/) });
  expect(domains.read(jira())).toMatchObject({ whyNot: expect.stringMatching(/another way/) });
  const platform = { ...jira(), identity: { kind: 'platform' } } as unknown as RangefinderConfig;
  expect(emails.read(platform)).toEqual({ value: [] });
  // Setting one list leaves the other as it was, and the addresses are tidied as the config tidies them.
  const one = emails.write(platform, emails.schema.parse(['Ada@Acme.Example', 'ada@acme.example']));
  expect(emails.read(one)).toEqual({ value: ['ada@acme.example'] });
  const both = domains.write(one, domains.schema.parse(['acme.example']));
  expect(emails.read(both)).toEqual({ value: ['ada@acme.example'] });
  expect(domains.read(both)).toEqual({ value: ['acme.example'] });
  expect(emails.schema.safeParse(['no at sign']).success).toBe(false);
  expect(domains.schema.safeParse(['@acme.example']).success).toBe(false);
});

// --- merging as a person and the commit status (docs/pr-actions.md) ---

test('both pull request actions are off unless somebody turns them on, and only mean something on GitHub', () => {
  const github = base({ sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['acme/web'] } });
  for (const key of ['prActions.merges', 'prActions.statusCheck']) {
    expect(find(effectiveConfig(github, none).settings, key)).toMatchObject({ value: false, applies: true });
  }
  expect(github.prActions).toBeUndefined();
  for (const kind of ['none', 'memory']) {
    const other = base({ sourceControl: { kind } });
    for (const key of ['prActions.merges', 'prActions.statusCheck']) {
      expect(find(effectiveConfig(other, none).settings, key)).toMatchObject({ applies: false });
    }
  }
});

test('the merge method is the file’s alone, and is never a setting', () => {
  expect(SETTING_KEYS).not.toContain('prActions.mergeMethod');
  const raw = {
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  };
  expect(() =>
    RangefinderConfigSchema.parse({ ...raw, prActions: { mergeMethod: 'fast-forward' } }),
  ).toThrow();
  expect(
    RangefinderConfigSchema.parse({ ...raw, prActions: { merges: true, mergeMethod: 'squash' } }).prActions,
  ).toEqual({ merges: true, statusCheck: false, mergeMethod: 'squash' });
  expect(RangefinderConfigSchema.parse(raw).prActions).toBeUndefined();
});

test('a tenant destination for telemetry is exported once set, never holds a header, and can be pasted into the file', () => {
  const value = {
    enabled: true,
    endpoint: 'https://collector.example.test:4318',
    headers: true,
    signals: { metrics: true, traces: true, logs: false },
    sampling: 0.2,
  };
  const { settings, config } = effectiveConfig(jira({ defects: {} }), {
    overrides: [override('tenantTelemetry', value)],
    problems: [],
  });
  const exported = settingsAsConfig(settings);
  expect(exported.tenantTelemetry).toEqual(value);
  expect(JSON.stringify(exported)).not.toMatch(/authorization|bearer|TELEMETRY_HEADERS/i);
  expect(config.tenantTelemetry).toEqual(value);
  // The setting names the secret it needs, with the one purpose it is kept for.
  const entry = SETTINGS.find((one) => one.key === 'tenantTelemetry');
  expect(entry?.secrets?.(value)).toEqual([
    { path: 'headers', name: 'TELEMETRY_HEADERS', purpose: 'telemetry-headers' },
  ]);
  expect(entry?.secrets?.({ ...value, headers: false })).toEqual([]);
  expect(entry?.secrets?.(null)).toEqual([]);
  // A file with the same section is taken, and a stored value that no longer fits is left out.
  expect(entry?.schema.safeParse({ ...value, endpoint: 'http://collector.example.test' }).success).toBe(
    false,
  );
});
