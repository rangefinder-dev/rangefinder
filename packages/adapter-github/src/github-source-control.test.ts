import {
  type SeedPullRequest,
  type SourceControlSeed,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import {
  commentableLines,
  findMentions,
  isRef,
  isSafePath,
  MAX_COMMENT_CHARS,
  MAX_REVIEW_COMMENTS,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';
import {
  API,
  ELSEWHERE,
  type Failure,
  type FakeGitHubOptions,
  fakeGitHub,
  PERSON_TOKEN,
  TOKEN,
} from './test-support/fake-github.js';

const REPO = 'insurer/claims-service';
const HEAD = 'b'.repeat(40);
const actor = { id: 'u-1', name: 'Ada Lovelace', email: 'ada@insurer.example' };

function make(
  options: FakeGitHubOptions = {},
  overrides: Record<string, unknown> = {},
  seed: SourceControlSeed = sampleSourceControl(),
) {
  const github = fakeGitHub(seed, options);
  const config = GitHubConfigSchema.parse({
    kind: 'github',
    tokenEnv: 'GITHUB_TOKEN',
    repos: seed.repos.map((r) => r.repo),
    ...overrides,
  });
  const sourceControl = new GitHubSourceControl(config, { token: TOKEN }, { fetch: github.fetch });
  return { github, sourceControl };
}

/** The sample with one pull request changed. */
function seedWith(
  change: (pr: SeedPullRequest, seed: SourceControlSeed) => void,
  number = 42,
): SourceControlSeed {
  const seed = sampleSourceControl();
  const pr = seed.repos[0]?.pullRequests.find((p) => p.number === number);
  if (!pr) throw new Error('no such pull request in the sample');
  change(pr, seed);
  return seed;
}

/** The cause of the PortUnavailableError a call rejects with. */
async function causeOf(call: Promise<unknown>): Promise<string> {
  const error = await call.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PortUnavailableError);
  expect((error as PortUnavailableError).port).toBe('source-control');
  return ((error as PortUnavailableError).cause as Error).message;
}

/** Every method, so a rule can be shown to hold for all of them. */
const everyCall = (sc: GitHubSourceControl, repo = REPO): Array<() => Promise<unknown>> => [
  () => sc.getPullRequest(repo, 42),
  () => sc.getDiff(repo, 42),
  () => sc.listChangedFiles(repo, 42),
  () => sc.readTextFile(repo, 'README.md', 'main'),
  () => sc.listDirectory(repo, '', 'main'),
  () => sc.findPullRequests(repo, { mentions: ['CLAIM-12'] }),
  () => sc.listReviewComments(repo, 42),
  () => sc.listIssueComments(repo, 42),
  () => sc.upsertSummaryComment(repo, 42, { marker: 'rangefinder:summary', body: 'Summary.', actor }),
  () =>
    sc.publishReview(repo, 42, {
      headSha: HEAD,
      comments: [{ path: 'src/routes.ts', line: 11, body: 'A comment.' }],
      actor,
    }),
];

describe('what it sends', () => {
  test('a bearer token, the API version, a user agent and the JSON media type', async () => {
    const { github, sourceControl } = make();
    await sourceControl.getPullRequest(REPO, 42);
    expect(github.calls).toHaveLength(1);
    expect(github.calls[0]).toMatchObject({
      method: 'GET',
      origin: API,
      path: '/repos/insurer/claims-service/pulls/42',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'rangefinder',
      },
    });
  });

  test('the configured API version', async () => {
    const { github, sourceControl } = make({}, { apiVersion: '2026-03-10' });
    await sourceControl.getPullRequest(REPO, 42);
    expect(github.calls[0]?.headers['x-github-api-version']).toBe('2026-03-10');
  });

  test('the diff is asked for with the diff media type, at the pull request’s own address', async () => {
    const { github, sourceControl } = make();
    await sourceControl.getDiff(REPO, 42);
    expect(github.calls.map((c) => [c.path, c.headers.accept])).toEqual([
      ['/repos/insurer/claims-service/pulls/42', 'application/vnd.github.diff'],
    ]);
  });

  test('lists ask for a hundred at a time and count the pages themselves', async () => {
    const { github, sourceControl } = make({ pageSize: 1 });
    await sourceControl.listChangedFiles(REPO, 42);
    expect(github.calls.map((c) => c.path)).toEqual([
      '/repos/insurer/claims-service/pulls/42/files?per_page=100&page=1',
      '/repos/insurer/claims-service/pulls/42/files?per_page=100&page=2',
    ]);
  });

  test('pull requests are looked through newest first, in every state', async () => {
    const { github, sourceControl } = make({ pageSize: 100 });
    await sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12'] });
    expect(github.calls.map((c) => c.path)).toEqual([
      '/repos/insurer/claims-service/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1',
    ]);
  });

  test('no keys to look for means no request at all', async () => {
    const { github, sourceControl } = make();
    expect(await sourceControl.findPullRequests(REPO, { mentions: [] })).toEqual({
      matches: [],
      truncated: false,
    });
    expect(await sourceControl.findPullRequests(REPO, { mentions: ['not a key', 'CLAIM'] })).toEqual({
      matches: [],
      truncated: false,
    });
    expect(github.calls).toEqual([]);
  });

  test('a file path is encoded piece by piece, and the ref as a query value', async () => {
    const seed = sampleSourceControl();
    const repo = seed.repos[0];
    if (repo) {
      repo.files['docs/what next?/notes #1.md'] = 'Notes.\n';
      repo.pullRequests[0] = { ...(repo.pullRequests[0] as SeedPullRequest), headRef: 'feature/a+b' };
    }
    const { github, sourceControl } = make({}, {}, seed);
    expect(await sourceControl.readTextFile(REPO, 'docs/what next?/notes #1.md', 'feature/a+b')).toEqual({
      text: 'Notes.\n',
      truncated: false,
    });
    expect(github.calls[0]?.path).toBe(
      '/repos/insurer/claims-service/contents/docs/what%20next%3F/notes%20%231.md?ref=feature%2Fa%2Bb',
    );
  });

  test('the account is asked for once, and not at all when it is configured', async () => {
    const first = make();
    await first.sourceControl.listIssueComments(REPO, 42);
    await first.sourceControl.listReviewComments(REPO, 42);
    expect(first.github.calls.filter((c) => c.path === '/user')).toHaveLength(1);

    const second = make({}, { login: 'Rangefinder-Bot' });
    const comments = await second.sourceControl.listIssueComments(REPO, 42);
    expect(second.github.calls.some((c) => c.path === '/user')).toBe(false);
    expect(comments?.every((c) => !c.own)).toBe(true);
    // Logins ignore letter case.
    await second.sourceControl.upsertSummaryComment(REPO, 42, { marker: 'm', body: 'x', actor });
    expect((await second.sourceControl.listIssueComments(REPO, 42))?.at(-1)?.own).toBe(true);
  });
});

