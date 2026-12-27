import {
  type SeedPullRequest,
  type SeedRepo,
  type SourceControlSeed,
  seedDirectory,
  seedRefs,
} from '@rangefinder-dev/adapter-memory';
import { commentableLines } from '@rangefinder-dev/ports';

/**
 * A stand-in for GitLab's REST API (v4), built from the same seed the contract tests use. It is an
 * in-process `fetch`, like the other fakes: it opens no socket, so the no-network guard stays green.
 * It understands only the requests the adapter sends and fails loudly on anything else, so a change
 * to those requests has to be made here on purpose. It keeps what is written to it.
 *
 * Every shape here was written from memory of GitLab's REST API and is NOT checked against a real
 * GitLab: the adapter and this fake can agree with each other and both be wrong.
 */

export const BASE = 'https://gitlab.example/api/v4';
/** Where a careless client would end up. Nothing should ever be sent here. */
export const ELSEWHERE = 'https://elsewhere.example';
export const TOKEN = 'glpat-SECRETtokenVALUE123';
/** A person's own token: accepted as well as TOKEN. */
export const PERSON_TOKEN = 'glpat-PERSONALtoken456';

export interface FakeGitLabOptions {
  /** The address the fake answers at. Default BASE. */
  base?: string;
  /** Items per page, however many are asked for, so paging is always exercised. */
  pageSize?: number;
  /** Every list says there is another page, for ever. */
  endless?: boolean;
  /** Paths (as they stand in the new version) GitLab will not show a diff of: too large. */
  tooLarge?: string[];
  /** As some GitLab versions answer for a directory that is not there: 200 and an empty list, not 404. */
  emptyForMissingTree?: boolean;
  /** Leave GitLab's own system notes out of the discussions (by default there is one, to be ignored). */
  noSystemNotes?: boolean;
  /** Approvals are not shown to this token (as on a plan that has none): 403. */
  approvalsForbidden?: boolean;
  /** Projects (by seeded path) that are archived: shown as such, and left out of a listing that asks for archived=false. */
  archived?: string[];
  /** A project that was renamed: the old path answers 200 with the project's present path. Old path to seeded path. */
  renamed?: Record<string, string>;
  /** Old paths that answer with a redirect, as a moved project may. */
  redirected?: string[];
  /** Top-level names that are people and not groups: /groups/:id is not found for them, /users/:id/projects is read. */
  userNamespaces?: string[];
  /** The members of each group (by name), as /groups/:id/members shows them. No email is ever given. */
  members?: Record<string, Array<{ username: string; name: string; accessLevel: number; state?: string }>>;
  /** Raw rows added to the end of every project listing: for input GitLab should never send, to be refused. */
  extraListed?: unknown[];
}

export type Failure =
  | number
  /** The request throws, with the address and the token in the message, as a careless library might. */
  | 'network'
  /** Nothing comes back until the caller gives up. */
  | 'hang'
  /** GitLab answers with a redirect to another site. */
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

export interface FakeGitLab {
  fetch: typeof fetch;
  calls: RecordedCall[];
  /** Everything a client could do that this port must never do: approve, merge, close. Always empty for the adapter. */
  forbidden: string[];
  /** Discussions with a position that were started through the API, in order. */
  placed: Array<{ repo: string; number: number; body: unknown; position: unknown }>;
  /** Make the next request fail in this way. */
  failNext(with_: Failure): void;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const hex = (n: number): string => n.toString(16).padStart(40, '0');

function only(what: string, value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`fake GitLab: ${what} must be an object`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`fake GitLab: unsupported ${what} field "${key}"`);
  }
  return value as Record<string, unknown>;
}

function mrJson(pr: SeedPullRequest, single: boolean) {
  return {
    id: 100_000 + pr.number,
    iid: pr.number,
    title: pr.title,
    description: pr.body === '' ? null : pr.body,
    author: { username: pr.author },
    state: pr.state === 'open' ? 'opened' : pr.state,
    draft: pr.draft,
    target_branch: pr.baseRef,
    source_branch: pr.headRef,
    sha: pr.headSha,
    web_url: pr.url,
    updated_at: pr.updatedAt,
    merged_at: pr.state === 'merged' ? (pr.mergedAt ?? null) : null,
    merge_commit_sha: pr.state === 'merged' ? (pr.mergeCommitSha ?? null) : null,
    squash_commit_sha: null,
    ...(single
      ? {
          diff_refs: { base_sha: 'b'.repeat(40), start_sha: 'b'.repeat(40), head_sha: pr.headSha },
          reviewers: (pr.reviewers?.requested ?? []).map((username) => ({ username })),
        }
      : {}),
  };
}

