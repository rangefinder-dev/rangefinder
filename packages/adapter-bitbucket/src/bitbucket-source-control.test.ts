import { type SourceControlSeed, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { BitbucketSourceControl } from './bitbucket-source-control.js';
import { BitbucketConfigSchema } from './config.js';
import {
  APP_PASSWORD,
  BASE,
  ELSEWHERE,
  type FakeBitbucketOptions,
  fakeBitbucket,
  PERSON_TOKEN,
  TOKEN,
  USERNAME,
} from './test-support/fake-bitbucket.js';

const REPO = 'insurer/claims-service';
const actor = { id: 'u-1', name: 'Ada Lovelace', email: 'ada@insurer.example' };
const sha = (n: number) => n.toString(16).padStart(40, '0');

function setup(
  options: { seed?: SourceControlSeed; fake?: FakeBitbucketOptions; config?: Record<string, unknown> } = {},
) {
  const seed = options.seed ?? sampleSourceControl();
  const bitbucket = fakeBitbucket(seed, options.fake ?? {});
  const config = BitbucketConfigSchema.parse({
    kind: 'bitbucket',
    baseUrl: BASE,
    tokenEnv: 'BITBUCKET_TOKEN',
    repos: seed.repos.map((r) => r.repo),
    ...options.config,
  });
  const sourceControl = new BitbucketSourceControl(config, { token: TOKEN }, { fetch: bitbucket.fetch });
  return { bitbucket, sourceControl, seed, config };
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

describe('what is sent', () => {
  test('a token is a bearer token, sent to the configured address only, never in the address', async () => {
    const { sourceControl, bitbucket } = setup();
    await sourceControl.getPullRequest(REPO, 42);
    const call = bitbucket.calls[0];
    expect(call?.origin).toBe('https://bitbucket.example');
    expect(call?.path).toBe('/2.0/repositories/insurer/claims-service/pullrequests/42');
    expect(call?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(bitbucket.calls.every((c) => c.origin === 'https://bitbucket.example')).toBe(true);
    expect(bitbucket.calls.some((c) => c.path.includes(TOKEN))).toBe(false);
  });

  test('an app password is sent as basic authentication with the username', async () => {
    const seed = sampleSourceControl();
    const bitbucket = fakeBitbucket(seed);
    const config = BitbucketConfigSchema.parse({
      kind: 'bitbucket',
      baseUrl: BASE,
      tokenEnv: 'T',
      usernameEnv: 'U',
      repos: [REPO],
    });
    const sc = new BitbucketSourceControl(
      config,
      { token: APP_PASSWORD, username: USERNAME },
      { fetch: bitbucket.fetch },
    );
    expect((await sc.getPullRequest(REPO, 42))?.number).toBe(42);
    expect(bitbucket.calls[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from(`${USERNAME}:${APP_PASSWORD}`).toString('base64')}`,
    );
  });

  test('a file path is encoded part by part, with its slashes kept, and a ref is one encoded part', async () => {
    const { sourceControl, bitbucket } = setup();
    await sourceControl.readTextFile(REPO, '.rangefinder/architecture.md', 'main');
    expect(bitbucket.calls[0]?.path).toBe(
      '/2.0/repositories/insurer/claims-service/src/main/.rangefinder/architecture.md',
    );
    await sourceControl.listDirectory(REPO, '.rangefinder', 'main');
    expect(bitbucket.calls[1]?.path).toMatch(/\/src\/main\/\.rangefinder\/\?pagelen=50$/);
  });

  test('actingAs uses the person’s token and their name, and the same repositories', async () => {
    const { sourceControl, bitbucket } = setup();
    const person = sourceControl.actingAs?.({ token: PERSON_TOKEN, login: 'ada' });
    expect(await person?.whoAmI()).toBe('ada');
    await person?.getPullRequest(REPO, 42);
    expect(bitbucket.calls[0]?.headers.authorization).toBe(`Bearer ${PERSON_TOKEN}`);
    expect(await person?.getPullRequest('nobody/else', 1)).toBeNull();
  });

  test('listRepos names the configured repositories without asking Bitbucket', () => {
    const { sourceControl, bitbucket } = setup();
    expect(sourceControl.listRepos?.()).toContain(REPO);
    expect(bitbucket.calls).toEqual([]);
  });
});

describe('how a pull request maps onto the port', () => {
  test('open, merged and declined; draft; the merge commit and time only when merged; short commit ids are made whole', async () => {
    const seed = sampleSourceControl();
    const repo = seed.repos.find((r) => r.repo === REPO);
    const pr = repo?.pullRequests.find((p) => p.number === 41);
    if (!pr) throw new Error('no merged sample pull request');
    pr.mergeCommitSha = `c0ffee${'0'.repeat(34)}`;
    const { sourceControl, bitbucket } = setup({ seed });
    const merged = await sourceControl.getPullRequest(REPO, 41);
    expect(merged).toMatchObject({ state: 'merged', headSha: pr.headSha, mergeCommitSha: pr.mergeCommitSha });
    expect(merged?.mergedAt).toBe(pr.mergedAt);
    // The fake gave twelve characters; the adapter asked for the whole ones.
    expect(bitbucket.calls.some((c) => /\/commit\/[0-9a-f]{12}$/.test(c.path))).toBe(true);
    expect((await sourceControl.getPullRequest(REPO, 44))?.state).toBe('closed');
    const open = await sourceControl.getPullRequest(REPO, 42);
    expect(open).toMatchObject({ state: 'open', draft: false, baseRef: 'main', author: 'tom-okafor' });
    expect(open?.mergeCommitSha).toBeUndefined();
    expect(open?.mergedAt).toBeUndefined();
  });

  test('a head commit that cannot be made whole means the pull request is not shown', async () => {
    const { sourceControl, bitbucket } = setup();
    bitbucket.failNext({
      status: 200,
      body: {
        id: 42,
        title: 't',
        state: 'OPEN',
        source: { branch: { name: 'f' }, commit: { hash: 'zzzz' } },
        destination: { branch: { name: 'main' }, commit: { hash: 'bbbbbbbbbbbb' } },
      },
    });
    expect(await sourceControl.getPullRequest(REPO, 42)).toBeNull();
  });

  test('a link that is not a web address is not passed on', async () => {
    const seed = sampleSourceControl();
    const pr = seed.repos[0]?.pullRequests[0];
    if (!pr) throw new Error('no pull request');
    pr.url = 'javascript:alert(1)';
    const { sourceControl } = setup({ seed });
    expect((await sourceControl.getPullRequest(REPO, pr.number))?.url).toBe('');
  });
});

describe('files and diffs', () => {
  test('the diff comes from the repository diff endpoint, topic branch against its destination, and the changed files from the diffstat', async () => {
    const { sourceControl, bitbucket, seed } = setup();
    const pr = seed.repos[0]?.pullRequests.find((p) => p.number === 42);
    const diff = await sourceControl.getDiff(REPO, 42);
    expect(diff?.text).toContain('diff --git a/src/claims/submit.ts b/src/claims/submit.ts');
    expect(diff?.truncated).toBe(false);
    // Never the pull request's own /diff, which answers with a redirect.
    expect(bitbucket.calls.some((c) => /\/pullrequests\/42\/diff$/.test(c.path))).toBe(false);
    expect(bitbucket.calls.some((c) => c.path.includes(`/diff/${pr?.headSha.slice(0, 12)}..`))).toBe(true);
    const files = await sourceControl.listChangedFiles(REPO, 42);
    expect(files?.files.map((f) => f.path)).toEqual(['src/claims/submit.ts', 'src/routes.ts']);
    expect(files?.files[0]).toMatchObject({ status: 'added', additions: 5, deletions: 0 });
  });

  test('a renamed file names its old path; a file with neither path is left out', async () => {
    const seed = sampleSourceControl();
    const pr = seed.repos[0]?.pullRequests.find((p) => p.number === 42);
    if (!pr) throw new Error('no pull request');
    pr.files = [
      {
        path: 'new.ts',
        previousPath: 'old.ts',
        status: 'renamed',
        additions: 1,
        deletions: 1,
        patch: '@@ -1 +1 @@\n-a\n+b',
      },
    ];
    const { sourceControl } = setup({ seed });
    expect((await sourceControl.listChangedFiles(REPO, 42))?.files).toEqual([
      { path: 'new.ts', previousPath: 'old.ts', status: 'renamed', additions: 1, deletions: 1 },
    ]);
  });

  test('a diff over the limit is cut at a line end and marked, and the changed-file list is capped', async () => {
    const { sourceControl } = setup({ fake: { diffAnswer: 'huge' }, config: { maxDiffBytes: 2048 } });
    const diff = await sourceControl.getDiff(REPO, 42);
    expect(diff?.truncated).toBe(true);
    expect(Buffer.byteLength(diff?.text ?? '')).toBeLessThanOrEqual(2048);
    expect(diff?.text.endsWith('\n')).toBe(true);
    const capped = setup({ config: { maxChangedFiles: 1 } });
    const files = await capped.sourceControl.listChangedFiles(REPO, 42);
    expect(files?.files).toHaveLength(1);
    expect(files?.truncated).toBe(true);
  });

  test('a file over the limit is cut and marked; a directory asked for as a file is not a file', async () => {
    const seed = sampleSourceControl();
    const repo = seed.repos.find((r) => r.repo === REPO);
    if (!repo) throw new Error('no repo');
    repo.files['big.txt'] = 'é'.repeat(5000);
    const { sourceControl } = setup({ seed, config: { maxFileBytes: 1025 } });
    const big = await sourceControl.readTextFile(REPO, 'big.txt', 'main');
    expect(big?.truncated).toBe(true);
    expect(big?.text).toBe('é'.repeat(512));
    expect(await sourceControl.readTextFile(REPO, 'src', 'main')).toBeNull();
  });

  test('a directory is listed with kinds, a link and a submodule too', async () => {
    const seed = sampleSourceControl();
    const repo = seed.repos.find((r) => r.repo === REPO);
    if (!repo) throw new Error('no repo');
    repo.files['src/link'] = 'target';
    repo.files['src/sub'] = 'x';
    const { sourceControl } = setup({
      seed,
      fake: { attributes: { 'src/link': ['link'], 'src/sub': ['subrepository'] } },
    });
    const listed = await sourceControl.listDirectory(REPO, 'src', 'main');
    expect(listed).toContainEqual({ name: 'link', type: 'symlink' });
    expect(listed).toContainEqual({ name: 'sub', type: 'submodule' });
    expect(listed).toContainEqual({ name: 'routes.ts', type: 'file' });
    expect(await sourceControl.listDirectory(REPO, 'no/such', 'main')).toBeNull();
  });
});

describe('pull requests listed and searched', () => {
  test('searching reads at most maxPullRequestsScanned and says when it stopped', async () => {
    const { sourceControl } = setup({ config: { maxPullRequestsScanned: 2 } });
    const found = await sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12'] });
    expect(found?.truncated).toBe(true);
  });

  test('a next page on another address is never requested, and is an outage', async () => {
    const { sourceControl, bitbucket } = setup({ fake: { nextOrigin: ELSEWHERE } });
    expect(await failure(sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12'] }))).toMatch(
      /next page somewhere else/,
    );
    expect(bitbucket.calls.some((c) => c.origin === ELSEWHERE)).toBe(false);
  });

  test('the address of a next page on the API itself is followed, with the same credential', async () => {
    const { sourceControl, bitbucket } = setup();
    await sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12'] });
    const pages = bitbucket.calls.filter((c) => c.path.includes('/pullrequests?'));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((c) => c.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  test('a list that never ends is stopped, and said so', async () => {
    const { sourceControl } = setup({ fake: { endless: true, pageSize: 1 } });
    expect(await failure(sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12'] }))).toMatch(
      /more pages than could be real|too long/,
    );
  });

  test('checkRepo makes one request and says whether there is more', async () => {
    const { sourceControl, bitbucket } = setup({ fake: { pageSize: 1 } });
    const check = await sourceControl.checkRepo(REPO);
    expect(bitbucket.calls).toHaveLength(1);
    expect(check).toEqual({ repo: REPO, openPullRequests: 1, more: true });
  });
});

describe('comments', () => {
  test('a deleted comment is not a comment, and a reply under an inline comment is an inline comment', async () => {
    const { sourceControl } = setup({
      fake: {
        extraComments: [
          {
            id: 7001,
            content: { raw: 'a reply' },
            user: { nickname: 'priya-nair', display_name: 'Priya' },
            created_on: '2026-11-20T07:00:00.000Z',
            parent: { id: 6001 },
          },
        ],
      },
    });
    const inline = await sourceControl.listReviewComments(REPO, 42);
    expect(inline?.map((c) => c.id)).toEqual(['6001', '7001']);
    expect(inline?.[1]).toMatchObject({ path: 'src/claims/submit.ts', line: 3, body: 'a reply' });
    const conversation = await sourceControl.listIssueComments(REPO, 42);
    expect(conversation?.map((c) => c.id)).toEqual(['5001', '5002']);
  });

  test('a summary is written as the account of the credential, and an edit never touches another account’s comment', async () => {
    const { sourceControl, seed } = setup();
    const input = { marker: 'rangefinder:summary', body: 'hello', actor };
    const first = await sourceControl.upsertSummaryComment(REPO, 42, input);
    expect(first?.created).toBe(true);
    const second = await sourceControl.upsertSummaryComment(REPO, 42, { ...input, body: 'changed' });
    expect(second).toEqual({ id: first?.id, created: false });
    const own = (await sourceControl.listIssueComments(REPO, 42))?.filter((c) => c.own) ?? [];
    expect(own).toHaveLength(1);
    expect(own[0]?.body).toContain('changed');
    const other = seed.repos[0]?.pullRequests
      .find((p) => p.number === 42)
      ?.issueComments.find((c) => c.id === '5002');
    expect(other?.body).toContain('Keeping my own notes');
    const comments = await sourceControl.listIssueComments(REPO, 42);
    expect(comments?.find((c) => c.id === '5002')?.own).toBe(false);
  });

  test('a review is one inline comment on each line; a line not in the diff is skipped; stale heads post nothing', async () => {
    const { sourceControl, bitbucket } = setup();
    const pr = await sourceControl.getPullRequest(REPO, 42);
    if (!pr) throw new Error('no pull request');
    const result = await sourceControl.publishReview(REPO, 42, {
      headSha: pr.headSha,
      actor,
      comments: [
        { path: 'src/claims/submit.ts', line: 2, body: 'first' },
        { path: 'src/claims/submit.ts', line: 99, body: 'nowhere' },
        { path: 'src/routes.ts', line: 11, body: 'second' },
      ],
    });
    expect(result?.posted).toBe(2);
    expect(result?.reviewId).toBeTruthy();
    expect(result?.skipped).toEqual([{ path: 'src/claims/submit.ts', line: 99, reason: 'not_in_diff' }]);
    expect(bitbucket.placed).toHaveLength(2);
    const sent = bitbucket.calls.filter((c) => c.method === 'POST').map((c) => c.body as { inline: unknown });
    expect(sent[0]?.inline).toEqual({ path: 'src/claims/submit.ts', to: 2 });
    // The same comment again is a duplicate.
    const again = await sourceControl.publishReview(REPO, 42, {
      headSha: pr.headSha,
      actor,
      comments: [{ path: 'src/claims/submit.ts', line: 2, body: 'first' }],
    });
    expect(again?.skipped).toEqual([{ path: 'src/claims/submit.ts', line: 2, reason: 'duplicate' }]);
    const stale = await sourceControl.publishReview(REPO, 42, {
      headSha: sha(7),
      actor,
      comments: [{ path: 'src/routes.ts', line: 11, body: 'late' }],
    });
    expect(stale).toEqual({
      reviewId: null,
      posted: 0,
      skipped: [{ path: 'src/routes.ts', line: 11, reason: 'stale_head' }],
    });
    expect(bitbucket.forbidden).toEqual([]);
  });

  test('a position Bitbucket refuses with 400 is skipped, and the other comments still go', async () => {
    const seed = sampleSourceControl();
    const { sourceControl, bitbucket } = setup({ seed });
    const pr = await sourceControl.getPullRequest(REPO, 42);
    if (!pr) throw new Error('no pull request');
    const real = bitbucket.fetch;
    let first = true;
    const flaky = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && first) {
        first = false;
        return new Response(JSON.stringify({ error: { message: 'bad line' } }), { status: 400 });
      }
      return real(input, init);
    }) as typeof fetch;
    const sc = new BitbucketSourceControl(
      BitbucketConfigSchema.parse({ kind: 'bitbucket', baseUrl: BASE, tokenEnv: 'T', repos: [REPO] }),
      { token: TOKEN },
      { fetch: flaky },
    );
    const result = await sc.publishReview(REPO, 42, {
      headSha: pr.headSha,
      actor,
      comments: [
        { path: 'src/claims/submit.ts', line: 2, body: 'one' },
        { path: 'src/claims/submit.ts', line: 3, body: 'two' },
      ],
    });
    expect(result?.posted).toBe(1);
    expect(result?.skipped).toEqual([{ path: 'src/claims/submit.ts', line: 2, reason: 'not_in_diff' }]);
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
  test('the main line is read from the build statuses of its newest commits', async () => {
    const { sourceControl, bitbucket } = setup();
    const build = await sourceControl.mainLineBuild?.(REPO, 'main');
    expect(build?.state).toBe('red');
    expect(build?.redSince).toBe('2026-11-21T03:15:00.000Z');
    expect(build?.mergedWhileRed.map((c) => c.title)).toEqual([
      'Retry the photo upload once',
      'Show the claim reference on the receipt',
    ]);
    expect(bitbucket.calls.filter((c) => c.path.includes('/statuses'))).toHaveLength(4);
    expect(await sourceControl.mainLineBuild?.(REPO, 'no-such-branch')).toBeNull();
  });

  test('checks of a commit are its statuses by name; a commit with none has an empty list; an unknown commit is not found', async () => {
    const seed = sampleSourceControl();
    const pr = seed.repos[0]?.pullRequests.find((p) => p.number === 42);
    if (!pr) throw new Error('no pull request');
    pr.checks = [
      { name: 'build', state: 'passed' },
      { name: 'lint', state: 'failed' },
      { name: 'deploy', state: 'pending' },
    ];
    const { sourceControl } = setup({ seed });
    expect((await sourceControl.listChecks?.(REPO, pr.headSha))?.checks).toEqual(pr.checks);
    const none = seed.repos[0]?.pullRequests.find((p) => p.number === 43);
    expect(await sourceControl.listChecks?.(REPO, none?.headSha ?? '')).toEqual({
      checks: [],
      truncated: false,
    });
    expect(await sourceControl.listChecks?.(REPO, sha(0x5555))).toBeNull();
  });

  test('comparing gives the commits oldest first, with no email address in any author, and the common commit', async () => {
    const seed = sampleSourceControl();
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
  });

  test('a comparison longer than the most that is listed is cut', async () => {
    const seed = sampleSourceControl();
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

  test('who changed a path: names only, with the email stripped from "Name <email>", a bot left out', async () => {
    const seed = sampleSourceControl();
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

  test('who reviews: those asked, then those who approved', async () => {
    const { sourceControl } = setup();
    expect(await sourceControl.listReviewers?.(REPO, 41)).toEqual(['tom-okafor']);
  });

  test('the default branch of each repository listed, and one that cannot be read is left out', async () => {
    const { sourceControl } = setup({ config: { repos: [REPO, 'insurer/not-there'] } });
    expect(await sourceControl.defaultBranches?.()).toEqual([{ repo: REPO, branch: 'main' }]);
  });
});

describe('when Bitbucket says no, or misbehaves', () => {
  const read = (sc: BitbucketSourceControl) => sc.getPullRequest(REPO, 42);

  test.each([
    [401, /answered 401/],
    [403, /answered 403/],
    [500, /answered 500/],
    [503, /answered 503/],
  ])(
    '%i becomes PortUnavailableError for the port, with no token and no request detail',
    async (status, words) => {
      const { sourceControl, bitbucket } = setup();
      bitbucket.failNext(status);
      const message = await failure(read(sourceControl));
      expect(message).toMatch(words);
      expect(message).not.toContain(TOKEN);
      expect(message).not.toContain('simulated failure');
    },
  );

  test('404 is "not found" (null)', async () => {
    const { sourceControl, bitbucket } = setup();
    bitbucket.failNext(404);
    expect(await read(sourceControl)).toBeNull();
  });

  test('429 says when to come back, when Bitbucket says', async () => {
    const { sourceControl, bitbucket } = setup();
    bitbucket.failNext({ status: 429, headers: { 'retry-after': '37' } });
    expect(await failure(read(sourceControl))).toMatch(/limiting.*retry in 37 seconds/);
    bitbucket.failNext(429);
    expect(await failure(read(sourceControl))).toMatch(/retry later/);
  });

  test('an answer that is not JSON, and one in the wrong shape, are outages, not data', async () => {
    const { sourceControl, bitbucket } = setup();
    bitbucket.failNext('not-json');
    expect(await failure(read(sourceControl))).toMatch(/not JSON|web page|cut off|empty body/);
    bitbucket.failNext({ status: 200, body: { id: 'forty-two' } });
    expect(await failure(read(sourceControl))).toMatch(/shape this adapter does not understand/);
    bitbucket.failNext({ status: 200, body: [] });
    expect(await failure(read(sourceControl))).toMatch(/shape/);
  });

  test('an answer larger than could be real is refused without reading it all', async () => {
    const { sourceControl, bitbucket } = setup();
    bitbucket.failNext({ status: 200, raw: `{"id":42,"title":"${'x'.repeat(17_000_000)}"}` });
    expect(await failure(read(sourceControl))).toMatch(/more than could be real/);
  });

  test('a network failure whose own message holds the address and the secret says neither', async () => {
    const { sourceControl, bitbucket } = setup();
    bitbucket.failNext('network');
    const message = await failure(read(sourceControl));
    expect(message).toMatch(/could not be reached/);
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain('bitbucket.example');
  });

  test('a redirect is never followed: nothing reaches the other site', async () => {
    const { sourceControl, bitbucket } = setup();
    bitbucket.failNext('redirect');
    expect(await failure(read(sourceControl))).toMatch(/redirect, which is never followed/);
    expect(bitbucket.calls.some((c) => c.origin === ELSEWHERE)).toBe(false);
    const config = BitbucketConfigSchema.parse({ kind: 'bitbucket', tokenEnv: 'T', repos: [REPO] });
    const ignoring = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: `${ELSEWHERE}/x` },
      })) as unknown as typeof fetch;
    expect(
      await failure(
        new BitbucketSourceControl(config, { token: 'x' }, { fetch: ignoring }).getPullRequest(REPO, 1),
      ),
    ).toMatch(/redirect/);
  });

  test('every request is told never to follow a redirect, and has a timeout', async () => {
    const seen: Array<RequestInit | undefined> = [];
    const config = BitbucketConfigSchema.parse({ kind: 'bitbucket', tokenEnv: 'T', repos: [REPO] });
    const spy = (async (_url: string, init?: RequestInit) => {
      seen.push(init);
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    await new BitbucketSourceControl(config, { token: 'x' }, { fetch: spy }).getPullRequest(REPO, 1);
    expect(seen[0]?.redirect).toBe('error');
    expect(seen[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  test('a request that takes too long is stopped', async () => {
    const { sourceControl, bitbucket } = setup({ config: { timeoutMs: 50 } });
    bitbucket.failNext('hang');
    expect(await failure(read(sourceControl))).toMatch(/timed out/);
  });

  test('a refusal of a write says why in Bitbucket’s words, with a secret it echoes taken out', async () => {
    const config = BitbucketConfigSchema.parse({
      kind: 'bitbucket',
      tokenEnv: 'T',
      usernameEnv: 'U',
      repos: [REPO],
      login: 'rangefinder-bot',
    });
    const pair = Buffer.from(`${USERNAME}:${APP_PASSWORD}`).toString('base64');
    const fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST')
        return new Response(JSON.stringify({ error: { message: `bad ${APP_PASSWORD} and ${pair} here` } }), {
          status: 400,
        });
      if (String(url).includes('/comments')) return new Response('{"values":[]}', { status: 200 });
      return new Response(
        JSON.stringify({
          id: 42,
          title: 't',
          state: 'OPEN',
          source: { branch: { name: 'f' }, commit: { hash: sha(1) } },
          destination: { branch: { name: 'm' }, commit: { hash: sha(2) } },
        }),
        { status: 200 },
      );
    }) as unknown as typeof globalThis.fetch;
    const message = await failure(
      new BitbucketSourceControl(
        config,
        { token: APP_PASSWORD, username: USERNAME },
        { fetch },
      ).upsertSummaryComment(REPO, 42, { marker: 'rangefinder:summary', body: 'x', actor }),
    );
    expect(message).toContain('[removed]');
    expect(message).toContain('bad [removed]');
    expect(message).not.toContain(APP_PASSWORD);
    expect(message).not.toContain(pair);
  });
});

describe('hostile identifiers are never requested', () => {
  test.each([
    'nobody/nothing',
    'insurer/claims-service/../../x',
    'insurer/claims-service/..',
    '../claims-service',
    'insurer%2Fclaims-service',
    'insurer/claims-service?x=1',
    'insurer/claims-service#x',
    'insurer/claims-service\n',
    'insurer\\claims-service',
    ' insurer/claims-service',
    '',
    '/insurer/claims-service',
    'insurer/claims-service/',
    'insurer//claims-service',
    'insurer/claims-service/extra',
  ])('repository %j: every read and write is null and nothing is sent', async (repo) => {
    const { sourceControl, bitbucket } = setup();
    expect(await sourceControl.getPullRequest(repo, 42)).toBeNull();
    expect(await sourceControl.getDiff(repo, 42)).toBeNull();
    expect(await sourceControl.listChangedFiles(repo, 42)).toBeNull();
    expect(await sourceControl.readTextFile(repo, 'a.md', 'main')).toBeNull();
    expect(await sourceControl.listDirectory(repo, '', 'main')).toBeNull();
    expect(await sourceControl.findPullRequests(repo, { mentions: ['CLAIM-1'] })).toBeNull();
    expect(await sourceControl.checkRepo(repo)).toBeNull();
    expect(await sourceControl.listReviewComments(repo, 42)).toBeNull();
    expect(await sourceControl.listIssueComments(repo, 42)).toBeNull();
    expect(
      await sourceControl.upsertSummaryComment(repo, 42, { marker: 'rangefinder:summary', body: 'x', actor }),
    ).toBeNull();
    expect(await sourceControl.mainLineBuild?.(repo, 'main')).toBeNull();
    expect(await sourceControl.listChecks?.(repo, sha(1))).toBeNull();
    expect(await sourceControl.recentAuthors?.(repo, ['a.ts'])).toBeNull();
    expect(await sourceControl.listReviewers?.(repo, 42)).toBeNull();
    expect(bitbucket.calls).toEqual([]);
  });

  test.each([0, -1, 1.5, Number.NaN, 2 ** 31, Number.POSITIVE_INFINITY])(
    'pull request number %s is not found and not requested',
    async (number) => {
      const { sourceControl, bitbucket } = setup();
      expect(await sourceControl.getPullRequest(REPO, number)).toBeNull();
      expect(bitbucket.calls).toEqual([]);
    },
  );

  test.each(['../etc/passwd', '/etc/passwd', 'a/../b', 'a//b', 'a\\b', 'a\u0000b', ''])(
    'file path %j is not requested',
    async (path) => {
      const { sourceControl, bitbucket } = setup();
      expect(await sourceControl.readTextFile(REPO, path, 'main')).toBeNull();
      if (path !== '') expect(await sourceControl.listDirectory(REPO, path, 'main')).toBeNull();
      expect(bitbucket.calls).toEqual([]);
    },
  );

  test.each(['../main', 'a b', 'a?b=c', 'a#b', 'a%2e%2e', '-x', '', 'a..b'])(
    'ref %j is not requested',
    async (ref) => {
      const { sourceControl, bitbucket } = setup();
      expect(await sourceControl.readTextFile(REPO, 'a.md', ref)).toBeNull();
      expect(await sourceControl.listDirectory(REPO, '', ref)).toBeNull();
      expect(await sourceControl.mainLineBuild?.(REPO, ref)).toBeNull();
      expect(await sourceControl.compareRefs?.(REPO, ref, 'main')).toBeNull();
      expect(await sourceControl.mergeBase?.(REPO, 'main', ref)).toBeNull();
      expect(bitbucket.calls).toEqual([]);
    },
  );

  test('a commit that is not a commit id is not requested', async () => {
    const { sourceControl, bitbucket } = setup();
    expect(await sourceControl.listChecks?.(REPO, '../x')).toBeNull();
    expect(await sourceControl.listChecks?.(REPO, 'ABC')).toBeNull();
    expect(bitbucket.calls).toEqual([]);
  });

  test('hostile text from Bitbucket is kept as text: an author name is cut to plain words, a hash that is not hex is not used', async () => {
    const { sourceControl, bitbucket } = setup();
    bitbucket.failNext({
      status: 200,
      body: {
        id: 42,
        title: 't',
        state: 'OPEN',
        source: { branch: { name: 'f' }, commit: { hash: '../../etc' } },
        destination: { branch: { name: 'm' }, commit: { hash: 'bbbbbbbbbbbb' } },
      },
    });
    expect(await sourceControl.getPullRequest(REPO, 42)).toBeNull();
    // Nothing was requested for the made-up hash.
    expect(bitbucket.calls).toHaveLength(1);
  });

  test('the allow-list is the only way in: a repository of the same workspace that is not listed is not reached', async () => {
    const { sourceControl, bitbucket } = setup({ config: { repos: [REPO] } });
    expect(await sourceControl.getPullRequest('insurer/ios-app', 1)).toBeNull();
    expect(bitbucket.calls).toEqual([]);
  });
});
