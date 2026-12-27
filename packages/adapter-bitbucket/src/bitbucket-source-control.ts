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
import type { BitbucketConfig, BitbucketCredentials } from './config.js';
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
 * Every Bitbucket Cloud API shape in this file was written from memory of its REST API 2.0 and has NOT
 * been run against a real Bitbucket. See docs/bitbucket.md.
 */

const PAGE_LEN = 50;
const MAX_PAGES = 60;
/** A pull request with more comments than this is not one we can safely find our own comment in. */
const MAX_COMMENTS = 5000;
const MAX_DIRECTORY_ENTRIES = 1000;
/** The most commits read to compare two refs: the count past MAX_COMPARED_COMMITS is then "at least". */
const MAX_COMPARE_READ = 1000;
const MAX_JSON_BYTES = 16_000_000;
/** A whole paged listing may take this many times the single-request timeout. */
const LIST_BUDGET = 4;
const UNKNOWN_TIME = '1970-01-01T00:00:00.000Z';
const SHA = /^[0-9a-f]{40,64}$/;
/** Bitbucket shows a pull request's commits by a short hash (twelve characters); the port wants the whole one. */
const ANY_HASH = /^[0-9a-f]{7,64}$/;
const MAX_OWNERS_PER_WORKSPACE = 100;
const MAX_SUGGESTED_REPOS = 500;

const User = z
  .object({
    display_name: z.string().nullish(),
    nickname: z.string().nullish(),
    uuid: z.string().nullish(),
  })
  .nullish();
const Hash = z.object({ hash: z.string().nullish() }).nullish();
const BbPr = z.object({
  id: z.number().int().min(1),
  title: z.string(),
  description: z.string().nullish(),
  author: User,
  state: z.string(),
  draft: z.boolean().nullish(),
  source: z.object({ branch: z.object({ name: z.string().min(1) }), commit: Hash }),
  destination: z.object({ branch: z.object({ name: z.string().min(1) }), commit: Hash }),
  links: z.object({ html: z.object({ href: z.string().nullish() }).nullish() }).nullish(),
  updated_on: z.string().nullish(),
  closed_on: z.string().nullish(),
  merge_commit: Hash,
  reviewers: z.array(User).max(200).nullish(),
  participants: z
    .array(
      z.object({
        user: User,
        role: z.string().nullish(),
        approved: z.boolean().nullish(),
        state: z.string().nullish(),
      }),
    )
    .max(500)
    .nullish(),
});
type BbPr = z.infer<typeof BbPr>;
const BbDiffstat = z.object({
  status: z.string(),
  lines_added: z.number().int().min(0).nullish(),
  lines_removed: z.number().int().min(0).nullish(),
  old: z.object({ path: z.string().min(1) }).nullish(),
  new: z.object({ path: z.string().min(1) }).nullish(),
});
type BbDiffstat = z.infer<typeof BbDiffstat>;
const BbComment = z.object({
  id: z.number().int().min(1),
  content: z.object({ raw: z.string().nullish() }).nullish(),
  user: User,
  created_on: z.string().nullish(),
  deleted: z.boolean().nullish(),
  parent: z.object({ id: z.number().int() }).nullish(),
  inline: z
    .object({
      path: z.string().nullish(),
      to: z.number().int().nullish(),
      from: z.number().int().nullish(),
    })
    .nullish(),
});
type BbComment = z.infer<typeof BbComment>;
const BbEntry = z.object({
  path: z.string().min(1),
  type: z.string(),
  attributes: z.array(z.string()).max(20).nullish(),
});
const BbCommit = z.object({
  hash: z.string().regex(SHA),
  message: z.string().nullish(),
  date: z.string().nullish(),
  author: z.object({ raw: z.string().nullish(), user: User }).nullish(),
});
type BbCommit = z.infer<typeof BbCommit>;
const BbStatus = z.object({ key: z.string().nullish(), name: z.string().nullish(), state: z.string() });
const BbRepo = z.object({
  full_name: z.string().nullish(),
  mainbranch: z.object({ name: z.string().nullish() }).nullish(),
});
const BbMember = z.object({ permission: z.string().nullish(), user: User });
const BbCreated = z.object({ id: z.number().int().min(1) });
const BbSelf = z.object({
  nickname: z.string().nullish(),
  display_name: z.string().nullish(),
  uuid: z.string().nullish(),
});
/** One page of any list: the values and, where there is more, the address of the next page. */
const BbPage = z.object({ values: z.array(z.unknown()).max(100), next: z.string().nullish() });

// A Map, not an object: a host that names a kind "constructor" must not get a function back.
const ENTRY_TYPE = new Map<string, DirectoryEntry['type']>([
  ['commit_directory', 'dir'],
  ['commit_file', 'file'],
]);

interface Reply {
  value: unknown;
  /** Bitbucket named a next page. */
  more: boolean;
  next: string | null;
}

