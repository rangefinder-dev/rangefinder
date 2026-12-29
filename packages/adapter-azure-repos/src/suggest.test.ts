import { sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { describe, expect, test } from 'vitest';
import { AzureReposSourceControl } from './azure-repos-source-control.js';
import { AzureReposConfigSchema } from './config.js';
import {
  azureSeed,
  BASE,
  type FakeAzureReposOptions,
  fakeAzureRepos,
  TOKEN,
} from './test-support/fake-azure-repos.js';

/**
 * What the Settings page's help asks of Azure Repos: the repositories it can see, and how each listed
 * repository stands. (Who administers a project is not asked: that is another service, on another address.)
 * Against the stand-in only: the API shapes are from memory.
 */

function seedWithMore() {
  const seed = azureSeed(BASE, sampleSourceControl());
  const first = seed.repos[0];
  if (!first) throw new Error('no sample repo');
  seed.repos.push({ ...structuredClone(first), repo: 'other-project/secret' });
  seed.repos.push({ ...structuredClone(first), repo: 'insurer/old-thing' });
  return seed;
}

function setup(repos: string[], fake: FakeAzureReposOptions = {}) {
  const azure = fakeAzureRepos(seedWithMore(), fake);
  const config = AzureReposConfigSchema.parse({ kind: 'azure-repos', baseUrl: BASE, tokenEnv: 'T', repos });
  return {
    azure,
    sourceControl: new AzureReposSourceControl(config, { token: TOKEN }, { fetch: azure.fetch }),
  };
}

describe('suggestRepos', () => {
  test('lists what is visible in the projects the config names, and never another project', async () => {
    const { sourceControl, azure } = setup(['insurer/claims-service']);
    const got = await sourceControl.suggestRepos();
    expect(got.cut).toBe(false);
    expect(got.repos).toEqual([
      'insurer/android-app',
      'insurer/claims-service',
      'insurer/ios-app',
      'insurer/old-thing',
    ]);
    expect(azure.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(
      azure.calls.every((call) => call.path.startsWith('/example-org/insurer/_apis/git/repositories')),
    ).toBe(true);
    expect(azure.forbidden).toEqual([]);
  });

  test('a disabled repository is left out', async () => {
    const { sourceControl } = setup(['insurer/claims-service'], { disabled: ['insurer/old-thing'] });
    expect((await sourceControl.suggestRepos()).repos).not.toContain('insurer/old-thing');
  });

  test('refuses what Azure DevOps should never send: another project, a path that climbs, rows of the wrong shape', async () => {
    const { sourceControl } = setup(['insurer/claims-service'], {
      extraListed: [
        { name: 'project', project: { name: 'intruder' } },
        { name: '../escape', project: { name: 'insurer' } },
        { name: 'has space', project: { name: 'insurer' } },
        { name: 'deeper/than/two', project: { name: 'insurer' } },
        { name: 42 },
        'text',
        null,
        {},
      ],
    });
    const got = await sourceControl.suggestRepos();
    expect(got.repos).not.toContain('intruder/project');
    expect(got.repos.every((one) => /^insurer\/[^/]+$/.test(one) && !one.includes('..'))).toBe(true);
  });

  test('a project nobody can see adds nothing', async () => {
    const { sourceControl } = setup(['vanished/thing']);
    expect(await sourceControl.suggestRepos()).toEqual({ repos: [], cut: false });
  });

  test('a list longer than is kept says it was cut', async () => {
    const extra = Array.from({ length: 510 }, (_, i) => ({
      name: `extra-${i}`,
      project: { name: 'insurer' },
    }));
    const { sourceControl } = setup(['insurer/claims-service'], { extraListed: extra });
    const got = await sourceControl.suggestRepos();
    expect(got.repos).toHaveLength(500);
    expect(got.cut).toBe(true);
  });

  test('a failure is reported, not hidden', async () => {
    const { sourceControl, azure } = setup(['insurer/claims-service']);
    azure.failNext(500);
    await expect(sourceControl.suggestRepos()).rejects.toThrow();
  });
});

describe('orgOwners', () => {
  test('is not offered: who administers a project is another service, so the page says it is not available', () => {
    const { sourceControl } = setup(['insurer/claims-service']);
    expect((sourceControl as { orgOwners?: unknown }).orgOwners).toBeUndefined();
  });
});

describe('inspectRepos', () => {
  const listed = [
    'insurer/claims-service',
    'insurer/ios-app',
    'insurer/lost',
    'insurer/shifted',
    'insurer/old-thing',
  ];

  test('says fine, disabled, renamed, moved and missing apart, with the default branch where there is one', async () => {
    const { sourceControl } = setup(listed, {
      renamed: { 'insurer/ios-app': 'insurer/android-app' },
      redirected: ['insurer/shifted'],
      disabled: ['insurer/old-thing'],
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
    expect(by['insurer/old-thing']).toMatchObject({ state: 'archived' });
  });

  test('a failure other than a redirect is not turned into an answer', async () => {
    const { sourceControl, azure } = setup(listed);
    azure.failNext(503);
    await expect(sourceControl.inspectRepos()).rejects.toThrow();
  });
});
