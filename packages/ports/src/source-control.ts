import { type User, UserSchema } from '@rangefinder-dev/core';
import { z } from 'zod';

/** GitHub refuses a comment longer than 65,536 characters; we stop short of that so the footer always fits. */
export const MAX_COMMENT_CHARS = 60_000;
/** One review carries at most this many inline comments. More than that is noise, not advice. */
export const MAX_REVIEW_COMMENTS = 50;
export const MAX_MENTION_KEYS = 200;
const MAX_PATH = 1024;

/**
 * `owner/name`, as GitHub names a repository. Checked before a repo is ever placed in a URL: the
 * owner as GitHub allows logins, the name without anything that could climb out of its path segment.
 */
const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
export const GitHubRepoSchema = z.string().regex(GITHUB_REPO, 'must be a repository such as owner/name');
export const isGitHubRepo = (value: string): boolean => GITHUB_REPO.test(value);

/**
 * A repository as the port names it: `owner/name`, or for a code host that nests its projects in
 * groups (GitLab), `group/subgroup/name`. At most 20 segments and 255 characters. No segment is
 * empty, `.` or `..`, and none has anything that could climb out of its path segment or break a URL.
 */
const SEGMENT = '[A-Za-z0-9_][A-Za-z0-9._-]{0,99}';
const REPO = new RegExp(`^(?=.{3,255}$)${SEGMENT}(?:/${SEGMENT}){0,18}/(?!\\.{1,2}$)[A-Za-z0-9._-]{1,100}$`);
export const RepoSchema = z
  .string()
  .regex(REPO, 'must be a repository such as owner/name (or group/subgroup/name)');
export const isRepo = (value: string): boolean => REPO.test(value);

/**
 * A path inside a repo: relative, forward slashes, no `..`, `.` or empty segment, no control characters.
 * So a leading `/`, a trailing `/` and any attempt to climb out are all refused.
 */
