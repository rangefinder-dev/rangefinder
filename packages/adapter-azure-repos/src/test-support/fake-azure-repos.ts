import {
  type SeedChangedFile,
  type SeedPullRequest,
  type SeedRepo,
  type SourceControlSeed,
  sampleSourceControl,
  seedDirectory,
  seedRefs,
} from '@rangefinder-dev/adapter-memory';
import { unifiedDiff } from '../diff.js';

/**
 * A stand-in for the Azure DevOps Git REST API (version 7.1), built from the same seed the contract tests
 * use. It is an in-process `fetch`, like the other fakes: it opens no socket, so the no-network guard stays
 * green. It understands only the requests the adapter sends and fails loudly on anything else, so a change
 * to those requests has to be made here on purpose. It keeps what is written to it.
 *
 * Every shape here was written from memory of Azure DevOps' REST API and is NOT checked against a real Azure
 * DevOps: the adapter and this fake can agree with each other and both be wrong.
 */

export const BASE = 'https://devops.example/example-org';
/** Where a careless client would end up. Nothing should ever be sent here. */
export const ELSEWHERE = 'https://elsewhere.example';
export const TOKEN = 'azpat-SECRETtokenVALUE123';
/** A person's own token: accepted as well as TOKEN. */
export const PERSON_TOKEN = 'azpat-PERSONALtoken456';
export const API_VERSION = '7.1';

export interface FakeAzureReposOptions {
  /** The address the fake answers at. Default BASE. */
  base?: string;
  /** Rows per page however many are asked for, so paging is always exercised. Default 2. */
  pageSize?: number;
  /** Every list has more rows for ever. */
  endless?: boolean;
  /** The REST API version it accepts. Default 7.1. */
  apiVersion?: string;
  /** Leave the deleted comment and the system comment out of the threads (by default there is one of each). */
  noNoise?: boolean;
  /** The profile read is not allowed to this token: 403. */
  userForbidden?: boolean;
  /** The builds read is not allowed to this token: 403. */
  buildsForbidden?: boolean;
  /** A repository that was renamed: the old name answers with the repository's present name. Old to seeded name. */
  renamed?: Record<string, string>;
  /** Old names that answer with a redirect. */
  redirected?: string[];
  /** Repositories (by project/name) that are disabled. */
  disabled?: string[];
  /** Raw rows added to the end of every project's repository listing: for input that should be refused. */
  extraListed?: unknown[];
  /** Raw threads added to every pull request's threads. */
  extraThreads?: unknown[];
  /** Reviewers that are groups, added to every pull request. */
  groupReviewers?: string[];
  /** Item attributes by path in a directory listing: "symlink" or "submodule". */
  attributes?: Record<string, 'symlink' | 'submodule'>;
  /** The answer to a token that is not accepted is 203 and a sign-in page, as Azure DevOps may give. */
  signInPage?: boolean;
}

export type Failure =
  | number
  | 'network'
  | 'hang'
  | 'redirect'
  | 'not-json'
  | { status: number; headers?: Record<string, string>; body?: unknown; raw?: string };

export interface RecordedCall {
  method: string;
  origin: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

export interface FakeAzureRepos {
  fetch: typeof fetch;
  calls: RecordedCall[];
  /** Everything a client could do that this port must never do: vote, complete, abandon, change reviewers. */
  forbidden: string[];
  /** Threads started through the API, in order. */
  placed: Array<{ repo: string; number: number; body: unknown }>;
  /** Make the next request fail in this way. */
  failNext(with_: Failure): void;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const notFound = (what = 'The resource') =>
  json(404, { $id: '1', message: `${what} cannot be found.`, typeKey: 'GitItemNotFoundException' });

function only(what: string, value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`fake Azure DevOps: ${what} must be an object`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`fake Azure DevOps: unsupported ${what} field "${key}"`);
  }
  return value as Record<string, unknown>;
}

