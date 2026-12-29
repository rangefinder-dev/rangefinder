import type { TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { STAGES, type Stage } from '@rangefinder-dev/core';
import { rankOfStack, taskTag } from '../items.js';

/**
 * A stand-in for Azure Boards, for tests. It speaks the part of the Azure DevOps REST API (7.1) the
 * adapter uses, as it was remembered by the same hand that wrote the adapter: both can be wrong in the
 * same way. It refuses what a real organisation would (a batch that asks for fields and links together,
 * more than 200 numbers, a query it cannot read, a token that is not the one it knows).
 * No real service is called.
 */

export const BASE = 'https://devops.example/example-org';
export const PROJECT = 'Claims Project';
export const TOKEN = 'azpat-boards-SECRETtoken123';
export const ME = '6a1b2c3d-0000-4000-8000-00000000aaaa';

/** The state each stage is shown under, and so the status map a test gives the adapter. */
export const STAGE_TO_STATE: Record<Stage, string> = {
  backlog: 'Backlog',
  proposed: 'New',
  'being-sliced': 'Selected',
  sliced: 'Sliced',
  committed: 'Committed',
  shaping: 'Shaping',
  specifying: 'Specifying',
  planning: 'Planning',
  ready: 'To Do',
  'in-build': 'Active',
  'in-review': 'In Review',
  handover: 'Handover',
  'in-testing': 'Resolved',
  proved: 'Proved',
  deployed: 'Deployed',
  released: 'Done',
  closed: 'Closed',
};
export const STATE_MAP: Record<string, Stage> = Object.fromEntries(
  STAGES.map((stage) => [STAGE_TO_STATE[stage], stage]),
);

export interface FakeItem {
  id: number;
  fields: Record<string, unknown>;
  relations: Array<{ rel: string; url: string }>;
}

export interface FakeOptions {
  /** Rows one page of comments holds, and the most a work item listing returns beyond $top. Default 2. */
  pageSize?: number;
  /** The day the query language's @Today means. Default: the clock. */
  now?: () => number;
  /** Extra raw work items, for cases the seed cannot express. */
  extraItems?: FakeItem[];
  /** The answer to a token that is not accepted is 203 and a sign-in page, as Azure DevOps may give. */
  signInPage?: boolean;
  /** The state a created task starts in. Default "To Do". */
  initialState?: string;
}

export interface FakeComment {
  id: number;
  text: string;
  createdBy: string;
  createdDate: string;
  modifiedDate: string;
}

export interface FakeAzureBoards {
  fetch: typeof fetch;
  calls: Array<{ method: string; path: string; body: unknown; headers: Record<string, string> }>;
  /** Make the next request answer with this status (or throw, for 'network'). */
  failNext(with_: number | 'network'): void;
  /** Everything a client could do that this port must never do. Empty unless something tried. */
  forbidden: string[];
  item(id: number): FakeItem | undefined;
  /** The comments on a work item, oldest first: what was stored. */
  comments(id: number): FakeComment[];
  /** A comment by someone else (or by the account named), with any text at all. Returns its id. */
  addComment(id: number, text: string, author?: string): number;
  /** Items created through the API, in order. */
  created: FakeItem[];
}

const PATH_FIELDS = new Set([
  'System.Title',
  'System.Description',
  'System.Tags',
  'System.AreaPath',
  'System.IterationPath',
]);

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refused = (status: number, message: string) => json(status, { $id: '1', message, typeKey: 'Error' });

const html = (lines: string[]) =>
  lines.map((line) => (line === '' ? '<div><br></div>' : `<div>${esc(line)}</div>`)).join('');
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const area = (team: string | null) => (team === null ? PROJECT : `${PROJECT}\\${team}`);
const idOf = (key: string) => Number(key.replace(/^.*-/, ''));
const urlOf = (id: number) => `${BASE}/_apis/wit/workItems/${id}`;

/**
 * The sample data as one Azure Boards project holds it: every key is AB-<number>, the numbers unique
 * across the organisation. Rank becomes Azure's stack rank by order, defects are left out (this adapter
 * reads none), and example ids follow the slice's new key.
 */
export function azureBoardsSeed(seed: TrackerSeed, prefix = 'AB'): TrackerSeed {
  const renamed = new Map<string, string>();
  let next = 301;
  for (const [i, f] of seed.features.entries()) renamed.set(f.key, `${prefix}-${101 + i}`);
  for (const s of seed.slices) renamed.set(s.key, `${prefix}-${next++}`);
  for (const t of seed.tasks) renamed.set(t.key, `${prefix}-${next++}`);
  // A blocker that is no ticket of the seed is a ticket of its own all the same: it has a number here.
  for (const w of [...seed.slices, ...seed.tasks])
    for (const b of w.blockers) if (b.key && !renamed.has(b.key)) renamed.set(b.key, `${prefix}-${next++}`);
  const to = (key: string) => renamed.get(key) ?? key;
  const order = [...seed.slices].sort((a, b) => (a.rank ?? '~').localeCompare(b.rank ?? '~'));
  const ranks = new Map(order.map((s, i) => [s.key, rankOfStack(1000 * (i + 1))]));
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

export function seedToItems(seed: TrackerSeed): FakeItem[] {
  const items: FakeItem[] = [];
  const link = (item: FakeItem, rel: string, to: number) => item.relations.push({ rel, url: urlOf(to) });
  const byId = new Map<number, FakeItem>();
  const add = (item: FakeItem) => {
    items.push(item);
    byId.set(item.id, item);
    return item;
  };
  for (const f of seed.features) {
    add({
      id: idOf(f.key),
      fields: {
        'System.WorkItemType': 'Feature',
        'System.TeamProject': PROJECT,
        'System.Title': f.title,
        // A feature the seed gives no stage is in a state the map does not know.
        'System.State': f.stage ? STAGE_TO_STATE[f.stage] : 'Open',
        'System.AreaPath': area(null),
        'System.IterationPath': PROJECT,
        'System.ChangedDate': '2026-11-01T00:00:00.000Z',
      },
      relations: [],
    });
  }
  for (const s of seed.slices) {
    const lines = s.intent ? [s.intent] : [];
    for (const e of s.examples) lines.push(`Given ${e.given}`, `When ${e.when}`, `Then ${e.then}`);
    const item = add({
      id: idOf(s.key),
      fields: {
        'System.WorkItemType': 'User Story',
        'System.TeamProject': PROJECT,
        'System.Title': s.title,
        'System.State': STAGE_TO_STATE[s.stage],
        'System.AreaPath': area(s.owningTeam),
        'System.IterationPath': PROJECT,
        'System.ChangedDate': s.updatedAt ?? 'not a date',
        'System.Description': html(lines),
        ...(s.rank ? { 'Microsoft.VSTS.Common.StackRank': Number(s.rank) / 1000 } : {}),
      },
      relations: [],
    });
    if (s.featureKey) {
      link(item, 'System.LinkTypes.Hierarchy-Reverse', idOf(s.featureKey));
      const feature = byId.get(idOf(s.featureKey));
      if (feature) link(feature, 'System.LinkTypes.Hierarchy-Forward', item.id);
    }
    for (const b of s.blockers) if (b.key) link(item, 'System.LinkTypes.Dependency-Reverse', idOf(b.key));
  }
  const known = new Set([...seed.features, ...seed.slices, ...seed.tasks].map((one) => idOf(one.key)));
  // Blockers the seed holds no ticket for: work of another type, so that no list of slices shows it.
  for (const w of [...seed.slices, ...seed.tasks]) {
    for (const b of w.blockers) {
      if (!b.key || known.has(idOf(b.key))) continue;
      add({
        id: idOf(b.key),
        fields: {
          'System.WorkItemType': 'Issue',
          'System.TeamProject': PROJECT,
          'System.Title': b.title,
          'System.State': STAGE_TO_STATE['in-build'],
          'System.AreaPath': PROJECT,
          'System.ChangedDate': '2026-11-01T00:00:00.000Z',
        },
        relations: [],
      });
    }
  }
  for (const t of seed.tasks) {
    const tags = [...(t.repo ? [`repo:${t.repo}`] : []), ...(t.risk ? [`risk-${t.risk}`] : [])];
    const item = add({
      id: idOf(t.key),
      fields: {
        'System.WorkItemType': 'Task',
        'System.TeamProject': PROJECT,
        'System.Title': t.title,
        'System.State': STAGE_TO_STATE[t.stage],
        'System.AreaPath': PROJECT,
        'System.IterationPath': PROJECT,
        'System.ChangedDate': '2026-11-01T00:00:00.000Z',
        ...(tags.length > 0 ? { 'System.Tags': tags.join('; ') } : {}),
      },
      relations: [],
    });
    const parent = byId.get(idOf(t.sliceKey));
    link(item, 'System.LinkTypes.Hierarchy-Reverse', idOf(t.sliceKey));
    if (parent) link(parent, 'System.LinkTypes.Hierarchy-Forward', item.id);
    for (const b of t.blockers) if (b.key) link(item, 'System.LinkTypes.Dependency-Reverse', idOf(b.key));
  }
  return items;
}

const CONDITION =
  /\[([A-Za-z.]+)\]\s*(NOT IN|IN|UNDER|<>|>=|=)\s*(@Today - \d+|'(?:[^']|'')*'|\((?:\s*'(?:[^']|'')*'\s*,?)+\))/g;