export function isSafePath(path: string): boolean {
  if (path.length === 0 || path.length > MAX_PATH || path.includes('\\')) return false;
  for (let i = 0; i < path.length; i += 1) {
    const code = path.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** A branch, tag or commit id. Deliberately narrower than git allows. */
const REF = /^[A-Za-z0-9_][A-Za-z0-9._/@+-]{0,199}$/;
export const isRef = (ref: string): boolean =>
  REF.test(ref) && !ref.includes('..') && !ref.includes('//') && !ref.endsWith('/');

/** What marks a summary comment as ours. Narrow enough to sit inside an HTML comment unescaped. */
const MARKER = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/;
/** A ticket key such as CLAIM-12. */
const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
export const isTicketKey = (value: string): boolean => KEY.test(value);
const Sha = z.string().regex(/^[0-9a-f]{40,64}$/, 'must be a full commit id');
const PullNumber = z.number().int().min(1).max(2_147_483_647);
export const isPullNumber = (value: number): boolean => PullNumber.safeParse(value).success;

export const PullRequestSchema = z.strictObject({
  repo: RepoSchema,
  number: PullNumber,
  title: z.string(),
  /** Empty when the pull request has no description. */
  body: z.string(),
  author: z.string().min(1),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean(),
  baseRef: z.string().min(1),
  headRef: z.string().min(1),
  headSha: Sha,
  /** Where a person can open it. Empty when the system gave nothing usable. */
  url: z.string(),
  updatedAt: z.iso.datetime(),
  /** The commit the merge made, when it was merged and the system says which. A change log names it. */
  mergeCommitSha: Sha.optional(),
  /**
   * When it was merged, when it was and the system says when. Left out otherwise: a reader must
   * not take `updatedAt` for it, which moves whenever anybody comments.
   */
  mergedAt: z.iso.datetime().optional(),
});
export type PullRequest = z.infer<typeof PullRequestSchema>;

export const DiffSchema = z.strictObject({
  /** Unified diff. Cut at a line end when it was too large; then `truncated` is set. */
  text: z.string(),
  truncated: z.boolean(),
});
export type Diff = z.infer<typeof DiffSchema>;

/** GitHub's own words for what happened to a file, kept as they are so nothing is lost in translation. */
export const ChangedFileSchema = z.strictObject({
  path: z.string().min(1),
  status: z.enum(['added', 'modified', 'removed', 'renamed', 'copied', 'changed', 'unchanged']),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  previousPath: z.string().min(1).optional(),
});
export type ChangedFile = z.infer<typeof ChangedFileSchema>;

export const ChangedFileListSchema = z.strictObject({
  files: z.array(ChangedFileSchema),
  truncated: z.boolean(),
});
export type ChangedFileList = z.infer<typeof ChangedFileListSchema>;

/** Carries `truncated`, like a diff, because a caller that feeds a cut file to a model must be able to say so. */
export const TextFileSchema = z.strictObject({ text: z.string(), truncated: z.boolean() });
export type TextFile = z.infer<typeof TextFileSchema>;

export const DirectoryEntrySchema = z.strictObject({
  name: z.string().min(1),
  type: z.enum(['file', 'dir', 'symlink', 'submodule']),
});
export type DirectoryEntry = z.infer<typeof DirectoryEntrySchema>;

export const PullRequestQuerySchema = z.strictObject({
  /** Ticket keys such as CLAIM-12. Anything that is not a key is ignored. */
  mentions: z.array(z.string()).max(MAX_MENTION_KEYS).readonly(),
});
export type PullRequestQuery = z.infer<typeof PullRequestQuerySchema>;

export const PullRequestMatchSchema = z.strictObject({
  pullRequest: PullRequestSchema,
  /** Which of the keys asked about it mentions, in the caller's spelling. A roll-up needs to know which task. */
  mentions: z.array(z.string()),
});
export type PullRequestMatch = z.infer<typeof PullRequestMatchSchema>;

export const PullRequestMatchListSchema = z.strictObject({
  /** In pull request number order. */
  matches: z.array(PullRequestMatchSchema),
  /** True when the repo has more pull requests than were looked through; older ones may be missing. */
  truncated: z.boolean(),
});
export type PullRequestMatchList = z.infer<typeof PullRequestMatchListSchema>;

/** The most commits one comparison lists. More, and `truncated` is set: the count is still whole. */
export const MAX_COMPARED_COMMITS = 250;
export const MAX_COMMIT_TITLE = 200;

/** The commits that are in `head` and not in `base`, oldest first. */
export const CommitComparisonSchema = z.strictObject({
  commits: z
    .array(
      z.strictObject({
        sha: Sha,
        /** The first line of the commit's message, cut. Untrusted text. */
        title: z.string().max(MAX_COMMIT_TITLE),
        /** As the commit names its author, cut. Untrusted text; empty when it names none. */
        author: z.string().max(100),
      }),
    )
    .max(MAX_COMPARED_COMMITS),
  /** How many commits there are in all, listed or not. */
  total: z.number().int().min(0),
  truncated: z.boolean(),
});
export type CommitComparison = z.infer<typeof CommitComparisonSchema>;

/** How many of a task's paths are asked about, how many commits are read for each, and how many people are named. */
export const MAX_AUTHOR_PATHS = 10;
export const MAX_AUTHOR_COMMITS = 30;
export const MAX_RECENT_AUTHORS = 5;

/**
 * Who has changed some paths lately: commit authors, most commits first, with a count each.
 * Names from commit history: for the person approving a plan to pick a reviewer from, on the
 * plan's page, and for nothing else. Never shown in a report, a roadmap or a board.
 */
export const RecentAuthorsSchema = z.strictObject({
  authors: z
    .array(
      z.strictObject({
        /** As the commits name their author, cut. Untrusted text. */
        name: z.string().min(1).max(100),
        /** The author's account in source control, where it says one. */
        login: z.string().min(1).max(100).optional(),
        /** How many of the commits read were theirs. */
        commits: z.number().int().min(1),
      }),
    )
    .max(MAX_RECENT_AUTHORS),
  /** How many commits were read to count them. */
  commitsRead: z.number().int().min(0),
  /** True when something was left out: more paths, more commits or more people than are read. */
  truncated: z.boolean(),
});
export type RecentAuthors = z.infer<typeof RecentAuthorsSchema>;

/**
 * Who changed the paths, counted as every adapter counts: the first MAX_AUTHOR_PATHS paths that
 * could be paths, at most MAX_AUTHOR_COMMITS commits for each, each commit once, the people in
 * the order of most commits and then first met, and the first MAX_RECENT_AUTHORS of them.
 * `commitsOf` gives the commits that changed one path, newest first, each with an id.
 */
export function countAuthors(
  paths: readonly string[],
  commitsOf: (path: string) => Array<{ id: string; name: string; login?: string | undefined }>,
  more = false,
): RecentAuthors {
  const safe = paths.filter(isSafePath);
  let truncated = more || safe.length > MAX_AUTHOR_PATHS;
  const seen = new Set<string>();
  const people = new Map<string, { name: string; login?: string; commits: number }>();
  for (const path of safe.slice(0, MAX_AUTHOR_PATHS)) {
    const commits = commitsOf(path);
    if (commits.length > MAX_AUTHOR_COMMITS) truncated = true;
    for (const commit of commits.slice(0, MAX_AUTHOR_COMMITS)) {
      if (seen.has(commit.id)) continue;
      seen.add(commit.id);
      const name = commit.name.trim().slice(0, 100);
      if (name === '') continue;
      const key = (commit.login ?? name).toLowerCase();
      const held = people.get(key);
      if (held) held.commits += 1;
      else
        people.set(key, { name, ...(commit.login ? { login: commit.login.slice(0, 100) } : {}), commits: 1 });
    }
  }
  const ordered = [...people.values()].sort((a, b) => b.commits - a.commits);
  if (ordered.length > MAX_RECENT_AUTHORS) truncated = true;
  return { authors: ordered.slice(0, MAX_RECENT_AUTHORS), commitsRead: seen.size, truncated };
}

/** The most reviewers of one pull request that are named. */
export const MAX_REVIEWERS = 50;

/** What one cheap read says about a repo: that it can be seen, and what it saw of its pull requests. */
export const RepoCheckSchema = z.strictObject({
  /** In the adapter's own spelling. */
  repo: RepoSchema,
  /** The open pull requests seen in that one read. When `more` is set there are others, uncounted. */
  openPullRequests: z.number().int().min(0),
  more: z.boolean(),
});
export type RepoCheck = z.infer<typeof RepoCheckSchema>;

export const CommentSchema = z.strictObject({
  id: z.string().min(1),
  author: z.string().min(1),
  body: z.string(),
  path: z.string().min(1).optional(),
  /** Absent on a conversation comment, and on a review comment whose line has since changed. */
  line: z.number().int().min(1).optional(),
  createdAt: z.iso.datetime(),
  /** Written by the account this adapter writes as. Only such comments are ever replaced. */
  own: z.boolean(),
});
export type Comment = z.infer<typeof CommentSchema>;

export const SummaryCommentInputSchema = z.strictObject({
  marker: z.string().regex(MARKER, 'must be a short marker such as rangefinder:summary'),
  body: z.string().min(1),
  actor: UserSchema,
});
export type SummaryCommentInput = z.infer<typeof SummaryCommentInputSchema>;

export const SummaryCommentResultSchema = z.strictObject({ id: z.string().min(1), created: z.boolean() });
export type SummaryCommentResult = z.infer<typeof SummaryCommentResultSchema>;

export const ReviewCommentInputSchema = z.strictObject({
  path: z.string().min(1),
  /** A line of the file as it is at `headSha`. */
  line: z.number().int().min(1),
  body: z.string().min(1),
});
export type ReviewCommentInput = z.infer<typeof ReviewCommentInputSchema>;

/** There is no `event` here on purpose: the only review this port can leave is a comment. */
export const ReviewInputSchema = z.strictObject({
  /** The commit the comments were written against. If the pull request has moved on, nothing is posted. */
  headSha: Sha,
  comments: z.array(ReviewCommentInputSchema).max(1000),
  actor: UserSchema,
});
export type ReviewInput = z.infer<typeof ReviewInputSchema>;

export const SkippedCommentSchema = z.strictObject({
  path: z.string(),
  line: z.number().int(),
  reason: z.enum([
    /** The line is not part of the pull request's diff, so there is nowhere to put the comment. */
    'not_in_diff',
    /** This account already left the same comment on the same line. */
    'duplicate',
    /** The pull request's head is no longer the commit the comments were written against. */
    'stale_head',
    /** More comments than one review may carry. */
    'too_many',
  ]),
});
export type SkippedComment = z.infer<typeof SkippedCommentSchema>;

export const ReviewResultSchema = z.strictObject({
  /** Null when nothing was left to post, in which case nothing was written at all. */
  reviewId: z.string().min(1).nullable(),
  posted: z.number().int().min(0),
  skipped: z.array(SkippedCommentSchema),
});
export type ReviewResult = z.infer<typeof ReviewResultSchema>;

/**
 * Where the code and its pull requests live (GitHub, ...).
 *
 * Rangefinder reads it, and where it writes it adds comments. It never approves, requests changes,
 * closes or changes code, and this interface gives no way to ask for any of those. Two writes exist
 * beyond comments, both optional and both off unless an admin turns them on (docs/pr-actions.md):
 * `mergePullRequest`, called only inside a request a signed-in person made, on a source control that
 * `actingAs` that person (never the deployment's own credential), and `publishCommitStatus`, which
 * leaves a success or failure mark on a commit and never blocks anything by itself.
 *
 * `repo` is `owner/name`. A repo, pull request, path or ref that does not exist, that is malformed, or
 * that the adapter is not allowed to see is "not found": the method resolves to null, and for the last
 * two cases nothing is requested. Null is used throughout, writes included, so that a caller cannot
 * mistake "nothing there" for "nothing to say" or for a write that went through.
 *
 * Every write takes the signed-in person as `actor` and says "on behalf of <name>" in what it writes.
 * Today the adapter writes as its own account; a later version will act as the person directly.
 *
 * Every method rejects with PortUnavailableError('source-control') when the system cannot be reached,
 * and with a ZodError when a write is given input that could never be valid.
 */
export interface SourceControl {
  getPullRequest(repo: string, number: number): Promise<PullRequest | null>;
  getDiff(repo: string, number: number): Promise<Diff | null>;
  listChangedFiles(repo: string, number: number): Promise<ChangedFileList | null>;
  /** Null as well when the path is a directory, a link (links are not followed) or not text. */
  readTextFile(repo: string, path: string, ref: string): Promise<TextFile | null>;
  /** In name order. `''` is the root. Git holds no empty directories, so null means "no such directory". */
  listDirectory(repo: string, path: string, ref: string): Promise<DirectoryEntry[] | null>;
  /** Pull requests in any state whose title, branch name or description mentions one of the keys as a whole word. */
  findPullRequests(repo: string, query: PullRequestQuery): Promise<PullRequestMatchList | null>;
  /**
   * Proves, with one read and no write, that the repo and its pull requests can be seen. Made for
   * "is my setup working?": it costs one request however busy the repo is.
   */
  checkRepo(repo: string): Promise<RepoCheck | null>;
  /**
   * The account this adapter acts as, or null when the system will not say (some tokens belong to no
   * person). Reads only; asked of the system at most once when it answers.
   */
  whoAmI(): Promise<string | null>;
  /** Comments on lines of the diff, oldest first. */
  listReviewComments(repo: string, number: number): Promise<Comment[] | null>;
  /** Comments in the pull request's conversation, oldest first. */
  listIssueComments(repo: string, number: number): Promise<Comment[] | null>;
  /**
   * Leaves ONE comment per marker in the conversation: replaces the oldest comment that both carries the
   * marker and was written by the adapter's own account, or else creates one. A comment by anyone else is
   * never touched, whatever it contains.
   */
  upsertSummaryComment(
    repo: string,
    number: number,
    input: SummaryCommentInput,
  ): Promise<SummaryCommentResult | null>;
  /**
   * Leaves inline comments as one review of kind "comment". Comments that cannot or need not be placed
   * are skipped and reported, never fatal.
   */
  publishReview(repo: string, number: number, input: ReviewInput): Promise<ReviewResult | null>;
  /**
   * The same source control, asking and writing with one person's own GitHub token instead of the
   * deployment's: their comments are theirs, and what they may see is what GitHub lets them see. The
   * allow-list of repositories is unchanged. Not every adapter has a person to be (the memory one does not).
   */
  actingAs?(person: { token: string; login: string }): SourceControl;
  /**
   * Merges one pull request, with the credential this source control holds. Rangefinder only ever
   * calls it on the copy made by `actingAs`, inside one signed-in person's request, after that
   * person confirmed what would merge. It never forces, never asks the host to skip its rules and
   * never merges when the host reports the pull request as blocked (an administrator's token can
   * sometimes override a rule through the API; that is not used). The head commit the person saw is
   * sent, so a push since is refused. Null when the repo or pull request is not found. An adapter
   * that cannot (or must not) leaves this out, and a caller then says it is not available.
   */
  mergePullRequest?(repo: string, number: number, request: MergeRequest): Promise<MergeResult | null>;
  /**
   * Leaves a success or failure mark on a commit, under one fixed context, written with this source
   * control's own (service) credential. True when it was left; false when the host refused it (the
   * credential may not write statuses); null when the repo or commit is not found. It never blocks:
   * a team may choose to require it in their own branch protection. An adapter that cannot leaves
   * this out.
   */
  publishCommitStatus?(repo: string, sha: string, status: CommitStatus): Promise<boolean | null>;
  /**
   * The commits in `head` that are not in `base` (two branches, tags or commit ids). Null when the
   * repo or either ref is not found or is malformed. An adapter that cannot compare leaves this
   * out, and a caller then says that it could not be done.
   */
  compareRefs?(repo: string, base: string, head: string): Promise<CommitComparison | null>;
  /**
   * The commit two refs both grew from: for a pull request, where its branch left the base. Null
   * when the repo or either ref is not found or is malformed, or the code host names none. An
   * adapter that cannot say leaves this out, and a caller then says that it could not be read.
   */
  mergeBase?(repo: string, base: string, head: string): Promise<string | null>;
  /**
   * Who changed these paths lately (files, or directories with everything under them), from
   * commit history: at most MAX_AUTHOR_PATHS paths, MAX_AUTHOR_COMMITS commits for each and
   * MAX_RECENT_AUTHORS people, each commit counted once. Null for a repo that is not there. A
   * path that could never be one is skipped. Absent from a system that keeps no such history.
   */
  recentAuthors?(repo: string, paths: readonly string[]): Promise<RecentAuthors | null>;
  /**
   * The state of the latest build of a branch, from the code host's check runs and statuses for
   * its newest commits: green, red and since when, or not known. While it is red, the commits
   * that reached the branch after it went red. Bounded: at most MAX_MAIN_LINE_COMMITS commits are
   * looked at. Null when the repo or the branch is not there. It names no person. A code host
   * without this cannot say, and the build's state is then not known.
   */
  mainLineBuild?(repo: string, branch: string): Promise<MainLineBuild | null>;
  /** The repositories this adapter may look at, by name. Nothing is asked of the code host for it. */
  listRepos?(): string[];
  /**
   * The accounts asked to review a pull request and those that have reviewed it, each once, at
   * most MAX_REVIEWERS. It only reads: this port has no way to ask anybody for a review.
   */
  listReviewers?(repo: string, number: number): Promise<string[] | null>;
  /**
   * How each check of one commit went, by name: the code host's check runs and statuses, at most
   * MAX_CHECKS of them. Reads only. Null when the repo or the commit is not there. A code host
   * without this cannot say, and a caller then says that it is not known.
   */
  listChecks?(repo: string, sha: string): Promise<CheckList | null>;
  /**
   * For the Settings page's help (never used by a board or a report): the repos the credential can
   * see, of the top-level owners or groups the config already names and no others, archived ones
   * left out. Reads only. An adapter that cannot say leaves this out, and the page then says that
   * it is not available for this source control.
   */
  suggestRepos?(): Promise<RepoSuggestionList>;
  /** The default branch of each repo the config lists; one that cannot be read is left out. Reads only. */
  defaultBranches?(): Promise<Array<{ repo: string; branch: string }>>;
  /**
   * Who runs each owner or group the config names, by login (and name where the host gives one).
   * The host's own words for the role are in `what`. Reads only. Never an email address.
   */
  orgOwners?(): Promise<OwnerGroup[]>;
  /**
   * How each repo the config lists stands now: fine, archived, moved or renamed, or not there. For
   * the drift check. Reads only; a repo that cannot be read for a lasting reason is `missing`.
   */
  inspectRepos?(): Promise<RepoStanding[]>;
}

/** How a merge is made. Which one is the deployment's choice (prActions.mergeMethod); the host may allow fewer. */
export const MERGE_METHODS = ['merge', 'squash', 'rebase'] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];

export interface MergeRequest {
  /** The head commit the person saw and confirmed. The host merges only if it is still the head. */
  expectedHeadSha: string;
  method: MergeMethod;
}

/** Why a host or Rangefinder did not merge, as words of ours. A refusal changes nothing. */
export const MERGE_REFUSAL_REASONS = [
  'not_open',
  'draft',
  'head_changed',
  'no_rights',
  'blocked',
  'not_ready',
  'host_refused',
] as const;
export type MergeRefusalReason = (typeof MERGE_REFUSAL_REASONS)[number];

export type MergeResult =
  | { merged: true; sha: string | null }
  | { merged: false; reason: MergeRefusalReason };

/** A mark on a commit: its context is fixed by the caller, its words are fixed, and it only ever says how a review stands. */
export interface CommitStatus {
  state: 'success' | 'failure';
  context: string;
  /** One line, at most 140 characters (GitHub's limit). */
  description: string;
  targetUrl?: string;
}

/** The repos a credential can see, as an admin may choose from. */
export interface RepoSuggestionList {
  repos: string[];
  /** True where more were found than were read or kept. */
  cut: boolean;
}

/** The people who run one owner or group of repos, as the code host names them. */
export interface OwnerGroup {
  org: string;
  logins: string[];
  /** Names and roles beside the logins, where the host gives them. Untrusted text. */
  people?: Array<{ login: string; name: string; role: string }>;
  /** What these people are, in the host's words ("owners", "owners and maintainers"). Default "owners". */
  what?: string;
}

/** How one configured repo stands at the code host. */
export interface RepoStanding {
  /** As the config spells it. */
  repo: string;
  state: 'ok' | 'archived' | 'moved' | 'missing';
  /** Where it is now, when it moved or was renamed and the host says. */
  movedTo?: string;
  /** Its default branch, when it is there and says one. */
  defaultBranch?: string;
}

/** The most checks read for one commit. Past it, `truncated` is set and a caller says so. */
export const MAX_CHECKS = 100;

/** One check of a commit: its name and how it went. `pending`: not finished, or no result yet. */
export interface CheckResult {
  name: string;
  state: 'passed' | 'failed' | 'pending';
}

export interface CheckList {
  checks: CheckResult[];
  /** True when the commit has more checks than were read. */
  truncated: boolean;
}

/**
 * The keys from `keys` that `text` mentions as whole words, in the order given, letter case ignored.
 * CLAIM-1 is not found in CLAIM-12, nor in XCLAIM-1 or MY_CLAIM-1; it is found in feature/claim-1-form.
 *
 * Shared by the adapters so that "mentions" means one thing everywhere.
 */
export function findMentions(text: string, keys: readonly string[]): string[] {
  const wanted = new Map<string, string>();
  for (const key of keys) {
    if (KEY.test(key) && !wanted.has(key.toLowerCase())) wanted.set(key.toLowerCase(), key);
  }
  if (wanted.size === 0) return [];
  const found = new Set<string>();
  // The look-behind is tried first, so a candidate can only start at the start of a word: one pass, however long the text.
  for (const match of text.matchAll(/(?<![A-Za-z0-9_])[A-Za-z][A-Za-z0-9_]*-\d+(?![A-Za-z0-9])/g)) {
    const key = wanted.get(match[0].toLowerCase());
    if (key) found.add(key);
  }
  return [...wanted.values()].filter((key) => found.has(key));
}

/** Which of the keys a pull request mentions, in its title, branch name or description. */
export function pullRequestMentions(
  pullRequest: Pick<PullRequest, 'title' | 'headRef' | 'body'>,
  keys: readonly string[],
): string[] {
  return findMentions(`${pullRequest.title}\n${pullRequest.headRef}\n${pullRequest.body}`, keys);
}

/**
 * The line numbers, in the new version of a file, that a unified diff or one file's patch shows:
 * added lines and context lines. These are the only lines an inline comment can be attached to.
 */
export function commentableLines(patch: string): Set<number> {
  const lines = new Set<number>();
  let next = 0;
  let inHunk = false;
  for (const row of patch.split('\n')) {
    const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      next = Number(hunk[1]);
      inHunk = true;
    } else if (!inHunk) {
      // File headers and anything else outside a hunk.
    } else if (row.startsWith('+') || row.startsWith(' ')) {
      lines.add(next);
      next += 1;
    } else if (!row.startsWith('-') && !row.startsWith('\\')) {
      inHunk = false;
    }
  }
  return lines;
}

