import { type SourceControlSeed, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { GitLabConfigSchema } from './config.js';
import { GitLabSourceControl } from './gitlab-source-control.js';
import {
  BASE,
  ELSEWHERE,
  type FakeGitLabOptions,
  fakeGitLab,
  PERSON_TOKEN,
  TOKEN,
} from './test-support/fake-gitlab.js';

const REPO = 'insurer/claims-service';
const actor = { id: 'u-1', name: 'Ada Lovelace', email: 'ada@insurer.example' };
const sha = (n: number) => n.toString(16).padStart(40, '0');

function setup(
  options: { seed?: SourceControlSeed; fake?: FakeGitLabOptions; config?: Record<string, unknown> } = {},
) {
  const seed = options.seed ?? sampleSourceControl();
  const gitlab = fakeGitLab(seed, options.fake ?? {});
  const config = GitLabConfigSchema.parse({
    kind: 'gitlab',
    baseUrl: BASE,
    tokenEnv: 'GITLAB_TOKEN',
    repos: seed.repos.map((r) => r.repo),
    ...options.config,
  });
  const sourceControl = new GitLabSourceControl(config, { token: TOKEN }, { fetch: gitlab.fetch });
  return { gitlab, sourceControl, seed };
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
  test('the token goes in PRIVATE-TOKEN and nowhere else, to the configured address only', async () => {
    const { sourceControl, gitlab } = setup();
    await sourceControl.getPullRequest(REPO, 42);
    const call = gitlab.calls[0];
    expect(call?.origin).toBe('https://gitlab.example');
    expect(call?.path).toBe('/api/v4/projects/insurer%2Fclaims-service/merge_requests/42');
    expect(call?.headers['private-token']).toBe(TOKEN);
    expect(call?.headers.authorization).toBeUndefined();
    expect(gitlab.calls.every((c) => c.origin === 'https://gitlab.example')).toBe(true);
  });

  test('a project in groups is one URL-encoded path, with its slashes written %2F', async () => {
    const seed = sampleSourceControl();
    const home = seed.repos.find((r) => r.repo === REPO);
    if (!home) throw new Error('no repo');
    home.repo = 'insurer/platform/Team-A/claims-service';
    const { sourceControl, gitlab } = setup({ seed });
    const pr = await sourceControl.getPullRequest('INSURER/platform/team-a/claims-service', 42);
    expect(pr?.repo).toBe('insurer/platform/Team-A/claims-service');
    expect(gitlab.calls[0]?.path).toBe(
      '/api/v4/projects/insurer%2Fplatform%2FTeam-A%2Fclaims-service/merge_requests/42',
    );
    expect(
      (await sourceControl.findPullRequests(home.repo, { mentions: ['CLAIM-12'] }))?.matches.length,
    ).toBeGreaterThan(0);
    expect(await sourceControl.checkRepo(home.repo)).toMatchObject({ repo: home.repo });
    expect(await sourceControl.readTextFile(home.repo, '.rangefinder/architecture.md', 'main')).toMatchObject(
      { truncated: false },
    );
  });

  test('a file path is encoded whole, slashes included', async () => {
    const { sourceControl, gitlab } = setup();
    await sourceControl.readTextFile(REPO, '.rangefinder/architecture.md', 'main');
    expect(gitlab.calls[0]?.path).toBe(
      '/api/v4/projects/insurer%2Fclaims-service/repository/files/.rangefinder%2Farchitecture.md/raw?ref=main',
    );
  });

  test('a self-managed address with a path of its own is used as it is', async () => {
    const { sourceControl, gitlab } = setup({
      fake: { base: 'https://git.example/gitlab/api/v4' },
      config: { baseUrl: 'https://git.example/gitlab/api/v4' },
    });
    await sourceControl.getPullRequest(REPO, 42);
    expect(gitlab.calls[0]?.origin).toBe('https://git.example');
    expect(gitlab.calls[0]?.path).toBe('/gitlab/api/v4/projects/insurer%2Fclaims-service/merge_requests/42');
  });

  test('actingAs uses the person’s token and their username, and the same projects', async () => {
    const { sourceControl, gitlab } = setup();
    const person = sourceControl.actingAs?.({ token: PERSON_TOKEN, login: 'ada' });
    await person?.getPullRequest(REPO, 42);
    expect(gitlab.calls.at(-1)?.headers['private-token']).toBe(PERSON_TOKEN);
    expect(await person?.whoAmI()).toBe('ada');
    expect(await person?.getPullRequest('nobody/nothing', 1)).toBeNull();
  });

  test('listRepos names the configured projects without asking GitLab', () => {
    const { sourceControl, gitlab } = setup();
    expect(sourceControl.listRepos?.()).toContain(REPO);
    expect(gitlab.calls).toEqual([]);
  });
});

