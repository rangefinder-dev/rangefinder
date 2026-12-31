import { chooseTeam, type Deps } from '@rangefinder-dev/compose';
import {
  type ErrorResponse,
  ExpectationRequestSchema,
  LearnDecisionRequestSchema,
  type LearnDue,
  type LearnList,
  type LearnReleased,
  type LearnResponse,
  MAX_LEARN_KEYS,
  REVIEW_DATE_RULE,
  type ReleasedNotDecided,
  type User,
} from '@rangefinder-dev/core';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  LearnRequestError,
  learnFor,
  personName,
  raiseFlagRemovalTask,
  readLearn,
  recordLearnDecision,
  writeExpectation,
} from './learn.js';
import { dueForReview, reviewCalendar, reviewEvents, trackerIdentity } from './learn-diary.js';
import { readReleasedLearn, releasedNotDecidedFor } from './learn-undecided.js';

type Env = {
  Variables: { user: User; deps: Deps };
  Bindings: { incoming?: { socket?: { remoteAddress?: string } } };
};
type Sent = { status: 200; body: unknown } | { status: 400 | 415 };

export interface LearnRouteOptions {
  jsonBody(c: { req: { header(name: string): string | undefined; json(): Promise<unknown> } }): Promise<Sent>;
  fromAnotherSite(c: { req: { header(name: string): string | undefined; url: string } }): boolean;
}

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/**
 * The routes of Learn. Part of proof and release: with `modules.release` off none of them is
 * there. Every write is a signed-in person's own act, made by a POST of JSON, and refused when
 * the browser says it came from another site.
 */
export function registerLearnRoutes(app: Hono<Env>, on: boolean, options: LearnRouteOptions): void {
  const notThere = (c: Context<Env>) => c.json<ErrorResponse>({ error: 'not_found' }, 404);
  const answering =
    <T>(run: (c: Context<Env>) => Promise<T>) =>
    async (c: Context<Env>) => {
      if (!on) return notThere(c);
      try {
        return c.json(await run(c));
      } catch (error) {
        if (!(error instanceof LearnRequestError)) throw error;
        return c.json(
          { error: error.code, ...(error.reason ? { reason: error.reason } : {}), ...(error.more ?? {}) },
          error.status,
        );
      }
    };
  const writing =
    <S extends z.ZodType, T>(schema: S, run: (c: Context<Env>, request: z.infer<S>) => Promise<T>) =>
    async (c: Context<Env>) => {
      if (!on) return notThere(c);
      if (options.fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      const sent = await options.jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      const request = schema.safeParse(sent.status === 200 ? sent.body : undefined);
      if (!request.success) {
        // Said in plain words where it is the review date that is wrong: a person typed it.
        const date = request.error.issues.some((issue) => issue.path.join('.') === 'reviewOn');
        return c.json({ error: 'bad_request', ...(date ? { reason: REVIEW_DATE_RULE } : {}) }, 400);
      }
      return answering((inner) => run(inner, request.data))(c);
    };
  const key = (c: Context<Env>): string => c.req.param('key') ?? '';

  app.get(
    '/api/slices/:key/learn',
    answering<LearnResponse>((c) => readLearn(c.get('deps'), key(c))),
  );
  app.post(
    '/api/slices/:key/learn/expectation',
    writing(ExpectationRequestSchema, (c, request) =>
      writeExpectation(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  app.post(
    '/api/slices/:key/learn/decision',
    writing(LearnDecisionRequestSchema, (c, request) =>
      recordLearnDecision(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  // The flag-removal task: raised only when a person asks, and the request says nothing but that.
  app.post(
    '/api/slices/:key/learn/flag-removal-task',
    writing(z.strictObject({}), (c) => raiseFlagRemovalTask(c.get('deps'), key(c), c.get('user'))),
  );
  // What several slices hold, read beside a release's page and never as part of its pack.
  app.get('/api/learn', async (c) => {
    if (!on) return notThere(c);
    const keys = (c.req.query('keys') ?? '').split(',').filter((one) => one !== '');
    if (keys.length === 0 || keys.length > MAX_LEARN_KEYS || keys.some((one) => !KEY.test(one)))
      return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return answering<LearnList>((inner) => learnFor(inner.get('deps'), keys))(c);
  });
  // Released and not decided, per team: read beside the Upstream board and never as part of it.
  app.get(
    '/api/learn/undecided',
    answering<ReleasedNotDecided>((c) => {
      const deps = c.get('deps');
      return releasedNotDecidedFor(deps, chooseTeam(deps.config, c.req.query('team')));
    }),
  );
  // What the Upstream page shows of Learn, both parts from ONE reading of the released slices:
  // the page makes this one call, and nothing is read twice.
  app.get(
    '/api/learn/released',
    answering<LearnReleased>(async (c) => {
      const deps = c.get('deps');
      const team = chooseTeam(deps.config, c.req.query('team'));
      const reading = await readReleasedLearn(deps, team);
      const mine = await dueForReview(deps, team, reading, { writtenBy: personName(c.get('user')) });
      return {
        undecided: await releasedNotDecidedFor(deps, team, reading),
        due: await dueForReview(deps, team, reading),
        mine: mine.due.map((one) => one.key),
      };
    }),
  );
  // The diary: what is due for review, with the expectation beside each. Reads only.
  app.get(
    '/api/learn/due',
    answering<LearnDue>((c) => {
      const deps = c.get('deps');
      return dueForReview(deps, chooseTeam(deps.config, c.req.query('team')));
    }),
  );
  // The reviews due that this person wrote the expectation for: their own reminders, in the app only.
  // Nothing is sent. The answer has the shape of the diary and names nobody.
  app.get(
    '/api/learn/mine',
    answering<LearnDue>((c) =>
      dueForReview(c.get('deps'), null, undefined, { writtenBy: personName(c.get('user')) }),
    ),
  );
  // The review dates of a team as a calendar file, made when asked for: nothing is ever sent.
  app.get('/api/learn/reviews.ics', async (c) => {
    if (!on) return notThere(c);
    const keys = c.req.query('keys');
    if (keys !== undefined && keys !== '1') return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    const deps = c.get('deps');
    const { events, leftOut } = await reviewEvents(deps, chooseTeam(deps.config, c.req.query('team')));
    const file = reviewCalendar(events, {
      now: deps.clock.now(),
      keys: keys === '1',
      tracker: trackerIdentity(deps.config.tracker),
      leftOut,
    });
    return c.body(file, 200, {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': 'attachment; filename="review-dates.ics"',
      'cache-control': 'no-store',
    });
  });
}
