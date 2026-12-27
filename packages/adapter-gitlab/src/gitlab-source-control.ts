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
  type OwnerGroup,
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
import type { GitLabConfig } from './config.js';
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
 * Every GitLab API shape in this file was written from memory of GitLab's REST API (v4) and has NOT
 * been run against a real GitLab, gitlab.com or self-managed. See docs/gitlab.md.
 */

const PAGE_SIZE = 100;
const MAX_PAGES = 60;
/** A merge request with more discussions than this is not one we can safely find our own comment in. */
const MAX_COMMENTS = 5000;
const MAX_DIRECTORY_ENTRIES = 1000;
/** A page of a hundred merge requests with long descriptions is several megabytes; nothing real is larger than this. */
const MAX_JSON_BYTES = 16_000_000;
/** A whole paged listing may take this many times the single-request timeout. */
const LIST_BUDGET = 4;
const UNKNOWN_TIME = '1970-01-01T00:00:00.000Z';
const SHA = /^[0-9a-f]{40,64}$/;

const Account = z.object({ username: z.string().min(1) }).nullish();
const GlMr = z.object({
  iid: z.number().int().min(1),
  title: z.string(),
  description: z.string().nullish(),
  author: Account,
  state: z.string(),
  draft: z.boolean().nullish(),
  work_in_progress: z.boolean().nullish(),
  target_branch: z.string().min(1),
  source_branch: z.string().min(1),
  /** The head commit. Null for a merge request with no commits, which has no head to name. */
  sha: z.string().nullish(),
  web_url: z.string().nullish(),
  updated_at: z.string().nullish(),
  merged_at: z.string().nullish(),
  merge_commit_sha: z.string().nullish(),
  squash_commit_sha: z.string().nullish(),
  diff_refs: z
    .object({
      base_sha: z.string().regex(SHA),
      start_sha: z.string().regex(SHA),
      head_sha: z.string().regex(SHA),
    })
    .nullish(),
  reviewers: z.array(Account).max(100).nullish(),
});
type GlMr = z.infer<typeof GlMr>;
const GlDiffFile = z.object({
  old_path: z.string().min(1),
  new_path: z.string().min(1),
  diff: z.string().nullish(),
  new_file: z.boolean().nullish(),
  renamed_file: z.boolean().nullish(),
  deleted_file: z.boolean().nullish(),
  too_large: z.boolean().nullish(),
  collapsed: z.boolean().nullish(),
});
type GlDiffFile = z.infer<typeof GlDiffFile>;
const GlNote = z.object({
  id: z.number().int().min(1),
  body: z.string().nullish(),
  author: Account,
  created_at: z.string().nullish(),
  system: z.boolean().nullish(),
  position: z
    .object({
      new_path: z.string().nullish(),
      old_path: z.string().nullish(),
      new_line: z.number().int().nullish(),
      old_line: z.number().int().nullish(),
    })
    .nullish(),
});
const GlDiscussion = z.object({
  id: z.string().min(1),
  notes: z.array(GlNote).max(1000),
});
const GlTreeEntry = z.object({
  name: z.string().min(1),
  type: z.string(),
  mode: z.string().nullish(),
});
const GlCommit = z.object({
  id: z.string().regex(SHA),
  title: z.string().nullish(),
  author_name: z.string().nullish(),
  committed_date: z.string().nullish(),
  created_at: z.string().nullish(),
});
const GlCompare = z.object({
  commits: z.array(GlCommit).max(5000).nullish(),
  compare_timeout: z.boolean().nullish(),
});
const GlPipeline = z.object({ id: z.number().int().min(1), status: z.string() });
const GlJob = z.object({
  name: z.string().nullish(),
  status: z.string(),
  allow_failure: z.boolean().nullish(),
});
const GlApprovals = z.object({
  approved_by: z
    .array(z.object({ user: Account }))
    .max(100)
    .nullish(),
});
const GlUser = z.object({ username: z.string().min(1) });
const GlCreated = z.object({ id: z.union([z.number().int().min(1), z.string().min(1)]) });
const GlCreatedDiscussion = z.object({ id: z.union([z.string().min(1), z.number().int().min(1)]) });
const GlProject = z.object({
  default_branch: z.string().nullish(),
  archived: z.boolean().nullish(),
  path_with_namespace: z.string().nullish(),
});
/** What a member of a group says of themselves. Read leniently: the rest of the row is not used. */
const GlMember = z.object({
  username: z.string().nullish(),
  name: z.string().nullish(),
  state: z.string().nullish(),
  access_level: z.number().int().nullish(),
});
/** The most owners and maintainers named for one group, and the most projects a suggestion keeps. */
const MAX_OWNERS_PER_GROUP = 100;
const MAX_SUGGESTED_REPOS = 500;
const GITLAB_OWNER = 50;
const GITLAB_MAINTAINER = 40;

// A Map, not an object: a host that names a kind "constructor" must not get a function back.
const ENTRY_TYPE = new Map<string, DirectoryEntry['type']>([
  ['tree', 'dir'],
  ['blob', 'file'],
  ['commit', 'submodule'],
]);

interface Reply {
  value: unknown;
  /** GitLab said there is a further page. */
  more: boolean;
}

export interface GitLabSourceControlOptions {
  fetch?: typeof fetch;
}