/** A name as plain words: nothing that could notify someone, open a link or start markup. */
function plainName(name: string): string {
  const plain = name
    .replace(/[^\p{L}\p{N} .,'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim();
  return plain || 'a signed-in person';
}

export const onBehalfOf = (actor: User): string => `on behalf of ${plainName(actor.name)}`;

function clip(body: string): string {
  return body.length > MAX_COMMENT_CHARS
    ? `${body.slice(0, MAX_COMMENT_CHARS)}\n\n(Cut here: the rest was too long to post.)`
    : body;
}

const markerTag = (marker: string): string => `<!-- ${marker} -->`;

/** Whether a comment is a summary comment for this marker. Who wrote it is a separate, and necessary, check. */
export const hasMarker = (body: string, marker: string): boolean =>
  body.trimStart().startsWith(markerTag(marker));

/** The summary comment exactly as written: the marker (invisible when rendered), the body, and in whose name. */
export function summaryCommentBody(input: SummaryCommentInput): string {
  return `${markerTag(input.marker)}\n${clip(input.body)}\n\n_Posted by Rangefinder ${onBehalfOf(input.actor)}._`;
}

const INLINE_FOOTER = '\n\n_Rangefinder, ';

/** An inline comment exactly as written. */
export function inlineCommentBody(body: string, actor: User): string {
  return `${clip(body)}${INLINE_FOOTER}${onBehalfOf(actor)}._`;
}

/** Whether a comment already posted is `body` as `inlineCommentBody` would have written it, for anyone. */
export const isSameInlineComment = (posted: string, body: string): boolean =>
  posted.startsWith(`${clip(body)}${INLINE_FOOTER}`);

/** The few words that head a review. */
export const reviewBody = (actor: User): string =>
  `Comments from Rangefinder, posted ${onBehalfOf(actor)}. They are advice: nothing here approves or blocks.`;

/** How many of a branch's newest commits are looked at for the state of its build. */
export const MAX_MAIN_LINE_COMMITS = 6;

export interface MainLineBuild {
  /** `unknown`: the newest commit has no check run and no status, or they have not finished. */
  state: 'green' | 'red' | 'unknown';
  /** While red: when the first failing commit after the last green one reached the branch. */
  redSince: string | null;
  /** True when no green build was found among the commits looked at: red at least since `redSince`. */
  redSinceAtLeast: boolean;
  /** While red: what reached the branch after it went red, oldest first. A title and a time, no person. */
  mergedWhileRed: Array<{ sha: string; title: string; at: string }>;
}

/** One commit of a branch, newest first in a list: what it is called and when it reached the branch. */
export interface MainLineCommit {
  sha: string;
  title: string;
  at: string;
}

/**
 * The state of a branch's build from its newest commits (newest first) and a way to ask how each
 * one's build went. The newest decides: green, or not known. When it is red, the older ones are
 * asked one by one until a green one: the oldest of the run that is red is when it went red, and
 * what came after that one was merged while red. Each commit is asked at most once.
 */
export async function readMainLineBuild(
  commits: readonly MainLineCommit[],
  buildOf: (sha: string) => Promise<'green' | 'red' | 'unknown'>,
): Promise<MainLineBuild> {
  const none: MainLineBuild = {
    state: 'unknown',
    redSince: null,
    redSinceAtLeast: false,
    mergedWhileRed: [],
  };
  const looked = commits.slice(0, MAX_MAIN_LINE_COMMITS);
  const head = looked[0];
  if (!head) return none;
  const first = await buildOf(head.sha);
  if (first !== 'red') return { ...none, state: first };
  let firstRed = 0;
  let foundGreen = false;
  for (let at = 1; at < looked.length; at += 1) {
    const state = await buildOf((looked[at] as MainLineCommit).sha);
    if (state === 'green') {
      foundGreen = true;
      break;
    }
    if (state === 'red') firstRed = at;
  }
  return {
    state: 'red',
    redSince: (looked[firstRed] as MainLineCommit).at,
    redSinceAtLeast: !foundGreen,
    mergedWhileRed: looked.slice(0, firstRed).reverse(),
  };
}

/** What GitHub gave for one person's sign-in. A GitHub App's user tokens expire; an OAuth App's do not (nulls). */
export interface GithubGrant {
  accessToken: string;
  /** Null when the token does not expire. */
  expiresInSeconds: number | null;
  /** Null when the token does not expire. */
  refreshToken: string | null;
  refreshTokenExpiresInSeconds: number | null;
}

/** The GitHub account behind a person's token, as GitHub names it. */
export interface GithubAccount {
  login: string;
  id: string;
  /** Null when the account has no display name. */
  name: string | null;
}

/**
 * Signing a person in through GitHub, for the GitHub App named in the config. The client secret is
 * held by the implementation and goes nowhere but GitHub's token address. A code or token GitHub
 * refuses rejects with OAuthRefusedError; GitHub being unreachable or failing, with
 * PortUnavailableError('source-control').
 */
export interface GithubUserAuth {
  /** Where to send the browser. `state` is the caller's own, one use. */
  authorizeUrl(state: string): string;
  exchange(code: string): Promise<GithubGrant>;
  refresh(refreshToken: string): Promise<GithubGrant>;
  /** The account the access token belongs to. */
  whoAmI(accessToken: string): Promise<GithubAccount>;
}
