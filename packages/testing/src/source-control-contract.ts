import {
  type SeedPullRequest,
  type SourceControlSeed,
  sampleSourceControl,
  seedDirectory,
} from '@rangefinder-dev/adapter-memory';
import type { User } from '@rangefinder-dev/core';
import {
  ChangedFileListSchema,
  CommentSchema,
  commentableLines,
  DiffSchema,
  DirectoryEntrySchema,
  MAX_AUTHOR_PATHS,
  MAX_RECENT_AUTHORS,
  PullRequestMatchListSchema,
  PullRequestSchema,
  RecentAuthorsSchema,
  RepoCheckSchema,
  ReviewResultSchema,
  type SourceControl,
  SummaryCommentResultSchema,
  TextFileSchema,
} from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';

export interface SourceControlUnderTest {
  sourceControl: SourceControl;
  /** The kind of every review written so far, exactly as the system received it. */
  reviewEvents(): string[];
  /**
   * Whether commits name their author's account as well as their name. True by default; a code
   * host that gives only a name (GitLab) says false, and `recentAuthors` is then held to names only.
   */
  commitLogins?: boolean;
}

const actor: User = { id: 'u-1', name: 'Ada Lovelace', email: 'ada@insurer.example' };
const other: User = { id: 'u-2', name: 'Grace Hopper', email: 'grace@insurer.example' };

/** Every ticket key written in the text, found the plain way: so the expectation does not lean on the code under test. */
const keysIn = (pr: SeedPullRequest): Set<string> =>
  new Set(
    [...`${pr.title}\n${pr.headRef}\n${pr.body}`.matchAll(/[A-Za-z][A-Za-z0-9_]*-\d+/g)].map((m) =>
      m[0].toUpperCase(),
    ),
  );

const stripped = ({
  files: _f,
  issueComments: _i,
  reviewComments: _r,
  reviewers: _who,
  ...pullRequest
}: SeedPullRequest) => pullRequest;

/**
 * The behaviour every SourceControl must have. Run it against the in-memory fake and against
 * each real adapter, so the fake cannot drift from what adapters actually do.
 *
 * Expectations are worked out from the seed. The seed must hold a repo with: guidance under
 * `.rangefinder/`; an open pull request with a changed file that has a patch, a conversation comment by
 * another account that starts with a marker, and a review comment; a pull request that mentions a key only
 * in its branch name; and a pull request that mentions a longer key (CLAIM-121 beside CLAIM-12).
 */