describe('how a merge request maps onto a pull request', () => {
  test('opened, merged and closed; draft; the merge commit only when merged', async () => {
    const seed = sampleSourceControl();
    const all = seed.repos.flatMap((r) => r.pullRequests.map((p) => ({ repo: r.repo, pr: p })));
    const merged = all.find((x) => x.pr.state === 'merged');
    const open = all.find((x) => x.pr.state === 'open' && !x.pr.draft);
    const draft = all.find((x) => x.pr.draft);
    if (!merged || !open || !draft) throw new Error('the sample lacks a case');
    const { sourceControl, gitlab } = setup({ seed });
    expect(await sourceControl.getPullRequest(merged.repo, merged.pr.number)).toMatchObject({
      state: 'merged',
    });
    expect(await sourceControl.getPullRequest(open.repo, open.pr.number)).toMatchObject({
      state: 'open',
      draft: false,
    });
    expect((await sourceControl.getPullRequest(open.repo, open.pr.number))?.mergeCommitSha).toBeUndefined();
    expect((await sourceControl.getPullRequest(draft.repo, draft.pr.number))?.draft).toBe(true);
    expect(gitlab.forbidden).toEqual([]);
  });

  test('"locked" (a merge under way) is open; "closed" is closed; a squash commit stands in for a merge commit', async () => {
    const mr = (extra: Record<string, unknown>) => ({
      iid: 7,
      title: 't',
      description: null,
      author: null,
      state: 'opened',
      target_branch: 'main',
      source_branch: 'feature',
      sha: sha(1),
      web_url: 'http://not-https.example/x',
      updated_at: null,
      ...extra,
    });
    const fetchOf = (extra: Record<string, unknown>) =>
      (async () => {
        return new Response(JSON.stringify(mr(extra)), { status: 200 });
      }) as unknown as typeof fetch;
    const config = GitLabConfigSchema.parse({ kind: 'gitlab', tokenEnv: 'T', repos: [REPO] });
    const read = (extra: Record<string, unknown>) =>
      new GitLabSourceControl(config, { token: 'x' }, { fetch: fetchOf(extra) }).getPullRequest(REPO, 7);
    expect((await read({ state: 'locked' }))?.state).toBe('open');
    expect((await read({ state: 'closed' }))?.state).toBe('closed');
    const squashed = await read({
      state: 'merged',
      merged_at: '2026-11-02T00:00:00.000Z',
      squash_commit_sha: sha(9),
    });
    expect(squashed).toMatchObject({
      state: 'merged',
      mergeCommitSha: sha(9),
      mergedAt: '2026-11-02T00:00:00.000Z',
    });
    // A merge request that was not merged never claims a merge commit, and an unreadable time is the epoch, not a guess.
    const opened = await read({ merge_commit_sha: sha(8) });
    expect(opened?.mergeCommitSha).toBeUndefined();
    expect(opened?.updatedAt).toBe('1970-01-01T00:00:00.000Z');
    // No author is "ghost"; a link that is not https is not passed on; "work_in_progress" still says draft.
    expect(opened).toMatchObject({ author: 'ghost', url: '' });
    expect((await read({ work_in_progress: true }))?.draft).toBe(true);
  });

  test('a merge request with no commits has no head to name, so it is not found and is left out of lists', async () => {
    const config = GitLabConfigSchema.parse({ kind: 'gitlab', tokenEnv: 'T', repos: [REPO] });
    const empty = {
      iid: 7,
      title: 'CLAIM-1 empty',
      author: { username: 'ada' },
      state: 'opened',
      target_branch: 'main',
      source_branch: 'x',
      sha: null,
    };
    const fetch = (async (url: string) =>
      new Response(JSON.stringify(String(url).includes('?') ? [empty] : empty), {
        status: 200,
      })) as unknown as typeof globalThis.fetch;
    const sourceControl = new GitLabSourceControl(config, { token: 'x' }, { fetch });
    expect(await sourceControl.getPullRequest(REPO, 7)).toBeNull();
    expect(await sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-1'] })).toEqual({
      matches: [],
      truncated: false,
    });
  });
});

