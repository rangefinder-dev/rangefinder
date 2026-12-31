import type { SeedChangedFile, SourceControlSeed } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { AzureReposSourceControl } from './azure-repos-source-control.js';
import { AzureReposConfigSchema } from './config.js';
import {
  azureSeed,
  BASE,
  baseShaOf,
  ELSEWHERE,
  type FakeAzureReposOptions,
  fakeAzureRepos,
  PERSON_TOKEN,
  TOKEN,
} from './test-support/fake-azure-repos.js';

const REPO = 'insurer/claims-service';
const actor = { id: 'u-1', name: 'Ada Lovelace', email: 'ada@insurer.example' };
const sha = (n: number) => n.toString(16).padStart(40, '0');

function setup(
  options: { seed?: SourceControlSeed; fake?: FakeAzureReposOptions; config?: Record<string, unknown> } = {},
) {
  const seed = options.seed ?? azureSeed();
  const azure = fakeAzureRepos(seed, options.fake ?? {});
  const config = AzureReposConfigSchema.parse({
    kind: 'azure-repos',
    baseUrl: BASE,
    tokenEnv: 'AZURE_DEVOPS_TOKEN',
    repos: seed.repos.map((r) => r.repo),
    ...options.config,
  });
  const sourceControl = new AzureReposSourceControl(config, { token: TOKEN }, { fetch: azure.fetch });
  return { azure, sourceControl, seed, config };
}

const failure = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect((error as PortUnavailableError).port).toBe('source-control');
    return String(
      (error as PortUnavailableError).cause instanceof Error
        ? (error as PortUnavailableError).cause.message
        : error,
    );
  }
  throw new Error('it did not fail');
};

const pullOf = (seed: SourceControlSeed, number: number) => {
  const pr = seed.repos.find((r) => r.repo === REPO)?.pullRequests.find((p) => p.number === number);
  if (!pr) throw new Error('no pull request');
  return pr;
};

describe('what is sent', () => {
  test('a personal access token is the password of basic authentication with no user name, sent to the configured address only, never in the address', async () => {
    const { sourceControl, azure } = setup();
    await sourceControl.getPullRequest(REPO, 42);
    const call = azure.calls[0];
    expect(call?.origin).toBe('https://devops.example');
    expect(call?.path).toBe(
      '/example-org/insurer/_apis/git/repositories/claims-service/pullrequests/42?api-version=7.1',
    );
    expect(call?.headers.authorization).toBe(`Basic ${Buffer.from(`:${TOKEN}`).toString('base64')}`);
    expect(call?.headers['x-tfs-fedauthredirect']).toBe('Suppress');
    for (const one of azure.calls) {
      expect(one.origin).toBe('https://devops.example');
      expect(one.path).not.toContain(TOKEN);
      expect(one.path).toContain('api-version=7.1');
    }
  });

  test('the API version is a setting: an older Azure DevOps Server may need 7.0', async () => {
    const { sourceControl, azure } = setup({ fake: { apiVersion: '7.0' }, config: { apiVersion: '7.0' } });
    expect((await sourceControl.getPullRequest(REPO, 42))?.number).toBe(42);
    await sourceControl.whoAmI();
    expect(azure.calls.map((c) => /api-version=([^&]+)/.exec(c.path)?.[1])).toEqual(['7.0', '7.0-preview']);
  });

  test('actingAs uses the person’s token and their name, and the same repositories', async () => {
    const { sourceControl, azure } = setup();
    const person = sourceControl.actingAs?.({ token: PERSON_TOKEN, login: 'Grace Hopper' });
    expect(await person?.whoAmI()).toBe('Grace Hopper');
    await person?.getPullRequest(REPO, 42);
    expect(azure.calls.at(-1)?.headers.authorization).toBe(
      `Basic ${Buffer.from(`:${PERSON_TOKEN}`).toString('base64')}`,
    );
    expect(person?.listRepos?.()).toEqual(sourceControl.listRepos());
  });

  test('listRepos names the configured repositories without asking Azure DevOps', () => {
    const { sourceControl, azure } = setup();
    expect(sourceControl.listRepos()).toContain(REPO);
    expect(azure.calls).toEqual([]);
  });

  test('a token that is not accepted may be answered with a sign-in page (203): it is said to be a 401', async () => {
    const { sourceControl } = setup({ fake: { signInPage: true } });
    const wrong = new AzureReposSourceControl(
      AzureReposConfigSchema.parse({ kind: 'azure-repos', baseUrl: BASE, tokenEnv: 'T', repos: [REPO] }),
      { token: 'not-the-token' },
      { fetch: fakeAzureRepos(azureSeed(), { signInPage: true }).fetch },
    );
    expect(await failure(wrong.getPullRequest(REPO, 42))).toMatch(/answered 401, a sign-in page/);
    expect((await sourceControl.getPullRequest(REPO, 42))?.number).toBe(42);
  });
});

