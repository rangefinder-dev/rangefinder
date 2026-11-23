import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { BadTeamError, ConfigError, chooseTeam, type Deps } from '@rangefinder-dev/compose';
import type {
  BoardColumnsResponse,
  ErrorResponse,
  GateLogResponse,
  MeResponse,
  PlanCheckResponse,
  PlanContextResponse,
  PlanDraftResponse,
  PlanPageResponse,
  ReleaseResponse,
  SliceDetailResponse,
  SlicePullRequestsResponse,
  SlicesResponse,
  TeamsResponse,
  UpstreamResponse,
  User,
} from '@rangefinder-dev/core';
import { isPullNumber, isRepo, PortUnavailableError } from '@rangefinder-dev/ports';
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { type BoardResponse, buildBoard } from './board.js';
import { buildBoardColumns } from './board-views.js';
import { readGateLog } from './gate-log.js';
import { DraftGate, draftPlan, readContextPack } from './plan-draft.js';
import {
  approveStoredPlan,
  checkPlanText,
  PlanApproveSchema,
  PlanRequestError,
  PlanSubmitSchema,
  readPlanPage,
  submitPlan,
} from './plan-page.js';
import { listSlicePullRequests } from './pull-requests.js';
import { buildReleaseView } from './release-view.js';
import { ReviewInputError } from './review-run.js';
import {
  DecisionRequestSchema,
  decideOnFinding,
  type ReviewPageResponse,
  ReviewRequestError,
  type ReviewTarget,
  readReviewPage,
  runReviewPage,
} from './reviews.js';
import { listSliceSummaries, listTeams } from './slices.js';
import { buildUpstream } from './upstream.js';

/** The largest thing sent is a pasted plan; this leaves room for one and no more. */
const MAX_BODY_BYTES = 1_000_000;

const RunRequestSchema = z.strictObject({ model: z.boolean() });
/** Drafting takes no input but the slice in the address. */
const DraftRequestSchema = z.strictObject({});

export interface AppOptions {
  /** Directory holding the built web app. When absent, only the API is served. */
  staticDir?: string;
  logError?: (error: unknown) => void;
  /** Shown by /healthz so a deployment can be confirmed. */
  version?: string;
}

export const DEV_VERSION = '0.0.0-dev';

type Env = { Variables: { user: User }; Bindings: { incoming?: { socket?: { remoteAddress?: string } } } };

