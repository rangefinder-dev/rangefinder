import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { roadmapOn } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  assertSafeToServe,
  makeDeployments,
  makeFlagService,
  makeSourceControl,
  makeTracker,
} from './compose.js';
import { ConfigError, diagnosticsSettings, loadConfig, RangefinderConfigSchema } from './config.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function tmpConfig(value: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-')), 'config.json');
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
}
const valid = () => ({
  modules: { plan: false, review: false, boardSummary: false },
  tracker: { kind: 'memory' },
  identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  defaultTeam: null,
});

test('demo.yaml loads', () => {
  const c = loadConfig(DEMO);
  expect(c.tracker.kind).toBe('memory');
  expect(c.server.port).toBe(4400);
  expect(c.demo).toBe(true);
});
test('server and demo take their defaults when omitted', () => {
  const c = loadConfig(tmpConfig(valid()));
  expect(c.server).toEqual({ host: '127.0.0.1', port: 4400 });
  expect(c.demo).toBe(false);
});
test('a missing file fails naming the path', () => {
  expect(() => loadConfig('nope.json')).toThrow(ConfigError);
  expect(() => loadConfig('nope.json')).toThrow(/nope\.json/);
});
test('a file that is not JSON fails naming the path', () => {
  const path = tmpConfig('{ not json');
  expect(() => loadConfig(path)).toThrow(ConfigError);
  expect(() => loadConfig(path)).toThrow(/not valid JSON/);
});
test('a wrong value fails naming the field', () => {
  expect(() => loadConfig(tmpConfig({ ...valid(), tracker: { kind: 'trello' } }))).toThrow(/tracker\.kind/);
});
test('a missing field fails naming the field', () => {
  const { modules: _omitted, ...rest } = valid();
  expect(() => loadConfig(tmpConfig(rest))).toThrow(/modules/);
});
test('an unknown key is rejected, so a typo is never silently ignored', () => {
  expect(() => loadConfig(tmpConfig({ ...valid(), owningTeem: 'claims' }))).toThrow(/owningTeem/);
});
test('a port out of range fails naming the field', () => {
  expect(() => loadConfig(tmpConfig({ ...valid(), server: { host: '127.0.0.1', port: 70000 } }))).toThrow(
    /server\.port/,
  );
});

test('the example Jira config in the repo is valid', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.jira.yaml', import.meta.url)));
  expect(c.tracker.kind).toBe('jira');
  expect(c.demo).toBe(false);
  // A new setup copied from the example follows the book, and says so in its own file.
  if (c.tracker.kind === 'jira') expect(c.tracker.mapping).toBe('slice-epic');
});

test('the example GitLab config in the repo is valid, and builds a source control that reads the one token it names', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.gitlab.yaml', import.meta.url)));
  expect(c.sourceControl.kind).toBe('gitlab');
  if (c.sourceControl.kind !== 'gitlab') return;
  expect(c.sourceControl.repos).toEqual(['your-group/claims-service', 'your-group/mobile/ios-app']);
  expect(makeSourceControl(c, { RANGEFINDER_GITLAB_TOKEN: 'a-token' })?.listRepos?.()).toEqual(
    c.sourceControl.repos,
  );
  expect(() => makeSourceControl(c, {})).toThrow(/RANGEFINDER_GITLAB_TOKEN/);
});

test('the example Azure Boards config in the repo is valid, and builds a tracker that reads the one token it names', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.azure-boards.yaml', import.meta.url)));
  expect(c.tracker.kind).toBe('azure-boards');
  if (c.tracker.kind !== 'azure-boards') return;
  expect(c.tracker.project).toBe('Claims');
  expect(c.tracker.writes.enabled).toBe(false);
  const env = { RANGEFINDER_AZURE_DEVOPS_TOKEN: 'a-token' };
  const made = makeTracker(c, env);
  expect(made.tracker).toBeDefined();
  // Reading only until writes are asked for, and moving and authoring work are Jira's.
  expect(made.trackerWriter).toBeNull();
  expect(made.trackerMoves).toBeNull();
  expect(made.releases).toBeNull();
  expect(
    makeTracker({ ...c, tracker: { ...c.tracker, writes: { enabled: true } } }, env).trackerWriter,
  ).not.toBeNull();
  const error = (() => {
    try {
      makeTracker(c, {});
    } catch (e) {
      return e as Error;
    }
  })();
  expect(error?.message).toMatch(/RANGEFINDER_AZURE_DEVOPS_TOKEN/);
});