export interface BitbucketSourceControlOptions {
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

const seg = (value: string): string => encodeURIComponent(value);
/** A file's path: each part encoded, the slashes kept (Bitbucket's /src takes the path as it is). */
const filePath = (path: string): string => path.split('/').map(seg).join('/');

/** The account's name as Bitbucket shows it: its nickname, else its display name. */
const nameOf = (user: z.infer<typeof User>): string =>
  oneLine(user?.nickname?.trim() || user?.display_name?.trim() || '', 100);

/** A commit author as plain words: Bitbucket's "Name <email>" with the email taken out, never shown. */
function commitAuthor(commit: BbCommit): string {
  const user = commit.author?.user;
  const named = user?.display_name?.trim() || user?.nickname?.trim();
  if (named) return oneLine(named, 100);
  return oneLine((commit.author?.raw ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '), 100);
}

/**
 * Reads pull requests and files from the allow-listed repositories of one Bitbucket Cloud, and leaves
 * comments. It has no code path that approves, merges, declines or pushes.
 */
export class BitbucketSourceControl implements SourceControl {
  readonly #config: BitbucketConfig;
  readonly #fetch: typeof fetch;
  readonly #credentials: BitbucketCredentials;
  readonly #options: BitbucketSourceControlOptions;
  readonly #base: URL;
  /** Lower-cased name to the configured spelling. Bitbucket slugs are lower case; letter case is ignored here. */
  readonly #repos: Map<string, string>;
  #login: string | null;
  #uuid: string | null = null;
  readonly #hashes = new Map<string, string>();

  constructor(
    config: BitbucketConfig,
    credentials: BitbucketCredentials,
    options: BitbucketSourceControlOptions = {},
  ) {
    this.#config = config;
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
    this.#credentials = credentials;
    this.#base = new URL(config.baseUrl);
    this.#repos = new Map(config.repos.map((repo) => [repo.toLowerCase(), repo]));
    this.#login = config.login;
  }

  /** This adapter for one person: their token (as a bearer token) for every request, their name as the account whose comments are replaced. */
  actingAs(person: { token: string; login: string }): SourceControl {
    return new BitbucketSourceControl(
      { ...this.#config, login: person.login },
      { token: person.token },
      this.#options,
    );
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequest | null> {
    const base = this.#prPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    if (!reply) return null;
    return this.#toPullRequest(base.repo, parse(BbPr, reply.value));
  }

  /**
   * The diff of a pull request: the topic branch's changes since it left the destination, as a unified
   * diff from the repository diff endpoint. (The pull request's own /diff answers with a redirect, which
   * is never followed.) Cut at a line end when larger than maxDiffBytes.
   */
  async getDiff(repo: string, number: number): Promise<Diff | null> {
    const base = this.#prPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    if (!reply) return null;
    return this.#diffOf(base.repo, parse(BbPr, reply.value));
  }

  async listChangedFiles(repo: string, number: number): Promise<ChangedFileList | null> {
    const base = this.#prPath(repo, number);
    if (!base) return null;
    const listed = await this.#pages(`${base.path}/diffstat`, '', BbDiffstat, this.#config.maxChangedFiles);
    if (!listed) return null;
    return { files: listed.items.flatMap(toChangedFile), truncated: listed.truncated };
  }

  /**
   * A file's raw text from /src. Bitbucket answers a directory with a JSON listing, which is not a file,
   * and does not say whether a file is a link, so a link is read as the short text it holds.
   */
  async readTextFile(repo: string, path: string, ref: string): Promise<TextFile | null> {
    if (!isSafePath(path)) return null;
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(ref)) return null;
    const response = await this.#once(
      'GET',
      `${repoPath(allowed)}/src/${seg(ref)}/${filePath(path)}`,
      'text/plain, */*',
    );
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(`Bitbucket answered ${response.status}${statusNote(response)}`);
    }
    if ((response.headers.get('content-type') ?? '').toLowerCase().startsWith(JSON_TYPE)) {
      // The listing of a directory.
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const { bytes, cut } = await readBounded(response, this.#config.maxFileBytes);
    // A cut may fall inside a character, so up to three more bytes are dropped to end on a whole one.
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

  async listDirectory(repo: string, path: string, ref: string): Promise<DirectoryEntry[] | null> {
    if (path !== '' && !isSafePath(path)) return null;
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(ref)) return null;
    const listed = await this.#pages(
      `${repoPath(allowed)}/src/${seg(ref)}/${path === '' ? '' : `${filePath(path)}/`}`,
      '',
      BbEntry,
      MAX_DIRECTORY_ENTRIES,
    );
    if (!listed) return null;
    // Git holds no empty directories: nothing under a path that is not the root means it is not there.
    if (path !== '' && listed.items.length === 0) return null;
    return listed.items
      .flatMap((entry): DirectoryEntry[] => {
        const name = entry.path.split('/').pop() ?? '';
        const type = ENTRY_TYPE.get(entry.type);
        if (name === '' || !type) return [];
        if (type === 'file' && entry.attributes?.includes('link')) return [{ name, type: 'symlink' }];
        if (type === 'file' && entry.attributes?.includes('subrepository'))
          return [{ name, type: 'submodule' }];
        return [{ name, type }];
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /**
   * Looks through the repository's most recently updated pull requests in every state, so that the
   * one shared rule decides what "mentions" means. Only those that mention a key have their head commit
   * written out in full.
   */
  async findPullRequests(repo: string, query: PullRequestQuery): Promise<PullRequestMatchList | null> {
    const { mentions } = PullRequestQuerySchema.parse(query);
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    if (!mentions.some(isTicketKey)) return { matches: [], truncated: false };
    const listed = await this.#pages(
      `${repoPath(allowed)}/pullrequests`,
      'state=OPEN&state=MERGED&state=DECLINED&state=SUPERSEDED&sort=-updated_on',
      BbPr,
      this.#config.maxPullRequestsScanned,
    );
    if (!listed) return null;
    const matches: PullRequestMatch[] = [];
    const seen = new Set<number>();
    for (const raw of listed.items) {
      // A pull request updated while we page can turn up twice.
      if (seen.has(raw.id)) continue;
      seen.add(raw.id);
      const found = pullRequestMentions(
        {
          title: raw.title,
          headRef: raw.source.branch.name,
          body: raw.description ?? '',
        },
        mentions,
      );
      if (found.length === 0) continue;
      const pullRequest = await this.#toPullRequest(allowed, raw);
      if (pullRequest) matches.push({ pullRequest, mentions: found });
    }
    matches.sort((a, b) => a.pullRequest.number - b.pullRequest.number);
    return { matches, truncated: listed.truncated };
  }

  /** The first page of the repository's open pull requests, and no further page: one request. */
  async checkRepo(repo: string): Promise<RepoCheck | null> {
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    const reply = await this.#json('GET', `${repoPath(allowed)}/pullrequests?state=OPEN&pagelen=${PAGE_LEN}`);
    if (!reply) return null;
    const page = parse(BbPage, reply.value);
    return { repo: allowed, openPullRequests: page.values.length, more: reply.more };
  }

  /**
   * What the credential may do, from the scopes Bitbucket lists in a header of its answer (X-OAuth-Scopes).
   * Written from memory, unverified: where the header is missing, commenting is "unknown", not guessed.
   */
  async probe(): Promise<ProbeFinding[]> {
    const repo = this.#config.repos[0];
    if (!repo) return [];
    const allowed = this.#repo(repo);
    if (!allowed) return [];
    const response = await this.#once('GET', `${repoPath(allowed)}`, JSON_TYPE);
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404) {
      return [
        {
          feature: 'Read pull requests',
          verdict: 'denied',
          needed: true,
          words:
            'Bitbucket says the first repository in sourceControl.repos is not there, or this credential cannot see it.',
          fix: 'Check the spelling in sourceControl.repos, and that the credential has read access to it.',
        },
      ];
    }
    if (!response.ok) throw unavailable(`Bitbucket answered ${response.status}${statusNote(response)}`);
    const header = response.headers.get('x-oauth-scopes');
    const tokenEnv = this.#config.tokenEnv;
    const read: ProbeFinding = {
      feature: 'Read pull requests',
      verdict: 'allowed',
      needed: true,
      words: 'the repository can be read.',
    };
    if (header === null) {
      return [
        read,
        {
          feature: 'Comment on pull requests',
          verdict: 'unknown',
          needed: true,
          words:
            'Bitbucket does not say which scopes this credential has, so commenting is only found out when a review is first published.',
          fix: `If publishing fails, give the credential in ${tokenEnv} write access to pull requests ("pullrequest:write").`,
        },
      ];
    }
    const scopes = header.split(',').map((one) => one.trim());
    return [
      read,
      scopes.includes('pullrequest:write')
        ? {
            feature: 'Comment on pull requests',
            verdict: 'allowed',
            needed: true,
            words: 'the credential has "pullrequest:write".',
          }
        : {
            feature: 'Comment on pull requests',
            verdict: 'denied',
            needed: true,
            words: 'the credential can read but does not have "pullrequest:write".',
            fix: `Give the credential in ${tokenEnv} the "pullrequest:write" scope.`,
          },
    ];
  }

  async whoAmI(): Promise<string | null> {
    if (this.#login) return this.#login;
    // A repository or workspace access token may not be allowed to say who it is (403, or 401): then nobody is named.
    const reply = await this.#json('GET', '/user', undefined, true);
    if (!reply) return null;
    const self = parse(BbSelf, reply.value);
    const name = oneLine(self.nickname?.trim() || self.display_name?.trim() || '', 100);
    if (name === '') return null;
    this.#login = name;
    this.#uuid = self.uuid ?? null;
    return name;
  }

  /** Inline comments: those on a line of the diff, and the replies under them. */
  async listReviewComments(repo: string, number: number): Promise<Comment[] | null> {
    const found = await this.#comments(repo, number);
    if (!found) return null;
    const login = await this.#account();
    return found.inline.map((one) => this.#toComment(one, login));
  }

  /** Comments in the pull request's conversation: those that are not on a line. */
  async listIssueComments(repo: string, number: number): Promise<Comment[] | null> {
    const found = await this.#comments(repo, number);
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
    const found = await this.#comments(repo, number);
    if (!found) return null;
    const login = await this.#account();
    const body = summaryCommentBody(parsed);
    // Both conditions, always: the marker alone is text anybody can type.
    const existing = found.conversation.find(
      (one) => this.#isOwn(one.comment, login) && hasMarker(one.comment.content?.raw ?? '', parsed.marker),
    );
    if (existing) {
      const reply = await this.#json('PUT', `${base.path}/comments/${existing.comment.id}`, {
        content: { raw: body },
      });
      if (!reply) throw unavailable('Bitbucket no longer has the comment that was to be replaced');
      return { id: String(existing.comment.id), created: false };
    }
    const reply = await this.#json('POST', `${base.path}/comments`, { content: { raw: body } });
    if (!reply) return null;
    return { id: String(parse(BbCreated, reply.value).id), created: true };
  }

  /**
   * Bitbucket has no review that is submitted as one thing, so each comment is its own inline comment
   * on its line, and the id of the first is given as the review's. A comment Bitbucket says it cannot
   * place (400) is skipped as not in the diff. Nothing is approved: there is no call to approve here.
   */
  async publishReview(repo: string, number: number, input: ReviewInput): Promise<ReviewResult | null> {
    const parsed = ReviewInputSchema.parse(input);
    const base = this.#prPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    if (!reply) return null;
    const pr = parse(BbPr, reply.value);
    const skipped: SkippedComment[] = [];
    const skip = (c: { path: string; line: number }, reason: SkippedComment['reason']) =>
      skipped.push({ path: c.path, line: c.line, reason });

    // Comments written against an older commit would land on the wrong lines of the new one.
    const head = await this.#fullHash(base.repo, pr.source.commit?.hash);
    if (head !== parsed.headSha) {
      for (const c of parsed.comments) skip(c, 'stale_head');
      return { reviewId: null, posted: 0, skipped };
    }
    if (parsed.comments.length === 0) return { reviewId: null, posted: 0, skipped };

    const diff = await this.#diffOf(base.repo, pr);
    const earlier = await this.#comments(repo, number);
    if (!diff || !earlier) return null;
    const login = await this.#account();
    const lines = new Map([...splitDiff(diff.text)].map(([path, patch]) => [path, commentableLines(patch)]));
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
            o.path === c.path &&
            o.line === c.line &&
            isSameInlineComment(o.comment.content?.raw ?? '', c.body),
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
      const response = await this.#once('POST', `${base.path}/comments`, JSON_TYPE, {
        content: { raw: c.body },
        inline: { path: c.path, to: c.line },
      });
      // Bitbucket says 400 for a position it cannot place: that comment is skipped, the others go on.
      if (response.status === 400) {
        await response.body?.cancel().catch(() => undefined);
        skipped.push({ path: c.path, line: c.line, reason: 'not_in_diff' });
        continue;
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        if (posted === 0) return null;
        throw unavailable('Bitbucket lost the pull request part way through the review');
      }
      const made = await this.#reply(response, 'POST');
      first ??= String(parse(BbCreated, made.value).id);
      posted += 1;
    }
    return { reviewId: first, posted, skipped };
  }

  /**
   * GET .../commits?include=head&exclude=base: the commits in head that are not in base, newest first,
   * read at most MAX_COMPARE_READ deep. Bitbucket gives no total, so `total` is how many were read.
   */
  async compareRefs(repo: string, base: string, head: string): Promise<CommitComparison | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(base) || !isRef(head)) return null;
    const listed = await this.#pages(
      `${repoPath(allowed)}/commits`,
      `include=${seg(head)}&exclude=${seg(base)}`,
      BbCommit,
      MAX_COMPARE_READ,
    );
    if (!listed) return null;
    // Oldest first, as the port says; the commit dates decide, and equal dates keep the order they came in.
    const ordered = listed.items
      .map((commit, index) => ({ commit, index, at: Date.parse(commit.date ?? '') }))
      .sort((a, b) =>
        Number.isFinite(a.at) && Number.isFinite(b.at) && a.at !== b.at ? a.at - b.at : b.index - a.index,
      )
      .map((one) => one.commit);
    const total = ordered.length;
    return {
      commits: ordered.slice(0, MAX_COMPARED_COMMITS).map((commit) => ({
        sha: commit.hash,
        title: oneLine(commit.message ?? '', MAX_COMMIT_TITLE),
        author: commitAuthor(commit),
      })),
      total,
      truncated: total > MAX_COMPARED_COMMITS || listed.truncated,
    };
  }

  /** The commit `base` and `head` both grew from (GET .../merge-base/base..head). Null when Bitbucket names none. */
  async mergeBase(repo: string, base: string, head: string): Promise<string | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(base) || !isRef(head)) return null;
    const reply = await this.#json('GET', `${repoPath(allowed)}/merge-base/${seg(base)}..${seg(head)}`);
    if (!reply) return null;
    const hash = (reply.value as { hash?: unknown } | null)?.hash;
    return typeof hash === 'string' && SHA.test(hash) ? hash : null;
  }

  /**
   * Who changed these paths lately: one request for each path, of at most MAX_AUTHOR_PATHS. Names are
   * counted and no login is given. An author that is a bot is left out; an email address is never kept.
   */
  async recentAuthors(repo: string, paths: readonly string[]): Promise<RecentAuthors | null> {
    const allowed = this.#repo(repo);
    if (!allowed) return null;
    const read = new Map<string, Array<{ id: string; name: string }>>();
    let more = false;
    for (const path of paths.filter(isSafePath).slice(0, MAX_AUTHOR_PATHS)) {
      const reply = await this.#json(
        'GET',
        `${repoPath(allowed)}/commits?path=${seg(path)}&pagelen=${MAX_AUTHOR_COMMITS + 1}`,
      );
      if (!reply) return null;
      const commits = parse(BbPage, reply.value).values.flatMap((one) => {
        const parsed = BbCommit.safeParse(one);
        return parsed.success ? [parsed.data] : [];
      });
      if (commits.length > MAX_AUTHOR_COMMITS) more = true;
      read.set(
        path,
        commits.flatMap((commit) => {
          const name = commitAuthor(commit);
          if (name === '' || /(?:\[bot\]|_bot)$/i.test(name)) return [];
          return [{ id: commit.hash, name }];
        }),
      );
    }
    return countAuthors(paths, (path) => read.get(path) ?? [], more);
  }

  /** Who was asked to review a pull request, and who has approved it or asked for changes: one read. */
  async listReviewers(repo: string, number: number): Promise<string[] | null> {
    const base = this.#prPath(repo, number);
    if (!base) return null;
    const reply = await this.#json('GET', base.path);
    if (!reply) return null;
    const pr = parse(BbPr, reply.value);
    const names = [
      ...(pr.reviewers ?? []).map(nameOf),
      ...(pr.participants ?? [])
        .filter(
          (one) => one.approved === true || one.state === 'approved' || one.state === 'changes_requested',
        )
        .map((one) => nameOf(one.user)),
    ].filter((name) => name !== '');
    return [...new Set(names)].slice(0, MAX_REVIEWERS);
  }

  /**
   * How each check of one commit went: its build statuses, by name. Reads only. Null when the
   * repository or the commit is not there.
   */
  async listChecks(repo: string, sha: string): Promise<CheckList | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !SHA.test(sha)) return null;
    if (!(await this.#json('GET', `${repoPath(allowed)}/commit/${sha}`))) return null;
    const listed = await this.#pages(`${repoPath(allowed)}/commit/${sha}/statuses`, '', BbStatus, MAX_CHECKS);
    if (!listed) return { checks: [], truncated: false };
    const checks: CheckResult[] = listed.items.map((one, at) => ({
      name: oneLine(one.name ?? one.key ?? `status ${at + 1}`, 100),
      state: statusState(one.state),
    }));
    return { checks, truncated: listed.truncated };
  }

  /** The repositories the config file allows: nothing is asked of Bitbucket. */
  listRepos(): string[] {
    return [...this.#config.repos];
  }

  /** The main branch of each repository the file lists (GET /repositories/:workspace/:repo); one that cannot be read is left out. */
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
      const branch = BbRepo.safeParse(reply.value).data?.mainbranch?.name;
      if (typeof branch === 'string' && isRef(branch)) found.push({ repo, branch });
    }
    return found;
  }

  /**
   * The repositories the credential can see in the workspaces the config names, and no others: what an
   * admin may choose from (GET /repositories/:workspace). Bitbucket Cloud has no archiving, so nothing
   * is left out for that.
   */
  async suggestRepos(): Promise<RepoSuggestionList> {
    const found = new Map<string, string>();
    let cut = false;
    for (const [lower, workspace] of this.#namespaces()) {
      const listed = await this.#pages(
        `/repositories/${seg(workspace)}`,
        '',
        z.unknown(),
        MAX_SUGGESTED_REPOS,
      );
      if (!listed) continue;
      if (listed.truncated) cut = true;
      for (const one of listed.items) {
        const path = BbRepo.safeParse(one).data?.full_name;
        if (typeof path !== 'string') continue;
        const parsed = RepoSchema.safeParse(path);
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
    return { repos: repos.slice(0, MAX_SUGGESTED_REPOS), cut: cut || repos.length > MAX_SUGGESTED_REPOS };
  }

  /**
   * The administrators of each workspace the config names (GET /workspaces/:workspace/permissions,
   * those whose permission is "owner"), by nickname and display name, at most 100 each. No email
   * address is asked for. A workspace that cannot be read (it takes an admin to read this) is left out.
   */
  async orgOwners(): Promise<OwnerGroup[]> {
    const found: OwnerGroup[] = [];
    for (const workspace of this.#namespaces().values()) {
      let listed: { items: unknown[] } | null;
      try {
        listed = await this.#pages(
          `/workspaces/${seg(workspace)}/permissions`,
          `q=${seg('permission="owner"')}`,
          z.unknown(),
          500,
        );
      } catch {
        continue;
      }
      if (!listed) continue;
      const people: NonNullable<OwnerGroup['people']> = [];
      for (const one of listed.items) {
        const member = BbMember.safeParse(one).data;
        const login = nameOf(member?.user);
        if (member?.permission !== 'owner' || login === '' || /(?:_bot|\[bot\])$/i.test(login)) continue;
        people.push({ login, name: oneLine(member.user?.display_name ?? '', 100), role: 'administrator' });
      }
      const kept = people.slice(0, MAX_OWNERS_PER_WORKSPACE);
      found.push({
        org: workspace,
        logins: kept.map((one) => one.login),
        people: kept,
        what: 'workspace administrators',
      });
    }
    return found;
  }

  /**
   * How each repository the config lists stands (GET /repositories/:workspace/:repo): moved or renamed,
   * where Bitbucket answers with a redirect (never followed) or with another name; or not found, which
   * Bitbucket says alike of a deleted repository and one the credential cannot see. Also its main branch.
   * Bitbucket Cloud has no archived state, so none is reported.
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
      const row = BbRepo.safeParse(reply.value).data;
      const branch = row?.mainbranch?.name;
      const defaultBranch = typeof branch === 'string' && isRef(branch) ? { defaultBranch: branch } : {};
      const now = row?.full_name;
      if (typeof now === 'string' && now.toLowerCase() !== repo.toLowerCase()) {
        found.push({ repo, state: 'moved', ...(isRepo(now) ? { movedTo: now } : {}), ...defaultBranch });
      } else found.push({ repo, state: 'ok', ...defaultBranch });
    }
    return found;
  }

  /** The workspaces of the listed repositories, by lower-cased name, in the configured spelling. */
  #namespaces(): Map<string, string> {
    const found = new Map<string, string>();
    for (const repo of this.#config.repos) {
      const namespace = repo.split('/')[0] ?? '';
      if (namespace && !found.has(namespace.toLowerCase())) found.set(namespace.toLowerCase(), namespace);
    }
    return found;
  }

  /**
   * The state of a branch's latest build, from the build statuses of its newest commits (at most
   * MAX_MAIN_LINE_COMMITS): one list of commits, then one request for each commit asked. Any failed or
   * stopped status makes a commit red; all successful makes it green; anything else is not known.
   */
  async mainLineBuild(repo: string, branch: string): Promise<MainLineBuild | null> {
    const allowed = this.#repo(repo);
    if (!allowed || !isRef(branch)) return null;
    const project = repoPath(allowed);
    const listed = await this.#json(
      'GET',
      `${project}/commits/${seg(branch)}?pagelen=${MAX_MAIN_LINE_COMMITS}`,
    );
    if (!listed) return null;
    const commits = parse(BbPage, listed.value).values.flatMap((one) => {
      const parsed = BbCommit.safeParse(one);
      if (!parsed.success) return [];
      const at = Date.parse(parsed.data.date ?? '');
      return Number.isFinite(at)
        ? [
            {
              sha: parsed.data.hash,
              title: oneLine(parsed.data.message ?? '', MAX_COMMIT_TITLE),
              at: new Date(at).toISOString(),
            },
          ]
        : [];
    });
    return readMainLineBuild(commits, async (sha) => {
      const reply = await this.#json('GET', `${project}/commit/${sha}/statuses?pagelen=${PAGE_LEN}`);
      if (!reply) return 'unknown';
      const states = parse(BbPage, reply.value).values.flatMap((one) => {
        const parsed = BbStatus.safeParse(one);
        return parsed.success ? [statusState(parsed.data.state)] : [];
      });
      if (states.includes('failed')) return 'red';
      return states.length > 0 && states.every((state) => state === 'passed') ? 'green' : 'unknown';
    });
  }

  // ---- private ----------------------------------------------------------------------------------

  /** The repository in its configured spelling, or null when it is malformed or not on the allow-list. */
  #repo(repo: string): string | null {
    return isRepo(repo) ? (this.#repos.get(repo.toLowerCase()) ?? null) : null;
  }

  #prPath(repo: string, number: number): { repo: string; path: string } | null {
    const allowed = this.#repo(repo);
    if (!allowed || !isPullNumber(number)) return null;
    return { repo: allowed, path: `${repoPath(allowed)}/pullrequests/${number}` };
  }

  /** The whole commit id for a hash Bitbucket may have shortened. Null when it cannot be made whole. */
  async #fullHash(repo: string, hash: string | null | undefined): Promise<string | null> {
    if (typeof hash !== 'string' || !ANY_HASH.test(hash)) return null;
    if (SHA.test(hash)) return hash;
    const held = this.#hashes.get(`${repo}\n${hash}`);
    if (held) return held;
    const reply = await this.#json('GET', `${repoPath(repo)}/commit/${hash}`);
    const full = (reply?.value as { hash?: unknown } | null | undefined)?.hash;
    if (typeof full !== 'string' || !SHA.test(full) || !full.startsWith(hash)) return null;
    this.#hashes.set(`${repo}\n${hash}`, full);
    return full;
  }

  /** A pull request as the port has it; null when its head commit cannot be named in full. */
  async #toPullRequest(repo: string, raw: BbPr): Promise<PullRequest | null> {
    const head = await this.#fullHash(repo, raw.source.commit?.hash);
    if (!head) return null;
    const merged = raw.state === 'MERGED';
    const mergeSha = merged ? await this.#fullHash(repo, raw.merge_commit?.hash).catch(() => null) : null;
    const url = raw.links?.html?.href ?? '';
    return {
      repo,
      number: raw.id,
      title: raw.title,
      body: raw.description ?? '',
      author: nameOf(raw.author) || 'ghost',
      // DECLINED and SUPERSEDED are both closed without a merge.
      state: merged ? 'merged' : raw.state === 'OPEN' ? 'open' : 'closed',
      draft: raw.draft === true,
      baseRef: raw.destination.branch.name,
      headRef: raw.source.branch.name,
      headSha: head,
      // Shown to people as a link, so only a web address is passed on.
      url: url.startsWith('https://') ? url : '',
      updatedAt: time(raw.updated_on),
      ...(merged && raw.closed_on && !Number.isNaN(new Date(raw.closed_on).getTime())
        ? { mergedAt: new Date(raw.closed_on).toISOString() }
        : {}),
      ...(mergeSha ? { mergeCommitSha: mergeSha } : {}),
    };
  }

  async #diffOf(repo: string, pr: BbPr): Promise<Diff | null> {
    const from = pr.source.commit?.hash;
    const to = pr.destination.commit?.hash;
    if (typeof from !== 'string' || typeof to !== 'string' || !ANY_HASH.test(from) || !ANY_HASH.test(to)) {
      throw unavailable('Bitbucket did not say which commits this pull request compares');
    }
    const response = await this.#once(
      'GET',
      `${repoPath(repo)}/diff/${from}..${to}?topic=true`,
      'text/plain, */*',
    );
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(`Bitbucket answered ${response.status}${statusNote(response)}`);
    }
    const max = this.#config.maxDiffBytes;
    const { bytes, cut } = await readBounded(response, max);
    let text = bytes.toString('utf8');
    if (cut) {
      // Cut at a line end, so a half line (or half a character) is never passed off as part of the diff.
      text = text.slice(0, text.lastIndexOf('\n') + 1);
    }
    return { text, truncated: cut };
  }

  /**
   * Every comment of a pull request, as those the port calls conversation comments and those it calls
   * review comments. A reply under an inline comment is an inline comment too. A deleted comment is left out.
   */
  async #comments(
    repo: string,
    number: number,
  ): Promise<{ conversation: CommentRow[]; inline: CommentRow[] } | null> {
    const base = this.#prPath(repo, number);
    if (!base) return null;
    const listed = await this.#pages(`${base.path}/comments`, '', BbComment, MAX_COMMENTS);
    if (!listed) return null;
    if (listed.truncated) throw unavailable('the pull request has more comments than can be read');
    const placed = new Map<number, { path: string; line: number | null }>();
    const conversation: CommentRow[] = [];
    const inline: CommentRow[] = [];
    for (const comment of listed.items) {
      if (comment.deleted === true) continue;
      const own = comment.inline?.path
        ? { path: comment.inline.path, line: comment.inline.to ?? null }
        : null;
      const parent = comment.parent ? placed.get(comment.parent.id) : undefined;
      const where = own ?? parent ?? null;
      if (where) {
        placed.set(comment.id, where);
        inline.push({ comment, path: where.path, line: where.line });
      } else conversation.push({ comment, path: null, line: null });
    }
    // Bitbucket lists comments oldest first, and that order is kept.
    return { conversation, inline };
  }

  /** The name this credential writes as. Asked once; a failure is not remembered. */
  async #account(): Promise<string> {
    const login = await this.whoAmI();
    if (!login) {
      throw unavailable(
        'Bitbucket would not say which account this credential belongs to (set sourceControl.login)',
      );
    }
    return login;
  }

  #isOwn(comment: BbComment, login: string): boolean {
    if (this.#uuid && comment.user?.uuid) return comment.user.uuid === this.#uuid;
    return nameOf(comment.user).toLowerCase() === login.toLowerCase();
  }

  #toComment(row: CommentRow, login: string): Comment {
    return {
      id: String(row.comment.id),
      author: nameOf(row.comment.user) || 'ghost',
      body: row.comment.content?.raw ?? '',
      ...(row.path ? { path: row.path } : {}),
      ...(row.line !== null && row.line >= 1 ? { line: row.line } : {}),
      createdAt: time(row.comment.created_on),
      own: this.#isOwn(row.comment, login),
    };
  }

  /**
   * Up to `limit` items of a paged list, or null when the list itself is not found. Bitbucket names the
   * next page by an address; that address is requested only when it is on the configured API address
   * (the same origin and path), so a credential is never sent anywhere else.
   */
  async #pages<T>(
    path: string,
    query: string,
    item: z.ZodType<T>,
    limit: number,
  ): Promise<{ items: T[]; truncated: boolean } | null> {
    const deadline = Date.now() + this.#config.timeoutMs * LIST_BUDGET;
    const items: T[] = [];
    let target = `${path}?${query ? `${query}&` : ''}pagelen=${PAGE_LEN}`;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const reply = await this.#json('GET', target);
      if (!reply) {
        if (page === 1) return null;
        throw unavailable('Bitbucket lost the list part way through');
      }
      for (const one of parse(z.array(item).max(100), parse(BbPage, reply.value).values)) {
        if (items.length === limit) return { items, truncated: true };
        items.push(one);
      }
      if (reply.next === null) return { items, truncated: false };
      if (Date.now() > deadline) throw unavailable('Bitbucket took too long to list everything');
      target = this.#sameApi(reply.next);
    }
    throw unavailable('Bitbucket kept returning more pages than could be real');
  }

  /** The next page's address, only if it is on the configured API address; anything else is never requested. */
  #sameApi(next: string): string {
    let url: URL;
    try {
      url = new URL(next);
    } catch {
      throw unavailable('Bitbucket named a next page that is not an address');
    }
    if (
      url.origin !== this.#base.origin ||
      url.username ||
      url.password ||
      !url.pathname.startsWith(`${this.#base.pathname}/`)
    ) {
      throw unavailable('Bitbucket named a next page somewhere else, which is never requested');
    }
    return url.href;
  }

  /** A JSON answer, or null for 404. With `softFail`, a 401 or 403 is null too (a read some credentials may not do). */
  async #json(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    softFail = false,
  ): Promise<Reply | null> {
    const response = await this.#once(method, path, JSON_TYPE, body);
    if (response.status === 404 || (softFail && (response.status === 403 || response.status === 401))) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    return this.#reply(response, method);
  }

  /** An answer that is not a 404, read: a failure becomes PortUnavailableError, with no secret in it. */
  async #reply(response: Response, method: string): Promise<Reply> {
    if (!response.ok) {
      // Only a refused write explains itself: that text is about what we sent, and is needed to put it right.
      const why =
        method !== 'GET' && (response.status === 400 || response.status === 422)
          ? await explain(response, this.#secrets())
          : '';
      await response.body?.cancel().catch(() => undefined);
      throw unavailable(`Bitbucket answered ${response.status}${statusNote(response)}${why}`);
    }
    const { bytes, cut } = await readBounded(response, MAX_JSON_BYTES);
    if (cut) throw unavailable('Bitbucket answered with more than could be real');
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw unavailable(badBodyCause('Bitbucket', bytes, response.headers.get('content-type')));
    }
    const named = (value as { next?: unknown } | null)?.next;
    const next = typeof named === 'string' && named !== '' ? named : null;
    return { value, more: next !== null, next };
  }

  #secrets(): string[] {
    const { token, username } = this.#credentials;
    return [token, ...(username ? [Buffer.from(`${username}:${token}`).toString('base64')] : [])];
  }

  #authorization(): string {
    const { token, username } = this.#credentials;
    return username ? `Basic ${Buffer.from(`${username}:${token}`).toString('base64')}` : `Bearer ${token}`;
  }

  async #once(method: string, target: string, accept: string, body?: unknown): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetch(
        target.startsWith('https://') ? target : `${this.#config.baseUrl}${target}`,
        {
          method,
          headers: {
            Authorization: this.#authorization(),
            Accept: accept,
            'User-Agent': 'rangefinder',
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(this.#config.timeoutMs),
          // The credential goes to the configured address and nowhere else. A renamed repository therefore
          // fails until the allow-list is corrected, rather than being followed to wherever Bitbucket points.
          redirect: 'error',
        },
      );
    } catch (error) {
      if (isRefusedRedirect(error)) throw new RedirectRefusedError();
      throw unavailable(`Bitbucket could not be reached: ${describe(error)}`);
    }
    // In case the fetch we were given does not honour `redirect: 'error'`: still never followed.
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new RedirectRefusedError();
    }
    const retry = rateLimit(response);
    if (retry) throw unavailable(`Bitbucket is limiting how often this credential may ask; ${retry}`);
    return response;
  }
}

