import {
  badBodyCause,
  type ChangedFile,
  type ChangedFileList,
  type CheckList,
  type CheckResult,
  type Comment,
  type CommitComparison,
  type CommitStatus,
  commentableLines,
  countAuthors,
  type Diff,
  type DirectoryEntry,
  GitHubRepoSchema,
  hasMarker,
  inlineCommentBody,
  isGitHubRepo,
  isPullNumber,
  isRef,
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
  MERGE_METHODS,
  type MergeRequest,
  type MergeResult,
  type ProbeFinding,
  type PullRequest,
  type PullRequestMatch,
  type PullRequestMatchList,
  type PullRequestQuery,
  PullRequestQuerySchema,
  pullRequestMentions,
  type RecentAuthors,
  type RepoCheck,
  type ReviewInput,
  ReviewInputSchema,
  type ReviewResult,
  readMainLineBuild,
  reviewBody,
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
import { AppAuth, ownerKey } from './app-auth.js';
import { type GitHubConfig, GitHubConfigError, type GitHubCredentials } from './config.js';
import {
  describe,
  explain,
  isRefusedRedirect,
  JSON_TYPE,
  parse,
  rateLimit,
  readBounded,
  unavailable,
} from './http.js';

const PAGE_SIZE = 100;
/** GitHub's own ceilings (3000 files, 3000 scanned pull requests) fit in 30 pages; twice that is not a real list. */
const MAX_PAGES = 60;
/** A pull request with more comments than this is not one we can safely find our own comment in. */
const MAX_COMMENTS = 5000;
const MAX_DIRECTORY_ENTRIES = 1000;
/** A page of a hundred pull requests with long descriptions is several megabytes; nothing real is larger than this. */
const MAX_JSON_BYTES = 16_000_000;
/** What a suggestion of an organisation's owners keeps of each. */
const MAX_OWNERS_PER_ORG = 100;
/** A whole paged listing may take this many times the single-request timeout. */
const LIST_BUDGET = 4;
const UNKNOWN_TIME = '1970-01-01T00:00:00.000Z';
const DIFF_TYPE = 'application/vnd.github.diff';
/** The one kind of review this adapter leaves. APPROVE and REQUEST_CHANGES appear nowhere in it. */
const REVIEW_EVENT = 'COMMENT';

const Account = z.object({ login: z.string().min(1) }).nullish();
const GhPull = z.object({
  number: z.number().int().min(1),
  title: z.string(),
  body: z.string().nullish(),
  user: Account,
  state: z.string(),
  draft: z.boolean().nullish(),
  merged: z.boolean().nullish(),
  merged_at: z.string().nullish(),
  merge_commit_sha: z.string().nullish(),
  html_url: z.string().nullish(),
  updated_at: z.string().nullish(),
  base: z.object({ ref: z.string().min(1) }),
  head: z.object({ ref: z.string().min(1), sha: z.string().regex(/^[0-9a-f]{40,64}$/) }),
});
/** A page of a comparison's commits: the most GitHub gives. */
const COMPARE_PAGE_SIZE = 100;
const COMPARE_PAGES = Math.ceil(MAX_COMPARED_COMMITS / COMPARE_PAGE_SIZE);
/** A branch's commits, newest first. From memory of GitHub's REST API, unverified against a live site. */
const GhBranchCommits = z
  .array(
    z.object({
      sha: z.string().regex(/^[0-9a-f]{40,64}$/),
      commit: z
        .object({
          message: z.string().nullish(),
          committer: z.object({ date: z.string().nullish() }).nullish(),
        })
        .nullish(),
    }),
  )
  .max(100);
const GhCheckRuns = z.object({
  total_count: z.number().int().min(0).nullish(),
  check_runs: z
    .array(
      z.object({
        name: z.string().nullish(),
        status: z.string().nullish(),
        conclusion: z.string().nullish(),
      }),
    )
    .max(1000)
    .default([]),
});
const GhCombinedStatus = z.object({
  state: z.string().nullish(),
  total_count: z.number().int().min(0).nullish(),
  statuses: z
    .array(z.object({ context: z.string().nullish(), state: z.string().nullish() }))
    .max(1000)
    .default([]),
});

const GhCompare = z.object({
  /** Where the two refs part. From memory of GitHub's REST API, unverified against a live site. */
  merge_base_commit: z.object({ sha: z.string().nullish() }).nullish(),
  total_commits: z.number().int().min(0).nullish(),
  commits: z
    .array(
      z.object({
        sha: z.string().regex(/^[0-9a-f]{40,64}$/),
        commit: z
          .object({
            message: z.string().nullish(),
            author: z.object({ name: z.string().nullish() }).nullish(),
          })
          .nullish(),
      }),
    )
    .max(1000),
});
/** A commit as the list of commits for a path gives it: who made it, by name and by account. */
const GhPathCommits = z
  .array(
    z.object({
      sha: z.string().regex(/^[0-9a-f]{40,64}$/),
      commit: z.object({ author: z.object({ name: z.string().nullish() }).nullish() }).nullish(),
      author: z.object({ login: z.string().nullish() }).nullish(),
    }),
  )
  .max(100);
const GhRequested = z.object({
  users: z
    .array(z.object({ login: z.string().nullish() }))
    .max(100)
    .nullish(),
});
const GhReviews = z.array(z.object({ user: z.object({ login: z.string().nullish() }).nullish() })).max(100);
/** The first line of a text, without control characters, cut between characters. */
const oneLine = (text: string, max: number): string =>
  Array.from((text.split(/\r?\n/)[0] ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim())
    .slice(0, max)
    .join('')
    .slice(0, max);
const GhFile = z.object({
  filename: z.string().min(1),
  status: z.string(),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  previous_filename: z.string().nullish(),
  patch: z.string().nullish(),
});
type GhFile = z.infer<typeof GhFile>;
const GhComment = z.object({
  id: z.number().int().min(1),
  user: Account,
  body: z.string().nullish(),
  path: z.string().nullish(),
  line: z.number().int().nullish(),
  created_at: z.string().nullish(),
});
type GhComment = z.infer<typeof GhComment>;
const GhEntry = z.object({ name: z.string().min(1), type: z.string() });
const GhContent = z.union([
  z.array(GhEntry),
  z.object({
    type: z.string(),
    size: z.number().int().min(0).nullish(),
    encoding: z.string().nullish(),
    content: z.string().nullish(),
  }),
]);
const GhCreated = z.object({ id: z.number().int().min(1) });
const GhUser = z.object({ login: z.string().min(1) });

const FILE_STATUS = new Set<string>([
  'added',
  'modified',
  'removed',
  'renamed',
  'copied',
  'changed',
  'unchanged',
]);
const ENTRY_TYPE = new Set<string>(['file', 'dir', 'symlink', 'submodule']);

interface Reply {
  value: unknown;
  /** GitHub said there is a further page. */
  more: boolean;
}

export interface GitHubSourceControlOptions {
  fetch?: typeof fetch;
  /** The time, for dating the app's claims and judging when a token is about to expire. */
  now?: () => Date;
}

/** Which installation of the app covers an owner. */
export interface GitHubInstallation {
  /** The owner, in lower case. */
  owner: string;
  installationId: string;
}

/** What a merge request may be: a full head commit and one of the three methods. */
const MergeRequestSchema = z.strictObject({
  expectedHeadSha: z.string().regex(/^[0-9a-f]{40,64}$/),
  method: z.enum(MERGE_METHODS),
});
/** A commit status as written: one fixed context, one line of words, a web address or none. */
const CommitStatusSchema = z.strictObject({
  state: z.enum(['success', 'failure']),
  context: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._/:-]{0,99}$/),
  description: z
    .string()
    .min(1)
    .max(140)
    .refine((text) => !/[\u0000-\u001f\u007f]/.test(text), 'must be one line of plain text'),
  targetUrl: z
    .string()
    .max(500)
    .refine((url) => url.startsWith('https://'), 'must be a web address')
    .optional(),
});
/** What GitHub says of a pull request's merge state. Only these let a merge go ahead. */
const MERGEABLE_STATES = new Set(['clean', 'has_hooks', 'unstable']);
const GhPullMergeable = GhPull.extend({ mergeable_state: z.string().nullish() });
const GhMerged = z.object({ merged: z.boolean(), sha: z.string().nullish() });