export function createApp(deps: Deps, options: AppOptions = {}): Hono<Env> {
  const { tracker, identity, config } = deps;
  const logError = options.logError ?? ((error: unknown) => console.error(error));
  const app = new Hono<Env>();

  app.onError((error, c) => {
    // A team name that could not be one is the caller's mistake, not a fault to log.
    if (error instanceof BadTeamError) return c.json<ErrorResponse>({ error: 'bad_team' }, 400);
    // What was asked for cannot be done as asked: also the caller's, and said in a word the app can show.
    if (error instanceof ReviewRequestError)
      return c.json<ErrorResponse>({ error: error.code }, error.status);
    if (error instanceof PlanRequestError) {
      return c.json<ErrorResponse>(
        { error: error.code, ...(error.reason ? { reason: error.reason } : {}) },
        error.status,
      );
    }
    if (error instanceof ReviewInputError)
      return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    // The response says nothing about why; the log is where an operator finds out.
    logError(error);
    if (error instanceof PortUnavailableError) {
      // The one cause a person can fix from the page: their own scope clause, refused by the tracker.
      const cause = error.cause instanceof Error ? error.cause.message : '';
      if (error.port === 'tracker' && cause.startsWith('The clause in tracker.scope.jql')) {
        return c.json<ErrorResponse>({ error: 'tracker_scope_rejected' }, 502);
      }
      return c.json<ErrorResponse>({ error: `${error.port}_unavailable` }, 502);
    }
    return c.json<ErrorResponse>({ error: 'internal' }, 500);
  });

  // The app loads nothing from anywhere but itself, and may not be framed.
  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      xFrameOptions: 'DENY',
      referrerPolicy: 'no-referrer',
      // Whether and how TLS is used is the deployment's decision, not this app's.
      strictTransportSecurity: false,
    }),
  );

  // With local identity everyone is the same user, so a web page that points its own host name at
  // 127.0.0.1 (DNS rebinding) could read the API as that user. Only answer to loopback names.
  const loopbackOnly: MiddlewareHandler<Env> = async (c, next) => {
    if (!isLoopbackHost(c.req.header('host') ?? new URL(c.req.url).host)) {
      return c.json<ErrorResponse>({ error: 'forbidden_host' }, 403);
    }
    await next();
  };
  if (config.identity.kind === 'local' && !config.demo) app.use('*', loopbackOnly);
  // Where drafting is configured, the two routes that touch the checkouts (one starts an agent in
  // them, the other hands out their guidance files) answer only to loopback names whatever the
  // rest of the config says. A server with drafting does not start in demo at all
  // (assertSafeToServe); this holds even for an app built some other way.
  if (config.plan.draft !== undefined) {
    app.use('/api/slices/:key/plan/draft', loopbackOnly);
    app.use('/api/slices/:key/context', loopbackOnly);
  }

  app.get('/healthz', (c) => c.json({ status: 'ok', version: options.version ?? DEV_VERSION }));

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    const user = await identity.identify({
      headers,
      remoteAddress: c.env?.incoming?.socket?.remoteAddress ?? '',
    });
    if (!user) return c.json<ErrorResponse>({ error: 'unauthenticated' }, 401);
    c.set('user', user);
    await next();
  });

  // Nothing this API takes is large. A body past this is refused before it is read.
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => c.json<ErrorResponse>({ error: 'too_large' }, 413),
    }),
  );

  app.get('/api/me', (c) => c.json<MeResponse>({ user: c.get('user'), modules: config.modules }));

  app.get('/api/teams', async (c) => c.json<TeamsResponse>(await listTeams(deps)));

  app.get('/api/slices', async (c) => {
    return c.json<SlicesResponse>(await listSliceSummaries(deps, chooseTeam(config, c.req.query('team'))));
  });

  app.get('/api/slices/:key', async (c) => {
    const key = c.req.param('key');
    const slice = await tracker.getSlice(key);
    if (!slice) {
      return c.json<ErrorResponse>({ error: 'slice_not_found', key }, 404);
    }
    const [taskList, feature] = await Promise.all([
      tracker.listTasks(slice.key),
      slice.featureKey ? tracker.getFeature(slice.featureKey) : null,
    ]);
    return c.json<SliceDetailResponse>({
      slice,
      feature,
      tasks: taskList.tasks,
      problems: taskList.problems,
    });
  });

  app.get('/api/slices/:key/pull-requests', async (c) => {
    const key = c.req.param('key');
    const slice = await tracker.getSlice(key);
    if (!slice) {
      return c.json<ErrorResponse>({ error: 'slice_not_found', key }, 404);
    }
    const { tasks } = await tracker.listTasks(slice.key);
    return c.json<SlicePullRequestsResponse>(await listSlicePullRequests(deps, slice, tasks));
  });

  // Part of the slice, not of a module: whichever gates are switched on, what they recorded is read here.
  app.get('/api/slices/:key/gate-log', async (c) => {
    const key = c.req.param('key');
    const slice = await tracker.getSlice(key);
    if (!slice) {
      return c.json<ErrorResponse>({ error: 'slice_not_found', key }, 404);
    }
    return c.json<GateLogResponse>({ entries: await readGateLog(deps, slice.key) });
  });

  app.get('/api/board', async (c) => {
    // A module that is switched off is simply not there.
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<BoardResponse>(
      await buildBoard(deps, chooseTeam(config, c.req.query('team')), { logError }),
    );
  });

  // The boards to look across. Read-only, and part of the same module as the summary.
  app.get('/api/board/columns', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<BoardColumnsResponse>(
      await buildBoardColumns(deps, chooseTeam(config, c.req.query('team')), { logError }),
    );
  });

  app.get('/api/release', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<ReleaseResponse>(
      await buildReleaseView(deps, chooseTeam(config, c.req.query('team')), { logError }),
    );
  });

  // The upstream board: what is committed to, and what went out lately. Read-only, the same module.
  app.get('/api/upstream', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<UpstreamResponse>(await buildUpstream(deps, chooseTeam(config, c.req.query('team'))));
  });

  // --- reviews: everything is read from, and written to, the pull request itself ---

  /** The pull request an address names, or null when it is not one. */
  const reviewTarget = (owner: string, name: string, digits: string): ReviewTarget | null => {
    const repo = `${owner}/${name}`;
    const number = /^[0-9]{1,10}$/.test(digits) ? Number(digits) : 0;
    return isRepo(repo) && isPullNumber(number) ? { repo, number } : null;
  };
  /** A write must be JSON sent as JSON: a form posted from another site cannot say it is, so it is refused. */
  const jsonBody = async (c: {
    req: { header(name: string): string | undefined; json(): Promise<unknown> };
  }) => {
    if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) return { status: 415 as const };
    try {
      return { status: 200 as const, body: await c.req.json() };
    } catch {
      return { status: 400 as const };
    }
  };

  app.all('/api/reviews/*', async (c, next) => {
    // A module that is switched off is simply not there.
    if (!config.modules.review) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    await next();
  });

  app.get('/api/reviews/:owner/:repo/:number', async (c) => {
    const target = reviewTarget(c.req.param('owner'), c.req.param('repo'), c.req.param('number'));
    if (!target) return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    return c.json<ReviewPageResponse>(await readReviewPage(deps, target));
  });

  app.post('/api/reviews/:owner/:repo/:number/run', async (c) => {
    const target = reviewTarget(c.req.param('owner'), c.req.param('repo'), c.req.param('number'));
    if (!target) return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = RunRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<ReviewPageResponse>(await runReviewPage(deps, target, request.data, c.get('user')));
  });

  app.post('/api/reviews/:owner/:repo/:number/decisions', async (c) => {
    const target = reviewTarget(c.req.param('owner'), c.req.param('repo'), c.req.param('number'));
    if (!target) return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = DecisionRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<ReviewPageResponse>(await decideOnFinding(deps, target, request.data, c.get('user')));
  });

  // --- plans: kept on the slice's ticket, checked afresh on every read ---

  app.all('/api/slices/:key/plan/*', async (c, next) => {
    if (!config.modules.plan) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    await next();
  });
  app.all('/api/slices/:key/plan', async (c, next) => {
    if (!config.modules.plan) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    await next();
  });

  // The context pack, for a person who gives it to an agent of their own by hand. Reads only.
  app.get('/api/slices/:key/context', async (c) => {
    if (!config.modules.plan) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<PlanContextResponse>(await readContextPack(deps, c.req.param('key')));
  });

  // Drafting starts the configured agent on this machine. The request names the slice and carries
  // nothing else: a body with anything in it is refused, so nothing sent can reach the command.
  const drafts = new DraftGate();
  app.post('/api/slices/:key/plan/draft', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = DraftRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<PlanDraftResponse>(
      await draftPlan(deps, c.req.param('key'), c.get('user'), {
        gate: drafts,
        logError,
        // Aborted when the connection closes before the answer: a closed tab stops the agent.
        signal: c.req.raw.signal,
      }),
    );
  });

  // The rules' view of a plan in a text. Nothing is kept or logged, so it needs no writing.
  app.post('/api/slices/:key/plan/check', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = PlanSubmitSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<PlanCheckResponse>(await checkPlanText(deps, c.req.param('key'), request.data.text));
  });

  app.get('/api/slices/:key/plan', async (c) =>
    c.json<PlanPageResponse>(await readPlanPage(deps, c.req.param('key'))),
  );

  app.post('/api/slices/:key/plan', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = PlanSubmitSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<PlanPageResponse>(
      await submitPlan(deps, c.req.param('key'), request.data.text, c.get('user')),
    );
  });

  app.post('/api/slices/:key/plan/approve', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = PlanApproveSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<PlanPageResponse>(
      await approveStoredPlan(deps, c.req.param('key'), request.data.hash, c.get('user')),
    );
  });

  app.all('/api/*', (c) => c.json<ErrorResponse>({ error: 'not_found' }, 404));

  const staticDir = options.staticDir;
  if (staticDir) {
    const indexHtml = readIndexHtml(staticDir);
    app.use('*', async (c, next) => {
      await next();
      if (c.req.path.startsWith('/api/') || c.req.path === '/healthz' || !c.res.ok) return;
      // Built assets carry a content hash in their name, so they never change. Pages are revalidated.
      const hashed = c.req.path.startsWith('/assets/');
      c.header('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
    });
    app.use('*', serveStatic({ root: staticDir }));
    // Client-side routes: anything that is not a file is the app itself. A missing asset is a 404,
    // so a page left open across a deploy fails clearly instead of loading HTML as a script.
    app.get('*', (c) => {
      const path = c.req.path;
      if (path.startsWith('/assets/') || (/\.[a-z0-9]{2,5}$/i.test(path) && !path.startsWith('/slices/'))) {
        return c.json<ErrorResponse>({ error: 'not_found' }, 404);
      }
      return c.html(indexHtml);
    });
  }

  return app;
}

function readIndexHtml(staticDir: string): string {
  try {
    return readFileSync(join(staticDir, 'index.html'), 'utf8');
  } catch {
    throw new ConfigError(`The web app directory ${staticDir} has no readable index.html`);
  }
}

const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLoopbackHost(hostHeader: string): boolean {
  const name = hostHeader.toLowerCase().replace(/:\d+$/, '');
  return LOOPBACK_NAMES.has(name);
}
