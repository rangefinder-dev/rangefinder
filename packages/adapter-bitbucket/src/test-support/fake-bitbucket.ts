import {
  type SeedPullRequest,
  type SeedRepo,
  type SourceControlSeed,
  seedDiff,
  seedDirectory,
  seedRefs,
} from '@rangefinder-dev/adapter-memory';
import { commentableLines } from '@rangefinder-dev/ports';

/**
 * A stand-in for Bitbucket Cloud's REST API 2.0, built from the same seed the contract tests use. It
 * is an in-process `fetch`, like the other fakes: it opens no socket, so the no-network guard stays
 * green. It understands only the requests the adapter sends and fails loudly on anything else, so a
 * change to those requests has to be made here on purpose. It keeps what is written to it.
 *
 * Every shape here was written from memory of Bitbucket Cloud's REST API and is NOT checked against a
 * real Bitbucket: the adapter and this fake can agree with each other and both be wrong.
 */

export const BASE = 'https://bitbucket.example/2.0';
/** Where a careless client would end up. Nothing should ever be sent here. */
export const ELSEWHERE = 'https://elsewhere.example';
export const TOKEN = 'bbat-SECRETtokenVALUE123';
/** A person's own token: accepted as well as TOKEN. */
export const PERSON_TOKEN = 'bbat-PERSONALtoken456';
/** An app password, accepted with USERNAME in HTTP basic authentication. */
export const APP_PASSWORD = 'app-SECRETpasswordVALUE789';
export const USERNAME = 'ci-account';

export interface FakeBitbucketOptions {
  /** The address the fake answers at. Default BASE. */
  base?: string;
  /** Items per page, however many are asked for, so paging is always exercised. */
  pageSize?: number;
  /** Every list says there is another page, for ever. */
  endless?: boolean;
  /** The address of the next page points to this origin instead of the API's own. */
  nextOrigin?: string;
  /** Commit ids in pull requests are whole (by default they are the short form Bitbucket shows). */
  fullHashes?: boolean;
  /** As some answers may be for a directory that is not there: 200 and an empty list, not 404. */
  emptyForMissingTree?: boolean;
  /** Leave a deleted comment out of the comments (by default there is one, to be ignored). */
  noDeletedComments?: boolean;
  /** GET /user is not allowed to this credential (as a repository access token may be): 403. */
  userForbidden?: boolean;
  /** The workspace member listing is not allowed (it takes an admin): 403. */
  permissionsForbidden?: boolean;
  /** A repository that was renamed: the old name answers 200 with the repository's present name. Old to seeded name. */
  renamed?: Record<string, string>;
  /** Old names that answer with a redirect, as a moved repository does. */
  redirected?: string[];
  /** Workspace members, as /workspaces/:slug/permissions shows them. No email is ever given. */
  members?: Record<string, Array<{ nickname: string; displayName: string; permission: string }>>;
  /** Raw rows added to the end of every repository listing: for input Bitbucket should never send, to be refused. */
  extraListed?: unknown[];
  /** Raw comments added to every pull request's comments (replies, deleted ones, odd shapes). */
  extraComments?: unknown[];
  /** Entry attributes by path in a directory listing, such as ["link"] or ["subrepository"]. */
  attributes?: Record<string, string[]>;
  /** "huge": the diff endpoint answers with far more than maxDiffBytes. */
  diffAnswer?: 'normal' | 'huge';
}

export type Failure =
  | number
  /** The request throws, with the address and the secret in the message, as a careless library might. */
  | 'network'
  /** Nothing comes back until the caller gives up. */
  | 'hang'
  /** Bitbucket answers with a redirect to another site. */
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

export interface FakeBitbucket {
  fetch: typeof fetch;
  calls: RecordedCall[];
  /** Everything a client could do that this port must never do: approve, decline, merge. Always empty for the adapter. */
  forbidden: string[];
  /** Inline comments that were started through the API, in order. */
  placed: Array<{ repo: string; number: number; body: unknown }>;
  /** Make the next request fail in this way. */
  failNext(with_: Failure): void;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const hex = (n: number): string => n.toString(16).padStart(40, '0');
const notFound = () => json(404, { type: 'error', error: { message: 'Resource not found' } });

function only(what: string, value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`fake Bitbucket: ${what} must be an object`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`fake Bitbucket: unsupported ${what} field "${key}"`);
  }
  return value as Record<string, unknown>;
}

