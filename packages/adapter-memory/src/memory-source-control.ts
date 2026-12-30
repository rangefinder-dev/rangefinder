import {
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
  MAX_CHECKS,
  MAX_REVIEW_COMMENTS,
  MAX_REVIEWERS,
  type MainLineBuild,
  PortUnavailableError,
  type PullRequest,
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
  summaryCommentBody,
  type TextFile,
} from '@rangefinder-dev/ports';

export type SeedComment = Omit<Comment, 'own'>;

export interface SeedChangedFile extends ChangedFile {
  /** The file's hunks, as in a unified diff. Absent for a binary file. */
  patch?: string;
}

export interface SeedPullRequest extends PullRequest {
  /** Who was asked to review, and who has: accounts. Left out, nobody. */
  reviewers?: { requested: string[]; reviewed: string[] };
  /** How each check of the head commit went, by name. Left out, no check results are known. */
  checks?: CheckResult[];
  /** What a code host says of whether it can merge now (GitHub's `mergeable_state`). Left out: "clean". Used by the stand-ins for hosts only. */
  mergeableState?: string;
  files: SeedChangedFile[];
  issueComments: SeedComment[];
  reviewComments: SeedComment[];
}

export interface SeedRepo {
  repo: string;
  defaultBranch: string;
  /** Path to text. The same files are seen at every ref the repo knows: enough for a demo and for tests. */
  files: Record<string, string>;
  pullRequests: SeedPullRequest[];
  /**
   * The newest commits of the main line, newest first, and how each one's build went: for the
   * state of the build. `by` says whether the code host knows it as a check run or as a status.
   * Absent, the build's state is not known.
   */
  mainLine?: {
    branch: string;
    commits: Array<{
      sha: string;
      title: string;
      at: string;
      build: 'green' | 'red' | 'pending' | 'none';
      by?: 'check' | 'status';
      /** Named checks, as a code host lists them. Left out, there is one check or status, named by `by`. */
      named?: Array<{ name: string; build: 'green' | 'red' | 'pending' }>;
    }>;
  };
  /** What comparing two refs answers, for the pairs a test or the demo names. Any other pair is not found. */
  comparisons?: Array<{
    base: string;
    head: string;
    commits: CommitComparison['commits'];
    /** The commit the two refs both grew from, when the seed says. */
    mergeBase?: string;
  }>;
  /** The repo's commits, newest first, each as the one path it changed and who made it. */
  history?: Array<{ path: string; author: string; login?: string }>;
}

export interface SourceControlSeed {
  /** The account the adapter writes as. Comments by this author are its own. */
  account: string;
  repos: SeedRepo[];
}

/** The refs a seeded repo knows: its default branch, and each pull request's branches and head commit. */
export function seedRefs(repo: SeedRepo): Set<string> {
  return new Set([
    repo.defaultBranch,
    ...repo.pullRequests.flatMap((pr) => [pr.baseRef, pr.headRef, pr.headSha]),
  ]);
}

/** The unified diff a seeded pull request amounts to. */
export function seedDiff(files: readonly SeedChangedFile[]): string {
  return files
    .map((file) => {
      const before = file.status === 'added' ? '/dev/null' : `a/${file.previousPath ?? file.path}`;
      const after = file.status === 'removed' ? '/dev/null' : `b/${file.path}`;
      const head = `diff --git a/${file.previousPath ?? file.path} b/${file.path}\n`;
      return file.patch === undefined
        ? `${head}Binary files differ\n`
        : `${head}--- ${before}\n+++ ${after}\n${file.patch}\n`;
    })
    .join('');
}

