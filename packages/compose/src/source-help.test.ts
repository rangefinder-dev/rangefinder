import { AzureReposSourceControl } from '@rangefinder-dev/adapter-azure-repos';
import { BitbucketSourceControl } from '@rangefinder-dev/adapter-bitbucket';
import { GitHubSourceControl } from '@rangefinder-dev/adapter-github';
import { GitLabSourceControl } from '@rangefinder-dev/adapter-gitlab';
import { expect, test } from 'vitest';
import { type RangefinderConfig, RangefinderConfigSchema } from './config.js';
import { effectiveConfig, SETTINGS } from './settings.js';
import {
  checkDriftFrom,
  driftFrom,
  driftInputOf,
  sourceHelpOf,
  suggestAdminsFrom,
  suggestMainLineFrom,
  suggestReposFrom,
} from './status-map.js';

/** What a source control declares it can do for the Settings page, and what compose makes of it. GitLab's shapes are unproved. */

const gitlab = (reads: Record<string, unknown>): GitLabSourceControl =>
  Object.assign(Object.create(GitLabSourceControl.prototype), reads) as GitLabSourceControl;
const github = (reads: Record<string, unknown>): GitHubSourceControl =>
  Object.assign(Object.create(GitHubSourceControl.prototype), reads) as GitHubSourceControl;

const config = (sourceControl: Record<string, unknown>): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
    sourceControl,
    ...{ operate: { mainLine: ['main'] } },
  });
const GL = { kind: 'gitlab', tokenEnv: 'GL', repos: ['insurer/claims-service', 'insurer/mobile/ios-app'] };
const GH = { kind: 'github', tokenEnv: 'GH', repos: ['acme/web'] };

test('what each source control says it can do, by what it declares', () => {
  const real = { suggestRepos: async () => ({ repos: [], cut: false }) };
  expect(
    sourceHelpOf(
      gitlab({
        ...real,
        defaultBranches: async () => [],
        orgOwners: async () => [],
        inspectRepos: async () => [],
      }),
    ),
  ).toEqual({
    label: 'GitLab',
    repos: true,
    mainLine: true,
    admins: true,
    drift: true,
  });
  expect(sourceHelpOf(github(real))).toMatchObject({ label: 'GitHub', repos: true, mainLine: true });
  for (const other of [null, undefined, {}, 'x', 7])
    expect(sourceHelpOf(other)).toEqual({
      label: null,
      repos: false,
      mainLine: false,
      admins: false,
      drift: false,
    });
});

test('a source control that cannot do a suggestion gets null, not an error', async () => {
  expect(await suggestReposFrom({})).toBeNull();
  expect(await suggestMainLineFrom({ suggestRepos: async () => ({ repos: [], cut: false }) })).toBeNull();
  const admins = await suggestAdminsFrom({}, {});
  expect(admins.owners).toEqual([]);
  expect(admins.sourceLabel).toBeNull();
});

test('GitLab group owners are passed on by name, and a failure is put in words', async () => {
  const owners = [
    {
      org: 'insurer',
      logins: ['boss'],
      people: [{ login: 'boss', name: 'Bo Boss', role: 'owner' }],
      what: 'owners and maintainers',
    },
  ];
  const got = await suggestAdminsFrom({}, gitlab({ orgOwners: async () => owners }));
  expect(got.owners).toEqual(owners);
  expect(got.sourceLabel).toBe('GitLab');
  expect(got.notes.join(' ')).toContain('not email addresses');
  const failed = await suggestAdminsFrom(
    {},
    gitlab({
      orgOwners: async () => {
        throw new Error('boom');
      },
    }),
  );
  expect(failed.notes).toContain('GitLab did not say who its group owners are.');
});

test('the drift check says how each GitLab project stands, and compares the main line with the default branches that were read', () => {
  const input = {
    statusMap: [],
    fields: [],
    repos: ['a/ok', 'a/arch', 'a/moved', 'a/redir', 'a/gone'],
    mainLine: ['main', 'trunk'],
  };
  const report = driftFrom(input, {
    label: 'GitLab',
    repoStandings: [
      { repo: 'a/ok', state: 'ok', defaultBranch: 'main' },
      { repo: 'a/arch', state: 'archived' },
      { repo: 'a/moved', state: 'moved', movedTo: 'a/sub/moved' },
      { repo: 'a/redir', state: 'moved' },
      { repo: 'a/gone', state: 'missing' },
    ],
    defaultBranches: ['main'],
  });
  const said = report.items.map((one) => one.message);
  expect(said).toHaveLength(5);
  expect(said[0]).toContain('"a/arch" is archived');
  expect(said[1]).toContain('"a/moved" was renamed or moved to "a/sub/moved"');
  expect(said[2]).toContain('"a/redir" was renamed or moved');
  expect(said[3]).toContain('"a/gone" was not found');
  expect(said[4]).toContain('No listed repo has "trunk"');
  expect(report.items.some((one) => one.message.includes('a/ok'))).toBe(false);
  expect(report.compared[0]).toBe('GitLab projects against what the token can see');
});