describe('files and diffs', () => {
  test('the diff is put together from each file’s hunks under a header, new and removed files against /dev/null', async () => {
    const seed = sampleSourceControl();
    const home = seed.repos.find((r) => r.repo === REPO);
    const pr = home?.pullRequests.find((p) => p.files.some((f) => f.status === 'added'));
    if (!pr) throw new Error('no case');
    const { sourceControl } = setup({ seed });
    const diff = await sourceControl.getDiff(REPO, pr.number);
    const added = pr.files.find((f) => f.status === 'added');
    expect(diff?.text).toContain(
      `diff --git a/${added?.path} b/${added?.path}\n--- /dev/null\n+++ b/${added?.path}\n@@`,
    );
    expect(diff?.truncated).toBe(false);
  });

  test('line counts are counted from the hunks, a renamed file names its old path, and statuses come from GitLab’s flags', async () => {
    const seed = sampleSourceControl();
    const home = seed.repos.find((r) => r.repo === REPO);
    const pr = home?.pullRequests[0];
    if (!pr) throw new Error('no pr');
    pr.files = [
      {
        path: 'a.ts',
        status: 'modified',
        additions: 2,
        deletions: 1,
        patch: '@@ -1,2 +1,3 @@\n keep\n-old\n+new\n+newer\n\\ No newline at end of file',
      },
      { path: 'b.ts', status: 'renamed', previousPath: 'old/b.ts', additions: 0, deletions: 0, patch: '' },
      { path: 'c.ts', status: 'removed', additions: 0, deletions: 1, patch: '@@ -1 +0,0 @@\n-gone' },
    ];
    const { sourceControl } = setup({ seed });
    expect(await sourceControl.listChangedFiles(REPO, pr.number)).toEqual({
      files: [
        { path: 'a.ts', status: 'modified', additions: 2, deletions: 1 },
        { path: 'b.ts', status: 'renamed', additions: 0, deletions: 0, previousPath: 'old/b.ts' },
        { path: 'c.ts', status: 'removed', additions: 0, deletions: 1 },
      ],
      truncated: false,
    });
  });

  test('a file GitLab will not show is listed, and both the list and the diff say they are cut', async () => {
    const seed = sampleSourceControl();
    const home = seed.repos.find((r) => r.repo === REPO);
    const pr = home?.pullRequests.find((p) => p.files.length > 0);
    const big = pr?.files[0]?.path;
    if (!pr || !big) throw new Error('no case');
    const { sourceControl } = setup({ seed, fake: { tooLarge: [big] } });
    const files = await sourceControl.listChangedFiles(REPO, pr.number);
    expect(files?.truncated).toBe(true);
    expect(files?.files.map((f) => f.path)).toContain(big);
    const diff = await sourceControl.getDiff(REPO, pr.number);
    expect(diff?.truncated).toBe(true);
    expect(diff?.text).toContain(`diff --git a/${big} b/${big}\n`);
  });

  test('a diff over the limit is cut at a line end and marked, and the changed-file list is capped', async () => {
    const seed = sampleSourceControl();
    const home = seed.repos.find((r) => r.repo === REPO);
    const pr = home?.pullRequests[0];
    if (!pr) throw new Error('no pr');
    pr.files = Array.from({ length: 5 }, (_, i) => ({
      path: `f${i}.ts`,
      status: 'modified' as const,
      additions: 1,
      deletions: 0,
      patch: `@@ -1 +1,2 @@\n context\n+${'x'.repeat(400)}`,
    }));
    const { sourceControl } = setup({ seed, config: { maxDiffBytes: 1024, maxChangedFiles: 3 } });
    const diff = await sourceControl.getDiff(REPO, pr.number);
    expect(diff?.truncated).toBe(true);
    expect(Buffer.byteLength(diff?.text ?? '')).toBeLessThanOrEqual(1024);
    expect(diff?.text.endsWith('\n')).toBe(true);
    expect((await sourceControl.listChangedFiles(REPO, pr.number))?.files).toHaveLength(3);
    expect((await sourceControl.listChangedFiles(REPO, pr.number))?.truncated).toBe(true);
  });

  test('a file over the limit is cut and marked; one that is not text is not found', async () => {
    const seed = sampleSourceControl();
    const home = seed.repos.find((r) => r.repo === REPO);
    if (!home) throw new Error('no repo');
    home.files['big.txt'] = 'é'.repeat(2000);
    home.files['binary.bin'] = '\uFFFD\uFFFD';
    const { sourceControl, gitlab } = setup({ seed, config: { maxFileBytes: 1025 } });
    const cut = await sourceControl.readTextFile(REPO, 'big.txt', 'main');
    expect(cut?.truncated).toBe(true);
    // 1025 bytes would end inside a two-byte character: it ends on a whole one.
    expect(cut?.text).toBe('é'.repeat(512));
    // A response that is not UTF-8 is not text.
    const raw = async () => new Response(new Uint8Array([0xff, 0xfe, 0xfd]), { status: 200 });
    const config = GitLabConfigSchema.parse({ kind: 'gitlab', tokenEnv: 'T', repos: [REPO] });
    expect(
      await new GitLabSourceControl(
        config,
        { token: 'x' },
        { fetch: raw as unknown as typeof fetch },
      ).readTextFile(REPO, 'a.bin', 'main'),
    ).toBeNull();
    expect(gitlab.forbidden).toEqual([]);
  });

  test('a directory is listed with kinds (a link and a submodule too), and where GitLab answers for a missing one with an empty list it is not found', async () => {
    const config = GitLabConfigSchema.parse({ kind: 'gitlab', tokenEnv: 'T', repos: [REPO] });
    const entries = [
      { name: 'z', type: 'tree', mode: '040000' },
      { name: 'link', type: 'blob', mode: '120000' },
      { name: 'a.md', type: 'blob', mode: '100644' },
      { name: 'sub', type: 'commit', mode: '160000' },
      { name: 'odd', type: 'surprise', mode: '0' },
    ];
    const fetch = (async (url: string) =>
      new Response(JSON.stringify(String(url).includes('path=empty') ? [] : entries), {
        status: 200,
      })) as unknown as typeof globalThis.fetch;
    const sourceControl = new GitLabSourceControl(config, { token: 'x' }, { fetch });
    expect(await sourceControl.listDirectory(REPO, '', 'main')).toEqual([
      { name: 'a.md', type: 'file' },
      { name: 'link', type: 'symlink' },
      { name: 'sub', type: 'submodule' },
      { name: 'z', type: 'dir' },
    ]);
    expect(await sourceControl.listDirectory(REPO, 'empty', 'main')).toBeNull();
  });
});