test('the example Jira Server config in the repo is valid, and builds a tracker that reads the one token it names', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.jira-server.yaml', import.meta.url)));
  expect(c.tracker.kind).toBe('jira-server');
  if (c.tracker.kind !== 'jira-server') return;
  expect(c.tracker.projectKey).toBe('CLAIM');
  expect(c.tracker.writes.enabled).toBe(false);
  const env = { RANGEFINDER_JIRA_SERVER_TOKEN: 'a-token' };
  const made = makeTracker(c, env);
  expect(made.tracker).toBeDefined();
  // Reading only until writes are asked for, and moving and authoring work are Jira Cloud's.
  expect(made.trackerWriter).toBeNull();
  expect(made.trackerMoves).toBeNull();
  expect(made.trackerAuthoring).toBeNull();
  expect(made.releases).toBeNull();
  expect(
    makeTracker({ ...c, tracker: { ...c.tracker, writes: { enabled: true } } }, env).trackerWriter,
  ).not.toBeNull();
  expect(() => makeTracker(c, {})).toThrow(/RANGEFINDER_JIRA_SERVER_TOKEN/);
});

test('the example Bitbucket config in the repo is valid, and builds a source control that reads the one token it names', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.bitbucket.yaml', import.meta.url)));
  expect(c.sourceControl.kind).toBe('bitbucket');
  if (c.sourceControl.kind !== 'bitbucket') return;
  expect(c.sourceControl.repos).toEqual(['your-workspace/claims-service', 'your-workspace/ios-app']);
  expect(makeSourceControl(c, { RANGEFINDER_BITBUCKET_TOKEN: 'a-token' })?.listRepos?.()).toEqual(
    c.sourceControl.repos,
  );
  expect(() => makeSourceControl(c, {})).toThrow(/RANGEFINDER_BITBUCKET_TOKEN/);
  // An app password needs its username too, and says which variable is not set.
  const basic = { ...c, sourceControl: { ...c.sourceControl, usernameEnv: 'BB_USER' } };
  expect(() => makeSourceControl(basic, { RANGEFINDER_BITBUCKET_TOKEN: 'a-token' })).toThrow(/BB_USER/);
  expect(
    makeSourceControl(basic, { RANGEFINDER_BITBUCKET_TOKEN: 'a-token', BB_USER: 'ada' })?.listRepos?.(),
  ).toEqual(c.sourceControl.repos);
});

test('the example LaunchDarkly config in the repo is valid, and builds a flag service that reads the one token it names', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.launchdarkly.yaml', import.meta.url)));
  expect(c.flagService).toMatchObject({
    kind: 'launchdarkly',
    projectKey: 'your-project',
    environment: 'production',
    baseUrl: 'https://app.launchdarkly.com',
  });
  const service = makeFlagService(c, { RANGEFINDER_LAUNCHDARKLY_TOKEN: 'a-token' });
  expect(service?.name).toBe('LaunchDarkly');
  expect(service?.environment).toBe('production');
  expect(() => makeFlagService(c, {})).toThrow(/RANGEFINDER_LAUNCHDARKLY_TOKEN/);
  // Left out, no flag service is made.
  expect(makeFlagService({ ...c, flagService: undefined }, {})).toBeNull();
});

