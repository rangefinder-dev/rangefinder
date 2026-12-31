import { z } from 'zod';
import { API_SCOPES, SCOPE_WORDS } from './api-tokens.js';
import { DEFAULT_PAGE, ErrorBodySchema, MAX_PAGE, V1_ROUTES, type V1Route } from './api-v1.js';

/**
 * The OpenAPI 3.1 document of the public read API, made from the route table in api-v1.ts and the
 * zod schemas it holds (no new dependency: zod writes JSON Schema, and OpenAPI 3.1 uses it as it is).
 * It is deterministic, so the copy committed under docs/api/ can be compared with it in a test.
 */

/** The version of the API's description, not of Rangefinder: it moves only when the contract does. */
export const API_VERSION = '1.0.0';

const schemaOf = (schema: z.ZodType): Record<string, unknown> => {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema, {
    io: 'output',
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  return rest;
};

const errorResponse = (description: string, headers?: Record<string, unknown>) => ({
  description,
  ...(headers ? { headers } : {}),
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

const RATE_HEADERS = {
  'RateLimit-Limit': {
    description: 'Requests a minute this token may make.',
    schema: { type: 'integer' },
  },
  'RateLimit-Remaining': {
    description: 'Requests left in the current one-minute window.',
    schema: { type: 'integer' },
  },
  'RateLimit-Reset': {
    description: 'Seconds until the window ends.',
    schema: { type: 'integer' },
  },
};

function operation(route: V1Route): Record<string, unknown> {
  const parameters: unknown[] = [];
  for (const name of route.path.match(/:[A-Za-z]+/g) ?? []) {
    parameters.push({
      name: name.slice(1),
      in: 'path',
      required: true,
      description: name === ':key' ? 'A ticket key, such as ABC-123.' : 'An identifier.',
      schema: { type: 'string' },
    });
  }
  for (const one of route.query) {
    parameters.push({
      name: one.name,
      in: 'query',
      required: false,
      description: one.description,
      schema: { type: 'string' },
    });
  }
  if (route.paged) {
    parameters.push({ $ref: '#/components/parameters/Limit' }, { $ref: '#/components/parameters/Cursor' });
  }
  const scope = route.scope;
  return {
    operationId: route.id,
    summary: route.summary,
    description:
      scope === null
        ? 'Any valid token, or a signed-in person.'
        : `Needs the scope \`${scope}\` (${SCOPE_WORDS[scope] ?? ''}). A signed-in person is held to their role, not to a scope.${route.adminSession ? ' A signed-in person must be an admin.' : ''}`,
    ...(scope ? { 'x-required-scope': scope } : {}),
    tags: [route.path.split('/')[3] ?? 'api'],
    security: [{ bearerAuth: [] }, { sessionCookie: [] }],
    parameters,
    responses: {
      '200': {
        description: 'The answer.',
        headers: RATE_HEADERS,
        content: { 'application/json': { schema: schemaOf(route.response) } },
      },
      '400': errorResponse('The request could not be read (bad_limit, bad_cursor, not_paged).'),
      '401': errorResponse('No valid token (invalid_token, token_expired, token_revoked) or not signed in.', {
        'WWW-Authenticate': { description: 'Says Bearer, and the reason.', schema: { type: 'string' } },
      }),
      '403': errorResponse(
        'The token may not do this (scope_missing, route_not_allowed, source_not_allowed, tokens_disabled, admin_required).',
      ),
      '404': errorResponse('Nothing there (not_found, slice_not_found, feature_not_found).'),
      '429': errorResponse('Over the token\u2019s rate (rate_limited). See Retry-After.', {
        'Retry-After': { description: 'Seconds to wait.', schema: { type: 'integer' } },
        ...RATE_HEADERS,
      }),
    },
  };
}

export function openApiDocument(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of V1_ROUTES) {
    paths[route.path.replace(/:([A-Za-z]+)/g, '{$1}')] = { get: operation(route) };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Rangefinder public API',
      version: API_VERSION,
      summary:
        'Read-only access to what Rangefinder reads: features, slices, tasks, the board, reports, releases and the history.',
      description: [
        'Every route is a GET. Nothing here moves a ticket, approves or merges: the API has no write route and no scope that writes.',
        'Stability: this is version 1 (/api/v1/). Within it fields are only added, never removed, renamed or given another meaning, and an error `code` never changes. A client must ignore fields it does not know. A breaking change is a new version at /api/v2/, and v1 keeps answering for at least twelve months after v2 is announced in the changelog.',
        'Not verified against any client library or gateway: the description was written by hand from the code and checked against the routes by a test.',
      ].join('\n\n'),
      license: { name: 'Elastic License 2.0', identifier: 'Elastic-2.0' },
    },
    servers: [{ url: '/', description: 'The address you reach Rangefinder at.' }],
    security: [{ bearerAuth: [] }],
    tags: [
      { name: 'me' },
      { name: 'features' },
      { name: 'slices' },
      { name: 'board' },
      { name: 'reports' },
      { name: 'release' },
      { name: 'releases' },
      { name: 'audit' },
    ],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: `An access token made by an admin on the Tokens page, sent as Authorization: Bearer rft_... Scopes: ${API_SCOPES.join(', ')}.`,
        },
        sessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: 'rangefinder_session',
          description:
            'A signed-in person\u2019s browser session. For trying the API from the app; scripts use a token.',
        },
      },
      parameters: {
        Limit: {
          name: 'limit',
          in: 'query',
          required: false,
          description: `Items in a page: 1 to ${MAX_PAGE}, default ${DEFAULT_PAGE}.`,
          schema: { type: 'integer', minimum: 1, maximum: MAX_PAGE, default: DEFAULT_PAGE },
        },
        Cursor: {
          name: 'cursor',
          in: 'query',
          required: false,
          description: 'The `page.next` of the last page. Opaque: do not build one.',
          schema: { type: 'string' },
        },
      },
      schemas: { Error: schemaOf(ErrorBodySchema) },
    },
  };
}

export const openApiJson = (): string => `${JSON.stringify(openApiDocument(), null, 2)}\n`;