describe('merge requests listed and searched', () => {
  test('searching reads at most maxPullRequestsScanned, says when it stopped, and never follows the address of the next page', async () => {
    const { sourceControl, gitlab } = setup({ config: { maxPullRequestsScanned: 3 } });
    const found = await sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12', 'CLAIM-121'] });
    expect(found?.truncated).toBe(true);
    expect(gitlab.calls.every((c) => c.origin === 'https://gitlab.example')).toBe(true);
    const listed = gitlab.calls.filter((c) => c.path.includes('/merge_requests?'));
    expect(listed.map((c) => c.path.match(/[?&]page=(\d+)/)?.[1])).toEqual(['1', '2']);
  });

  test('a list that never ends is stopped, and said so', async () => {
    const { sourceControl } = setup({ fake: { endless: true }, config: { maxPullRequestsScanned: 3000 } });
    expect(await failure(sourceControl.findPullRequests(REPO, { mentions: ['CLAIM-12'] }))).toMatch(
      /more pages than could be real/,
    );
  });

  test('checkRepo makes one request and says whether there is more', async () => {
    const { sourceControl, gitlab } = setup({ fake: { pageSize: 1 } });
    const check = await sourceControl.checkRepo(REPO);
    expect(gitlab.calls).toHaveLength(1);
    expect(check?.more).toBe(true);
    expect(check?.openPullRequests).toBe(1);
  });
});

describe('comments', () => {
  test('GitLab’s own system notes are not comments, and a reply under an inline comment is an inline comment', async () => {
    const config = GitLabConfigSchema.parse({
      kind: 'gitlab',
      tokenEnv: 'T',
      repos: [REPO],
      login: 'rangefinder-bot',
    });
    const note = (id: number, extra: Record<string, unknown>) => ({
      id,
      body: `note ${id}`,
      author: { username: 'ada' },
      created_at: '2026-11-02T00:00:00.000Z',
      system: false,
      ...extra,
    });
    const position = { new_path: 'src/a.ts', old_path: 'src/a.ts', new_line: 7, old_line: null };
    const discussions = [
      { id: 'd1', notes: [note(1, { system: true })] },
      { id: 'd2', notes: [note(2, {})] },
      { id: 'd3', notes: [note(3, { position }), note(4, {})] },
      { id: 'd4', notes: [note(5, { position: { new_path: 'gone.ts', new_line: null, old_line: 3 } })] },
      { id: 'd5', notes: [note(6, { author: null })] },
    ];
    const fetch = (async () =>
      new Response(JSON.stringify(discussions), { status: 200 })) as unknown as typeof globalThis.fetch;
    const sourceControl = new GitLabSourceControl(config, { token: 'x' }, { fetch });
    expect((await sourceControl.listIssueComments(REPO, 1))?.map((c) => [c.id, c.author])).toEqual([
      ['2', 'ada'],
      ['6', 'ghost'],
    ]);
    const inline = await sourceControl.listReviewComments(REPO, 1);
    expect(inline?.map((c) => [c.id, c.path, c.line])).toEqual([
      ['3', 'src/a.ts', 7],
      ['4', 'src/a.ts', 7],
      ['5', 'gone.ts', undefined],
    ]);
  });

  test('a summary is written as the account of the token, and an edit never touches another account’s comment', async () => {
    const { sourceControl, gitlab, seed } = setup();
    const home = seed.repos.find((r) => r.repo === REPO);
    const pr = home?.pullRequests.find((p) => p.issueComments.length > 0);
    if (!pr) throw new Error('no case');
    const foreign = pr.issueComments.find((c) => /^<!-- [\w:.-]+ -->/.test(c.body));
    const marker = foreign?.body.match(/^<!-- ([\w:.-]+) -->/)?.[1] ?? 'rangefinder:summary';
    const first = await sourceControl.upsertSummaryComment(REPO, pr.number, { marker, body: 'One.', actor });
    expect(first?.created).toBe(true);
    const second = await sourceControl.upsertSummaryComment(REPO, pr.number, { marker, body: 'Two.', actor });
    expect(second).toEqual({ id: first?.id, created: false });
    const writes = gitlab.calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => c.method)).toEqual(['POST', 'PUT']);
    expect(writes[0]?.path).toMatch(/\/merge_requests\/\d+\/notes$/);
    expect(gitlab.forbidden).toEqual([]);
  });

  test('a review is one discussion on each line, each placed with the commits GitLab names; a refused position is skipped, the rest go on', async () => {
    const { sourceControl, gitlab, seed } = setup();
    const pr = seed.repos
      .flatMap((r) => r.pullRequests)
      .find((p) => p.state === 'open' && p.files.some((f) => f.patch));
    const file = pr?.files.find((f) => f.patch);
    if (!pr || !file) throw new Error('no case');
    const repo = seed.repos.find((r) => r.pullRequests.includes(pr))?.repo ?? REPO;
    const lines = [...(file.patch ?? '').matchAll(/^\+/gm)].length;
    expect(lines).toBeGreaterThan(0);
    const result = await sourceControl.publishReview(repo, pr.number, {
      headSha: pr.headSha,
      comments: [
        { path: file.path, line: 1000, body: 'Nowhere.' },
        { path: file.path, line: Number((file.patch ?? '').match(/\+(\d+)/)?.[1] ?? 1), body: 'Here.' },
      ],
      actor,
    });
    expect(result?.posted).toBe(1);
    expect(result?.reviewId).toMatch(/^[0-9a-f]{40}$/);
    expect(gitlab.placed).toHaveLength(1);
    expect(gitlab.placed[0]?.position).toMatchObject({
      position_type: 'text',
      head_sha: pr.headSha,
      new_path: file.path,
    });
    expect(gitlab.forbidden).toEqual([]);
  });

  test('a position GitLab refuses with 400 is skipped as not in the diff, and the other comments still go', async () => {
    const seed = sampleSourceControl();
    const home = seed.repos.find((r) => r.repo === REPO);
    const pr = home?.pullRequests.find((p) => p.state === 'open' && p.files.some((f) => f.patch));
    const file = pr?.files.find((f) => f.patch);
    if (!pr || !file) throw new Error('no case');
    const line = Number((file.patch ?? '').match(/\+(\d+)/)?.[1] ?? 1);
    const inner = fakeGitLab(seed, {});
    let posts = 0;
    const fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && String(url).endsWith('/discussions')) {
        posts += 1;
        if (posts === 1) return new Response(JSON.stringify({ message: '400 Bad request' }), { status: 400 });
      }
      return inner.fetch(url, init);
    }) as unknown as typeof globalThis.fetch;
    const config = GitLabConfigSchema.parse({ kind: 'gitlab', baseUrl: BASE, tokenEnv: 'T', repos: [REPO] });
    const sourceControl = new GitLabSourceControl(config, { token: TOKEN }, { fetch });
    const result = await sourceControl.publishReview(REPO, pr.number, {
      headSha: pr.headSha,
      comments: [
        { path: file.path, line, body: 'First, refused.' },
        { path: file.path, line, body: 'Second, placed.' },
      ],
      actor,
    });
    expect(result).toMatchObject({ posted: 1, skipped: [{ path: file.path, line, reason: 'not_in_diff' }] });
  });
});