test('a flag service has no setting that could switch a flag, and a token written where its name belongs is refused', () => {
  const base = { kind: 'launchdarkly', tokenEnv: 'X_TOKEN', projectKey: 'p' };
  const parse = (flagService: unknown) =>
    RangefinderConfigSchema.safeParse({
      modules: { plan: false, review: false, boardSummary: false },
      identity: { kind: 'local', user: { id: 'a', name: 'A', email: 'a@example.test' } },
      tracker: { kind: 'none' },
      flagService,
    }).success;
  expect(parse(base)).toBe(true);
  for (const extra of [{ write: true }, { allowSwitching: true }, { toggle: true }]) {
    expect(parse({ ...base, ...extra })).toBe(false);
  }
  expect(parse({ ...base, tokenEnv: 'api-1234-abcd' })).toBe(false);
});

test('the example Azure Repos config in the repo is valid, and builds a source control that reads the one token it names', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.azure-repos.yaml', import.meta.url)));
  expect(c.sourceControl.kind).toBe('azure-repos');
  if (c.sourceControl.kind !== 'azure-repos') return;
  expect(c.sourceControl.baseUrl).toBe('https://dev.azure.com/your-organisation');
  expect(c.sourceControl.repos).toEqual(['your-project/claims-service', 'your-project/ios-app']);
  expect(makeSourceControl(c, { RANGEFINDER_AZURE_DEVOPS_TOKEN: 'a-token' })?.listRepos?.()).toEqual(
    c.sourceControl.repos,
  );
  expect(() => makeSourceControl(c, {})).toThrow(/RANGEFINDER_AZURE_DEVOPS_TOKEN/);
});

test('a mistake inside the Jira settings is named by its full path', () => {
  const path = tmpConfig({
    ...valid(),
    tracker: {
      kind: 'jira',
      baseUrl: 'http://x.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'A', tokenEnv: 'B' },
      statusMap: { Done: 'released' },
    },
  });
  expect(() => loadConfig(path)).toThrow(/tracker\.baseUrl: must use https/);
});

test('a team filter with no team field configured is refused, not silently empty', () => {
  const path = tmpConfig({
    ...valid(),
    defaultTeam: 'claims',
    tracker: {
      kind: 'jira',
      baseUrl: 'https://x.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'A', tokenEnv: 'B' },
      statusMap: { Done: 'released' },
    },
  });
  expect(() => loadConfig(path)).toThrow(/tracker\.owningTeamField/);
});

test('the example plan-check config in the repo is valid, and its agent runs read-only', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.plan-check.yaml', import.meta.url)));
  expect(c.agent.kind).toBe('command');
  if (c.agent.kind !== 'command') return;
  expect(c.agent.command).toContain('--sandbox');
  expect(c.agent.command.join(' ')).toContain('--sandbox');
  expect(c.agent.command.join(' ')).not.toMatch(/skip-permissions|yolo|accept-edits/);
});

// --- YAML ---

function tmpFile(name: string, text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-yaml-')), name);
  writeFileSync(path, text);
  return path;
}
const YAML_CONFIG = `
# Comments are the reason to prefer YAML.
modules: { plan: false, review: false, boardSummary: true }
tracker:
  kind: memory
identity:
  kind: local
  user: { id: demo, name: Demo User, email: demo@example.com }
defaultTeam: null
`;

test('a .yaml or .yml file is read as YAML, with comments', () => {
  for (const name of ['c.yaml', 'c.yml', 'C.YAML']) {
    const c = loadConfig(tmpFile(name, YAML_CONFIG));
    expect(c.tracker.kind).toBe('memory');
    expect(c.modules.boardSummary).toBe(true);
    expect(c.defaultTeam).toBeNull();
  }
});

test('a .json file is still read as JSON, and any other extension is refused by name', () => {
  expect(loadConfig(tmpFile('c.json', JSON.stringify(valid()))).tracker.kind).toBe('memory');
  expect(() => loadConfig(tmpFile('c.toml', ''))).toThrow(/\.yaml, \.yml or \.json/);
});

