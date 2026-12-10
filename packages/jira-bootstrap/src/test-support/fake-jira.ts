/**
 * A stand-in Jira for the bootstrap script's tests: an in-memory site that answers exactly the
 * requests the script is allowed to make, records every one, and answers anything else with a 404
 * so that a request nobody planned shows up as a failed test. The shapes are written from memory of
 * Jira Cloud's REST API and are not verified against a live site.
 */

export const SITE = 'https://example.atlassian.net';
export const EMAIL = 'admin@example.test';
/** A token that must never appear in anything the script prints, writes or throws. */
export const SENTINEL_TOKEN = 'SENTINEL-token-0123456789-abcdef';

export interface RecordedRequest {
  method: string;
  /** Path and query, as sent. */
  path: string;
  origin: string;
  body: unknown;
  authorization: string | null;
  redirect: RequestRedirect | undefined;
}

interface FakeField {
  id: string;
  name: string;
  custom: boolean;
  schema: { type: string; custom?: string };
  scope?: { type: string; project: { id: string } };
}

interface FakeIssue {
  key: string;
  id: string;
  fields: Record<string, unknown>;
}

export interface FakeJiraOptions {
  style?: 'next-gen' | 'classic';
  project?: string;
  issueTypes?: string[];
  /** Names, or names with Jira's category key (otherwise a category by the name's usual meaning). */
  statuses?: Array<string | { name: string; category: 'new' | 'indeterminate' | 'done' }>;
  /** Answers by "METHOD /path-prefix": the status to give instead of working. */
  refuse?: Record<string, number>;
  /** Answer 429 with this Retry-After this many times before the first matching request works. */
  rateLimit?: { match: string; times: number; retryAfter: string };
  /** A response to give for "METHOD /path-prefix" in place of the real one, to test shapes it does not know. */
  override?: Record<string, unknown>;
  /** Links, as the site already has them. */
  linkTypes?: Array<{ name: string; inward: string; outward: string }>;
  /** Fields the site already has, global or scoped. */
  fields?: FakeField[];
  /** Versions already there. */
  versions?: string[];
  /** Pages of versions of this size (to test the page cap). */
  versionPageSize?: number;
  /** A fetch error whose message contains the token, for the path matching this. */
  networkFailure?: string;
  /** The same, but only for a request whose "METHOD /path" starts with this. */
  networkFailureOn?: string;
  /** Answer the nth (1-based) request starting with "METHOD /path" with this status, once. */
  failNth?: { match: string; n: number; status: number };
  /** Jira puts the sentinel token in text it sends back, where a careless script might print it. */
  echoSentinelIn?: 'displayName' | 'projectName';
  /** The project name Jira gives. */
  projectName?: string;
}