/**
 * Reads pull requests and files from the allow-listed repositories of one GitHub, and leaves comments.
 * It has no code path that approves, requests changes, closes or pushes. It can merge one pull request,
 * only when asked to by a person's request and only through the copy made by `actingAs` (docs/pr-actions.md).
 */
export class GitHubSourceControl implements SourceControl {
  readonly #config: GitHubConfig;
  readonly #fetch: typeof fetch;
  /** A ready-made token, or the app that mints them. Exactly one is set. */
  readonly #token: string | null;
  readonly #app: AppAuth | null;
  /** Lower-cased name to the configured spelling. GitHub ignores letter case in repo names, so we do too. */
  readonly #repos: Map<string, string>;
  readonly #options: GitHubSourceControlOptions;
  #login: string | null;

  constructor(
    config: GitHubConfig,
    credentials: GitHubCredentials,
    options: GitHubSourceControlOptions = {},
  ) {
    this.#config = config;
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    if (config.app === undefined) {
      if (!('token' in credentials)) {
        throw new GitHubConfigError('The config names a token, but an app key was given.', 'tokenEnv');
      }
      this.#token = credentials.token;
      this.#app = null;
    } else {
      if (!('privateKey' in credentials)) {
        throw new GitHubConfigError('The config names a GitHub App, but a token was given.', 'app');
      }
      this.#token = null;
      this.#app = new AppAuth(config, credentials.privateKey, {
        fetch: this.#fetch,
        now: options.now ?? (() => new Date()),
      });
    }
    this.#repos = new Map(config.repos.map((repo) => [repo.toLowerCase(), repo]));
    this.#login = config.login;
  }

  /**
   * This adapter for one person: their token for every request, their login as the account whose
   * comments are replaced, the same repositories. The deployment's app or token is not used for it.
   */
  actingAs(person: { token: string; login: string }): SourceControl {
    const { app: _app, ...rest } = this.#config;
    return new GitHubSourceControl({ ...rest, login: person.login }, { token: person.token }, this.#options);
  }

  /**
   * Merges one pull request with the token this copy holds. The head commit the person saw is sent as
   * `sha`, so GitHub itself refuses if there was a push since. Before asking, the pull request's own
   * `mergeable_state` is read, and anything but clean (or "unstable": a check that is not required has
   * failed) is refused here, so that a token that GitHub would let past a rule (an administrator's)
   * is not used to go past it. The request shapes are from memory of GitHub's REST API and untested
   * against a live site.
   */
  async mergePullRequest(repo: string, number: number, request: MergeRequest): Promise<MergeResult | null> {
    const asked = MergeRequestSchema.parse(request);
    const base = this.#pullPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    if (!reply) return null;
    const pull = parse(GhPullMergeable, reply.value);
    if (pull.merged === true || pull.merged_at || pull.state !== 'open') {
      return { merged: false, reason: 'not_open' };
    }
    if (pull.draft === true || pull.mergeable_state === 'draft') return { merged: false, reason: 'draft' };
    if (pull.head.sha !== asked.expectedHeadSha) return { merged: false, reason: 'head_changed' };
    const state = pull.mergeable_state ?? 'unknown';
    if (state === 'unknown') return { merged: false, reason: 'not_ready' };
    if (!MERGEABLE_STATES.has(state)) return { merged: false, reason: 'blocked' };
    const { response } = await this.#request('PUT', `${base.path}/merge`, JSON_TYPE, {
      sha: asked.expectedHeadSha,
      merge_method: asked.method,
    });
    if (response.ok) {
      const { bytes, cut } = await readBounded(response, MAX_JSON_BYTES);
      if (cut) throw unavailable('GitHub answered with more than could be real');
      let value: unknown;
      try {
        value = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw unavailable(badBodyCause('GitHub', bytes, response.headers.get('content-type')));
      }
      const done = parse(GhMerged, value);
      if (!done.merged) return { merged: false, reason: 'host_refused' };
      return { merged: true, sha: /^[0-9a-f]{40,64}$/.test(done.sha ?? '') ? (done.sha ?? null) : null };
    }
    await response.body?.cancel().catch(() => undefined);
    // The pull request was readable above, so a 404 here is a token that may not write to it.
    if ([401, 403, 404].includes(response.status)) return { merged: false, reason: 'no_rights' };
    if (response.status === 405) return { merged: false, reason: 'blocked' };
    if (response.status === 409) return { merged: false, reason: 'head_changed' };
    if (response.status === 422) return { merged: false, reason: 'host_refused' };
    throw unavailable(`GitHub answered ${response.status}${statusNote(response)}`);
  }

  /**
   * Leaves one commit status on a commit, written with this copy's own credential. A refusal (the
   * credential may not write statuses) is `false`; a commit that is not there is null. Shapes from
   * memory of GitHub's REST API and untested against a live site.
   */
  async publishCommitStatus(repo: string, sha: string, status: CommitStatus): Promise<boolean | null> {
    const asked = CommitStatusSchema.parse(status);
    const allowed = this.#repo(repo);
    if (!allowed || !/^[0-9a-f]{40,64}$/.test(sha)) return null;
    const { response } = await this.#request('POST', `/repos/${allowed}/statuses/${sha}`, JSON_TYPE, {
      state: asked.state,
      context: asked.context,
      description: asked.description,
      ...(asked.targetUrl === undefined ? {} : { target_url: asked.targetUrl }),
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.ok) return true;
    if (response.status === 404) return null;
    if ([401, 403, 422].includes(response.status)) return false;
    throw unavailable(`GitHub answered ${response.status}${statusNote(response)}`);
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequest | null> {
    const base = this.#pullPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    return reply ? toPullRequest(base.repo, parse(GhPull, reply.value)) : null;
  }

  async getDiff(repo: string, number: number): Promise<Diff | null> {
    const base = this.#pullPath(repo, number);
    if (!base) return null;
    // The same address as the pull request itself: asking for the diff media type is how GitHub serves it.
    const response = await this.#send('GET', base.path, DIFF_TYPE);
    if (response.status === 404) return null;
    // GitHub refuses, with 406, to render a diff it considers too large. That is "cut to nothing", not an outage.
    if (response.status === 406) return { text: '', truncated: true };
    if (!response.ok) throw unavailable(`GitHub answered ${response.status}${statusNote(response)}`);
    const { bytes, cut } = await readBounded(response, this.#config.maxDiffBytes);
    const text = bytes.toString('utf8');
    // Cut at a line end, so a half line (or half a character) is never passed off as part of the diff.
    return cut
      ? { text: text.slice(0, text.lastIndexOf('\n') + 1), truncated: true }
      : { text, truncated: false };
  }

  async listChangedFiles(repo: string, number: number): Promise<ChangedFileList | null> {
    const listed = await this.#files(repo, number);
    if (!listed) return null;
    return { files: listed.items.map(toChangedFile), truncated: listed.truncated };
  }

  async readTextFile(repo: string, path: string, ref: string): Promise<TextFile | null> {
    if (!isSafePath(path)) return null;
    const content = await this.#contents(repo, path, ref);
    // A directory, a link or a submodule is not a text file. Links are not followed.
    if (!content || Array.isArray(content) || content.type !== 'file') return null;
    const max = this.#config.maxFileBytes;
    // Above a megabyte GitHub sends the size but not the content.
    if (content.encoding !== 'base64' || typeof content.content !== 'string') {
      return (content.size ?? 0) > 0 ? { text: '', truncated: true } : { text: '', truncated: false };
    }
    const bytes = Buffer.from(content.content, 'base64');
    const truncated = bytes.byteLength > max;
    // A cut may fall inside a character, so up to three more bytes are dropped to end on a whole one.
    for (let drop = 0; drop < (truncated ? 4 : 1); drop += 1) {
      try {
        const kept = bytes.subarray(0, Math.max(0, Math.min(bytes.byteLength, max) - drop));
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(kept), truncated };
      } catch {
        // Not valid text up to here.
      }
    }
    // Not text at all.
    return null;
  }

  async listDirectory(repo: string, path: string, ref: string): Promise<DirectoryEntry[] | null> {
    if (path !== '' && !isSafePath(path)) return null;
    const content = await this.#contents(repo, path, ref);
    if (!content || !Array.isArray(content)) return null;
    // GitHub lists at most a thousand entries of a directory here; a longer answer is cut to that.
    return content
      .slice(0, MAX_DIRECTORY_ENTRIES)
      .flatMap((entry): DirectoryEntry[] =>
        ENTRY_TYPE.has(entry.type) ? [{ name: entry.name, type: entry.type as DirectoryEntry['type'] }] : [],
      )
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /**
   * Looks through the repo's most recently updated pull requests rather than using GitHub's search.
   * Search does not look at branch names, has no whole-word match and has a much tighter rate limit;
   * the list gives the title, branch and description of each pull request, so the one shared rule decides.
   */
  async findPullRequests(repo: string, query: PullRequestQuery): Promise<PullRequestMatchList | null> {
    const { mentions } = PullRequestQuerySchema.parse(query);
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    // Nothing to look for, so nothing is asked.
    if (!mentions.some(isTicketKey)) return { matches: [], truncated: false };
    const listed = await this.#pages(
      `/repos/${allowed}/pulls`,
      'state=all&sort=updated&direction=desc',
      GhPull,
      this.#config.maxPullRequestsScanned,
    );
    if (!listed) return null;
    const matches: PullRequestMatch[] = [];
    const seen = new Set<number>();
    for (const raw of listed.items) {
      // A pull request updated while we page can turn up twice.
      if (seen.has(raw.number)) continue;
      seen.add(raw.number);
      const pullRequest = toPullRequest(allowed, raw);
      const found = pullRequestMentions(pullRequest, mentions);
      if (found.length > 0) matches.push({ pullRequest, mentions: found });
    }
    matches.sort((a, b) => a.pullRequest.number - b.pullRequest.number);
    return { matches, truncated: listed.truncated };
  }

  /**
   * The first page of the repo's open pull requests, and no further page: one request proves that the
   * token can see the repo and read its pull requests, which is all a check of the setup needs.
   */
  async checkRepo(repo: string): Promise<RepoCheck | null> {
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    const reply = await this.#json('GET', `/repos/${allowed}/pulls?state=open&per_page=${PAGE_SIZE}&page=1`);
    if (!reply) return null;
    const pulls = parse(z.array(z.unknown()).max(PAGE_SIZE), reply.value);
    return { repo: allowed, openPullRequests: pulls.length, more: reply.more };
  }

  /**
   * What the token may do, per feature, from one read of the first listed repository. A classic token
   * says its scopes in a header; a fine-grained token or an app does not, so for those the writing
   * is "unknown" rather than guessed. The headers are written from memory and unverified.
   */
  async probe(): Promise<ProbeFinding[]> {
    const repo = this.#config.repos[0];
    if (!repo) return [];
    const { response } = await this.#request('GET', `/repos/${repo}`, JSON_TYPE);
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return [
        {
          feature: 'Read pull requests',
          verdict: 'denied',
          needed: true,
          words:
            'GitHub says the first repository in sourceControl.repos is not there, or this credential cannot see it.',
          fix: 'Check the spelling in sourceControl.repos, and that the token (or the app installation) has been given this repository.',
        },
      ];
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(`GitHub answered ${response.status}${statusNote(response)}`);
    }
    const { bytes } = await readBounded(response, MAX_JSON_BYTES);
    let body: unknown = null;
    try {
      body = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw unavailable(badBodyCause('GitHub', bytes, response.headers.get('content-type')));
    }
    const repoShape = parse(
      z.object({
        private: z.boolean().optional(),
        permissions: z.object({ pull: z.boolean().optional() }).partial().optional(),
      }),
      body,
    );
    const scopeHeader = response.headers.get('x-oauth-scopes');
    const tokenEnv = this.#config.tokenEnv ?? 'the token';
    const read: ProbeFinding =
      repoShape.permissions?.pull === false
        ? {
            feature: 'Read pull requests',
            verdict: 'denied',
            needed: true,
            words: 'GitHub says this credential has no read access to the first repository.',
            fix: 'Give the token read access to "Pull requests" and "Contents" for it.',
          }
        : {
            feature: 'Read pull requests',
            verdict: 'allowed',
            needed: true,
            words: 'the repository can be read.',
          };
    let comment: ProbeFinding;
    if (scopeHeader === null) {
      comment = {
        feature: 'Comment on pull requests',
        verdict: 'unknown',
        needed: true,
        words:
          'GitHub does not say what a fine-grained token or an app may write, so this is only found out when a review is first published.',
        fix: this.#app
          ? 'The app needs read and write access to "Pull requests".'
          : `If publishing a review fails, give the token in ${tokenEnv} read and write access to "Pull requests".`,
      };
    } else {
      const scopes = scopeHeader.split(',').map((one) => one.trim());
      const may = scopes.includes('repo') || (scopes.includes('public_repo') && repoShape.private === false);
      comment = may
        ? {
            feature: 'Comment on pull requests',
            verdict: 'allowed',
            needed: true,
            words: 'the token has a scope that allows it.',
          }
        : {
            feature: 'Comment on pull requests',
            verdict: 'denied',
            needed: true,
            words: 'the token can read but its scopes do not allow commenting on this repository.',
            fix: `Give the token in ${tokenEnv} the "repo" scope (or, for a public repository, "public_repo"), or use a fine-grained token with "Pull requests" read and write.`,
          };
    }
    return [read, comment];
  }

  async whoAmI(): Promise<string | null> {
    if (this.#login) return this.#login;
    if (this.#app) {
      // An installation token belongs to no user, so the app is asked about itself instead.
      this.#login = await this.#app.login();
      return this.#login;
    }
    const reply = await this.#json('GET', '/user');
    // An app installation token belongs to no user, and GitHub says so with "not found".
    if (!reply) return null;
    this.#login = parse(GhUser, reply.value).login;
    return this.#login;
  }

  /**
   * For a GitHub App: which installation covers this repo's owner, having minted (or still holding) a
   * token for it, so an answer shows the app can authenticate there. Null for a repo off the allow-list,
   * and when a ready-made token is in use, which has no installation to name.
   */
  async installationFor(repo: string): Promise<GitHubInstallation | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !this.#app) return null;
    const owner = ownerKey(allowed);
    await this.#app.tokenFor(owner);
    return { owner, installationId: await this.#app.installationFor(owner) };
  }

  async listReviewComments(repo: string, number: number): Promise<Comment[] | null> {
    const base = this.#pullPath(repo, number);
    if (!base) return null;
    const comments = await this.#comments(`${base.path}/comments`);
    if (!comments) return null;
    const login = await this.#account();
    return comments.map((c) => toComment(c, login));
  }

  /**
   * GitHub keeps a pull request's conversation as the comments of the issue with the same number.
   * Asked about a number that is a plain issue, this would list that issue's comments; the writes below
   * check for a pull request first, so Rangefinder never comments on an issue.
   */
  async listIssueComments(repo: string, number: number): Promise<Comment[] | null> {
    const base = this.#pullPath(repo, number);
    if (!base) return null;
    const comments = await this.#comments(`/repos/${base.repo}/issues/${number}/comments`);
    if (!comments) return null;
    const login = await this.#account();
    return comments.map((c) => toComment(c, login));
  }

  async upsertSummaryComment(
    repo: string,
    number: number,
    input: SummaryCommentInput,
  ): Promise<SummaryCommentResult | null> {
    const parsed = SummaryCommentInputSchema.parse(input);
    const base = this.#pullPath(repo, number);
    if (!base) return null;
    if (!(await this.#json('GET', base.path))) return null;
    const comments = await this.#comments(`/repos/${base.repo}/issues/${number}/comments`);
    if (!comments) return null;
    const login = await this.#account();
    const body = summaryCommentBody(parsed);
    // Both conditions, always: the marker alone is text anybody can type.
    const existing = comments.find((c) => isAccount(c, login) && hasMarker(c.body ?? '', parsed.marker));
    if (existing) {
      const reply = await this.#json('PATCH', `/repos/${base.repo}/issues/comments/${existing.id}`, { body });
      // Deleted between the listing and the edit: say so rather than quietly create a second one out of order.
      if (!reply) throw unavailable('GitHub no longer has the comment that was to be replaced');
      return { id: String(existing.id), created: false };
    }
    const reply = await this.#json('POST', `/repos/${base.repo}/issues/${number}/comments`, { body });
    if (!reply) return null;
    return { id: String(parse(GhCreated, reply.value).id), created: true };
  }

  async publishReview(repo: string, number: number, input: ReviewInput): Promise<ReviewResult | null> {
    const parsed = ReviewInputSchema.parse(input);
    const base = this.#pullPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    if (!reply) return null;
    const skipped: SkippedComment[] = [];
    const skip = (c: { path: string; line: number }, reason: SkippedComment['reason']) =>
      skipped.push({ path: c.path, line: c.line, reason });

    // Comments written against an older commit would land on the wrong lines of the new one.
    if (parse(GhPull, reply.value).head.sha !== parsed.headSha) {
      for (const c of parsed.comments) skip(c, 'stale_head');
      return { reviewId: null, posted: 0, skipped };
    }
    if (parsed.comments.length === 0) return { reviewId: null, posted: 0, skipped };

    const files = await this.#files(repo, number);
    const earlier = await this.#comments(`${base.path}/comments`);
    if (!files || !earlier) return null;
    const login = await this.#account();
    const lines = new Map(files.items.map((f) => [f.filename, commentableLines(f.patch ?? '')]));
    const own = earlier.filter((c) => isAccount(c, login));

    const comments: Array<{ path: string; line: number; side: 'RIGHT'; body: string }> = [];
    const taken = new Set<string>();
    for (const c of parsed.comments) {
      const key = `${c.line}\n${c.path}\n${c.body}`;
      // GitHub rejects the whole review if one comment is on a line outside the diff, so those are left out here.
      if (!lines.get(c.path)?.has(c.line)) skip(c, 'not_in_diff');
      else if (
        taken.has(key) ||
        own.some((o) => o.path === c.path && o.line === c.line && isSameInlineComment(o.body ?? '', c.body))
      )
        skip(c, 'duplicate');
      else if (comments.length === MAX_REVIEW_COMMENTS) skip(c, 'too_many');
      else {
        taken.add(key);
        // RIGHT is the new version of the file, which is what `line` counts in.
        comments.push({
          path: c.path,
          line: c.line,
          side: 'RIGHT',
          body: inlineCommentBody(c.body, parsed.actor),
        });
      }
    }
    if (comments.length === 0) return { reviewId: null, posted: 0, skipped };

    const created = await this.#json('POST', `${base.path}/reviews`, {
      commit_id: parsed.headSha,
      event: REVIEW_EVENT,
      body: reviewBody(parsed.actor),
      comments,
    });
    if (!created) return null;
    return { reviewId: String(parse(GhCreated, created.value).id), posted: comments.length, skipped };
  }

  /**
   * GET /repos/{repo}/compare/{base}...{head}: the commits in head that are not in base. GitHub
   * lists at most 250 and says how many there are in all. The shape is from memory of GitHub's
   * REST API and unverified against a live site.
   */
  /**
   * The repositories the credential can see, of the owners the config lists and no others: what an
   * admin may choose from. With an app, each owner's installation is asked (GET
   * /installation/repositories); with a token, the repositories it can reach (GET /user/repos).
   * Archived and disabled ones are left out. Reads only. The shapes are from memory of GitHub's REST
   * API and unverified against a live site.
   */
  async suggestRepos(): Promise<{ repos: string[]; cut: boolean }> {
    const owners = new Map<string, string>();
    for (const repo of this.#config.repos) {
      const owner = ownerKey(repo);
      if (!owners.has(owner)) owners.set(owner, repo.split('/')[0] ?? owner);
    }
    const found = new Map<string, string>();
    let cut = false;
    const take = (value: unknown, listKey: string | null): boolean => {
      const list = listKey ? (value as Record<string, unknown> | null)?.[listKey] : value;
      if (!Array.isArray(list)) return false;
      for (const one of list) {
        if (one === null || typeof one !== 'object') continue;
        const raw = one as { full_name?: unknown; archived?: unknown; disabled?: unknown };
        if (typeof raw.full_name !== 'string' || raw.archived === true || raw.disabled === true) continue;
        const parsed = GitHubRepoSchema.safeParse(raw.full_name);
        if (parsed.success && owners.has(ownerKey(parsed.data)))
          found.set(parsed.data.toLowerCase(), parsed.data);
      }
      return list.length > 0;
    };
    const pages = 10;
    const ask = async (base: string, owner: string | undefined, listKey: string | null) => {
      for (let page = 1; page <= pages; page += 1) {
        const reply = await this.#json(
          'GET',
          `${base}${base.includes('?') ? '&' : '?'}per_page=100&page=${page}`,
          undefined,
          owner,
        );
        if (!reply || !take(reply.value, listKey)) return;
        if (!reply.more) return;
        if (page === pages) cut = true;
      }
    };
    if (this.#app) {
      for (const owner of owners.values()) await ask('/installation/repositories', owner, 'repositories');
    } else {
      await ask('/user/repos?affiliation=owner,organization_member,collaborator', undefined, null);
    }
    const repos = [...found.values()].sort((a, b) => a.localeCompare(b, 'en'));
    return { repos: repos.slice(0, 500), cut: cut || repos.length > 500 };
  }

  /** The repositories the config file allows: nothing is asked of GitHub. */
  listRepos(): string[] {
    return [...this.#config.repos];
  }

  /**
   * The owners (people with the admin role) of each organisation the file lists a repo of, as logins
   * (GET /orgs/{org}/members?role=admin), at most 100 each. An owner that is a person, not an
   * organisation, or that cannot be read, is left out. Reads only; from memory, unverified.
   */
  async orgOwners(): Promise<Array<{ org: string; logins: string[] }>> {
    const found: Array<{ org: string; logins: string[] }> = [];
    const seen = new Set<string>();
    for (const repo of this.#config.repos) {
      const org = repo.split('/')[0] ?? '';
      if (!org || seen.has(org.toLowerCase())) continue;
      seen.add(org.toLowerCase());
      let reply: Reply | null;
      try {
        reply = await this.#json(
          'GET',
          `/orgs/${encodeURIComponent(org)}/members?role=admin&per_page=100`,
          undefined,
          org,
        );
      } catch {
        continue;
      }
      if (!Array.isArray(reply?.value)) continue;
      const logins = reply.value
        .flatMap((one: unknown) => {
          const login =
            one !== null && typeof one === 'object' ? (one as { login?: unknown }).login : undefined;
          return typeof login === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(login) ? [login] : [];
        })
        .slice(0, MAX_OWNERS_PER_ORG);
      found.push({ org, logins });
    }
    return found;
  }

  /**
   * The default branch of each repo the file lists (GET /repos/{owner}/{name}), as a name; a repo
   * that cannot be read is left out. Reads only; from memory of GitHub's REST API, unverified.
   */
  async defaultBranches(): Promise<Array<{ repo: string; branch: string }>> {
    const found: Array<{ repo: string; branch: string }> = [];
    for (const repo of this.#config.repos) {
      let reply: Reply | null;
      try {
        reply = await this.#json('GET', `/repos/${repo}`);
      } catch {
        continue;
      }
      const branch = (reply?.value as { default_branch?: unknown } | null)?.default_branch;
      if (typeof branch === 'string' && isRef(branch)) found.push({ repo, branch });
    }
    return found;
  }

  /**
   * The state of a branch's latest build. One list of its newest commits, then for the newest
   * its check runs and its combined status; only while that is red are older commits asked the
   * same, one by one, until a green one. At most MAX_MAIN_LINE_COMMITS commits, two requests
   * each. Written from memory of GitHub's REST API and not run against a live site.
   */
  async mainLineBuild(repo: string, branch: string): Promise<MainLineBuild | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(branch)) return null;
    const listed = await this.#json(
      'GET',
      `/repos/${allowed}/commits?sha=${encodeURIComponent(branch)}&per_page=${MAX_MAIN_LINE_COMMITS}`,
    );
    if (!listed) return null;
    const commits = parse(GhBranchCommits, listed.value).flatMap((one) => {
      const at = Date.parse(one.commit?.committer?.date ?? '');
      return Number.isFinite(at)
        ? [
            {
              sha: one.sha,
              title: oneLine(one.commit?.message ?? '', MAX_COMMIT_TITLE),
              at: new Date(at).toISOString(),
            },
          ]
        : [];
    });
    return readMainLineBuild(commits, async (sha) => {
      const [runs, status] = [
        await this.#json('GET', `/repos/${allowed}/commits/${sha}/check-runs?per_page=100`),
        await this.#json('GET', `/repos/${allowed}/commits/${sha}/status`),
      ];
      const checks = runs ? parse(GhCheckRuns, runs.value).check_runs : [];
      const combined = status ? parse(GhCombinedStatus, status.value) : null;
      const statuses = combined !== null && (combined.total_count ?? 0) > 0 ? combined.state : null;
      const failed = (conclusion: string | null | undefined): boolean =>
        conclusion !== null &&
        conclusion !== undefined &&
        !['success', 'neutral', 'skipped'].includes(conclusion);
      if (checks.some((run) => run.status === 'completed' && failed(run.conclusion))) return 'red';
      if (statuses === 'failure' || statuses === 'error') return 'red';
      // Something has not finished, or nothing was ever run: not known.
      if (checks.some((run) => run.status !== 'completed') || statuses === 'pending') return 'unknown';
      return checks.length > 0 || statuses === 'success' ? 'green' : 'unknown';
    });
  }

  async compareRefs(repo: string, base: string, head: string): Promise<CommitComparison | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(base) || !isRef(head)) return null;
    // A ref may hold a slash, which stays one; nothing else in a ref needs encoding (see isRef), and
    // "..", which would end the comparison early, is refused by it.
    const path = `/repos/${allowed}/compare/${base.split('/').map(encodeURIComponent).join('/')}...${head.split('/').map(encodeURIComponent).join('/')}`;
    const commits: CommitComparison['commits'] = [];
    let total = 0;
    // GitHub gives at most a hundred commits to a page. The page is counted here, never taken
    // from an address in the answer. Three pages reach the most that is ever listed.
    for (let page = 1; commits.length < MAX_COMPARED_COMMITS && page <= COMPARE_PAGES; page += 1) {
      const reply = await this.#json('GET', `${path}?per_page=${COMPARE_PAGE_SIZE}&page=${page}`);
      if (!reply) {
        if (page === 1) return null;
        throw unavailable('GitHub lost the comparison part way through');
      }
      const answer = parse(GhCompare, reply.value);
      total = Math.max(total, answer.total_commits ?? 0);
      for (const commit of answer.commits) {
        if (commits.length === MAX_COMPARED_COMMITS) break;
        commits.push({
          sha: commit.sha,
          title: oneLine(commit.commit?.message ?? '', MAX_COMMIT_TITLE),
          author: oneLine(commit.commit?.author?.name ?? '', 100),
        });
      }
      if (answer.commits.length < COMPARE_PAGE_SIZE || commits.length >= total) break;
    }
    total = Math.max(total, commits.length);
    // When there are more than were listed, that is said: the count is whole, the list is not.
    return { commits, total, truncated: total > commits.length };
  }

  /** The commit `base` and `head` both grew from, in one request. Null when GitHub names none. */
  async mergeBase(repo: string, base: string, head: string): Promise<string | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(base) || !isRef(head)) return null;
    const path = `/repos/${allowed}/compare/${base.split('/').map(encodeURIComponent).join('/')}...${head.split('/').map(encodeURIComponent).join('/')}`;
    const reply = await this.#json('GET', `${path}?per_page=1&page=1`);
    if (!reply) return null;
    const sha = parse(GhCompare, reply.value).merge_base_commit?.sha;
    return typeof sha === 'string' && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
  }

  /**
   * Who changed these paths lately: one request for each path, of at most MAX_AUTHOR_PATHS, each
   * for one page of commits. An account that is a bot is not a person to ask for a review, and
   * is left out. The shape is from memory of GitHub's REST API and unverified against a live site.
   */
  async recentAuthors(repo: string, paths: readonly string[]): Promise<RecentAuthors | null> {
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    const read = new Map<string, Array<{ id: string; name: string; login?: string }>>();
    let more = false;
    for (const path of paths.filter(isSafePath).slice(0, MAX_AUTHOR_PATHS)) {
      // One more than is counted, so that a path with more commits than are read is known to have them.
      const reply = await this.#json(
        'GET',
        `/repos/${allowed}/commits?path=${encodeURIComponent(path)}&per_page=${MAX_AUTHOR_COMMITS + 1}`,
      );
      if (!reply) return null;
      const commits = parse(GhPathCommits, reply.value);
      if (commits.length > MAX_AUTHOR_COMMITS) more = true;
      read.set(
        path,
        commits.flatMap((commit) => {
          const login = commit.author?.login ?? undefined;
          const name = oneLine(commit.commit?.author?.name ?? login ?? '', 100);
          if (name === '' || /\[bot\]$/i.test(login ?? name)) return [];
          return [{ id: commit.sha, name, ...(login ? { login: oneLine(login, 100) } : {}) }];
        }),
      );
    }
    return countAuthors(paths, (path) => read.get(path) ?? [], more);
  }

  /**
   * Who was asked to review a pull request and who has reviewed it: two reads, and nothing
   * written. There is no code here that asks anybody for a review.
   */
  async listReviewers(repo: string, number: number): Promise<string[] | null> {
    const base = this.#pullPath(repo, number);
    if (!base) return null;
    const requested = await this.#json('GET', `${base.path}/requested_reviewers`);
    if (!requested) return null;
    const reviews = await this.#json('GET', `${base.path}/reviews?per_page=100`);
    const names = [
      ...(parse(GhRequested, requested.value).users ?? []),
      ...(reviews ? parse(GhReviews, reviews.value).map((review) => review.user ?? {}) : []),
    ].flatMap((account) => (account.login ? [oneLine(account.login, 100)] : []));
    return [...new Set(names)].slice(0, MAX_REVIEWERS);
  }

  /**
   * How each check of one commit went, by name: its check runs, then its statuses. Two reads and
   * nothing written. At most MAX_CHECKS are listed; `truncated` says there were more.
   */
  async listChecks(repo: string, sha: string): Promise<CheckList | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !/^[0-9a-f]{40,64}$/.test(sha)) return null;
    const runs = await this.#json('GET', `/repos/${allowed}/commits/${sha}/check-runs?per_page=100`);
    if (!runs) return null;
    const status = await this.#json('GET', `/repos/${allowed}/commits/${sha}/status`);
    const found = parse(GhCheckRuns, runs.value);
    const combined = status ? parse(GhCombinedStatus, status.value) : null;
    const failed = (conclusion: string | null | undefined): boolean =>
      conclusion !== null &&
      conclusion !== undefined &&
      !['success', 'neutral', 'skipped'].includes(conclusion);
    const checks: CheckResult[] = [
      ...found.check_runs.map((run, at) => ({
        name: oneLine(run.name ?? `check ${at + 1}`, 100),
        state:
          run.status !== 'completed'
            ? ('pending' as const)
            : failed(run.conclusion)
              ? ('failed' as const)
              : ('passed' as const),
      })),
      ...(combined?.statuses ?? []).map((one, at) => ({
        name: oneLine(one.context ?? `status ${at + 1}`, 100),
        state:
          one.state === 'success'
            ? ('passed' as const)
            : one.state === 'failure' || one.state === 'error'
              ? ('failed' as const)
              : ('pending' as const),
      })),
    ];
    return {
      checks: checks.slice(0, MAX_CHECKS),
      truncated: checks.length > MAX_CHECKS || (found.total_count ?? 0) > found.check_runs.length,
    };
  }

  /** The repo in its configured spelling, or null when it is malformed or not on the allow-list. */
  #repo(repo: string): string | null {
    return isGitHubRepo(repo) ? (this.#repos.get(repo.toLowerCase()) ?? null) : null;
  }

  #pullPath(repo: string, number: number): { repo: string; path: string } | null {
    const allowed = this.#repo(repo);
    if (!allowed || !isPullNumber(number)) return null;
    return { repo: allowed, path: `/repos/${allowed}/pulls/${number}` };
  }

  #files(repo: string, number: number): Promise<{ items: GhFile[]; truncated: boolean } | null> {
    const base = this.#pullPath(repo, number);
    if (!base) return Promise.resolve(null);
    return this.#pages(`${base.path}/files`, '', GhFile, this.#config.maxChangedFiles);
  }

  /** Every comment, oldest first, which is the only order GitHub offers here. */
  async #comments(path: string): Promise<GhComment[] | null> {
    const listed = await this.#pages(path, '', GhComment, MAX_COMMENTS);
    if (!listed) return null;
    if (listed.truncated) throw unavailable('the pull request has more comments than can be read');
    return listed.items;
  }

  async #contents(repo: string, path: string, ref: string): Promise<z.infer<typeof GhContent> | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(ref)) return null;
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const reply = await this.#json(
      'GET',
      `/repos/${allowed}/contents${encoded ? `/${encoded}` : ''}?ref=${encodeURIComponent(ref)}`,
    );
    return reply ? parse(GhContent, reply.value) : null;
  }

  /** The login this token writes as. Asked once; a failure is not remembered. */
  async #account(): Promise<string> {
    const login = await this.whoAmI();
    if (!login) throw unavailable('GitHub would not say which account this token belongs to');
    return login;
  }

  /**
   * Up to `limit` items of a paged list, or null when the list itself is not found.
   * The page number is counted here. The address in GitHub's Link header is only a sign that more exists:
   * it is never requested, because an address from a response is not somewhere to send a token.
   */
  async #pages<T>(
    path: string,
    query: string,
    item: z.ZodType<T>,
    limit: number,
  ): Promise<{ items: T[]; truncated: boolean } | null> {
    const deadline = Date.now() + this.#config.timeoutMs * LIST_BUDGET;
    const items: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const reply = await this.#json(
        'GET',
        `${path}?${query ? `${query}&` : ''}per_page=${PAGE_SIZE}&page=${page}`,
      );
      if (!reply) {
        if (page === 1) return null;
        throw unavailable('GitHub lost the list part way through');
      }
      for (const one of parse(z.array(item).max(PAGE_SIZE), reply.value)) {
        if (items.length === limit) return { items, truncated: true };
        items.push(one);
      }
      if (!reply.more) return { items, truncated: false };
      if (Date.now() > deadline) throw unavailable('GitHub took too long to list everything');
    }
    throw unavailable('GitHub kept returning more pages than could be real');
  }

  /** A JSON answer, or null for 404. */
  async #json(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
    asOwner?: string,
  ): Promise<Reply | null> {
    const { response, token } = await this.#request(method, path, JSON_TYPE, body, asOwner);
    if (response.status === 404) return null;
    if (!response.ok) {
      // Only a refused write explains itself: that text is about what we sent, and is needed to put it right.
      const why = response.status === 422 ? await explain(response, token) : '';
      throw unavailable(`GitHub answered ${response.status}${statusNote(response)}${why}`);
    }
    const { bytes, cut } = await readBounded(response, MAX_JSON_BYTES);
    if (cut) throw unavailable('GitHub answered with more than could be real');
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw unavailable(badBodyCause('GitHub', bytes, response.headers.get('content-type')));
    }
    return { value, more: /\brel="next"/.test(response.headers.get('link') ?? '') };
  }

  async #send(method: string, path: string, accept: string, body?: unknown): Promise<Response> {
    return (await this.#request(method, path, accept, body)).response;
  }

  /** The answer, and the token it was asked with (so that it can be kept out of anything quoted from the answer). */
  async #request(
    method: string,
    path: string,
    accept: string,
    body?: unknown,
    asOwner?: string,
  ): Promise<{ response: Response; token: string }> {
    if (!this.#app) {
      const token = this.#token ?? '';
      return { response: await this.#once(method, path, accept, body, token), token };
    }
    // Every address this adapter asks for is under a configured repository, whose owner says which installation.
    const owner = asOwner ?? path.match(/^\/repos\/([^/]+)\//)?.[1];
    if (!owner) throw unavailable('a GitHub App can only ask about a repository');
    const token = await this.#app.tokenFor(owner);
    const response = await this.#once(method, path, accept, body, token);
    if (response.status !== 401) return { response, token };
    // A token can stop working before its time (the app was suspended, or its access changed).
    // One new token and one more try; a second refusal is reported as it stands.
    await response.body?.cancel().catch(() => undefined);
    const fresh = await this.#app.replace(owner, token);
    return { response: await this.#once(method, path, accept, body, fresh), token: fresh };
  }

  async #once(method: string, path: string, accept: string, body: unknown, token: string): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.apiUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: accept,
          'X-GitHub-Api-Version': this.#config.apiVersion,
          'User-Agent': 'rangefinder',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The token goes to the configured address and nowhere else. A renamed repo therefore fails
        // until the allow-list is corrected, rather than being followed to wherever GitHub points.
        redirect: 'error',
      });
    } catch (error) {
      // How a refused redirect arrives from Node's fetch: not an outage, and worth saying apart.
      if (isRefusedRedirect(error)) {
        throw unavailable('GitHub answered with a redirect, which is never followed');
      }
      throw unavailable(`GitHub could not be reached: ${describe(error)}`);
    }
    // In case the fetch we were given does not honour `redirect: 'error'`: still never followed.
    if (response.status >= 300 && response.status < 400) {
      throw unavailable('GitHub answered with a redirect, which is never followed');
    }
    const retry = rateLimit(response);
    if (retry) throw unavailable(`GitHub is limiting how often this token may ask; ${retry}`);
    return response;
  }
}