describe('how a pull request maps onto the port', () => {
  test('active, completed and abandoned; draft; the merge commit and time only when merged; the address is made from the configured one', async () => {
    const seed = azureSeed();
    const open = pullOf(seed, 42);
    open.draft = true;
    const { sourceControl } = setup({ seed });
    const got = await sourceControl.getPullRequest(REPO, 42);
    expect(got).toMatchObject({
      state: 'open',
      draft: true,
      baseRef: 'main',
      headRef: 'CLAIM-12-submit-claim',
      url: `${BASE}/insurer/_git/claims-service/pullrequest/42`,
    });
    const merged = await sourceControl.getPullRequest(REPO, 41);
    expect(merged?.state).toBe('merged');
    expect(merged?.mergedAt).toBeDefined();
    const closed = pullOf(seed, 43);
    closed.state = 'closed';
    const again = setup({ seed });
    const gone = await again.sourceControl.getPullRequest(REPO, 43);
    expect(gone?.state).toBe('closed');
    expect(gone?.mergedAt).toBeUndefined();
    expect(gone?.mergeCommitSha).toBeUndefined();
  });

  test('a pull request whose head commit is not named is not shown', async () => {
    const { sourceControl, azure } = setup();
    azure.failNext({
      status: 200,
      body: {
        pullRequestId: 42,
        title: 't',
        status: 'active',
        sourceRefName: 'refs/heads/f',
        targetRefName: 'refs/heads/main',
      },
    });
    expect(await sourceControl.getPullRequest(REPO, 42)).toBeNull();
  });

  test('no email address of anybody is in what is returned', async () => {
    const { sourceControl } = setup();
    const all = JSON.stringify([
      await sourceControl.getPullRequest(REPO, 42),
      await sourceControl.listIssueComments(REPO, 42),
      await sourceControl.listReviewComments(REPO, 42),
      await sourceControl.listReviewers?.(REPO, 41),
    ]);
    expect(all).not.toMatch(/@example\.test/);
  });

  test('a group among the reviewers is not a person', async () => {
    const { sourceControl } = setup({ fake: { groupReviewers: ['[insurer]\\Claims Team'] } });
    expect(await sourceControl.listReviewers?.(REPO, 41)).toEqual(['tom-okafor']);
  });
});