test('checkDriftFrom reads GitLab through inspectRepos, only the default branches of projects that are fine count, and a failure is a note', async () => {
  const cfg = config(GL);
  const input = driftInputOf(cfg);
  expect(input.repos).toEqual(['insurer/claims-service', 'insurer/mobile/ios-app']);
  const ok = await checkDriftFrom(
    input,
    null,
    gitlab({
      inspectRepos: async () => [
        { repo: 'insurer/claims-service', state: 'archived', defaultBranch: 'trunk' },
        { repo: 'insurer/mobile/ios-app', state: 'ok', defaultBranch: 'main' },
      ],
    }),
  );
  expect(ok.items.map((one) => one.message)).toEqual([
    expect.stringContaining('"insurer/claims-service" is archived'),
  ]);
  const broken = await checkDriftFrom(
    input,
    null,
    gitlab({
      inspectRepos: async () => {
        throw new Error('boom');
      },
    }),
  );
  expect(broken.items).toEqual([]);
  expect(broken.notes).toContain('GitLab did not say how the listed projects stand.');
});

const repos = SETTINGS.find((one) => one.key === 'sourceControl.repos');

test('the projects setting applies to GitLab, in GitLab’s words, with subgroups and listed groups only', () => {
  if (!repos) throw new Error('missing');
  const gl = config(GL);
  expect(repos.read(gl)).toEqual({ value: GL.repos });
  expect(repos.check?.(gl, ['insurer/claims-service', 'insurer/deep/er/project'])).toEqual([]);
  expect(repos.check?.(gl, ['intruder/x'])).toEqual([
    { path: '0', message: 'is not of an owner the config file lists in sourceControl.repos' },
  ]);
  expect(repos.check?.(gl, ['insurer/a', 'insurer/A'])?.length).toBeGreaterThan(0);
  const named = effectiveConfig(gl, { overrides: [], problems: [] }).settings.find(
    (one) => one.key === 'sourceControl.repos',
  );
  expect(named).toMatchObject({ label: 'GitLab projects', applies: true });
  expect(repos.write(gl, ['insurer/claims-service'])).toMatchObject({
    sourceControl: { kind: 'gitlab', repos: ['insurer/claims-service'] },
  });
});

test('GitHub keeps its own words and its own rule: owner/name only', () => {
  if (!repos) throw new Error('missing');
  const gh = config(GH);
  const named = effectiveConfig(gh, { overrides: [], problems: [] }).settings.find(
    (one) => one.key === 'sourceControl.repos',
  );
  expect(named?.label).toBe('GitHub repos');
  expect(repos.check?.(gh, ['acme/api'])).toEqual([]);
  expect(repos.check?.(gh, ['acme/group/api'])?.length).toBeGreaterThan(0);
  expect(repos.read(config({ kind: 'memory' }))).toMatchObject({
    whyNot: expect.stringContaining('none of them'),
  });
});

const bitbucket = (reads: Record<string, unknown>): BitbucketSourceControl =>
  Object.assign(Object.create(BitbucketSourceControl.prototype), reads) as BitbucketSourceControl;
const BB = { kind: 'bitbucket', tokenEnv: 'BB', repos: ['insurer/claims-service', 'insurer/ios-app'] };

test('Bitbucket says what it can do, and its workspace administrators are passed on by name with a failure put in words', async () => {
  expect(
    sourceHelpOf(
      bitbucket({
        suggestRepos: async () => ({ repos: [], cut: false }),
        defaultBranches: async () => [],
        orgOwners: async () => [],
        inspectRepos: async () => [],
      }),
    ),
  ).toEqual({ label: 'Bitbucket', repos: true, mainLine: true, admins: true, drift: true });
  const owners = [
    {
      org: 'insurer',
      logins: ['boss'],
      people: [{ login: 'boss', name: 'Bo Boss', role: 'administrator' }],
      what: 'workspace administrators',
    },
  ];
  const got = await suggestAdminsFrom({}, bitbucket({ orgOwners: async () => owners }));
  expect(got.owners).toEqual(owners);
  expect(got.sourceLabel).toBe('Bitbucket');
  expect(got.notes.join(' ')).toContain('not email addresses');
  const failed = await suggestAdminsFrom(
    {},
    bitbucket({
      orgOwners: async () => {
        throw new Error('boom');
      },
    }),
  );
  expect(failed.notes).toContain('Bitbucket did not say who its workspace administrators are.');
});

test('the drift check names Bitbucket, and says a repository that moved or is gone; there is no archived state to report', async () => {
  const cfg = config(BB);
  const input = driftInputOf(cfg);
  expect(input.repos).toEqual(['insurer/claims-service', 'insurer/ios-app']);
  const ok = await checkDriftFrom(
    input,
    null,
    bitbucket({
      inspectRepos: async () => [
        { repo: 'insurer/claims-service', state: 'ok', defaultBranch: 'main' },
        { repo: 'insurer/ios-app', state: 'missing' },
      ],
    }),
  );
  expect(ok.compared).toContain('Bitbucket repositories against what the credential can see');
  expect(ok.items.map((one) => one.message)).toEqual([
    expect.stringContaining(
      '"insurer/ios-app" was not found: it was deleted, or the credential cannot see it (Bitbucket says the same of both)',
    ),
  ]);
  const broken = await checkDriftFrom(
    input,
    null,
    bitbucket({
      inspectRepos: async () => {
        throw new Error('boom');
      },
    }),
  );
  expect(broken.notes).toContain('Bitbucket did not say how the listed repositories stand.');
});

