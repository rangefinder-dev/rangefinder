/**
 * A stand-in for LaunchDarkly's REST API v2, as far as this adapter uses it. The shapes are
 * written from memory of the documentation and have NOT been checked against a real account.
 * It answers GET only: anything else is answered 405 and noted, so a test can prove that nothing
 * was ever written.
 */
export interface FakeTargeting {
  on: boolean;
  /** A moment, in milliseconds. */
  lastModified?: number;
  targets?: Array<{ values: string[]; variation: number }>;
  rules?: Array<{
    variation?: number;
    rollout?: { variations: Array<{ variation: number; weight: number }> };
  }>;
  fallthrough?: {
    variation?: number;
    rollout?: { variations: Array<{ variation: number; weight: number }> };
  };
  offVariation?: number;
}

export interface FakeFlag {
  key: string;
  archived?: boolean;
  /** Variation 0 is true and 1 is false, as a boolean flag has them. */
  environments: Record<string, FakeTargeting>;
}

export interface FakeAuditEntry {
  flagKey: string;
  date: number;
  actions: string[];
  environment?: string;
  /** What LaunchDarkly writes of it: may hold a markdown link with an address, as the real one does. */
  shortDescription?: string;
  member?: { firstName?: string; lastName?: string; email?: string };
}

export interface SeenRequest {
  url: string;
  method: string;
  authorization: string | null;
  apiVersion: string | null;
  redirect: string | undefined;
  hasSignal: boolean;
}

export interface FakeLaunchDarkly {
  fetch: typeof fetch;
  requests: SeenRequest[];
  /** Every request that was not a GET. There should never be one. */
  writes: SeenRequest[];
  flags: FakeFlag[];
  audit: FakeAuditEntry[];
  /** Environments the project has, for the probe. */
  projectEnvironments: string[];
  /** Every request fails as the network would. */
  down: boolean;
  /** Every request is answered with a redirect. */
  redirectTo: string | null;
  /** The next answer, whatever was asked, once. */
  nextAnswer: Response | null;
  /** The audit log is refused with 403, as a token without that role is. */
  auditForbidden: boolean;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeLaunchDarkly(
  baseUrl: string,
  project: string,
  token: string,
  initial: { flags?: FakeFlag[]; audit?: FakeAuditEntry[] } = {},
): FakeLaunchDarkly {
  const fake: FakeLaunchDarkly = {
    requests: [],
    writes: [],
    flags: initial.flags ?? [],
    audit: initial.audit ?? [],
    projectEnvironments: ['test', 'production'],
    down: false,
    redirectTo: null,
    nextAnswer: null,
    auditForbidden: false,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const seen: SeenRequest = {
        url,
        method: init?.method ?? 'GET',
        authorization: headers.get('authorization'),
        apiVersion: headers.get('ld-api-version'),
        redirect: init?.redirect,
        hasSignal: init?.signal != null,
      };
      fake.requests.push(seen);
      if (seen.method !== 'GET') {
        fake.writes.push(seen);
        return json({ message: 'read only' }, 405);
      }
      if (fake.down) throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
      if (fake.redirectTo !== null) {
        // What Node's fetch does with `redirect: 'error'`; anything else would have followed it.
        if (init?.redirect === 'error') {
          throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
        }
        return json({ followed: fake.redirectTo });
      }
      if (fake.nextAnswer) {
        const answer = fake.nextAnswer;
        fake.nextAnswer = null;
        return answer;
      }
      if (!url.startsWith(`${baseUrl}/`)) return json({ message: 'no such host' }, 404);
      // The token is the whole of the Authorization header, with no scheme, as LaunchDarkly takes it.
      if (seen.authorization !== token)
        return json({ code: 'unauthorized', message: 'Invalid access token' }, 401);
      const path = url.slice(baseUrl.length);
      const one = /^\/api\/v2\/flags\/([^/?]+)\/([^/?]+)$/.exec(path);
      if (one) {
        if (decodeURIComponent(one[1] as string) !== project) return json({ code: 'not_found' }, 404);
        const flag = fake.flags.find((f) => f.key === decodeURIComponent(one[2] as string));
        if (!flag) return json({ code: 'not_found', message: 'Unknown feature flag' }, 404);
        return json({
          key: flag.key,
          archived: flag.archived ?? false,
          variations: [{ value: true }, { value: false }],
          environments: Object.fromEntries(
            Object.entries(flag.environments).map(([name, env]) => [
              name,
              {
                on: env.on,
                _lastModified: env.lastModified,
                targets: env.targets ?? [],
                rules: env.rules ?? [],
                fallthrough: env.fallthrough ?? { variation: 1 },
                offVariation: env.offVariation ?? 1,
              },
            ]),
          ),
        });
      }
      if (path.startsWith('/api/v2/auditlog?')) {
        if (fake.auditForbidden) return json({ code: 'forbidden' }, 403);
        const query = new URL(url).searchParams;
        const spec = query.get('spec') ?? '';
        const wanted = /:flag\/(.+)$/.exec(spec)?.[1];
        const after = Number(query.get('after') ?? 0);
        const limit = Number(query.get('limit') ?? 20);
        const items = fake.audit
          .filter((entry) => (wanted === undefined || entry.flagKey === wanted) && entry.date >= after)
          .sort((a, b) => b.date - a.date)
          .slice(0, limit)
          .map((entry) => ({
            _id: `entry-${entry.date}`,
            date: entry.date,
            kind: 'flag',
            titleVerb: 'changed',
            shortDescription: entry.shortDescription,
            member: entry.member,
            accesses: entry.actions.map((action) => ({
              action,
              resource: `proj/${project}${entry.environment ? `:env/${entry.environment}` : ''}:flag/${entry.flagKey}`,
            })),
          }));
        return json({ items });
      }
      const proj = /^\/api\/v2\/projects\/([^/?]+)/.exec(path);
      if (proj) {
        if (decodeURIComponent(proj[1] as string) !== project) return json({ code: 'not_found' }, 404);
        return json({
          key: project,
          environments: { items: fake.projectEnvironments.map((key) => ({ key })) },
        });
      }
      return json({ code: 'not_found' }, 404);
    }) as typeof fetch,
  };
  return fake;
}
