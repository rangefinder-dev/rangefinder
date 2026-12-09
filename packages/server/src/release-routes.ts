import { chooseTeam, type Deps } from '@rangefinder-dev/compose';
import {
  type DeploymentBoardResponse,
  type ErrorResponse,
  ExploratoryRequestSchema,
  FlagNameActSchema,
  isTeamDone,
  type ReleaseDecisionPage,
  type ReleaseFlagResponse,
  type ReleaseOpenDefects,
  type ReleasePackResponse,
  type ReleaseRecordsResponse,
  type ReleaseVersionsResponse,
  type SliceProofResponse,
  type User,
} from '@rangefinder-dev/core';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { buildDeploymentBoard } from './deployment-board.js';
import type { HealthSignalsList } from './health-signals.js';
import { registerLearnRoutes } from './learn-routes.js';
import {
  ConfirmWordingSchema,
  FlagStepRequestSchema,
  PersonProofSchema,
  ReleaseRequestError,
  readSliceProof,
  readTesterAnswersFor,
  recordExploratory,
  recordFlagStep,
  recordPersonProof,
  recordSliceFlagName,
  recordSystemProof,
  recordTesterAnswer,
  recordWordingConfirmed,
  SystemProofRequestSchema,
} from './proof.js';
import { MAX_TESTER_KEYS, TesterAnswerRequestSchema, type TesterAnswersList } from './proof-tester.js';
import { readReleaseFlag, recordReleaseFlagStep } from './release-flag-page.js';
import {
  buildReleasePack,
  forgetReleasePacks,
  listReleaseVersions,
  type PackOptions,
  ReleaseDecisionRequestSchema,
  type ReleaseMarks,
  readReleaseMarks,
  recordReleaseDecision,
  releaseHealthSignals,
  releaseOpenDefects,
} from './release-pack.js';
import {
  ReleaseRecordDecisionRequestSchema,
  raiseReleaseFlagRemovalTask,
  readReleaseDecisions,
  recordReleaseRecordDecision,
} from './release-record-decisions.js';
import { buildReleaseRecords } from './release-records.js';
import type { Reporting } from './reporting.js';
import { readFlightWithReleased } from './slices.js';

/** The app's own: see ./app.ts. */
type Env = {
  Variables: { user: User; deps: Deps };
  Bindings: { incoming?: { socket?: { remoteAddress?: string } } };
};
type Sent = { status: 200; body: unknown } | { status: 400 | 415 };

export interface ReleaseRouteOptions {
  /** The app's own rule for a write: JSON sent as JSON, which a form on another site cannot send. */
  jsonBody(c: { req: { header(name: string): string | undefined; json(): Promise<unknown> } }): Promise<Sent>;
  /**
   * The app's own test of whether a request says it was made by a page of another site: the one
   * the routes that move work as a person use. Here it is applied to every write, always.
   */
  fromAnotherSite(c: { req: { header(name: string): string | undefined; url: string } }): boolean;
  /**
   * Writes a gate comment on a slice as the person, with their own connection to the tracker,
   * where moves are on and they have one. False when it was not written that way.
   */
  gateNote?: ((deps: Deps, user: User, sliceKey: string, line: string) => Promise<boolean>) | undefined;
  /** How a release's pack is held between requests. */
  pack?: PackOptions | undefined;
  /** Reporting's own readings, where `modules.reporting` is on: a release's forecast is made from its rates. */
  reporting?: Reporting | null | undefined;
}

/**
 * The routes of proof and release. With `modules.release` off none of them is there: every one
 * answers as any address the app does not have. Every write is a signed-in person's own act, made
 * by a POST of JSON; there is no route here that takes a run's evidence, and none that is called
 * by anything but a person's request.
 */