test('YAML that is not valid fails naming the path and the line, and quotes none of the file', () => {
  const path = tmpFile('c.yaml', 'modules:\n  plan: [unclosed\nsecret: hunter2\n');
  expect(() => loadConfig(path)).toThrow(ConfigError);
  expect(() => loadConfig(path)).toThrow(/not valid YAML.*line \d+/);
  expect(() => loadConfig(path)).not.toThrow(/hunter2/);
});

test('a wrong value in YAML still names the field', () => {
  expect(() => loadConfig(tmpFile('c.yaml', YAML_CONFIG.replace('kind: memory', 'kind: trello')))).toThrow(
    /tracker\.kind/,
  );
});

test('YAML that tries to be clever is refused: no merge bombs, no custom tags, one document', () => {
  const bomb = `a: &a [x, x, x, x, x, x, x, x, x]\nb: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]\nc: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]\nd: &d [*c, *c, *c, *c, *c, *c, *c, *c, *c]\ne: [*d, *d, *d, *d, *d, *d, *d, *d, *d]\n`;
  expect(() => loadConfig(tmpFile('c.yaml', bomb))).toThrow(ConfigError);
  expect(() => loadConfig(tmpFile('c.yaml', `${YAML_CONFIG}\n---\nmodules: {}\n`))).toThrow(/one document/);
  expect(() => loadConfig(tmpFile('c.yaml', 'x'.repeat(1_100_000)))).toThrow(/too large/);
});

test('YAML does not turn plain words into surprises: "no" and "on" stay words', () => {
  const c = loadConfig(
    tmpFile('c.yaml', YAML_CONFIG.replace('name: Demo User', 'name: no').replace('id: demo', 'id: on')),
  );
  expect(c.identity.kind === 'local' && c.identity.user).toMatchObject({ id: 'on', name: 'no' });
});

test('every example config in the repo is valid', () => {
  const dir = fileURLToPath(new URL('../../../config/', import.meta.url));
  const files = readdirSync(dir);
  expect(files.length).toBeGreaterThanOrEqual(4);
  expect(files.every((f) => f.endsWith('.yaml'))).toBe(true);
  for (const file of files) expect(() => loadConfig(join(dir, file))).not.toThrow();
});

test('the agent is one of three kinds, and each refuses what it does not know', () => {
  const base = loadConfig(DEMO);
  const check = (agent: unknown) => RangefinderConfigSchema.safeParse({ ...base, agent });
  expect(check({ kind: 'none' }).success).toBe(true);
  expect(check({ kind: 'command', command: ['my-agent', '{prompt}'] }).success).toBe(true);
  expect(check({ kind: 'command', preset: 'claude-code', model: 'some-model' }).success).toBe(true);
  expect(check({ kind: 'command', preset: 'antigravity' }).success).toBe(true);
  expect(check({ kind: 'api', provider: 'anthropic', model: 'm', apiKeyEnv: 'KEY' }).success).toBe(true);
  expect(check({ kind: 'command' }).success).toBe(false);
  expect(check({ kind: 'command', preset: 'claude-code', command: ['x'] }).success).toBe(false);
  expect(check({ kind: 'api', provider: 'openai-compatible', model: 'm', apiKeyEnv: 'KEY' }).success).toBe(
    false,
  );
  expect(
    check({ kind: 'api', provider: 'anthropic', model: 'm', apiKeyEnv: 'KEY', apiKey: 'sk' }).success,
  ).toBe(false);
  expect(check({ kind: 'sdk' }).success).toBe(false);
});

test('the example agents config in the repo is valid', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.agents.yaml', import.meta.url)));
  expect(c.agent).toMatchObject({ kind: 'command', preset: 'claude-code' });
});

