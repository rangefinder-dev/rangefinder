import { FeatureSchema, SliceSchema, TaskSchema } from '@rangefinder-dev/core';
import { z } from 'zod';

/**
 * The public read API, version 1 (docs/api.md). Every route is a GET. Each wraps what the web app
 * already reads, in one envelope, with one error shape and one way to page, and each says which
 * scope of an access token it needs. The table below is the single description of the API: the
 * routes are registered from it, the token scopes are checked from it and the OpenAPI document
 * (openapi.ts) is made from it, so none of the three can drift from the others.
 *
 * What v1 promises is in docs/api.md ("Stability"): fields are only ever added, never removed,
 * renamed or given another meaning; a change of that kind is a new version at /api/v2/.
 */

export const API_V1_PREFIX = '/api/v1';

/** A body is {"data": ...}; a list also has {"page": {"limit", "next"}}; an error is {"error": {"code", "message"}}. */
export const ErrorBodySchema = z.object({
  error: z.object({
    code: z.string().describe('A fixed word to act on, such as scope_missing. Never changes within v1.'),
    message: z.string().describe('A sentence for a person. May change.'),
    required_scope: z.string().optional().describe('For scope_missing: the scope the route needs.'),
  }),
});

export const PageSchema = z.object({
  limit: z.number().int(),
  next: z.string().nullable().describe('Pass as ?cursor= for the next page; null at the end.'),
});

/** The parts of a payload that v1 spells out; the rest of an object may gain fields and is passed on as it is. */
const Open = z.looseObject({});
const Problems = z
  .array(z.unknown())
  .describe('What could not be read, as the app says it. An empty list means everything was.');

const one = <T extends z.ZodType>(data: T) => z.object({ data });
const many = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), page: PageSchema, problems: Problems.optional() });

const SliceListItem = SliceSchema.extend({
  progress: Open.optional().describe('Counts of the slice\u2019s tasks by stage.'),
  feature: Open.nullable().optional(),
});

export interface V1Route {
  id: string;
  /** The path as the router and OpenAPI write it, with `:name` for a parameter. */
  path: string;
  summary: string;
  /** The scope of an API token that this route needs; null for a route any token may read. */
  scope: string | null;
  /** Needs an admin when the caller is a signed-in person (a token's scope is the permission). */
  adminSession?: true;
  /** Query parameters, besides limit and cursor on a list. */
  query: readonly { name: string; description: string }[];
  paged: boolean;
  response: z.ZodType;
  /** Where the app already reads it (an internal path), or a handler of its own when null. */
  from: string | null;
}

const TEAM = { name: 'team', description: 'A team name. Left out, the default team.' } as const;
const SINCE = { name: 'since', description: 'A day, YYYY-MM-DD, to start from. Left out, the usual period.' };

export const V1_ROUTES: readonly V1Route[] = [
  {
    id: 'getMe',
    path: '/api/v1/me',
    summary: 'Who is calling, and what the token may do.',
    scope: null,
    query: [],
    paged: false,
    response: one(
      z.object({
        kind: z.enum(['token', 'person']),
        id: z.string(),
        label: z.string(),
        scopes: z.array(z.string()).describe('The scopes of a token. Empty for a person.'),
        expiresAt: z.string().nullable(),
      }),
    ),
    from: null,
  },
  {
    id: 'getFeature',
    path: '/api/v1/features/:key',
    summary: 'One feature.',
    scope: 'read:slices',
    query: [],
    paged: false,
    response: one(FeatureSchema),
    from: null,
  },
  {
    id: 'listSlices',
    path: '/api/v1/slices',
    summary: 'The slices, in the tracker\u2019s order, a page at a time.',
    scope: 'read:slices',
    query: [TEAM, { name: 'feature', description: 'Only the slices of this feature.' }],
    paged: true,
    response: many(SliceListItem),
    from: '/api/slices',
  },
  {
    id: 'getSlice',
    path: '/api/v1/slices/:key',
    summary: 'One slice, its feature and its tasks.',
    scope: 'read:slices',
    query: [],
    paged: false,
    response: one(
      z.object({
        slice: SliceSchema,
        feature: FeatureSchema.nullable(),
        tasks: z.array(TaskSchema),
      }),
    ).extend({ problems: Problems.optional() }),
    from: '/api/slices/:key',
  },
  {
    id: 'listTasks',
    path: '/api/v1/slices/:key/tasks',
    summary: 'The tasks of one slice, each with its status (its stage).',
    scope: 'read:slices',
    query: [],
    paged: true,
    response: many(TaskSchema),
    from: '/api/slices/:key',
  },
  {
    id: 'getBoard',
    path: '/api/v1/board',
    summary: 'The board snapshot: the walk-the-board summary and what is stuck.',
    scope: 'read:board',
    query: [TEAM],
    paged: false,
    response: one(
      z.looseObject({
        summary: Open.describe('Columns, stuck and nearly done work, the headline and what is blocked.'),
      }),
    ),
    from: '/api/board',
  },
  {
    id: 'getFlowReport',
    path: '/api/v1/reports/flow',
    summary: 'The flow measures: throughput, cycle time, work in progress, ageing and the forecast.',
    scope: 'read:reports',
    query: [TEAM],
    paged: false,
    response: one(
      z.looseObject({
        flow: Open.describe('The measures, by week.'),
        generatedAt: z.string(),
      }),
    ),
    from: '/api/reporting/flow',
  },
  {
    id: 'getReport',
    path: '/api/v1/reports/report',
    summary: 'The five-part report, built by rule from what was read.',
    scope: 'read:reports',
    query: [TEAM, SINCE],
    paged: false,
    response: one(z.looseObject({ report: Open })),
    from: '/api/reporting/report',
  },
  {
    id: 'getReleaseView',
    path: '/api/v1/release',
    summary: 'The release view: what is proved, what is deployed, open defects.',
    scope: 'read:releases',
    query: [TEAM],
    paged: false,
    response: one(z.looseObject({ slices: z.array(Open), defects: z.array(Open) })),
    from: '/api/release',
  },
  {
    id: 'listReleases',
    path: '/api/v1/releases',
    summary: 'The releases (versions) the tracker knows, and whether each is released.',
    scope: 'read:releases',
    query: [],
    paged: true,
    response: many(
      z.looseObject({
        id: z.string(),
        name: z.string(),
        released: z.boolean(),
        releaseDate: z.string().nullable().optional(),
      }),
    ),
    from: '/api/releases',
  },
  {
    id: 'listAudit',
    path: '/api/v1/audit',
    summary:
      'The settings history: what settings, secrets (never their values) and connections were changed, newest first. The full audit log, with token events, is on the Audit log page.',
    scope: 'read:audit',
    adminSession: true,
    query: [],
    paged: true,
    response: many(
      z.looseObject({
        id: z.number().int(),
        at: z.string(),
        by: z.object({ name: z.string(), email: z.string() }),
        kind: z.string(),
        target: z.string(),
        action: z.string(),
      }),
    ),
    from: null,
  },
];