/** The first line of a text, without control characters, cut between characters. */
const oneLine = (text: string, max: number): string =>
  Array.from((text.split(/\r?\n/)[0] ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim())
    .slice(0, max)
    .join('')
    .slice(0, max);

function time(value: string | null | undefined): string {
  const at = value ? new Date(value).getTime() : Number.NaN;
  return Number.isNaN(at) ? UNKNOWN_TIME : new Date(at).toISOString();
}

/** A project's path as one URL segment: GitLab takes group/subgroup/project with its slashes written as %2F. */
const projectId = (repo: string): string => encodeURIComponent(repo);
/** A file's path in the same way. */
const filePath = (path: string): string => encodeURIComponent(path);

/**
 * Reads merge requests and files from the allow-listed projects of one GitLab, and leaves comments.
 * GitLab's merge requests are the port's pull requests. It has no code path that approves, merges,
 * closes, reopens or pushes.
 */
export class GitLabSourceControl implements SourceControl {
  readonly #config: GitLabConfig;
  readonly #fetch: typeof fetch;
  readonly #token: string;
  readonly #options: GitLabSourceControlOptions;
  /** Lower-cased path to the configured spelling. GitLab ignores letter case in paths, so we do too. */
  readonly #repos: Map<string, string>;
  #login: string | null;

  constructor(
    config: GitLabConfig,
    credentials: { token: string },
    options: GitLabSourceControlOptions = {},
  ) {
    this.#config = config;
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    this.#token = credentials.token;
    this.#repos = new Map(config.repos.map((repo) => [repo.toLowerCase(), repo]));
    this.#login = config.login;
  }

  /** This adapter for one person: their token for every request, their username as the account whose comments are replaced. */
  actingAs(person: { token: string; login: string }): SourceControl {
    return new GitLabSourceControl(
      { ...this.#config, login: person.login },
      { token: person.token },
      this.#options,
    );
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequest | null> {
    const base = this.#mrPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    if (!reply) return null;
    const raw = parse(GlMr, reply.value);
    // A merge request with no commits has no head commit to name, so it cannot be shown as a pull request.
    return SHA.test(raw.sha ?? '') ? toPullRequest(base.repo, raw) : null;
  }

  /**
   * GitLab has no single diff for a merge request in the API this adapter uses, so one is put together
   * from the files' diffs (GET .../diffs), each under a "diff --git" header. A file GitLab will not
   * show (too large, or collapsed) has its header only and the diff is marked as cut.
   */
  async getDiff(repo: string, number: number): Promise<Diff | null> {
    const listed = await this.#files(repo, number, this.#config.maxChangedFiles);
    if (!listed) return null;
    let text = '';
    let truncated = listed.truncated;
    for (const file of listed.items) {
      const block = diffBlock(file);
      if (file.too_large === true || file.collapsed === true) truncated = true;
      if (Buffer.byteLength(text) + Buffer.byteLength(block) > this.#config.maxDiffBytes) {
        // Cut at a line end, so a half line (or half a character) is never passed off as part of the diff.
        const room = Math.max(0, this.#config.maxDiffBytes - Buffer.byteLength(text));
        const part = Buffer.from(block).subarray(0, room).toString('utf8');
        text += part.slice(0, part.lastIndexOf('\n') + 1);
        return { text, truncated: true };
      }
      text += block;
    }
    return { text, truncated };
  }

  async listChangedFiles(repo: string, number: number): Promise<ChangedFileList | null> {
    const listed = await this.#files(repo, number, this.#config.maxChangedFiles);
    if (!listed) return null;
    return {
      files: listed.items.map(toChangedFile),
      truncated:
        listed.truncated || listed.items.some((file) => file.too_large === true || file.collapsed === true),
    };
  }

  /**
   * GitLab's raw file address gives a file's bytes and nothing about what kind of entry it is, so a
   * link is read as the short text it holds (it is never followed). A directory is not found.
   */
  async readTextFile(repo: string, path: string, ref: string): Promise<TextFile | null> {
    if (!isSafePath(path)) return null;
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(ref)) return null;
    const response = await this.#send(
      'GET',
      `/projects/${projectId(allowed)}/repository/files/${filePath(path)}/raw?ref=${encodeURIComponent(ref)}`,
      'text/plain',
    );
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(`GitLab answered ${response.status}${statusNote(response)}`);
    }
    const max = this.#config.maxFileBytes;
    const { bytes, cut } = await readBounded(response, max);
    // A cut may fall inside a character, so up to three more bytes are dropped to end on a whole one.
    for (let drop = 0; drop < (cut ? 4 : 1); drop += 1) {
      try {
        const kept = bytes.subarray(0, Math.max(0, bytes.byteLength - drop));
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(kept), truncated: cut };
      } catch {
        // Not valid text up to here.
      }
    }
    // Not text at all.
    return null;
  }

  async listDirectory(repo: string, path: string, ref: string): Promise<DirectoryEntry[] | null> {
    if (path !== '' && !isSafePath(path)) return null;
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(ref)) return null;
    const listed = await this.#pages(
      `/projects/${projectId(allowed)}/repository/tree`,
      `path=${encodeURIComponent(path)}&ref=${encodeURIComponent(ref)}`,
      GlTreeEntry,
      MAX_DIRECTORY_ENTRIES,
    );
    if (!listed) return null;
    // Git holds no empty directories: nothing under a path that is not the root means it is not there.
    if (path !== '' && listed.items.length === 0) return null;
    return listed.items
      .flatMap((entry): DirectoryEntry[] => {
        if (entry.type === 'blob' && entry.mode === '120000') return [{ name: entry.name, type: 'symlink' }];
        const type = ENTRY_TYPE.get(entry.type);
        return type ? [{ name: entry.name, type }] : [];
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /**
   * Looks through the project's most recently updated merge requests rather than using GitLab's
   * search, which has no whole-word match and does not look at branch names: the list gives the
   * title, branch and description of each, so the one shared rule decides.
   */
  async findPullRequests(repo: string, query: PullRequestQuery): Promise<PullRequestMatchList | null> {
    const { mentions } = PullRequestQuerySchema.parse(query);
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    if (!mentions.some(isTicketKey)) return { matches: [], truncated: false };
    const listed = await this.#pages(
      `/projects/${projectId(allowed)}/merge_requests`,
      'state=all&order_by=updated_at&sort=desc',
      GlMr,
      this.#config.maxPullRequestsScanned,
    );
    if (!listed) return null;
    const matches: PullRequestMatch[] = [];
    const seen = new Set<number>();
    for (const raw of listed.items) {
      // A merge request updated while we page can turn up twice.
      if (seen.has(raw.iid)) continue;
      seen.add(raw.iid);
      // One with no commits has no head commit to name, so it cannot be shown as a pull request.
      if (!SHA.test(raw.sha ?? '')) continue;
      const pullRequest = toPullRequest(allowed, raw);
      const found = pullRequestMentions(pullRequest, mentions);
      if (found.length > 0) matches.push({ pullRequest, mentions: found });
    }
    matches.sort((a, b) => a.pullRequest.number - b.pullRequest.number);
    return { matches, truncated: listed.truncated };
  }

  /** The first page of the project's open merge requests, and no further page: one request. */
  async checkRepo(repo: string): Promise<RepoCheck | null> {
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    const reply = await this.#json(
      'GET',
      `/projects/${projectId(allowed)}/merge_requests?state=opened&per_page=${PAGE_SIZE}&page=1`,
    );
    if (!reply) return null;
    const pulls = parse(z.array(z.unknown()).max(PAGE_SIZE), reply.value);
    return { repo: allowed, openPullRequests: pulls.length, more: reply.more };
  }

  /**
   * What the token may do, from GitLab's own account of the token (GET /personal_access_tokens/self,
   * which lists its scopes). "read_api" reads but cannot comment; "api" can. Written from memory,
   * unverified. A token that cannot be asked about itself gives "unknown", not a guess.
   */
  async probe(): Promise<ProbeFinding[]> {
    const reply = await this.#json('GET', '/personal_access_tokens/self', undefined, true);
    const tokenEnv = this.#config.tokenEnv;
    const read = (words: string): ProbeFinding => ({
      feature: 'Read merge requests',
      verdict: 'allowed',
      needed: true,
      words,
    });
    const unknown = (): ProbeFinding[] => [
      read('reading is checked per project above.'),
      {
        feature: 'Comment on merge requests',
        verdict: 'unknown',
        needed: true,
        words:
          'GitLab would not say which scopes this token has, so commenting is only found out when a review is first published.',
        fix: `If publishing fails, give the token in ${tokenEnv} the "api" scope: "read_api" cannot comment.`,
      },
    ];
    if (!reply) return unknown();
    const parsed = z.object({ scopes: z.array(z.string().max(60)).max(40) }).safeParse(reply.value);
    if (!parsed.success) return unknown();
    const scopes = parsed.data.scopes;
    const reads = scopes.includes('api') || scopes.includes('read_api');
    if (!reads) {
      return [
        {
          feature: 'Read merge requests',
          verdict: 'denied',
          needed: true,
          words: 'the token has neither the "api" nor the "read_api" scope.',
          fix: `Create the token in ${tokenEnv} with at least the "read_api" scope.`,
        },
      ];
    }
    return [
      read('the token has a scope that allows it.'),
      scopes.includes('api')
        ? {
            feature: 'Comment on merge requests',
            verdict: 'allowed',
            needed: true,
            words: 'the token has the "api" scope.',
          }
        : {
            feature: 'Comment on merge requests',
            verdict: 'denied',
            needed: true,
            words: 'the token can read ("read_api") but cannot comment.',
            fix: `Create the token in ${tokenEnv} with the "api" scope, which is what writing a comment needs.`,
          },
    ];
  }

  async whoAmI(): Promise<string | null> {
    if (this.#login) return this.#login;
    const reply = await this.#json('GET', '/user');
    if (!reply) return null;
    this.#login = parse(GlUser, reply.value).username;
    return this.#login;
  }

  /** Inline comments: the discussions that started on a line of the diff, and the replies in them. */
  async listReviewComments(repo: string, number: number): Promise<Comment[] | null> {
    const found = await this.#discussions(repo, number);
    if (!found) return null;
    const login = await this.#account();
    return found.inline.map((one) => toComment(one, login));
  }

  /** Comments in the merge request's conversation: the notes that are not on a line and not GitLab's own system notes. */
  async listIssueComments(repo: string, number: number): Promise<Comment[] | null> {
    const found = await this.#discussions(repo, number);
    if (!found) return null;
    const login = await this.#account();
    return found.conversation.map((one) => toComment(one, login));
  }

  async upsertSummaryComment(
    repo: string,
    number: number,
    input: SummaryCommentInput,
  ): Promise<SummaryCommentResult | null> {
    const parsed = SummaryCommentInputSchema.parse(input);
    const base = this.#mrPath(repo, number);
    if (!base) return null;
    if (!(await this.#json('GET', base.path))) return null;
    const found = await this.#discussions(repo, number);
    if (!found) return null;
    const login = await this.#account();
    const body = summaryCommentBody(parsed);
    // Both conditions, always: the marker alone is text anybody can type.
    const existing = found.conversation.find(
      (one) => isAccount(one.note, login) && hasMarker(one.note.body ?? '', parsed.marker),
    );
    if (existing) {
      const reply = await this.#json('PUT', `${base.path}/notes/${existing.note.id}`, { body });
      if (!reply) throw unavailable('GitLab no longer has the comment that was to be replaced');
      return { id: String(existing.note.id), created: false };
    }
    const reply = await this.#json('POST', `${base.path}/notes`, { body });
    if (!reply) return null;
    return { id: String(parse(GlCreated, reply.value).id), created: true };
  }

  /**
   * GitLab has no review that is submitted as one thing, so each comment starts its own discussion on
   * its line, and the id of the first is given as the review's. A comment GitLab says it cannot place
   * (400) is skipped as not in the diff. Nothing is approved: there is no call to approve anywhere here.
   */
  async publishReview(repo: string, number: number, input: ReviewInput): Promise<ReviewResult | null> {
    const parsed = ReviewInputSchema.parse(input);
    const base = this.#mrPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    if (!reply) return null;
    const mr = parse(GlMr, reply.value);
    const skipped: SkippedComment[] = [];
    const skip = (c: { path: string; line: number }, reason: SkippedComment['reason']) =>
      skipped.push({ path: c.path, line: c.line, reason });

    // Comments written against an older commit would land on the wrong lines of the new one.
    if (mr.sha !== parsed.headSha) {
      for (const c of parsed.comments) skip(c, 'stale_head');
      return { reviewId: null, posted: 0, skipped };
    }
    if (parsed.comments.length === 0) return { reviewId: null, posted: 0, skipped };
    if (!mr.diff_refs) throw unavailable('GitLab did not say which commits this merge request compares');

    const files = await this.#files(repo, number, this.#config.maxChangedFiles);
    const earlier = await this.#discussions(repo, number);
    if (!files || !earlier) return null;
    const login = await this.#account();
    const lines = new Map(files.items.map((f) => [f.new_path, commentableLines(f.diff ?? '')]));
    const oldPath = new Map(files.items.map((f) => [f.new_path, f.old_path]));
    const own = earlier.inline.filter((c) => isAccount(c.note, login));

    const comments: Array<{ path: string; line: number; body: string }> = [];
    const taken = new Set<string>();
    for (const c of parsed.comments) {
      const key = `${c.line}\n${c.path}\n${c.body}`;
      if (!lines.get(c.path)?.has(c.line)) skip(c, 'not_in_diff');
      else if (
        taken.has(key) ||
        own.some(
          (o) => o.path === c.path && o.line === c.line && isSameInlineComment(o.note.body ?? '', c.body),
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
      const response = await this.#once('POST', `${base.path}/discussions`, JSON_TYPE, {
        body: c.body,
        position: {
          position_type: 'text',
          base_sha: mr.diff_refs.base_sha,
          start_sha: mr.diff_refs.start_sha,
          head_sha: mr.diff_refs.head_sha,
          old_path: oldPath.get(c.path) ?? c.path,
          new_path: c.path,
          new_line: c.line,
        },
      });
      // GitLab says 400 for a position it cannot place: that comment is skipped, the others go on.
      if (response.status === 400) {
        await response.body?.cancel().catch(() => undefined);
        skipped.push({ path: c.path, line: c.line, reason: 'not_in_diff' });
        continue;
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        if (posted === 0) return null;
        throw unavailable('GitLab lost the merge request part way through the review');
      }
      const made = await this.#reply(response, 'POST');
      first ??= String(parse(GlCreatedDiscussion, made.value).id);
      posted += 1;
    }
    return { reviewId: first, posted, skipped };
  }

  /**
   * GET .../repository/compare: the commits in head that are not in base. GitLab gives them all in
   * one answer, with no total beside them, so `total` is what it listed; when it says it gave up
   * part way (compare_timeout), the list is marked as cut.
   */
  async compareRefs(repo: string, base: string, head: string): Promise<CommitComparison | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(base) || !isRef(head)) return null;
    const reply = await this.#json(
      'GET',
      `/projects/${projectId(allowed)}/repository/compare?from=${encodeURIComponent(base)}&to=${encodeURIComponent(head)}&straight=false`,
    );
    if (!reply) return null;
    const answer = parse(GlCompare, reply.value);
    // Oldest first, as the port says; the commit dates decide, and equal dates keep the order they came in.
    const ordered = (answer.commits ?? [])
      .map((commit, index) => ({
        commit,
        index,
        at: Date.parse(commit.committed_date ?? commit.created_at ?? ''),
      }))
      .sort((a, b) =>
        Number.isFinite(a.at) && Number.isFinite(b.at) && a.at !== b.at ? a.at - b.at : b.index - a.index,
      )
      .map((one) => one.commit);
    const total = ordered.length;
    return {
      commits: ordered.slice(0, MAX_COMPARED_COMMITS).map((commit) => ({
        sha: commit.id,
        title: oneLine(commit.title ?? '', MAX_COMMIT_TITLE),
        author: oneLine(commit.author_name ?? '', 100),
      })),
      total,
      truncated: total > MAX_COMPARED_COMMITS || answer.compare_timeout === true,
    };
  }

  /** The commit `base` and `head` both grew from (GET .../repository/merge_base). Null when GitLab names none. */
  async mergeBase(repo: string, base: string, head: string): Promise<string | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(base) || !isRef(head)) return null;
    const reply = await this.#json(
      'GET',
      `/projects/${projectId(allowed)}/repository/merge_base?refs[]=${encodeURIComponent(base)}&refs[]=${encodeURIComponent(head)}`,
    );
    if (!reply) return null;
    const id = (reply.value as { id?: unknown } | null)?.id;
    return typeof id === 'string' && SHA.test(id) ? id : null;
  }

  /**
   * Who changed these paths lately: one request for each path, of at most MAX_AUTHOR_PATHS. GitLab's
   * commits name their author but not their account, so names are counted and no login is given. An
   * author that is a bot is left out.
   */
  async recentAuthors(repo: string, paths: readonly string[]): Promise<RecentAuthors | null> {
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    const read = new Map<string, Array<{ id: string; name: string }>>();
    let more = false;
    for (const path of paths.filter(isSafePath).slice(0, MAX_AUTHOR_PATHS)) {
      const reply = await this.#json(
        'GET',
        `/projects/${projectId(allowed)}/repository/commits?path=${encodeURIComponent(path)}&per_page=${MAX_AUTHOR_COMMITS + 1}`,
      );
      if (!reply) return null;
      const commits = parse(z.array(GlCommit).max(100), reply.value);
      if (commits.length > MAX_AUTHOR_COMMITS) more = true;
      read.set(
        path,
        commits.flatMap((commit) => {
          const name = oneLine(commit.author_name ?? '', 100);
          if (name === '' || /(?:\[bot\]|_bot)$/i.test(name)) return [];
          return [{ id: commit.id, name }];
        }),
      );
    }
    return countAuthors(paths, (path) => read.get(path) ?? [], more);
  }

  /** Who was asked to review a merge request, and who has approved it: two reads. Nobody is asked to review here. */
  async listReviewers(repo: string, number: number): Promise<string[] | null> {
    const base = this.#mrPath(repo, number);
    if (!base) return null;
    const mr = await this.#json('GET', base.path);
    if (!mr) return null;
    // Approvals are not shown to every token or plan: what cannot be read adds nobody.
    const approvals = await this.#json('GET', `${base.path}/approvals`, undefined, true);
    const names = [
      ...(parse(GlMr, mr.value).reviewers ?? []),
      ...(approvals ? (parse(GlApprovals, approvals.value).approved_by ?? []).map((one) => one.user) : []),
    ].flatMap((account) => (account?.username ? [oneLine(account.username, 100)] : []));
    return [...new Set(names)].slice(0, MAX_REVIEWERS);
  }

  /**
   * How each check of one commit went: the jobs of its latest pipeline, by name. A job that failed
   * but is allowed to fail is shown as passed. Reads only. Null when the project or the commit is not there.
   */
  async listChecks(repo: string, sha: string): Promise<CheckList | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !SHA.test(sha)) return null;
    const project = `/projects/${projectId(allowed)}`;
    if (!(await this.#json('GET', `${project}/repository/commits/${sha}`))) return null;
    const pipeline = await this.#latestPipeline(project, sha);
    if (pipeline === null) return { checks: [], truncated: false };
    const jobs = await this.#json(
      'GET',
      `${project}/pipelines/${pipeline.id}/jobs?per_page=${PAGE_SIZE}&page=1`,
    );
    if (!jobs) return { checks: [], truncated: false };
    const list = parse(z.array(GlJob).max(PAGE_SIZE), jobs.value);
    const checks: CheckResult[] = list.map((job, at) => ({
      name: oneLine(job.name ?? `job ${at + 1}`, 100),
      state: jobState(job),
    }));
    return { checks: checks.slice(0, MAX_CHECKS), truncated: checks.length > MAX_CHECKS || jobs.more };
  }

  /** The projects the config file allows: nothing is asked of GitLab. */
  listRepos(): string[] {
    return [...this.#config.repos];
  }

  /** The default branch of each project the file lists (GET /projects/:id); one that cannot be read is left out. */
  async defaultBranches(): Promise<Array<{ repo: string; branch: string }>> {
    const found: Array<{ repo: string; branch: string }> = [];
    for (const repo of this.#config.repos) {
      let reply: Reply | null;
      try {
        reply = await this.#json('GET', `/projects/${projectId(repo)}`);
      } catch {
        continue;
      }
      if (!reply) continue;
      const branch = GlProject.safeParse(reply.value).data?.default_branch;
      if (typeof branch === 'string' && isRef(branch)) found.push({ repo, branch });
    }
    return found;
  }

  /**
   * The projects the token can see in the top-level groups the config names, and no others: what an
   * admin may choose from. For each group, its projects with those of its subgroups
   * (GET /groups/:id/projects, archived left out); a namespace that is a person's and not a group
   * is read from GET /users/:id/projects. Written from memory of GitLab's REST API, unverified.
   */
  async suggestRepos(): Promise<RepoSuggestionList> {
    const namespaces = this.#namespaces();
    const found = new Map<string, string>();
    let cut = false;
    for (const [lower, namespace] of namespaces) {
      const id = encodeURIComponent(namespace);
      let listed = await this.#pages(
        `/groups/${id}/projects`,
        'include_subgroups=true&archived=false',
        z.unknown(),
        MAX_SUGGESTED_REPOS,
      );
      listed ??= await this.#pages(
        `/users/${id}/projects`,
        'archived=false',
        z.unknown(),
        MAX_SUGGESTED_REPOS,
      );
      if (!listed) continue;
      if (listed.truncated) cut = true;
      for (const one of listed.items) {
        const raw = GlProject.safeParse(one).data;
        const path = raw?.path_with_namespace;
        if (typeof path !== 'string' || raw?.archived === true) continue;
        const parsed = RepoSchema.safeParse(path);
        if (parsed.success && parsed.data.split('/')[0]?.toLowerCase() === lower) {
          found.set(parsed.data.toLowerCase(), parsed.data);
        }
      }
    }
    const repos = [...found.values()].sort((a, b) => a.localeCompare(b, 'en'));
    return { repos: repos.slice(0, MAX_SUGGESTED_REPOS), cut: cut || repos.length > MAX_SUGGESTED_REPOS };
  }

  /**
   * The owners and maintainers of each top-level group the config names (GET /groups/:id/members),
   * by username and name, at most 100 each. GitLab shows no email address here, and none is asked
   * for. A namespace that is a person's, or a group that cannot be read, is left out.
   */
  async orgOwners(): Promise<OwnerGroup[]> {
    const found: OwnerGroup[] = [];
    for (const namespace of this.#namespaces().values()) {
      let listed: { items: unknown[] } | null;
      try {
        listed = await this.#members(namespace);
      } catch {
        continue;
      }
      if (!listed) continue;
      const people: NonNullable<OwnerGroup['people']> = [];
      for (const one of listed.items) {
        const member = GlMember.safeParse(one).data;
        const login = member?.username;
        const level = member?.access_level ?? 0;
        if (
          typeof login !== 'string' ||
          !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,254}$/.test(login) ||
          level < GITLAB_MAINTAINER ||
          (member?.state != null && member.state !== 'active') ||
          /(?:_bot|\[bot\])$|^project_\d+_bot/i.test(login)
        )
          continue;
        people.push({
          login,
          name: oneLine(member?.name ?? '', 100),
          role: level >= GITLAB_OWNER ? 'owner' : 'maintainer',
        });
      }
      people.sort((a, b) => Number(b.role === 'owner') - Number(a.role === 'owner'));
      const kept = people.slice(0, MAX_OWNERS_PER_GROUP);
      found.push({
        org: namespace,
        logins: kept.map((one) => one.login),
        people: kept,
        what: 'owners and maintainers',
      });
    }
    return found;
  }

  /** One group's members, or null when it is not a group the token can see. */
  async #members(namespace: string) {
    return this.#pages(`/groups/${encodeURIComponent(namespace)}/members`, '', z.unknown(), 500);
  }

  /**
   * How each project the config lists stands (GET /projects/:id): archived; moved or renamed, where
   * GitLab answers with a redirect (never followed) or with another path; or not found, which GitLab
   * says alike of a deleted project and one the token cannot see. Also its default branch.
   */
  async inspectRepos(): Promise<RepoStanding[]> {
    const found: RepoStanding[] = [];
    for (const repo of this.#config.repos) {
      let reply: Reply | null;
      try {
        reply = await this.#json('GET', `/projects/${projectId(repo)}`);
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
      const project = GlProject.safeParse(reply.value).data;
      const branch = project?.default_branch;
      const defaultBranch = typeof branch === 'string' && isRef(branch) ? { defaultBranch: branch } : {};
      const now = project?.path_with_namespace;
      if (typeof now === 'string' && now.toLowerCase() !== repo.toLowerCase()) {
        found.push({ repo, state: 'moved', ...(isRepo(now) ? { movedTo: now } : {}), ...defaultBranch });
      } else if (project?.archived === true) found.push({ repo, state: 'archived', ...defaultBranch });
      else found.push({ repo, state: 'ok', ...defaultBranch });
    }
    return found;
  }

  /** The top-level namespaces of the listed projects, by lower-cased name, in the configured spelling. */
  #namespaces(): Map<string, string> {
    const found = new Map<string, string>();
    for (const repo of this.#config.repos) {
      const namespace = repo.split('/')[0] ?? '';
      if (namespace && !found.has(namespace.toLowerCase())) found.set(namespace.toLowerCase(), namespace);
    }
    return found;
  }

  /**
   * The state of a branch's latest build, from the newest pipeline of each of its newest commits
   * (at most MAX_MAIN_LINE_COMMITS): one list of commits, then one request for each commit asked.
   */
  async mainLineBuild(repo: string, branch: string): Promise<MainLineBuild | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(branch)) return null;
    const project = `/projects/${projectId(allowed)}`;
    const listed = await this.#json(
      'GET',
      `${project}/repository/commits?ref_name=${encodeURIComponent(branch)}&per_page=${MAX_MAIN_LINE_COMMITS}`,
    );
    if (!listed) return null;
    const commits = parse(z.array(GlCommit).max(100), listed.value).flatMap((one) => {
      const at = Date.parse(one.committed_date ?? one.created_at ?? '');
      return Number.isFinite(at)
        ? [{ sha: one.id, title: oneLine(one.title ?? '', MAX_COMMIT_TITLE), at: new Date(at).toISOString() }]
        : [];
    });
    return readMainLineBuild(commits, async (sha) => {
      const pipeline = await this.#latestPipeline(project, sha, branch);
      if (pipeline === null) return 'unknown';
      return pipeline.status === 'success' ? 'green' : pipeline.status === 'failed' ? 'red' : 'unknown';
    });
  }

  // ---- private ----------------------------------------------------------------------------------

  /** The newest pipeline of a commit, optionally only one that ran for a branch. Null when it has none. */
  async #latestPipeline(
    project: string,
    sha: string,
    ref?: string,
  ): Promise<{ id: number; status: string } | null> {
    const reply = await this.#json(
      'GET',
      `${project}/pipelines?sha=${sha}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}&order_by=id&sort=desc&per_page=1&page=1`,
    );
    if (!reply) return null;
    const first = parse(z.array(GlPipeline).max(PAGE_SIZE), reply.value)[0];
    return first ?? null;
  }

  /** The project in its configured spelling, or null when it is malformed or not on the allow-list. */
  #repo(repo: string): string | null {
    return isRepo(repo) ? (this.#repos.get(repo.toLowerCase()) ?? null) : null;
  }

  #mrPath(repo: string, number: number): { repo: string; path: string } | null {
    const allowed = this.#repo(repo);
    if (!allowed || !isPullNumber(number)) return null;
    return { repo: allowed, path: `/projects/${projectId(allowed)}/merge_requests/${number}` };
  }

  async #files(
    repo: string,
    number: number,
    limit: number,
  ): Promise<{ items: GlDiffFile[]; truncated: boolean } | null> {
    const base = this.#mrPath(repo, number);
    if (!base) return null;
    return this.#pages(`${base.path}/diffs`, '', GlDiffFile, limit);
  }

  /**
   * Every discussion of a merge request, as the notes the port calls conversation comments and the
   * notes it calls review comments. GitLab's own system notes ("merged", "added 2 commits") are not
   * comments and are left out. A reply in a discussion that began on a line is an inline comment too.
   */
  async #discussions(
    repo: string,
    number: number,
  ): Promise<{
    conversation: NoteRow[];
    inline: NoteRow[];
  } | null> {
    const base = this.#mrPath(repo, number);
    if (!base) return null;
    const listed = await this.#pages(`${base.path}/discussions`, '', GlDiscussion, MAX_COMMENTS);
    if (!listed) return null;
    if (listed.truncated) throw unavailable('the merge request has more comments than can be read');
    const conversation: NoteRow[] = [];
    const inline: NoteRow[] = [];
    for (const discussion of listed.items) {
      const position = discussion.notes[0]?.position ?? null;
      for (const note of discussion.notes) {
        if (note.system === true) continue;
        if (position) {
          const path = (note.position ?? position).new_path ?? (note.position ?? position).old_path ?? null;
          const line = (note.position ?? position).new_line ?? null;
          if (path) inline.push({ note, path, line });
          else conversation.push({ note, path: null, line: null });
        } else conversation.push({ note, path: null, line: null });
      }
    }
    // GitLab lists discussions oldest first, and that order is kept.
    return { conversation, inline };
  }

  /** The username this token writes as. Asked once; a failure is not remembered. */
  async #account(): Promise<string> {
    const login = await this.whoAmI();
    if (!login) throw unavailable('GitLab would not say which account this token belongs to');
    return login;
  }

  /**
   * Up to `limit` items of a paged list, or null when the list itself is not found. The page number is
   * counted here. GitLab says whether there is a next page in its headers: an address from a response is
   * never requested, because an address from a response is not somewhere to send a token.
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
        throw unavailable('GitLab lost the list part way through');
      }
      for (const one of parse(z.array(item).max(PAGE_SIZE), reply.value)) {
        if (items.length === limit) return { items, truncated: true };
        items.push(one);
      }
      if (!reply.more) return { items, truncated: false };
      if (Date.now() > deadline) throw unavailable('GitLab took too long to list everything');
    }
    throw unavailable('GitLab kept returning more pages than could be real');
  }

  /** A JSON answer, or null for 404. With `softFail`, a 403 is null too (a read some tokens or plans may not do). */
  async #json(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    softFail = false,
  ): Promise<Reply | null> {
    const response = await this.#once(method, path, JSON_TYPE, body);
    if (response.status === 404 || (softFail && response.status === 403)) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    return this.#reply(response, method);
  }

  /** An answer that is not a 404, read: a failure becomes PortUnavailableError, with no token in it. */
  async #reply(response: Response, method: string): Promise<Reply> {
    if (!response.ok) {
      // Only a refused write explains itself: that text is about what we sent, and is needed to put it right.
      const why =
        method !== 'GET' && (response.status === 400 || response.status === 422)
          ? await explain(response, this.#token)
          : '';
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(`GitLab answered ${response.status}${statusNote(response)}${why}`);
    }
    const { bytes, cut } = await readBounded(response, MAX_JSON_BYTES);
    if (cut) throw unavailable('GitLab answered with more than could be real');
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw unavailable(badBodyCause('GitLab', bytes, response.headers.get('content-type')));
    }
    const next = response.headers.get('x-next-page') ?? '';
    return { value, more: /^\d{1,6}$/.test(next) || /\brel="next"/.test(response.headers.get('link') ?? '') };
  }

  async #send(method: string, path: string, accept: string): Promise<Response> {
    return this.#once(method, path, accept);
  }

  async #once(method: string, path: string, accept: string, body?: unknown): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
        method,
        headers: {
          'PRIVATE-TOKEN': this.#token,
          Accept: accept,
          'User-Agent': 'rangefinder',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The token goes to the configured address and nowhere else. A renamed project therefore fails
        // until the allow-list is corrected, rather than being followed to wherever GitLab points.
        redirect: 'error',
      });
    } catch (error) {
      if (isRefusedRedirect(error)) {
        throw new RedirectRefusedError();
      }
      throw unavailable(`GitLab could not be reached: ${describe(error)}`);
    }
    // In case the fetch we were given does not honour `redirect: 'error'`: still never followed.
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new RedirectRefusedError();
    }
    const retry = rateLimit(response);
    if (retry) throw unavailable(`GitLab is limiting how often this token may ask; ${retry}`);
    return response;
  }
}