test('every agent shown in the example agents config is valid when uncommented', () => {
  const path = fileURLToPath(new URL('../../../config/example.agents.yaml', import.meta.url));
  const text = readFileSync(path, 'utf8');
  // Each alternative is a commented block starting "# agent:"; uncommented, it must parse.
  const blocks = text.split(/^(?=# agent:$)/m).slice(1);
  expect(blocks.length).toBeGreaterThanOrEqual(4);
  const base = loadConfig(DEMO);
  for (const block of blocks) {
    const lines: string[] = [];
    for (const line of block.split('\n')) {
      if (!/^# ( |agent:$)/.test(line)) break;
      lines.push(line.slice(2));
    }
    const { agent } = parseYaml(lines.join('\n')) as { agent: unknown };
    const parsed = RangefinderConfigSchema.safeParse({ ...base, agent });
    expect(parsed.success, lines.join('\n')).toBe(true);
  }
});

test('the audit thresholds have defaults, can be set, and refuse what they do not know', () => {
  const parse = (audit?: unknown) =>
    RangefinderConfigSchema.safeParse({ ...valid(), ...(audit === undefined ? {} : { audit }) });
  expect(parse().data?.audit).toEqual({ mergedButOpenDays: 14, noActivityDays: 90, startedNoCodeDays: 30 });
  expect(parse({ noActivityDays: 180 }).data?.audit).toEqual({
    mergedButOpenDays: 14,
    noActivityDays: 180,
    startedNoCodeDays: 30,
  });
  expect(parse({ noActivityDay: 180 }).success).toBe(false);
  expect(parse({ noActivityDays: 0 }).success).toBe(false);
  expect(parse({ startedNoCodeDays: 1.5 }).success).toBe(false);
});

test('plan.draft is off when absent, strict when present, and checks only shape', () => {
  const check = (plan: unknown) => RangefinderConfigSchema.safeParse({ ...valid(), plan });
  const messages = (plan: unknown) =>
    (check(plan).error?.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  expect(RangefinderConfigSchema.parse(valid()).plan).toEqual({});
  expect(check({}).success).toBe(true);

  // A path that does not exist is still a valid shape: it is looked for when a draft is asked for.
  const ok = check({ draft: { checkouts: { 'insurer/claims-service': '/no/such/place' } } });
  expect(ok.data?.plan.draft).toEqual({
    checkouts: { 'insurer/claims-service': '/no/such/place' },
    timeoutSeconds: 300,
  });
  expect(check({ draft: { checkouts: { a: '/a' }, timeoutSeconds: 30 } }).success).toBe(true);
  expect(check({ draft: { checkouts: { a: '/a' }, timeoutSeconds: 1800 } }).success).toBe(true);

  expect(messages({ draft: { checkouts: { a: '/a' }, timeoutSeconds: 29 } })).toContain('timeoutSeconds');
  expect(messages({ draft: { checkouts: { a: '/a' }, timeoutSeconds: 1801 } })).toContain('timeoutSeconds');
  expect(messages({ draft: { checkouts: {} } })).toContain('needs at least one checkout');
  expect(messages({ draft: { checkouts: { a: 'relative/path' } } })).toContain('must be an absolute path');
  expect(messages({ draft: { checkouts: { a: '/a\nb' } } })).toContain('must be an absolute path');
  expect(messages({ draft: { checkouts: { 'a\nb': '/a' } } })).toContain('checkouts');
  expect(check({ draft: { checkouts: { a: '/a' }, command: ['x'] } }).success).toBe(false);
  expect(check({ draft: { timeoutSeconds: 60 } }).success).toBe(false);
  expect(check({ drafts: {} }).success).toBe(false);
});

test('the example plan-draft config in the repo is valid, and its agent can explore', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.plan-draft.yaml', import.meta.url)));
  expect(c.modules.plan).toBe(true);
  expect(c.agent).toMatchObject({ kind: 'command', preset: 'claude-code' });
  expect(Object.keys(c.plan.draft?.checkouts ?? {}).length).toBeGreaterThanOrEqual(2);
  // Placeholders, never somebody's real folders.
  expect(Object.values(c.plan.draft?.checkouts ?? {}).every((p) => p.startsWith('/path/to/'))).toBe(true);
  // It is a config that serve will start, and so is the trial its comments describe: the sample
  // data in place of Jira, not demo.
  expect(() => assertSafeToServe(c)).not.toThrow();
  expect(() => assertSafeToServe({ ...c, tracker: { kind: 'memory' } })).not.toThrow();
  expect(() => assertSafeToServe({ ...c, tracker: { kind: 'memory' }, demo: true })).toThrow(/plan\.draft/);
});

test('modules.roadmap is a switch of its own: left out it follows the boards, and a wrong value names the field', () => {
  const on = (modules: Record<string, unknown>) =>
    roadmapOn(loadConfig(tmpConfig({ ...valid(), modules: { ...valid().modules, ...modules } })).modules);
  expect(on({})).toBe(false);
  expect(on({ boardSummary: true })).toBe(true);
  expect(on({ boardSummary: true, roadmap: false })).toBe(false);
  expect(on({ roadmap: true })).toBe(true);
  expect(() => on({ roadmap: 'yes' })).toThrow(/modules\.roadmap/);
});

test('systems.environmentMap is read from the file, strictly: an unknown setting under systems or in the map is rejected by name', () => {
  const map = {
    owner: 'The technical lead',
    environments: [{ name: 'test', talksTo: 'stand-in', dataIdentifier: 'RF-TEST-' }],
  };
  const c = loadConfig(tmpConfig({ ...valid(), systems: { environmentMap: map } }));
  expect(c.systems?.environmentMap?.environments[0]).toEqual({
    name: 'test',
    talksTo: 'stand-in',
    dataIdentifier: 'RF-TEST-',
  });
  expect(loadConfig(tmpConfig(valid())).systems).toBeUndefined();
  expect(() => loadConfig(tmpConfig({ ...valid(), systems: { map } }))).toThrow(/systems/);
  expect(() =>
    loadConfig(
      tmpConfig({
        ...valid(),
        systems: { environmentMap: { ...map, environments: [{ name: 'test', talksTo: 'a copy' }] } },
      }),
    ),
  ).toThrow(/systems\.environmentMap\.environments\.0\.talksTo/);
});

test('reporting.historyFrom is a day, read from the file; reporting.weeks still reads as it did; a bad day is rejected by name', () => {
  const read = (reporting: unknown) => loadConfig(tmpConfig({ ...valid(), reporting })).reporting;
  expect(read({ weeks: 8 })).toEqual({ weeks: 8 });
  expect(read({ weeks: 8, historyFrom: '2026-11-02' })).toEqual({ weeks: 8, historyFrom: '2026-11-02' });
  expect(read({})?.historyFrom).toBeUndefined();
  expect(() => read({ historyFrom: '2026-02-30' })).toThrow(/reporting\.historyFrom/);
  expect(() => read({ historyFrom: 'last Tuesday' })).toThrow(/reporting\.historyFrom/);
  expect(() => read({ historyFrom: '2026-11-02T00:00:00Z' })).toThrow(/reporting\.historyFrom/);
  expect(() => read({ historyfrom: '2026-11-02' })).toThrow(/reporting/);
});

// A tenant that signs in through the platform -----------------------------------------------------------------------

const viaPlatform = (over: Record<string, unknown> = {}) => ({
  ...valid(),
  identity: { kind: 'platform' },
  admins: ['ada@acme.example'],
  ...over,
});

test('identity.kind platform takes only how long a session lasts, and whether an admin needs a verified address', () => {
  const parsed = RangefinderConfigSchema.parse(viaPlatform());
  expect(parsed.identity).toEqual({
    kind: 'platform',
    sessionHours: 8,
    idleMinutes: 120,
    adminsNeedVerifiedEmail: true,
  });
  expect(
    RangefinderConfigSchema.safeParse(
      viaPlatform({ identity: { kind: 'platform', issuer: 'https://x.example' } }),
    ).success,
  ).toBe(false);
  expect(
    RangefinderConfigSchema.safeParse(viaPlatform({ identity: { kind: 'platform', sessionHours: 0 } }))
      .success,
  ).toBe(false);
});

test('members are addresses and domains, tidied: lower case, no repeats, and nothing that is not an address or a domain', () => {
  const parsed = RangefinderConfigSchema.parse(
    viaPlatform({
      members: {
        emails: ['Bob@Acme.Example', 'bob@acme.example'],
        domains: ['ACME.example', 'acme.example'],
      },
    }),
  );
  expect(parsed.members).toEqual({ emails: ['bob@acme.example'], domains: ['acme.example'] });
  expect(RangefinderConfigSchema.parse(viaPlatform({ members: {} })).members).toEqual({
    emails: [],
    domains: [],
  });
  for (const bad of [
    { emails: ['not an address'] },
    { domains: ['@acme.example'] },
    { domains: ['acme'] },
    { surprise: 1 },
  ]) {
    expect(
      RangefinderConfigSchema.safeParse(viaPlatform({ members: bad })).success,
      JSON.stringify(bad),
    ).toBe(false);
  }
});

test('a platform sign-in cannot map groups to roles: it passes none on', () => {
  const roles = { defaultRole: 'member', adminGroups: ['staff'] };
  const refused = RangefinderConfigSchema.safeParse(viaPlatform({ roles }));
  expect(refused.success).toBe(false);
  expect(refused.error?.issues.map((one) => one.message).join()).toMatch(/does not pass groups on/);
  expect(
    RangefinderConfigSchema.safeParse(viaPlatform({ roles: { defaultRole: 'viewer', viewers: [] } })).success,
  ).toBe(true);
});

test('diagnostics.retentionDays: 14 days when left out, 1 to 90 whole days when given, nothing else', () => {
  expect(diagnosticsSettings(RangefinderConfigSchema.parse(valid())).retentionDays).toBe(14);
  const given = RangefinderConfigSchema.parse({ ...valid(), diagnostics: { retentionDays: 3 } });
  expect(diagnosticsSettings(given).retentionDays).toBe(3);
  for (const bad of [0, 91, 1.5, '7']) {
    expect(() =>
      RangefinderConfigSchema.parse({ ...valid(), diagnostics: { retentionDays: bad } }),
    ).toThrow();
  }
  expect(() => RangefinderConfigSchema.parse({ ...valid(), diagnostics: { keepForever: true } })).toThrow();
});

test('the example deployments config in the repo is valid, builds a source that says what it is, and names its one token', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.deployments.yaml', import.meta.url)));
  expect(c.deployments?.kind).toBe('github');
  expect(c.deployments?.repos).toEqual(['your-org/claims-service']);
  expect(c.deployments?.productionEnvironments).toEqual(['production']);
  expect(makeDeployments(c, { RANGEFINDER_DEPLOYMENTS_TOKEN: 'a-token' })?.source).toBe('GitHub deployments');
  // A missing token names the variable and the setting, never a value.
  expect(() => makeDeployments(c, {})).toThrow(/RANGEFINDER_DEPLOYMENTS_TOKEN.*deployments\.tokenEnv/);
});

test('deployments are optional and read-only: left out there is none, and a secret pasted in place of a name is refused', () => {
  const base = {
    modules: { plan: false, review: false, boardSummary: false },
    identity: { kind: 'local', user: { id: 'a', name: 'A', email: 'a@example.test' } },
    tracker: { kind: 'none' },
  };
  expect(makeDeployments(RangefinderConfigSchema.parse(base), {})).toBeNull();
  const pasted = RangefinderConfigSchema.safeParse({
    ...base,
    deployments: { kind: 'gitlab', tokenEnv: 'glpat-abc123def456/xyz', repos: ['a/b'] },
  });
  expect(pasted.success).toBe(false);
  const fromGitlab = RangefinderConfigSchema.parse({
    ...base,
    deployments: { kind: 'gitlab', tokenEnv: 'GL_DEPLOY', repos: ['a/b/c'] },
  });
  expect(makeDeployments(fromGitlab, { GL_DEPLOY: 'x' })?.source).toBe('GitLab deployments');
});