/** The entries directly under `path` ('' for the root), in name order, or null when nothing is there. */
export function seedDirectory(files: Record<string, string>, path: string): DirectoryEntry[] | null {
  const prefix = path === '' ? '' : `${path}/`;
  const entries = new Map<string, DirectoryEntry['type']>();
  for (const file of Object.keys(files)) {
    if (!file.startsWith(prefix)) continue;
    const [name = '', ...deeper] = file.slice(prefix.length).split('/');
    entries.set(name, deeper.length > 0 ? 'dir' : 'file');
  }
  if (entries.size === 0) return null;
  return [...entries]
    .map(([name, type]) => ({ name, type }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** A review as it was written. There is only one kind. */
export interface RecordedReview {
  repo: string;
  number: number;
  event: 'COMMENT';
  headSha: string;
  body: string;
  comments: Array<{ path: string; line: number; body: string }>;
}

export interface InMemorySourceControlOptions {
  now?: () => Date;
}

/** Source control held in memory, for tests and for the demo. It keeps what is written to it. */
export class InMemorySourceControl implements SourceControl {
  readonly #seed: SourceControlSeed;
  readonly #now: () => Date;
  readonly #reviews: RecordedReview[] = [];
  #nextId: number;
  #failNext = false;

  constructor(seed: SourceControlSeed, options: InMemorySourceControlOptions = {}) {
    this.#seed = structuredClone(seed);
    this.#now = options.now ?? (() => new Date());
    const ids = this.#seed.repos
      .flatMap((r) => r.pullRequests)
      .flatMap((pr) => [...pr.issueComments, ...pr.reviewComments])
      .map((c) => Number(c.id))
      .filter(Number.isSafeInteger);
    this.#nextId = Math.max(9000, ...ids) + 1;
  }

  /** The next call rejects with PortUnavailableError, as real source control would during an outage. */
  failNextCall(): void {
    this.#failNext = true;
  }

  /** For tests: a comment in the conversation by someone else, with any body at all. */
  addIssueComment(repo: string, number: number, comment: { author: string; body: string }): void {
    this.#pull(repo, number)?.issueComments.push({
      id: this.#id(),
      author: comment.author,
      body: comment.body,
      createdAt: this.#now().toISOString(),
    });
  }

  /** For tests: the pull request gains a commit, so its head is no longer the one a review saw. */
  pushCommit(repo: string, number: number): void {
    const pr = this.#pull(repo, number);
    if (pr) pr.headSha = pr.headSha.replace(/^./, (c) => (c === 'f' ? '0' : 'f'));
  }

  /** Every review written so far, so a test can see that none of them approves. */
  publishedReviews(): RecordedReview[] {
    return structuredClone(this.#reviews);
  }

  async getPullRequest(repo: string, number: number): Promise<PullRequest | null> {
    this.#maybeFail();
    const pr = this.#pull(repo, number);
    return pr ? pullRequestOf(pr) : null;
  }

  async getDiff(repo: string, number: number): Promise<Diff | null> {
    this.#maybeFail();
    const pr = this.#pull(repo, number);
    return pr ? { text: seedDiff(pr.files), truncated: false } : null;
  }

  async listChangedFiles(repo: string, number: number): Promise<ChangedFileList | null> {
    this.#maybeFail();
    const pr = this.#pull(repo, number);
    if (!pr) return null;
    return { files: structuredClone(pr.files.map(({ patch: _patch, ...file }) => file)), truncated: false };
  }

  async readTextFile(repo: string, path: string, ref: string): Promise<TextFile | null> {
    this.#maybeFail();
    const found = this.#repoAt(repo, ref);
    if (!found || !isSafePath(path) || !Object.hasOwn(found.files, path)) return null;
    return { text: found.files[path] ?? '', truncated: false };
  }

  async listDirectory(repo: string, path: string, ref: string): Promise<DirectoryEntry[] | null> {
    this.#maybeFail();
    const found = this.#repoAt(repo, ref);
    if (!found || (path !== '' && !isSafePath(path))) return null;
    return seedDirectory(found.files, path);
  }

  async findPullRequests(repo: string, query: PullRequestQuery): Promise<PullRequestMatchList | null> {
    this.#maybeFail();
    const { mentions } = PullRequestQuerySchema.parse(query);
    const found = this.#repo(repo);
    if (!found) return null;
    const matches = found.pullRequests
      .map((pr) => ({ pullRequest: pullRequestOf(pr), mentions: pullRequestMentions(pr, mentions) }))
      .filter((match) => match.mentions.length > 0)
      .sort((a, b) => a.pullRequest.number - b.pullRequest.number);
    return { matches, truncated: false };
  }

  async checkRepo(repo: string): Promise<RepoCheck | null> {
    this.#maybeFail();
    const found = this.#repo(repo);
    if (!found) return null;
    return {
      repo: found.repo,
      openPullRequests: found.pullRequests.filter((pr) => pr.state === 'open').length,
      more: false,
    };
  }

  async whoAmI(): Promise<string | null> {
    this.#maybeFail();
    return this.#seed.account;
  }

  async compareRefs(repo: string, base: string, head: string): Promise<CommitComparison | null> {
    this.#maybeFail();
    if (!isRef(base) || !isRef(head)) return null;
    const found = (this.#repo(repo)?.comparisons ?? []).find((c) => c.base === base && c.head === head);
    if (!found) return null;
    return { commits: structuredClone(found.commits), total: found.commits.length, truncated: false };
  }

  listRepos(): string[] {
    return this.#seed.repos.map((one) => one.repo);
  }

  async mainLineBuild(repo: string, branch: string): Promise<MainLineBuild | null> {
    this.#maybeFail();
    if (!isRef(branch)) return null;
    const line = this.#repo(repo)?.mainLine;
    if (!line || line.branch !== branch) return null;
    const commits = line.commits.map((one) => ({
      sha: one.sha,
      title: one.title.split('\n')[0]?.slice(0, 200) ?? '',
      at: new Date(one.at).toISOString(),
    }));
    return readMainLineBuild(commits, async (sha) => {
      const build = line.commits.find((one) => one.sha === sha)?.build ?? 'none';
      return build === 'green' || build === 'red' ? build : 'unknown';
    });
  }

  async mergeBase(repo: string, base: string, head: string): Promise<string | null> {
    this.#maybeFail();
    if (!isRef(base) || !isRef(head)) return null;
    const found = (this.#repo(repo)?.comparisons ?? []).find((c) => c.base === base && c.head === head);
    return found?.mergeBase ?? null;
  }

  async recentAuthors(repo: string, paths: readonly string[]): Promise<RecentAuthors | null> {
    this.#maybeFail();
    const found = this.#repo(repo);
    if (!found) return null;
    const history = (found.history ?? []).map((commit, index) => ({ ...commit, id: String(index) }));
    return countAuthors(paths, (path) =>
      history
        .filter((commit) => commit.path === path || commit.path.startsWith(`${path}/`))
        .map((commit) => ({ id: commit.id, name: commit.author, login: commit.login })),
    );
  }

  async listReviewers(repo: string, number: number): Promise<string[] | null> {
    this.#maybeFail();
    const pr = this.#pull(repo, number);
    if (!pr) return null;
    return [...new Set([...(pr.reviewers?.requested ?? []), ...(pr.reviewers?.reviewed ?? [])])].slice(
      0,
      MAX_REVIEWERS,
    );
  }

  async listChecks(repo: string, sha: string): Promise<CheckList | null> {
    this.#maybeFail();
    const pr = this.#repo(repo)?.pullRequests.find((one) => one.headSha === sha);
    if (!pr) return null;
    return {
      checks: (pr.checks ?? []).slice(0, MAX_CHECKS),
      truncated: (pr.checks?.length ?? 0) > MAX_CHECKS,
    };
  }

  async listReviewComments(repo: string, number: number): Promise<Comment[] | null> {
    this.#maybeFail();
    const pr = this.#pull(repo, number);
    return pr ? pr.reviewComments.map((c) => this.#comment(c)) : null;
  }

  async listIssueComments(repo: string, number: number): Promise<Comment[] | null> {
    this.#maybeFail();
    const pr = this.#pull(repo, number);
    return pr ? pr.issueComments.map((c) => this.#comment(c)) : null;
  }

  async upsertSummaryComment(
    repo: string,
    number: number,
    input: SummaryCommentInput,
  ): Promise<SummaryCommentResult | null> {
    this.#maybeFail();
    const parsed = SummaryCommentInputSchema.parse(input);
    const pr = this.#pull(repo, number);
    if (!pr) return null;
    const body = summaryCommentBody(parsed);
    const existing = pr.issueComments.find(
      (c) => c.author === this.#seed.account && hasMarker(c.body, parsed.marker),
    );
    if (existing) {
      existing.body = body;
      return { id: existing.id, created: false };
    }
    const id = this.#id();
    pr.issueComments.push({ id, author: this.#seed.account, body, createdAt: this.#now().toISOString() });
    return { id, created: true };
  }

  async publishReview(repo: string, number: number, input: ReviewInput): Promise<ReviewResult | null> {
    this.#maybeFail();
    const parsed = ReviewInputSchema.parse(input);
    const pr = this.#pull(repo, number);
    if (!pr) return null;
    const skipped: SkippedComment[] = [];
    const skip = (c: { path: string; line: number }, reason: SkippedComment['reason']) =>
      skipped.push({ path: c.path, line: c.line, reason });
    if (pr.headSha !== parsed.headSha) {
      for (const c of parsed.comments) skip(c, 'stale_head');
      return { reviewId: null, posted: 0, skipped };
    }
    const comments: RecordedReview['comments'] = [];
    for (const c of parsed.comments) {
      const file = pr.files.find((f) => f.path === c.path);
      if (!file || !commentableLines(file.patch ?? '').has(c.line)) skip(c, 'not_in_diff');
      else if (
        pr.reviewComments.some(
          (old) =>
            old.author === this.#seed.account &&
            old.path === c.path &&
            old.line === c.line &&
            isSameInlineComment(old.body, c.body),
        ) ||
        comments.some((x) => x.path === c.path && x.line === c.line && isSameInlineComment(x.body, c.body))
      )
        skip(c, 'duplicate');
      else if (comments.length === MAX_REVIEW_COMMENTS) skip(c, 'too_many');
      else comments.push({ path: c.path, line: c.line, body: inlineCommentBody(c.body, parsed.actor) });
    }
    if (comments.length === 0) return { reviewId: null, posted: 0, skipped };
    const createdAt = this.#now().toISOString();
    for (const c of comments) {
      pr.reviewComments.push({ id: this.#id(), author: this.#seed.account, ...c, createdAt });
    }
    this.#reviews.push({
      repo: pr.repo,
      number,
      event: 'COMMENT',
      headSha: parsed.headSha,
      body: reviewBody(parsed.actor),
      comments,
    });
    return { reviewId: this.#id(), posted: comments.length, skipped };
  }

  /** Repo names ignore letter case, as they do on GitHub. */
  #repo(repo: string): SeedRepo | null {
    if (!isRepo(repo)) return null;
    return this.#seed.repos.find((r) => r.repo.toLowerCase() === repo.toLowerCase()) ?? null;
  }

  #repoAt(repo: string, ref: string): SeedRepo | null {
    const found = this.#repo(repo);
    return found && isRef(ref) && seedRefs(found).has(ref) ? found : null;
  }

  #pull(repo: string, number: number): SeedPullRequest | null {
    if (!isPullNumber(number)) return null;
    return this.#repo(repo)?.pullRequests.find((pr) => pr.number === number) ?? null;
  }

  #comment(comment: SeedComment): Comment {
    return { ...structuredClone(comment), own: comment.author === this.#seed.account };
  }

  #id(): string {
    const id = this.#nextId;
    this.#nextId += 1;
    return String(id);
  }

  #maybeFail(): void {
    if (this.#failNext) {
      this.#failNext = false;
      throw new PortUnavailableError('source-control');
    }
  }
}

function pullRequestOf(seed: SeedPullRequest): PullRequest {
  const {
    files: _files,
    issueComments: _issue,
    reviewComments: _review,
    reviewers: _reviewers,
    ...pullRequest
  } = seed;
  return structuredClone(pullRequest);
}

const sha = (digit: string): string => digit.repeat(40);

/**
 * Source control for the insurer example in sample-data.ts: one pull request per task of CLAIM-1, in the
 * repos those tasks name. Invented, like the tracker data. The addresses use a reserved example domain.
 */
export function sampleSourceControl(options: { release?: boolean } = {}): SourceControlSeed {
  const seed = writtenSourceControl();
  if (options.release === true) addReleaseSample(seed);
  return seed;
}

/**
 * What the release module's demo adds, to go with the tracker's release sample: the two app
 * changes of the first claims slice are merged, each with the commit its merge made, and the
 * claims service can say which commits lie between the last release's tag and this one's. Only
 * added when asked for, so the sample is otherwise exactly what it was.
 */
function addReleaseSample(seed: SourceControlSeed): void {
  const merged: Record<string, string> = {
    'insurer/ios-app#17': sha('d'),
    'insurer/android-app#9': sha('e'),
  };
  for (const repo of seed.repos) {
    for (const pr of repo.pullRequests) {
      const commit = merged[`${repo.repo}#${pr.number}`];
      if (commit === undefined) continue;
      pr.state = 'merged';
      pr.mergeCommitSha = commit;
    }
    if (repo.repo === 'insurer/claims-service') {
      repo.comparisons = [
        {
          base: 'v2026.10',
          head: 'v2026.11',
          commits: [
            {
              sha: `5f3a9c1${'0'.repeat(33)}`,
              title: 'CLAIM-12 Submit claim endpoint behind the claims.submit flag',
              author: 'Sam Reyes',
            },
            {
              sha: `7c21e4b${'0'.repeat(33)}`,
              title: 'CLAIM-6 Attach a photo to a claim, switched off',
              author: 'Sam Reyes',
            },
            {
              sha: `9be2d07${'0'.repeat(33)}`,
              title: 'Raise the upload size limit for receipts',
              author: 'Mina Okoye',
            },
          ],
        },
      ];
    }
  }
}

function writtenSourceControl(): SourceControlSeed {
  const pull = (
    repo: string,
    number: number,
    fields: Partial<SeedPullRequest> & Pick<SeedPullRequest, 'title' | 'headRef' | 'headSha' | 'author'>,
  ): SeedPullRequest => ({
    repo,
    number,
    body: '',
    state: 'open',
    draft: false,
    baseRef: 'main',
    url: `https://git.insurer.example/${repo}/pull/${number}`,
    updatedAt: '2026-11-20T04:00:00.000Z',
    files: [],
    issueComments: [],
    reviewComments: [],
    ...fields,
    // A merged pull request of the sample says when it was merged, as a real system does: when
    // it last changed, unless it says another time.
    ...(fields.state === 'merged'
      ? { mergedAt: fields.mergedAt ?? fields.updatedAt ?? '2026-11-20T04:00:00.000Z' }
      : {}),
  });

  const claimsService: SeedRepo = {
    repo: 'insurer/claims-service',
    defaultBranch: 'main',
    // For a demo of the Team board's top row: the main line went red, and two merges followed.
    mainLine: {
      branch: 'main',
      commits: [
        {
          sha: `d4${'0'.repeat(38)}`,
          title: 'Show the claim reference on the receipt',
          at: '2026-11-22T06:10:00Z',
          build: 'red',
        },
        {
          sha: `d3${'0'.repeat(38)}`,
          title: 'Retry the photo upload once',
          at: '2026-11-21T23:40:00Z',
          build: 'red',
        },
        {
          sha: `d2${'0'.repeat(38)}`,
          title: 'Move the queue client to the shared library',
          at: '2026-11-21T03:15:00Z',
          build: 'red',
        },
        {
          sha: `d1${'0'.repeat(38)}`,
          title: 'Record when a claim was submitted',
          at: '2026-11-20T04:00:00Z',
          build: 'green',
        },
      ],
    },
    files: {
      '.rangefinder/architecture.md':
        '# Architecture\n\n' +
        '- Every endpoint goes through the route table in `src/routes.ts`.\n' +
        '- The claims table is changed only by a migration under `migrations/`.\n' +
        '- Photos are stored by the document service, never in this database.\n',
      '.rangefinder/simplest-approach.md':
        '# Simplest approach\n\nReuse the existing queue for the claims team before adding anything new.\n',
      '.github/CODEOWNERS': '* @insurer/claims\n/migrations/ @insurer/data\n',
      'README.md': '# claims-service\n\nRecords claims and puts them in the claims team queue.\n',
      'src/routes.ts':
        "import { getClaim } from './claims/get.js';\n" +
        "import { submitClaim } from './claims/submit.js';\n",
    },
    // Who changed what lately, newest first: what a reviewer is suggested from when a plan is approved.
    history: [
      { path: 'src/claims/submit.ts', author: 'Tom Okafor', login: 'tom-okafor' },
      { path: 'migrations/0007_claims.sql', author: 'Priya Nair', login: 'priya-nair' },
      { path: 'src/claims/get.ts', author: 'Priya Nair', login: 'priya-nair' },
      { path: 'migrations/0006_policies.sql', author: 'Tom Okafor', login: 'tom-okafor' },
      { path: 'migrations/0005_customers.sql', author: 'Tom Okafor', login: 'tom-okafor' },
      { path: 'src/routes.ts', author: 'Priya Nair', login: 'priya-nair' },
    ],
    pullRequests: [
      pull('insurer/claims-service', 41, {
        title: 'CLAIM-11 Data change: claims table',
        body: 'Adds the claims table. No reads or writes yet.',
        author: 'priya-nair',
        // The reviewer named when the plan was approved was asked, and has reviewed.
        reviewers: { requested: [], reviewed: ['tom-okafor'] },
        state: 'merged',
        headRef: 'CLAIM-11-claims-table',
        headSha: sha('a'),
        updatedAt: '2026-11-17T02:30:00.000Z',
        files: [
          {
            path: 'migrations/0007_claims.sql',
            status: 'added',
            additions: 3,
            deletions: 0,
            patch:
              '@@ -0,0 +1,3 @@\n+CREATE TABLE claims (\n+  id uuid PRIMARY KEY, policy_id uuid NOT NULL, item text NOT NULL\n+);',
          },
        ],
      }),
      pull('insurer/claims-service', 42, {
        title: 'CLAIM-12 Backend change: submit claim endpoint',
        body: 'Adds POST /claims. The claim is recorded and put in the claims team queue.',
        author: 'tom-okafor',
        headRef: 'CLAIM-12-submit-claim',
        headSha: sha('b'),
        updatedAt: '2026-11-20T21:15:00.000Z',
        files: [
          {
            path: 'src/claims/submit.ts',
            status: 'added',
            additions: 5,
            deletions: 0,
            patch:
              '@@ -0,0 +1,5 @@\n' +
              '+export async function submitClaim(claim: NewClaim): Promise<Receipt> {\n' +
              '+  const saved = await claims.insert(claim);\n' +
              '+  await claimsQueue.add(saved.id);\n' +
              '+  return { id: saved.id };\n' +
              '+}',
          },
          {
            path: 'src/routes.ts',
            status: 'modified',
            additions: 1,
            deletions: 0,
            patch:
              '@@ -10,3 +10,4 @@ export const routes = [\n' +
              "   route('GET', '/claims/:id', getClaim),\n" +
              "+  route('POST', '/claims', submitClaim),\n" +
              "   route('GET', '/health', health),\n" +
              ' ];',
          },
        ],
        issueComments: [
          {
            id: '5001',
            author: 'priya-nair',
            body: 'Does this need the migration from CLAIM-11 to be deployed first?',
            createdAt: '2026-11-20T05:00:00.000Z',
          },
          {
            // Somebody else quoting the marker. It must never be taken for Rangefinder's own comment.
            id: '5002',
            author: 'tom-okafor',
            body: '<!-- rangefinder:summary -->\nKeeping my own notes here, please do not overwrite.',
            createdAt: '2026-11-20T06:00:00.000Z',
          },
        ],
        reviewComments: [
          {
            id: '6001',
            author: 'priya-nair',
            body: 'What happens if the queue is down?',
            path: 'src/claims/submit.ts',
            line: 3,
            createdAt: '2026-11-20T05:30:00.000Z',
          },
        ],
      }),
      pull('insurer/claims-service', 43, {
        // Mentions a longer key, in the description only: a search for CLAIM-12 must not find it.
        title: 'Tidy claim reference numbers',
        body: 'Part of CLAIM-121.',
        author: 'priya-nair',
        headRef: 'tidy-reference-numbers',
        headSha: sha('c'),
        updatedAt: '2026-11-19T03:00:00.000Z',
      }),
      pull('insurer/claims-service', 44, {
        // Mentions its task only in the branch name, in lower case.
        title: 'Fix the flaky queue test',
        author: 'tom-okafor',
        state: 'closed',
        headRef: 'fix/claim-12-flaky-queue-test',
        headSha: sha('d'),
        updatedAt: '2026-11-18T23:00:00.000Z',
      }),
    ],
  };

  const iosApp: SeedRepo = {
    repo: 'insurer/ios-app',
    defaultBranch: 'main',
    files: { 'README.md': '# ios-app\n' },
    pullRequests: [
      pull('insurer/ios-app', 17, {
        title: 'CLAIM-13 iOS change: claim form and photo',
        body: 'The claim form, with a photo of the receipt taken in the app.',
        author: 'mei-tanaka',
        headRef: 'CLAIM-13-claim-form',
        headSha: sha('e'),
        updatedAt: '2026-11-20T08:40:00.000Z',
      }),
    ],
  };

  const androidApp: SeedRepo = {
    repo: 'insurer/android-app',
    defaultBranch: 'main',
    files: { 'README.md': '# android-app\n' },
    pullRequests: [
      pull('insurer/android-app', 9, {
        title: 'CLAIM-14 Android change: claim form and photo',
        author: 'sam-adeyemi',
        draft: true,
        headRef: 'CLAIM-14-claim-form',
        headSha: sha('f'),
        updatedAt: '2026-11-20T09:10:00.000Z',
      }),
    ],
  };

  return { account: 'rangefinder-bot', repos: [claimsService, iosApp, androidApp] };
}
