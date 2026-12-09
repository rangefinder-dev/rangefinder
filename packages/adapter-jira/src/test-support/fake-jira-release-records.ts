import type { TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { textToAdf } from '../adf.js';
import type { JiraIssue } from './fake-jira.js';

/**
 * A stand-in for the two requests the release-issues adapter makes: one search for the issues of
 * the release type, and one read of a single issue. It understands exactly the JQL the adapter
 * writes and fails loudly on anything else. The shapes are from memory of Jira Cloud's REST API
 * and are not verified against a live site.
 */

export const RELEASE_SITE = 'https://example.atlassian.net';

export interface FakeJiraReleaseRecordsOptions {
  project?: string;
  issueType?: string;
  /** The link type the slices are linked by, as Jira names it. */
  link?: { name: string; inward: string; outward: string };
  neededByField?: string;
  ownerField?: string;
  pageSize?: number;
  /** Extra raw issues, for shapes the seed cannot express. */
  extra?: JiraIssue[];
}

export interface FakeJiraReleaseRecords {
  fetch: typeof fetch;
  calls: Array<{ method: string; path: string; body: unknown; redirect: unknown }>;
  issues: JiraIssue[];
  failNext(with_?: number | 'network'): void;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeJiraReleaseRecords(
  seed: TrackerSeed,
  options: FakeJiraReleaseRecordsOptions = {},
): FakeJiraReleaseRecords {
  const project = options.project ?? 'CLAIM';
  const issueType = options.issueType ?? 'Release';
  const link = options.link ?? { name: 'Release', inward: 'is released with', outward: 'releases' };
  const pageSize = options.pageSize ?? 100;
  const issues: JiraIssue[] = [
    ...(seed.releaseRecords ?? []).map((record): JiraIssue => {
      return {
        key: record.key,
        fields: {
          summary: record.name,
          issuetype: { name: issueType },
          status: {
            name: record.status,
            statusCategory: { key: record.done ? 'done' : 'indeterminate' },
          },
          description: record.outcome === '' ? null : textToAdf(record.outcome),
          labels: [],
          ...(options.neededByField ? { [options.neededByField]: record.neededBy } : {}),
          ...(options.ownerField
            ? { [options.ownerField]: record.owner === null ? null : { displayName: record.owner } }
            : {}),
          issuelinks: record.sliceKeys.map((sliceKey) => ({
            id: `link-${record.key}-${sliceKey}`,
            type: link,
            inwardIssue: { key: sliceKey, fields: { summary: 'a slice' } },
          })),
        },
      };
    }),
    ...(options.extra ?? []),
  ];
  const calls: FakeJiraReleaseRecords['calls'] = [];
  let failure: number | 'network' | null = null;

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname + url.search, body, redirect: init?.redirect });
    if (failure !== null) {
      const f = failure;
      failure = null;
      if (f === 'network') throw new TypeError('fetch failed');
      return json(f, { errorMessages: ['simulated failure with a secret detail'] });
    }
    if (url.origin !== RELEASE_SITE) throw new Error(`fake Jira: unexpected origin ${url.origin}`);

    if (method === 'POST' && url.pathname === '/rest/api/3/search/jql') {
      const jql = String((body as { jql?: unknown }).jql ?? '');
      const found = jql.match(
        /^project = "([A-Z][A-Z0-9_]*)" AND issuetype = "((?:[^"\\]|\\.)*)" AND \(statusCategory != Done OR updated >= -90d\) ORDER BY key ASC$/,
      );
      if (!found) throw new Error(`fake Jira: unsupported JQL ${jql}`);
      if (found[1] !== project) throw new Error('fake Jira: another project was searched');
      const type = (found[2] ?? '').replace(/\\(.)/g, '$1').toLowerCase();
      const matching = issues
        .filter((issue) => String((issue.fields.issuetype as { name?: string }).name).toLowerCase() === type)
        .sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
      const from = Number((body as { nextPageToken?: string }).nextPageToken ?? '0');
      const max = Math.min(pageSize, Number((body as { maxResults?: number }).maxResults ?? pageSize));
      const wanted = new Set((body as { fields?: string[] }).fields ?? []);
      const next = from + max < matching.length ? String(from + max) : undefined;
      return json(200, {
        issues: matching.slice(from, from + max).map((issue) => ({
          key: issue.key,
          fields: Object.fromEntries(Object.entries(issue.fields).filter(([name]) => wanted.has(name))),
        })),
        ...(next ? { nextPageToken: next } : { isLast: true }),
      });
    }
    const one = url.pathname.match(/^\/rest\/api\/3\/issue\/([A-Z][A-Z0-9_]*-\d+)$/);
    if (method === 'GET' && one) {
      const issue = issues.find((held) => held.key === one[1]);
      if (!issue) return json(404, {});
      const wanted = new Set((url.searchParams.get('fields') ?? '').split(','));
      return json(200, {
        key: issue.key,
        fields: Object.fromEntries(Object.entries(issue.fields).filter(([name]) => wanted.has(name))),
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
