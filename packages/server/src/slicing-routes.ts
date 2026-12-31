import { chooseTeam, type Deps } from '@rangefinder-dev/compose';
import {
  AuthorityActSchema,
  DismissedSuggestionsRequestSchema,
  type ErrorResponse,
  type FeatureSlicingResponse,
  FundRequestSchema,
  NEEDED_BY_DATE_RULE,
  ReworkCauseRequestSchema,
  RoughCountRequestSchema,
  SliceCardRequestSchema,
  type SliceCardResponse,
  type SliceCardsResponse,
  type User,
} from '@rangefinder-dev/core';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import { AuthorityError, readAuthority, recordAuthority } from './authority.js';
import type { Reporting } from './reporting.js';
import { ReworkCauseError, recordReworkCause } from './rework-causes.js';
import {
  readFeatureSlicing,
  readSliceCard,
  SlicingRequestError,
  sliceCardsFor,
  writeDismissed,
  writeFund,
  writeRoughCount,
  writeSliceCard,
} from './slicing.js';

type Env = {
  Variables: { user: User; deps: Deps };
  Bindings: { incoming?: { socket?: { remoteAddress?: string } } };
};
type Sent = { status: 200; body: unknown } | { status: 400 | 415 };

export interface SlicingRouteOptions {
  reporting: Reporting | null;
  jsonBody(c: { req: { header(name: string): string | undefined; json(): Promise<unknown> } }): Promise<Sent>;
  fromAnotherSite(c: { req: { header(name: string): string | undefined; url: string } }): boolean;
}

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/**
 * The routes of slicing. Part of the slice and its feature, not of a module. Every write is a
 * signed-in person's own act, made by a POST of JSON, and refused when the browser says it came
 * from another site.
 */
export function registerSlicingRoutes(app: Hono<Env>, options: SlicingRouteOptions): void {
  const answering =
    <T>(run: (c: Context<Env>) => Promise<T>) =>
    async (c: Context<Env>) => {
      try {
        return c.json(await run(c));
      } catch (error) {
        if (!(error instanceof SlicingRequestError)) throw error;
        return c.json({ error: error.code, ...(error.reason ? { reason: error.reason } : {}) }, error.status);
      }
    };
  const writing =
    <S extends z.ZodType, T>(schema: S, run: (c: Context<Env>, request: z.infer<S>) => Promise<T>) =>
    async (c: Context<Env>) => {
      if (options.fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      const sent = await options.jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      const request = schema.safeParse(sent.status === 200 ? sent.body : undefined);
      if (!request.success) {
        // Said in plain words where it is the date that is wrong: a person typed it.
        const date = request.error.issues.some((issue) => issue.path.join('.') === 'neededBy.date');
        return c.json({ error: 'bad_request', ...(date ? { reason: NEEDED_BY_DATE_RULE } : {}) }, 400);
      }
      return answering((inner) => run(inner, request.data))(c);
    };
  const key = (c: Context<Env>): string => c.req.param('key') ?? '';

  app.get(
    '/api/slices/:key/card',
    answering<SliceCardResponse>((c) => readSliceCard(c.get('deps'), key(c), options.reporting)),
  );
  app.post(
    '/api/slices/:key/card',
    writing(SliceCardRequestSchema, (c, request) =>
      writeSliceCard(c.get('deps'), key(c), request, c.get('user'), options.reporting),
    ),
  );
  // The cause of rework, from the book's short list: one person's one act, a line of the gate log.
  app.post('/api/slices/:key/rework-cause', async (c) => {
    if (options.fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    const sent = await options.jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = ReworkCauseRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    try {
      return c.json(await recordReworkCause(c.get('deps'), key(c), request.data.cause, c.get('user')));
    } catch (error) {
      if (!(error instanceof ReworkCauseError)) throw error;
      return c.json({ error: error.code, ...(error.reason ? { reason: error.reason } : {}) }, error.status);
    }
  });
  // Authority agreed at commitment: a small note of its own kind on the slice's ticket. Advice only.
  const authority =
    <T>(run: (c: Context<Env>) => Promise<T>) =>
    async (c: Context<Env>) => {
      try {
        return await run(c);
      } catch (error) {
        if (!(error instanceof AuthorityError)) throw error;
        const status =
          error.code === 'slice_not_found'
            ? 404
            : error.code === 'refused'
              ? 400
              : error.code === 'not_kept'
                ? 502
                : 409;
        return c.json({ error: error.code, ...(error.reason ? { reason: error.reason } : {}) }, status);
      }
    };
  app.get(
    '/api/slices/:key/authority',
    authority(async (c) => c.json(await readAuthority(c.get('deps'), key(c)))),
  );
  app.post('/api/slices/:key/authority', async (c) => {
    if (options.fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    const sent = await options.jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = AuthorityActSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return authority(async (inner) =>
      inner.json(await recordAuthority(inner.get('deps'), key(inner), request.data, inner.get('user'))),
    )(c);
  });
  // A feature's rough count of slices: a note on the feature's own ticket.
  app.get(
    '/api/features/:key/slicing',
    answering<FeatureSlicingResponse>((c) => readFeatureSlicing(c.get('deps'), key(c))),
  );
  app.post(
    '/api/features/:key/rough-count',
    writing(RoughCountRequestSchema, (c, request) =>
      writeRoughCount(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  // How a feature was funded: a note on the feature's own ticket.
  app.post(
    '/api/features/:key/fund',
    writing(FundRequestSchema, (c, request) => writeFund(c.get('deps'), key(c), request, c.get('user'))),
  );
  // Suggested slices a person dismissed (or brought back): a note on the feature's own ticket.
  app.post(
    '/api/features/:key/dismissed-suggestions',
    writing(DismissedSuggestionsRequestSchema, (c, request) =>
      writeDismissed(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  // The cards and the position whys of the slices a board shows, from one reading of each
  // ticket: read beside the board and never as part of it.
  app.get('/api/slice-cards', async (c) => {
    const keys = (c.req.query('keys') ?? '').split(',').filter((one) => one !== '');
    if (keys.length === 0 || keys.length > 500 || keys.some((one) => !KEY.test(one)))
      return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    const deps = c.get('deps');
    return answering<SliceCardsResponse>(() =>
      sliceCardsFor(deps, keys, {
        team: chooseTeam(deps.config, c.req.query('team')),
        reporting: options.reporting,
      }),
    )(c);
  });
}
