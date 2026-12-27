import { sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { describe, expect, test } from 'vitest';
import { GitLabConfigSchema } from './config.js';
import { GitLabSourceControl } from './gitlab-source-control.js';
import { BASE, type FakeGitLabOptions, fakeGitLab, TOKEN } from './test-support/fake-gitlab.js';

/**
 * What the Settings page's help asks of GitLab: the projects it can see, who runs a group, and how
 * each listed project stands. Against the stand-in only: the API shapes are from memory.
 */

function seedWithSubgroup() {
  const seed = sampleSourceControl();
  const first = seed.repos[0];
  if (!first) throw new Error('no sample repo');
  seed.repos.push({ ...structuredClone(first), repo: 'insurer/mobile/ios-app' });
  seed.repos.push({ ...structuredClone(first), repo: 'other-group/secret' });
  seed.repos.push({ ...structuredClone(first), repo: 'insurer/old-thing' });
  return seed;
}

function setup(repos: string[], fake: FakeGitLabOptions = {}) {
  const gitlab = fakeGitLab(seedWithSubgroup(), fake);
  const config = GitLabConfigSchema.parse({ kind: 'gitlab', baseUrl: BASE, tokenEnv: 'T', repos });
  return {
    gitlab,
    sourceControl: new GitLabSourceControl(config, { token: TOKEN }, { fetch: gitlab.fetch }),
  };
}

describe('suggestRepos', () => {
  test('lists what is visible in the groups the config names, subgroups too, and never another group', async () => {
    const { sourceControl, gitlab } = setup(['insurer/claims-service']);
    const got = await sourceControl.suggestRepos();
    expect(got.cut).toBe(false);
    expect(got.repos).toEqual([
      'insurer/android-app',
      'insurer/claims-service',
      'insurer/ios-app',
      'insurer/mobile/ios-app',
      'insurer/old-thing',
    ]);
    expect(got.repos.some((one) => one.startsWith('other-group/'))).toBe(false);
    // Only reads, and only of the one group.
    expect(gitlab.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(gitlab.calls.every((call) => call.path.includes('/groups/insurer/projects'))).toBe(true);
    expect(gitlab.forbidden).toEqual([]);
  });

  test('asks for archived ones to be left out, and skips one that is marked archived anyway', async () => {
    const { sourceControl, gitlab } = setup(['insurer/claims-service'], { archived: ['insurer/old-thing'] });
    expect((await sourceControl.suggestRepos()).repos).not.toContain('insurer/old-thing');
    expect(gitlab.calls[0]?.path).toContain('archived=false');
    const sloppy = setup(['insurer/claims-service'], {
      extraListed: [{ path_with_namespace: 'insurer/stale', archived: true }],
    });
    expect((await sloppy.sourceControl.suggestRepos()).repos).not.toContain('insurer/stale');
  });

  test('refuses what GitLab should never send: another group, a path that climbs, rows of the wrong shape', async () => {
    const { sourceControl } = setup(['insurer/claims-service'], {
      extraListed: [
        { path_with_namespace: 'intruder/project' },
        { path_with_namespace: 'insurer/../escape' },
        { path_with_namespace: 'insurer/has space' },
        { path_with_namespace: 42 },
        'text',
        null,
        {},
      ],
    });
    const got = await sourceControl.suggestRepos();
    expect(got.repos).not.toContain('intruder/project');
    expect(got.repos.every((one) => one.startsWith('insurer/') && !one.includes('..'))).toBe(true);
  });

  test('a namespace that is a person and not a group is read as a person', async () => {
    const { sourceControl, gitlab } = setup(['insurer/claims-service'], { userNamespaces: ['insurer'] });
    expect((await sourceControl.suggestRepos()).repos).toContain('insurer/claims-service');
    expect(gitlab.calls.some((call) => call.path.startsWith('/api/v4/users/insurer/projects'))).toBe(true);
  });

  test('a namespace nobody can see adds nothing', async () => {
    const { sourceControl } = setup(['vanished/thing']);
    expect(await sourceControl.suggestRepos()).toEqual({ repos: [], cut: false });
  });

  test('a failure is reported, not hidden', async () => {
    const { sourceControl, gitlab } = setup(['insurer/claims-service']);
    gitlab.failNext(500);
    await expect(sourceControl.suggestRepos()).rejects.toThrow();
  });
});

describe('orgOwners', () => {
  const members = {
    insurer: [
      { username: 'maint', name: 'Mo Maintainer', accessLevel: 40 },
      { username: 'boss', name: 'Bo Boss', accessLevel: 50 },
      { username: 'dev', name: 'Dee Developer', accessLevel: 30 },
      { username: 'gone', name: 'Gone Away', accessLevel: 50, state: 'blocked' },
      { username: 'project_7_bot_abc', name: 'Token', accessLevel: 40 },
      { username: '../bad', name: 'Bad', accessLevel: 50 },
    ],
  };

  test('owners first, then maintainers, by username and name, with no email asked for', async () => {
    const { sourceControl, gitlab } = setup(['insurer/claims-service'], { members });
    const got = await sourceControl.orgOwners();
    expect(got).toEqual([
      {
        org: 'insurer',
        logins: ['boss', 'maint'],
        people: [
          { login: 'boss', name: 'Bo Boss', role: 'owner' },
          { login: 'maint', name: 'Mo Maintainer', role: 'maintainer' },
        ],
        what: 'owners and maintainers',
      },
    ]);
    expect(JSON.stringify(got)).not.toMatch(/@/);
    expect(gitlab.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('a group that cannot be read is left out, not an error', async () => {
    const { sourceControl } = setup(['insurer/claims-service'], { members });
    expect(await setup(['vanished/thing'], { members }).sourceControl.orgOwners()).toEqual([]);
    expect(await sourceControl.orgOwners()).toHaveLength(1);
  });
});

describe('inspectRepos', () => {
  const listed = [
    'insurer/claims-service',
    'insurer/ios-app',
    'insurer/old-thing',
    'insurer/lost',
    'insurer/shifted',
  ];

  test('says fine, archived, renamed, moved and missing apart, with the default branch where there is one', async () => {
    const { sourceControl } = setup(listed, {
      archived: ['insurer/old-thing'],
      renamed: { 'insurer/ios-app': 'insurer/mobile/ios-app' },
      redirected: ['insurer/shifted'],
    });
    const got = await sourceControl.inspectRepos();
    const by = Object.fromEntries(got.map((one) => [one.repo, one]));
    expect(by['insurer/claims-service']).toEqual({
      repo: 'insurer/claims-service',
      state: 'ok',
      defaultBranch: 'main',
    });
    expect(by['insurer/old-thing']?.state).toBe('archived');
    expect(by['insurer/ios-app']).toMatchObject({ state: 'moved', movedTo: 'insurer/mobile/ios-app' });
    expect(by['insurer/shifted']).toEqual({ repo: 'insurer/shifted', state: 'moved' });
    expect(by['insurer/lost']).toEqual({ repo: 'insurer/lost', state: 'missing' });
  });

  test('a failure other than a redirect is not turned into an answer', async () => {
    const { sourceControl, gitlab } = setup(listed);
    gitlab.failNext(503);
    await expect(sourceControl.inspectRepos()).rejects.toThrow();
  });
});