describe('files and diffs', () => {
  test('the diff is made from the two versions of each changed file, of the latest iteration, and the counts come from it', async () => {
    const { sourceControl, azure } = setup();
    const diff = await sourceControl.getDiff(REPO, 42);
    expect(diff?.truncated).toBe(false);
    expect(diff?.text).toContain('diff --git a/src/routes.ts b/src/routes.ts');
    expect(diff?.text).toContain("+  route('POST', '/claims', submitClaim),");
    expect(diff?.text).toContain('--- /dev/null\n+++ b/src/claims/submit.ts');
    const files = await sourceControl.listChangedFiles(REPO, 42);
    expect(files?.files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['src/claims/submit.ts', 'added', 5, 0],
      ['src/routes.ts', 'modified', 1, 0],
    ]);
    // A folder among the changes is not a file; only files were read.
    const asked = azure.calls.filter((c) => c.path.includes('/items?'));
    expect(asked.some((c) => decodeURIComponent(c.path).includes('path=/src&'))).toBe(false);
    // The commits compared are the latest iteration's, not the first one's.
    expect(
      asked.every((c) => c.path.includes(pullOf(azureSeed(), 42).headSha) || c.path.includes(baseShaOf(42))),
    ).toBe(true);
    expect(azure.calls.every((c) => c.method === 'GET')).toBe(true);
  });

  test('the same pull request is not read again for a file list after a diff', async () => {
    const { sourceControl, azure } = setup();
    await sourceControl.getDiff(REPO, 42);
    const before = azure.calls.filter((c) => c.path.includes('/items?')).length;
    await sourceControl.listChangedFiles(REPO, 42);
    expect(azure.calls.filter((c) => c.path.includes('/items?')).length).toBe(before);
  });

  test('a renamed file names its old path, and the old version is read from there', async () => {
    const seed = azureSeed();
    const pr = pullOf(seed, 42);
    pr.files = [
      {
        path: 'src/new-name.ts',
        previousPath: 'src/old-name.ts',
        status: 'renamed',
        additions: 1,
        deletions: 1,
        patch: '@@ -1,2 +1,2 @@\n keep\n-old\n+new',
      } satisfies SeedChangedFile,
    ];
    const { sourceControl, azure } = setup({ seed });
    const files = await sourceControl.listChangedFiles(REPO, 42);
    expect(files?.files).toEqual([
      {
        path: 'src/new-name.ts',
        status: 'renamed',
        previousPath: 'src/old-name.ts',
        additions: 1,
        deletions: 1,
      },
    ]);
    expect((await sourceControl.getDiff(REPO, 42))?.text).toContain(
      'diff --git a/src/old-name.ts b/src/new-name.ts',
    );
    expect(azure.calls.some((c) => decodeURIComponent(c.path).includes('path=/src/old-name.ts'))).toBe(true);
  });

  test('a file that is not text, or is too long to compare, is shown as binary and counted as nothing', async () => {
    const seed = azureSeed();
    const pr = pullOf(seed, 42);
    pr.files = [
      { path: 'logo.png', status: 'modified', additions: 0, deletions: 0 },
      {
        path: 'src/big.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        patch: `@@ -1,1 +1,2 @@\n ${'x'.repeat(2000)}\n+y`,
      },
    ];
    const { sourceControl } = setup({ seed, config: { maxFileBytes: 1024 } });
    const diff = await sourceControl.getDiff(REPO, 42);
    expect(diff?.text).toBe(
      'diff --git a/logo.png b/logo.png\nBinary files differ\ndiff --git a/src/big.ts b/src/big.ts\nBinary files differ\n',
    );
    expect((await sourceControl.listChangedFiles(REPO, 42))?.files.map((f) => f.additions)).toEqual([0, 0]);
  });

  test('a diff over the limit is cut at a file end and marked, and files after the cut are listed with no counts', async () => {
    const seed = azureSeed();
    const pr = pullOf(seed, 42);
    pr.files = Array.from({ length: 5 }, (_, i) => ({
      path: `src/f${i}.ts`,
      status: 'added' as const,
      additions: 20,
      deletions: 0,
      patch: `@@ -0,0 +1,20 @@\n${Array.from({ length: 20 }, (_, n) => `+line ${n} of file ${i}`).join('\n')}`,
    }));
    const { sourceControl } = setup({ seed, config: { maxDiffBytes: 1024 } });
    const diff = await sourceControl.getDiff(REPO, 42);
    expect(diff?.truncated).toBe(true);
    expect(diff?.text.length).toBeLessThanOrEqual(1024);
    expect(diff?.text.endsWith('\n')).toBe(true);
    const files = (await sourceControl.listChangedFiles(REPO, 42))?.files ?? [];
    expect(files).toHaveLength(5);
    expect(files.at(-1)?.additions).toBe(0);
  });

  test('the changed-file list is capped at maxChangedFiles and says so', async () => {
    const seed = azureSeed();
    const pr = pullOf(seed, 42);
    pr.files = Array.from({ length: 6 }, (_, i) => ({
      path: `src/f${i}.ts`,
      status: 'added' as const,
      additions: 1,
      deletions: 0,
      patch: `@@ -0,0 +1,1 @@\n+line ${i}`,
    }));
    const { sourceControl } = setup({ seed, config: { maxChangedFiles: 4 } });
    const got = await sourceControl.listChangedFiles(REPO, 42);
    expect(got?.files).toHaveLength(4);
    expect(got?.truncated).toBe(true);
  });

  test('at most a hundred files are compared; the rest are listed and the diff says it is cut', async () => {
    const seed = azureSeed();
    const pr = pullOf(seed, 42);
    pr.files = Array.from({ length: 103 }, (_, i) => ({
      path: `src/f${i}.ts`,
      status: 'added' as const,
      additions: 1,
      deletions: 0,
      patch: `@@ -0,0 +1,1 @@\n+line ${i}`,
    }));
    const { sourceControl, azure } = setup({ seed, fake: { pageSize: 100 } });
    const diff = await sourceControl.getDiff(REPO, 42);
    expect(diff?.truncated).toBe(true);
    expect(azure.calls.filter((c) => c.path.includes('/items?'))).toHaveLength(100);
    expect((await sourceControl.listChangedFiles(REPO, 42))?.files).toHaveLength(103);
  });

  test('a file over the limit is cut and marked; a folder asked for as a file, and a link, are not files', async () => {
    const seed = azureSeed();
    const repo = seed.repos.find((r) => r.repo === REPO);
    if (!repo) throw new Error('no repo');
    repo.files['docs/long.md'] = 'é'.repeat(3000);
    repo.files['docs/link.md'] = 'target';
    const { sourceControl } = setup({
      seed,
      config: { maxFileBytes: 1025 },
      fake: { attributes: { 'docs/link.md': 'symlink' } },
    });
    const cut = await sourceControl.readTextFile(REPO, 'docs/long.md', 'main');
    expect(cut?.truncated).toBe(true);
    expect(cut?.text).toBe('é'.repeat(512));
    expect(await sourceControl.readTextFile(REPO, 'docs', 'main')).toBeNull();
    expect(await sourceControl.readTextFile(REPO, 'docs/link.md', 'main')).toBeNull();
  });

  test('a directory is listed with kinds, a link and a submodule too, and the folder itself is not in it', async () => {
    const seed = azureSeed();
    const repo = seed.repos.find((r) => r.repo === REPO);
    if (!repo) throw new Error('no repo');
    repo.files['docs/link.md'] = 'target';
    repo.files['docs/sub/readme.md'] = 'in a sub directory';
    repo.files['docs/vendor'] = 'x';
    const { sourceControl } = setup({
      seed,
      fake: { attributes: { 'docs/link.md': 'symlink', 'docs/vendor': 'submodule' } },
    });
    const listed = await sourceControl.listDirectory(REPO, 'docs', 'main');
    expect(listed).toEqual(
      expect.arrayContaining([
        { name: 'link.md', type: 'symlink' },
        { name: 'sub', type: 'dir' },
        { name: 'vendor', type: 'submodule' },
      ]),
    );
    expect(listed?.some((e) => e.name === 'docs')).toBe(false);
  });

  test('a branch with a slash in its name, and a commit id, are one encoded part of the version', async () => {
    const seed = azureSeed();
    const pr = pullOf(seed, 42);
    pr.headRef = 'feature/CLAIM-12-x';
    const { sourceControl, azure } = setup({ seed });
    expect(
      await sourceControl.readTextFile(REPO, '.rangefinder/architecture.md', 'feature/CLAIM-12-x'),
    ).not.toBeNull();
    expect(azure.calls.some((c) => c.path.includes('versionDescriptor.version=feature%2FCLAIM-12-x&'))).toBe(
      true,
    );
    await sourceControl.readTextFile(REPO, '.rangefinder/architecture.md', pr.headSha);
    expect(azure.calls.at(-1)?.path).toContain('versionDescriptor.versionType=commit');
  });
});

