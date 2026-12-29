/**
 * Stand-ins for the GitHub Deployments API and the GitLab deployments API, in process: each is a
 * `fetch` that opens no socket, so the no-network guard stays green. They understand only the
 * requests the adapters send, answer anything else 404 and record every request, so a test can show
 * that only reads were made. They keep nothing that is written, because nothing is.
 *
 * Every shape here was written from memory of the two REST APIs and is NOT checked against a real
 * GitHub or GitLab: the adapters and these fakes can agree with each other and both be wrong.
 */

export const GITHUB_BASE = 'https://api.github.example';
export const GITLAB_BASE = 'https://gitlab.example/api/v4';
export const TOKEN = 'dep-SECRETtokenVALUE123';
/** Where a careless client would end up. Nothing should ever be sent here. */
export const ELSEWHERE = 'https://elsewhere.example';

export interface SeedStatus {
  /** GitHub's words: success, failure, error, in_progress, queued, pending, inactive. */
  state: string;
  at: string;
  targetUrl?: string | null;
}

export interface SeedDeployment {
  id: number;
  ref: string;
  sha: string;
  environment: string;
  createdAt: string;
  /** Newest first, as GitHub lists them. */
  statuses: SeedStatus[];
}

export interface SeedRepo {
  repo: string;
  /** The environments the repository has. Null: listing them is refused (403). */
  environments: string[] | null;
  deployments: SeedDeployment[];
  /** The token may not read this repository's deployments. */
  denied?: boolean;
  /** There is no such repository for this token. */
  missing?: boolean;
}

export interface DeploymentsSeed {
  repos: SeedRepo[];
}

export interface FakeDeploymentsOptions {
  /** Answer every request with this status. */
  failWith?: number;
  /** Answer with a rate limit. */
  rateLimited?: boolean;
  /** Answer with a redirect to ELSEWHERE. */
  redirect?: boolean;
  /** Answer with a web page (a sign-in page in front of the service). */
  html?: boolean;
  /** Answer with a body of the wrong shape. */
  badShape?: boolean;
  /** Fail the way a network does, with the address and the credential in the message. */
  network?: boolean;
}

export interface FakeRequest {
  method: string;
  /** Path and query, as sent. Never a header. */
  path: string;
}

export interface FakeDeployments {
  fetch: typeof fetch;
  requests: FakeRequest[];
  /** Every request that was not a GET. Always empty for a read-only adapter. */
  writes(): FakeRequest[];
}

/** A fixed, made-up history, dated back from `now`, with every state and environment the readings tell apart. */
export function sampleDeployments(now: Date): DeploymentsSeed {
  const ago = (hours: number): string => new Date(now.getTime() - hours * 3_600_000).toISOString();
  return {
    repos: [
      {
        repo: 'example/service',
        environments: ['production', 'staging'],
        deployments: [
          {
            id: 906,
            ref: 'v1.4.0',
            sha: 'f00dfeedf00dfeedf00dfeedf00dfeedf00dfeed',
            environment: 'production',
            createdAt: ago(1),
            statuses: [{ state: 'in_progress', at: ago(0.9) }],
          },
          {
            id: 905,
            ref: 'v1.3.1',
            sha: 'abcdef0123456789abcdef0123456789abcdef01',
            environment: 'production',
            createdAt: ago(5),
            statuses: [
              { state: 'failure', at: ago(4.8), targetUrl: 'https://ci.example/run/905' },
              { state: 'in_progress', at: ago(4.95) },
            ],
          },
          {
            id: 904,
            ref: 'v1.3.0',
            sha: '1234567890abcdef1234567890abcdef12345678',
            environment: 'production',
            createdAt: ago(30),
            statuses: [
              { state: 'inactive', at: ago(5) },
              { state: 'success', at: ago(29), targetUrl: 'https://ci.example/run/904' },
              { state: 'in_progress', at: ago(29.5) },
            ],
          },
          {
            id: 903,
            ref: 'feature/x',
            sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            environment: 'staging',
            createdAt: ago(40),
            statuses: [{ state: 'success', at: ago(39.5), targetUrl: 'http://insecure.example/run' }],
          },
          {
            id: 902,
            ref: 'v1.2.9',
            sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            environment: 'production',
            createdAt: ago(24 * 10),
            statuses: [{ state: 'success', at: ago(24 * 10 - 0.1) }],
          },
        ],
      },
      {
        repo: 'example/worker',
        environments: ['Production'],
        deployments: [
          {
            id: 77,
            ref: 'main',
            sha: 'cccccccccccccccccccccccccccccccccccccccc',
            environment: 'Production',
            createdAt: ago(10),
            statuses: [{ state: 'success', at: ago(9.9) }],
          },
          {
            id: 76,
            ref: 'main',
            sha: 'dddddddddddddddddddddddddddddddddddddddd',
            environment: 'Production',
            createdAt: ago(12),
            statuses: [],
          },
        ],
      },
    ],
  };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function common(
  options: FakeDeploymentsOptions,
  url: URL,
  headers: Headers,
  secret: string,
  scheme: 'github' | 'gitlab',
): Response | null {
  if (options.network) throw new TypeError(`fetch failed: ${url.href} with ${secret}`);
  if (options.redirect) {
    return new Response(null, { status: 302, headers: { location: `${ELSEWHERE}/stolen` } });
  }
  if (options.rateLimited) {
    return scheme === 'github'
      ? json({ message: 'rate limit' }, 403, {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1900000000',
        })
      : json({ message: 'rate limit' }, 429, { 'retry-after': '30' });
  }
  if (options.html) {
    return new Response('<!DOCTYPE html><html><body>Sign in</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
  }
  if (options.failWith) return json({ message: 'failed' }, options.failWith);
  const sent = scheme === 'github' ? headers.get('authorization') : headers.get('private-token');
  const expected = scheme === 'github' ? `Bearer ${secret}` : secret;
  if (sent !== expected) return json({ message: 'Bad credentials' }, 401);
  return null;
}

const paged = <T>(rows: T[], url: URL): T[] => {
  const per = Math.min(100, Math.max(1, Number(url.searchParams.get('per_page') ?? 30)));
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1));
  return rows.slice((page - 1) * per, page * per);
};