describe('the token goes to the configured address and nowhere else', () => {
  test('every request asks for redirects to be an error, and none is followed', async () => {
    for (const [i, call] of everyCall(make().sourceControl).entries()) {
      const { github, sourceControl } = make();
      github.failNext('redirect');
      const cause = await causeOf(everyCall(sourceControl)[i]?.() ?? call());
      // Said as what it is: a renamed repo is not a network fault.
      expect(cause).toBe('GitHub answered with a redirect, which is never followed');
      expect(github.calls.filter((c) => c.origin === ELSEWHERE)).toEqual([]);
      expect(github.calls.every((c) => c.origin === API)).toBe(true);
      expect(github.calls).toHaveLength(1);
    }
  });

  test('a fetch that hands the redirect back instead of failing is still not followed', async () => {
    const { github } = make();
    const manual: typeof fetch = (input, init) => github.fetch(input, { ...init, redirect: 'manual' });
    const config = GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'T', repos: [REPO] });
    const sc = new GitHubSourceControl(config, { token: TOKEN }, { fetch: manual });
    github.failNext('redirect');
    expect(await causeOf(sc.getPullRequest(REPO, 42))).toBe(
      'GitHub answered with a redirect, which is never followed',
    );
    expect(github.calls.every((c) => c.origin === API)).toBe(true);
  });

  test('the next page is never taken from the address GitHub names', async () => {
    const { github, sourceControl } = make({ pageSize: 1 });
    for (const call of everyCall(sourceControl)) await call();
    // The fake's Link headers all point at another site.
    expect(github.calls.length).toBeGreaterThan(20);
    expect(github.calls.filter((c) => c.origin !== API)).toEqual([]);
    expect(github.calls.every((c) => c.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  test('the token is in no error, whatever fails', async () => {
    const failures: Failure[] = [
      'network',
      'hang',
      'redirect',
      'not-json',
      400,
      401,
      403,
      422,
      500,
      { status: 422, body: { message: `Validation Failed for Bearer ${TOKEN}`.slice(0, 30) } },
      { status: 429, headers: { 'retry-after': '5' } },
      { status: 200, body: { unexpected: TOKEN } },
    ];
    for (const failure of failures) {
      for (const [i] of everyCall(make().sourceControl).entries()) {
        const { github, sourceControl } = make({}, { timeoutMs: 20 });
        github.failNext(failure);
        const error = await (everyCall(sourceControl)[i]?.() ?? Promise.resolve()).then(
          () => null,
          (e: unknown) => e,
        );
        if (error === null) continue;
        expect(error).toBeInstanceOf(PortUnavailableError);
        const cause = (error as Error).cause as Error;
        const seen = `${(error as Error).message} ${cause.message} ${cause.stack} ${String(cause.cause)} ${JSON.stringify(error)}`;
        expect(seen).not.toContain(TOKEN);
        expect(cause.message.length).toBeLessThan(300);
      }
    }
  });

  test('a token that cannot be a header fails without being echoed', async () => {
    const config = GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'T', repos: [REPO] });
    // What a real fetch does with a header value it cannot send: refuses before any connection (a Response built
    // from the same headers refuses the same way), so the test never needs the network.
    const refuses: typeof fetch = async (_url, init) => new Response(null, { headers: init?.headers });
    const sc = new GitHubSourceControl(config, { token: 'bad\ntoken-SECRET' }, { fetch: refuses });
    const cause = await causeOf(sc.getPullRequest(REPO, 42));
    expect(cause).toBe('GitHub could not be reached: the request failed');
  });
});

describe('the allow-list', () => {
  test('a repo that is not listed is not found, and nothing is requested, on every method', async () => {
    const { github, sourceControl } = make({}, { repos: ['insurer/ios-app'] });
    for (const repo of [
      REPO,
      'insurer/ios-app-2',
      'other/ios-app',
      'insurer/ios-app/../claims-service',
      '',
    ]) {
      for (const call of everyCall(sourceControl, repo)) expect(await call()).toBeNull();
    }
    expect(github.calls).toEqual([]);
  });

  test('a listed repo is found whatever the letter case, and requested in the configured spelling', async () => {
    const { github, sourceControl } = make();
    expect((await sourceControl.getPullRequest('INSURER/Claims-Service', 42))?.repo).toBe(REPO);
    expect(github.calls[0]?.path).toBe('/repos/insurer/claims-service/pulls/42');
  });

  test('numbers that are not pull request numbers never reach GitHub', async () => {
    const { github, sourceControl } = make();
    for (const n of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 40]) {
      expect(await sourceControl.getPullRequest(REPO, n)).toBeNull();
      expect(await sourceControl.getDiff(REPO, n)).toBeNull();
      expect(await sourceControl.upsertSummaryComment(REPO, n, { marker: 'm', body: 'x', actor })).toBeNull();
    }
    expect(github.calls).toEqual([]);
  });
});