interface CommentRow {
  comment: BbComment;
  path: string | null;
  line: number | null;
}

/** A repository's path in the API: the workspace and the slug, each one URL segment. */
const repoPath = (repo: string): string => `/repositories/${repo.split('/').map(seg).join('/')}`;

function statusState(state: string): CheckResult['state'] {
  switch (state) {
    case 'SUCCESSFUL':
      return 'passed';
    case 'FAILED':
    case 'STOPPED':
      return 'failed';
    default:
      return 'pending';
  }
}

function toChangedFile(stat: BbDiffstat): ChangedFile[] {
  const path = stat.new?.path ?? stat.old?.path;
  if (!path) return [];
  const status: ChangedFile['status'] =
    stat.status === 'added'
      ? 'added'
      : stat.status === 'removed'
        ? 'removed'
        : stat.status === 'renamed'
          ? 'renamed'
          : 'modified';
  return [
    {
      path,
      status,
      additions: stat.lines_added ?? 0,
      deletions: stat.lines_removed ?? 0,
      ...(status === 'renamed' && stat.old?.path && stat.old.path !== path
        ? { previousPath: stat.old.path }
        : {}),
    },
  ];
}

/** One file's patch for each path in a unified diff (by its "+++ b/path" line), so lines can be checked. */
function splitDiff(text: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const block of text.split(/^diff --git /m)) {
    const path = block.match(/^\+\+\+ b\/(.+)$/m)?.[1];
    if (path) files.set(path, block);
  }
  return files;
}
