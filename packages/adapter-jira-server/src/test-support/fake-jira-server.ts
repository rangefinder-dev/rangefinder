import type { TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { STAGES, type Stage } from '@rangefinder-dev/core';
import { taskLabel } from '../issues.js';

/**
 * A stand-in for Jira Server or Data Center, for tests. It speaks the part of REST API version 2 the
 * adapter uses, as it was remembered by the same hand that wrote the adapter: both can be wrong in the same
 * way. It refuses what a real site would (a query it cannot read, a token that is not the one it knows, a
 * field a write may not set). The site lives under a context path. No real service is called.
 */

export const BASE = 'https://jira.example/jira';
export const PROJECT_KEY = 'CLAIM';
export const TOKEN = 'jirapat-server-SECRETtoken123';
export const ME = 'rangefinder-svc';
export const EPIC_FIELD = 'customfield_10014';
export const TEAM_FIELD = 'customfield_10200';
export const RANK_FIELD = 'customfield_10019';

export const STAGE_TO_STATUS: Record<Stage, string> = {
  backlog: 'Backlog',
  proposed: 'Open',
  'being-sliced': 'Being Sliced',
  sliced: 'Sliced',
  committed: 'Selected for Development',
  shaping: 'Shaping',
  specifying: 'Specifying',
  planning: 'Planning',
  ready: 'To Do',
  'in-build': 'In Progress',
  'in-review': 'In Review',
  handover: 'Handover',
  'in-testing': 'Resolved',
  proved: 'Proved',
  deployed: 'Deployed',
  released: 'Done',
  closed: 'Closed',
};
export const STATUS_MAP: Record<string, Stage> = Object.fromEntries(
  STAGES.map((stage) => [STAGE_TO_STATUS[stage], stage]),
);
const DONE = new Set(['Done', 'Closed']);

export interface FakeIssue {
  key: string;
  fields: Record<string, unknown>;
}

export interface FakeOptions {
  /** Rows one page holds, whatever the request asks for. Default 2. */
  pageSize?: number;
  /** The clock "-Nd" means days before. Default: the clock. */
  now?: () => number;
  extraIssues?: FakeIssue[];
  /** The status a created sub-task starts in. Default "To Do". */
  initialStatus?: string;
}

export interface FakeComment {
  id: string;
  body: string;
  author: string;
}

export interface FakeJiraServer {
  fetch: typeof fetch;
  calls: Array<{ method: string; path: string; body: unknown; headers: Record<string, string> }>;
  failNext(with_: number | 'network'): void;
  /** Everything a client could do that this port must never do. Empty unless something tried. */
  forbidden: string[];
  issue(key: string): FakeIssue | undefined;
  comments(key: string): FakeComment[];
  addComment(key: string, body: string, author?: string): string;
  created: FakeIssue[];
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refused = (status: number, message: string) => json(status, { errorMessages: [message], errors: {} });

const rankOfIndex = (i: number) => `0|${i.toString(36).padStart(6, '0')}:`;

/**
 * The sample data as one Jira project holds it: every key in project CLAIM, rank as a LexoRank by order,
 * defects left out (this adapter reads none), example ids following the slice's new key.
 */
export function jiraServerSeed(seed: TrackerSeed, project = PROJECT_KEY): TrackerSeed {
  const renamed = new Map<string, string>();
  let next = 301;
  for (const [i, f] of seed.features.entries()) renamed.set(f.key, `${project}-${101 + i}`);
  for (const s of seed.slices) renamed.set(s.key, `${project}-${next++}`);
  for (const t of seed.tasks) renamed.set(t.key, `${project}-${next++}`);
  const to = (key: string) => renamed.get(key) ?? key;
  const order = [...seed.slices].sort((a, b) => (a.rank ?? '~').localeCompare(b.rank ?? '~'));
  const ranks = new Map(order.map((s, i) => [s.key, rankOfIndex(i + 1)]));
  const moved = <T extends { key: string | null }>(blockers: readonly T[]): T[] =>
    blockers.map((b) => ({ ...b, key: b.key === null ? null : to(b.key) }));
  return {
    features: seed.features.map((f) => ({ ...f, key: to(f.key) })),
    slices: seed.slices.map((s) => ({
      ...s,
      key: to(s.key),
      featureKey: s.featureKey ? to(s.featureKey) : null,
      examples: s.examples.map((e, i) => ({ ...e, id: `${to(s.key)}-E${i + 1}` })),
      blockers: moved(s.blockers),
      rank: ranks.get(s.key) ?? null,
    })),
    tasks: seed.tasks.map((t) => ({
      ...t,
      key: to(t.key),
      sliceKey: to(t.sliceKey),
      blockers: moved(t.blockers),
    })),
  };
}

const statusField = (name: string) => ({
  name,
  statusCategory: { key: DONE.has(name) ? 'done' : 'indeterminate' },
});

export function seedToIssues(seed: TrackerSeed): FakeIssue[] {
  const known = new Map<string, string>();
  for (const f of seed.features) known.set(f.key, f.stage ? STAGE_TO_STATUS[f.stage] : 'Reopened-ish');
  for (const s of seed.slices) known.set(s.key, STAGE_TO_STATUS[s.stage]);
  for (const t of seed.tasks) known.set(t.key, STAGE_TO_STATUS[t.stage]);
  const links = (blockers: ReadonlyArray<{ key: string | null; title: string }>) =>
    blockers.flatMap((b) =>
      b.key
        ? [
            {
              type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
              inwardIssue: {
                key: b.key,
                fields: { summary: b.title, status: statusField(known.get(b.key) ?? 'In Progress') },
              },
            },
          ]
        : [],
    );
  const out: FakeIssue[] = [];
  for (const f of seed.features) {
    out.push({
      key: f.key,
      fields: {
        summary: f.title,
        issuetype: { name: 'Epic' },
        status: statusField(known.get(f.key) ?? ''),
        project: { key: PROJECT_KEY },
        updated: '2026-11-01T00:00:00.000+0000',
        ...(f.owningTeam ? { [TEAM_FIELD]: f.owningTeam } : {}),
      },
    });
  }
  for (const s of seed.slices) {
    const lines = s.intent ? [s.intent] : [];
    for (const e of s.examples) lines.push(`Given ${e.given}`, `When ${e.when}`, `Then ${e.then}`);
    out.push({
      key: s.key,
      fields: {
        summary: s.title,
        issuetype: { name: 'Story' },
        status: statusField(STAGE_TO_STATUS[s.stage]),
        project: { key: PROJECT_KEY },
        updated: s.updatedAt ?? 'not a date',
        description: lines.join('\n'),
        issuelinks: links(s.blockers),
        labels: [],
        ...(s.featureKey ? { [EPIC_FIELD]: s.featureKey } : {}),
        ...(s.owningTeam ? { [TEAM_FIELD]: s.owningTeam } : {}),
        ...(s.rank ? { [RANK_FIELD]: s.rank } : {}),
      },
    });
  }
  const own = new Set([...seed.features, ...seed.slices, ...seed.tasks].map((one) => one.key));
  for (const w of [...seed.slices, ...seed.tasks]) {
    for (const b of w.blockers) {
      if (!b.key || own.has(b.key) || out.some((o) => o.key === b.key)) continue;
      // A ticket of another project, as a blocker names it.
      out.push({
        key: b.key,
        fields: {
          summary: b.title,
          issuetype: { name: 'Bug' },
          status: statusField('In Progress'),
          project: { key: b.key.replace(/-\d+$/, '') },
          updated: '2026-11-01T00:00:00.000+0000',
        },
      });
    }
  }
  for (const t of seed.tasks) {
    out.push({
      key: t.key,
      fields: {
        summary: t.title,
        issuetype: { name: 'Sub-task' },
        status: statusField(STAGE_TO_STATUS[t.stage]),
        project: { key: PROJECT_KEY },
        updated: '2026-11-01T00:00:00.000+0000',
        parent: { key: t.sliceKey },
        issuelinks: links(t.blockers),
        labels: [...(t.repo ? [`repo:${t.repo}`] : []), ...(t.risk ? [`risk-${t.risk}`] : [])],
      },
    });
  }
  return out;
}

const CONDITION = /([A-Za-z]+)\s+(NOT IN|IN|>=|=)\s+("(?:[^"\\]|\\.)*"|\((?:\s*"(?:[^"\\]|\\.)*"\s*,?)+\))/g;
const unquote = (text: string) => text.slice(1, -1).replace(/\\(.)/g, '$1');