test('the repositories setting applies to Bitbucket, in Bitbucket’s words: workspace/repository only, in listed workspaces only', () => {
  if (!repos) throw new Error('missing');
  const bb = config(BB);
  expect(repos.read(bb)).toEqual({ value: BB.repos });
  expect(repos.check?.(bb, ['insurer/claims-service', 'insurer/new-one'])).toEqual([]);
  expect(repos.check?.(bb, ['intruder/x'])).toEqual([
    { path: '0', message: 'is not of an owner the config file lists in sourceControl.repos' },
  ]);
  // GitLab's deeper paths are not Bitbucket's.
  expect(repos.check?.(bb, ['insurer/deep/er/project'])?.length).toBeGreaterThan(0);
  expect(repos.check?.(bb, ['insurer/a', 'insurer/A'])?.length).toBeGreaterThan(0);
  const named = effectiveConfig(bb, { overrides: [], problems: [] }).settings.find(
    (one) => one.key === 'sourceControl.repos',
  );
  expect(named).toMatchObject({ label: 'Bitbucket repositories', applies: true });
  expect(repos.write(bb, ['insurer/claims-service'])).toMatchObject({
    sourceControl: { kind: 'bitbucket', repos: ['insurer/claims-service'] },
  });
});

const azure = (reads: Record<string, unknown>): AzureReposSourceControl =>
  Object.assign(Object.create(AzureReposSourceControl.prototype), reads) as AzureReposSourceControl;
const AZ = {
  kind: 'azure-repos',
  baseUrl: 'https://dev.azure.com/example-organisation',
  tokenEnv: 'AZ',
  repos: ['insurer/claims-service', 'insurer/ios-app'],
};

test('Azure Repos says what it can do: no administrators, and the note says how to find them', async () => {
  expect(
    sourceHelpOf(
      azure({
        suggestRepos: async () => ({ repos: [], cut: false }),
        defaultBranches: async () => [],
        inspectRepos: async () => [],
      }),
    ),
  ).toEqual({ label: 'Azure Repos', repos: true, mainLine: true, admins: false, drift: true });
  const got = await suggestAdminsFrom({}, azure({}));
  expect(got.owners).toEqual([]);
  expect(got.sourceLabel).toBe('Azure Repos');
  expect(got.notes.join(' ')).toContain('does not say here who administers a project');
});

test('the drift check names Azure Repos, and says a repository that is gone or disabled', async () => {
  const cfg = config(AZ);
  const input = driftInputOf(cfg);
  expect(input.repos).toEqual(['insurer/claims-service', 'insurer/ios-app']);
  const ok = await checkDriftFrom(
    input,
    null,
    azure({
      inspectRepos: async () => [
        { repo: 'insurer/claims-service', state: 'archived' },
        { repo: 'insurer/ios-app', state: 'missing' },
      ],
    }),
  );
  expect(ok.compared).toContain('Azure Repos repositories against what the credential can see');
  expect(ok.items.map((one) => one.message)).toEqual([
    expect.stringContaining('"insurer/claims-service" is disabled'),
    expect.stringContaining(
      '"insurer/ios-app" was not found: it was deleted, or the credential cannot see it',
    ),
    // Neither repository is there to say a default branch, so none is a main line.
    expect.stringContaining('No listed repo has "main"'),
  ]);
  const broken = await checkDriftFrom(
    input,
    null,
    azure({
      inspectRepos: async () => {
        throw new Error('boom');
      },
    }),
  );
  expect(broken.notes).toContain('Azure Repos did not say how the listed repositories stand.');
});

test('the repositories setting applies to Azure Repos, in its words: project/repository only, in listed projects only', () => {
  if (!repos) throw new Error('missing');
  const az = config(AZ);
  expect(repos.read(az)).toEqual({ value: AZ.repos });
  expect(repos.check?.(az, ['insurer/claims-service', 'insurer/new-one'])).toEqual([]);
  expect(repos.check?.(az, ['intruder/x'])).toEqual([
    { path: '0', message: 'is not of an owner the config file lists in sourceControl.repos' },
  ]);
  expect(repos.check?.(az, ['insurer/deep/er/project'])?.length).toBeGreaterThan(0);
  expect(repos.check?.(az, ['insurer/a', 'insurer/A'])?.length).toBeGreaterThan(0);
  const named = effectiveConfig(az, { overrides: [], problems: [] }).settings.find(
    (one) => one.key === 'sourceControl.repos',
  );
  expect(named).toMatchObject({ label: 'Azure Repos repositories', applies: true });
  expect(repos.write(az, ['insurer/claims-service'])).toMatchObject({
    sourceControl: { kind: 'azure-repos', repos: ['insurer/claims-service'] },
  });
});
