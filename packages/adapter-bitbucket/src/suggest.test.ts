import { sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { describe, expect, test } from 'vitest';
import { BitbucketSourceControl } from './bitbucket-source-control.js';
import { BitbucketConfigSchema } from './config.js';
import { BASE, type FakeBitbucketOptions, fakeBitbucket, TOKEN } from './test-support/fake-bitbucket.js';

/**
 * What the Settings page's help asks of Bitbucket: the repositories it can see, who administers a
 * workspace, and how each listed repository stands. Against the stand-in only: the API shapes are from memory.
 */

function seedWithMore() {
  const seed = sampleSourceControl();
  const first = seed.repos[0];
  if (!first) throw new Error('no sample repo');
  seed.repos.push({ ...structuredClone(first), repo: 'other-space/secret' });
  seed.repos.push({ ...structuredClone(first), repo: 'insurer/old-thing' });
  return seed;
}

function setup(repos: string[], fake: FakeBitbucketOptions = {}) {
  const bitbucket = fakeBitbucket(seedWithMore(), fake);
  const config = BitbucketConfigSchema.parse({ kind: 'bitbucket', baseUrl: BASE, tokenEnv: 'T', repos });
  return {
    bitbucket,
    sourceControl: new BitbucketSourceControl(config, { token: TOKEN }, { fetch: bitbucket.fetch }),
  };
}

describe('suggestRepos', () => {
  test('lists what is visible in the workspaces the config names, and never another workspace', async () => {
    const { sourceControl, bitbucket } = setup(['insurer/claims-service']);
    const got = await sourceControl.suggestRepos();
    expect(got.cut).toBe(false);
    expect(got.repos).toEqual([
      'insurer/android-app',
      'insurer/claims-service',
      'insurer/ios-app',
      'insurer/old-thing',
    ]);
    expect(bitbucket.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(bitbucket.calls.every((call) => call.path.startsWith('/2.0/repositories/insurer'))).toBe(true);
    expect(bitbucket.forbidden).toEqual([]);
  });

  test('refuses what Bitbucket should never send: another workspace, a path that climbs, rows of the wrong shape', async () => {
    const { sourceControl } = setup(['insurer/claims-service'], {
      extraListed: [
        { full_name: 'intruder/project' },
        { full_name: 'insurer/../escape' },
        { full_name: 'insurer/has space' },
        { full_name: 'insurer/deeper/than/two' },
        { full_name: 42 },
        'text',
        null,
        {},
      ],
    });
    const got = await sourceControl.suggestRepos();
    expect(got.repos).not.toContain('intruder/project');
    expect(got.repos.every((one) => /^insurer\/[^/]+$/.test(one) && !one.includes('..'))).toBe(true);
  });

  test('a workspace nobody can see adds nothing', async () => {
    const { sourceControl } = setup(['vanished/thing']);
    expect(await sourceControl.suggestRepos()).toEqual({ repos: [], cut: false });
  });

  test('a list longer than is kept says it was cut', async () => {
    const extra = Array.from({ length: 510 }, (_, i) => ({ full_name: `insurer/extra-${i}` }));
    const { sourceControl } = setup(['insurer/claims-service'], { pageSize: 100, extraListed: extra });
    const got = await sourceControl.suggestRepos();
    expect(got.repos).toHaveLength(500);
    expect(got.cut).toBe(true);
  });

  test('a failure is reported, not hidden', async () => {
    const { sourceControl, bitbucket } = setup(['insurer/claims-service']);
    bitbucket.failNext(500);
    await expect(sourceControl.suggestRepos()).rejects.toThrow();
  });
});

describe('orgOwners', () => {
  const members = {
    insurer: [
      { nickname: 'boss', displayName: 'Bo Boss', permission: 'owner' },
      { nickname: 'dev', displayName: 'Dee Developer', permission: 'collaborator' },
      { nickname: 'member', displayName: 'Em Member', permission: 'member' },
      { nickname: 'robot_bot', displayName: 'Robot', permission: 'owner' },
      { nickname: 'cto', displayName: 'Cee Tee', permission: 'owner' },
    ],
  };

  test('the administrators only, by nickname and name, with no email asked for', async () => {
    const { sourceControl, bitbucket } = setup(['insurer/claims-service'], { members });
    const got = await sourceControl.orgOwners();
    expect(got).toEqual([
      {
        org: 'insurer',
        logins: ['boss', 'cto'],
        people: [
          { login: 'boss', name: 'Bo Boss', role: 'administrator' },
          { login: 'cto', name: 'Cee Tee', role: 'administrator' },
        ],
        what: 'workspace administrators',
      },
    ]);
    expect(JSON.stringify(got)).not.toMatch(/@/);
    expect(bitbucket.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('a workspace that cannot be read (it takes an admin) is left out, not an error', async () => {
    expect(await setup(['vanished/thing'], { members }).sourceControl.orgOwners()).toEqual([]);
    expect(
      await setup(['insurer/claims-service'], {
        members,
        permissionsForbidden: true,
      }).sourceControl.orgOwners(),
    ).toEqual([]);
  });
});

describe('inspectRepos', () => {
  const listed = ['insurer/claims-service', 'insurer/ios-app', 'insurer/lost', 'insurer/shifted'];

  test('says fine, renamed, moved and missing apart, with the main branch where there is one', async () => {
    const { sourceControl } = setup(listed, {
      renamed: { 'insurer/ios-app': 'insurer/android-app' },
      redirected: ['insurer/shifted'],
    });
    const got = await sourceControl.inspectRepos();
    const by = Object.fromEntries(got.map((one) => [one.repo, one]));
    expect(by['insurer/claims-service']).toEqual({
      repo: 'insurer/claims-service',
      state: 'ok',
      defaultBranch: 'main',
    });
    expect(by['insurer/ios-app']).toMatchObject({ state: 'moved', movedTo: 'insurer/android-app' });
    expect(by['insurer/shifted']).toEqual({ repo: 'insurer/shifted', state: 'moved' });
    expect(by['insurer/lost']).toEqual({ repo: 'insurer/lost', state: 'missing' });
    // Bitbucket Cloud has no archived state, so none is ever reported.
    expect(got.some((one) => one.state === 'archived')).toBe(false);
  });

  test('a failure other than a redirect is not turned into an answer', async () => {
    const { sourceControl, bitbucket } = setup(listed);
    bitbucket.failNext(503);
    await expect(sourceControl.inspectRepos()).rejects.toThrow();
  });
});