describe('paths and refs', () => {
  test('a path that climbs, starts at the root or hides a control character makes no request', async () => {
    const { github, sourceControl } = make();
    const paths = [
      '../secrets',
      '/etc/passwd',
      'a/../../b',
      'a/./b',
      'a//b',
      'a/',
      '..',
      '.',
      'a\\..\\b',
      'a\u0000b',
      'a\nb',
      'x'.repeat(2000),
    ];
    for (const path of paths) {
      expect(await sourceControl.readTextFile(REPO, path, 'main')).toBeNull();
      expect(await sourceControl.listDirectory(REPO, path, 'main')).toBeNull();
    }
    expect(await sourceControl.readTextFile(REPO, '', 'main')).toBeNull();
    for (const ref of [
      '',
      '../main',
      'a..b',
      'main?x=1',
      'main#x',
      'a b',
      '-main',
      'a//b',
      'main/',
      'x'.repeat(300),
    ]) {
      expect(await sourceControl.readTextFile(REPO, 'README.md', ref)).toBeNull();
      expect(await sourceControl.listDirectory(REPO, '', ref)).toBeNull();
    }
    expect(github.calls).toEqual([]);
  });

  test('the path and ref rules themselves', () => {
    for (const path of [
      'README.md',
      '.rangefinder/architecture.md',
      '.github/CODEOWNERS',
      'a b/c..d/e',
      '...',
    ]) {
      expect(isSafePath(path)).toBe(true);
    }
    for (const ref of [
      'main',
      'feature/CLAIM-12-form',
      'v1.2.3',
      'a'.repeat(40),
      'dependabot/npm/@scope/pkg',
    ]) {
      expect(isRef(ref)).toBe(true);
    }
  });

  test('a link or a submodule is not read as a file', async () => {
    for (const type of ['symlink', 'submodule']) {
      const { github, sourceControl } = make();
      github.failNext({ status: 200, body: { type, target: '/etc/passwd', size: 11 } });
      expect(await sourceControl.readTextFile(REPO, 'README.md', 'main')).toBeNull();
    }
  });

  test('a file that is not text is null', async () => {
    const { github, sourceControl } = make();
    const content = Buffer.from([0xff, 0xfe, 0x00, 0xd8, 0x00]).toString('base64');
    github.failNext({ status: 200, body: { type: 'file', size: 5, encoding: 'base64', content } });
    expect(await sourceControl.readTextFile(REPO, 'logo.png', 'main')).toBeNull();
  });

  test('a file over the limit is cut on a whole character and marked as cut', async () => {
    const seed = sampleSourceControl();
    // Two bytes each, so an odd limit falls inside a character.
    if (seed.repos[0]) seed.repos[0].files['big.md'] = 'é'.repeat(2000);
    const { sourceControl } = make({}, { maxFileBytes: 1025 }, seed);
    const file = await sourceControl.readTextFile(REPO, 'big.md', 'main');
    expect(file).toEqual({ text: 'é'.repeat(512), truncated: true });
  });

  test('a file too large for GitHub to send inline is empty and marked as cut', async () => {
    const seed = sampleSourceControl();
    if (seed.repos[0]) seed.repos[0].files['huge.md'] = 'x'.repeat(1_000_001);
    const { sourceControl } = make({}, {}, seed);
    expect(await sourceControl.readTextFile(REPO, 'huge.md', 'main')).toEqual({ text: '', truncated: true });
  });

  test('directory entries of a kind this adapter does not know are left out', async () => {
    const { github, sourceControl } = make();
    github.failNext({
      status: 200,
      body: [
        { name: 'b.md', type: 'file' },
        { name: 'a', type: 'dir' },
        { name: 'odd', type: 'portal' },
      ],
    });
    expect(await sourceControl.listDirectory(REPO, 'docs', 'main')).toEqual([
      { name: 'a', type: 'dir' },
      { name: 'b.md', type: 'file' },
    ]);
  });
});

describe('sizes and bounds', () => {
  const bigPatch = `@@ -0,0 +1,400 @@\n${Array.from({ length: 400 }, (_, i) => `+const line${i} = '${'x'.repeat(40)}';`).join('\n')}`;
  const big = () =>
    seedWith((pr) => {
      pr.files = [{ path: 'src/big.ts', status: 'added', additions: 400, deletions: 0, patch: bigPatch }];
    });

  test('an oversized diff is cut at a line end, with the flag set', async () => {
    const { sourceControl } = make({}, { maxDiffBytes: 2048 }, big());
    const diff = await sourceControl.getDiff(REPO, 42);
    expect(diff?.truncated).toBe(true);
    expect(Buffer.byteLength(diff?.text ?? '')).toBeLessThanOrEqual(2048);
    expect(Buffer.byteLength(diff?.text ?? '')).toBeGreaterThan(1900);
    expect(diff?.text.endsWith(';\n')).toBe(true);
    expect(diff?.text.startsWith('diff --git a/src/big.ts b/src/big.ts\n')).toBe(true);
  });

  test('a diff within the limit is whole', async () => {
    const { sourceControl } = make({}, {}, big());
    const diff = await sourceControl.getDiff(REPO, 42);
    expect(diff?.truncated).toBe(false);
    expect(diff?.text).toContain(bigPatch);
  });

  test('an endless diff is read only up to the limit', async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new TextEncoder().encode(`+line ${pulled}\n`.repeat(100)));
      },
    });
    const fetchEndless = (async () => new Response(endless, { status: 200 })) as unknown as typeof fetch;
    const config = GitHubConfigSchema.parse({
      kind: 'github',
      tokenEnv: 'T',
      repos: [REPO],
      maxDiffBytes: 4096,
    });
    const diff = await new GitHubSourceControl(config, { token: TOKEN }, { fetch: fetchEndless }).getDiff(
      REPO,
      42,
    );
    expect(diff?.truncated).toBe(true);
    expect(Buffer.byteLength(diff?.text ?? '')).toBeLessThanOrEqual(4096);
    expect(pulled).toBeLessThan(50);
  });

  test('a diff GitHub refuses to render as too large is empty, with the flag set', async () => {
    const { github, sourceControl } = make();
    github.failNext({
      status: 406,
      body: { message: 'Sorry, the diff exceeded the maximum number of lines' },
    });
    expect(await sourceControl.getDiff(REPO, 42)).toEqual({ text: '', truncated: true });
  });

  test('more changed files than the limit are cut, with the flag set', async () => {
    const seed = seedWith((pr) => {
      pr.files = Array.from({ length: 7 }, (_, i) => ({
        path: `src/f${i}.ts`,
        status: 'modified' as const,
        additions: 1,
        deletions: 1,
      }));
    });
    const { github, sourceControl } = make({ pageSize: 2 }, { maxChangedFiles: 5 }, seed);
    const list = await sourceControl.listChangedFiles(REPO, 42);
    expect(list?.truncated).toBe(true);
    expect(list?.files.map((f) => f.path)).toEqual([
      'src/f0.ts',
      'src/f1.ts',
      'src/f2.ts',
      'src/f3.ts',
      'src/f4.ts',
    ]);
    expect(github.calls).toHaveLength(3);
  });

  test('only so many pull requests are looked through, newest first, and the answer says so', async () => {
    const { sourceControl } = make({ pageSize: 2 }, { maxPullRequestsScanned: 2 });
    // The two most recently updated are 42 and 43; 44 (which mentions CLAIM-12 in its branch) is older.
    const found = await sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12'] });
    expect(found?.truncated).toBe(true);
    expect(found?.matches.map((m) => m.pullRequest.number)).toEqual([42]);
  });

  test('endless pagination becomes PortUnavailableError, after a bounded number of requests', async () => {
    const calls: Array<(sc: GitHubSourceControl) => Promise<unknown>> = [
      (sc) => sc.listChangedFiles(REPO, 42),
      (sc) => sc.listIssueComments(REPO, 42),
      (sc) => sc.listReviewComments(REPO, 42),
      (sc) => sc.findPullRequests(REPO, { mentions: ['CLAIM-12'] }),
      (sc) => sc.upsertSummaryComment(REPO, 42, { marker: 'm', body: 'x', actor }),
    ];
    for (const call of calls) {
      const { github, sourceControl } = make({ endless: true, pageSize: 2 });
      expect(await causeOf(call(sourceControl))).toBe('GitHub kept returning more pages than could be real');
      expect(github.calls.length).toBeLessThanOrEqual(62);
      expect(github.calls.some((c) => c.method !== 'GET')).toBe(false);
    }
  });

  test('endless full pages stop at the limit instead', async () => {
    const { github, sourceControl } = make({ endless: true, pageSize: 100 }, { maxChangedFiles: 3 });
    expect((await sourceControl.listChangedFiles(REPO, 42))?.truncated).toBe(true);
    expect(github.calls).toHaveLength(2);
  });

  test('a list that takes too long overall is abandoned', async () => {
    const { github } = make({ endless: true, pageSize: 1 });
    const slow: typeof fetch = async (input, init) => {
      await new Promise((r) => setTimeout(r, 3));
      return github.fetch(input, { ...init, signal: undefined });
    };
    const config = GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'T', repos: [REPO], timeoutMs: 1 });
    const sc = new GitHubSourceControl(config, { token: TOKEN }, { fetch: slow });
    expect(await causeOf(sc.listChangedFiles(REPO, 42))).toBe('GitHub took too long to list everything');
    expect(github.calls.length).toBeLessThan(10);
  });

  test('a page with more items than were asked for is not believed', async () => {
    const { github, sourceControl } = make();
    github.failNext({
      status: 200,
      body: Array.from({ length: 101 }, (_, i) => ({
        filename: `f${i}`,
        status: 'added',
        additions: 0,
        deletions: 0,
      })),
    });
    expect(await causeOf(sourceControl.listChangedFiles(REPO, 42))).toMatch(
      /^GitHub answered in a shape this adapter does not understand/,
    );
  });

  test('a JSON answer larger than could be real is not held', async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1_000_000).fill(0x20));
      },
    });
    const fetchEndless = (async () => new Response(endless, { status: 200 })) as unknown as typeof fetch;
    const config = GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'T', repos: [REPO] });
    const sc = new GitHubSourceControl(config, { token: TOKEN }, { fetch: fetchEndless });
    expect(await causeOf(sc.getPullRequest(REPO, 42))).toBe('GitHub answered with more than could be real');
    expect(pulled).toBeLessThan(30);
  });
});