export interface FakeJira {
  fetch: typeof fetch;
  requests: RecordedRequest[];
  /** Requests that changed something (everything but a GET and the search that only reads). */
  writes(): RecordedRequest[];
  state: {
    issueTypes: Array<{ id: string; name: string; subtask: boolean; inProject: boolean }>;
    fields: FakeField[];
    options: Record<string, string[]>;
    linkTypes: Array<{ id: string; name: string; inward: string; outward: string }>;
    versions: Array<{ id: string; name: string; released: boolean }>;
    issues: FakeIssue[];
  };
  /** What the owner would do by hand on a team-managed project: add a field to the project. */
  addProjectField(name: string, type: 'option' | 'string' | 'date'): string;
  addStatus(name: string): void;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

export function fakeJira(options: FakeJiraOptions = {}): FakeJira {
  const key = options.project ?? 'RF';
  const projectId = '10000';
  const style = options.style ?? 'next-gen';
  const defaultCategory = (name: string): 'new' | 'indeterminate' | 'done' => {
    const n = name.toLowerCase();
    if (['to do', 'backlog', 'ready for dev', 'selected for development'].includes(n)) return 'new';
    if (['done', 'released', 'ready for release', 'deployed', 'closed'].includes(n)) return 'done';
    return 'indeterminate';
  };
  const statusNames = (options.statuses ?? ['To Do', 'In Progress', 'Done']).map((s) =>
    typeof s === 'string' ? { name: s, category: defaultCategory(s) } : s,
  );
  const counts = new Map<string, number>();
  const state: FakeJira['state'] = {
    issueTypes: (options.issueTypes ?? ['Epic', 'Story', 'Subtask', 'Bug']).map((name, i) => ({
      id: String(10100 + i),
      name,
      subtask: /sub-?task/i.test(name),
      inProject: true,
    })),
    fields: [...(options.fields ?? [])],
    options: {},
    linkTypes: (options.linkTypes ?? [{ name: 'Relates', inward: 'relates to', outward: 'relates to' }]).map(
      (l, i) => ({ id: String(20000 + i), ...l }),
    ),
    versions: (options.versions ?? []).map((name, i) => ({ id: String(30000 + i), name, released: false })),
    issues: [],
  };
  let nextId = 10200;
  const requests: RecordedRequest[] = [];
  const rateLeft = { times: options.rateLimit?.times ?? 0 };
  const expected = `Basic ${Buffer.from(`${EMAIL}:${SENTINEL_TOKEN}`).toString('base64')}`;

  // The list holds every field the account can see, project-scoped ones of other projects included.
  const visibleFields = () => state.fields;

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const path = url.pathname + url.search;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({
      method,
      path,
      origin: url.origin,
      body,
      authorization: headers.get('authorization'),
      redirect: init?.redirect,
    });
    const label = `${method} ${url.pathname}`;
    if (
      (options.networkFailure && url.pathname.startsWith(options.networkFailure)) ||
      (options.networkFailureOn && label.startsWith(options.networkFailureOn))
    ) {
      // A real network error can carry anything; this one carries the token on purpose.
      throw new Error(`connect failed for ${expected} ${SENTINEL_TOKEN}`);
    }
    if (headers.get('authorization') !== expected) return json(401, { errorMessages: ['no'] });
    if (options.rateLimit && label.startsWith(options.rateLimit.match) && rateLeft.times > 0) {
      rateLeft.times -= 1;
      return json(429, {}, { 'retry-after': options.rateLimit.retryAfter });
    }
    if (options.failNth && label === options.failNth.match) {
      const n = (counts.get(options.failNth.match) ?? 0) + 1;
      counts.set(options.failNth.match, n);
      if (n === options.failNth.n) return json(options.failNth.status, { errorMessages: ['no'] });
    }
    for (const [prefix, status] of Object.entries(options.refuse ?? {})) {
      if (label.startsWith(prefix)) return json(status, { errorMessages: [`refused ${SENTINEL_TOKEN}`] });
    }
    for (const [prefix, answer] of Object.entries(options.override ?? {})) {
      if (label.startsWith(prefix)) return json(200, answer);
    }

    if (label === 'GET /rest/api/3/myself') {
      return json(200, {
        accountId: 'acc-1',
        displayName: options.echoSentinelIn === 'displayName' ? `Admin ${SENTINEL_TOKEN}` : 'Admin Person',
        emailAddress: EMAIL,
      });
    }
    if (label === `GET /rest/api/3/project/${key}`) {
      return json(200, {
        id: projectId,
        key,
        name:
          options.echoSentinelIn === 'projectName'
            ? `RF ${SENTINEL_TOKEN}`
            : (options.projectName ?? 'Rangefinder'),
        style,
        simplified: style === 'next-gen',
        issueTypes: state.issueTypes
          .filter((t) => t.inProject)
          .map((t) => ({ id: t.id, name: t.name, subtask: t.subtask })),
      });
    }
    if (label === `GET /rest/api/3/project/${key}/statuses`) {
      return json(
        200,
        state.issueTypes
          .filter((t) => t.inProject)
          .map((t) => ({
            id: t.id,
            name: t.name,
            subtask: t.subtask,
            statuses: statusNames.map((s, i) => ({
              id: String(40000 + i),
              name: s.name,
              statusCategory: { key: s.category },
            })),
          })),
      );
    }
    if (label === 'GET /rest/api/3/issuetype') {
      return json(
        200,
        state.issueTypes.map((t) => ({ id: t.id, name: t.name, subtask: t.subtask })),
      );
    }
    if (label === 'GET /rest/api/3/issuetype/project') {
      return json(
        200,
        state.issueTypes
          .filter((t) => t.inProject)
          .map((t) => ({ id: t.id, name: t.name, subtask: t.subtask })),
      );
    }
    if (label === 'POST /rest/api/3/issuetype') {
      const b = body as { name: string; type?: string };
      const created = {
        id: String(nextId++),
        name: b.name,
        subtask: b.type === 'subtask',
        // A global type is not in any project's scheme until an admin puts it there.
        inProject: false,
      };
      state.issueTypes.push(created);
      return json(201, { id: created.id, name: created.name, subtask: created.subtask });
    }
    if (label === 'GET /rest/api/3/field') return json(200, visibleFields());
    if (label === 'POST /rest/api/3/field') {
      const b = body as { name: string; type: string };
      const id = `customfield_${nextId++}`;
      const short = b.type.split(':').pop() ?? '';
      state.fields.push({
        id,
        name: b.name,
        custom: true,
        schema: {
          type: short === 'select' ? 'option' : short === 'datepicker' ? 'date' : 'string',
          custom: b.type,
        },
      });
      return json(201, { id, name: b.name });
    }
    const context = /^\/rest\/api\/3\/field\/([^/]+)\/context$/.exec(url.pathname);
    if (context && method === 'GET') {
      return json(200, {
        isLast: true,
        values: [{ id: '90000', name: 'Default Configuration Scheme', isGlobalContext: true }],
      });
    }
    const option = /^\/rest\/api\/3\/field\/([^/]+)\/context\/([^/]+)\/option$/.exec(url.pathname);
    if (option && method === 'GET') {
      const id = option[1] as string;
      return json(200, {
        isLast: true,
        values: (state.options[id] ?? []).map((value, i) => ({ id: String(50000 + i), value })),
      });
    }
    if (option && method === 'POST') {
      const id = option[1] as string;
      const b = body as { options: Array<{ value: string }> };
      state.options[id] = [...(state.options[id] ?? []), ...b.options.map((o) => o.value)];
      return json(200, { options: b.options });
    }
    if (label === 'GET /rest/api/3/issueLinkType') return json(200, { issueLinkTypes: state.linkTypes });
    if (label === 'POST /rest/api/3/issueLinkType') {
      const b = body as { name: string; inward: string; outward: string };
      const created = { id: String(nextId++), ...b };
      state.linkTypes.push(created);
      return json(201, created);
    }
    if (label === `GET /rest/api/3/project/${key}/version`) {
      const size = options.versionPageSize ?? 50;
      const startAt = Number(url.searchParams.get('startAt') ?? 0);
      const values = state.versions.slice(startAt, startAt + size);
      return json(200, {
        startAt,
        maxResults: size,
        total: state.versions.length,
        isLast: startAt + size >= state.versions.length,
        values,
      });
    }
    if (label === 'POST /rest/api/3/version') {
      const b = body as { name: string; projectId: number; released?: boolean };
      const created = { id: String(nextId++), name: b.name, released: b.released === true };
      state.versions.push(created);
      return json(201, created);
    }
    if (label === 'POST /rest/api/3/search/jql') {
      const b = body as { jql: string };
      const label_ = /labels = "([^"]+)"/.exec(b.jql)?.[1];
      const found = state.issues.filter((i) => (i.fields.labels as string[]).includes(label_ ?? ''));
      return json(200, {
        issues: found.map((i) => ({ id: i.id, key: i.key, fields: { summary: i.fields.summary } })),
        isLast: true,
      });
    }
    if (label === 'POST /rest/api/3/issue') {
      const b = body as { fields: Record<string, unknown> };
      const n = state.issues.length + 1;
      const issue = { key: `${key}-${n}`, id: String(60000 + n), fields: b.fields };
      state.issues.push(issue);
      return json(201, { id: issue.id, key: issue.key });
    }
    const one = /^\/rest\/api\/3\/issue\/([A-Z0-9-]+)$/.exec(url.pathname);
    if (one && method === 'GET') {
      const issue = state.issues.find((i) => i.key === one[1]);
      if (!issue) return json(404, {});
      const f = issue.fields as {
        summary: string;
        labels: string[];
        issuetype: { name: string };
        parent?: { key: string };
      };
      return json(200, {
        key: issue.key,
        fields: { summary: f.summary, labels: f.labels, issuetype: f.issuetype, parent: f.parent },
      });
    }
    return json(404, { errorMessages: ['not a request the script should make'] });
  };

  return {
    fetch: fetchImpl as typeof fetch,
    requests,
    state,
    writes: () =>
      requests.filter(
        (r) => r.method !== 'GET' && !(r.method === 'POST' && r.path === '/rest/api/3/search/jql'),
      ),
    addProjectField(name, type) {
      const id = `customfield_${nextId++}`;
      state.fields.push({
        id,
        name,
        custom: true,
        schema: { type },
        scope: { type: 'PROJECT', project: { id: projectId } },
      });
      return id;
    },
    addStatus(name) {
      statusNames.push({ name, category: defaultCategory(name) });
    },
  };
}