export function fakeGitLab(given: SourceControlSeed, options: FakeGitLabOptions = {}): FakeGitLab {
  const seed = structuredClone(given);
  const base = options.base ?? BASE;
  const origin = new URL(base).origin;
  const prefix = new URL(base).pathname;
  const pageSize = options.pageSize ?? 2;
  const calls: RecordedCall[] = [];
  const forbidden: string[] = [];
  const placed: FakeGitLab['placed'] = [];
  let failure: Failure | null = null;
  let nextId = 9001;

  const repoOf = (path: string): SeedRepo | undefined =>
    seed.repos.find((r) => r.repo.toLowerCase() === path.toLowerCase());
  const notFound = () => json(404, { message: '404 Not found' });

  function page(url: URL, items: unknown[], allowed: Record<string, string>): Response {
    const perPage = Number(url.searchParams.get('per_page'));
    const number = Number(url.searchParams.get('page'));
    if (
      !Number.isInteger(perPage) ||
      perPage < 1 ||
      perPage > 100 ||
      !Number.isInteger(number) ||
      number < 1
    ) {
      throw new Error(`fake GitLab: bad paging in ${url.search}`);
    }
    for (const [key, value] of url.searchParams) {
      if (key === 'per_page' || key === 'page') continue;
      if (allowed[key] !== value) throw new Error(`fake GitLab: unsupported query ${key}=${value}`);
    }
    for (const key of Object.keys(allowed)) {
      if (!url.searchParams.has(key)) throw new Error(`fake GitLab: query is missing ${key}`);
    }
    const size = Math.min(perPage, pageSize);
    const start = options.endless ? 0 : (number - 1) * size;
    const more = options.endless || start + size < items.length;
    // The address of the next page points somewhere else on purpose: a client must count pages itself.
    const headers: Record<string, string> = {
      'x-page': String(number),
      'x-per-page': String(size),
      'x-next-page': more ? String(number + 1) : '',
      ...(more ? { link: `<${ELSEWHERE}/next?page=${number + 1}>; rel="next"` } : {}),
    };
    return json(200, items.slice(start, start + size), headers);
  }

  /** The pipelines the seed implies: one for each main line commit that has a build, one for each pull request that has checks. */
  function pipelinesOf(repo: SeedRepo) {
    const out: Array<{
      id: number;
      sha: string;
      ref: string;
      status: string;
      jobs: Array<{ name: string; status: string; allow_failure: boolean }>;
    }> = [];
    const status = (build: string) =>
      build === 'green' ? 'success' : build === 'red' ? 'failed' : build === 'pending' ? 'running' : null;
    const line = repo.mainLine;
    for (const commit of line?.commits ?? []) {
      const s = status(commit.build);
      if (s === null) continue;
      out.push({
        id: out.length + 1,
        sha: commit.sha,
        ref: line?.branch ?? '',
        status: s,
        jobs: (
          commit.named ?? [{ name: commit.by === 'status' ? 'external' : 'build', build: commit.build }]
        ).map((one) => ({ name: one.name, status: status(one.build) ?? 'created', allow_failure: false })),
      });
    }
    for (const pr of repo.pullRequests) {
      if (!pr.checks || pr.checks.length === 0) continue;
      out.push({
        id: out.length + 1,
        sha: pr.headSha,
        ref: pr.headRef,
        status: pr.checks.some((c) => c.state === 'failed')
          ? 'failed'
          : pr.checks.some((c) => c.state === 'pending')
            ? 'running'
            : 'success',
        jobs: pr.checks.map((c) => ({
          name: c.name,
          status: c.state === 'passed' ? 'success' : c.state === 'failed' ? 'failed' : 'running',
          allow_failure: false,
        })),
      });
    }
    return out;
  }

  function route(method: string, url: URL, body: unknown, init: RequestInit | undefined): Response {
    const path = url.pathname.slice(prefix.length);
    if (method === 'GET' && path === '/user') {
      if (url.search) throw new Error(`fake GitLab: unsupported query ${url.search}`);
      return json(200, { id: 7, username: seed.account });
    }
    const listing = path.match(/^\/(groups|users)\/([^/]+)\/(projects|members)$/);
    if (listing && method === 'GET') {
      const name = decodeURIComponent(listing[2] ?? '');
      const isUser = (options.userNamespaces ?? []).some((u) => u.toLowerCase() === name.toLowerCase());
      if ((listing[1] === 'users') !== isUser) return notFound();
      const mine = seed.repos.filter((r) => r.repo.split('/')[0]?.toLowerCase() === name.toLowerCase());
      if (mine.length === 0 && !(options.members?.[name] ?? null)) return notFound();
      if (listing[3] === 'members') {
        return page(
          url,
          (options.members?.[name] ?? []).map((m) => ({
            id: 1,
            username: m.username,
            name: m.name,
            state: m.state ?? 'active',
            access_level: m.accessLevel,
          })),
          {},
        );
      }
      const hidden = url.searchParams.get('archived') === 'false';
      const archived = new Set((options.archived ?? []).map((a) => a.toLowerCase()));
      const rows = mine
        .filter((r) => !(hidden && archived.has(r.repo.toLowerCase())))
        .map((r) => ({
          id: 1,
          path_with_namespace: r.repo,
          archived: archived.has(r.repo.toLowerCase()),
          default_branch: r.defaultBranch,
        }));
      return page(
        url,
        [...rows, ...(options.extraListed ?? [])],
        listing[1] === 'groups' ? { include_subgroups: 'true', archived: 'false' } : { archived: 'false' },
      );
    }
    const projectMatch = path.match(/^\/projects\/([^/]+)(?:\/(.*))?$/);
    if (!projectMatch) throw new Error(`fake GitLab: unsupported ${method} ${path}`);
    const asked = decodeURIComponent(projectMatch[1] ?? '');
    const rest = projectMatch[2] ?? '';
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
        id: 1,
        default_branch: repo.defaultBranch,
        path_with_namespace: repo.repo,
        archived: (options.archived ?? []).some((a) => a.toLowerCase() === repo.repo.toLowerCase()),
      });
    }

    let m = rest.match(/^merge_requests$/);
    if (m && method === 'GET') {
      if (url.searchParams.get('state') === 'opened') {
        return page(
          url,
          repo.pullRequests.filter((pr) => pr.state === 'open').map((pr) => mrJson(pr, false)),
          { state: 'opened' },
        );
      }
      const sorted = [...repo.pullRequests].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return page(
        url,
        sorted.map((pr) => mrJson(pr, false)),
        { state: 'all', order_by: 'updated_at', sort: 'desc' },
      );
    }

    m = rest.match(/^merge_requests\/(\d+)$/);
    if (m && method === 'GET') {
      if (url.search) throw new Error(`fake GitLab: unsupported query ${url.search}`);
      const pr = pull(m[1] ?? '');
      return pr ? json(200, mrJson(pr, true)) : notFound();
    }
    // A client could try to change the merge request itself; the adapter never does. Each is recorded.
    m = rest.match(/^merge_requests\/(\d+)\/(approve|unapprove|merge|rebase)$/);
    if (m) {
      forbidden.push(`${method} ${m[2]}`);
      return json(201, {});
    }
    if (/^merge_requests\/\d+$/.test(rest) && method !== 'GET') {
      forbidden.push(`${method} merge_request`);
      return json(200, {});
    }

    m = rest.match(/^merge_requests\/(\d+)\/diffs$/);
    if (m && method === 'GET') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      const files = pr.files.map((f) => {
        const big = (options.tooLarge ?? []).includes(f.path);
        return {
          old_path: f.previousPath ?? f.path,
          new_path: f.path,
          a_mode: '100644',
          b_mode: '100644',
          new_file: f.status === 'added',
          renamed_file: f.status === 'renamed',
          deleted_file: f.status === 'removed',
          generated_file: false,
          ...(big ? { too_large: true, diff: '' } : { diff: f.patch === undefined ? '' : `${f.patch}\n` }),
        };
      });
      return page(url, files, {});
    }

    m = rest.match(/^merge_requests\/(\d+)\/approvals$/);
    if (m && method === 'GET') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      if (options.approvalsForbidden) return json(403, { message: '403 Forbidden' });
      return json(200, {
        approved_by: (pr.reviewers?.reviewed ?? []).map((username) => ({ user: { username } })),
      });
    }

    m = rest.match(/^merge_requests\/(\d+)\/discussions$/);
    if (m) {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      if (method === 'GET') {
        const system = options.noSystemNotes
          ? []
          : [
              {
                id: 'f'.repeat(40),
                individual_note: true,
                notes: [
                  {
                    id: 1,
                    body: 'added 1 commit',
                    author: { username: 'a-bot' },
                    created_at: '2026-11-01T00:00:00.000Z',
                    system: true,
                    type: null,
                  },
                ],
              },
            ];
        const plain = pr.issueComments.map((c) => ({
          id: hex(Number(c.id)),
          individual_note: true,
          notes: [
            {
              id: Number(c.id),
              body: c.body,
              author: { username: c.author },
              created_at: c.createdAt,
              system: false,
              type: null,
            },
          ],
        }));
        const inline = pr.reviewComments.map((c) => ({
          id: hex(Number(c.id)),
          individual_note: false,
          notes: [
            {
              id: Number(c.id),
              body: c.body,
              author: { username: c.author },
              created_at: c.createdAt,
              system: false,
              type: 'DiffNote',
              position: {
                position_type: 'text',
                new_path: c.path ?? null,
                old_path: c.path ?? null,
                new_line: c.line ?? null,
                old_line: null,
              },
            },
          ],
        }));
        return page(url, [...system, ...plain, ...inline], {});
      }
      if (method === 'POST') {
        const sent = only('discussion', body, ['body', 'position']);
        const position = only('position', sent.position, [
          'position_type',
          'base_sha',
          'start_sha',
          'head_sha',
          'old_path',
          'new_path',
          'new_line',
        ]);
        const file = pr.files.find((f) => f.path === position.new_path);
        const ok =
          position.position_type === 'text' &&
          position.head_sha === pr.headSha &&
          typeof sent.body === 'string' &&
          sent.body !== '' &&
          typeof position.new_line === 'number' &&
          file !== undefined &&
          commentableLines(file.patch ?? '').has(position.new_line);
        // As on GitLab: a position that is not in the diff is a 400, and nothing is written.
        if (!ok) return json(400, { message: '400 Bad request - Note {:line_code=>["can\'t be blank"]}' });
        const id = nextId++;
        pr.reviewComments.push({
          id: String(id),
          author: seed.account,
          body: String(sent.body),
          path: String(position.new_path),
          line: Number(position.new_line),
          createdAt: '2026-11-21T00:00:00.000Z',
        });
        placed.push({ repo: repo.repo, number: pr.number, body: sent.body, position });
        return json(201, { id: hex(id), individual_note: false, notes: [{ id, type: 'DiffNote' }] });
      }
    }

    m = rest.match(/^merge_requests\/(\d+)\/notes$/);
    if (m && method === 'POST') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      const sent = only('note', body, ['body']);
      if (typeof sent.body !== 'string' || sent.body === '') return json(400, { message: 'body is empty' });
      const id = nextId++;
      pr.issueComments.push({
        id: String(id),
        author: seed.account,
        body: sent.body,
        createdAt: '2026-11-21T00:00:00.000Z',
      });
      return json(201, { id, body: sent.body });
    }
    m = rest.match(/^merge_requests\/(\d+)\/notes\/(\d+)$/);
    if (m && method === 'PUT') {
      const pr = pull(m[1] ?? '');
      const comment = pr?.issueComments.find((c) => c.id === m?.[2]);
      if (!comment) return notFound();
      // As on GitLab: an account may edit only what it wrote.
      if (comment.author !== seed.account) return json(403, { message: '403 Forbidden' });
      const sent = only('note', body, ['body']);
      if (typeof sent.body !== 'string' || sent.body === '') return json(400, { message: 'body is empty' });
      comment.body = sent.body;
      return json(200, { id: Number(comment.id), body: sent.body });
    }

    // Pipelines of a commit, newest first.
    if (rest === 'pipelines' && method === 'GET') {
      const sha = url.searchParams.get('sha') ?? '';
      const ref = url.searchParams.get('ref');
      const found = pipelinesOf(repo)
        .filter((p) => p.sha === sha && (ref === null || p.ref === ref))
        .sort((a, b) => b.id - a.id);
      return page(
        url,
        found.map((p) => ({ id: p.id, sha: p.sha, ref: p.ref, status: p.status })),
        { sha, ...(ref === null ? {} : { ref }), order_by: 'id', sort: 'desc' },
      );
    }
    m = rest.match(/^pipelines\/(\d+)\/jobs$/);
    if (m && method === 'GET') {
      const found = pipelinesOf(repo).find((p) => p.id === Number(m?.[1]));
      if (!found) return notFound();
      return page(url, found.jobs, {});
    }

    m = rest.match(/^repository\/commits\/([0-9a-f]{40})$/);
    if (m && method === 'GET') {
      const known = new Set<string>([
        ...(repo.mainLine?.commits ?? []).map((c) => c.sha),
        ...repo.pullRequests.map((pr) => pr.headSha),
      ]);
      return known.has(m[1] ?? '') ? json(200, { id: m[1] }) : notFound();
    }

    if (rest === 'repository/commits' && method === 'GET') {
      const perPage = Math.min(100, Number(url.searchParams.get('per_page') ?? '20'));
      const branch = url.searchParams.get('ref_name');
      if (branch !== null) {
        const line = repo.mainLine;
        if (!line || branch !== line.branch) return notFound();
        return json(
          200,
          line.commits.slice(0, perPage).map((c) => ({
            id: c.sha,
            title: c.title,
            author_name: 'Ada',
            committed_date: c.at,
            created_at: c.at,
          })),
        );
      }
      const path = url.searchParams.get('path') ?? '';
      const found = (repo.history ?? [])
        .map((commit, index) => ({ ...commit, id: hex(index) }))
        .filter((commit) => path === '' || commit.path === path || commit.path.startsWith(`${path}/`));
      // GitLab names a commit's author and not their account.
      return json(
        200,
        found.slice(0, perPage).map((c) => ({ id: c.id, title: 'change', author_name: c.author })),
      );
    }

    if (rest === 'repository/compare' && method === 'GET') {
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      if (url.searchParams.get('straight') !== 'false')
        throw new Error('fake GitLab: straight must be false');
      const found = (repo.comparisons ?? []).find((c) => c.base === from && c.head === to);
      if (!found) return notFound();
      // Newest first, with the dates that say so: a client that wants them oldest first must sort.
      const commits = found.commits
        .map((c, index) => ({
          id: c.sha,
          title: c.title,
          author_name: c.author,
          committed_date: new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString(),
        }))
        .reverse();
      return json(200, { commits, compare_timeout: false, compare_same_ref: false });
    }

    if (rest === 'repository/merge_base' && method === 'GET') {
      const refs = url.searchParams.getAll('refs[]');
      const found = (repo.comparisons ?? []).find((c) => c.base === refs[0] && c.head === refs[1]);
      return found?.mergeBase ? json(200, { id: found.mergeBase }) : notFound();
    }

    m = rest.match(/^repository\/files\/(.+)\/raw$/);
    if (m && method === 'GET') {
      const ref = url.searchParams.get('ref');
      if (ref === null || [...url.searchParams.keys()].length !== 1)
        throw new Error(`fake GitLab: unsupported query ${url.search}`);
      if (!seedRefs(repo).has(ref)) return notFound();
      const wanted = decodeURIComponent(m[1] ?? '');
      if (!Object.hasOwn(repo.files, wanted)) return notFound();
      return new Response(repo.files[wanted] ?? '', {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      });
    }

    if (rest === 'repository/tree' && method === 'GET') {
      const ref = url.searchParams.get('ref') ?? '';
      const wanted = url.searchParams.get('path') ?? '';
      if (!seedRefs(repo).has(ref)) return notFound();
      const entries = seedDirectory(repo.files, wanted);
      if (!entries) return options.emptyForMissingTree ? page(url, [], { path: wanted, ref }) : notFound();
      return page(
        url,
        entries.map((e) => ({
          id: hex(1),
          name: e.name,
          type: e.type === 'dir' ? 'tree' : 'blob',
          path: wanted ? `${wanted}/${e.name}` : e.name,
          mode: e.type === 'dir' ? '040000' : '100644',
        })),
        { path: wanted, ref },
      );
    }

    throw new Error(`fake GitLab: unsupported ${method} ${path}`);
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
      if (f === 'network') throw new TypeError(`fetch failed: ${url.href} with ${headers['private-token']}`);
      if (f === 'hang') {
        return new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) return reject(new Error('fake GitLab: the request had no timeout'));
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
        return json(f, { message: `simulated failure for ${headers['private-token']}` });
      if (f.raw !== undefined)
        return new Response(f.raw, {
          status: f.status,
          headers: { 'content-type': 'application/json', ...f.headers },
        });
      return json(f.status, f.body ?? { message: 'simulated failure' }, f.headers);
    }

    if (url.origin !== origin || !url.pathname.startsWith(`${prefix}/`))
      throw new Error(`fake GitLab: request to ${url.origin}${url.pathname}`);
    if (headers.authorization !== undefined)
      throw new Error('fake GitLab: the token must travel in PRIVATE-TOKEN only');
    if (headers['private-token'] !== TOKEN && headers['private-token'] !== PERSON_TOKEN)
      return json(401, { message: '401 Unauthorized' });
    if (!headers['user-agent']) return json(403, { message: '403 Forbidden' });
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