export function sourceControlContract(
  name: string,
  make: (seed: SourceControlSeed) => Promise<SourceControlUnderTest>,
  seed: SourceControlSeed = sampleSourceControl(),
): void {
  describe(`SourceControl contract: ${name}`, () => {
    const home =
      seed.repos.find((r) => Object.keys(r.files).some((f) => f.startsWith('.rangefinder/'))) ??
      seed.repos[0];
    if (!home) throw new Error('the seed has no repos');
    const repo = home.repo;
    const busy =
      home.pullRequests.find((pr) => pr.state === 'open' && pr.files.some((f) => f.patch)) ??
      home.pullRequests[0];
    if (!busy) throw new Error('the seed has no pull requests');
    const number = busy.number;
    const guidance = Object.keys(home.files).find((f) => f.startsWith('.rangefinder/')) ?? '';
    const foreign = busy.issueComments.find(
      (c) => c.author !== seed.account && /^<!-- [\w:.-]+ -->/.test(c.body),
    );
    const marker = foreign?.body.match(/^<!-- ([\w:.-]+) -->/)?.[1] ?? 'rangefinder:summary';
    const patched = busy.files.find((f) => f.patch);
    const goodLine = [...commentableLines(patched?.patch ?? '')].at(-1) ?? 1;
    const badLine = goodLine + 1000;
    const allKeys = [...new Set(home.pullRequests.flatMap((pr) => [...keysIn(pr)]))];
    const longer = allKeys.find((key) => allKeys.some((k) => k !== key && key.startsWith(k))) ?? '';
    const shorter = allKeys.find((k) => k !== longer && longer.startsWith(k)) ?? '';
    const expected = (key: string) =>
      home.pullRequests
        .filter((pr) => keysIn(pr).has(key.toUpperCase()))
        .map((pr) => pr.number)
        .sort((a, b) => a - b);

    test('the seed is rich enough to exercise the contract', () => {
      expect(guidance && foreign && patched && longer && shorter).toBeTruthy();
      expect(busy.reviewComments.length).toBeGreaterThan(0);
      // Some pull request carries the shorter key only in its branch name.
      expect(
        home.pullRequests.some(
          (pr) => keysIn(pr).has(shorter) && !`${pr.title} ${pr.body}`.toUpperCase().includes(shorter),
        ),
      ).toBe(true);
      expect(home.pullRequests.some((pr) => pr.state === 'merged')).toBe(true);
    });

    test('getPullRequest returns the pull request as seeded', async () => {
      const { sourceControl } = await make(seed);
      for (const pr of home.pullRequests) {
        expect(await sourceControl.getPullRequest(repo, pr.number)).toEqual(stripped(pr));
      }
    });

    test('repo names ignore letter case and come back in their own spelling', async () => {
      const { sourceControl } = await make(seed);
      expect((await sourceControl.getPullRequest(repo.toUpperCase(), number))?.repo).toBe(repo);
    });

    test('what does not exist is null, on every read', async () => {
      const { sourceControl } = await make(seed);
      for (const [r, n] of [
        [repo, 99_999],
        ['nobody/nothing', number],
        ['not a repo', number],
        [`${repo}/../x`, number],
        [repo, 0],
        [repo, 1.5],
        [repo, -1],
      ] as const) {
        expect(await sourceControl.getPullRequest(r, n)).toBeNull();
        expect(await sourceControl.getDiff(r, n)).toBeNull();
        expect(await sourceControl.listChangedFiles(r, n)).toBeNull();
        expect(await sourceControl.listReviewComments(r, n)).toBeNull();
        expect(await sourceControl.listIssueComments(r, n)).toBeNull();
      }
      expect(await sourceControl.findPullRequests('nobody/nothing', { mentions: [shorter] })).toBeNull();
      expect(await sourceControl.readTextFile('nobody/nothing', guidance, home.defaultBranch)).toBeNull();
      expect(await sourceControl.listDirectory('nobody/nothing', '', home.defaultBranch)).toBeNull();
    });

    test('getDiff is a unified diff of every changed file', async () => {
      const { sourceControl } = await make(seed);
      const diff = await sourceControl.getDiff(repo, number);
      expect(diff?.truncated).toBe(false);
      for (const file of busy.files) {
        expect(diff?.text).toContain(`b/${file.path}`);
        if (file.patch) expect(diff?.text).toContain(file.patch);
      }
    });

    test('listChangedFiles returns the files as seeded', async () => {
      const { sourceControl } = await make(seed);
      expect(await sourceControl.listChangedFiles(repo, number)).toEqual({
        files: busy.files.map(({ patch: _patch, ...file }) => file),
        truncated: false,
      });
    });

    test('readTextFile reads a file at a branch and at a commit', async () => {
      const { sourceControl } = await make(seed);
      const whole = { text: home.files[guidance], truncated: false };
      expect(await sourceControl.readTextFile(repo, guidance, home.defaultBranch)).toEqual(whole);
      expect(await sourceControl.readTextFile(repo, guidance, busy.headSha)).toEqual(whole);
    });

    test('readTextFile is null for a missing file, a directory and an unknown ref', async () => {
      const { sourceControl } = await make(seed);
      expect(await sourceControl.readTextFile(repo, '.rangefinder/nope.md', home.defaultBranch)).toBeNull();
      expect(await sourceControl.readTextFile(repo, '.rangefinder', home.defaultBranch)).toBeNull();
      expect(await sourceControl.readTextFile(repo, guidance, 'no-such-branch')).toBeNull();
    });

    test('paths that climb or start at the root are refused', async () => {
      const { sourceControl } = await make(seed);
      for (const path of [
        `../${guidance}`,
        `/${guidance}`,
        `.rangefinder/../${guidance}`,
        `./${guidance}`,
        '..',
        '/etc/passwd',
        `.rangefinder\\..\\${guidance}`,
        `${guidance}\u0000`,
        `.rangefinder//${guidance.split('/')[1]}`,
      ]) {
        expect(await sourceControl.readTextFile(repo, path, home.defaultBranch)).toBeNull();
        expect(await sourceControl.listDirectory(repo, path, home.defaultBranch)).toBeNull();
      }
      expect(await sourceControl.readTextFile(repo, '', home.defaultBranch)).toBeNull();
      expect(await sourceControl.readTextFile(repo, guidance, '../main')).toBeNull();
    });

    test('listDirectory lists names and types in name order, the root included', async () => {
      const { sourceControl } = await make(seed);
      const listed = await sourceControl.listDirectory(repo, '.rangefinder', home.defaultBranch);
      expect(listed).toEqual(seedDirectory(home.files, '.rangefinder'));
      expect(listed?.every((e) => e.type === 'file')).toBe(true);
      const root = await sourceControl.listDirectory(repo, '', home.defaultBranch);
      expect(root).toEqual(seedDirectory(home.files, ''));
      expect(root).toContainEqual({ name: '.rangefinder', type: 'dir' });
      expect(await sourceControl.listDirectory(repo, 'no/such/dir', home.defaultBranch)).toBeNull();
    });

    test('findPullRequests matches a key as a whole word', async () => {
      const { sourceControl } = await make(seed);
      const numbers = async (key: string) =>
        (await sourceControl.findPullRequests(repo, { mentions: [key] }))?.matches.map(
          (m) => m.pullRequest.number,
        );
      // CLAIM-12 does not find the pull request that only mentions CLAIM-121, and the other way round.
      expect(await numbers(shorter)).toEqual(expected(shorter));
      expect(await numbers(longer)).toEqual(expected(longer));
      expect(expected(shorter).some((n) => expected(longer).includes(n))).toBe(false);
      expect(expected(shorter).length).toBeGreaterThan(1);
      // The key with its last digit removed is a different key again, mentioned nowhere.
      expect(await numbers(shorter.slice(0, -1))).toEqual(expected(shorter.slice(0, -1)));
      expect(await numbers(shorter.toLowerCase())).toEqual(expected(shorter));
    });

    test('findPullRequests says which keys each pull request mentions, in number order', async () => {
      const { sourceControl } = await make(seed);
      const found = await sourceControl.findPullRequests(repo, { mentions: [longer, ...allKeys, 'NOPE-1'] });
      expect(found?.truncated).toBe(false);
      expect(found?.matches.map((m) => m.pullRequest.number)).toEqual(
        home.pullRequests
          .filter((pr) => keysIn(pr).size > 0)
          .map((pr) => pr.number)
          .sort((a, b) => a - b),
      );
      for (const match of found?.matches ?? []) {
        const pr = home.pullRequests.find((p) => p.number === match.pullRequest.number);
        expect(match.pullRequest).toEqual(pr && stripped(pr));
        expect([...match.mentions].sort()).toEqual([...(pr ? keysIn(pr) : [])].sort());
      }
    });

    test('findPullRequests finds nothing for no keys and for things that are not keys', async () => {
      const { sourceControl } = await make(seed);
      const none = { matches: [], truncated: false };
      expect(await sourceControl.findPullRequests(repo, { mentions: [] })).toEqual(none);
      expect(await sourceControl.findPullRequests(repo, { mentions: ['claim', '.*', '', '-12'] })).toEqual(
        none,
      );
    });

    test('checkRepo says the repo can be read and counts open pull requests, never more than there are', async () => {
      const { sourceControl } = await make(seed);
      const open = home.pullRequests.filter((pr) => pr.state === 'open').length;
      const check = RepoCheckSchema.parse(await sourceControl.checkRepo(repo.toUpperCase()));
      expect(check.repo).toBe(repo);
      expect(check.openPullRequests).toBeLessThanOrEqual(open);
      // Only when it says there are no more is the count the whole count.
      if (!check.more) expect(check.openPullRequests).toBe(open);
      else expect(check.openPullRequests).toBeLessThan(open);
    });

    test('checkRepo is null for a repo that is not there or could never be one', async () => {
      const { sourceControl } = await make(seed);
      for (const r of ['nobody/nothing', 'not a repo', `${repo}/../x`, '']) {
        expect(await sourceControl.checkRepo(r)).toBeNull();
      }
    });

    test('whoAmI names the account the adapter acts as', async () => {
      const { sourceControl } = await make(seed);
      expect(await sourceControl.whoAmI()).toBe(seed.account);
    });

    test('comments come back as seeded, each marked as the adapter’s own or not', async () => {
      const { sourceControl } = await make(seed);
      const own = (c: { author: string }) => ({ ...c, own: c.author === seed.account });
      expect(await sourceControl.listIssueComments(repo, number)).toEqual(busy.issueComments.map(own));
      expect(await sourceControl.listReviewComments(repo, number)).toEqual(busy.reviewComments.map(own));
    });

    test('upsertSummaryComment creates one comment, then replaces it, in the person’s name', async () => {
      const { sourceControl } = await make(seed);
      const before = (await sourceControl.listIssueComments(repo, number)) ?? [];
      const first = await sourceControl.upsertSummaryComment(repo, number, {
        marker,
        body: 'First summary.',
        actor,
      });
      expect(first?.created).toBe(true);
      const second = await sourceControl.upsertSummaryComment(repo, number, {
        marker,
        body: 'Second summary.',
        actor: other,
      });
      expect(second).toEqual({ id: first?.id, created: false });

      const after = (await sourceControl.listIssueComments(repo, number)) ?? [];
      expect(after).toHaveLength(before.length + 1);
      const mine = after.find((c) => c.id === first?.id);
      expect(mine?.own).toBe(true);
      expect(mine?.author).toBe(seed.account);
      expect(mine?.body).toContain('Second summary.');
      expect(mine?.body).not.toContain('First summary.');
      expect(mine?.body).toContain('on behalf of Grace Hopper');
      expect(mine?.body).not.toContain('Ada Lovelace');
    });

    test('upsertSummaryComment never touches another account’s comment that carries the marker', async () => {
      const { sourceControl } = await make(seed);
      await sourceControl.upsertSummaryComment(repo, number, { marker, body: 'Summary.', actor });
      await sourceControl.upsertSummaryComment(repo, number, { marker, body: 'Summary again.', actor });
      const after = (await sourceControl.listIssueComments(repo, number)) ?? [];
      // Everything that was there is still there, word for word, in the same order.
      expect(after.slice(0, busy.issueComments.length).map((c) => c.body)).toEqual(
        busy.issueComments.map((c) => c.body),
      );
      expect(after.find((c) => c.id === foreign?.id)?.body).toBe(foreign?.body);
    });

    test('a different marker gets its own comment', async () => {
      const { sourceControl } = await make(seed);
      const one = await sourceControl.upsertSummaryComment(repo, number, { marker, body: 'One.', actor });
      const two = await sourceControl.upsertSummaryComment(repo, number, {
        marker: `${marker}-2`,
        body: 'Two.',
        actor,
      });
      expect(two?.created).toBe(true);
      expect(two?.id).not.toBe(one?.id);
    });

    test('writes to what does not exist resolve to null and write nothing', async () => {
      const { sourceControl, reviewEvents } = await make(seed);
      const comment = { path: patched?.path ?? '', line: goodLine, body: 'Hello.' };
      for (const [r, n] of [
        [repo, 99_999],
        ['nobody/nothing', number],
        ['../..', number],
      ] as const) {
        expect(await sourceControl.upsertSummaryComment(r, n, { marker, body: 'x', actor })).toBeNull();
        expect(
          await sourceControl.publishReview(r, n, { headSha: busy.headSha, comments: [comment], actor }),
        ).toBeNull();
      }
      expect(reviewEvents()).toEqual([]);
    });

    test('writes refuse input that could never be valid', async () => {
      const { sourceControl } = await make(seed);
      const bad = [
        { marker: 'has --> in it', body: 'x', actor },
        { marker: '', body: 'x', actor },
        { marker, body: '', actor },
        { marker, body: 'x', actor: { ...actor, name: '' } },
      ];
      for (const input of bad) {
        await expect(sourceControl.upsertSummaryComment(repo, number, input)).rejects.toThrow();
      }
      await expect(
        sourceControl.publishReview(repo, number, { headSha: 'main', comments: [], actor }),
      ).rejects.toThrow();
      expect(await sourceControl.listIssueComments(repo, number)).toHaveLength(busy.issueComments.length);
    });

    test('publishReview leaves comments, and only ever a review of kind COMMENT', async () => {
      const { sourceControl, reviewEvents } = await make(seed);
      const path = patched?.path ?? '';
      const result = await sourceControl.publishReview(repo, number, {
        headSha: busy.headSha,
        comments: [
          { path, line: goodLine, body: 'Consider the empty case.' },
          { path, line: badLine, body: 'This line is not in the diff.' },
          { path: 'no/such/file.ts', line: 1, body: 'Nor is this file.' },
        ],
        actor,
      });
      expect(result?.posted).toBe(1);
      expect(result?.reviewId).toBeTruthy();
      expect(result?.skipped).toEqual([
        { path, line: badLine, reason: 'not_in_diff' },
        { path: 'no/such/file.ts', line: 1, reason: 'not_in_diff' },
      ]);
      expect(reviewEvents()).toEqual(['COMMENT']);

      const comments = (await sourceControl.listReviewComments(repo, number)) ?? [];
      expect(comments).toHaveLength(busy.reviewComments.length + 1);
      const mine = comments.find((c) => c.own);
      expect(mine).toMatchObject({ path, line: goodLine, author: seed.account });
      expect(mine?.body).toContain('Consider the empty case.');
      expect(mine?.body).toContain('on behalf of Ada Lovelace');
      // The pull request itself is exactly as it was: not approved, merged, closed or changed.
      expect(await sourceControl.getPullRequest(repo, number)).toEqual(stripped(busy));
    });

    test('publishReview does not repeat a comment it has already left', async () => {
      const { sourceControl, reviewEvents } = await make(seed);
      const path = patched?.path ?? '';
      const input = {
        headSha: busy.headSha,
        comments: [{ path, line: goodLine, body: 'Same again.' }],
        actor,
      };
      expect((await sourceControl.publishReview(repo, number, input))?.posted).toBe(1);
      expect(await sourceControl.publishReview(repo, number, { ...input, actor: other })).toEqual({
        reviewId: null,
        posted: 0,
        skipped: [{ path, line: goodLine, reason: 'duplicate' }],
      });
      expect(reviewEvents()).toEqual(['COMMENT']);
    });

    test('publishReview writes nothing when the pull request has moved on, or there is nothing to say', async () => {
      const { sourceControl, reviewEvents } = await make(seed);
      const path = patched?.path ?? '';
      const stale = busy.headSha.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
      expect(
        await sourceControl.publishReview(repo, number, {
          headSha: stale,
          comments: [{ path, line: goodLine, body: 'Too late.' }],
          actor,
        }),
      ).toEqual({ reviewId: null, posted: 0, skipped: [{ path, line: goodLine, reason: 'stale_head' }] });
      expect(
        await sourceControl.publishReview(repo, number, { headSha: busy.headSha, comments: [], actor }),
      ).toEqual({ reviewId: null, posted: 0, skipped: [] });
      expect(
        await sourceControl.publishReview(repo, number, {
          headSha: busy.headSha,
          comments: [{ path, line: badLine, body: 'Nowhere to put this.' }],
          actor,
        }),
      ).toEqual({ reviewId: null, posted: 0, skipped: [{ path, line: badLine, reason: 'not_in_diff' }] });
      expect(reviewEvents()).toEqual([]);
      expect(await sourceControl.listReviewComments(repo, number)).toHaveLength(busy.reviewComments.length);
    });

    test('a name cannot be used to notify people or to write markup', async () => {
      const { sourceControl } = await make(seed);
      const loud = { ...actor, name: '@everyone [x](https://elsewhere.example) <b>Ada</b>\n# Lovelace' };
      const made = await sourceControl.upsertSummaryComment(repo, number, {
        marker,
        body: 'Summary.',
        actor: loud,
      });
      const body = (await sourceControl.listIssueComments(repo, number))?.find(
        (c) => c.id === made?.id,
      )?.body;
      const footer = body?.slice(body.indexOf('on behalf of')) ?? '';
      expect(footer).toMatch(/^on behalf of everyone x https elsewhere.example b Ada b Lovelace\._$/);
    });

    test('everything returned matches the port schemas', async () => {
      const { sourceControl } = await make(seed);
      for (const r of seed.repos) {
        for (const pr of r.pullRequests) {
          PullRequestSchema.parse(await sourceControl.getPullRequest(r.repo, pr.number));
          DiffSchema.parse(await sourceControl.getDiff(r.repo, pr.number));
          ChangedFileListSchema.parse(await sourceControl.listChangedFiles(r.repo, pr.number));
          for (const c of (await sourceControl.listIssueComments(r.repo, pr.number)) ?? []) {
            CommentSchema.parse(c);
          }
          for (const c of (await sourceControl.listReviewComments(r.repo, pr.number)) ?? []) {
            CommentSchema.parse(c);
          }
        }
        PullRequestMatchListSchema.parse(await sourceControl.findPullRequests(r.repo, { mentions: allKeys }));
        for (const e of (await sourceControl.listDirectory(r.repo, '', r.defaultBranch)) ?? []) {
          DirectoryEntrySchema.parse(e);
        }
      }
      TextFileSchema.parse(await sourceControl.readTextFile(repo, guidance, home.defaultBranch));
      SummaryCommentResultSchema.parse(
        await sourceControl.upsertSummaryComment(repo, number, { marker, body: 'Summary.', actor }),
      );
      ReviewResultSchema.parse(
        await sourceControl.publishReview(repo, number, {
          headSha: busy.headSha,
          comments: [{ path: patched?.path ?? '', line: goodLine, body: 'A comment.' }],
          actor,
        }),
      );
    });

    test('recentAuthors counts who changed the paths lately, most commits first, bounded, with how many commits were read', async () => {
      const mine = structuredClone(seed);
      const at = mine.repos.find((r) => r.repo === repo);
      if (!at) throw new Error('no repo');
      at.history = [
        { path: 'src/claims/handler.ts', author: 'Sam Reyes', login: 'sreyes' },
        { path: 'src/claims/handler.ts', author: 'Sam Reyes', login: 'sreyes' },
        { path: 'src/claims/store.ts', author: 'Priya Nair', login: 'pnair' },
        { path: 'db/migrations/0042.sql', author: 'Sam Reyes', login: 'sreyes' },
        { path: 'db/migrations/0041.sql', author: 'Lee Wong' },
        { path: 'docs/readme.md', author: 'Somebody Else', login: 'else' },
        ...Array.from({ length: 8 }, (_, i) => ({ path: `src/claims/part${i}.ts`, author: `Person ${i}` })),
      ];
      const under = await make(mine);
      const { sourceControl } = under;
      if (!sourceControl.recentAuthors) throw new Error('the adapter cannot say who changed a path');
      const person = (name: string, login: string | undefined, commits: number) => ({
        name,
        ...(login !== undefined && under.commitLogins !== false ? { login } : {}),
        commits,
      });
      // A file by its path, and a directory by its path: everything under it.
      const found = await sourceControl.recentAuthors(repo, ['src/claims/handler.ts', 'db/migrations']);
      expect(RecentAuthorsSchema.parse(found)).toEqual({
        authors: [person('Sam Reyes', 'sreyes', 3), person('Lee Wong', undefined, 1)],
        commitsRead: 4,
        truncated: false,
      });
      // At most five names, however many people there are, and it says that more were left out.
      const many = await sourceControl.recentAuthors(repo, ['src/claims']);
      expect(many?.authors).toHaveLength(MAX_RECENT_AUTHORS);
      expect(many?.authors[0]).toEqual(person('Sam Reyes', 'sreyes', 2));
      expect(many?.truncated).toBe(true);
      // Nobody has changed the path: nobody is named.
      expect(await sourceControl.recentAuthors(repo, ['nothing/here.ts'])).toEqual({
        authors: [],
        commitsRead: 0,
        truncated: false,
      });
      // More paths than are read: the first ten are, and it says so.
      const paths = Array.from({ length: MAX_AUTHOR_PATHS + 1 }, (_, i) => `x/${i}.ts`);
      expect((await sourceControl.recentAuthors(repo, paths))?.truncated).toBe(true);
    });

    test('recentAuthors asks nothing for a repo that is not there, and skips a path that could never be one', async () => {
      const { sourceControl } = await make(seed);
      if (!sourceControl.recentAuthors) throw new Error('the adapter cannot say who changed a path');
      expect(await sourceControl.recentAuthors('nobody/nothing', ['src'])).toBeNull();
      expect(await sourceControl.recentAuthors(repo, ['../etc/passwd', '/root', ''])).toEqual({
        authors: [],
        commitsRead: 0,
        truncated: false,
      });
    });

    test('listReviewers names who was asked to review and who has reviewed, each once', async () => {
      const mine = structuredClone(seed);
      const pr = mine.repos.find((r) => r.repo === repo)?.pullRequests.find((p) => p.number === number);
      if (!pr) throw new Error('no pull request');
      pr.reviewers = { requested: ['sreyes', 'pnair'], reviewed: ['pnair', 'lwong'] };
      const { sourceControl } = await make(mine);
      if (!sourceControl.listReviewers) throw new Error('the adapter cannot say who reviews');
      expect(await sourceControl.listReviewers(repo, number)).toEqual(['sreyes', 'pnair', 'lwong']);
      expect(await sourceControl.listReviewers(repo, 999_999)).toBeNull();
      // A pull request nobody was asked to review, and nobody has: an empty list, not null.
      const bare = await make(seed);
      expect(await bare.sourceControl.listReviewers?.(repo, number)).toEqual([]);
      // Reading who reviews never asks anybody to review: nothing was written.
      expect(bare.reviewEvents()).toEqual([]);
    });

    test('callers cannot change state through returned values', async () => {
      const { sourceControl } = await make(seed);
      const first = await sourceControl.getPullRequest(repo, number);
      if (first) first.title = 'changed by caller';
      expect((await sourceControl.getPullRequest(repo, number))?.title).toBe(busy.title);
      const comments = await sourceControl.listIssueComments(repo, number);
      if (comments?.[0]) comments[0].body = 'changed by caller';
      expect((await sourceControl.listIssueComments(repo, number))?.[0]?.body).toBe(
        busy.issueComments[0]?.body,
      );
    });
  });
}