describe('what the code host knows about commits and builds', () => {
  const sampleWith = (mutate: (repo: NonNullable<SourceControlSeed['repos'][number]>) => void) => {
    const seed = sampleSourceControl();
    const repo = seed.repos.find((r) => r.repo === REPO);
    if (!repo) throw new Error('no repo');
    mutate(repo);
    return seed;
  };
  const commit = (n: number, build: 'green' | 'red' | 'pending' | 'none') => ({
    sha: sha(n),
    title: `Commit ${n}\n\nbody`,
    at: `2026-11-2${n}T10:00:00Z`,
    build,
  });

  test('the main line is green from the newest commit’s latest pipeline for that branch: one list, then one request', async () => {
    const seed = sampleWith((r) => {
      r.mainLine = { branch: 'main', commits: [commit(5, 'green'), commit(4, 'red')] };
    });
    const { sourceControl, gitlab } = setup({ seed });
    expect(await sourceControl.mainLineBuild?.(REPO, 'main')).toEqual({
      state: 'green',
      redSince: null,
      redSinceAtLeast: false,
      mergedWhileRed: [],
    });
    expect(gitlab.calls.map((c) => c.path)).toEqual([
      '/api/v4/projects/insurer%2Fclaims-service/repository/commits?ref_name=main&per_page=6',
      `/api/v4/projects/insurer%2Fclaims-service/pipelines?sha=${sha(5)}&ref=main&order_by=id&sort=desc&per_page=1&page=1`,
    ]);
  });

  test('red since when: the first failing commit after the last green one, and what reached the line after it', async () => {
    const seed = sampleWith((r) => {
      r.mainLine = {
        branch: 'main',
        commits: [
          commit(5, 'red'),
          commit(4, 'pending'),
          commit(3, 'red'),
          commit(2, 'green'),
          commit(1, 'red'),
        ],
      };
    });
    const { sourceControl } = setup({ seed });
    expect(await sourceControl.mainLineBuild?.(REPO, 'main')).toEqual({
      state: 'red',
      redSince: '2026-11-23T10:00:00.000Z',
      redSinceAtLeast: false,
      mergedWhileRed: [
        { sha: sha(4), title: 'Commit 4', at: '2026-11-24T10:00:00.000Z' },
        { sha: sha(5), title: 'Commit 5', at: '2026-11-25T10:00:00.000Z' },
      ],
    });
  });

  test('not known when there is no pipeline or it has not finished; null for a branch or project that is not there, or could not be one', async () => {
    const seed = sampleWith((r) => {
      r.mainLine = { branch: 'main', commits: [commit(5, 'none')] };
    });
    const { sourceControl } = setup({ seed });
    expect((await sourceControl.mainLineBuild?.(REPO, 'main'))?.state).toBe('unknown');
    expect(await sourceControl.mainLineBuild?.(REPO, 'nope')).toBeNull();
    expect(await sourceControl.mainLineBuild?.('nobody/nothing', 'main')).toBeNull();
    expect(await sourceControl.mainLineBuild?.(REPO, '../main')).toBeNull();
  });

  test('checks of a commit are the jobs of its latest pipeline; an allowed failure is shown as passed; a cancelled job as failed', async () => {
    const config = GitLabConfigSchema.parse({ kind: 'gitlab', tokenEnv: 'T', repos: [REPO] });
    const answers: Record<string, unknown> = {
      commits: { id: sha(1) },
      pipelines: [{ id: 5, status: 'failed' }],
      jobs: [
        { name: 'build', status: 'success' },
        { name: 'lint', status: 'failed', allow_failure: true },
        { name: 'test', status: 'failed' },
        { name: 'deploy', status: 'canceled' },
        { name: 'e2e', status: 'running' },
        { name: 'docs', status: 'manual' },
        { name: 'x\ny', status: 'skipped' },
      ],
    };
    const fetch = (async (url: string) => {
      const key = String(url).includes('/jobs')
        ? 'jobs'
        : String(url).includes('/pipelines')
          ? 'pipelines'
          : 'commits';
      return new Response(JSON.stringify(answers[key]), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const sourceControl = new GitLabSourceControl(config, { token: 'x' }, { fetch });
    expect(await sourceControl.listChecks?.(REPO, sha(1))).toEqual({
      checks: [
        { name: 'build', state: 'passed' },
        { name: 'lint', state: 'passed' },
        { name: 'test', state: 'failed' },
        { name: 'deploy', state: 'failed' },
        { name: 'e2e', state: 'pending' },
        { name: 'docs', state: 'pending' },
        { name: 'x', state: 'passed' },
      ],
      truncated: false,
    });
    expect(await sourceControl.listChecks?.(REPO, 'main')).toBeNull();
    expect(await sourceControl.listChecks?.('nobody/nothing', sha(1))).toBeNull();
  });

  test('checks for a pull request’s head come from the fake pipelines; a commit with none has an empty list, and an unknown commit is not found', async () => {
    const seed = sampleWith((r) => {
      const pr = r.pullRequests[0];
      if (pr)
        pr.checks = [
          { name: 'unit', state: 'passed' },
          { name: 'e2e', state: 'failed' },
        ];
    });
    const head = seed.repos[0]?.pullRequests[0]?.headSha ?? '';
    const { sourceControl } = setup({ seed });
    expect((await sourceControl.listChecks?.(REPO, head))?.checks).toEqual([
      { name: 'unit', state: 'passed' },
      { name: 'e2e', state: 'failed' },
    ]);
    expect(await sourceControl.listChecks?.(REPO, sha(77))).toBeNull();
  });

  test('comparing gives the commits oldest first whichever way GitLab lists them, and the common commit', async () => {
    const seed = sampleWith((r) => {
      r.comparisons = [
        {
          base: 'v1',
          head: 'main',
          mergeBase: sha(3),
          commits: [1, 2, 3].map((n) => ({ sha: sha(n), title: `Commit ${n}`, author: 'Ada' })),
        },
      ];
    });
    const { sourceControl } = setup({ seed });
    const compared = await sourceControl.compareRefs?.(REPO, 'v1', 'main');
    expect(compared?.commits.map((c) => c.sha)).toEqual([sha(1), sha(2), sha(3)]);
    expect(compared).toMatchObject({ total: 3, truncated: false });
    expect(await sourceControl.mergeBase?.(REPO, 'v1', 'main')).toBe(sha(3));
    expect(await sourceControl.compareRefs?.(REPO, 'v1', 'nope')).toBeNull();
    expect(await sourceControl.compareRefs?.(REPO, '..', 'main')).toBeNull();
    expect(await sourceControl.mergeBase?.(REPO, 'v1', 'nope')).toBeNull();
  });

  test('a comparison longer than the most that is listed is cut, and the count is whole', async () => {
    const seed = sampleWith((r) => {
      r.comparisons = [
        {
          base: 'v1',
          head: 'main',
          commits: Array.from({ length: 300 }, (_, n) => ({ sha: sha(n + 1), title: 't', author: 'Ada' })),
        },
      ];
    });
    const { sourceControl } = setup({ seed });
    const compared = await sourceControl.compareRefs?.(REPO, 'v1', 'main');
    expect(compared?.commits).toHaveLength(250);
    expect(compared).toMatchObject({ total: 300, truncated: true });
  });

  test('who changed a path: names only (GitLab gives no account), a bot is left out', async () => {
    const seed = sampleWith((r) => {
      r.history = [
        { path: 'src/a.ts', author: 'Sam Reyes' },
        { path: 'src/a.ts', author: 'Sam Reyes' },
        { path: 'src/a.ts', author: 'project_12_bot' },
        { path: 'src/a.ts', author: 'dependabot[bot]' },
      ];
    });
    const { sourceControl } = setup({ seed });
    expect(await sourceControl.recentAuthors?.(REPO, ['src/a.ts'])).toEqual({
      authors: [{ name: 'Sam Reyes', commits: 2 }],
      commitsRead: 2,
      truncated: false,
    });
  });

  test('who reviews: those asked, then those who approved; approvals that cannot be read add nobody', async () => {
    const seed = sampleWith((r) => {
      const pr = r.pullRequests[0];
      if (pr) pr.reviewers = { requested: ['sreyes'], reviewed: ['pnair', 'sreyes'] };
    });
    const number = seed.repos[0]?.pullRequests[0]?.number ?? 0;
    expect(await setup({ seed }).sourceControl.listReviewers?.(REPO, number)).toEqual(['sreyes', 'pnair']);
    expect(
      await setup({ seed, fake: { approvalsForbidden: true } }).sourceControl.listReviewers?.(REPO, number),
    ).toEqual(['sreyes']);
    expect(await setup({ seed }).sourceControl.listReviewers?.(REPO, 99_999)).toBeNull();
  });

  test('the default branch of each project listed, and one that cannot be read is left out', async () => {
    const { sourceControl } = setup();
    const branches = await sourceControl.defaultBranches();
    expect(branches).toContainEqual({ repo: REPO, branch: 'main' });
    const config = GitLabConfigSchema.parse({ kind: 'gitlab', tokenEnv: 'T', repos: [REPO, 'gone/away'] });
    const fetch = (async (url: string) =>
      String(url).includes('gone%2Faway')
        ? new Response('boom', { status: 500 })
        : new Response(JSON.stringify({ default_branch: 'trunk' }), {
            status: 200,
          })) as unknown as typeof globalThis.fetch;
    expect(await new GitLabSourceControl(config, { token: 'x' }, { fetch }).defaultBranches()).toEqual([
      { repo: REPO, branch: 'trunk' },
    ]);
  });
});

describe('when GitLab says no, or misbehaves', () => {
  const read = (sc: GitLabSourceControl) => sc.getPullRequest(REPO, 42);

  test.each([
    [401, /answered 401/],
    [403, /answered 403/],
    [500, /answered 500/],
    [502, /answered 502/],
    [503, /answered 503/],
  ])(
    '%i becomes PortUnavailableError for the port, with no token and no request detail',
    async (status, words) => {
      const { sourceControl, gitlab } = setup();
      gitlab.failNext(status);
      const message = await failure(read(sourceControl));
      expect(message).toMatch(words);
      expect(message).not.toContain(TOKEN);
      expect(message).not.toContain('simulated failure');
    },
  );

  test('404 is "not found" (null), on every read, and a missing project is never an error', async () => {
    const { sourceControl, gitlab } = setup();
    gitlab.failNext(404);
    expect(await read(sourceControl)).toBeNull();
  });

  test('429 says when to come back, from Retry-After, and from RateLimit-Reset', async () => {
    const { sourceControl, gitlab } = setup();
    gitlab.failNext({ status: 429, headers: { 'retry-after': '37' } });
    expect(await failure(read(sourceControl))).toMatch(/limiting.*retry in 37 seconds/);
    gitlab.failNext({ status: 429, headers: { 'ratelimit-reset': '1790000000' } });
    expect(await failure(read(sourceControl))).toMatch(/retry after 2026-/);
    gitlab.failNext(429);
    expect(await failure(read(sourceControl))).toMatch(/retry later/);
  });

  test('an answer that is not JSON, and one in the wrong shape, are outages, not data', async () => {
    const { sourceControl, gitlab } = setup();
    gitlab.failNext('not-json');
    expect(await failure(read(sourceControl))).toMatch(/not JSON|web page|cut off|empty body/);
    gitlab.failNext({ status: 200, body: { iid: 'forty-two' } });
    expect(await failure(read(sourceControl))).toMatch(/shape this adapter does not understand/);
    gitlab.failNext({ status: 200, body: [] });
    expect(await failure(read(sourceControl))).toMatch(/shape/);
  });

  test('an answer larger than could be real is refused without reading it all', async () => {
    const { sourceControl, gitlab } = setup();
    gitlab.failNext({ status: 200, raw: `{"iid":42,"title":"${'x'.repeat(17_000_000)}"}` });
    expect(await failure(read(sourceControl))).toMatch(/more than could be real/);
  });

  test('a network failure whose own message holds the address and the token says neither', async () => {
    const { sourceControl, gitlab } = setup();
    gitlab.failNext('network');
    const message = await failure(read(sourceControl));
    expect(message).toMatch(/could not be reached/);
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain('gitlab.example');
  });

  test('a redirect is never followed: nothing reaches the other site', async () => {
    const { sourceControl, gitlab } = setup();
    gitlab.failNext('redirect');
    expect(await failure(read(sourceControl))).toMatch(/redirect, which is never followed/);
    expect(gitlab.calls.some((c) => c.origin === ELSEWHERE)).toBe(false);
    const config = GitLabConfigSchema.parse({ kind: 'gitlab', tokenEnv: 'T', repos: [REPO] });
    const ignoring = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: `${ELSEWHERE}/x` },
      })) as unknown as typeof globalThis.fetch;
    expect(
      await failure(
        new GitLabSourceControl(config, { token: 'x' }, { fetch: ignoring }).getPullRequest(REPO, 1),
      ),
    ).toMatch(/redirect/);
  });

  test('a request that takes too long is stopped', async () => {
    const { sourceControl, gitlab } = setup({ config: { timeoutMs: 50 } });
    gitlab.failNext('hang');
    expect(await failure(read(sourceControl))).toMatch(/timed out/);
  });

  test('a refusal of a write says why in GitLab’s words, with a token it echoes taken out', async () => {
    const config = GitLabConfigSchema.parse({
      kind: 'gitlab',
      tokenEnv: 'T',
      repos: [REPO],
      login: 'rangefinder-bot',
    });
    const fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST')
        return new Response(JSON.stringify({ message: `bad ${TOKEN} here` }), { status: 400 });
      if (String(url).includes('/discussions')) return new Response('[]', { status: 200 });
      return new Response(
        JSON.stringify({
          iid: 42,
          title: 't',
          state: 'opened',
          target_branch: 'm',
          source_branch: 'f',
          sha: sha(1),
        }),
        { status: 200 },
      );
    }) as unknown as typeof globalThis.fetch;
    const message = await failure(
      new GitLabSourceControl(config, { token: TOKEN }, { fetch }).upsertSummaryComment(REPO, 42, {
        marker: 'rangefinder:summary',
        body: 'x',
        actor,
      }),
    );
    expect(message).toContain('[removed]');
    expect(message).not.toContain(TOKEN);
  });
});

