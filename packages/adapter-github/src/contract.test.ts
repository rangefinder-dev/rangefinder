import { generateKeyPairSync } from 'node:crypto';
import { InMemorySourceControl, sampleData, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { sourceControlContract } from '@rangefinder-dev/testing';
import { expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';
import { fakeGitHub, TOKEN } from './test-support/fake-github.js';

// Both adapters are held to the contract here, side by side, so neither can drift from the other.
sourceControlContract('InMemorySourceControl', async (seed) => {
  const sourceControl = new InMemorySourceControl(seed);
  return { sourceControl, reviewEvents: () => sourceControl.publishedReviews().map((r) => r.event) };
});

// The same behaviour through GitHub's API shape, with paging forced on every list.
sourceControlContract('GitHubSourceControl (fake GitHub, page size 2)', async (seed) => {
  const github = fakeGitHub(seed, { pageSize: 2 });
  const config = GitHubConfigSchema.parse({
    kind: 'github',
    tokenEnv: 'GITHUB_TOKEN',
    repos: seed.repos.map((r) => r.repo),
  });
  return {
    sourceControl: new GitHubSourceControl(config, { token: TOKEN }, { fetch: github.fetch }),
    reviewEvents: () => github.reviews.map((r) => r.event),
  };
});

// And again as a GitHub App: the same behaviour when every request rides on a minted installation token.
const appKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
sourceControlContract('GitHubSourceControl (fake GitHub, as a GitHub App)', async (seed) => {
  const owners = [...new Set(seed.repos.map((r) => (r.repo.split('/')[0] ?? '').toLowerCase()))];
  const github = fakeGitHub(seed, {
    pageSize: 2,
    app: {
      id: '123456',
      slug: 'rangefinder-lens',
      publicKey: appKeys.publicKey,
      installations: Object.fromEntries(owners.map((owner, index) => [owner, 70 + index])),
    },
  });
  const parsed = GitHubConfigSchema.parse({
    kind: 'github',
    app: { appId: '123456', privateKeyEnv: 'GH_APP_KEY' },
    repos: seed.repos.map((r) => r.repo),
  });
  // The contract's seeds name their own account, where an app's would be its slug with [bot]. A real
  // config may not set a login beside an app; it is set past the schema here, for the contract only.
  const config = { ...parsed, login: seed.account };
  const privateKey = appKeys.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  return {
    sourceControl: new GitHubSourceControl(config, { privateKey }, { fetch: github.fetch }),
    reviewEvents: () => github.reviews.map((r) => r.event),
  };
});

test('failNextCall makes the next call reject with PortUnavailableError, once', async () => {
  const memory = new InMemorySourceControl(sampleSourceControl());
  memory.failNextCall();
  const failed = memory.getPullRequest('insurer/claims-service', 42);
  await expect(failed).rejects.toBeInstanceOf(PortUnavailableError);
  await expect(failed).rejects.toHaveProperty('port', 'source-control');
  await expect(memory.getPullRequest('insurer/claims-service', 42)).resolves.toHaveProperty('number', 42);
});

test('the sample is the insurer example: a pull request for every task of CLAIM-1, in the repo the task names', async () => {
  const memory = new InMemorySourceControl(sampleSourceControl());
  for (const task of sampleData().tasks.filter((t) => t.sliceKey === 'CLAIM-1')) {
    const found = await memory.findPullRequests(task.repo ?? '', { mentions: [task.key] });
    expect(found?.matches.map((m) => m.pullRequest.title).join()).toContain(task.key);
  }
  expect(sampleSourceControl().repos.map((r) => r.repo)).toEqual([
    'insurer/claims-service',
    'insurer/ios-app',
    'insurer/android-app',
  ]);
  const guidance = await memory.readTextFile(
    'insurer/claims-service',
    '.rangefinder/architecture.md',
    'main',
  );
  expect(guidance?.text).toMatch(/^# Architecture/);
  expect((await memory.readTextFile('insurer/claims-service', '.github/CODEOWNERS', 'main'))?.text).toContain(
    '@insurer/claims',
  );
});

test('the sample carries nothing but the invented insurer', () => {
  const addresses = JSON.stringify(sampleSourceControl()).match(/https?:\/\/[^/"]+/g) ?? [];
  expect(new Set(addresses)).toEqual(new Set(['https://git.insurer.example']));
});

test('the in-memory adapter keeps each review it is asked to publish, and each is a comment', async () => {
  const memory = new InMemorySourceControl(sampleSourceControl(), {
    now: () => new Date('2026-11-21T01:00:00.000Z'),
  });
  await memory.publishReview('insurer/claims-service', 42, {
    headSha: 'b'.repeat(40),
    comments: [{ path: 'src/routes.ts', line: 11, body: 'Is this route behind sign-in?' }],
    actor: { id: 'u-1', name: 'Ada Lovelace', email: 'ada@insurer.example' },
  });
  expect(memory.publishedReviews()).toEqual([
    {
      repo: 'insurer/claims-service',
      number: 42,
      event: 'COMMENT',
      headSha: 'b'.repeat(40),
      body: expect.stringContaining('on behalf of Ada Lovelace'),
      comments: [
        { path: 'src/routes.ts', line: 11, body: expect.stringContaining('Is this route behind sign-in?') },
      ],
    },
  ]);
  expect((await memory.listReviewComments('insurer/claims-service', 42))?.at(-1)?.createdAt).toBe(
    '2026-11-21T01:00:00.000Z',
  );
});
