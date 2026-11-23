import {
  type ChangedFile,
  type ChangedFileList,
  type Comment,
  commentableLines,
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
  MAX_REVIEW_COMMENTS,
  PortUnavailableError,
  type PullRequest,
  type PullRequestMatch,
  type PullRequestMatchList,
  type PullRequestQuery,
  PullRequestQuerySchema,
  pullRequestMentions,
  type RepoCheck,
  type ReviewInput,
  ReviewInputSchema,
  type ReviewResult,
  reviewBody,
  type SkippedComment,
  type SourceControl,
  type SummaryCommentInput,
  SummaryCommentInputSchema,
  type SummaryCommentResult,
  summaryCommentBody,
  type TextFile,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import type { GitHubConfig, GitHubCredentials } from './config.js';

const PAGE_SIZE = 100;
/** GitHub's own ceilings (3000 files, 3000 scanned pull requests) fit in 30 pages; twice that is not a real list. */
const MAX_PAGES = 60;
/** A pull request with more comments than this is not one we can safely find our own comment in. */
const MAX_COMMENTS = 5000;
const MAX_DIRECTORY_ENTRIES = 1000;
/** A page of a hundred pull requests with long descriptions is several megabytes; nothing real is larger than this. */
const MAX_JSON_BYTES = 16_000_000;
/** A whole paged listing may take this many times the single-request timeout. */
const LIST_BUDGET = 4;
const MAX_EXPLANATION = 200;
const UNKNOWN_TIME = '1970-01-01T00:00:00.000Z';
const JSON_TYPE = 'application/vnd.github+json';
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
  html_url: z.string().nullish(),
  updated_at: z.string().nullish(),
  base: z.object({ ref: z.string().min(1) }),
  head: z.object({ ref: z.string().min(1), sha: z.string().regex(/^[0-9a-f]{40,64}$/) }),
});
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
}

/**
 * Reads pull requests and files from the allow-listed repositories of one GitHub, and leaves comments.
 * It has no code path that approves, requests changes, merges, closes or pushes.
 */
export class GitHubSourceControl implements SourceControl {
  readonly #config: GitHubConfig;
  readonly #fetch: typeof fetch;
  readonly #token: string;
  /** Lower-cased name to the configured spelling. GitHub ignores letter case in repo names, so we do too. */
  readonly #repos: Map<string, string>;
  #login: string | null;

  constructor(
    config: GitHubConfig,
    credentials: GitHubCredentials,
    options: GitHubSourceControlOptions = {},
  ) {
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#token = credentials.token;
    this.#repos = new Map(config.repos.map((repo) => [repo.toLowerCase(), repo]));
    this.#login = config.login;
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
    if (!response.ok) throw unavailable(`GitHub answered ${response.status}`);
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

  async whoAmI(): Promise<string | null> {
    if (this.#login) return this.#login;
    const reply = await this.#json('GET', '/user');
    // An app installation token belongs to no user, and GitHub says so with "not found".
    if (!reply) return null;
    this.#login = parse(GhUser, reply.value).login;
    return this.#login;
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

  /** The repo in its configured spelling, or null when it is malformed or not on the allow-list. */
  #repo(repo: string): string | null {
    return isRepo(repo) ? (this.#repos.get(repo.toLowerCase()) ?? null) : null;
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
  async #json(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<Reply | null> {
    const response = await this.#send(method, path, JSON_TYPE, body);
    if (response.status === 404) return null;
    if (!response.ok) {
      // Only a refused write explains itself: that text is about what we sent, and is needed to put it right.
      const why = response.status === 422 ? await explain(response, this.#token) : '';
      throw unavailable(`GitHub answered ${response.status}${why}`);
    }
    const { bytes, cut } = await readBounded(response, MAX_JSON_BYTES);
    if (cut) throw unavailable('GitHub answered with more than could be real');
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw unavailable('GitHub answered with something that is not JSON');
    }
    return { value, more: /\brel="next"/.test(response.headers.get('link') ?? '') };
  }

  async #send(method: string, path: string, accept: string, body?: unknown): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.apiUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.#token}`,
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

const unavailable = (cause: string): PortUnavailableError =>
  new PortUnavailableError('source-control', new Error(cause));

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw unavailable('GitHub answered in a shape this adapter does not understand');
  return result.data;
}

/**
 * When GitHub says to come back, or null when this is not rate limiting. Both the primary limit
 * (remaining 0, with a reset time) and the secondary one (retry-after) arrive as 403 or 429.
 */
function rateLimit(response: Response): string | null {
  if (response.status !== 403 && response.status !== 429) return null;
  const retryAfter = response.headers.get('retry-after') ?? '';
  if (/^\d{1,6}$/.test(retryAfter)) return `retry in ${Number(retryAfter)} seconds`;
  const reset = response.headers.get('x-ratelimit-reset') ?? '';
  if (response.headers.get('x-ratelimit-remaining') === '0' && /^\d{9,11}$/.test(reset)) {
    return `retry after ${new Date(Number(reset) * 1000).toISOString()}`;
  }
  return response.status === 429 ? 'retry later' : null;
}

/** As much of the body as allowed, and whether there was more. Stops reading as soon as the limit is passed. */
async function readBounded(response: Response, max: number): Promise<{ bytes: Buffer; cut: boolean }> {
  if (!response.body) return { bytes: Buffer.alloc(0), cut: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { bytes: Buffer.concat(chunks), cut: false };
      if (total + value.byteLength > max) {
        chunks.push(value.subarray(0, max - total));
        await reader.cancel().catch(() => undefined);
        return { bytes: Buffer.concat(chunks), cut: true };
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch (error) {
    throw unavailable(`GitHub could not be reached: ${describe(error)}`);
  }
}

/** GitHub's own words for why it refused. Should it ever repeat the token back, the token is taken out. */
async function explain(response: Response, token: string): Promise<string> {
  try {
    const { bytes } = await readBounded(response, 20_000);
    const body = JSON.parse(bytes.toString('utf8')) as { message?: unknown };
    if (typeof body.message !== 'string' || body.message === '') return '';
    const message = token ? body.message.split(token).join('[removed]') : body.message;
    return `: ${message.replace(/\s+/g, ' ').slice(0, MAX_EXPLANATION)}`;
  } catch {
    return '';
  }
}

/** A short reason with no request detail in it: a timeout, or the network's own error code. Never the message. */
const isRefusedRedirect = (error: unknown): boolean =>
  error instanceof Error &&
  error.cause instanceof Error &&
  /redirect/i.test(error.cause.message) &&
  (error.cause as { code?: unknown }).code === undefined;

function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'the request failed';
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
