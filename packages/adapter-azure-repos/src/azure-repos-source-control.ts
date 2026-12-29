import {
  badBodyCause,
  type ChangedFile,
  type ChangedFileList,
  type CheckList,
  type CheckResult,
  type Comment,
  type CommitComparison,
  commentableLines,
  countAuthors,
  type Diff,
  type DirectoryEntry,
  hasMarker,
  inlineCommentBody,
  isPullNumber,
  isRef,
  isRepo,
  isSafePath,
  isSameInlineComment,
  isTicketKey,
  MAX_AUTHOR_COMMITS,
  MAX_AUTHOR_PATHS,
  MAX_CHECKS,
  MAX_COMMIT_TITLE,
  MAX_COMPARED_COMMITS,
  MAX_MAIN_LINE_COMMITS,
  MAX_REVIEW_COMMENTS,
  MAX_REVIEWERS,
  type MainLineBuild,
  type ProbeFinding,
  type PullRequest,
  type PullRequestMatch,
  type PullRequestMatchList,
  type PullRequestQuery,
  PullRequestQuerySchema,
  pullRequestMentions,
  type RecentAuthors,
  type RepoCheck,
  RepoSchema,
  type RepoStanding,
  type RepoSuggestionList,
  type ReviewInput,
  ReviewInputSchema,
  type ReviewResult,
  readMainLineBuild,
  type SkippedComment,
  type SourceControl,
  type SummaryCommentInput,
  SummaryCommentInputSchema,
  type SummaryCommentResult,
  statusNote,
  summaryCommentBody,
  type TextFile,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import type { AzureReposConfig, AzureReposCredentials } from './config.js';
import { unifiedDiff } from './diff.js';
import {
  describe,
  explain,
  isRefusedRedirect,
  JSON_TYPE,
  parse,
  RedirectRefusedError,
  rateLimit,
  readBounded,
  unavailable,
} from './http.js';

/*
 * Every Azure DevOps API shape in this file was written from memory of its REST API (version 7.1) and has
 * NOT been run against a real Azure DevOps. See docs/azure-repos.md.
 */

const PAGE_LEN = 50;
const MAX_PAGES = 80;
/** A pull request with more comment threads than this is not one we can safely find our own comment in. */
const MAX_THREADS = 5000;
const MAX_DIRECTORY_ENTRIES = 1000;
const MAX_COMPARE_READ = 1000;
const MAX_JSON_BYTES = 16_000_000;
/** A whole paged listing may take this many times the single-request timeout. */
const LIST_BUDGET = 4;
/** The most changed files whose two versions are read to make a diff. Past it the diff says so and says no more. */
const MAX_DIFFED_FILES = 100;
const UNKNOWN_TIME = '1970-01-01T00:00:00.000Z';
const SHA = /^[0-9a-f]{40,64}$/;
const MAX_SUGGESTED_REPOS = 500;
const MAX_BUILDS = 50;
const HELD_DIFFS = 8;

const Identity = z
  .object({
    id: z.string().nullish(),
    displayName: z.string().nullish(),
    isContainer: z.boolean().nullish(),
  })
  .nullish();
const CommitRef = z
  .object({
    commitId: z.string().nullish(),
    committer: z.object({ date: z.string().nullish() }).nullish(),
  })
  .nullish();
const AzPr = z.object({
  pullRequestId: z.number().int().min(1),
  title: z.string(),
  description: z.string().nullish(),
  createdBy: Identity,
  status: z.string(),
  isDraft: z.boolean().nullish(),
  sourceRefName: z.string().min(1),
  targetRefName: z.string().min(1),
  creationDate: z.string().nullish(),
  closedDate: z.string().nullish(),
  lastMergeSourceCommit: CommitRef,
  lastMergeCommit: CommitRef,
  reviewers: z
    .array(
      z.object({
        displayName: z.string().nullish(),
        vote: z.number().nullish(),
        isContainer: z.boolean().nullish(),
      }),
    )
    .max(500)
    .nullish(),
});
type AzPr = z.infer<typeof AzPr>;
const AzIteration = z.object({
  id: z.number().int().min(1),
  sourceRefCommit: CommitRef,
  commonRefCommit: CommitRef,
  targetRefCommit: CommitRef,
});
const AzChange = z.object({
  changeType: z.string(),
  item: z.object({ path: z.string().nullish(), isFolder: z.boolean().nullish() }).nullish(),
  originalPath: z.string().nullish(),
});
const AzComment = z.object({
  id: z.number().int().min(0),
  author: Identity,
  content: z.string().nullish(),
  publishedDate: z.string().nullish(),
  isDeleted: z.boolean().nullish(),
  commentType: z.string().nullish(),
});
type AzComment = z.infer<typeof AzComment>;
const Position = z.object({ line: z.number().int().nullish() }).nullish();
const AzThread = z.object({
  id: z.number().int().min(1),
  isDeleted: z.boolean().nullish(),
  threadContext: z
    .object({ filePath: z.string().nullish(), rightFileStart: Position, leftFileStart: Position })
    .nullish(),
  comments: z.array(AzComment).max(2000).nullish(),
});
type AzThread = z.infer<typeof AzThread>;
const AzItem = z.object({
  path: z.string().min(1),
  gitObjectType: z.string().nullish(),
  isFolder: z.boolean().nullish(),
  isSymLink: z.boolean().nullish(),
});
const AzCommit = z.object({
  commitId: z.string().regex(SHA),
  comment: z.string().nullish(),
  author: z.object({ name: z.string().nullish(), date: z.string().nullish() }).nullish(),
  committer: z.object({ name: z.string().nullish(), date: z.string().nullish() }).nullish(),
});
type AzCommit = z.infer<typeof AzCommit>;
const AzStatus = z.object({
  state: z.string().nullish(),
  context: z.object({ name: z.string().nullish(), genre: z.string().nullish() }).nullish(),
});
const AzBuild = z.object({
  sourceVersion: z.string().nullish(),
  status: z.string().nullish(),
  result: z.string().nullish(),
  definition: z.object({ name: z.string().nullish() }).nullish(),
});
type AzBuild = z.infer<typeof AzBuild>;
const AzRepo = z.object({
  id: z.string().nullish(),
  name: z.string().nullish(),
  defaultBranch: z.string().nullish(),
  isDisabled: z.boolean().nullish(),
  project: z.object({ name: z.string().nullish() }).nullish(),
});
const AzSelf = z.object({
  authenticatedUser: z
    .object({
      id: z.string().nullish(),
      providerDisplayName: z.string().nullish(),
      customDisplayName: z.string().nullish(),
    })
    .nullish(),
});
const AzCreated = z.object({ id: z.number().int().min(1) });
/** One answer that lists: Azure DevOps gives a count and the values, and no address for a next page. */
const AzList = z.object({ value: z.array(z.unknown()).max(5000) });

interface Reply {
  value: unknown;
}

export interface AzureReposSourceControlOptions {
  fetch?: typeof fetch;
}

const oneLine = (text: string, max: number): string =>
  Array.from((text.split(/\r?\n/)[0] ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim())
    .slice(0, max)
    .join('')
    .slice(0, max);

function time(value: string | null | undefined): string {
  const at = value ? new Date(value).getTime() : Number.NaN;
  return Number.isNaN(at) ? UNKNOWN_TIME : new Date(at).toISOString();
}

const seg = (value: string): string => encodeURIComponent(value);
const BRANCH_PREFIX = 'refs/heads/';
const branchName = (ref: string): string =>
  ref.startsWith(BRANCH_PREFIX) ? ref.slice(BRANCH_PREFIX.length) : ref;
/** The name the account goes by: its display name. An email address (a "unique name") is never used. */
const nameOf = (user: z.infer<typeof Identity>): string => oneLine(user?.displayName?.trim() ?? '', 100);

/** A commit author as plain words: the name Azure DevOps keeps, never the email beside it. */
const commitAuthor = (commit: AzCommit): string =>
  oneLine(commit.author?.name ?? commit.committer?.name ?? '', 100);

type Version = 'commit' | 'branch' | 'tag';
/** A commit id is one thing; any other ref may be a branch or a tag, and is tried as each. */
const versionsOf = (ref: string): Version[] => (SHA.test(ref) ? ['commit'] : ['branch', 'tag']);

/** A repository's path in the API: the project, then the repository, each one URL segment. */
const repoPath = (repo: string): string => {
  const [project = '', name = ''] = repo.split('/');
  return `/${seg(project)}/_apis/git/repositories/${seg(name)}`;
};

type ThreadRow = {
  comment: AzComment;
  threadId: number;
  /** The first comment of a thread has the thread's id; a reply is "thread.comment". */
  id: string;
  path: string | null;
  line: number | null;
};

/**
 * Reads pull requests and files from the allow-listed repositories of one Azure DevOps organisation, and
 * leaves comments. It has no code path that votes, approves, completes, abandons or pushes.
 */
export class AzureReposSourceControl implements SourceControl {
  readonly #config: AzureReposConfig;
  readonly #fetch: typeof fetch;
  readonly #credentials: AzureReposCredentials;
  readonly #options: AzureReposSourceControlOptions;
  readonly #repos: Map<string, string>;
  #login: string | null;
  #accountId: string | null = null;
  readonly #repoIds = new Map<string, string>();
  readonly #diffs = new Map<string, Promise<DiffParts>>();

  constructor(
    config: AzureReposConfig,
    credentials: AzureReposCredentials,
    options: AzureReposSourceControlOptions = {},
  ) {
    this.#config = config;
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    this.#credentials = credentials;
    this.#repos = new Map(config.repos.map((repo) => [repo.toLowerCase(), repo]));
    this.#login = config.login;
  }

  /** This adapter for one person: their token for every request, their name as the account whose comments are replaced. */
  actingAs(person: { token: string; login: string }): SourceControl {
    return new AzureReposSourceControl(
      { ...this.#config, login: person.login },
      { token: person.token },
      this.#options,
    );
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequest | null> {
    const raw = await this.#pull(repo, number);
    return raw ? this.#toPullRequest(raw.repo, raw.pr) : null;
  }

  /**
   * The diff of a pull request. Azure DevOps has no endpoint that gives one, so it is made here: for each
   * changed file of the pull request's latest iteration, the file at the commit the branch left and at its head
   * are read, and compared line by line (at most 100 files; a file longer than maxFileBytes, or not text, is
   * shown as "Binary files differ"). Cut at a file end when larger than maxDiffBytes.
   */
  async getDiff(repo: string, number: number): Promise<Diff | null> {
    const raw = await this.#pull(repo, number);
    if (!raw) return null;
    const parts = await this.#diffParts(raw.repo, number);
    if (!parts) return null;
    return { text: parts.text, truncated: parts.truncated };
  }

  async listChangedFiles(repo: string, number: number): Promise<ChangedFileList | null> {
    const raw = await this.#pull(repo, number);
    if (!raw) return null;
    const parts = await this.#diffParts(raw.repo, number);
    if (!parts) return null;
    return { files: parts.files.map(({ file }) => file), truncated: parts.listTruncated };
  }

  /**
   * A file's text. Two reads: what the path is (a file, a folder, a link), then its bytes, of which at most
   * maxFileBytes are read. A link is not followed.
   */
  async readTextFile(repo: string, path: string, ref: string): Promise<TextFile | null> {
    if (!isSafePath(path)) return null;
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(ref)) return null;
    for (const version of versionsOf(ref)) {
      const meta = await this.#json('GET', `${repoPath(allowed)}/items`, this.#itemQuery(path, ref, version));
      if (!meta) continue;
      const item = parse(AzItem, meta.value);
      if (item.gitObjectType !== 'blob' || item.isFolder === true || item.isSymLink === true) return null;
      const response = await this.#once(
        'GET',
        `${repoPath(allowed)}/items`,
        `${this.#itemQuery(path, ref, version)}&$format=text&download=true`,
        'text/plain, */*',
      );
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return null;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw unavailable(`Azure DevOps answered ${response.status}${statusNote(response)}`);
      }
      const { bytes, cut } = await readBounded(response, this.#config.maxFileBytes);
      for (let drop = 0; drop < (cut ? 4 : 1); drop += 1) {
        try {
          const kept = bytes.subarray(0, Math.max(0, bytes.byteLength - drop));
          return { text: new TextDecoder('utf-8', { fatal: true }).decode(kept), truncated: cut };
        } catch {
          // Not valid text up to here.
        }
      }
      return null;
    }
    return null;
  }

  async listDirectory(repo: string, path: string, ref: string): Promise<DirectoryEntry[] | null> {
    if (path !== '' && !isSafePath(path)) return null;
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(ref)) return null;
    const scope = path === '' ? '/' : `/${path}`;
    for (const version of versionsOf(ref)) {
      const listed = await this.#json(
        'GET',
        `${repoPath(allowed)}/items`,
        `scopePath=${seg(scope)}&recursionLevel=OneLevel&versionDescriptor.version=${seg(ref)}&versionDescriptor.versionType=${version}`,
      );
      if (!listed) continue;
      const rows = parse(AzList, listed.value).value.slice(0, MAX_DIRECTORY_ENTRIES + 1);
      const entries: DirectoryEntry[] = [];
      for (const row of rows) {
        const parsed = AzItem.safeParse(row);
        if (!parsed.success) continue;
        const item = parsed.data;
        // The folder itself is the first row.
        if (item.path.replace(/\/+$/, '') === scope.replace(/\/+$/, '')) continue;
        if (!item.path.startsWith(scope === '/' ? '/' : `${scope}/`)) continue;
        const name = item.path.split('/').pop() ?? '';
        if (name === '' || item.path.slice(scope === '/' ? 1 : scope.length + 1).includes('/')) continue;
        if (item.gitObjectType === 'tree' || item.isFolder === true) entries.push({ name, type: 'dir' });
        else if (item.gitObjectType === 'blob')
          entries.push({ name, type: item.isSymLink === true ? 'symlink' : 'file' });
        else if (item.gitObjectType === 'commit') entries.push({ name, type: 'submodule' });
      }
      // Git holds no empty directories: nothing under a path that is not the root means it is not there.
      if (path !== '' && entries.length === 0) continue;
      return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    }
    return null;
  }

  /** Looks through the repository's most recent pull requests in every state, so that the one shared rule decides what "mentions" means. */
  async findPullRequests(repo: string, query: PullRequestQuery): Promise<PullRequestMatchList | null> {
    const { mentions } = PullRequestQuerySchema.parse(query);
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    if (!mentions.some(isTicketKey)) return { matches: [], truncated: false };
    const listed = await this.#pages(
      `${repoPath(allowed)}/pullrequests`,
      'searchCriteria.status=all',
      AzPr,
      this.#config.maxPullRequestsScanned,
    );
    if (!listed) return null;
    const matches: PullRequestMatch[] = [];
    const seen = new Set<number>();
    for (const raw of listed.items) {
      if (seen.has(raw.pullRequestId)) continue;
      seen.add(raw.pullRequestId);
      const found = pullRequestMentions(
        { title: raw.title, headRef: branchName(raw.sourceRefName), body: raw.description ?? '' },
        mentions,
      );
      if (found.length === 0) continue;
      const pullRequest = this.#toPullRequest(allowed, raw);
      if (pullRequest) matches.push({ pullRequest, mentions: found });
    }
    matches.sort((a, b) => a.pullRequest.number - b.pullRequest.number);
    return { matches, truncated: listed.truncated };
  }

  /** The first page of the repository's active pull requests, and no further page: one request. */
  async checkRepo(repo: string): Promise<RepoCheck | null> {
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    const reply = await this.#json(
      'GET',
      `${repoPath(allowed)}/pullrequests`,
      `searchCriteria.status=active&$top=${PAGE_LEN}`,
    );
    if (!reply) return null;
    const count = parse(AzList, reply.value).value.length;
    // Azure DevOps names no next page: a full page may be all there is, and is said to be "more".
    return { repo: allowed, openPullRequests: count, more: count >= PAGE_LEN };
  }

  /**
   * What the credential may do. A personal access token's scopes are not shown to the token, so reading is
   * proved by reading, and commenting is "unknown" until a review is first published.
   */
  async probe(): Promise<ProbeFinding[]> {
    const repo = this.#config.repos[0];
    const allowed = repo ? this.#repo(repo) : null;
    if (!allowed) return [];
    const response = await this.#once('GET', repoPath(allowed), '', JSON_TYPE);
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404) {
      return [
        {
          feature: 'Read pull requests',
          verdict: 'denied',
          needed: true,
          words:
            'Azure DevOps says the first repository in sourceControl.repos is not there, or this token cannot see it.',
          fix: 'Check the spelling in sourceControl.repos (project/repository), and that the token has the "Code (Read)" scope for that organisation.',
        },
      ];
    }
    if (!response.ok) throw unavailable(`Azure DevOps answered ${response.status}${statusNote(response)}`);
    return [
      {
        feature: 'Read pull requests',
        verdict: 'allowed',
        needed: true,
        words: 'the repository can be read.',
      },
      {
        feature: 'Comment on pull requests',
        verdict: 'unknown',
        needed: true,
        words:
          'Azure DevOps does not say which scopes a personal access token has, so commenting is only found out when a review is first published.',
        fix: `If publishing fails, give the token in ${this.#config.tokenEnv} the "Code (Read & write)" scope (commenting needs it).`,
      },
    ];
  }

  async whoAmI(): Promise<string | null> {
    if (this.#login) return this.#login;
    // A token that may not read its own profile (401 or 403) names nobody.
    const reply = await this.#json('GET', '/_apis/connectionData', '', true, true);
    if (!reply) return null;
    const user = parse(AzSelf, reply.value).authenticatedUser;
    const name = oneLine(user?.customDisplayName?.trim() || user?.providerDisplayName?.trim() || '', 100);
    if (name === '') return null;
    this.#login = name;
    this.#accountId = user?.id ?? null;
    return name;
  }

  /** Inline comments: threads on a file, and the replies under them. */
  async listReviewComments(repo: string, number: number): Promise<Comment[] | null> {
    const found = await this.#threads(repo, number);
    if (!found) return null;
    const login = await this.#account();
    return found.inline.map((one) => this.#toComment(one, login));
  }

  /** Comments in the pull request's conversation: threads that are not on a file. */
  async listIssueComments(repo: string, number: number): Promise<Comment[] | null> {
    const found = await this.#threads(repo, number);
    if (!found) return null;
    const login = await this.#account();
    return found.conversation.map((one) => this.#toComment(one, login));
  }

  async upsertSummaryComment(
    repo: string,
    number: number,
    input: SummaryCommentInput,
  ): Promise<SummaryCommentResult | null> {
    const parsed = SummaryCommentInputSchema.parse(input);
    const base = this.#prPath(repo, number);
    if (!base) return null;
    if (!(await this.#json('GET', base.path))) return null;
    const found = await this.#threads(repo, number);
    if (!found) return null;
    const login = await this.#account();
    const body = summaryCommentBody(parsed);
    // Both conditions, always: the marker alone is text anybody can type.
    const existing = found.conversation.find(
      (one) => this.#isOwn(one.comment, login) && hasMarker(one.comment.content ?? '', parsed.marker),
    );
    if (existing) {
      const reply = await this.#json(
        'PATCH',
        `${base.path}/threads/${existing.threadId}/comments/${existing.comment.id}`,
        '',
        false,
        false,
        {
          content: body,
        },
      );
      if (!reply) throw unavailable('Azure DevOps no longer has the comment that was to be replaced');
      return { id: existing.id, created: false };
    }
    // Made "closed" (resolved) so that a policy that wants every comment resolved never holds the pull request up.
    const reply = await this.#json('POST', `${base.path}/threads`, '', false, false, {
      comments: [{ parentCommentId: 0, content: body, commentType: 'text' }],
      status: 'closed',
    });
    if (!reply) return null;
    return { id: String(parse(AzCreated, reply.value).id), created: true };
  }

  /**
   * Azure DevOps has no review that is submitted as one thing, so each comment is its own thread on its
   * line, and the id of the first is given as the review's. Nothing is voted or approved: there is no call
   * to vote here.
   */
  async publishReview(repo: string, number: number, input: ReviewInput): Promise<ReviewResult | null> {
    const parsed = ReviewInputSchema.parse(input);
    const raw = await this.#pull(repo, number);
    if (!raw) return null;
    const base = this.#prPath(raw.repo, number);
    if (!base) return null;
    const skipped: SkippedComment[] = [];
    const skip = (c: { path: string; line: number }, reason: SkippedComment['reason']) =>
      skipped.push({ path: c.path, line: c.line, reason });

    const head = raw.pr.lastMergeSourceCommit?.commitId ?? null;
    if (head !== parsed.headSha) {
      for (const c of parsed.comments) skip(c, 'stale_head');
      return { reviewId: null, posted: 0, skipped };
    }
    if (parsed.comments.length === 0) return { reviewId: null, posted: 0, skipped };

    const diff = await this.#diffParts(raw.repo, number);
    const earlier = await this.#threads(repo, number);
    if (!diff || !earlier) return null;
    const login = await this.#account();
    const lines = new Map(diff.files.map(({ file, patch }) => [file.path, commentableLines(patch ?? '')]));
    const own = earlier.inline.filter((c) => this.#isOwn(c.comment, login));

    const comments: Array<{ path: string; line: number; body: string }> = [];
    const taken = new Set<string>();
    for (const c of parsed.comments) {
      const key = `${c.line}\n${c.path}\n${c.body}`;
      if (!lines.get(c.path)?.has(c.line)) skip(c, 'not_in_diff');
      else if (
        taken.has(key) ||
        own.some(
          (o) =>
            o.path === c.path && o.line === c.line && isSameInlineComment(o.comment.content ?? '', c.body),
        )
      )
        skip(c, 'duplicate');
      else if (comments.length === MAX_REVIEW_COMMENTS) skip(c, 'too_many');
      else {
        taken.add(key);
        comments.push({ path: c.path, line: c.line, body: inlineCommentBody(c.body, parsed.actor) });
      }
    }
    let first: string | null = null;
    let posted = 0;
    for (const c of comments) {
      const place = { line: c.line, offset: 1 };
      const response = await this.#once('POST', `${base.path}/threads`, '', JSON_TYPE, {
        comments: [{ parentCommentId: 0, content: c.body, commentType: 'text' }],
        status: 'closed',
        threadContext: { filePath: `/${c.path}`, rightFileStart: place, rightFileEnd: place },
      });
      // A position Azure DevOps cannot place is a 400: that comment is skipped, the others go on.
      if (response.status === 400) {
        await response.body?.cancel().catch(() => undefined);
        skipped.push({ path: c.path, line: c.line, reason: 'not_in_diff' });
        continue;
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        if (posted === 0) return null;
        throw unavailable('Azure DevOps lost the pull request part way through the review');
      }
      const made = await this.#reply(response, 'POST');
      first ??= String(parse(AzCreated, made.value).id);
      posted += 1;
    }
    return { reviewId: first, posted, skipped };
  }

  /** The commits in `head` that are not in `base`, newest first as Azure DevOps lists them, read at most MAX_COMPARE_READ deep. */
  async compareRefs(repo: string, base: string, head: string): Promise<CommitComparison | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(base) || !isRef(head)) return null;
    for (const [b, h] of versionPairs(base, head)) {
      const listed = await this.#pages(
        `${repoPath(allowed)}/commits`,
        `searchCriteria.itemVersion.version=${seg(head)}&searchCriteria.itemVersion.versionType=${h}&searchCriteria.compareVersion.version=${seg(base)}&searchCriteria.compareVersion.versionType=${b}`,
        AzCommit,
        MAX_COMPARE_READ,
        'searchCriteria.$top',
        'searchCriteria.$skip',
      );
      if (!listed) continue;
      // Oldest first, as the port says; the commit dates decide, and equal dates keep the order they came in.
      const ordered = listed.items
        .map((commit, index) => ({
          commit,
          index,
          at: Date.parse(commit.committer?.date ?? commit.author?.date ?? ''),
        }))
        .sort((a, b2) =>
          Number.isFinite(a.at) && Number.isFinite(b2.at) && a.at !== b2.at
            ? a.at - b2.at
            : b2.index - a.index,
        )
        .map((one) => one.commit);
      const total = ordered.length;
      return {
        commits: ordered.slice(0, MAX_COMPARED_COMMITS).map((commit) => ({
          sha: commit.commitId,
          title: oneLine(commit.comment ?? '', MAX_COMMIT_TITLE),
          author: commitAuthor(commit),
        })),
        total,
        truncated: total > MAX_COMPARED_COMMITS || listed.truncated,
      };
    }
    return null;
  }

  /** The commit `base` and `head` both grew from: the "common commit" of a comparison of the two. */
  async mergeBase(repo: string, base: string, head: string): Promise<string | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(base) || !isRef(head)) return null;
    for (const [b, h] of versionPairs(base, head)) {
      const reply = await this.#json(
        'GET',
        `${repoPath(allowed)}/diffs/commits`,
        `baseVersion=${seg(base)}&baseVersionType=${b}&targetVersion=${seg(head)}&targetVersionType=${h}&$top=1`,
      );
      if (!reply) continue;
      const common = (reply.value as { commonCommit?: unknown } | null)?.commonCommit;
      return typeof common === 'string' && SHA.test(common) ? common : null;
    }
    return null;
  }

  /** Who changed these paths lately: one request for each path, of at most MAX_AUTHOR_PATHS. Names are counted; no email is kept. */
  async recentAuthors(repo: string, paths: readonly string[]): Promise<RecentAuthors | null> {
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    const read = new Map<string, Array<{ id: string; name: string }>>();
    let more = false;
    for (const path of paths.filter(isSafePath).slice(0, MAX_AUTHOR_PATHS)) {
      const reply = await this.#json(
        'GET',
        `${repoPath(allowed)}/commits`,
        `searchCriteria.itemPath=${seg(`/${path}`)}&searchCriteria.$top=${MAX_AUTHOR_COMMITS + 1}`,
      );
      if (!reply) return null;
      const commits = parse(AzList, reply.value).value.flatMap((one) => {
        const parsed = AzCommit.safeParse(one);
        return parsed.success ? [parsed.data] : [];
      });
      if (commits.length > MAX_AUTHOR_COMMITS) more = true;
      read.set(
        path,
        commits.flatMap((commit) => {
          const name = commitAuthor(commit);
          if (name === '' || /(?:\[bot\]|_bot)$/i.test(name)) return [];
          return [{ id: commit.commitId, name }];
        }),
      );
    }
    return countAuthors(paths, (path) => read.get(path) ?? [], more);
  }

  /** Who was asked to review a pull request, and who has voted on it: one read. A group is not a person and is left out. */
  async listReviewers(repo: string, number: number): Promise<string[] | null> {
    const raw = await this.#pull(repo, number);
    if (!raw) return null;
    const names = (raw.pr.reviewers ?? [])
      .filter((one) => one.isContainer !== true)
      .map((one) => oneLine(one.displayName?.trim() ?? '', 100))
      .filter((name) => name !== '');
    return [...new Set(names)].slice(0, MAX_REVIEWERS);
  }

  /** How each check of one commit went: its statuses, and the builds that ran on it, by name. Reads only. */
  async listChecks(repo: string, sha: string): Promise<CheckList | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !SHA.test(sha)) return null;
    if (!(await this.#json('GET', `${repoPath(allowed)}/commits/${sha}`))) return null;
    const checks: CheckResult[] = [];
    const statuses = await this.#json(
      'GET',
      `${repoPath(allowed)}/commits/${sha}/statuses`,
      `latestOnly=true&$top=${MAX_CHECKS}`,
    );
    for (const [at, one] of (statuses ? parse(AzList, statuses.value).value : []).entries()) {
      const parsed = AzStatus.safeParse(one);
      if (!parsed.success) continue;
      const context = parsed.data.context;
      checks.push({
        name: oneLine(context?.name ?? `status ${at + 1}`, 100),
        state: statusState(parsed.data.state),
      });
    }
    for (const build of await this.#builds(allowed, null)) {
      if (build.sourceVersion === sha)
        checks.push({ name: oneLine(build.definition?.name ?? 'build', 100), state: buildState(build) });
    }
    return { checks: checks.slice(0, MAX_CHECKS), truncated: checks.length > MAX_CHECKS };
  }

  /** The repositories the config file allows: nothing is asked of Azure DevOps. */
  listRepos(): string[] {
    return [...this.#config.repos];
  }

  /** The default branch of each repository the file lists; one that cannot be read is left out. */
  async defaultBranches(): Promise<Array<{ repo: string; branch: string }>> {
    const found: Array<{ repo: string; branch: string }> = [];
    for (const repo of this.#config.repos) {
      let reply: Reply | null;
      try {
        reply = await this.#json('GET', repoPath(repo));
      } catch {
        continue;
      }
      if (!reply) continue;
      const branch = AzRepo.safeParse(reply.value).data?.defaultBranch;
      const name = typeof branch === 'string' ? branchName(branch) : '';
      if (name !== '' && isRef(name)) found.push({ repo, branch: name });
    }
    return found;
  }

  /**
   * The repositories the credential can see in the projects the config names, and no others: what an admin
   * may choose from (GET /{project}/_apis/git/repositories). A disabled repository is left out.
   */
  async suggestRepos(): Promise<RepoSuggestionList> {
    const found = new Map<string, string>();
    for (const [lower, project] of this.#namespaces()) {
      const reply = await this.#json('GET', `/${seg(project)}/_apis/git/repositories`);
      if (!reply) continue;
      for (const one of parse(AzList, reply.value).value) {
        const row = AzRepo.safeParse(one).data;
        if (!row || row.isDisabled === true || typeof row.name !== 'string') continue;
        const parsed = RepoSchema.safeParse(`${row.project?.name ?? project}/${row.name}`);
        if (
          parsed.success &&
          parsed.data.split('/').length === 2 &&
          parsed.data.split('/')[0]?.toLowerCase() === lower
        ) {
          found.set(parsed.data.toLowerCase(), parsed.data);
        }
      }
    }
    const repos = [...found.values()].sort((a, b) => a.localeCompare(b, 'en'));
    // Azure DevOps lists a project's repositories in one answer: nothing is cut but what is kept.
    return { repos: repos.slice(0, MAX_SUGGESTED_REPOS), cut: repos.length > MAX_SUGGESTED_REPOS };
  }

  /**
   * How each repository the config lists stands (GET /{project}/_apis/git/repositories/{repository}): not
   * found, which Azure DevOps says alike of a deleted or renamed repository and one the token cannot see;
   * "archived" where it is disabled; "moved" where a redirect (never followed) or another name answers.
   */
  async inspectRepos(): Promise<RepoStanding[]> {
    const found: RepoStanding[] = [];
    for (const repo of this.#config.repos) {
      let reply: Reply | null;
      try {
        reply = await this.#json('GET', repoPath(repo));
      } catch (error) {
        if (error instanceof RedirectRefusedError) {
          found.push({ repo, state: 'moved' });
          continue;
        }
        throw error;
      }
      if (!reply) {
        found.push({ repo, state: 'missing' });
        continue;
      }
      const row = AzRepo.safeParse(reply.value).data;
      const branch = row?.defaultBranch ? branchName(row.defaultBranch) : '';
      const defaultBranch = branch !== '' && isRef(branch) ? { defaultBranch: branch } : {};
      const now = row?.name && row.project?.name ? `${row.project.name}/${row.name}` : null;
      if (row?.isDisabled === true) found.push({ repo, state: 'archived', ...defaultBranch });
      else if (now !== null && now.toLowerCase() !== repo.toLowerCase())
        found.push({ repo, state: 'moved', ...(isRepo(now) ? { movedTo: now } : {}), ...defaultBranch });
      else found.push({ repo, state: 'ok', ...defaultBranch });
    }
    return found;
  }

  /**
   * The state of a branch's latest build, from the statuses and the builds of its newest commits (at most
   * MAX_MAIN_LINE_COMMITS): one list of commits, one of builds, then one request for each commit asked. Any
   * failed status or build makes a commit red; all successful makes it green; anything else is not known.
   */
  async mainLineBuild(repo: string, branch: string): Promise<MainLineBuild | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(branch)) return null;
    for (const version of versionsOf(branch).filter((one) => one !== 'commit')) {
      const listed = await this.#json(
        'GET',
        `${repoPath(allowed)}/commits`,
        `searchCriteria.itemVersion.version=${seg(branch)}&searchCriteria.itemVersion.versionType=${version}&searchCriteria.$top=${MAX_MAIN_LINE_COMMITS}`,
      );
      if (!listed) continue;
      const commits = parse(AzList, listed.value).value.flatMap((one) => {
        const parsed = AzCommit.safeParse(one);
        if (!parsed.success) return [];
        const at = Date.parse(parsed.data.committer?.date ?? parsed.data.author?.date ?? '');
        return Number.isFinite(at)
          ? [
              {
                sha: parsed.data.commitId,
                title: oneLine(parsed.data.comment ?? '', MAX_COMMIT_TITLE),
                at: new Date(at).toISOString(),
              },
            ]
          : [];
      });
      const builds = version === 'branch' ? await this.#builds(allowed, branch) : [];
      return readMainLineBuild(commits, async (sha) => {
        const reply = await this.#json(
          'GET',
          `${repoPath(allowed)}/commits/${sha}/statuses`,
          'latestOnly=true',
        );
        const states = [
          ...(reply ? parse(AzList, reply.value).value : []).flatMap((one) => {
            const parsed = AzStatus.safeParse(one);
            return parsed.success ? [statusState(parsed.data.state)] : [];
          }),
          ...builds.filter((build) => build.sourceVersion === sha).map(buildState),
        ];
        if (states.includes('failed')) return 'red';
        return states.length > 0 && states.every((state) => state === 'passed') ? 'green' : 'unknown';
      });
    }
    return null;
  }

  // ---- private ----------------------------------------------------------------------------------

  #repo(repo: string): string | null {
    return isRepo(repo) ? (this.#repos.get(repo.toLowerCase()) ?? null) : null;
  }

  #prPath(repo: string, number: number): { repo: string; path: string } | null {
    const allowed = this.#repo(repo);
    if (!allowed || !isPullNumber(number)) return null;
    return { repo: allowed, path: `${repoPath(allowed)}/pullrequests/${number}` };
  }

  async #pull(repo: string, number: number): Promise<{ repo: string; pr: AzPr } | null> {
    const base = this.#prPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    return reply ? { repo: base.repo, pr: parse(AzPr, reply.value) } : null;
  }

  /** The workspaces of the listed repositories: their projects, by lower-cased name, in the configured spelling. */
  #namespaces(): Map<string, string> {
    const found = new Map<string, string>();
    for (const repo of this.#config.repos) {
      const namespace = repo.split('/')[0] ?? '';
      if (namespace && !found.has(namespace.toLowerCase())) found.set(namespace.toLowerCase(), namespace);
    }
    return found;
  }

  #itemQuery(path: string, ref: string, version: Version): string {
    return `path=${seg(`/${path}`)}&versionDescriptor.version=${seg(ref)}&versionDescriptor.versionType=${version}`;
  }

  /** A pull request as the port has it; null when its head commit is not named (Azure DevOps names it once it has merged the branches). */
  #toPullRequest(repo: string, raw: AzPr): PullRequest | null {
    const head = raw.lastMergeSourceCommit?.commitId;
    if (typeof head !== 'string' || !SHA.test(head)) return null;
    const merged = raw.status === 'completed';
    const mergeSha = merged ? raw.lastMergeCommit?.commitId : null;
    const closed =
      raw.closedDate && !Number.isNaN(new Date(raw.closedDate).getTime()) ? raw.closedDate : null;
    const latest = [raw.creationDate, closed, raw.lastMergeSourceCommit?.committer?.date]
      .map((one) => (one ? new Date(one).getTime() : Number.NaN))
      .filter((at) => !Number.isNaN(at));
    const [project = '', name = ''] = repo.split('/');
    return {
      repo,
      number: raw.pullRequestId,
      title: raw.title,
      body: raw.description ?? '',
      author: nameOf(raw.createdBy) || 'ghost',
      // "abandoned" is closed without a merge.
      state: merged ? 'merged' : raw.status === 'active' ? 'open' : 'closed',
      draft: raw.isDraft === true,
      baseRef: branchName(raw.targetRefName),
      headRef: branchName(raw.sourceRefName),
      headSha: head,
      // Made from the configured address, never taken from the answer: it is shown to people as a link.
      url: `${this.#config.baseUrl}/${seg(project)}/_git/${seg(name)}/pullrequest/${raw.pullRequestId}`,
      updatedAt: latest.length > 0 ? new Date(Math.max(...latest)).toISOString() : UNKNOWN_TIME,
      ...(merged && closed ? { mergedAt: new Date(closed).toISOString() } : {}),
      ...(typeof mergeSha === 'string' && SHA.test(mergeSha) ? { mergeCommitSha: mergeSha } : {}),
    };
  }

  /**
   * The changed files of a pull request's latest iteration, each with its patch, and the diff text made of
   * them. Held for a few pull requests (keyed by the commits compared), so that a diff, a file list and a
   * review do not each read every file again.
   */
  async #diffParts(repo: string, number: number): Promise<DiffParts | null> {
    const base = this.#prPath(repo, number);
    if (!base) return null;
    const iterations = await this.#json('GET', `${base.path}/iterations`);
    if (!iterations) return null;
    const all = parse(AzList, iterations.value).value.flatMap((one) => {
      const parsed = AzIteration.safeParse(one);
      return parsed.success ? [parsed.data] : [];
    });
    const latest = all.reduce<(typeof all)[number] | null>(
      (best, one) => (best === null || one.id > best.id ? one : best),
      null,
    );
    const head = latest?.sourceRefCommit?.commitId;
    const from = latest?.commonRefCommit?.commitId ?? latest?.targetRefCommit?.commitId;
    if (
      !latest ||
      typeof head !== 'string' ||
      typeof from !== 'string' ||
      !SHA.test(head) ||
      !SHA.test(from)
    ) {
      throw unavailable('Azure DevOps did not say which commits this pull request compares');
    }
    const key = `${base.repo}#${number}@${latest.id}:${from}:${head}`;
    const held = this.#diffs.get(key);
    if (held) return held;
    const made = this.#makeDiffParts(base, latest.id, from, head);
    this.#diffs.set(key, made);
    if (this.#diffs.size > HELD_DIFFS) this.#diffs.delete(this.#diffs.keys().next().value as string);
    made.catch(() => this.#diffs.delete(key));
    return made;
  }

  async #makeDiffParts(
    base: { repo: string; path: string },
    iteration: number,
    from: string,
    head: string,
  ): Promise<DiffParts> {
    const listed = await this.#pages(
      `${base.path}/iterations/${iteration}/changes`,
      '',
      AzChange,
      this.#config.maxChangedFiles,
      '$top',
      '$skip',
      'changeEntries',
      // A folder among the changes is not a file, and is not counted against the most that are listed.
      (change) => change.item?.isFolder !== true,
    );
    if (!listed) throw unavailable('Azure DevOps lost the pull request part way through');
    const files: DiffParts['files'] = [];
    let text = '';
    let cut = false;
    let diffed = 0;
    for (const change of listed.items) {
      const path = change.item?.path?.replace(/^\//, '');
      if (!path || change.item?.isFolder === true) continue;
      const type = change.changeType.toLowerCase();
      const status: ChangedFile['status'] = type.includes('rename')
        ? 'renamed'
        : type.includes('add')
          ? 'added'
          : type.includes('delete')
            ? 'removed'
            : 'modified';
      const previous = change.originalPath?.replace(/^\//, '');
      const previousPath = status === 'renamed' && previous && previous !== path ? previous : undefined;
      const oldPath = previousPath ?? path;
      const head1 = `diff --git a/${oldPath} b/${path}\n`;
      let patch: string | null | undefined; // undefined: not compared; null: not text
      let additions = 0;
      let deletions = 0;
      if (cut || diffed >= MAX_DIFFED_FILES) cut = true;
      else {
        diffed += 1;
        const before = status === 'added' ? '' : await this.#textAt(base.repo, oldPath, from);
        const after = status === 'removed' ? '' : await this.#textAt(base.repo, path, head);
        if (before === null || after === null) patch = null;
        else {
          const made = unifiedDiff(before, after);
          patch = made.text;
          additions = made.additions;
          deletions = made.deletions;
        }
        const piece =
          patch === null
            ? `${head1}Binary files differ\n`
            : patch === ''
              ? head1
              : `${head1}--- ${status === 'added' ? '/dev/null' : `a/${oldPath}`}\n+++ ${status === 'removed' ? '/dev/null' : `b/${path}`}\n${patch}\n`;
        if (text.length + piece.length > this.#config.maxDiffBytes) cut = true;
        else text += piece;
      }
      files.push({
        file: {
          path,
          status,
          additions,
          deletions,
          ...(previousPath ? { previousPath } : {}),
        },
        ...(typeof patch === 'string' && !cut ? { patch } : {}),
      });
    }
    return { files, text, truncated: cut, listTruncated: listed.truncated };
  }

  /** A file's text at a commit; '' for a file that is not there; null for one that is not text or is longer than maxFileBytes. */
  async #textAt(repo: string, path: string, commit: string): Promise<string | null> {
    const response = await this.#once(
      'GET',
      `${repoPath(repo)}/items`,
      `${this.#itemQuery(path, commit, 'commit')}&$format=text&download=true`,
      'text/plain, */*',
    );
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return '';
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(`Azure DevOps answered ${response.status}${statusNote(response)}`);
    }
    const { bytes, cut } = await readBounded(response, this.#config.maxFileBytes);
    if (cut || bytes.includes(0)) return null;
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }

  /**
   * Every comment of a pull request, as those the port calls conversation comments (threads that are on no
   * file) and those it calls review comments. A reply under an inline comment is an inline comment too.
   * Deleted threads and comments, and what Azure DevOps writes itself (system comments), are left out.
   */
  async #threads(
    repo: string,
    number: number,
  ): Promise<{ conversation: ThreadRow[]; inline: ThreadRow[] } | null> {
    const base = this.#prPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', `${base.path}/threads`);
    if (!reply) return null;
    const rows = parse(AzList, reply.value).value;
    if (rows.length > MAX_THREADS) throw unavailable('the pull request has more comments than can be read');
    const conversation: ThreadRow[] = [];
    const inline: ThreadRow[] = [];
    for (const row of rows) {
      const thread: AzThread | undefined = AzThread.safeParse(row).data;
      if (!thread || thread.isDeleted === true) continue;
      const file = thread.threadContext?.filePath;
      const where = file
        ? {
            path: file.replace(/^\//, ''),
            line:
              thread.threadContext?.rightFileStart?.line ?? thread.threadContext?.leftFileStart?.line ?? null,
          }
        : null;
      let first = true;
      for (const comment of thread.comments ?? []) {
        if (comment.isDeleted === true || (comment.commentType ?? 'text').toLowerCase() === 'system')
          continue;
        const out: ThreadRow = {
          comment,
          threadId: thread.id,
          id: first ? String(thread.id) : `${thread.id}.${comment.id}`,
          path: where?.path ?? null,
          line: where?.line ?? null,
        };
        first = false;
        (where ? inline : conversation).push(out);
      }
    }
    return { conversation, inline };
  }

  /** The name this credential writes as. Asked once; a failure is not remembered. */
  async #account(): Promise<string> {
    const login = await this.whoAmI();
    if (!login) {
      throw unavailable(
        'Azure DevOps would not say which account this credential belongs to (set sourceControl.login)',
      );
    }
    return login;
  }

  #isOwn(comment: AzComment, login: string): boolean {
    if (this.#accountId && comment.author?.id) return comment.author.id === this.#accountId;
    return nameOf(comment.author).toLowerCase() === login.toLowerCase();
  }

  #toComment(row: ThreadRow, login: string): Comment {
    return {
      id: row.id,
      author: nameOf(row.comment.author) || 'ghost',
      body: row.comment.content ?? '',
      ...(row.path ? { path: row.path } : {}),
      ...(row.line !== null && row.line >= 1 ? { line: row.line } : {}),
      createdAt: time(row.comment.publishedDate),
      own: this.#isOwn(row.comment, login),
    };
  }

  /** The recent builds of a repository (of a branch, where one is given); none where the token may not read builds. */
  async #builds(repo: string, branch: string | null): Promise<AzBuild[]> {
    const id = await this.#repoId(repo);
    if (!id) return [];
    const [project = ''] = repo.split('/');
    const reply = await this.#json(
      'GET',
      `/${seg(project)}/_apis/build/builds`,
      `repositoryId=${seg(id)}&repositoryType=TfsGit&$top=${MAX_BUILDS}&queryOrder=finishTimeDescending${branch ? `&branchName=${seg(`${BRANCH_PREFIX}${branch}`)}` : ''}`,
      true,
    );
    if (!reply) return [];
    return parse(AzList, reply.value).value.flatMap((one) => {
      const parsed = AzBuild.safeParse(one);
      return parsed.success ? [parsed.data] : [];
    });
  }

  async #repoId(repo: string): Promise<string | null> {
    const held = this.#repoIds.get(repo);
    if (held) return held;
    const reply = await this.#json('GET', repoPath(repo));
    const id = reply ? AzRepo.safeParse(reply.value).data?.id : null;
    if (typeof id !== 'string' || !/^[0-9a-fA-F-]{36}$/.test(id)) return null;
    this.#repoIds.set(repo, id);
    return id;
  }

  /**
   * Up to `limit` items of a list that is paged by position ($top and $skip: Azure DevOps names no next
   * page), or null when the list itself is not found. `field` names the rows where they are not in "value".
   */
  async #pages<T>(
    path: string,
    query: string,
    item: z.ZodType<T>,
    limit: number,
    top = '$top',
    skip = '$skip',
    field = 'value',
    keep: (one: T) => boolean = () => true,
  ): Promise<{ items: T[]; truncated: boolean } | null> {
    const deadline = Date.now() + this.#config.timeoutMs * LIST_BUDGET;
    const items: T[] = [];
    let read = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      // The next page starts after the rows given, not after the rows asked for: a server may give fewer.
      const reply = await this.#json(
        'GET',
        path,
        `${query ? `${query}&` : ''}${top}=${PAGE_LEN}&${skip}=${read}`,
      );
      if (!reply) {
        if (page === 0) return null;
        throw unavailable('Azure DevOps lost the list part way through');
      }
      const rows = parse(z.object({ [field]: z.array(z.unknown()).max(5000) }), reply.value)[
        field
      ] as unknown[];
      for (const one of parse(z.array(item).max(5000), rows)) {
        if (!keep(one)) continue;
        if (items.length === limit) return { items, truncated: true };
        items.push(one);
      }
      // Azure DevOps may give fewer than asked for however many there are: only an empty page is the end.
      if (rows.length === 0) return { items, truncated: false };
      read += rows.length;
      if (Date.now() > deadline) throw unavailable('Azure DevOps took too long to list everything');
    }
    throw unavailable('Azure DevOps kept returning more pages than could be real');
  }

  /** A JSON answer, or null for 404. With `softFail`, a 401 or 403 is null too (a read some credentials may not do). */
  async #json(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    query = '',
    softFail = false,
    preview = false,
    body?: unknown,
  ): Promise<Reply | null> {
    const response = await this.#once(method, path, query, JSON_TYPE, body, preview);
    if (response.status === 404 || (softFail && (response.status === 403 || response.status === 401))) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    return this.#reply(response, method);
  }

  /** An answer that is not a 404, read: a failure becomes PortUnavailableError, with no secret in it. */
  async #reply(response: Response, method: string): Promise<Reply> {
    if (!response.ok) {
      const why =
        method !== 'GET' && (response.status === 400 || response.status === 409)
          ? await explain(response, this.#secrets())
          : '';
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(`Azure DevOps answered ${response.status}${statusNote(response)}${why}`);
    }
    const { bytes, cut } = await readBounded(response, MAX_JSON_BYTES);
    if (cut) throw unavailable('Azure DevOps answered with more than could be real');
    try {
      return { value: JSON.parse(bytes.toString('utf8')) };
    } catch {
      throw unavailable(badBodyCause('Azure DevOps', bytes, response.headers.get('content-type')));
    }
  }

  #secrets(): string[] {
    const { token } = this.#credentials;
    return [token, Buffer.from(`:${token}`).toString('base64')];
  }

  async #once(
    method: string,
    path: string,
    query: string,
    accept: string,
    body?: unknown,
    preview = false,
  ): Promise<Response> {
    const version = this.#config.apiVersion;
    const asked = preview && !version.includes('-preview') ? `${version}-preview` : version;
    const target = `${this.#config.baseUrl}${path}?${query ? `${query}&` : ''}api-version=${asked}`;
    let response: Response;
    try {
      response = await this.#fetch(target, {
        method,
        headers: {
          // A personal access token is the password of basic authentication, with no user name.
          Authorization: `Basic ${Buffer.from(`:${this.#credentials.token}`).toString('base64')}`,
          Accept: accept,
          'User-Agent': 'rangefinder',
          // Asks for a plain 401 where a browser would be sent to a sign-in page.
          'X-TFS-FedAuthRedirect': 'Suppress',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The credential goes to the configured address and nowhere else, whatever Azure DevOps says.
        redirect: 'error',
      });
    } catch (error) {
      if (isRefusedRedirect(error)) throw new RedirectRefusedError();
      throw unavailable(`Azure DevOps could not be reached: ${describe(error)}`);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new RedirectRefusedError();
    }
    // A token that is not accepted is not always a 401: Azure DevOps may answer 203 with its sign-in page.
    if (response.status === 203) {
      await response.body?.cancel().catch(() => undefined);
      throw unavailable('Azure DevOps answered 401, a sign-in page, so the token is not accepted');
    }
    const retry = rateLimit(response);
    if (retry) throw unavailable(`Azure DevOps is limiting how often this credential may ask; ${retry}`);
    return response;
  }
}

interface DiffParts {
  files: Array<{ file: ChangedFile; patch?: string }>;
  text: string;
  /** The diff text was cut, or some files were not compared. */
  truncated: boolean;
  /** The list of changed files was cut at maxChangedFiles. */
  listTruncated: boolean;
}

/** Every way two refs may be a branch, a tag or a commit, the likeliest first. */
function versionPairs(base: string, head: string): Array<[Version, Version]> {
  return versionsOf(base).flatMap((b) => versionsOf(head).map((h): [Version, Version] => [b, h]));
}

function statusState(state: string | null | undefined): CheckResult['state'] {
  switch (state) {
    case 'succeeded':
      return 'passed';
    case 'failed':
    case 'error':
      return 'failed';
    default:
      return 'pending';
  }
}

/** A finished build that succeeded passed; one that failed or was cancelled failed; anything else (partly succeeded, running) has no verdict. */
function buildState(build: AzBuild): CheckResult['state'] {
  if (build.status !== undefined && build.status !== null && build.status !== 'completed') return 'pending';
  if (build.result === 'succeeded') return 'passed';
  if (build.result === 'failed' || build.result === 'canceled') return 'failed';
  return 'pending';
}