describe('when GitHub fails', () => {
  test('malformed JSON becomes PortUnavailableError', async () => {
    for (const [i] of everyCall(make().sourceControl).entries()) {
      // The diff is text, so anything is a diff; every other call reads JSON first.
      if (i === 1) continue;
      const { github, sourceControl } = make();
      github.failNext('not-json');
      expect(await causeOf(everyCall(sourceControl)[i]?.() ?? Promise.resolve())).toMatch(
        /^GitHub answered with (something that is not JSON|a web page instead of data|an empty body|JSON that was cut off)/,
      );
    }
  });

  test('a hung request becomes PortUnavailableError once the timeout passes', async () => {
    for (const [i] of everyCall(make().sourceControl).entries()) {
      const { github, sourceControl } = make({}, { timeoutMs: 20 });
      github.failNext('hang');
      const started = Date.now();
      expect(await causeOf(everyCall(sourceControl)[i]?.() ?? Promise.resolve())).toBe(
        'GitHub could not be reached: the request timed out',
      );
      expect(Date.now() - started).toBeLessThan(2000);
    }
  });

  test('a body that stops arriving part way is a failure, not a short answer', async () => {
    const stalled = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"number":'));
          setTimeout(() => controller.error(new DOMException('The operation timed out', 'TimeoutError')), 5);
        },
      });
    const fetchStalled = (async () => new Response(stalled(), { status: 200 })) as unknown as typeof fetch;
    const config = GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'T', repos: [REPO] });
    const sc = new GitHubSourceControl(config, { token: TOKEN }, { fetch: fetchStalled });
    expect(await causeOf(sc.getPullRequest(REPO, 42))).toBe(
      'GitHub could not be reached: the request timed out',
    );
    expect(await causeOf(sc.getDiff(REPO, 42))).toBe('GitHub could not be reached: the request timed out');
  });

  test('a network failure names the network’s error code and nothing else', async () => {
    const { github, sourceControl } = make();
    github.failNext('network');
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toBe(
      'GitHub could not be reached: the request failed',
    );

    const refused = (async () => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
      });
    }) as unknown as typeof fetch;
    const config = GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'T', repos: [REPO] });
    const sc = new GitHubSourceControl(config, { token: TOKEN }, { fetch: refused });
    expect(await causeOf(sc.getPullRequest(REPO, 42))).toBe('GitHub could not be reached: ECONNREFUSED');
  });

  test('an error status is reported by number only', async () => {
    for (const status of [400, 401, 403, 500, 502]) {
      const { github, sourceControl } = make();
      github.failNext(status);
      expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toMatch(
        new RegExp(`^GitHub answered ${status}(,|$)`),
      );
    }
  });

  test('answers in an unexpected shape become PortUnavailableError', async () => {
    const shapes: unknown[] = [
      null,
      [],
      'text',
      42,
      {},
      { number: 'x' },
      { number: 42, title: 't', state: 'open', base: {}, head: {} },
    ];
    for (const body of shapes) {
      const { github, sourceControl } = make();
      github.failNext({ status: 200, body });
      expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toMatch(
        /^GitHub answered in a shape this adapter does not understand/,
      );
    }
    const { github, sourceControl } = make();
    github.failNext({ status: 200, body: { not: 'a list' } });
    expect(await causeOf(sourceControl.listIssueComments(REPO, 42))).toMatch(
      /^GitHub answered in a shape this adapter does not understand: /,
    );
  });

  test('rate limiting says when to retry', async () => {
    const reset = Math.floor(Date.parse('2026-11-22T10:00:00.000Z') / 1000);
    const cases: Array<[Failure, string]> = [
      [
        { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } },
        'retry after 2026-11-22T10:00:00.000Z',
      ],
      [
        { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } },
        'retry after 2026-11-22T10:00:00.000Z',
      ],
      [{ status: 403, headers: { 'retry-after': '60' } }, 'retry in 60 seconds'],
      [
        {
          status: 429,
          headers: { 'retry-after': '7', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
        },
        'retry in 7 seconds',
      ],
      [{ status: 429 }, 'retry later'],
      [
        { status: 429, headers: { 'retry-after': 'soon <script>', 'x-ratelimit-reset': 'never' } },
        'retry later',
      ],
    ];
    for (const [failure, when] of cases) {
      for (const [i] of everyCall(make().sourceControl).entries()) {
        const { github, sourceControl } = make();
        github.failNext(failure);
        expect(await causeOf(everyCall(sourceControl)[i]?.() ?? Promise.resolve())).toBe(
          `GitHub is limiting how often this token may ask; ${when}`,
        );
      }
    }
  });

  test('a 403 that is not rate limiting is just a 403', async () => {
    const { github, sourceControl } = make();
    github.failNext({
      status: 403,
      headers: { 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': '1795000000' },
    });
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toBe('GitHub answered 403');
  });

  test('a failure is not remembered: the next call works', async () => {
    const { github, sourceControl } = make();
    github.failNext(500);
    await causeOf(sourceControl.listIssueComments(REPO, 42));
    // The first request of the retry is the comments again; then the account, which was never learnt.
    github.failNext(500);
    await causeOf(sourceControl.getPullRequest(REPO, 42));
    expect(await sourceControl.listIssueComments(REPO, 42)).toHaveLength(2);
  });
});