interface NoteRow {
  note: z.infer<typeof GlNote>;
  path: string | null;
  line: number | null;
}

/** Usernames ignore letter case. */
const isAccount = (note: z.infer<typeof GlNote>, login: string): boolean =>
  note.author?.username.toLowerCase() === login.toLowerCase();

/** A deleted account has no author; shown as "ghost", as GitLab shows it. */
const author = (user: { username: string } | null | undefined): string => user?.username ?? 'ghost';

function toComment(row: NoteRow, login: string): Comment {
  return {
    id: String(row.note.id),
    author: author(row.note.author),
    body: row.note.body ?? '',
    ...(row.path ? { path: row.path } : {}),
    ...(row.line !== null && row.line >= 1 ? { line: row.line } : {}),
    createdAt: time(row.note.created_at),
    own: isAccount(row.note, login),
  };
}

function jobState(job: z.infer<typeof GlJob>): CheckResult['state'] {
  switch (job.status) {
    case 'success':
    case 'skipped':
      return 'passed';
    case 'failed':
      // A job that is allowed to fail does not fail the pipeline: it is shown as passed.
      return job.allow_failure === true ? 'passed' : 'failed';
    case 'canceled':
    case 'canceling':
      return 'failed';
    default:
      return 'pending';
  }
}

function toPullRequest(repo: string, raw: GlMr): PullRequest {
  const merged = raw.state === 'merged' || Boolean(raw.merged_at);
  const mergeSha = raw.merge_commit_sha ?? raw.squash_commit_sha ?? '';
  return {
    repo,
    number: raw.iid,
    title: raw.title,
    body: raw.description ?? '',
    author: author(raw.author),
    // "locked" is a merge in progress: still open.
    state: merged ? 'merged' : raw.state === 'closed' ? 'closed' : 'open',
    draft: (raw.draft ?? raw.work_in_progress) === true,
    baseRef: raw.target_branch,
    headRef: raw.source_branch,
    headSha: raw.sha ?? '',
    // Shown to people as a link, so only a web address is passed on.
    url: raw.web_url?.startsWith('https://') ? raw.web_url : '',
    updatedAt: time(raw.updated_at),
    ...(merged && raw.merged_at && !Number.isNaN(new Date(raw.merged_at).getTime())
      ? { mergedAt: new Date(raw.merged_at).toISOString() }
      : {}),
    ...(merged && SHA.test(mergeSha) ? { mergeCommitSha: mergeSha } : {}),
  };
}

