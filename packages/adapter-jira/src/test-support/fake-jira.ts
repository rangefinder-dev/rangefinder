import type { TrackerSeed } from '@rangefinder-dev/adapter-memory';
import type { Stage } from '@rangefinder-dev/core';

/**
 * A stand-in for Jira Cloud's REST API, built from the same seed the contract tests use.
 * It understands only the queries the adapter sends, and fails loudly on anything else,
 * so a change to those queries has to be made here on purpose.
 */

export const STAGE_TO_STATUS: Record<Stage, string> = {
  backlog: 'Backlog',
  ready: 'Ready for Dev',
  'in-build': 'In Dev',
  'in-review': 'Code Review',
  handover: 'Handover',
  'in-testing': 'In QA',
  'ready-for-release': 'Ready for Release',
  released: 'Released',
};

export const TEAM_FIELD = 'customfield_10001';

export interface JiraIssue {
  key: string;
  fields: Record<string, unknown>;
}

export interface FakeJiraOptions {
  pageSize?: number;
  /** Extra raw issues, for cases the seed cannot express (odd statuses, odd shapes). */
  extraIssues?: JiraIssue[];
}

export interface FakeJira {
  fetch: typeof fetch;
  calls: Array<{ method: string; path: string; body: unknown; headers: Record<string, string> }>;
  /** Make the next request answer with this status (or throw, for 'network'). */
  failNext(with_: number | 'network', body?: unknown): void;
}

/**
 * The sample data rewritten the way one Jira project holds it: every key in the same project,
 * epics included, and example ids following the slice's new key.
 */
export function singleProjectSeed(seed: TrackerSeed, project = 'CLAIM'): TrackerSeed {
  const renamed = new Map<string, string>();
  let next = 301;
  const move = (key: string) => {
    renamed.set(key, key.startsWith(`${project}-`) ? key : `${project}-${next++}`);
  };
  for (const [i, f] of seed.features.entries()) renamed.set(f.key, `${project}-${101 + i}`);
  for (const s of seed.slices) move(s.key);
  for (const t of seed.tasks) move(t.key);
  const to = (key: string) => renamed.get(key) ?? key;
  return {
    features: seed.features.map((f) => ({ ...f, key: to(f.key) })),
    slices: seed.slices.map((s) => ({
      ...s,
      key: to(s.key),
      featureKey: s.featureKey ? to(s.featureKey) : null,
      examples: s.examples.map((e, i) => ({ ...e, id: `${to(s.key)}-E${i + 1}` })),
    })),
    tasks: seed.tasks.map((t) => ({ ...t, key: to(t.key), sliceKey: to(t.sliceKey) })),
  };
}

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

/** UTC ISO time rendered the way Jira does, in a +1100 offset. */
function jiraTime(iso: string): string {
  const shifted = new Date(new Date(iso).getTime() + 11 * 3600_000).toISOString();
  return shifted.replace('Z', '+1100');
}

export function seedToIssues(seed: TrackerSeed): JiraIssue[] {
  const issues: JiraIssue[] = [];
  for (const f of seed.features) {
    issues.push({
      key: f.key,
      fields: { summary: f.title, issuetype: { name: 'Epic' }, status: { name: 'In Progress' } },
    });
  }
  for (const s of seed.slices) {
    const lines = s.intent ? [paragraph(s.intent)] : [];
    for (const e of s.examples) {
      lines.push(paragraph(`Given ${e.given}`), paragraph(`When ${e.when}`), paragraph(`Then ${e.then}`));
    }
    issues.push({
      key: s.key,
      fields: {
        summary: s.title,
        issuetype: { name: 'Story' },
        status: { name: STAGE_TO_STATUS[s.stage] },
        parent: s.featureKey ? { key: s.featureKey, fields: { issuetype: { name: 'Epic' } } } : undefined,
        description: lines.length ? { type: 'doc', version: 1, content: lines } : null,
        updated: jiraTime(s.updatedAt),
        labels: [],
        [TEAM_FIELD]: s.owningTeam ? { id: 'team-id', name: s.owningTeam } : null,
      },
    });
  }
  for (const t of seed.tasks) {
    issues.push({
      key: t.key,
      fields: {
        summary: t.title,
        issuetype: { name: 'Sub-task' },
        status: { name: STAGE_TO_STATUS[t.stage] },
        parent: { key: t.sliceKey, fields: { issuetype: { name: 'Story' } } },
        labels: t.repo ? ['backend', `repo:${t.repo}`] : [],
        updated: jiraTime('2026-11-20T00:00:00.000Z'),
      },
    });
  }
  return issues;
}