describe('pull requests listed and searched', () => {
  test('searching reads at most maxPullRequestsScanned and says when it stopped', async () => {
    const { sourceControl } = setup({ config: { maxPullRequestsScanned: 2 }, fake: { pageSize: 100 } });
    const found = await sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12'] });
    expect(found?.truncated).toBe(true);
  });

  test('the next page starts after the rows given, not after the rows asked for, so a server that gives fewer loses none', async () => {
    const { sourceControl, azure } = setup({ fake: { pageSize: 1 } });
    const found = await sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12', 'CLAIM-121'] });
    expect(found?.matches.length).toBeGreaterThan(1);
    const skips = azure.calls.map((c) => /\$skip=(\d+)/.exec(c.path)?.[1]).filter(Boolean);
    expect(skips.slice(0, 4)).toEqual(['0', '1', '2', '3']);
  });

  test('a list that never ends is stopped, and said so', async () => {
    const { sourceControl } = setup({ fake: { endless: true }, config: { maxPullRequestsScanned: 3000 } });
    expect(await failure(sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12'] }))).toMatch(
      /more pages than could be real/,
    );
  });

  test('checkRepo makes one request and says whether there may be more', async () => {
    const { sourceControl, azure } = setup({ fake: { pageSize: 100 } });
    const check = await sourceControl.checkRepo(REPO);
    expect(check).toMatchObject({ repo: REPO, more: false });
    expect(azure.calls).toHaveLength(1);
    const many = setup({ seed: manyOpen(60), fake: { pageSize: 100 } });
    expect(await many.sourceControl.checkRepo(REPO)).toMatchObject({ openPullRequests: 50, more: true });
  });
});

function manyOpen(count: number): SourceControlSeed {
  const seed = azureSeed();
  const repo = seed.repos.find((r) => r.repo === REPO);
  const first = repo?.pullRequests.find((p) => p.state === 'open');
  if (!repo || !first) throw new Error('no repo');
  repo.pullRequests = Array.from({ length: count }, (_, i) => ({
    ...structuredClone(first),
    number: 500 + i,
    headSha: sha(0x700 + i),
  }));
  return seed;
}

describe('comments', () => {
  test('a deleted comment, a deleted thread and what Azure DevOps writes itself are not comments, and a reply under an inline comment is an inline comment with an id of its own', async () => {
    const { sourceControl } = setup({
      fake: {
        extraThreads: [
          {
            id: 777,
            threadContext: { filePath: '/src/routes.ts', rightFileStart: { line: 11, offset: 1 } },
            comments: [
              {
                id: 1,
                author: { id: 'a', displayName: 'Priya' },
                content: 'Why?',
                publishedDate: '2026-11-21T01:00:00Z',
              },
              {
                id: 2,
                author: { id: 'b', displayName: 'Tom' },
                content: 'Because.',
                publishedDate: '2026-11-21T02:00:00Z',
                parentCommentId: 1,
              },
            ],
          },
        ],
      },
    });
    const inline = (await sourceControl.listReviewComments(REPO, 42)) ?? [];
    expect(inline.filter((c) => c.id.startsWith('777')).map((c) => [c.id, c.path, c.line, c.body])).toEqual([
      ['777', 'src/routes.ts', 11, 'Why?'],
      ['777.2', 'src/routes.ts', 11, 'Because.'],
    ]);
    const conversation = (await sourceControl.listIssueComments(REPO, 42)) ?? [];
    expect(conversation.map((c) => c.id)).not.toContain('900001');
    expect(conversation.map((c) => c.id)).not.toContain('900002');
    expect(conversation.map((c) => c.id)).not.toContain('900003');
    expect(conversation.map((c) => c.body).join(' ')).not.toContain('Policy status');
  });

  test('ownership is by the account’s id, so another account with the same display name is not ours', async () => {
    const { sourceControl } = setup({
      fake: {
        extraThreads: [
          {
            id: 778,
            comments: [
              {
                id: 1,
                author: { id: '99999999-0000-4000-8000-000000000000', displayName: 'rangefinder-bot' },
                content: 'A look-alike.',
                publishedDate: '2026-11-21T01:00:00Z',
              },
            ],
          },
        ],
      },
    });
    const all = (await sourceControl.listIssueComments(REPO, 42)) ?? [];
    expect(all.find((c) => c.id === '778')?.own).toBe(false);
    expect(all.find((c) => c.own)).toBeUndefined();
    // A comment from the account itself is known by its id.
    await sourceControl.upsertSummaryComment(REPO, 42, {
      marker: 'rangefinder:summary',
      body: 'Mine.',
      actor,
    });
    const after = (await sourceControl.listIssueComments(REPO, 42)) ?? [];
    expect(after.filter((c) => c.own)).toHaveLength(1);
  });

  test('a summary and a review are written as threads that are already resolved, so that a policy that wants every comment resolved never holds the pull request up; nothing is voted', async () => {
    const { sourceControl, azure } = setup();
    await sourceControl.upsertSummaryComment(REPO, 42, {
      marker: 'rangefinder:summary',
      body: 'Summary.',
      actor,
    });
    const pr = pullOf(azureSeed(), 42);
    const patched = pr.files.find((f) => f.patch);
    const line =
      [...(await import('@rangefinder-dev/ports')).commentableLines(patched?.patch ?? '')].at(-1) ?? 1;
    await sourceControl.publishReview(REPO, 42, {
      headSha: pr.headSha,
      comments: [{ path: patched?.path ?? '', line, body: 'Look here.' }],
      actor,
    });
    const writes = azure.calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => c.method)).toEqual(['POST', 'POST']);
    for (const w of writes) expect((w.body as { status: string }).status).toBe('closed');
    expect(azure.placed[0]?.body).toMatchObject({
      threadContext: { filePath: `/${patched?.path}`, rightFileStart: { line, offset: 1 } },
    });
    expect(azure.forbidden).toEqual([]);
  });

  test('a position Azure DevOps refuses with 400 is skipped, and the other comments still go', async () => {
    const { sourceControl } = setup();
    const pr = pullOf(azureSeed(), 42);
    const [first, second] = pr.files.filter((f) => f.patch);
    if (!first || !second) throw new Error('two patched files are needed');
    const lines = async (file: SeedChangedFile) =>
      [...(await import('@rangefinder-dev/ports')).commentableLines(file.patch ?? '')].at(-1) ?? 1;
    // The first file's thread is refused by the service as not part of the pull request.
    const refusing = fakeAzureRepos(azureSeed(), {});
    const config = AzureReposConfigSchema.parse({
      kind: 'azure-repos',
      baseUrl: BASE,
      tokenEnv: 'T',
      repos: [REPO],
    });
    let first400 = true;
    const wrapped = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && first400) {
        first400 = false;
        return new Response('{"message":"no"}', { status: 400 });
      }
      return refusing.fetch(url, init);
    }) as unknown as typeof fetch;
    const result = await new AzureReposSourceControl(
      config,
      { token: TOKEN },
      { fetch: wrapped },
    ).publishReview(REPO, 42, {
      headSha: pr.headSha,
      comments: [
        { path: first.path, line: await lines(first), body: 'One.' },
        { path: second.path, line: await lines(second), body: 'Two.' },
      ],
      actor,
    });
    expect(result?.posted).toBe(1);
    expect(result?.skipped).toEqual([{ path: first.path, line: await lines(first), reason: 'not_in_diff' }]);
    expect(sourceControl).toBeDefined();
  });

  test('a credential that may not say who it is needs sourceControl.login, and says so', async () => {
    const { sourceControl } = setup({ fake: { userForbidden: true } });
    expect(await sourceControl.whoAmI()).toBeNull();
    expect(await failure(sourceControl.listIssueComments(REPO, 42))).toMatch(/set sourceControl\.login/);
    const named = setup({ fake: { userForbidden: true }, config: { login: 'rangefinder-bot' } });
    expect(await named.sourceControl.whoAmI()).toBe('rangefinder-bot');
  });
});