describe('what it reads', () => {
  test('a pull request with no description, a deleted author and odd fields still reads', async () => {
    const { github, sourceControl } = make();
    github.failNext({
      status: 200,
      body: {
        number: 42,
        title: 'T',
        body: null,
        user: null,
        state: 'closed',
        merged: false,
        merged_at: null,
        html_url: 'javascript:alert(1)',
        updated_at: 'not a time',
        base: { ref: 'main' },
        head: { ref: 'x', sha: HEAD },
      },
    });
    expect(await sourceControl.getPullRequest(REPO, 42)).toEqual({
      repo: REPO,
      number: 42,
      title: 'T',
      body: '',
      author: 'ghost',
      state: 'closed',
      draft: false,
      baseRef: 'main',
      headRef: 'x',
      headSha: HEAD,
      url: '',
      updatedAt: '1970-01-01T00:00:00.000Z',
    });
  });

  test('merged is told from either field', async () => {
    const { sourceControl } = make();
    expect((await sourceControl.getPullRequest(REPO, 41))?.state).toBe('merged');
    const found = await sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-11'] });
    expect(found?.matches[0]?.pullRequest.state).toBe('merged');
  });

  test('a file status GitHub adds later is still a change', async () => {
    const { github, sourceControl } = make();
    github.failNext({
      status: 200,
      body: [{ filename: 'a', status: 'teleported', additions: 1, deletions: 0 }],
    });
    expect((await sourceControl.listChangedFiles(REPO, 42))?.files).toEqual([
      { path: 'a', status: 'changed', additions: 1, deletions: 0 },
    ]);
  });

  test('a renamed file keeps its old path', async () => {
    const seed = seedWith((pr) => {
      pr.files = [
        { path: 'src/new.ts', previousPath: 'src/old.ts', status: 'renamed', additions: 0, deletions: 0 },
      ];
    });
    const { sourceControl } = make({}, {}, seed);
    expect((await sourceControl.listChangedFiles(REPO, 42))?.files).toEqual(
      seed.repos[0]?.pullRequests[1]?.files,
    );
  });

  test('a review comment whose line has gone has no line', async () => {
    const seed = seedWith((pr) => {
      pr.reviewComments = [
        {
          id: '6001',
          author: 'priya-nair',
          body: 'Old.',
          path: 'src/x.ts',
          createdAt: '2026-11-20T05:30:00.000Z',
        },
      ];
    });
    const { sourceControl } = make({}, {}, seed);
    expect(await sourceControl.listReviewComments(REPO, 42)).toEqual([
      {
        id: '6001',
        author: 'priya-nair',
        body: 'Old.',
        path: 'src/x.ts',
        createdAt: '2026-11-20T05:30:00.000Z',
        own: false,
      },
    ]);
  });
});

describe('the summary comment', () => {
  const marker = 'rangefinder:summary';

  test('is created with POST, then replaced with PATCH on that comment only', async () => {
    const { github, sourceControl } = make({ pageSize: 100 });
    const first = await sourceControl.upsertSummaryComment(REPO, 42, { marker, body: 'One.', actor });
    await sourceControl.upsertSummaryComment(REPO, 42, { marker, body: 'Two.', actor });
    const writes = github.calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => [c.method, c.path])).toEqual([
      ['POST', '/repos/insurer/claims-service/issues/42/comments'],
      ['PATCH', `/repos/insurer/claims-service/issues/comments/${first?.id}`],
    ]);
    expect(writes[0]?.body).toEqual({
      body: '<!-- rangefinder:summary -->\nOne.\n\n_Posted by Rangefinder on behalf of Ada Lovelace._',
    });
    expect(writes[1]?.body).toEqual({
      body: '<!-- rangefinder:summary -->\nTwo.\n\n_Posted by Rangefinder on behalf of Ada Lovelace._',
    });
  });

  test('another account’s comment carrying the marker is never edited: no PATCH is sent for it', async () => {
    const { github, sourceControl } = make();
    await sourceControl.upsertSummaryComment(REPO, 42, { marker, body: 'One.', actor });
    expect(github.calls.filter((c) => c.method === 'PATCH')).toEqual([]);
    expect(github.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  test('its own comment that merely quotes the marker further down is not the summary', async () => {
    const seed = seedWith((pr, s) => {
      pr.issueComments.push({
        id: '5003',
        author: s.account,
        body: `Earlier note.\n<!-- ${marker} -->`,
        createdAt: '2026-11-20T07:00:00.000Z',
      });
    });
    const { sourceControl } = make({}, {}, seed);
    expect(
      (await sourceControl.upsertSummaryComment(REPO, 42, { marker, body: 'One.', actor }))?.created,
    ).toBe(true);
  });

  test('with several of its own, the oldest is the one replaced and the rest are left', async () => {
    const seed = seedWith((pr, s) => {
      for (const id of ['5003', '5004']) {
        pr.issueComments.push({
          id,
          author: s.account,
          body: `<!-- ${marker} -->\nOld ${id}.`,
          createdAt: '2026-11-20T07:00:00.000Z',
        });
      }
    });
    const { sourceControl } = make({}, {}, seed);
    expect(await sourceControl.upsertSummaryComment(REPO, 42, { marker, body: 'New.', actor })).toEqual({
      id: '5003',
      created: false,
    });
    const bodies = (await sourceControl.listIssueComments(REPO, 42))?.map((c) => c.body);
    expect(bodies?.[2]).toContain('New.');
    expect(bodies?.[3]).toContain('Old 5004.');
  });

  test('a body too long for GitHub is cut, and says so, with the footer intact', async () => {
    const { github, sourceControl } = make();
    await sourceControl.upsertSummaryComment(REPO, 42, { marker, body: 'x'.repeat(200_000), actor });
    const sent = String(github.calls.find((c) => c.method === 'POST')?.body.body);
    expect(sent.length).toBeLessThan(65_536);
    expect(sent.length).toBeGreaterThan(MAX_COMMENT_CHARS);
    expect(sent).toMatch(
      /\(Cut here: the rest was too long to post\.\)\n\n_Posted by Rangefinder on behalf of Ada Lovelace\._$/,
    );
  });

  test('nothing is written when the pull request is not there', async () => {
    const { github, sourceControl } = make();
    expect(await sourceControl.upsertSummaryComment(REPO, 999, { marker, body: 'x', actor })).toBeNull();
    expect(github.calls.map((c) => c.method)).toEqual(['GET']);
  });

  test('a comment that vanishes before it can be replaced is a failure, not a second comment', async () => {
    const { github, sourceControl } = make({ pageSize: 100 });
    await sourceControl.upsertSummaryComment(REPO, 42, { marker, body: 'One.', actor });
    const before = github.calls.length;
    const real = github.fetch;
    const sc = new GitHubSourceControl(
      GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'T', repos: [REPO] }),
      { token: TOKEN },
      {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === 'PATCH') github.failNext(404);
          return real(input, init);
        }) as typeof fetch,
      },
    );
    expect(await causeOf(sc.upsertSummaryComment(REPO, 42, { marker, body: 'Two.', actor }))).toBe(
      'GitHub no longer has the comment that was to be replaced',
    );
    expect(github.calls.slice(before).filter((c) => c.method === 'POST')).toEqual([]);
  });
});