export function fakeGitHubDeployments(
  seed: DeploymentsSeed,
  options: FakeDeploymentsOptions = {},
  base: string = GITHUB_BASE,
): FakeDeployments {
  const requests: FakeRequest[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = init?.method ?? 'GET';
    requests.push({ method, path: `${url.pathname}${url.search}` });
    const headers = new Headers(init?.headers);
    const early = common(options, url, headers, TOKEN, 'github');
    if (early) return early;
    if (url.origin !== new URL(base).origin || method !== 'GET') return json({ message: 'Not Found' }, 404);
    const deployments = /^\/repos\/([^/]+\/[^/]+)\/deployments$/.exec(url.pathname);
    const statuses = /^\/repos\/([^/]+\/[^/]+)\/deployments\/(\d+)\/statuses$/.exec(url.pathname);
    const environments = /^\/repos\/([^/]+\/[^/]+)\/environments$/.exec(url.pathname);
    const name = (deployments ?? statuses ?? environments)?.[1]?.toLowerCase();
    const repo = seed.repos.find((one) => one.repo.toLowerCase() === name);
    if (!repo || repo.missing) return json({ message: 'Not Found' }, 404);
    if (repo.denied) return json({ message: 'Resource not accessible by personal access token' }, 403);
    if (deployments) {
      const newest = [...repo.deployments].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      return json(
        paged(newest, url).map((one) => ({
          id: one.id,
          sha: one.sha,
          ref: one.ref,
          environment: one.environment,
          created_at: one.createdAt,
          creator: { login: 'someone' },
        })),
      );
    }
    if (statuses) {
      const found = repo.deployments.find((one) => String(one.id) === statuses[2]);
      if (!found) return json({ message: 'Not Found' }, 404);
      return json(
        paged(found.statuses, url).map((one) => ({
          state: one.state,
          created_at: one.at,
          target_url: one.targetUrl ?? null,
          log_url: null,
        })),
      );
    }
    if (environments) {
      if (repo.environments === null) return json({ message: 'Must have admin rights to Repository.' }, 403);
      return json({
        total_count: repo.environments.length,
        environments: repo.environments.map((one) => ({ name: one })),
      });
    }
    return json({ message: 'Not Found' }, 404);
  };
  return {
    fetch: (options.badShape ? async () => json({ not: 'a list' }) : fetchImpl) as typeof fetch,
    requests,
    writes: () => requests.filter((one) => one.method !== 'GET'),
  };
}

const GITLAB_STATUS: Record<string, string> = {
  success: 'success',
  inactive: 'success',
  failure: 'failed',
  error: 'failed',
  in_progress: 'running',
  queued: 'created',
  pending: 'created',
  canceled: 'canceled',
};

export function fakeGitLabDeployments(
  seed: DeploymentsSeed,
  options: FakeDeploymentsOptions = {},
  base: string = GITLAB_BASE,
): FakeDeployments {
  const requests: FakeRequest[] = [];
  const origin = new URL(base);
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = init?.method ?? 'GET';
    requests.push({ method, path: `${url.pathname}${url.search}` });
    const headers = new Headers(init?.headers);
    const early = common(options, url, headers, TOKEN, 'gitlab');
    if (early) return early;
    if (url.origin !== origin.origin || method !== 'GET') return json({ message: '404 Not Found' }, 404);
    const rest = url.pathname.slice(origin.pathname.length);
    const match = /^\/projects\/([^/]+)\/(deployments|environments)$/.exec(rest);
    if (!match) return json({ message: '404 Not Found' }, 404);
    const name = decodeURIComponent(match[1] ?? '').toLowerCase();
    const repo = seed.repos.find((one) => one.repo.toLowerCase() === name);
    if (!repo || repo.missing) return json({ message: '404 Project Not Found' }, 404);
    if (repo.denied) return json({ message: '403 Forbidden' }, 403);
    if (match[2] === 'environments') {
      return json((repo.environments ?? []).map((one, id) => ({ id, name: one })));
    }
    const after = Date.parse(url.searchParams.get('updated_after') ?? '');
    const newest = [...repo.deployments]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .filter((one) => Number.isNaN(after) || Date.parse(one.statuses[0]?.at ?? one.createdAt) >= after);
    return json(
      paged(newest, url).map((one) => {
        const latest = one.statuses[0];
        return {
          id: one.id,
          iid: one.id,
          ref: one.ref,
          sha: one.sha,
          created_at: one.createdAt,
          updated_at: latest?.at ?? one.createdAt,
          finished_at: one.statuses.find((status) => status.state === 'success')?.at ?? latest?.at ?? null,
          status: GITLAB_STATUS[latest?.state ?? 'queued'] ?? 'created',
          environment: { id: 1, name: one.environment },
          deployable: {
            web_url: latest?.targetUrl ?? null,
            pipeline: { web_url: latest?.targetUrl ?? null },
          },
          user: { username: 'someone' },
        };
      }),
    );
  };
  return {
    fetch: (options.badShape ? async () => json({ not: 'a list' }) : fetchImpl) as typeof fetch,
    requests,
    writes: () => requests.filter((one) => one.method !== 'GET'),
  };
}