describe('what the code host knows about commits and builds', () => {
  test('the main line is read from the statuses and the builds of its newest commits', async () => {
    const { sourceControl, azure } = setup();
    const build = await sourceControl.mainLineBuild?.(REPO, 'main');
    expect(build?.state).toBe('red');
    expect(build?.redSince).toBe('2026-11-21T03:15:00.000Z');
    expect(azure.calls.some((c) => c.path.includes('/_apis/build/builds?'))).toBe(true);
    expect(azure.calls.every((c) => c.method === 'GET')).toBe(true);
    expect(await sourceControl.mainLineBuild?.(REPO, 'no-such-branch')).toBeNull();
  });

  test('where builds may not be read, the statuses are all there is', async () => {
    const { sourceControl } = setup({ fake: { buildsForbidden: true } });
    expect(await sourceControl.mainLineBuild?.(REPO, 'main')).not.toBeNull();
  });

  test('checks of a commit are its statuses by name; a commit with none has an empty list; an unknown commit is not found', async () => {
    const seed = azureSeed();
    const pr = pullOf(seed, 42);
    pr.checks = [
      { name: 'build', state: 'passed' },
      { name: 'lint', state: 'failed' },
      { name: 'deploy', state: 'pending' },
    ];
    const { sourceControl } = setup({ seed });
    expect((await sourceControl.listChecks?.(REPO, pr.headSha))?.checks).toEqual(pr.checks);
    expect(await sourceControl.listChecks?.(REPO, pullOf(seed, 43).headSha)).toEqual({
      checks: [],
      truncated: false,
    });
    expect(await sourceControl.listChecks?.(REPO, sha(0x5555))).toBeNull();
  });

  test('comparing gives the commits oldest first, with no email address in any author, and the common commit', async () => {
    const seed = azureSeed();
    const repo = seed.repos.find((r) => r.repo === REPO);
    if (!repo) throw new Error('no repo');
    repo.comparisons = [
      {
        base: 'v1',
        head: 'v2',
        commits: [
          { sha: sha(1), title: 'First', author: 'Ada Lovelace' },
          { sha: sha(2), title: 'Second', author: 'Grace Hopper' },
        ],
        mergeBase: sha(9),
      },
    ];
    const { sourceControl } = setup({ seed });
    const got = await sourceControl.compareRefs?.(REPO, 'v1', 'v2');
    expect(got?.commits.map((c) => c.title)).toEqual(['First', 'Second']);
    expect(got?.commits.map((c) => c.author)).toEqual(['Ada Lovelace', 'Grace Hopper']);
    expect(JSON.stringify(got)).not.toContain('@');
    expect(got).toMatchObject({ total: 2, truncated: false });
    expect(await sourceControl.mergeBase?.(REPO, 'v1', 'v2')).toBe(sha(9));
    expect(await sourceControl.compareRefs?.(REPO, 'v1', 'nope')).toBeNull();
    expect(await sourceControl.mergeBase?.(REPO, 'v1', 'nope')).toBeNull();
  });

  test('a comparison longer than the most that is listed is cut', async () => {
    const seed = azureSeed();
    const repo = seed.repos.find((r) => r.repo === REPO);
    if (!repo) throw new Error('no repo');
    repo.comparisons = [
      {
        base: 'v1',
        head: 'v2',
        commits: Array.from({ length: 300 }, (_, i) => ({ sha: sha(i + 1), title: `c${i}`, author: 'Ada' })),
      },
    ];
    const { sourceControl } = setup({ seed, fake: { pageSize: 100 } });
    const got = await sourceControl.compareRefs?.(REPO, 'v1', 'v2');
    expect(got?.commits).toHaveLength(250);
    expect(got).toMatchObject({ total: 300, truncated: true });
  });

  test('who changed a path: names only, never the email, a bot left out', async () => {
    const seed = azureSeed();
    const repo = seed.repos.find((r) => r.repo === REPO);
    if (!repo) throw new Error('no repo');
    repo.history = [
      { path: 'a.ts', author: 'Ada Lovelace' },
      { path: 'a.ts', author: 'build_bot' },
      { path: 'a.ts', author: 'Ada Lovelace' },
    ];
    const { sourceControl } = setup({ seed });
    const got = await sourceControl.recentAuthors?.(REPO, ['a.ts']);
    expect(got?.authors).toEqual([{ name: 'Ada Lovelace', commits: 2 }]);
    expect(JSON.stringify(got)).not.toMatch(/@|example\.test/);
  });

  test('who reviews: those asked, then those who voted', async () => {
    const { sourceControl } = setup();
    expect(await sourceControl.listReviewers?.(REPO, 41)).toEqual(['tom-okafor']);
  });

  test('the default branch of each repository listed, and one that cannot be read is left out', async () => {
    const { sourceControl } = setup({ config: { repos: [REPO, 'insurer/not-there'] } });
    expect(await sourceControl.defaultBranches?.()).toEqual([{ repo: REPO, branch: 'main' }]);
  });
});

