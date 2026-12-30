import { type KeyObject, verify } from 'node:crypto';
import {
  type SeedPullRequest,
  type SourceControlSeed,
  seedDiff,
  seedDirectory,
  seedRefs,
} from '@rangefinder-dev/adapter-memory';
import { commentableLines } from '@rangefinder-dev/ports';

/**
 * A stand-in for GitHub's REST API, built from the same seed the contract tests use.
 * It understands only the requests the adapter sends and fails loudly on anything else,
 * so a change to those requests has to be made here on purpose. It keeps what is written to it.
 */

export const API = 'https://api.github.com';
/** Where a careless client would end up. Nothing should ever be sent here. */
export const ELSEWHERE = 'https://elsewhere.example';
export const TOKEN = 'ghp_SECRETtokenVALUE123';
/** A person's own token, as GitHub's user sign-in gives: accepted as well as TOKEN where there is no app. */
export const PERSON_TOKEN = 'ghu_PERSONALtoken456';

/** A GitHub App as GitHub knows it: only ever the public half of its key. */
export interface FakeApp {
  id: string;
  clientId?: string;
  slug: string;
  publicKey: KeyObject;
  /** Owner, in lower case, to the id of the app's installation there. */
  installations: Record<string, number>;
}

/** GitHub refuses a claim that says it lasts longer than this. */
const MAX_JWT_SECONDS = 600;
const INSTALLATION_TOKEN_MS = 3_600_000;

export interface FakeGitHubOptions {
  /**
   * Act as GitHub does for an app: the static TOKEN is no longer accepted. The app's own endpoints take
   * a claim signed with the app's key, and everything else takes an installation token minted here.
   */
  app?: FakeApp;
  /** The time GitHub thinks it is, for judging claims and expiring tokens. */
  now?: () => Date;
  /** Items per page, however many are asked for, so paging is always exercised. */
  pageSize?: number;
  /** Every list says there is another page, for ever. */
  endless?: boolean;
  /** What a merge request is answered with when it gets as far as the host: 405 is "not mergeable", 403 "no rights". Left out, the merge is made. */
  mergeAnswer?: number;
  /** What a request to leave a commit status is answered with. Left out, it is left. */
  statusAnswer?: number;
}

export type Failure =
  | number
  /** The request throws, with the address and the token in the message, as a careless library might. */
  | 'network'
  /** Nothing comes back until the caller gives up. */
  | 'hang'
  /** GitHub answers with a redirect to another site. */
  | 'redirect'
  | 'not-json'
  | { status: number; headers?: Record<string, string>; body?: unknown };

export interface RecordedCall {
  method: string;
  origin: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

export interface FakeGitHub {
  fetch: typeof fetch;
  calls: RecordedCall[];
  /** Every review submitted, with the event exactly as sent. */
  reviews: Array<{
    repo: string;
    number: number;
    event: string;
    body: unknown;
    commitId: unknown;
    comments: unknown[];
  }>;
  /** Every merge request that reached the fake, as sent, with the credential it came with. */
  merges: Array<{ repo: string; number: number; body: unknown; authorization: string | undefined }>;
  /** Every commit status left, as sent, with the credential it came with. */
  statuses: Array<{ repo: string; sha: string; body: unknown; authorization: string | undefined }>;
  /** Every installation token handed out, in order. */
  minted: Array<{ installationId: number; token: string; expiresAt: string }>;
  /** When set, what the fake SAYS a new token's expiry is, whatever it really is. */
  expiresAt?: string;
  /** Every installation token handed out so far stops working, as when an app's access is suspended and restored. */
  revokeTokens(): void;
  /** Make the next request fail in this way. */
  failNext(with_: Failure): void;
  /** Make every request with an installation token be refused with 401, whatever the token. */
  refuseInstallationTokens(): void;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** GitHub writes times to the second. */
const ghTime = (iso: string) => iso.replace(/\.\d{3}Z$/, 'Z');

function pullJson(pr: SeedPullRequest, single: boolean) {
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body === '' ? null : pr.body,
    user: { login: pr.author },
    state: pr.state === 'open' ? 'open' : 'closed',
    draft: pr.draft,
    merged_at: pr.state === 'merged' ? ghTime(pr.mergedAt ?? pr.updatedAt) : null,
    ...(single ? { merged: pr.state === 'merged', mergeable_state: pr.mergeableState ?? 'clean' } : {}),
    ...(pr.mergeCommitSha !== undefined ? { merge_commit_sha: pr.mergeCommitSha } : {}),
    html_url: pr.url,
    updated_at: ghTime(pr.updatedAt),
    base: { ref: pr.baseRef },
    head: { ref: pr.headRef, sha: pr.headSha },
  };
}

function only(what: string, value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`fake GitHub: ${what} must be an object`);
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`fake GitHub: unsupported ${what} field "${key}"`);
  }
  return value as Record<string, unknown>;
}