export function fakeJiraServer(seed: TrackerSeed, options: FakeOptions = {}): FakeJiraServer {
  const issues = new Map<string, FakeIssue>();
  for (const issue of [...seedToIssues(seed), ...(options.extraIssues ?? [])]) issues.set(issue.key, issue);
  const pageSize = options.pageSize ?? 2;
  const now = options.now ?? Date.now;
  const comments = new Map<string, FakeComment[]>();
  let nextComment = 7001;
  let nextIssue = 90_001;
  const calls: FakeJiraServer['calls'] = [];
  const forbidden: string[] = [];
  const created: FakeIssue[] = [];
  let failure: number | 'network' | null = null;
  const base = new URL(BASE);

  const addComment = (key: string, body: string, author = 'someone-else'): string => {
    const id = String(nextComment++);
    comments.set(key, [...(comments.get(key) ?? []), { id, body, author }]);
    return id;
  };

  const shown = (issue: FakeIssue, names: string[] | null) => ({
    id: String(10_000 + Number(issue.key.replace(/^.*-/, ''))),
    key: issue.key,
    fields: names
      ? Object.fromEntries(names.filter((n) => n in issue.fields).map((n) => [n, issue.fields[n]]))
      : issue.fields,
  });

  function search(jql: string): { tests: Array<(i: FakeIssue) => boolean> } | null {
    const where = jql.replace(/\s+ORDER BY\b.*$/s, '');
    const tests: Array<(i: FakeIssue) => boolean> = [];
    let rest = where;
    for (const match of where.matchAll(CONDITION)) {
      const [whole, name, op, raw] = match;
      rest = rest.replace(whole ?? '', '');
      const read = (i: FakeIssue): string => {
        const v = i.fields[name ?? ''];
        if (name === 'parent') return String((v as { key?: string } | undefined)?.key ?? '');
        if (name === 'project') return String((v as { key?: string } | undefined)?.key ?? '');
        if (name === 'issuetype' || name === 'status')
          return String((v as { name?: string } | undefined)?.name ?? '');
        return String(v ?? '');
      };
      if (!['project', 'issuetype', 'status', 'parent', 'updated'].includes(name ?? '')) return null;
      if (name === 'updated') {
        const days = Number(/^"-(\d+)d"$/.exec(raw ?? '')?.[1]);
        if (op !== '>=' || !Number.isFinite(days)) return null;
        const since = now() - days * 86_400_000;
        tests.push((i) => Date.parse(read(i)) >= since);
      } else if (raw?.startsWith('(')) {
        const list = [...raw.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) =>
          (m[1] ?? '').replace(/\\(.)/g, '$1'),
        );
        const hit = (i: FakeIssue) => list.some((v) => v.toLowerCase() === read(i).toLowerCase());
        tests.push(op === 'IN' ? hit : (i) => !hit(i));
      } else if (op === '=') {
        const value = unquote(raw ?? '""');
        tests.push((i) => read(i).toLowerCase() === value.toLowerCase());
      } else return null;
    }
    return rest.replace(/\bAND\b/g, '').trim() === '' ? { tests } : null;
  }

  const handle = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const method = request.method;
    const headers = Object.fromEntries(request.headers.entries());
    const text = await request.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    const path = decodeURIComponent(url.pathname);
    calls.push({ method, path: `${path}${url.search}`, body, headers });

    if (failure !== null) {
      const f = failure;
      failure = null;
      if (f === 'network') throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      return refused(f, 'The request failed.');
    }
    if (url.origin !== base.origin || !path.startsWith(`${base.pathname}/rest/api/2/`)) {
      return refused(404, 'No such resource.');
    }
    if (headers.authorization !== `Bearer ${TOKEN}`) return refused(401, 'You are not authenticated.');
    const sub = path.slice(base.pathname.length);

    if (method === 'GET' && sub === '/rest/api/2/myself') {
      return json(200, { name: ME, key: 'JIRAUSER10001', displayName: 'Rangefinder Service' });
    }
    if (method === 'POST' && sub === '/rest/api/2/search') {
      const b = only('search', body, ['jql', 'startAt', 'maxResults', 'fields']);
      const parsed = search(String(b.jql ?? ''));
      if (!parsed) return refused(400, 'Error in the JQL Query: the query could not be read.');
      const all = [...issues.values()]
        .filter((i) => parsed.tests.every((t) => t(i)))
        .sort((a, c) => Number(a.key.replace(/^.*-/, '')) - Number(c.key.replace(/^.*-/, '')));
      const startAt = Number(b.startAt ?? 0);
      const size = Math.min(Number(b.maxResults ?? 50), pageSize);
      const page = all.slice(startAt, startAt + size);
      return json(200, {
        startAt,
        maxResults: size,
        total: all.length,
        issues: page.map((i) => shown(i, Array.isArray(b.fields) ? (b.fields as string[]) : null)),
      });
    }
    if (method === 'POST' && sub === '/rest/api/2/issue') {
      const b = only('issue', body, ['fields']);
      const f = only('issue fields', b.fields, [
        'project',
        'issuetype',
        'parent',
        'summary',
        'description',
        'labels',
      ]);
      const project = (f.project as { key?: string } | undefined)?.key;
      if (project !== PROJECT_KEY) return refused(400, 'The project is not valid.');
      const parentKey = (f.parent as { key?: string } | undefined)?.key ?? '';
      if (!issues.has(parentKey)) return refused(400, 'The parent does not exist.');
      const key = `${PROJECT_KEY}-${nextIssue++}`;
      const issue: FakeIssue = {
        key,
        fields: {
          summary: f.summary,
          issuetype: { name: (f.issuetype as { name?: string } | undefined)?.name },
          status: statusField(options.initialStatus ?? 'To Do'),
          project: { key: PROJECT_KEY },
          updated: new Date(now()).toISOString(),
          parent: { key: parentKey },
          description: f.description,
          labels: f.labels ?? [],
          issuelinks: [],
        },
      };
      issues.set(key, issue);
      created.push(issue);
      return json(201, { id: String(10_000 + nextIssue), key, self: `${BASE}/rest/api/2/issue/${key}` });
    }
    const comment = /^\/rest\/api\/2\/issue\/([^/]+)\/comment(?:\/(\d+))?$/.exec(sub);
    if (comment) {
      const key = comment[1] ?? '';
      if (!issues.has(key)) return refused(404, 'Issue Does Not Exist');
      const list = comments.get(key) ?? [];
      if (method === 'GET') {
        const startAt = Number(url.searchParams.get('startAt') ?? 0);
        const size = Math.min(Number(url.searchParams.get('maxResults') ?? 50), pageSize);
        return json(200, {
          startAt,
          maxResults: size,
          total: list.length,
          comments: list.slice(startAt, startAt + size).map((c) => ({
            id: c.id,
            body: c.body,
            author: { name: c.author, key: `KEY-${c.author}` },
          })),
        });
      }
      const b = only('comment', body, ['body']);
      if (typeof b.body !== 'string') return refused(400, 'body is required');
      if (method === 'POST' && !comment[2]) {
        const id = addComment(key, b.body, ME);
        return json(201, { id, body: b.body, author: { name: ME } });
      }
      if (method === 'PUT' && comment[2]) {
        const target = list.find((c) => c.id === comment[2]);
        if (!target) return refused(404, 'The comment does not exist.');
        target.body = b.body;
        return json(200, { id: target.id, body: target.body, author: { name: target.author } });
      }
    }
    const one = /^\/rest\/api\/2\/issue\/([^/]+)$/.exec(sub);
    if (method === 'GET' && one) {
      const issue = issues.get(one[1] ?? '');
      if (!issue) return refused(404, 'Issue Does Not Exist');
      const names = url.searchParams.get('fields');
      return json(200, shown(issue, names ? names.split(',') : null));
    }
    if (method !== 'GET' && method !== 'POST') forbidden.push(`${method} ${sub}`);
    throw new Error(`fake Jira Server: unsupported ${method} ${sub}`);
  };

  return {
    fetch: handle as typeof fetch,
    calls,
    failNext: (with_) => {
      failure = with_;
    },
    forbidden,
    issue: (key) => issues.get(key),
    comments: (key) => comments.get(key) ?? [],
    addComment,
    created,
  };
}

function only(what: string, value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`fake Jira Server: ${what} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`fake Jira Server: unsupported ${what} field "${key}"`);
  }
  return value as Record<string, unknown>;
}

export { taskLabel };