describe('hostile identifiers are never requested', () => {
  test.each([
    'nobody/nothing',
    'insurer/claims-service/../../x',
    'insurer/claims-service/..',
    '../claims-service',
    'insurer%2Fclaims-service',
    'insurer/claims-service%2F..%2Fx',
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
  ])('project %j: every read and write is null and nothing is sent', async (repo) => {
    const { sourceControl, gitlab } = setup();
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
    expect(gitlab.calls).toEqual([]);
  });

  test.each([0, -1, 1.5, Number.NaN, 2 ** 31, Number.POSITIVE_INFINITY])(
    'merge request number %s is not found and not requested',
    async (number) => {
      const { sourceControl, gitlab } = setup();
      expect(await sourceControl.getPullRequest(REPO, number)).toBeNull();
      expect(gitlab.calls).toEqual([]);
    },
  );

  test.each(['../etc/passwd', '/etc/passwd', 'a/../b', 'a//b', 'a\\b', 'a\u0000b', ''])(
    'file path %j is not requested',
    async (path) => {
      const { sourceControl, gitlab } = setup();
      expect(await sourceControl.readTextFile(REPO, path, 'main')).toBeNull();
      if (path !== '') expect(await sourceControl.listDirectory(REPO, path, 'main')).toBeNull();
      expect(gitlab.calls).toEqual([]);
    },
  );

  test.each(['../main', 'a b', 'a?b=c', 'a#b', 'a%2e%2e', '-x', '', 'a..b'])(
    'ref %j is not requested',
    async (ref) => {
      const { sourceControl, gitlab } = setup();
      expect(await sourceControl.readTextFile(REPO, 'a.md', ref)).toBeNull();
      expect(await sourceControl.listDirectory(REPO, '', ref)).toBeNull();
      expect(await sourceControl.mainLineBuild?.(REPO, ref)).toBeNull();
      expect(await sourceControl.compareRefs?.(REPO, ref, 'main')).toBeNull();
      expect(await sourceControl.mergeBase?.(REPO, 'main', ref)).toBeNull();
      expect(gitlab.calls).toEqual([]);
    },
  );

  test('a commit that is not a commit id is not requested', async () => {
    const { sourceControl, gitlab } = setup();
    expect(await sourceControl.listChecks?.(REPO, '../x')).toBeNull();
    expect(await sourceControl.listChecks?.(REPO, 'ABC')).toBeNull();
    expect(gitlab.calls).toEqual([]);
  });

  test('the allow-list is the only way in: a project of the same group that is not listed is not reached', async () => {
    const { sourceControl, gitlab } = setup({ config: { repos: [REPO] } });
    expect(await sourceControl.getPullRequest('insurer/ios-app', 1)).toBeNull();
    expect(gitlab.calls).toEqual([]);
  });
});