export function registerReleaseRoutes(app: Hono<Env>, on: boolean, options: ReleaseRouteOptions): void {
  const notThere = (c: Context<Env>) => c.json<ErrorResponse>({ error: 'not_found' }, 404);
  /** Runs a handler, and answers a refusal with its word, its reason and, for a flag, what was pointed out. */
  const answering =
    <T>(run: (c: Context<Env>) => Promise<T>) =>
    async (c: Context<Env>) => {
      if (!on) return notThere(c);
      try {
        return c.json(await run(c));
      } catch (error) {
        if (!(error instanceof ReleaseRequestError)) throw error;
        return c.json(
          {
            error: error.code,
            ...(error.reason ? { reason: error.reason } : {}),
            ...(error.advice ? { advice: error.advice } : {}),
            ...(error.gates ? { gates: error.gates } : {}),
          },
          error.status,
        );
      }
    };
  /** A write: the body must be JSON sent as JSON and fit its schema, before anything is read or done. */
  const writing =
    <S extends z.ZodType, T>(schema: S, run: (c: Context<Env>, request: z.infer<S>) => Promise<T>) =>
    async (c: Context<Env>) => {
      if (!on) return notThere(c);
      // Each of these is a person's own act. A page of another site cannot have one made for them.
      if (options.fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      const sent = await options.jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      const request = schema.safeParse(sent.status === 200 ? sent.body : undefined);
      if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      return answering(async (inner) => {
        try {
          return await run(inner, request.data);
        } finally {
          // Whatever was or was not written, a pack made before this may now be out of date.
          forgetReleasePacks(inner.get('deps'));
        }
      })(c);
    };
  const key = (c: Context<Env>): string => c.req.param('key') ?? '';
  const id = (c: Context<Env>): string => c.req.param('id') ?? '';

  app.get(
    '/api/slices/:key/proof',
    answering<SliceProofResponse>((c) => readSliceProof(c.get('deps'), key(c))),
  );
  app.post(
    '/api/slices/:key/proof/evidence',
    writing(PersonProofSchema, (c, request) =>
      recordPersonProof(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  app.post(
    '/api/slices/:key/proof/system',
    writing(SystemProofRequestSchema, (c, request) =>
      recordSystemProof(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  app.post(
    '/api/slices/:key/proof/confirm',
    writing(ConfirmWordingSchema, (c, request) =>
      recordWordingConfirmed(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  app.post(
    '/api/slices/:key/proof/flag',
    writing(FlagStepRequestSchema, (c, request) =>
      recordFlagStep(c.get('deps'), key(c), request, c.get('user'), {
        gateNote: (sliceKey, line) =>
          options.gateNote?.(c.get('deps'), c.get('user'), sliceKey, line) ?? Promise.resolve(false),
      }),
    ),
  );

  // The flag's one name, where the approved plan gives none: recorded by a person as a small note.
  app.post(
    '/api/slices/:key/proof/flag-name',
    writing(FlagNameActSchema, (c, request) =>
      recordSliceFlagName(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  // The tester's two questions: answered by a person, kept on the ticket, advice only.
  app.post(
    '/api/slices/:key/proof/tester',
    writing(TesterAnswerRequestSchema, (c, request) =>
      recordTesterAnswer(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  // The tester's exploratory time: a person's line on how long they explored by hand. Advice only.
  app.post(
    '/api/slices/:key/proof/exploratory',
    writing(ExploratoryRequestSchema, (c, request) =>
      recordExploratory(c.get('deps'), key(c), request, c.get('user')),
    ),
  );
  app.get('/api/proof/tester', async (c) => {
    if (!on) return notThere(c);
    const keys = (c.req.query('keys') ?? '').split(',').filter((one) => one !== '');
    if (
      keys.length === 0 ||
      keys.length > MAX_TESTER_KEYS ||
      keys.some((one) => !/^[\w.-]{1,100}$/.test(one))
    )
      return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return answering<TesterAnswersList>((inner) => readTesterAnswersFor(inner.get('deps'), keys))(c);
  });

  app.get(
    '/api/releases',
    answering<ReleaseVersionsResponse>((c) => listReleaseVersions(c.get('deps'))),
  );
  app.get(
    '/api/releases/:id',
    answering<ReleasePackResponse>((c) =>
      buildReleasePack(c.get('deps'), id(c), c.get('user'), options.pack),
    ),
  );
  // Whether each slice of a release has health signals: from its specification, so only where
  // Specify is on too. It is the reading the release's page has just made, held for a moment:
  // nothing more is asked of the tracker. Beside the pack: it is advice, and no part of its hash.
  app.get('/api/releases/:id/health-signals', async (c) => {
    if (!on || c.get('deps').config.modules.specify !== true) return notThere(c);
    return answering<HealthSignalsList>((inner) =>
      releaseHealthSignals(inner.get('deps'), id(inner), options.pack),
    )(c);
  });
  // The open defects raised against a release: advice beside its page, never part of the pack.
  app.get('/api/releases/:id/open-defects', async (c) => {
    if (!on) return notThere(c);
    const said = await releaseOpenDefects(c.get('deps'), id(c));
    return said === null ? notThere(c) : c.json<ReleaseOpenDefects>(said);
  });
  app.post(
    '/api/releases/:id/decision',
    writing(ReleaseDecisionRequestSchema, (c, request) =>
      recordReleaseDecision(c.get('deps'), id(c), request, c.get('user')),
    ),
  );

  // Releases as issues of their own, with the slices they hold. Reads only.
  app.get(
    '/api/release-records',
    answering<ReleaseRecordsResponse>(async (c) => {
      const page = await buildReleaseRecords(c.get('deps'), options.reporting ?? null);
      if (page === null) throw new ReleaseRequestError('release_not_found', 404);
      return page;
    }),
  );
  app.get(
    '/api/release-records/:key',
    answering<ReleaseRecordsResponse>(async (c) => {
      const page = await buildReleaseRecords(c.get('deps'), options.reporting ?? null);
      const one = page?.releases.find((release) => release.key === key(c).toUpperCase());
      if (page === null || !one) throw new ReleaseRequestError('release_not_found', 404);
      // One release's page: the same reading, with only that release in it, and what is said of it.
      return {
        ...page,
        releases: [one],
        said: page.said.filter(
          (line) => line.includes(`(${one.key})`) || one.slices.some((slice) => line.startsWith(slice.key)),
        ),
      };
    }),
  );

  // The deployment board: what goes out in one deployment, as tasks and defects. Reads only.
  app.get(
    '/api/deployment-board',
    answering<DeploymentBoardResponse>((c) =>
      buildDeploymentBoard(c.get('deps'), {
        versionId: c.req.query('version') ?? null,
        deployment: c.req.query('deployment') ?? null,
      }),
    ),
  );

  // The owner's decision on a release: kept on the release's own issue.
  app.get(
    '/api/release-records/:key/decision',
    answering<ReleaseDecisionPage>((c) => readReleaseDecisions(c.get('deps'), key(c), c.get('user'))),
  );
  app.post(
    '/api/release-records/:key/decision',
    writing(ReleaseRecordDecisionRequestSchema, (c, request) =>
      recordReleaseRecordDecision(c.get('deps'), key(c), request, c.get('user')),
    ),
  );

  // One person's act: raise the release flag's removal task, apart from each slice's.
  app.post(
    '/api/release-records/:key/flag-removal',
    writing(z.strictObject({}), (c) => raiseReleaseFlagRemovalTask(c.get('deps'), key(c), c.get('user'))),
  );

  // The release flag: the one switch behind which a release's slices go out. A person records each step.
  app.get(
    '/api/release-records/:key/flag',
    answering<ReleaseFlagResponse>((c) => readReleaseFlag(c.get('deps'), key(c))),
  );
  app.post(
    '/api/release-records/:key/flag',
    writing(FlagStepRequestSchema, (c, request) =>
      recordReleaseFlagStep(c.get('deps'), key(c), request, c.get('user')),
    ),
  );

  registerLearnRoutes(app, on, options);

  // What the Release board adds to its cards: the dark label, and status against flag. Reads only.
  app.get(
    '/api/release/marks',
    answering<ReleaseMarks>(async (c) => {
      const deps = c.get('deps');
      const flight = await readFlightWithReleased(deps, chooseTeam(deps.config, c.req.query('team')));
      return readReleaseMarks(
        deps,
        flight.slices
          .filter((slice) => isTeamDone(slice.stage))
          .map((slice) => ({
            key: slice.key,
            stage: slice.stage,
            tasks: (flight.tasksBySlice.get(slice.key) ?? []).map((task) => task.key),
          })),
      );
    }),
  );
}