describe('publishing a review', () => {
  const comment = { path: 'src/routes.ts', line: 11, body: 'Is this route behind sign-in?' };

  test('sends event COMMENT exactly, with the commit, right-side lines and in whose name', async () => {
    const { github, sourceControl } = make({ pageSize: 100 });
    const result = await sourceControl.publishReview(REPO, 42, { headSha: HEAD, comments: [comment], actor });
    const writes = github.calls.filter((c) => c.method !== 'GET');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.path).toBe('/repos/insurer/claims-service/pulls/42/reviews');
    expect(writes[0]?.body).toEqual({
      commit_id: HEAD,
      event: 'COMMENT',
      body: 'Comments from Rangefinder, posted on behalf of Ada Lovelace. They are advice: nothing here approves or blocks.',
      comments: [
        {
          path: 'src/routes.ts',
          line: 11,
          side: 'RIGHT',
          body: 'Is this route behind sign-in?\n\n_Rangefinder, on behalf of Ada Lovelace._',
        },
      ],
    });
    expect(result).toEqual({ reviewId: expect.stringMatching(/^\d+$/), posted: 1, skipped: [] });
    expect(github.reviews.map((r) => r.event)).toEqual(['COMMENT']);
  });

  test('no input can make it send any other event', async () => {
    const { github, sourceControl } = make();
    const sneaky = { headSha: HEAD, comments: [comment], actor, event: 'APPROVE' };
    await expect(sourceControl.publishReview(REPO, 42, sneaky as never)).rejects.toThrow();
    const hidden = { ...comment, body: 'LGTM', event: 'APPROVE', side: 'LEFT' };
    await expect(
      sourceControl.publishReview(REPO, 42, { headSha: HEAD, comments: [hidden as never], actor }),
    ).rejects.toThrow();
    expect(github.calls).toEqual([]);
    await sourceControl.publishReview(REPO, 42, {
      headSha: HEAD,
      comments: [{ ...comment, body: 'APPROVE' }],
      actor,
    });
    expect(github.reviews.map((r) => r.event)).toEqual(['COMMENT']);
  });

  test('the only writes it ever makes are comments and comment reviews', async () => {
    const { github, sourceControl } = make();
    for (const call of everyCall(sourceControl)) await call();
    const writes = github.calls
      .filter((c) => c.method !== 'GET')
      .map((c) => `${c.method} ${c.path.replace(/\d+/g, 'N')}`);
    expect(new Set(writes)).toEqual(
      new Set([
        'POST /repos/insurer/claims-service/issues/N/comments',
        'POST /repos/insurer/claims-service/pulls/N/reviews',
      ]),
    );
    expect(
      github.calls.some((c) => /merge|approve|dismiss|labels|state/i.test(c.path) && c.method !== 'GET'),
    ).toBe(false);
  });

  test('lines outside the diff are left out before sending, so GitHub does not reject the rest', async () => {
    const { github, sourceControl } = make();
    const result = await sourceControl.publishReview(REPO, 42, {
      headSha: HEAD,
      // Line 9 of routes.ts is before the hunk; line 6 of submit.ts is after the file's last line.
      comments: [
        { ...comment, line: 9 },
        comment,
        { path: 'src/claims/submit.ts', line: 6, body: 'x' },
        { path: 'README.md', line: 1, body: 'x' },
      ],
      actor,
    });
    expect(result?.posted).toBe(1);
    expect(result?.skipped.map((s) => `${s.path}:${s.line} ${s.reason}`)).toEqual([
      'src/routes.ts:9 not_in_diff',
      'src/claims/submit.ts:6 not_in_diff',
      'README.md:1 not_in_diff',
    ]);
    expect(github.reviews[0]?.comments).toHaveLength(1);
  });

  test('a file with no patch, such as a binary, has no lines to comment on', async () => {
    const seed = seedWith((pr) => {
      pr.files = [{ path: 'logo.png', status: 'added', additions: 0, deletions: 0 }];
    });
    const { github, sourceControl } = make({}, {}, seed);
    const result = await sourceControl.publishReview(REPO, 42, {
      headSha: HEAD,
      comments: [{ path: 'logo.png', line: 1, body: 'x' }],
      actor,
    });
    expect(result).toEqual({
      reviewId: null,
      posted: 0,
      skipped: [{ path: 'logo.png', line: 1, reason: 'not_in_diff' }],
    });
    expect(github.calls.every((c) => c.method === 'GET')).toBe(true);
  });

  test('the same comment twice in one review is sent once', async () => {
    const { github, sourceControl } = make();
    const result = await sourceControl.publishReview(REPO, 42, {
      headSha: HEAD,
      comments: [comment, comment],
      actor,
    });
    expect(result?.posted).toBe(1);
    expect(result?.skipped).toEqual([{ path: 'src/routes.ts', line: 11, reason: 'duplicate' }]);
    expect(github.reviews[0]?.comments).toHaveLength(1);
  });

  test('somebody else saying the same thing on the same line is not a duplicate', async () => {
    const seed = seedWith((pr) => {
      pr.reviewComments.push({
        id: '6002',
        author: 'priya-nair',
        body: `${comment.body}\n\n_Rangefinder, on behalf of Ada Lovelace._`,
        path: comment.path,
        line: comment.line,
        createdAt: '2026-11-20T05:40:00.000Z',
      });
    });
    const { sourceControl } = make({}, {}, seed);
    expect(
      (await sourceControl.publishReview(REPO, 42, { headSha: HEAD, comments: [comment], actor }))?.posted,
    ).toBe(1);
  });

  test('one review carries a bounded number of comments; the rest are reported', async () => {
    const { github, sourceControl } = make();
    const many = Array.from({ length: MAX_REVIEW_COMMENTS + 3 }, (_, i) => ({
      ...comment,
      body: `Comment ${i}.`,
    }));
    const result = await sourceControl.publishReview(REPO, 42, { headSha: HEAD, comments: many, actor });
    expect(result?.posted).toBe(MAX_REVIEW_COMMENTS);
    expect(result?.skipped).toEqual(
      Array.from({ length: 3 }, () => ({ path: 'src/routes.ts', line: 11, reason: 'too_many' })),
    );
    expect(github.reviews[0]?.comments).toHaveLength(MAX_REVIEW_COMMENTS);
  });

  test('a stale head stops after one read', async () => {
    const { github, sourceControl } = make();
    await sourceControl.publishReview(REPO, 42, { headSha: 'c'.repeat(40), comments: [comment], actor });
    expect(github.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /repos/insurer/claims-service/pulls/42',
    ]);
  });

  test('a review GitHub rejects explains itself, briefly', async () => {
    const { github } = make({ pageSize: 100 });
    const real = github.fetch;
    const sc = new GitHubSourceControl(
      GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'T', repos: [REPO] }),
      { token: TOKEN },
      {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === 'POST') {
            github.failNext({
              status: 422,
              body: { message: `Validation Failed:\n ${'line must be part of the diff '.repeat(40)}` },
            });
          }
          return real(input, init);
        }) as typeof fetch,
      },
    );
    const cause = await causeOf(sc.publishReview(REPO, 42, { headSha: HEAD, comments: [comment], actor }));
    expect(cause).toMatch(/^GitHub answered 422: Validation Failed: line must be part of the diff /);
    expect(cause.length).toBeLessThanOrEqual('GitHub answered 422: '.length + 200);
  });
});