const quoted = (list: string) =>
  [...list.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => (m[1] ?? '').replace(/\\(.)/g, '$1'));

/** Evaluates exactly the JQL shapes the adapter produces. */
function runJql(jql: string, issues: JiraIssue[]): JiraIssue[] {
  let rest = jql.replace(/\s+ORDER BY key ASC$/, '');
  if (rest === jql) throw new Error(`fake Jira: query has no "ORDER BY key ASC": ${jql}`);
  const filters: Array<(i: JiraIssue) => boolean> = [];
  const take = (pattern: RegExp, make: (m: RegExpMatchArray) => (i: JiraIssue) => boolean) => {
    const m = rest.match(pattern);
    if (m) {
      filters.push(make(m));
      rest = rest.replace(pattern, '');
    }
  };
  const typeOf = (i: JiraIssue) => (i.fields.issuetype as { name: string }).name;
  const statusOf = (i: JiraIssue) => (i.fields.status as { name: string }).name;
  const parentOf = (i: JiraIssue) => (i.fields.parent as { key: string } | undefined)?.key;
  take(/project = "([A-Z][A-Z0-9_]*)"/, (m) => (i) => i.key.startsWith(`${m[1]}-`));
  take(/issuetype = ("(?:[^"\\]|\\.)*")/, (m) => (i) => typeOf(i) === quoted(m[1] ?? '')[0]);
  take(/status NOT IN \(([^)]*)\)/, (m) => {
    const excluded = quoted(m[1] ?? '').map((s) => s.toLowerCase());
    return (i) => !excluded.includes(statusOf(i).toLowerCase());
  });
  take(/parent IN \(([^)]*)\)/, (m) => {
    const parents = quoted(m[1] ?? '');
    return (i) => parents.includes(parentOf(i) ?? '');
  });
  if (rest.replace(/\bAND\b/g, '').trim() !== '') throw new Error(`fake Jira: unsupported JQL: ${jql}`);
  return issues
    .filter((i) => filters.every((f) => f(i)))
    .sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
}

export function fakeJira(seed: TrackerSeed, options: FakeJiraOptions = {}): FakeJira {
  const issues = [...seedToIssues(seed), ...(options.extraIssues ?? [])];
  const pageSize = options.pageSize ?? 2;
  const calls: FakeJira['calls'] = [];
  let failure: { with_: number | 'network'; body?: unknown } | null = null;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ method, path: url.pathname + url.search, body, headers });

    if (failure) {
      const f = failure;
      failure = null;
      if (f.with_ === 'network') throw new TypeError('fetch failed');
      return json(f.with_, f.body ?? { errorMessages: ['simulated failure with a secret detail'] });
    }
    if (url.origin !== 'https://example.atlassian.net')
      throw new Error(`fake Jira: unexpected origin ${url.origin}`);
    if (!headers.authorization?.startsWith('Basic ')) return json(401, { errorMessages: ['no credentials'] });

    if (method === 'POST' && url.pathname === '/rest/api/3/search/jql') {
      const matches = runJql(body.jql, issues);
      const start = body.nextPageToken ? Number(body.nextPageToken) : 0;
      const size = Math.min(pageSize, body.maxResults ?? pageSize);
      const page = matches.slice(start, start + size);
      const next = start + size;
      const wanted: string[] = body.fields ?? [];
      return json(200, {
        issues: page.map((i) => ({
          key: i.key,
          fields: Object.fromEntries(Object.entries(i.fields).filter(([name]) => wanted.includes(name))),
        })),
        ...(next < matches.length ? { nextPageToken: String(next) } : { isLast: true }),
      });
    }
    const one = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)$/);
    if (method === 'GET' && one) {
      const issue = issues.find((i) => i.key === decodeURIComponent(one[1] ?? ''));
      if (!issue) return json(404, { errorMessages: ['Issue does not exist'] });
      const wanted = (url.searchParams.get('fields') ?? '').split(',');
      return json(200, {
        key: issue.key,
        fields: Object.fromEntries(Object.entries(issue.fields).filter(([name]) => wanted.includes(name))),
      });
    }
    throw new Error(`fake Jira: unexpected request ${method} ${url.pathname}`);
  };

  return {
    fetch: fetchImpl as typeof fetch,
    calls,
    failNext: (with_, body) => {
      failure = { with_, body };
    },
  };
}