/** One file of a merge request as a unified diff: GitLab gives the hunks only, so the header is written here. */
function diffBlock(file: GlDiffFile): string {
  const before = file.new_file ? '/dev/null' : `a/${file.old_path}`;
  const after = file.deleted_file ? '/dev/null' : `b/${file.new_path}`;
  const head = `diff --git a/${file.old_path} b/${file.new_path}\n`;
  const hunks = file.diff ?? '';
  if (hunks === '') return head;
  return `${head}--- ${before}\n+++ ${after}\n${hunks.endsWith('\n') ? hunks : `${hunks}\n`}`;
}

/** GitLab gives no counts of added and removed lines in this listing, so they are counted from the hunks. */
function countLines(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const row of diff.split('\n')) {
    if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(row)) inHunk = true;
    else if (!inHunk) continue;
    else if (row.startsWith('+')) additions += 1;
    else if (row.startsWith('-')) deletions += 1;
  }
  return { additions, deletions };
}

function toChangedFile(raw: GlDiffFile): ChangedFile {
  const status: ChangedFile['status'] = raw.new_file
    ? 'added'
    : raw.deleted_file
      ? 'removed'
      : raw.renamed_file
        ? 'renamed'
        : 'modified';
  return {
    path: raw.new_path,
    status,
    ...countLines(raw.diff ?? ''),
    ...(status === 'renamed' && raw.old_path !== raw.new_path ? { previousPath: raw.old_path } : {}),
  };
}