const user = (nickname: string) => ({
  type: 'user',
  nickname,
  display_name: nickname,
  uuid: `{${nickname.toLowerCase().replace(/[^a-z0-9]/g, '-')}}`,
});

export function fakeBitbucket(given: SourceControlSeed, options: FakeBitbucketOptions = {}): FakeBitbucket {
  const seed = structuredClone(given);
  const base = options.base ?? BASE;
  const origin = new URL(base).origin;
  const prefix = new URL(base).pathname;
  const pageSize = options.pageSize ?? 2;
  const calls: RecordedCall[] = [];
  const forbidden: string[] = [];
  const placed: FakeBitbucket['placed'] = [];
  let failure: Failure | null = null;
  let nextId = 9001;

  const repoOf = (name: string): SeedRepo | undefined =>
    seed.repos.find((r) => r.repo.toLowerCase() === name.toLowerCase());
  /** Bitbucket shows a pull request's commits by twelve characters. */
  const short = (sha: string): string => (options.fullHashes ? sha : sha.slice(0, 12));
  const BASE_SHA = 'b'.repeat(40);

  /** Every commit id the repo knows, to resolve a short one. */
  const knownShas = (repo: SeedRepo): string[] => [
    ...new Set([
      BASE_SHA,
      ...(repo.mainLine?.commits ?? []).map((c) => c.sha),
      ...repo.pullRequests.flatMap((pr) => [pr.headSha, ...(pr.mergeCommitSha ? [pr.mergeCommitSha] : [])]),
      ...(repo.comparisons ?? []).flatMap((c) => c.commits.map((one) => one.sha)),
      ...(repo.history ?? []).map((_, index) => hex(index)),
    ]),
  ];
  function resolve(repo: SeedRepo, prefixOf: string): string | null {
    const found = knownShas(repo).filter((sha) => sha.startsWith(prefixOf));
    if (found.length > 1) throw new Error(`fake Bitbucket: ${prefixOf} is ambiguous in the seed`);
    return found[0] ?? null;
  }

  function page(
    url: URL,
    items: unknown[],
    allowed: Record<string, string | string[]>,
    defaultLen?: number,
  ): Response {
    const pagelen = Number(url.searchParams.get('pagelen') ?? defaultLen);
    const number = Number(url.searchParams.get('page') ?? '1');
    if (
      !Number.isInteger(pagelen) ||
      pagelen < 1 ||
      pagelen > 100 ||
      !Number.isInteger(number) ||
      number < 1
    ) {
      throw new Error(`fake Bitbucket: bad paging in ${url.search}`);
    }
    for (const key of new Set(url.searchParams.keys())) {
      if (key === 'pagelen' || key === 'page') continue;
      const want = allowed[key];
      const got = url.searchParams.getAll(key);
      if (want === undefined || JSON.stringify([want].flat()) !== JSON.stringify(got))
        throw new Error(`fake Bitbucket: unsupported query ${key}=${got.join(',')}`);
    }
    for (const key of Object.keys(allowed)) {
      if (!url.searchParams.has(key)) throw new Error(`fake Bitbucket: query is missing ${key}`);
    }
    const size = Math.min(pagelen, pageSize);
    const start = options.endless ? 0 : (number - 1) * size;
    const more = options.endless || start + size < items.length;
    const nextUrl = new URL(url.href);
    nextUrl.searchParams.set('page', String(number + 1));
    // The pages after the first are given as addresses, as Bitbucket does.
    const next = more
      ? options.nextOrigin
        ? `${options.nextOrigin}${nextUrl.pathname}${nextUrl.search}`
        : nextUrl.href
      : undefined;
    return json(200, {
      pagelen: size,
      page: number,
      size: items.length,
      values: items.slice(start, start + size),
      ...(next ? { next } : {}),
    });
  }

  function prJson(repo: SeedRepo, pr: SeedPullRequest) {
    const state = pr.state === 'open' ? 'OPEN' : pr.state === 'merged' ? 'MERGED' : 'DECLINED';
    return {
      type: 'pullrequest',
      id: pr.number,
      title: pr.title,
      description: pr.body,
      author: user(pr.author),
      state,
      draft: pr.draft,
      source: { branch: { name: pr.headRef }, commit: { hash: short(pr.headSha) } },
      destination: { branch: { name: pr.baseRef }, commit: { hash: short(BASE_SHA) } },
      links: { html: { href: pr.url } },
      updated_on: pr.updatedAt,
      closed_on: state === 'MERGED' ? (pr.mergedAt ?? null) : null,
      merge_commit: state === 'MERGED' && pr.mergeCommitSha ? { hash: short(pr.mergeCommitSha) } : null,
      reviewers: (pr.reviewers?.requested ?? []).map(user),
      participants: (pr.reviewers?.reviewed ?? []).map((name) => ({
        user: user(name),
        role: 'REVIEWER',
        approved: true,
        state: 'approved',
      })),
      _repo: repo.repo,
    };
  }

  /** The build statuses the seed implies, for each commit that has any. */
  function statusesOf(repo: SeedRepo, sha: string) {
    const state = (build: string) =>
      build === 'green'
        ? 'SUCCESSFUL'
        : build === 'red'
          ? 'FAILED'
          : build === 'pending'
            ? 'INPROGRESS'
            : null;
    const out: Array<{ key: string; name: string; state: string }> = [];
    const commit = (repo.mainLine?.commits ?? []).find((c) => c.sha === sha);
    if (commit) {
      for (const one of commit.named ?? [
        { name: commit.by === 'status' ? 'external' : 'build', build: commit.build },
      ]) {
        const s = state(one.build);
        if (s) out.push({ key: one.name, name: one.name, state: s });
      }
    }
    for (const pr of repo.pullRequests) {
      if (pr.headSha !== sha) continue;
      for (const c of pr.checks ?? [])
        out.push({
          key: c.name,
          name: c.name,
          state: c.state === 'passed' ? 'SUCCESSFUL' : c.state === 'failed' ? 'FAILED' : 'INPROGRESS',
        });
    }
    return out;
  }

  function commentRows(pr: SeedPullRequest) {
    const deleted = options.noDeletedComments
      ? []
      : [
          {
            id: 900_001,
            content: { raw: 'removed' },
            user: user('someone'),
            created_on: '2026-11-01T00:00:00.000Z',
            deleted: true,
          },
        ];
    const plain = pr.issueComments.map((c) => ({
      id: Number(c.id),
      content: { raw: c.body },
      user: user(c.author),
      created_on: c.createdAt,
      deleted: false,
    }));
    const inline = pr.reviewComments.map((c) => ({
      id: Number(c.id),
      content: { raw: c.body },
      user: user(c.author),
      created_on: c.createdAt,
      deleted: false,
      inline: { path: c.path ?? null, to: c.line ?? null, from: null },
    }));
    return [...deleted, ...plain, ...inline, ...(options.extraComments ?? [])];
  }

  function route(method: string, url: URL, body: unknown, init: RequestInit | undefined): Response {
    const path = url.pathname.slice(prefix.length);
    if (method === 'GET' && path === '/user') {
      if (options.userForbidden) return json(403, { type: 'error', error: { message: 'Forbidden' } });
      return json(200, { ...user(seed.account), account_id: '1' });
    }
    const workspace = path.match(/^\/workspaces\/([^/]+)\/permissions$/);
    if (workspace && method === 'GET') {
      const name = decodeURIComponent(workspace[1] ?? '');
      if (!seed.repos.some((r) => r.repo.split('/')[0]?.toLowerCase() === name.toLowerCase()))
        return notFound();
      if (options.permissionsForbidden) return json(403, { type: 'error', error: { message: 'Forbidden' } });
      return page(
        url,
        (options.members?.[name] ?? []).map((m) => ({
          type: 'workspace_membership',
          permission: m.permission,
          user: { type: 'user', nickname: m.nickname, display_name: m.displayName, uuid: `{${m.nickname}}` },
        })),
        { q: 'permission="owner"' },
      );
    }
    const listing = path.match(/^\/repositories\/([^/]+)$/);
    if (listing && method === 'GET') {
      const name = decodeURIComponent(listing[1] ?? '');
      const mine = seed.repos.filter((r) => r.repo.split('/')[0]?.toLowerCase() === name.toLowerCase());
      if (mine.length === 0) return notFound();
      return page(
        url,
        [
          ...mine.map((r) => ({
            type: 'repository',
            full_name: r.repo,
            mainbranch: { name: r.defaultBranch },
          })),
          ...(options.extraListed ?? []),
        ],
        {},
      );
    }
    const repoMatch = path.match(/^\/repositories\/([^/]+)\/([^/]+)(?:\/(.*))?$/);
    if (!repoMatch) throw new Error(`fake Bitbucket: unsupported ${method} ${path}`);
    const asked = `${decodeURIComponent(repoMatch[1] ?? '')}/${decodeURIComponent(repoMatch[2] ?? '')}`;
    const rest = repoMatch[3] ?? '';
    if (rest === '' && (options.redirected ?? []).some((old) => old.toLowerCase() === asked.toLowerCase())) {
      if (init?.redirect === 'error')
        throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
      return new Response(null, { status: 301, headers: { location: `${ELSEWHERE}/moved` } });
    }
    const renamedTo = Object.entries(options.renamed ?? {}).find(
      ([old]) => old.toLowerCase() === asked.toLowerCase(),
    );
    const repo = repoOf(renamedTo ? renamedTo[1] : asked);
    if (!repo) return notFound();
    const pull = (n: string) => repo.pullRequests.find((pr) => pr.number === Number(n));

    if (rest === '' && method === 'GET') {
      return json(200, {
        type: 'repository',
        full_name: repo.repo,
        mainbranch: { type: 'branch', name: repo.defaultBranch },
      });
    }

    let m = rest.match(/^pullrequests$/);
    if (m && method === 'GET') {
      const states = url.searchParams.getAll('state');
      if (states.length === 1 && states[0] === 'OPEN') {
        return page(
          url,
          repo.pullRequests.filter((pr) => pr.state === 'open').map((pr) => prJson(repo, pr)),
          { state: 'OPEN' },
        );
      }
      const sorted = [...repo.pullRequests].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return page(
        url,
        sorted.map((pr) => prJson(repo, pr)),
        { state: ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'], sort: '-updated_on' },
      );
    }

    m = rest.match(/^pullrequests\/(\d+)$/);
    if (m && method === 'GET') {
      if (url.search) throw new Error(`fake Bitbucket: unsupported query ${url.search}`);
      const pr = pull(m[1] ?? '');
      return pr ? json(200, prJson(repo, pr)) : notFound();
    }
    // A client could try to change the pull request itself; the adapter never does. Each is recorded.
    m = rest.match(/^pullrequests\/(\d+)\/(approve|decline|merge|request-changes)$/);
    if (m) {
      forbidden.push(`${method} ${m[2]}`);
      return json(200, {});
    }
    if (/^pullrequests\/\d+$/.test(rest) && method !== 'GET') {
      forbidden.push(`${method} pullrequest`);
      return json(200, {});
    }

    m = rest.match(/^pullrequests\/(\d+)\/diffstat$/);
    if (m && method === 'GET') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      return page(
        url,
        pr.files.map((f) => ({
          type: 'diffstat',
          status:
            f.status === 'changed' || f.status === 'copied' || f.status === 'unchanged'
              ? 'modified'
              : f.status,
          lines_added: f.additions,
          lines_removed: f.deletions,
          old: f.status === 'added' ? null : { path: f.previousPath ?? f.path },
          new: f.status === 'removed' ? null : { path: f.path },
        })),
        {},
      );
    }

    // The diff, as the repository's diff endpoint gives it: the topic branch's changes since the destination.
    m = rest.match(/^diff\/([0-9a-f]+)\.\.([0-9a-f]+)$/);
    if (m && method === 'GET') {
      if (url.searchParams.get('topic') !== 'true' || [...url.searchParams.keys()].length !== 1)
        throw new Error(`fake Bitbucket: unsupported query ${url.search}`);
      const head = resolve(repo, m[1] ?? '');
      const pr = repo.pullRequests.find((one) => one.headSha === head);
      if (!pr || resolve(repo, m[2] ?? '') !== BASE_SHA) return notFound();
      const text = seedDiff(pr.files);
      return new Response(options.diffAnswer === 'huge' ? text.repeat(2000) : text, {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      });
    }

    m = rest.match(/^pullrequests\/(\d+)\/comments$/);
    if (m) {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      if (method === 'GET') return page(url, commentRows(pr), {});
      if (method === 'POST') {
        const sent = only('comment', body, ['content', 'inline']);
        const content = only('content', sent.content, ['raw']);
        if (typeof content.raw !== 'string' || content.raw === '')
          return json(400, { type: 'error', error: { message: 'content is empty' } });
        const id = nextId++;
        if (sent.inline !== undefined) {
          const inline = only('inline', sent.inline, ['path', 'to']);
          const file = pr.files.find((f) => f.path === inline.path);
          const ok =
            typeof inline.to === 'number' &&
            file !== undefined &&
            commentableLines(file.patch ?? '').has(inline.to);
          // As on Bitbucket: a line that is not in the diff is a 400, and nothing is written.
          if (!ok) return json(400, { type: 'error', error: { message: 'Invalid inline position' } });
          pr.reviewComments.push({
            id: String(id),
            author: seed.account,
            body: content.raw,
            path: String(inline.path),
            line: Number(inline.to),
            createdAt: '2026-11-21T00:00:00.000Z',
          });
          placed.push({ repo: repo.repo, number: pr.number, body: sent });
          return json(201, {
            id,
            content: { raw: content.raw },
            inline: { path: inline.path, to: inline.to },
          });
        }
        pr.issueComments.push({
          id: String(id),
          author: seed.account,
          body: content.raw,
          createdAt: '2026-11-21T00:00:00.000Z',
        });
        return json(201, { id, content: { raw: content.raw } });
      }
    }
    m = rest.match(/^pullrequests\/(\d+)\/comments\/(\d+)$/);
    if (m && method === 'PUT') {
      const pr = pull(m[1] ?? '');
      const comment = pr?.issueComments.find((c) => c.id === m?.[2]);
      if (!comment) return notFound();
      // As on Bitbucket: an account may edit only what it wrote.
      if (comment.author !== seed.account)
        return json(403, { type: 'error', error: { message: 'Forbidden' } });
      const sent = only('comment', body, ['content']);
      const content = only('content', sent.content, ['raw']);
      if (typeof content.raw !== 'string' || content.raw === '')
        return json(400, { type: 'error', error: { message: 'content is empty' } });
      comment.body = content.raw;
      return json(200, { id: Number(comment.id), content: { raw: content.raw } });
    }

    m = rest.match(/^commit\/([0-9a-f]+)$/);
    if (m && method === 'GET') {
      const full = resolve(repo, m[1] ?? '');
      return full ? json(200, { type: 'commit', hash: full }) : notFound();
    }
    m = rest.match(/^commit\/([0-9a-f]{40})\/statuses$/);
    if (m && method === 'GET') {
      if (!knownShas(repo).includes(m[1] ?? '')) return notFound();
      return page(
        url,
        statusesOf(repo, m[1] ?? '').map((s) => ({ type: 'build', ...s })),
        {},
      );
    }

    if (rest === 'commits' && method === 'GET') {
      const include = url.searchParams.get('include');
      const exclude = url.searchParams.get('exclude');
      if (include !== null || exclude !== null) {
        const found = (repo.comparisons ?? []).find((c) => c.base === exclude && c.head === include);
        if (!found) return notFound();
        // Newest first, with the dates that say so: a client that wants them oldest first must sort.
        const commits = found.commits
          .map((c, index) => ({
            type: 'commit',
            hash: c.sha,
            message: `${c.title}\n\nmore words`,
            author: { raw: `${c.author} <${c.author.toLowerCase().replace(/[^a-z]+/g, '.')}@example.test>` },
            date: new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString(),
          }))
          .reverse();
        return page(url, commits, { include: include ?? '', exclude: exclude ?? '' });
      }
      const pagelen = Math.min(100, Number(url.searchParams.get('pagelen') ?? '30'));
      const wanted = url.searchParams.get('path') ?? '';
      const found = (repo.history ?? [])
        .map((commit, index) => ({ ...commit, hash: hex(index) }))
        .filter((commit) => wanted === '' || commit.path === wanted || commit.path.startsWith(`${wanted}/`));
      // The commit names its author as "Name <email>", and the email is never to be kept.
      return json(200, {
        values: found.slice(0, pagelen).map((c) => ({
          type: 'commit',
          hash: c.hash,
          message: 'change',
          author: { raw: `${c.author} <${c.author.toLowerCase().replace(/[^a-z]+/g, '.')}@example.test>` },
        })),
      });
    }
    m = rest.match(/^commits\/([^/]+)$/);
    if (m && method === 'GET') {
      const branch = decodeURIComponent(m[1] ?? '');
      const line = repo.mainLine;
      if (!line || branch !== line.branch) return notFound();
      const pagelen = Math.min(100, Number(url.searchParams.get('pagelen') ?? '30'));
      return json(200, {
        values: line.commits.slice(0, pagelen).map((c) => ({
          type: 'commit',
          hash: c.sha,
          message: c.title,
          date: c.at,
          author: { raw: 'Ada <ada@example.test>' },
        })),
      });
    }

    m = rest.match(/^merge-base\/([^/]+?)\.\.([^/]+)$/);
    if (m && method === 'GET') {
      const a = decodeURIComponent(m[1] ?? '');
      const b = decodeURIComponent(m[2] ?? '');
      const found = (repo.comparisons ?? []).find((c) => c.base === a && c.head === b);
      return found?.mergeBase ? json(200, { type: 'commit', hash: found.mergeBase }) : notFound();
    }

    m = rest.match(/^src\/([^/]+)\/(.*)$/);
    if (m && method === 'GET') {
      const ref = decodeURIComponent(m[1] ?? '');
      if (!seedRefs(repo).has(ref)) return notFound();
      const raw = m[2] ?? '';
      const wanted = raw
        .split('/')
        .filter((one) => one !== '')
        .map(decodeURIComponent)
        .join('/');
      const directory = raw === '' || raw.endsWith('/');
      const listed = (defaultLen?: number) => {
        const entries = seedDirectory(repo.files, wanted);
        if (!entries) return options.emptyForMissingTree ? page(url, [], {}, defaultLen) : notFound();
        return page(
          url,
          entries.map((e) => {
            const full = wanted ? `${wanted}/${e.name}` : e.name;
            return {
              path: full,
              type: e.type === 'dir' ? 'commit_directory' : 'commit_file',
              ...(options.attributes?.[full] ? { attributes: options.attributes[full] } : {}),
            };
          }),
          {},
          defaultLen,
        );
      };
      if (directory) return listed();
      if (Object.hasOwn(repo.files, wanted)) {
        return new Response(repo.files[wanted] ?? '', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      // A directory asked for as a file: Bitbucket lists it.
      return seedDirectory(repo.files, wanted) ? listed(10) : notFound();
    }

    throw new Error(`fake Bitbucket: unsupported ${method} ${path}`);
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
          if (!signal) return reject(new Error('fake Bitbucket: the request had no timeout'));
          if (signal.aborted) return reject(signal.reason);
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      if (f === 'redirect') {
        if (init?.redirect === 'error')
          throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
        if (init?.redirect === 'manual')
          return new Response(null, { status: 302, headers: { location: `${ELSEWHERE}/caught` } });
        // A client that follows: the request, credentials and all, arrives somewhere else.
        calls.push({ method, origin: ELSEWHERE, path: '/caught', body, headers });
        return json(200, {});
      }
      if (f === 'not-json') return new Response('<html>Bad gateway</html>', { status: 200 });
      if (typeof f === 'number')
        return json(f, {
          type: 'error',
          error: { message: `simulated failure for ${headers.authorization}` },
        });
      if (f.raw !== undefined)
        return new Response(f.raw, {
          status: f.status,
          headers: { 'content-type': 'application/json', ...f.headers },
        });
      return json(f.status, f.body ?? { type: 'error', error: { message: 'simulated failure' } }, f.headers);
    }

    if (url.origin !== origin || !url.pathname.startsWith(`${prefix}/`))
      throw new Error(`fake Bitbucket: request to ${url.origin}${url.pathname}`);
    if (headers['private-token'] !== undefined || url.searchParams.has('access_token'))
      throw new Error('fake Bitbucket: the credential must travel in the Authorization header only');
    const bearer = headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const basic = headers.authorization?.match(/^Basic (.+)$/)?.[1];
    const basicOk = basic === Buffer.from(`${USERNAME}:${APP_PASSWORD}`).toString('base64');
    if (!(bearer === TOKEN || bearer === PERSON_TOKEN || basicOk))
      return json(401, { type: 'error', error: { message: 'Invalid credentials' } });
    if (!headers['user-agent']) return json(403, { type: 'error', error: { message: 'Forbidden' } });
    if (body !== undefined && headers['content-type'] !== 'application/json')
      return json(415, { type: 'error', error: { message: 'Unsupported Media Type' } });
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