describe('the shared rules', () => {
  test('a key is mentioned only as a whole word', () => {
    const found = (text: string) => findMentions(text, ['CLAIM-1']).length === 1;
    for (const text of [
      'CLAIM-1',
      'claim-1',
      'Fix (CLAIM-1)',
      'CLAIM-1: fix',
      'feature/CLAIM-1-form',
      'x CLAIM-1.',
      'CLAIM-1_form',
      '[CLAIM-1]',
      'SUB-CLAIM-1',
      'CLAIM-12 and CLAIM-1',
    ]) {
      expect([text, found(text)]).toEqual([text, true]);
    }
    for (const text of [
      'CLAIM-12',
      'CLAIM-10',
      'XCLAIM-1',
      'MY_CLAIM-1',
      '2CLAIM-1',
      'CLAIM-1a',
      'CLAIM -1',
      'CLAIM1',
      'CLAIM-',
      '',
    ]) {
      expect([text, found(text)]).toEqual([text, false]);
    }
  });

  test('keys come back once each, in the caller’s spelling and order; what is not a key is ignored', () => {
    expect(
      findMentions('claim-12 CLAIM-11 Claim-12', [
        'CLAIM-12',
        'claim-12',
        'CLAIM-11',
        'QUOTE-1',
        '.*',
        'CLAIM-1|CLAIM-11',
      ]),
    ).toEqual(['CLAIM-12', 'CLAIM-11']);
    expect(findMentions('CLAIM-12', [])).toEqual([]);
  });

  test('hostile text does not slow the search down', () => {
    const started = Date.now();
    for (const text of [
      'a'.repeat(500_000),
      'a-'.repeat(250_000),
      'A_'.repeat(250_000),
      `${'CLAIM-'.repeat(80_000)}1`,
      '-1'.repeat(250_000),
    ]) {
      findMentions(text, ['CLAIM-1']);
    }
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('commentable lines are the added and context lines of each hunk, in new-file numbering', () => {
    const patch = [
      '@@ -10,4 +10,5 @@ export const routes = [',
      ' context 10',
      '-removed',
      '+added 11',
      '+added 12',
      ' context 13',
      '\\ No newline at end of file',
      '@@ -40,2 +41,2 @@',
      ' context 41',
      '+added 42',
    ].join('\n');
    expect([...commentableLines(patch)]).toEqual([10, 11, 12, 13, 41, 42]);
    expect([...commentableLines('')]).toEqual([]);
    expect([...commentableLines('Binary files differ')]).toEqual([]);
    // In a whole diff, the lines of one file's header are not lines of the file before it.
    const diff = `diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1,2 @@\n one\n+two\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -0,0 +5 @@\n+five\n`;
    expect([...commentableLines(diff)]).toEqual([1, 2, 5]);
  });
});

describe('checking that a repo can be read', () => {
  test('checkRepo costs one request, reads only, and counts the open pull requests', async () => {
    const seed = sampleSourceControl();
    const open = seed.repos.find((r) => r.repo === REPO)?.pullRequests.filter((pr) => pr.state === 'open');
    const { sourceControl, github } = make({ pageSize: 100 });
    expect(await sourceControl.checkRepo(REPO)).toEqual({
      repo: REPO,
      openPullRequests: open?.length,
      more: false,
    });
    expect(github.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET /repos/${REPO}/pulls?state=open&per_page=100&page=1`,
    ]);
  });

  test('checkRepo says when there are more open pull requests than it counted', async () => {
    const { sourceControl, github } = make({ pageSize: 1 });
    expect(await sourceControl.checkRepo(REPO)).toMatchObject({ openPullRequests: 1, more: true });
    expect(github.calls).toHaveLength(1);
  });

  test('checkRepo asks nothing about a repo that is not on the list', async () => {
    const { sourceControl, github } = make();
    expect(await sourceControl.checkRepo('someone/else')).toBeNull();
    expect(github.calls).toEqual([]);
  });

  test('checkRepo is null when GitHub says the repo is not there', async () => {
    const { sourceControl, github } = make();
    github.failNext(404);
    expect(await sourceControl.checkRepo(REPO)).toBeNull();
  });

  test('a refused token is an outage that names the status and never the token', async () => {
    const { sourceControl, github } = make();
    github.failNext(401);
    const failed = await sourceControl.checkRepo(REPO).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(PortUnavailableError);
    expect(((failed as Error).cause as Error).message).toBe('GitHub answered 401');
    expect(JSON.stringify(failed, Object.getOwnPropertyNames(failed))).not.toContain(TOKEN);
  });

  test('whoAmI uses the configured login without asking, and otherwise asks once', async () => {
    const configured = make({}, { login: 'my-app[bot]' });
    expect(await configured.sourceControl.whoAmI()).toBe('my-app[bot]');
    expect(configured.github.calls).toEqual([]);

    const asked = make();
    expect(await asked.sourceControl.whoAmI()).toBe(sampleSourceControl().account);
    expect(await asked.sourceControl.whoAmI()).toBe(sampleSourceControl().account);
    expect(asked.github.calls.map((c) => c.path)).toEqual(['/user']);
  });

  test('whoAmI is null when GitHub will not say, as for an app installation token', async () => {
    const { sourceControl, github } = make();
    github.failNext(404);
    expect(await sourceControl.whoAmI()).toBeNull();
  });
});

describe('for a change log', () => {
  const MERGE = 'c'.repeat(40);

  test('a merged pull request says which commit the merge made, and an open one says nothing', async () => {
    const seed = seedWith((pr) => {
      pr.state = 'merged';
      pr.mergeCommitSha = MERGE;
    });
    const { sourceControl } = make({}, {}, seed);
    expect((await sourceControl.getPullRequest(REPO, 42))?.mergeCommitSha).toBe(MERGE);
    const open = make().sourceControl;
    expect(await open.getPullRequest(REPO, 42)).not.toHaveProperty('mergeCommitSha');
  });

  test('a merged pull request says when it was merged, apart from when it last changed; an open one has no merge time', async () => {
    const seed = seedWith((pr) => {
      pr.state = 'merged';
      pr.mergedAt = '2026-11-01T10:00:00.000Z';
      pr.updatedAt = '2026-11-20T09:00:00.000Z';
    });
    const { sourceControl } = make({}, {}, seed);
    const one = await sourceControl.getPullRequest(REPO, 42);
    expect([one?.mergedAt, one?.updatedAt]).toEqual(['2026-11-01T10:00:00.000Z', '2026-11-20T09:00:00.000Z']);
    // The list a search goes by carries it too.
    const found = await sourceControl.findPullRequests(REPO, { mentions: [one?.title.split(' ')[0] ?? ''] });
    expect(found?.matches.map((match) => match.pullRequest.mergedAt)).toContain('2026-11-01T10:00:00.000Z');
    expect(await make().sourceControl.getPullRequest(REPO, 42)).not.toHaveProperty('mergedAt');
  });

  test('two refs are compared: the commits between, oldest first, titles cut to one line', async () => {
    const seed = sampleSourceControl();
    const repo = seed.repos[0];
    if (!repo) throw new Error('no repo');
    repo.comparisons = [
      {
        base: 'v1.2.0',
        head: 'v1.3.0',
        commits: [
          { sha: 'a'.repeat(40), title: 'Record a claim\n\nLong body <script>', author: 'Ada' },
          { sha: 'b'.repeat(40), title: 'x'.repeat(500), author: '' },
        ],
      },
    ];
    const { sourceControl, github } = make({}, {}, seed);
    const compared = await sourceControl.compareRefs?.(REPO, 'v1.2.0', 'v1.3.0');
    expect(compared?.total).toBe(2);
    expect(compared?.truncated).toBe(false);
    expect(compared?.commits[0]).toEqual({ sha: 'a'.repeat(40), title: 'Record a claim', author: 'Ada' });
    expect(compared?.commits[1]?.title.length).toBeLessThanOrEqual(200);
    expect(github.calls.at(-1)?.path).toBe(`/repos/${REPO}/compare/v1.2.0...v1.3.0?per_page=100&page=1`);
  });

  test('the merge base of two refs is the commit they both grew from, read in one request', async () => {
    const seed = sampleSourceControl();
    const repo = seed.repos[0];
    if (!repo) throw new Error('no repo');
    repo.comparisons = [{ base: 'main', head: 'feature', commits: [], mergeBase: 'c'.repeat(40) }];
    const { sourceControl, github } = make({}, {}, seed);
    expect(await sourceControl.mergeBase?.(REPO, 'main', 'feature')).toBe('c'.repeat(40));
    expect(github.calls.at(-1)?.path).toBe(`/repos/${REPO}/compare/main...feature?per_page=1&page=1`);
    // Not found, a ref that is not one, and an answer that names no merge base: null, never a guess.
    expect(await sourceControl.mergeBase?.(REPO, 'main', 'nope')).toBeNull();
    expect(await sourceControl.mergeBase?.(REPO, 'main', 'a..b')).toBeNull();
    repo.comparisons = [{ base: 'main', head: 'feature', commits: [] }];
    expect(await make({}, {}, seed).sourceControl.mergeBase?.(REPO, 'main', 'feature')).toBeNull();
  });

  test('a long comparison is read a hundred commits at a time, and says how many it does not list', async () => {
    const seed = sampleSourceControl();
    const repo = seed.repos[0];
    if (!repo) throw new Error('no repo');
    const commit = (i: number) => ({
      sha: i.toString(16).padStart(40, '0'),
      title: `Commit ${i}`,
      author: 'Ada',
    });
    repo.comparisons = [
      { base: 'a', head: 'b', commits: Array.from({ length: 230 }, (_, i) => commit(i)) },
      { base: 'a', head: 'c', commits: Array.from({ length: 300 }, (_, i) => commit(i)) },
    ];
    const { sourceControl, github } = make({ pageSize: 100 }, {}, seed);
    const all = await sourceControl.compareRefs?.(REPO, 'a', 'b');
    expect(all?.commits).toHaveLength(230);
    expect(all).toMatchObject({ total: 230, truncated: false });
    expect(all?.commits.at(-1)?.title).toBe('Commit 229');
    const pages = github.calls
      .filter((call) => call.path.includes('/compare/a...b'))
      .map((call) => call.path.split('?')[1]);
    expect(pages).toEqual(['per_page=100&page=1', 'per_page=100&page=2', 'per_page=100&page=3']);
    // More than are ever listed: the count is whole, and it says they are not all there.
    const cut = await sourceControl.compareRefs?.(REPO, 'a', 'c');
    expect(cut?.commits).toHaveLength(250);
    expect(cut).toMatchObject({ total: 300, truncated: true });
  });

  test('refs that are not there, or could never be refs, are null, and the second kind asks nothing', async () => {
    const { sourceControl, github } = make();
    expect(await sourceControl.compareRefs?.(REPO, 'v0', 'v9')).toBeNull();
    const before = github.calls.length;
    expect(await sourceControl.compareRefs?.(REPO, '../x', 'main')).toBeNull();
    expect(await sourceControl.compareRefs?.(REPO, 'main', 'a..b')).toBeNull();
    expect(await sourceControl.compareRefs?.('nobody/nothing', 'main', 'main')).toBeNull();
    expect(github.calls.length).toBe(before);
  });
});

describe('acting as one person', () => {
  const PERSON = PERSON_TOKEN;

  test('every request carries the person’s token and none the deployment’s', async () => {
    const { github, sourceControl } = make();
    const own = sourceControl.actingAs({ token: PERSON, login: 'ada-gh' });
    await own.listIssueComments(REPO, 42);
    await own.upsertSummaryComment(REPO, 42, { marker: 'm', body: 'x', actor });
    expect(github.calls.length).toBeGreaterThan(0);
    for (const call of github.calls) expect(call.headers.authorization).toBe(`Bearer ${PERSON}`);
    // The deployment's own copy is unchanged.
    await sourceControl.listIssueComments(REPO, 42);
    expect(github.calls.at(-1)?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  test('only that person’s comments count as theirs, and the allow-list is the same', async () => {
    const { sourceControl } = make();
    const own = sourceControl.actingAs({ token: PERSON, login: 'ada-gh' });
    await own.upsertSummaryComment(REPO, 42, { marker: 'm', body: 'x', actor });
    expect((await own.listIssueComments(REPO, 42))?.filter((c) => c.own)).toHaveLength(0);
    expect(await own.getPullRequest(ELSEWHERE, 42)).toBeNull();
  });
});