const unquote = (text: string) => text.slice(1, -1).replace(/''/g, "'");

export function fakeAzureBoards(seed: TrackerSeed, options: FakeOptions = {}): FakeAzureBoards {
  const items = new Map<number, FakeItem>();
  for (const item of [...seedToItems(seed), ...(options.extraItems ?? [])]) items.set(item.id, item);
  const pageSize = options.pageSize ?? 2;
  const now = options.now ?? Date.now;
  const comments = new Map<number, FakeComment[]>();
  let nextComment = 5001;
  let nextItem = 90_001;
  let writes = 0;
  const tick = () => new Date(Date.UTC(2026, 10, 20) + 1000 * writes++).toISOString();
  const calls: FakeAzureBoards['calls'] = [];
  const forbidden: string[] = [];
  const created: FakeItem[] = [];
  let failure: number | 'network' | null = null;

  const addComment = (id: number, text: string, author = 'someone-else'): number => {
    const at = tick();
    const comment = { id: nextComment++, text, createdBy: author, createdDate: at, modifiedDate: at };
    comments.set(id, [...(comments.get(id) ?? []), comment]);
    return comment.id;
  };

  const shown = (item: FakeItem, pick: { fields?: string[]; expand: boolean }) => ({
    id: item.id,
    rev: 1,
    fields: pick.fields
      ? Object.fromEntries(
          pick.fields.filter((name) => name in item.fields).map((name) => [name, item.fields[name]]),
        )
      : item.fields,
    ...(pick.expand ? { relations: item.relations } : {}),
    url: urlOf(item.id),
  });

  function wiql(query: string, top: number): Response {
    const where = /\bWHERE\b(.*?)\bORDER BY\b/s.exec(query)?.[1] ?? '';
    const tests: Array<(item: FakeItem) => boolean> = [];
    let rest = where;
    for (const match of where.matchAll(CONDITION)) {
      const [whole, name, op, rawValue] = match;
      rest = rest.replace(whole ?? '', '');
      const read = (item: FakeItem) => String(item.fields[name ?? ''] ?? '');
      const lower = (v: string) => v.toLowerCase();
      if (rawValue?.startsWith('@Today')) {
        const days = Number(rawValue.replace(/\D+/g, ''));
        const since = Math.floor(now() / 86_400_000) * 86_400_000 - days * 86_400_000;
        tests.push((item) => Date.parse(read(item)) >= since);
      } else if (rawValue?.startsWith('(')) {
        const list = [...rawValue.matchAll(/'((?:[^']|'')*)'/g)].map((m) => (m[1] ?? '').replace(/''/g, "'"));
        const hit = (item: FakeItem) => list.some((v) => lower(v) === lower(read(item)));
        tests.push(op === 'IN' ? hit : (item) => !hit(item));
      } else {
        const value = unquote(rawValue ?? "''");
        if (op === '=') tests.push((item) => lower(read(item)) === lower(value));
        else if (op === '<>') tests.push((item) => lower(read(item)) !== lower(value));
        else if (op === 'UNDER')
          tests.push(
            (item) => lower(read(item)) === lower(value) || lower(read(item)).startsWith(`${lower(value)}\\`),
          );
        else return refused(400, 'TF51005: The query references a field or operator that does not exist.');
      }
    }
    if (rest.replace(/\bAND\b/g, '').trim() !== '') {
      return refused(400, 'VS403474: The query could not be read.');
    }
    const ids = [...items.values()]
      .filter((item) => tests.every((test) => test(item)))
      .map((item) => ({ id: item.id, url: urlOf(item.id) }))
      .sort((a, b) => a.id - b.id)
      .slice(0, top);
    return json(200, { queryType: 'flat', workItems: ids });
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
    if (url.origin !== new URL(BASE).origin || !path.startsWith(new URL(BASE).pathname)) {
      return refused(404, 'No such organisation.');
    }
    if (headers.authorization !== `Basic ${Buffer.from(`:${TOKEN}`).toString('base64')}`) {
      if (options.signInPage) {
        return new Response('<html><body>Sign in</body></html>', {
          status: 203,
          headers: { 'content-type': 'text/html' },
        });
      }
      return refused(401, 'TF400813: The user is not authorized to access this resource.');
    }
    if (!/^\d+\.\d+(-preview\.\d+)?$/.test(url.searchParams.get('api-version') ?? '')) {
      return refused(400, 'The api-version is missing or not valid.');
    }
    const rel = path.slice(new URL(BASE).pathname.length);

    if (method === 'GET' && rel === '/_apis/connectionData') {
      return json(200, { authenticatedUser: { id: ME, providerDisplayName: 'Rangefinder Service' } });
    }
    if (method === 'POST' && rel === '/_apis/wit/workitemsbatch') {
      const b = only('batch', body, ['ids', 'fields', '$expand', 'errorPolicy']);
      const ids = b.ids;
      if (!Array.isArray(ids) || ids.some((id) => !Number.isInteger(id)))
        return refused(400, 'ids must be numbers');
      if (ids.length > 200) return refused(400, 'VS403474: At most 200 work items may be asked for.');
      if (b.fields !== undefined && b.$expand !== undefined) {
        return refused(400, 'The expand parameter can not be used with the fields parameter.');
      }
      const out = ids
        .map((id) => items.get(id as number))
        .filter((item): item is FakeItem => item !== undefined)
        .map((item) =>
          shown(item, {
            ...(b.fields ? { fields: b.fields as string[] } : {}),
            expand: b.$expand === 'relations',
          }),
        );
      return json(200, { count: out.length, value: out });
    }
    const inProject = new RegExp(
      `^/${encodeURIComponent(PROJECT).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/|^/${PROJECT}/`,
    );
    if (!inProject.test(rel)) return refused(404, 'No such project.');
    const sub = rel.slice(`/${PROJECT}`.length);

    if (method === 'POST' && sub === '/_apis/wit/wiql') {
      const b = only('query', body, ['query']);
      const top = Number(url.searchParams.get('$top') ?? 20_000);
      return wiql(String(b.query ?? ''), top);
    }
    const comment = /^\/_apis\/wit\/workItems\/(\d+)\/comments(?:\/(\d+))?$/.exec(sub);
    if (comment) {
      const id = Number(comment[1]);
      if (!items.has(id)) return refused(404, `TF401232: Work item ${id} does not exist.`);
      const list = comments.get(id) ?? [];
      if (method === 'GET') {
        const top = Math.min(Number(url.searchParams.get('$top') ?? pageSize), pageSize);
        const from = Number(url.searchParams.get('continuationToken') ?? 0);
        const page = list.slice(from, from + top);
        const more = from + top < list.length;
        return json(200, {
          totalCount: list.length,
          count: page.length,
          comments: page.map((c) => ({
            id: c.id,
            text: c.text,
            createdBy: { id: c.createdBy, displayName: 'Someone' },
            createdDate: c.createdDate,
            modifiedDate: c.modifiedDate,
          })),
          ...(more ? { continuationToken: String(from + top) } : {}),
        });
      }
      const b = only('comment', body, ['text']);
      if (typeof b.text !== 'string') return refused(400, 'text is required');
      if (method === 'POST' && !comment[2]) {
        const made = addComment(id, b.text, ME);
        return json(200, { id: made, text: b.text, createdBy: { id: ME } });
      }
      if (method === 'PATCH' && comment[2]) {
        const target = list.find((c) => c.id === Number(comment[2]));
        if (!target) return refused(404, 'The comment does not exist.');
        target.text = b.text;
        target.modifiedDate = tick();
        return json(200, { id: target.id, text: target.text, createdBy: { id: target.createdBy } });
      }
    }
    const make = /^\/_apis\/wit\/workitems\/\$(.+)$/.exec(sub);
    if (method === 'POST' && make) {
      if (request.headers.get('content-type') !== 'application/json-patch+json') {
        return refused(415, 'The content type must be application/json-patch+json.');
      }
      if (!Array.isArray(body)) return refused(400, 'A patch document is required.');
      const fields: Record<string, unknown> = {
        'System.WorkItemType': make[1],
        'System.TeamProject': PROJECT,
        'System.State': options.initialState ?? 'To Do',
        'System.ChangedDate': tick(),
      };
      const relations: FakeItem['relations'] = [];
      for (const op of body as Array<{ op?: string; path?: string; value?: unknown }>) {
        if (op.op !== 'add') {
          forbidden.push(`${op.op} ${op.path}`);
          return refused(400, 'Only add is allowed here.');
        }
        const name = /^\/fields\/(.+)$/.exec(op.path ?? '')?.[1];
        if (name !== undefined) {
          if (!PATH_FIELDS.has(name)) {
            forbidden.push(`set ${name}`);
            return refused(400, `The field ${name} is not allowed here.`);
          }
          fields[name] = op.value;
        } else if (op.path === '/relations/-') {
          relations.push(op.value as { rel: string; url: string });
        } else {
          forbidden.push(`path ${op.path}`);
          return refused(400, 'Unsupported patch path.');
        }
      }
      const item: FakeItem = { id: nextItem++, fields, relations };
      for (const r of relations) {
        const parent = items.get(Number(/\/(\d+)$/.exec(r.url)?.[1]));
        if (r.rel === 'System.LinkTypes.Hierarchy-Reverse' && parent) {
          parent.relations.push({ rel: 'System.LinkTypes.Hierarchy-Forward', url: urlOf(item.id) });
        }
      }
      items.set(item.id, item);
      created.push(item);
      return json(200, shown(item, { expand: true }));
    }
    if (method !== 'GET' && method !== 'POST') forbidden.push(`${method} ${sub}`);
    throw new Error(`fake Azure Boards: unsupported ${method} ${sub}`);
  };

  return {
    fetch: handle as typeof fetch,
    calls,
    failNext: (with_) => {
      failure = with_;
    },
    forbidden,
    item: (id) => items.get(id),
    comments: (id) => comments.get(id) ?? [],
    addComment,
    created,
  };
}

function only(what: string, value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`fake Azure Boards: ${what} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`fake Azure Boards: unsupported ${what} field "${key}"`);
  }
  return value as Record<string, unknown>;
}

export { taskTag };
