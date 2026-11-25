import type { TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { type JiraIssue, seedToIssues, singleProjectSeed } from './fake-jira.js';

/**
 * A stand-in for the three requests the releases adapter makes: a project's versions, a search by
 * fix version, and a search by key and label. It understands exactly the JQL the adapter writes
 * and fails loudly on anything else, so a change to those requests has to be made here on purpose.
 * The shapes are from memory of Jira Cloud's REST API and are not verified against a live site.
 */

export const SITE = 'https://example.atlassian.net';

/** The seed moved into one project, as a Jira project is, its releases and dark tickets with it. */
export function singleProjectReleaseSeed(seed: TrackerSeed, project = 'CLAIM'): TrackerSeed {
  const moved = singleProjectSeed(seed, project);
  const to = new Map<string, string>();
  for (const [i, s] of seed.slices.entries()) to.set(s.key, moved.slices[i]?.key ?? s.key);
  for (const [i, t] of seed.tasks.entries()) to.set(t.key, moved.tasks[i]?.key ?? t.key);
  for (const [i, d] of (seed.defects ?? []).entries()) to.set(d.key, moved.defects?.[i]?.key ?? d.key);
  const held = seed.releases ?? { versions: [], tickets: {}, dark: [] };
  // Jira's version ids are numbers.
  const ids = new Map(held.versions.map((version, i) => [version.id, String(10_001 + i)]));
  return {
    ...moved,
    releases: {
      versions: held.versions.map((version) => ({ ...version, id: ids.get(version.id) ?? version.id })),
      tickets: Object.fromEntries(
        Object.entries(held.tickets).map(([id, keys]) => [
          ids.get(id) ?? id,
          keys.map((key) => to.get(key) ?? key),
        ]),
      ),
      dark: held.dark.map((key) => to.get(key) ?? key),
    },
  };
}

export interface FakeJiraReleases {
  fetch: typeof fetch;
  calls: Array<{
    method: string;
    path: string;
    body: unknown;
    headers: Record<string, string>;
    redirect: unknown;
  }>;
  failNext(with_?: number | 'network' | 'redirect'): void;
  /** Issues as the fake holds them, to change before a request. */
  issues: JiraIssue[];
}

export interface FakeJiraReleasesOptions {
  project?: string;
  darkLabel?: string;
  pageSize?: number;
  /** Versions of ANOTHER project the site also holds: they must never be listed or searched. */
  foreignVersionIds?: string[];
  /** Extra versions as Jira would send them, for shapes the seed cannot express. */
  extraVersions?: Array<Record<string, unknown>>;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeJiraReleases(seed: TrackerSeed, options: FakeJiraReleasesOptions = {}): FakeJiraReleases {
  const project = options.project ?? 'CLAIM';
  const darkLabel = options.darkLabel ?? 'dark';
  const pageSize = options.pageSize ?? 2;
  const held = seed.releases ?? { versions: [], tickets: {}, dark: [] };
  const issues = seedToIssues(seed);
  for (const issue of issues) {
    const versions = Object.entries(held.tickets)
      .filter(([, keys]) => keys.includes(issue.key))
      .map(([id]) => ({ id }));
    issue.fields.fixVersions = versions;
    const labels = Array.isArray(issue.fields.labels) ? (issue.fields.labels as string[]) : [];
    issue.fields.labels = held.dark.includes(issue.key) ? [...labels, darkLabel] : labels;
  }
  const calls: FakeJiraReleases['calls'] = [];
  let failure: number | 'network' | 'redirect' | null = null;

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ method, path: url.pathname + url.search, body, headers, redirect: init?.redirect });
    if (failure !== null) {
      const f = failure;
      failure = null;
      if (f === 'network') throw new TypeError('fetch failed');
      if (f === 'redirect') throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
      return json(f, { errorMessages: ['simulated failure with a secret detail'] });
    }
    if (url.origin !== SITE) throw new Error(`fake Jira: unexpected origin ${url.origin}`);
    if (!headers.authorization?.startsWith('Basic ')) return json(401, {});

    const versions = url.pathname.match(/^\/rest\/api\/3\/project\/([A-Z][A-Z0-9_]*)\/version$/);
    if (method === 'GET' && versions) {
      if (versions[1] !== project) return json(404, {});
      const startAt = Number(url.searchParams.get('startAt') ?? '0');
      const all: Array<Record<string, unknown>> = [
        ...held.versions.map((version) => ({
          id: version.id,
          name: version.name,
          released: version.released,
          archived: false,
          ...(version.description ? { description: version.description } : {}),
          ...(version.releaseDate ? { releaseDate: version.releaseDate } : {}),
        })),
        ...(options.extraVersions ?? []),
      ];
      const values = all.slice(startAt, startAt + pageSize);
      return json(200, {
        startAt,
        maxResults: pageSize,
        total: all.length,
        isLast: startAt + pageSize >= all.length,
        values,
      });
    }

    if (method === 'POST' && url.pathname === '/rest/api/3/search/jql') {
      const jql = String((body as { jql?: unknown }).jql ?? '');
      let matching: JiraIssue[];
      const byVersion = jql.match(/^project = "([A-Z][A-Z0-9_]*)" AND fixVersion = (\d+) ORDER BY key ASC$/);
      const byLabel = jql.match(
        /^project = "([A-Z][A-Z0-9_]*)" AND key IN \(([A-Z0-9_, -]+)\) AND labels = "((?:[^"\\]|\\.)*)"$/,
      );
      if (byVersion) {
        if (byVersion[1] !== project) throw new Error('fake Jira: another project was searched');
        if ((options.foreignVersionIds ?? []).includes(byVersion[2] ?? '')) {
          return json(400, { errorMessages: ['The value does not exist for the field fixVersion.'] });
        }
        matching = issues.filter((issue) =>
          (issue.fields.fixVersions as Array<{ id: string }>).some((version) => version.id === byVersion[2]),
        );
      } else if (byLabel) {
        const keys = new Set((byLabel[2] ?? '').split(', '));
        const label = (byLabel[3] ?? '').replace(/\\(.)/g, '$1').toLowerCase();
        matching = issues.filter(
          (issue) =>
            keys.has(issue.key) &&
            (issue.fields.labels as string[]).some((held_) => held_.toLowerCase() === label),
        );
      } else {
        throw new Error(`fake Jira: unsupported JQL ${jql}`);
      }
      matching.sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
      const from = Number((body as { nextPageToken?: string }).nextPageToken ?? '0');
      const max = Math.min(pageSize, Number((body as { maxResults?: number }).maxResults ?? pageSize));
      const page = matching.slice(from, from + max);
      const wanted = new Set((body as { fields?: string[] }).fields ?? []);
      const next = from + max < matching.length ? String(from + max) : undefined;
      return json(200, {
        issues: page.map((issue) => ({
          key: issue.key,
          fields: Object.fromEntries(Object.entries(issue.fields).filter(([name]) => wanted.has(name))),
        })),
        ...(next ? { nextPageToken: next } : { isLast: true }),
      });
    }
    throw new Error(`fake Jira: unsupported ${method} ${url.pathname}`);
  };
  return {
    fetch: fetchImpl as typeof fetch,
    calls,
    issues,
    failNext: (with_ = 'network') => {
      failure = with_;
    },
  };
}