function time(value: string | null | undefined): string {
  const at = value ? new Date(value).getTime() : Number.NaN;
  return Number.isNaN(at) ? UNKNOWN_TIME : new Date(at).toISOString();
}

/** A deleted account has no user; GitHub shows such authors as "ghost". */
const author = (user: { login: string } | null | undefined): string => user?.login ?? 'ghost';

/** Logins ignore letter case. */
const isAccount = (comment: GhComment, login: string): boolean =>
  comment.user?.login.toLowerCase() === login.toLowerCase();

function toPullRequest(repo: string, raw: z.infer<typeof GhPull>): PullRequest {
  // The single pull request says `merged`; the list only says when. Either means it was merged.
  const merged = raw.merged === true || Boolean(raw.merged_at);
  return {
    repo,
    number: raw.number,
    title: raw.title,
    body: raw.body ?? '',
    author: author(raw.user),
    state: merged ? 'merged' : raw.state === 'open' ? 'open' : 'closed',
    draft: raw.draft === true,
    baseRef: raw.base.ref,
    headRef: raw.head.ref,
    headSha: raw.head.sha,
    // Shown to people as a link, so only a web address is passed on.
    url: raw.html_url?.startsWith('https://') ? raw.html_url : '',
    updatedAt: time(raw.updated_at),
    // When the merge happened, where GitHub says a time that can be read.
    ...(merged && raw.merged_at && !Number.isNaN(new Date(raw.merged_at).getTime())
      ? { mergedAt: new Date(raw.merged_at).toISOString() }
      : {}),
    // Before a merge GitHub puts a test merge here: only the commit of a merge that happened is passed on.
    ...(merged && /^[0-9a-f]{40,64}$/.test(raw.merge_commit_sha ?? '')
      ? { mergeCommitSha: raw.merge_commit_sha as string }
      : {}),
  };
}

function toChangedFile(raw: GhFile): ChangedFile {
  return {
    path: raw.filename,
    // A status GitHub adds later is still a change of some kind.
    status: FILE_STATUS.has(raw.status) ? (raw.status as ChangedFile['status']) : 'changed',
    additions: raw.additions,
    deletions: raw.deletions,
    ...(raw.previous_filename ? { previousPath: raw.previous_filename } : {}),
  };
}

function toComment(raw: GhComment, login: string): Comment {
  return {
    id: String(raw.id),
    author: author(raw.user),
    body: raw.body ?? '',
    ...(raw.path ? { path: raw.path } : {}),
    ...(typeof raw.line === 'number' && raw.line >= 1 ? { line: raw.line } : {}),
    createdAt: time(raw.created_at),
    own: isAccount(raw, login),
  };
}