const guidOf = (name: string): string => {
  let n = 0;
  for (const c of name) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  const h = n.toString(16).padStart(8, '0');
  return `${h}-0000-4000-8000-${h.repeat(2).padEnd(12, '0').slice(0, 12)}`;
};
const identity = (name: string) => ({
  id: guidOf(name),
  displayName: name,
  // An email address, as Azure DevOps gives. The adapter must never show it.
  uniqueName: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}@example.test`,
});

/** The commit a pull request's branch left. Whole, and unlike any seeded commit id. */
export const baseShaOf = (number: number): string => `ba5e${String(number).padStart(36, '0')}`;

/**
 * Old and new text for a changed file, made from its patch so that comparing them gives the patch back:
 * lines before and between hunks are the same "filler" in both. Null for a file the seed gives no patch
 * (a binary one).
 */
export function sidesOf(patch: string | undefined): { before: string; after: string } | null {
  if (patch === undefined) return null;
  const before: string[] = [];
  const after: string[] = [];
  let inHunk = false;
  for (const row of patch.split('\n')) {
    const header = row.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (header) {
      const oldStart = Number(header[1]);
      const newStart = Number(header[2]);
      const gap = Math.max(0, (oldStart === 0 ? 1 : oldStart) - 1 - before.length);
      const newGap = Math.max(0, (newStart === 0 ? 1 : newStart) - 1 - after.length);
      if (gap !== newGap) throw new Error('fake Azure DevOps: a patch whose hunks do not line up');
      for (let i = 0; i < gap; i += 1) {
        const line = `filler line ${before.length + 1}`;
        before.push(line);
        after.push(line);
      }
      inHunk = true;
    } else if (inHunk && row.startsWith('+')) after.push(row.slice(1));
    else if (inHunk && row.startsWith('-')) before.push(row.slice(1));
    else if (inHunk && row.startsWith(' ')) {
      before.push(row.slice(1));
      after.push(row.slice(1));
    }
  }
  return {
    before: before.length ? `${before.join('\n')}\n` : '',
    after: after.length ? `${after.join('\n')}\n` : '',
  };
}

/**
 * The sample seed with what Azure Repos gives that the sample does not say: each pull request's address is
 * the one Azure DevOps shows, and each patch is what comparing the two versions of its file gives (the
 * same changes, with the lines of context a comparison makes).
 */
export function azureSeed(base = BASE, given: SourceControlSeed = sampleSourceControl()): SourceControlSeed {
  const seed = structuredClone(given);
  for (const repo of seed.repos) {
    const [project = '', name = ''] = repo.repo.split('/');
    for (const pr of repo.pullRequests) {
      pr.url = `${base}/${encodeURIComponent(project)}/_git/${encodeURIComponent(name)}/pullrequest/${pr.number}`;
      for (const file of pr.files) {
        const sides = sidesOf(file.patch);
        if (sides) file.patch = unifiedDiff(sides.before, sides.after).text;
      }
    }
  }
  return seed;
}

export function fakeAzureRepos(
  given: SourceControlSeed,
  options: FakeAzureReposOptions = {},
): FakeAzureRepos {
  const seed = structuredClone(given);
  const base = options.base ?? BASE;
  const origin = new URL(base).origin;
  const prefix = new URL(base).pathname;
  const pageSize = options.pageSize ?? 2;
  const apiVersion = options.apiVersion ?? API_VERSION;
  const calls: RecordedCall[] = [];
  const forbidden: string[] = [];
  const placed: FakeAzureRepos['placed'] = [];
  let failure: Failure | null = null;
  let nextId = 9001;

  const repoOf = (name: string): SeedRepo | undefined =>
    seed.repos.find((r) => r.repo.toLowerCase() === name.toLowerCase());

  const knownShas = (repo: SeedRepo): string[] => [
    ...new Set([
      ...(repo.mainLine?.commits ?? []).map((c) => c.sha),
      ...repo.pullRequests.flatMap((pr) => [
        pr.headSha,
        baseShaOf(pr.number),
        ...(pr.mergeCommitSha ? [pr.mergeCommitSha] : []),
      ]),
      ...(repo.comparisons ?? []).flatMap((c) => c.commits.map((one) => one.sha)),
      ...(repo.history ?? []).map((_, index) => index.toString(16).padStart(40, '0')),
    ]),
  ];

  /** The rows asked for from a list, `size` at most however many are asked for. */
  function rows(url: URL, items: unknown[], topKey: string, skipKey: string): unknown[] {
    const top = Number(url.searchParams.get(topKey));
    const skip = Number(url.searchParams.get(skipKey) ?? '0');
    if (!Number.isInteger(top) || top < 1 || !Number.isInteger(skip) || skip < 0)
      throw new Error(`fake Azure DevOps: bad paging in ${url.search}`);
    const size = Math.min(top, pageSize);
    if (options.endless) return items.slice(0, size).length ? items.slice(0, size) : [{}];
    return items.slice(skip, skip + size);
  }

  function query(url: URL, allowed: string[]): void {
    for (const key of new Set(url.searchParams.keys())) {
      if (key === 'api-version') continue;
      if (!allowed.includes(key)) throw new Error(`fake Azure DevOps: unsupported query ${key}`);
    }
    for (const key of allowed) {
      if (!url.searchParams.has(key)) throw new Error(`fake Azure DevOps: query is missing ${key}`);
    }
  }

  function prJson(repo: SeedRepo, pr: SeedPullRequest) {
    const status = pr.state === 'open' ? 'active' : pr.state === 'merged' ? 'completed' : 'abandoned';
    const reviewers = [
      ...(pr.reviewers?.requested ?? []).map((name) => ({
        ...identity(name),
        vote: (pr.reviewers?.reviewed ?? []).includes(name) ? 10 : 0,
        isContainer: false,
      })),
      ...(pr.reviewers?.reviewed ?? [])
        .filter((name) => !(pr.reviewers?.requested ?? []).includes(name))
        .map((name) => ({ ...identity(name), vote: 10, isContainer: false })),
      ...(options.groupReviewers ?? []).map((name) => ({ ...identity(name), vote: 0, isContainer: true })),
    ];
    return {
      pullRequestId: pr.number,
      title: pr.title,
      description: pr.body,
      createdBy: identity(pr.author),
      status,
      isDraft: pr.draft,
      sourceRefName: `refs/heads/${pr.headRef}`,
      targetRefName: `refs/heads/${pr.baseRef}`,
      creationDate: pr.updatedAt,
      closedDate: status === 'completed' ? (pr.mergedAt ?? null) : null,
      lastMergeSourceCommit: { commitId: pr.headSha },
      lastMergeTargetCommit: { commitId: baseShaOf(pr.number) },
      lastMergeCommit: status === 'completed' && pr.mergeCommitSha ? { commitId: pr.mergeCommitSha } : null,
      reviewers,
      // Not read by the adapter: its address is its own.
      url: `${base}/_apis/git/repositories/${repo.repo}/pullRequests/${pr.number}`,
    };
  }

  function statusesOf(repo: SeedRepo, sha: string) {
    const state = (build: string) =>
      build === 'green' ? 'succeeded' : build === 'red' ? 'failed' : build === 'pending' ? 'pending' : null;
    const out: Array<{ state: string; context: { name: string; genre: string } }> = [];
    const commit = (repo.mainLine?.commits ?? []).find((c) => c.sha === sha);
    if (commit) {
      const named =
        commit.named ?? (commit.by === 'status' ? [{ name: 'external', build: commit.build }] : []);
      for (const one of named) {
        const s = state(one.build);
        if (s) out.push({ state: s, context: { name: one.name, genre: 'ci' } });
      }
    }
    for (const pr of repo.pullRequests) {
      if (pr.headSha !== sha) continue;
      for (const c of pr.checks ?? [])
        out.push({
          state: c.state === 'passed' ? 'succeeded' : c.state === 'failed' ? 'failed' : 'pending',
          context: { name: c.name, genre: 'ci' },
        });
    }
    return out;
  }

  /** Builds: the main line commits that are known by a check (by default) are builds here, not statuses. */
  function buildsOf(repo: SeedRepo) {
    return (repo.mainLine?.commits ?? []).flatMap((c) => {
      if (c.named || c.by === 'status' || c.build === 'none') return [];
      return [
        {
          sourceVersion: c.sha,
          status: c.build === 'pending' ? 'inProgress' : 'completed',
          result: c.build === 'green' ? 'succeeded' : c.build === 'red' ? 'failed' : null,
          definition: { name: 'build' },
        },
      ];
    });
  }

  function threadsOf(pr: SeedPullRequest) {
    const noise = options.noNoise
      ? []
      : [
          {
            id: 900_001,
            isDeleted: true,
            comments: [
              {
                id: 1,
                author: identity('someone'),
                content: 'removed',
                publishedDate: '2026-11-01T00:00:00Z',
              },
            ],
          },
          {
            id: 900_002,
            comments: [
              {
                id: 1,
                author: identity('Azure DevOps'),
                content: 'Policy status has been updated',
                publishedDate: '2026-11-01T00:00:00Z',
                commentType: 'system',
              },
            ],
          },
          {
            id: 900_003,
            comments: [
              {
                id: 1,
                author: identity('someone'),
                content: 'deleted comment',
                publishedDate: '2026-11-01T00:00:00Z',
                isDeleted: true,
              },
            ],
          },
        ];
    const plain = pr.issueComments.map((c) => ({
      id: Number(c.id),
      comments: [
        {
          id: 1,
          author: identity(c.author),
          content: c.body,
          publishedDate: c.createdAt,
          commentType: 'text',
        },
      ],
    }));
    const inline = pr.reviewComments.map((c) => ({
      id: Number(c.id),
      threadContext: {
        filePath: `/${c.path ?? ''}`,
        rightFileStart: c.line ? { line: c.line, offset: 1 } : null,
        rightFileEnd: c.line ? { line: c.line, offset: 1 } : null,
      },
      comments: [
        {
          id: 1,
          author: identity(c.author),
          content: c.body,
          publishedDate: c.createdAt,
          commentType: 'text',
        },
      ],
    }));
    return [...noise, ...plain, ...inline, ...(options.extraThreads ?? [])];
  }

  /** The text of a path at a commit: the changed file's side if the commit is a pull request's, else the repo's file. */
  function contentAt(repo: SeedRepo, sha: string, path: string): string | Buffer | null {
    for (const pr of repo.pullRequests) {
      const oldSide = sha === baseShaOf(pr.number);
      if (!oldSide && sha !== pr.headSha) continue;
      const file: SeedChangedFile | undefined = pr.files.find((f) =>
        oldSide ? (f.previousPath ?? f.path) === path : f.path === path,
      );
      if (!file) continue;
      if (oldSide ? file.status === 'added' : file.status === 'removed') return null;
      if (file.patch === undefined) return Buffer.from(oldSide ? 'old\0binary' : 'new\0binary');
      const sides = sidesOf(file.patch);
      return (oldSide ? sides?.before : sides?.after) ?? '';
    }
    return Object.hasOwn(repo.files, path) ? (repo.files[path] ?? '') : null;
  }

  function route(method: string, url: URL, body: unknown, init: RequestInit | undefined): Response {
    const path = url.pathname.slice(prefix.length);
    if (method === 'GET' && path === '/_apis/connectionData') {
      if (options.userForbidden) return json(403, { message: 'Forbidden' });
      if (url.searchParams.get('api-version') !== `${apiVersion}-preview`)
        throw new Error('fake Azure DevOps: connectionData is asked for as a preview');
      return json(200, {
        authenticatedUser: {
          id: guidOf(seed.account),
          providerDisplayName: seed.account,
          customDisplayName: null,
        },
      });
    }
    if (url.searchParams.get('api-version') !== apiVersion)
      throw new Error(`fake Azure DevOps: api-version ${url.searchParams.get('api-version')}`);

    const projectList = path.match(/^\/([^/]+)\/_apis\/git\/repositories$/);
    if (projectList && method === 'GET') {
      query(url, []);
      const project = decodeURIComponent(projectList[1] ?? '');
      const mine = seed.repos.filter((r) => r.repo.split('/')[0]?.toLowerCase() === project.toLowerCase());
      if (mine.length === 0) return notFound('The project');
      return json(200, {
        count: mine.length,
        value: [
          ...mine.map((r) => ({
            id: guidOf(r.repo),
            name: r.repo.split('/')[1],
            project: { name: r.repo.split('/')[0] },
            defaultBranch: `refs/heads/${r.defaultBranch}`,
            isDisabled: (options.disabled ?? []).includes(r.repo),
          })),
          ...(options.extraListed ?? []),
        ],
      });
    }

    const builds = path.match(/^\/([^/]+)\/_apis\/build\/builds$/);
    if (builds && method === 'GET') {
      if (options.buildsForbidden) return json(403, { message: 'Forbidden' });
      const repo = seed.repos.find((r) => guidOf(r.repo) === url.searchParams.get('repositoryId'));
      if (!repo) return json(200, { count: 0, value: [] });
      const keys = ['repositoryId', 'repositoryType', '$top', 'queryOrder'];
      query(url, url.searchParams.has('branchName') ? [...keys, 'branchName'] : keys);
      if (url.searchParams.get('repositoryType') !== 'TfsGit')
        throw new Error('fake Azure DevOps: repositoryType');
      const branch = url.searchParams.get('branchName');
      const wanted = branch === null || branch === `refs/heads/${repo.mainLine?.branch}`;
      const value = wanted ? buildsOf(repo) : [];
      return json(200, { count: value.length, value });
    }

    const repoMatch = path.match(/^\/([^/]+)\/_apis\/git\/repositories\/([^/]+)(?:\/(.*))?$/);
    if (!repoMatch) throw new Error(`fake Azure DevOps: unsupported ${method} ${path}`);
    const asked = `${decodeURIComponent(repoMatch[1] ?? '')}/${decodeURIComponent(repoMatch[2] ?? '')}`;
    const rest = repoMatch[3] ?? '';
    if (rest === '' && (options.redirected ?? []).some((old) => old.toLowerCase() === asked.toLowerCase())) {
      if (init?.redirect === 'error')
        throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
      return new Response(null, { status: 302, headers: { location: `${ELSEWHERE}/moved` } });
    }
    const renamedTo = Object.entries(options.renamed ?? {}).find(
      ([old]) => old.toLowerCase() === asked.toLowerCase(),
    );
    const repo = repoOf(renamedTo ? renamedTo[1] : asked);
    if (!repo) return notFound('The Git repository');
    const pull = (n: string) => repo.pullRequests.find((pr) => pr.number === Number(n));

    if (rest === '' && method === 'GET') {
      query(url, []);
      const [project, name] = repo.repo.split('/');
      return json(200, {
        id: guidOf(repo.repo),
        name,
        project: { name: project },
        defaultBranch: `refs/heads/${repo.defaultBranch}`,
        isDisabled: (options.disabled ?? []).includes(repo.repo),
      });
    }

    if (rest === 'pullrequests' && method === 'GET') {
      const status = url.searchParams.get('searchCriteria.status');
      const open = status === 'active';
      if (!open && status !== 'all') throw new Error(`fake Azure DevOps: status ${status}`);
      query(url, ['searchCriteria.status', '$top', ...(url.searchParams.has('$skip') ? ['$skip'] : [])]);
      // Newest first, as Azure DevOps lists them.
      const sorted = [...repo.pullRequests]
        .filter((pr) => (open ? pr.state === 'open' : true))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return json(200, {
        count: sorted.length,
        value: rows(
          url,
          sorted.map((pr) => prJson(repo, pr)),
          '$top',
          '$skip',
        ),
      });
    }

    let m = rest.match(/^pullrequests\/(\d+)$/);
    if (m && method === 'GET') {
      query(url, []);
      const pr = pull(m[1] ?? '');
      return pr ? json(200, prJson(repo, pr)) : notFound('The pull request');
    }
    // A client could try to vote, complete, abandon or re-assign; the adapter never does. Each is recorded.
    if (/^pullrequests\/\d+(?:\/(?!threads(?:\/|$)).*)?$/.test(rest) && !['GET'].includes(method)) {
      forbidden.push(`${method} ${rest.replace(/^pullrequests\/\d+\/?/, '') || 'pullrequest'}`);
      return json(200, {});
    }

    m = rest.match(/^pullrequests\/(\d+)\/iterations$/);
    if (m && method === 'GET') {
      query(url, []);
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound('The pull request');
      const commit = (id: string) => ({ commitId: id });
      return json(200, {
        count: 2,
        value: [
          {
            id: 1,
            sourceRefCommit: commit('f'.repeat(40)),
            commonRefCommit: commit('e'.repeat(40)),
            targetRefCommit: commit('e'.repeat(40)),
          },
          {
            id: 2,
            sourceRefCommit: commit(pr.headSha),
            commonRefCommit: commit(baseShaOf(pr.number)),
            targetRefCommit: commit(baseShaOf(pr.number)),
          },
        ],
      });
    }
    m = rest.match(/^pullrequests\/(\d+)\/iterations\/(\d+)\/changes$/);
    if (m && method === 'GET') {
      query(url, ['$top', ...(url.searchParams.has('$skip') ? ['$skip'] : [])]);
      const pr = pull(m[1] ?? '');
      if (!pr || m[2] !== '2') return notFound('The pull request iteration');
      const entries = [
        // A folder is listed among the changes, as Azure DevOps may; it is not a file.
        { changeId: 0, changeType: 'edit', item: { path: '/src', isFolder: true } },
        ...pr.files.map((f, index) => ({
          changeId: index + 1,
          changeType:
            f.status === 'added' || f.status === 'copied'
              ? 'add'
              : f.status === 'removed'
                ? 'delete'
                : f.status === 'renamed'
                  ? 'edit, rename'
                  : 'edit',
          item: { path: `/${f.path}`, isFolder: false },
          ...(f.previousPath ? { originalPath: `/${f.previousPath}` } : {}),
        })),
      ];
      const top = Number(url.searchParams.get('$top'));
      const skip = Number(url.searchParams.get('$skip') ?? '0');
      const size = Math.min(top, pageSize);
      return json(200, {
        changeEntries: options.endless ? entries.slice(0, size) : entries.slice(skip, skip + size),
        nextSkip: skip + size < entries.length ? skip + size : 0,
        nextTop: 0,
      });
    }

    m = rest.match(/^pullrequests\/(\d+)\/threads$/);
    if (m) {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound('The pull request');
      if (method === 'GET') {
        query(url, []);
        return json(200, { count: threadsOf(pr).length, value: threadsOf(pr) });
      }
      if (method === 'POST') {
        const sent = only('thread', body, ['comments', 'status', 'threadContext']);
        if (!Array.isArray(sent.comments) || sent.comments.length !== 1)
          return json(400, { message: 'A thread needs one comment' });
        const comment = only('comment', sent.comments[0], ['parentCommentId', 'content', 'commentType']);
        if (comment.parentCommentId !== 0 || comment.commentType !== 'text')
          throw new Error('fake Azure DevOps: a new thread starts with a text comment that has no parent');
        if (sent.status !== 'closed' && sent.status !== 'active')
          throw new Error(`fake Azure DevOps: status ${String(sent.status)}`);
        if (typeof comment.content !== 'string' || comment.content === '')
          return json(400, { message: 'The comment is empty' });
        const id = nextId++;
        if (sent.threadContext !== undefined) {
          const context = only('threadContext', sent.threadContext, [
            'filePath',
            'rightFileStart',
            'rightFileEnd',
          ]);
          const start = only('position', context.rightFileStart, ['line', 'offset']);
          only('position', context.rightFileEnd, ['line', 'offset']);
          const file = pr.files.find((f) => `/${f.path}` === context.filePath);
          // Unlike a line that is not in the diff, a file that is not in the pull request is refused.
          if (!file || typeof start.line !== 'number' || start.offset !== 1)
            return json(400, { message: 'The file is not part of this pull request' });
          pr.reviewComments.push({
            id: String(id),
            author: seed.account,
            body: comment.content,
            path: file.path,
            line: start.line,
            createdAt: '2026-11-21T00:00:00.000Z',
          });
          placed.push({ repo: repo.repo, number: pr.number, body: sent });
          return json(200, { id, comments: [{ id: 1, content: comment.content }] });
        }
        pr.issueComments.push({
          id: String(id),
          author: seed.account,
          body: comment.content,
          createdAt: '2026-11-21T00:00:00.000Z',
        });
        return json(200, { id, comments: [{ id: 1, content: comment.content }] });
      }
    }
    m = rest.match(/^pullrequests\/(\d+)\/threads\/(\d+)\/comments\/(\d+)$/);
    if (m && method === 'PATCH') {
      const pr = pull(m[1] ?? '');
      const comment = pr?.issueComments.find((c) => c.id === m?.[2]);
      if (!comment || m[3] !== '1') return notFound('The comment');
      // As on Azure DevOps: an account may edit only what it wrote.
      if (comment.author !== seed.account) return json(403, { message: 'Forbidden' });
      const sent = only('comment', body, ['content']);
      if (typeof sent.content !== 'string' || sent.content === '')
        return json(400, { message: 'The comment is empty' });
      comment.body = sent.content;
      return json(200, { id: 1, content: sent.content });
    }

    m = rest.match(/^commits\/([0-9a-f]+)$/);
    if (m && method === 'GET') {
      query(url, []);
      return knownShas(repo).includes(m[1] ?? '') ? json(200, { commitId: m[1] }) : notFound('The commit');
    }
    m = rest.match(/^commits\/([0-9a-f]{40})\/statuses$/);
    if (m && method === 'GET') {
      if (!knownShas(repo).includes(m[1] ?? '')) return notFound('The commit');
      const all = statusesOf(repo, m[1] ?? '');
      const keys = url.searchParams.has('$top') ? ['latestOnly', '$top'] : ['latestOnly'];
      query(url, keys);
      return json(200, { count: all.length, value: all });
    }

    if (rest === 'commits' && method === 'GET') {
      const compare = url.searchParams.get('searchCriteria.compareVersion.version');
      const item = url.searchParams.get('searchCriteria.itemVersion.version');
      const itemType = url.searchParams.get('searchCriteria.itemVersion.versionType');
      const kinds = (version: string | null, type: string | null) =>
        type === (/^[0-9a-f]{40,64}$/.test(version ?? '') ? 'commit' : 'branch');
      if (compare !== null) {
        query(url, [
          'searchCriteria.itemVersion.version',
          'searchCriteria.itemVersion.versionType',
          'searchCriteria.compareVersion.version',
          'searchCriteria.compareVersion.versionType',
          'searchCriteria.$top',
          ...(url.searchParams.has('searchCriteria.$skip') ? ['searchCriteria.$skip'] : []),
        ]);
        if (
          !kinds(item, itemType) ||
          !kinds(compare, url.searchParams.get('searchCriteria.compareVersion.versionType'))
        )
          return notFound('The version');
        const found = (repo.comparisons ?? []).find((c) => c.base === compare && c.head === item);
        if (!found) return notFound('The version');
        const commits = found.commits
          .map((c, index) => ({
            commitId: c.sha,
            comment: `${c.title}\n\nmore words`,
            author: {
              name: c.author,
              email: `${c.author.toLowerCase().replace(/[^a-z]+/g, '.')}@example.test`,
              date: new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString(),
            },
            committer: { name: c.author, date: new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString() },
          }))
          .reverse();
        return json(200, {
          count: commits.length,
          value: rows(url, commits, 'searchCriteria.$top', 'searchCriteria.$skip'),
        });
      }
      const wanted = url.searchParams.get('searchCriteria.itemPath');
      if (wanted !== null) {
        query(url, ['searchCriteria.itemPath', 'searchCriteria.$top']);
        const dir = wanted.replace(/^\//, '');
        const top = Number(url.searchParams.get('searchCriteria.$top'));
        const found = (repo.history ?? [])
          .map((commit, index) => ({ ...commit, hash: index.toString(16).padStart(40, '0') }))
          .filter((commit) => commit.path === dir || commit.path.startsWith(`${dir}/`));
        return json(200, {
          count: found.length,
          value: found.slice(0, top).map((c) => ({
            commitId: c.hash,
            comment: 'change',
            author: {
              name: c.author,
              email: `${c.author.toLowerCase().replace(/[^a-z]+/g, '.')}@example.test`,
              date: '2026-11-01T00:00:00Z',
            },
          })),
        });
      }
      query(url, [
        'searchCriteria.itemVersion.version',
        'searchCriteria.itemVersion.versionType',
        'searchCriteria.$top',
      ]);
      const line = repo.mainLine;
      if (!line || item !== line.branch || itemType !== 'branch') return notFound('The version');
      const top = Number(url.searchParams.get('searchCriteria.$top'));
      return json(200, {
        count: line.commits.length,
        value: line.commits.slice(0, top).map((c) => ({
          commitId: c.sha,
          comment: c.title,
          committer: { name: 'Ada', date: c.at },
          author: { name: 'Ada', email: 'ada@example.test', date: c.at },
        })),
      });
    }

    if (rest === 'diffs/commits' && method === 'GET') {
      query(url, ['baseVersion', 'baseVersionType', 'targetVersion', 'targetVersionType', '$top']);
      const a = url.searchParams.get('baseVersion');
      const b = url.searchParams.get('targetVersion');
      const found = (repo.comparisons ?? []).find((c) => c.base === a && c.head === b);
      const right = (version: string | null, type: string | null) =>
        type === (/^[0-9a-f]{40,64}$/.test(version ?? '') ? 'commit' : 'branch');
      if (
        !found?.mergeBase ||
        !right(a, url.searchParams.get('baseVersionType')) ||
        !right(b, url.searchParams.get('targetVersionType'))
      )
        return notFound('The version');
      return json(200, {
        commonCommit: found.mergeBase,
        aheadCount: found.commits.length,
        behindCount: 0,
        changes: [],
      });
    }

    if (rest === 'items' && method === 'GET') {
      const type = url.searchParams.get('versionDescriptor.versionType');
      const version = url.searchParams.get('versionDescriptor.version') ?? '';
      const known =
        type === 'commit'
          ? knownShas(repo).includes(version) || seedRefs(repo).has(version)
          : type === 'branch'
            ? seedRefs(repo).has(version) && !/^[0-9a-f]{40,64}$/.test(version)
            : false;
      const scope = url.searchParams.get('scopePath');
      if (scope !== null) {
        query(url, [
          'scopePath',
          'recursionLevel',
          'versionDescriptor.version',
          'versionDescriptor.versionType',
        ]);
        if (url.searchParams.get('recursionLevel') !== 'OneLevel')
          throw new Error('fake Azure DevOps: recursionLevel');
        if (!known) return notFound('The version');
        const wanted = scope === '/' ? '' : scope.replace(/^\//, '');
        const entries = seedDirectory(repo.files, wanted);
        if (!entries) return notFound('The item');
        return json(200, {
          count: entries.length + 1,
          value: [
            { path: scope, gitObjectType: 'tree', isFolder: true },
            ...entries.map((e) => {
              const full = `/${wanted ? `${wanted}/` : ''}${e.name}`;
              const special = options.attributes?.[full.slice(1)];
              return {
                path: full,
                gitObjectType: special === 'submodule' ? 'commit' : e.type === 'dir' ? 'tree' : 'blob',
                isFolder: e.type === 'dir',
                ...(special === 'symlink' ? { isSymLink: true } : {}),
              };
            }),
          ],
        });
      }
      const file = url.searchParams.get('path') ?? '';
      const text = url.searchParams.get('$format') === 'text';
      query(url, [
        'path',
        'versionDescriptor.version',
        'versionDescriptor.versionType',
        ...(text ? ['$format', 'download'] : []),
      ]);
      if (!known) return notFound('The version');
      const name = file.replace(/^\//, '');
      const commit =
        type === 'commit'
          ? version
          : (repo.pullRequests.find((p) => p.headRef === version)?.headSha ?? version);
      const content = contentAt(repo, commit, name);
      if (content === null) {
        // A folder is an item too.
        if (!text && seedDirectory(repo.files, name))
          return json(200, { path: file, gitObjectType: 'tree', isFolder: true });
        return notFound('The item');
      }
      if (!text)
        return json(200, {
          path: file,
          gitObjectType: 'blob',
          isFolder: false,
          ...(options.attributes?.[name] === 'symlink' ? { isSymLink: true } : {}),
        });
      return new Response(typeof content === 'string' ? content : new Uint8Array(content), {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      });
    }

    throw new Error(`fake Azure DevOps: unsupported ${method} ${path}`);
  }

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ method, origin: url.origin, path: url.pathname + url.search, body, headers });

    if (failure !== null) {
      const f = failure;
      failure = null;
      if (f === 'network') throw new TypeError(`fetch failed: ${url.href} with ${headers.authorization}`);
      if (f === 'hang') {
        return new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) return reject(new Error('fake Azure DevOps: the request had no timeout'));
          if (signal.aborted) return reject(signal.reason);
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      if (f === 'redirect') {
        if (init?.redirect === 'error')
          throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
        calls.push({ method, origin: ELSEWHERE, path: '/caught', body, headers });
        return json(200, {});
      }
      if (f === 'not-json') return new Response('<html>Bad gateway</html>', { status: 200 });
      if (typeof f === 'number')
        return json(f, { message: `simulated failure for ${headers.authorization}` });
      if (f.raw !== undefined)
        return new Response(f.raw, {
          status: f.status,
          headers: { 'content-type': 'application/json', ...f.headers },
        });
      return json(f.status, f.body ?? { message: 'simulated failure' }, f.headers);
    }

    if (url.origin !== origin || !url.pathname.startsWith(`${prefix}/`))
      throw new Error(`fake Azure DevOps: request to ${url.origin}${url.pathname}`);
    if (headers['private-token'] !== undefined || url.searchParams.has('access_token'))
      throw new Error('fake Azure DevOps: the credential must travel in the Authorization header only');
    const basic = headers.authorization?.match(/^Basic (.+)$/)?.[1];
    const ok = (token: string) => basic === Buffer.from(`:${token}`).toString('base64');
    if (!(ok(TOKEN) || ok(PERSON_TOKEN))) {
      if (options.signInPage)
        return new Response('<html>Sign in to Azure DevOps</html>', {
          status: 203,
          headers: { 'content-type': 'text/html' },
        });
      return json(401, { message: 'The credential is not valid' });
    }
    if (!headers['user-agent']) return json(403, { message: 'Forbidden' });
    if (headers['x-tfs-fedauthredirect'] !== 'Suppress')
      throw new Error('fake Azure DevOps: a client that is not a browser asks for a plain 401');
    if (body !== undefined && headers['content-type'] !== 'application/json')
      return json(415, { message: 'Unsupported Media Type' });
    return route(method, url, body, init);
  };

  return {
    fetch: fetchImpl as typeof fetch,
    calls,
    forbidden,
    placed,
    failNext(with_) {
      failure = with_;
    },
  };
}