/** The route a request path is, or null. Patterns are matched whole, a parameter is one path segment. */
export function matchV1(method: string, path: string): V1Route | null {
  if (method !== 'GET' && method !== 'HEAD') return null;
  const clean = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  for (const route of V1_ROUTES) {
    const pattern = new RegExp(`^${route.path.replace(/:[A-Za-z]+/g, '[^/]{1,200}')}$`);
    if (pattern.test(clean)) return route;
  }
  return null;
}

export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;

export class V1Error extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 405 | 429 | 500 | 502,
    readonly code: string,
    readonly detail: string,
    readonly extra: Record<string, string> = {},
  ) {
    super(code);
    this.name = 'V1Error';
  }
  get body(): z.infer<typeof ErrorBodySchema> {
    return { error: { code: this.code, message: this.detail, ...this.extra } };
  }
}

/** One page of a list held whole: a cursor is only an offset, written so that nobody builds one by hand. */
export function paginate<T>(
  items: readonly T[],
  query: { limit?: string | undefined; cursor?: string | undefined },
): { data: T[]; page: { limit: number; next: string | null } } {
  let limit = DEFAULT_PAGE;
  if (query.limit !== undefined) {
    if (!/^[0-9]{1,4}$/.test(query.limit) || Number(query.limit) < 1 || Number(query.limit) > MAX_PAGE) {
      throw new V1Error(400, 'bad_limit', `limit is a whole number from 1 to ${MAX_PAGE}.`);
    }
    limit = Number(query.limit);
  }
  let offset = 0;
  if (query.cursor !== undefined) {
    const text = /^[A-Za-z0-9_-]{1,40}$/.test(query.cursor)
      ? Buffer.from(query.cursor, 'base64url').toString('utf8')
      : '';
    const match = /^o([0-9]{1,9})$/.exec(text);
    if (!match) throw new V1Error(400, 'bad_cursor', 'The cursor is not one this API gave.');
    offset = Number(match[1]);
  }
  const end = offset + limit;
  return {
    data: items.slice(offset, end),
    page: { limit, next: end < items.length ? Buffer.from(`o${end}`).toString('base64url') : null },
  };
}

export const V1_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}-[0-9]{1,10}$/;

export const v1ErrorOf = (status: number, body: unknown): V1Error => {
  const code =
    typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : 'unavailable';
  const reason =
    typeof body === 'object' && body !== null && typeof (body as { reason?: unknown }).reason === 'string'
      ? (body as { reason: string }).reason
      : code.replace(/_/g, ' ');
  const known = ([400, 401, 403, 404, 429, 502] as const).find((one) => one === status);
  return new V1Error(known ?? 502, code, reason);
};

/** The handler's answer for each route that the app already reads. Throws V1Error for what it refused. */
export function transformV1(
  route: V1Route,
  body: Record<string, unknown>,
  query: { limit?: string | undefined; cursor?: string | undefined; feature?: string | undefined },
): unknown {
  switch (route.id) {
    case 'listSlices': {
      const slices = Array.isArray(body.slices) ? (body.slices as { featureKey?: unknown }[]) : [];
      const chosen =
        query.feature === undefined ? slices : slices.filter((s) => s.featureKey === query.feature);
      return { ...paginate(chosen, query), problems: body.problems ?? [] };
    }
    case 'getSlice':
      return {
        data: { slice: body.slice, feature: body.feature ?? null, tasks: body.tasks ?? [] },
        problems: body.problems ?? [],
      };
    case 'listTasks':
      return {
        ...paginate(Array.isArray(body.tasks) ? body.tasks : [], query),
        problems: body.problems ?? [],
      };
    case 'listReleases':
      return {
        ...paginate(Array.isArray(body.versions) ? body.versions : [], query),
        problems: body.notes ?? [],
      };
    default:
      return { data: body };
  }
}