describe('when Azure DevOps says no, or misbehaves', () => {
  const read = (sc: AzureReposSourceControl) => sc.getPullRequest(REPO, 42);

  test.each([
    [401, /answered 401/],
    [403, /answered 403/],
    [500, /answered 500/],
    [503, /answered 503/],
  ])(
    '%i becomes PortUnavailableError for the port, with no token and no request detail',
    async (status, words) => {
      const { sourceControl, azure } = setup();
      azure.failNext(status);
      const message = await failure(read(sourceControl));
      expect(message).toMatch(words);
      expect(message).not.toContain(TOKEN);
      expect(message).not.toContain('simulated failure');
    },
  );

  test('404 is "not found" (null)', async () => {
    const { sourceControl, azure } = setup();
    azure.failNext(404);
    expect(await read(sourceControl)).toBeNull();
  });

  test('429 says when to come back, when Azure DevOps says', async () => {
    const { sourceControl, azure } = setup();
    azure.failNext({ status: 429, headers: { 'retry-after': '37' } });
    expect(await failure(read(sourceControl))).toMatch(/limiting.*retry in 37 seconds/);
    azure.failNext(429);
    expect(await failure(read(sourceControl))).toMatch(/retry later/);
  });

  test('an answer that is not JSON, and one in the wrong shape, are outages, not data', async () => {
    const { sourceControl, azure } = setup();
    azure.failNext('not-json');
    expect(await failure(read(sourceControl))).toMatch(/not JSON|web page|cut off|empty body/);
    azure.failNext({ status: 200, body: { pullRequestId: 'forty-two' } });
    expect(await failure(read(sourceControl))).toMatch(/shape this adapter does not understand/);
    azure.failNext({ status: 200, body: [] });
    expect(await failure(read(sourceControl))).toMatch(/shape/);
  });

  test('an answer larger than could be real is refused without reading it all', async () => {
    const { sourceControl, azure } = setup();
    azure.failNext({ status: 200, raw: `{"pullRequestId":42,"title":"${'x'.repeat(17_000_000)}"}` });
    expect(await failure(read(sourceControl))).toMatch(/more than could be real/);
  });

  test('a network failure whose own message holds the address and the secret says neither', async () => {
    const { sourceControl, azure } = setup();
    azure.failNext('network');
    const message = await failure(read(sourceControl));
    expect(message).toMatch(/could not be reached/);
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain('devops.example');
  });

  test('a redirect is never followed: nothing reaches the other site', async () => {
    const { sourceControl, azure } = setup();
    azure.failNext('redirect');
    expect(await failure(read(sourceControl))).toMatch(/redirect, which is never followed/);
    expect(azure.calls.some((c) => c.origin === ELSEWHERE)).toBe(false);
    const config = AzureReposConfigSchema.parse({
      kind: 'azure-repos',
      baseUrl: BASE,
      tokenEnv: 'T',
      repos: [REPO],
    });
    const ignoring = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: `${ELSEWHERE}/x` },
      })) as unknown as typeof fetch;
    expect(
      await failure(
        new AzureReposSourceControl(config, { token: 'x' }, { fetch: ignoring }).getPullRequest(REPO, 1),
      ),
    ).toMatch(/redirect/);
  });

  test('every request is told never to follow a redirect, and has a timeout', async () => {
    const seen: Array<RequestInit | undefined> = [];
    const config = AzureReposConfigSchema.parse({
      kind: 'azure-repos',
      baseUrl: BASE,
      tokenEnv: 'T',
      repos: [REPO],
    });
    const spy = (async (_url: string, init?: RequestInit) => {
      seen.push(init);
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    await new AzureReposSourceControl(config, { token: 'x' }, { fetch: spy }).getPullRequest(REPO, 1);
    expect(seen[0]?.redirect).toBe('error');
    expect(seen[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  test('a request that takes too long is stopped', async () => {
    const { sourceControl, azure } = setup({ config: { timeoutMs: 50 } });
    azure.failNext('hang');
    expect(await failure(read(sourceControl))).toMatch(/timed out/);
  });

  test('a refusal of a write says why in Azure DevOps’ words, with a secret it echoes taken out', async () => {
    const config = AzureReposConfigSchema.parse({
      kind: 'azure-repos',
      baseUrl: BASE,
      tokenEnv: 'T',
      repos: [REPO],
      login: 'rangefinder-bot',
    });
    const pair = Buffer.from(`:${TOKEN}`).toString('base64');
    const fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST')
        return new Response(JSON.stringify({ message: `bad ${TOKEN} and ${pair} here` }), { status: 400 });
      if (String(url).includes('/threads')) return new Response('{"value":[]}', { status: 200 });
      return new Response(
        JSON.stringify({
          pullRequestId: 42,
          title: 't',
          status: 'active',
          sourceRefName: 'refs/heads/f',
          targetRefName: 'refs/heads/main',
          lastMergeSourceCommit: { commitId: sha(1) },
        }),
        { status: 200 },
      );
    }) as unknown as typeof globalThis.fetch;
    const message = await failure(
      new AzureReposSourceControl(config, { token: TOKEN }, { fetch }).upsertSummaryComment(REPO, 42, {
        marker: 'rangefinder:summary',
        body: 'x',
        actor,
      }),
    );
    expect(message).toContain('bad [removed]');
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain(pair);
  });
});

describe('hostile identifiers are never requested', () => {
  test.each([
    'nobody/nothing',
    'insurer/other-repo',
    'insurer',
    'insurer/claims-service/extra',
    '../claims-service',
    'insurer/../x',
    'a b/c',
    '',
  ])('the repository %j is not on the allow-list, so nothing is asked', async (repo) => {
    const { sourceControl, azure } = setup();
    expect(await sourceControl.getPullRequest(repo, 42)).toBeNull();
    expect(await sourceControl.readTextFile(repo, 'a.md', 'main')).toBeNull();
    expect(await sourceControl.listDirectory(repo, '', 'main')).toBeNull();
    expect(await sourceControl.checkRepo(repo)).toBeNull();
    expect(azure.calls).toEqual([]);
  });

  test.each(['../main', 'a b', 'a?b=c', 'a#b', 'a%2e%2e', '-x', '', 'a..b'])(
    'the ref %j is not requested',
    async (ref) => {
      const { sourceControl, azure } = setup();
      expect(await sourceControl.readTextFile(REPO, 'a.md', ref)).toBeNull();
      expect(await sourceControl.listDirectory(REPO, '', ref)).toBeNull();
      expect(await sourceControl.compareRefs?.(REPO, ref, 'main')).toBeNull();
      expect(await sourceControl.mainLineBuild?.(REPO, ref)).toBeNull();
      expect(azure.calls).toEqual([]);
    },
  );

  test('a commit that is not a commit id is not requested', async () => {
    const { sourceControl, azure } = setup();
    expect(await sourceControl.listChecks?.(REPO, 'abc')).toBeNull();
    expect(await sourceControl.listChecks?.(REPO, `${sha(1)}/../x`)).toBeNull();
    expect(azure.calls).toEqual([]);
  });

  test('hostile text from Azure DevOps is kept as text: an author name is cut to plain words', async () => {
    const seed = azureSeed();
    const pr = pullOf(seed, 42);
    pr.author = `Ada\u202e\u0007 ${'x'.repeat(300)}\nSecond line`;
    const { sourceControl } = setup({ seed });
    const got = await sourceControl.getPullRequest(REPO, 42);
    expect(got?.author.length).toBeLessThanOrEqual(100);
    expect(got?.author).not.toMatch(/[\u202e\u0007\n]/);
  });
});