export function fakeGitHub(given: SourceControlSeed, options: FakeGitHubOptions = {}): FakeGitHub {
  const seed = structuredClone(given);
  const pageSize = options.pageSize ?? 2;
  const calls: RecordedCall[] = [];
  const reviews: FakeGitHub['reviews'] = [];
  const merges: FakeGitHub['merges'] = [];
  const statuses: FakeGitHub['statuses'] = [];
  let failure: Failure | null = null;
  let nextId = 9001;
  const app = options.app;
  const now = options.now ?? (() => new Date());
  const minted: FakeGitHub['minted'] = [];
  const live = new Map<string, { installationId: number; expiresAt: number }>();
  let refuseAll = false;

  /** Why the app's signed claim is refused, or null when it stands. */
  function jwtProblem(authorization: string | undefined): string | null {
    if (!app) return 'no app';
    const parts = (authorization ?? '').replace(/^Bearer /, '').split('.');
    const [head, claims, signature] = parts;
    if (parts.length !== 3 || !head || !claims || !signature) return 'not a JSON web token';
    try {
      const header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as Record<string, unknown>;
      if (header.alg !== 'RS256') return 'wrong algorithm';
      const signed = verify(
        'sha256',
        Buffer.from(`${head}.${claims}`),
        app.publicKey,
        Buffer.from(signature, 'base64url'),
      );
      if (!signed) return 'bad signature';
      const payload = JSON.parse(Buffer.from(claims, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
      const seconds = Math.floor(now().getTime() / 1000);
      if (payload.iss !== app.id && payload.iss !== app.clientId) return 'wrong issuer';
      if (typeof payload.exp !== 'number' || payload.exp <= seconds) return 'expired';
      if (payload.exp > seconds + MAX_JWT_SECONDS) return 'expiry too far ahead';
      if (typeof payload.iat !== 'number' || payload.iat > seconds) return 'issued in the future';
      return null;
    } catch {
      return 'not a JSON web token';
    }
  }

  /** The app's own endpoints, which take the signed claim. Null when the request is for something else. */
  function appRoute(
    method: string,
    url: URL,
    headers: Record<string, string>,
    body: unknown,
  ): Response | null {
    if (!app) return null;
    const path = url.pathname;
    const lookup = path.match(/^\/repos\/([^/]+)\/([^/]+)\/installation$/);
    const mint = path.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
    if (path !== '/app' && !lookup && !mint) return null;
    if (jwtProblem(headers.authorization)) {
      return json(401, { message: 'A JSON web token could not be decoded' });
    }
    if (url.search) throw new Error(`fake GitHub: unsupported query ${url.search}`);
    if (path === '/app' && method === 'GET') return json(200, { id: Number(app.id) || 1, slug: app.slug });
    if (lookup && method === 'GET') {
      const installation = app.installations[(lookup[1] ?? '').toLowerCase()];
      // As on GitHub: a repo the app is not installed on and a repo that does not exist look the same.
      if (installation === undefined || !repoOf(lookup[1] ?? '', lookup[2] ?? '')) return notFound();
      return json(200, { id: installation, account: { login: lookup[1] } });
    }
    if (mint && method === 'POST') {
      if (body !== undefined) throw new Error('fake GitHub: the adapter asks for an unrestricted token');
      const installationId = Number(mint[1]);
      if (!Object.values(app.installations).includes(installationId)) return notFound();
      const token = `ghs_FAKEinstallation${minted.length + 1}`;
      const expiresAt = now().getTime() + INSTALLATION_TOKEN_MS;
      live.set(token, { installationId, expiresAt });
      const entry = { installationId, token, expiresAt: ghTime(new Date(expiresAt).toISOString()) };
      minted.push(entry);
      return json(201, {
        token,
        expires_at: self.expiresAt ?? entry.expiresAt,
        permissions: { contents: 'read' },
      });
    }
    throw new Error(`fake GitHub: unsupported ${method} ${path}`);
  }

  /** What an installation token may not do here, or null when it may. */
  function installationRefusal(url: URL, headers: Record<string, string>): Response | null {
    const token = (headers.authorization ?? '').replace(/^Bearer /, '');
    const held = live.get(token);
    if (refuseAll || !held || held.expiresAt <= now().getTime())
      return json(401, { message: 'Bad credentials' });
    // An installation token belongs to no user.
    if (url.pathname === '/user') return json(403, { message: 'Resource not accessible by integration' });
    const owner = url.pathname.match(/^\/repos\/([^/]+)\//)?.[1]?.toLowerCase() ?? '';
    // One installation sees one owner's repositories and nobody else's.
    return app?.installations[owner] === held.installationId ? null : notFound();
  }

  const repoOf = (owner: string, name: string) =>
    seed.repos.find((r) => r.repo.toLowerCase() === `${owner}/${name}`.toLowerCase());
  const notFound = () => json(404, { message: 'Not Found' });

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
      throw new Error(`fake GitHub: bad paging in ${url.search}`);
    }
    for (const [key, value] of url.searchParams) {
      if (key === 'per_page' || key === 'page') continue;
      if (allowed[key] !== value) throw new Error(`fake GitHub: unsupported query ${key}=${value}`);
    }
    for (const key of Object.keys(allowed)) {
      if (!url.searchParams.has(key)) throw new Error(`fake GitHub: query is missing ${key}`);
    }
    const size = Math.min(perPage, pageSize);
    const start = options.endless ? 0 : (number - 1) * size;
    const more = options.endless || start + size < items.length;
    // The address of the next page points somewhere else on purpose: a client must count pages itself.
    const link: Record<string, string> = more
      ? { link: `<${ELSEWHERE}/next?page=${number + 1}>; rel="next"` }
      : {};
    return json(200, items.slice(start, start + size), link);
  }

  let currentAuthorization: string | undefined;
  const authorizationOf = () => currentAuthorization;

  function route(method: string, url: URL, accept: string, body: unknown): Response {
    const path = url.pathname;
    if (method === 'GET' && path === '/user') return json(200, { login: seed.account });
    // The repositories a person's token can reach, for the Settings page's suggestion. Like the
    // adapter that asks, the shape is from memory of GitHub's REST API and unverified.
    if (method === 'GET' && path === '/user/repos') {
      return page(
        url,
        seed.repos.map((r) => ({ full_name: r.repo, archived: false, disabled: false })),
        { affiliation: 'owner,organization_member,collaborator' },
      );
    }
    // The people with the admin role in an organisation (the page's list of who could be an admin).
    const members = path.match(/^\/orgs\/([^/]+)\/members$/);
    if (method === 'GET' && members) {
      return json(200, [{ login: `${members[1]}-owner`, type: 'User' }]);
    }

    const repoMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)\/(.+)$/);
    if (!repoMatch) throw new Error(`fake GitHub: unsupported ${method} ${path}`);
    const repo = repoOf(repoMatch[1] ?? '', repoMatch[2] ?? '');
    const rest = repoMatch[3] ?? '';
    if (!repo) return notFound();
    const pull = (n: string) => repo.pullRequests.find((pr) => pr.number === Number(n));

    let m = rest.match(/^pulls$/);
    if (m && method === 'GET' && url.searchParams.get('state') === 'open') {
      const open = repo.pullRequests.filter((pr) => pr.state === 'open');
      return page(
        url,
        open.map((pr) => pullJson(pr, false)),
        { state: 'open' },
      );
    }
    if (m && method === 'GET') {
      const sorted = [...repo.pullRequests].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return page(
        url,
        sorted.map((pr) => pullJson(pr, false)),
        { state: 'all', sort: 'updated', direction: 'desc' },
      );
    }

    m = rest.match(/^pulls\/(\d+)$/);
    if (m && method === 'GET') {
      if (url.search) throw new Error(`fake GitHub: unsupported query ${url.search}`);
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      if (accept === 'application/vnd.github.diff') {
        return new Response(seedDiff(pr.files), { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      return json(200, pullJson(pr, true));
    }

    // The main line's newest commits, and how each one's build went: check runs and statuses.
    if (
      rest === 'commits' &&
      method === 'GET' &&
      url.searchParams.has('sha') &&
      !url.searchParams.has('path')
    ) {
      const line = repo.mainLine;
      if (!line || url.searchParams.get('sha') !== line.branch) return notFound();
      const perPage = Number(url.searchParams.get('per_page') ?? '30');
      return json(
        200,
        line.commits.slice(0, perPage).map((c) => ({
          sha: c.sha,
          commit: { message: c.title, author: { name: 'Ada' }, committer: { name: 'Ada', date: c.at } },
          author: { login: 'ada' },
        })),
      );
    }
    m = rest.match(/^commits\/([0-9a-f]{40})\/(check-runs|status)$/);
    if (m && method === 'GET') {
      const found = repo.mainLine?.commits.find((c) => c.sha === m?.[1]);
      if (!found) return notFound();
      const byCheck = (found.by ?? 'check') === 'check' && found.build !== 'none';
      const byStatus = found.by === 'status' && found.build !== 'none';
      if (found.named) {
        // Named checks, as a code host lists them: check runs, and (for `status`) none.
        if (m[2] === 'check-runs') {
          return json(200, {
            total_count: found.named.length,
            check_runs: found.named.map((one) => ({
              name: one.name,
              status: one.build === 'pending' ? 'in_progress' : 'completed',
              conclusion: one.build === 'pending' ? null : one.build === 'green' ? 'success' : 'failure',
            })),
          });
        }
        return json(200, { state: 'pending', total_count: 0, statuses: [] });
      }
      if (m[2] === 'check-runs') {
        return json(200, {
          total_count: byCheck ? 1 : 0,
          check_runs: byCheck
            ? [
                {
                  status: found.build === 'pending' ? 'in_progress' : 'completed',
                  conclusion:
                    found.build === 'pending' ? null : found.build === 'green' ? 'success' : 'failure',
                },
              ]
            : [],
        });
      }
      return json(200, {
        state:
          !byStatus || found.build === 'pending'
            ? 'pending'
            : found.build === 'green'
              ? 'success'
              : 'failure',
        total_count: byStatus ? 1 : 0,
      });
    }

    m = rest.match(/^compare\/(.+)\.\.\.(.+)$/);
    if (m && method === 'GET') {
      const found = (repo.comparisons ?? []).find((c) => c.base === m?.[1] && c.head === m?.[2]);
      if (!found) return notFound();
      // GitHub pages the commits of a comparison, at most a hundred to a page.
      const perPage = Math.min(100, Number(url.searchParams.get('per_page') ?? '30'));
      const from = (Number(url.searchParams.get('page') ?? '1') - 1) * perPage;
      return json(200, {
        ...(found.mergeBase ? { merge_base_commit: { sha: found.mergeBase } } : {}),
        total_commits: found.commits.length,
        commits: found.commits.slice(from, from + perPage).map((c) => ({
          sha: c.sha,
          commit: { message: c.title, author: { name: c.author } },
        })),
      });
    }

    // The commits that changed a path (a file, or everything under a directory), newest first.
    if (rest === 'commits' && method === 'GET') {
      const path = url.searchParams.get('path') ?? '';
      const perPage = Math.min(100, Number(url.searchParams.get('per_page') ?? '30'));
      const found = (repo.history ?? [])
        .map((commit, index) => ({ ...commit, sha: index.toString(16).padStart(40, '0') }))
        .filter((commit) => path === '' || commit.path === path || commit.path.startsWith(`${path}/`));
      return json(
        200,
        found.slice(0, perPage).map((commit) => ({
          sha: commit.sha,
          commit: { author: { name: commit.author } },
          author: commit.login === undefined ? null : { login: commit.login },
        })),
      );
    }

    m = rest.match(/^pulls\/(\d+)\/requested_reviewers$/);
    if (m && method === 'GET') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      return json(200, { users: (pr.reviewers?.requested ?? []).map((login) => ({ login })), teams: [] });
    }

    m = rest.match(/^pulls\/(\d+)\/reviews$/);
    if (m && method === 'GET') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      return json(
        200,
        (pr.reviewers?.reviewed ?? []).map((login, index) => ({
          id: index + 1,
          user: { login },
          state: 'COMMENTED',
        })),
      );
    }

    m = rest.match(/^pulls\/(\d+)\/files$/);
    if (m && method === 'GET') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      const files = pr.files.map((f) => ({
        filename: f.path,
        status: f.status,
        additions: f.additions,
        deletions: f.deletions,
        changes: f.additions + f.deletions,
        ...(f.previousPath ? { previous_filename: f.previousPath } : {}),
        ...(f.patch === undefined ? {} : { patch: f.patch }),
      }));
      return page(url, files, {});
    }

    m = rest.match(/^pulls\/(\d+)\/comments$/);
    if (m && method === 'GET') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      const comments = pr.reviewComments.map((c) => ({
        id: Number(c.id),
        user: { login: c.author },
        body: c.body,
        path: c.path,
        line: c.line ?? null,
        created_at: ghTime(c.createdAt),
      }));
      return page(url, comments, {});
    }

    m = rest.match(/^issues\/(\d+)\/comments$/);
    if (m) {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      if (method === 'GET') {
        const comments = pr.issueComments.map((c) => ({
          id: Number(c.id),
          user: { login: c.author },
          body: c.body,
          created_at: ghTime(c.createdAt),
        }));
        return page(url, comments, {});
      }
      if (method === 'POST') {
        const sent = only('comment', body, ['body']);
        if (typeof sent.body !== 'string' || sent.body === '')
          return json(422, { message: 'Validation Failed' });
        const id = nextId++;
        pr.issueComments.push({
          id: String(id),
          author: seed.account,
          body: sent.body,
          createdAt: '2026-11-21T00:00:00.000Z',
        });
        return json(201, { id });
      }
    }

    m = rest.match(/^issues\/comments\/(\d+)$/);
    if (m && method === 'PATCH') {
      const comment = repo.pullRequests.flatMap((pr) => pr.issueComments).find((c) => c.id === m?.[1]);
      if (!comment) return notFound();
      // As on GitHub: an account may edit only what it wrote.
      if (comment.author !== seed.account)
        return json(403, { message: 'Must have admin rights to Repository.' });
      const sent = only('comment', body, ['body']);
      if (typeof sent.body !== 'string' || sent.body === '')
        return json(422, { message: 'Validation Failed' });
      comment.body = sent.body;
      return json(200, { id: Number(comment.id) });
    }

    m = rest.match(/^pulls\/(\d+)\/merge$/);
    if (m && method === 'PUT') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      const sent = only('merge', body, ['sha', 'merge_method']);
      if (!['merge', 'squash', 'rebase'].includes(String(sent.merge_method)))
        return json(422, { message: 'Validation Failed' });
      merges.push({ repo: repo.repo, number: pr.number, body, authorization: authorizationOf() });
      if (options.mergeAnswer !== undefined) return json(options.mergeAnswer, { message: 'refused' });
      // As on GitHub: a head that moved since the caller looked is a conflict, and nothing is merged.
      if (sent.sha !== pr.headSha)
        return json(409, { message: 'Head branch was modified. Review and try the merge again.' });
      pr.state = 'merged';
      return json(200, { merged: true, sha: 'f'.repeat(40), message: 'Pull Request successfully merged' });
    }

    m = rest.match(/^statuses\/([0-9a-f]{40,64})$/);
    if (m && method === 'POST') {
      if (!repo.pullRequests.some((pr) => pr.headSha === m?.[1])) return notFound();
      const sent = only('status', body, ['state', 'context', 'description', 'target_url']);
      if (!['success', 'failure', 'error', 'pending'].includes(String(sent.state)))
        return json(422, { message: 'Validation Failed' });
      statuses.push({ repo: repo.repo, sha: m[1] ?? '', body, authorization: authorizationOf() });
      if (options.statusAnswer !== undefined) return json(options.statusAnswer, { message: 'refused' });
      return json(201, { id: nextId++ });
    }

    m = rest.match(/^pulls\/(\d+)\/reviews$/);
    if (m && method === 'POST') {
      const pr = pull(m[1] ?? '');
      if (!pr) return notFound();
      const sent = only('review', body, ['commit_id', 'event', 'body', 'comments']);
      if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(String(sent.event))) {
        return json(422, { message: 'Validation Failed: event is not valid' });
      }
      if (sent.commit_id !== pr.headSha)
        return json(422, { message: 'Validation Failed: commit_id is not part of the pull request' });
      const comments = Array.isArray(sent.comments) ? sent.comments : [];
      const placed = comments.map((raw) => {
        const c = only('review comment', raw, ['path', 'line', 'side', 'body']);
        const file = pr.files.find((f) => f.path === c.path);
        const ok =
          c.side === 'RIGHT' &&
          typeof c.body === 'string' &&
          c.body !== '' &&
          typeof c.line === 'number' &&
          file !== undefined &&
          commentableLines(file.patch ?? '').has(c.line);
        return ok ? { path: String(c.path), line: Number(c.line), body: String(c.body) } : null;
      });
      // As on GitHub: one comment that cannot be placed fails the whole review.
      if (placed.includes(null))
        return json(422, { message: 'Unprocessable Entity: line must be part of the diff' });
      reviews.push({
        repo: repo.repo,
        number: pr.number,
        event: String(sent.event),
        body: sent.body,
        commitId: sent.commit_id,
        comments,
      });
      for (const c of placed) {
        if (c)
          pr.reviewComments.push({
            id: String(nextId++),
            author: seed.account,
            ...c,
            createdAt: '2026-11-21T00:00:00.000Z',
          });
      }
      return json(200, { id: nextId++ });
    }

    m = rest.match(/^contents(?:\/(.*))?$/);
    if (m && method === 'GET') {
      const ref = url.searchParams.get('ref');
      if (ref === null || [...url.searchParams.keys()].length !== 1)
        throw new Error(`fake GitHub: unsupported query ${url.search}`);
      if (!seedRefs(repo).has(ref)) return json(404, { message: `No commit found for the ref ${ref}` });
      const wanted = (m[1] ?? '').split('/').map(decodeURIComponent).join('/');
      if (Object.hasOwn(repo.files, wanted)) {
        const bytes = Buffer.from(repo.files[wanted] ?? '', 'utf8');
        const inline = bytes.byteLength <= 1_000_000;
        return json(200, {
          type: 'file',
          name: wanted.split('/').at(-1),
          path: wanted,
          size: bytes.byteLength,
          encoding: inline ? 'base64' : 'none',
          // GitHub wraps the base64 in lines.
          content: inline ? (bytes.toString('base64').match(/.{1,60}/g) ?? []).join('\n') : '',
        });
      }
      const entries = seedDirectory(repo.files, wanted);
      if (!entries) return notFound();
      return json(
        200,
        entries.map((e) => ({ name: e.name, path: wanted ? `${wanted}/${e.name}` : e.name, type: e.type })),
      );
    }

    throw new Error(`fake GitHub: unsupported ${method} ${path}`);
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
          if (!signal) return reject(new Error('fake GitHub: the request had no timeout'));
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
        return json(f, { message: `simulated failure for ${headers.authorization}` });
      return json(f.status, f.body ?? { message: 'simulated failure' }, f.headers);
    }

    if (url.origin !== API) throw new Error(`fake GitHub: request to ${url.origin}`);
    if (
      !app &&
      headers.authorization !== `Bearer ${TOKEN}` &&
      headers.authorization !== `Bearer ${PERSON_TOKEN}`
    )
      return json(401, { message: 'Bad credentials' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(headers['x-github-api-version'] ?? ''))
      return json(400, { message: 'Unsupported API version' });
    if (!headers['user-agent']) return json(403, { message: 'Request forbidden by administrative rules' });
    if (body !== undefined && headers['content-type'] !== 'application/json')
      return json(415, { message: 'Unsupported Media Type' });
    if (app) {
      const answered = appRoute(method, url, headers, body) ?? installationRefusal(url, headers);
      if (answered) return answered;
    }
    currentAuthorization = headers.authorization;
    return route(method, url, headers.accept ?? '', body);
  };

  const self: FakeGitHub = {
    fetch: fetchImpl as typeof fetch,
    calls,
    reviews,
    merges,
    statuses,
    minted,
    revokeTokens() {
      live.clear();
    },
    failNext(with_) {
      failure = with_;
    },
    refuseInstallationTokens() {
      refuseAll = true;
    },
  };
  return self;
}
