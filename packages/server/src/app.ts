import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import {
  apiOf,
  BadTeamError,
  ConfigError,
  chooseTeam,
  type Deps,
  fixedLive,
  isAdmin,
  type Live,
  movesOf,
  type RateLimiter,
  releaseSettings,
  roleOf,
  scimRoleOf,
  type TenantSettingsEditor,
  TokenBucketLimiter,
} from '@rangefinder-dev/compose';
import type {
  AuthoredResponse,
  BoardColumnsResponse,
  BoardTopRow,
  CapitalisationResponse,
  ChangesResponse,
  CheckpointResponse,
  ConnectionResponse,
  DiagnosisResponse,
  ErrorResponse,
  FeatureShapeResponse,
  FlowResponse,
  GateCommentsResponse,
  GateLogResponse,
  GithubConnectionResponse,
  HandoffView,
  IncidentPage,
  MeResponse,
  MergePreview,
  MergeResponse,
  NoteSigningResponse,
  PackLineResponse,
  PlanCheckResponse,
  PlanContextResponse,
  PlanDraftResponse,
  PlanPageResponse,
  PlanReviewerSuggestions,
  PositionWhyResponse,
  PositionWhysResponse,
  PositionWhyWithCard,
  PrioritiesResponse,
  ReleaseResponse,
  Replenishment,
  ReportResponse,
  ReworkCausesResponse,
  RitualsResponse,
  RoadmapResponse,
  ShapedAhead,
  ShapeResponse,
  ShapesResponse,
  SliceDetailResponse,
  SlicePullRequestsResponse,
  SlicesResponse,
  SpecifyGatherResponse,
  SpecifyPageResponse,
  SpecifyTermsResponse,
  SystemsResponse,
  TeamsResponse,
  ToilPage,
  UpstreamResponse,
  User,
} from '@rangefinder-dev/core';
import {
  ChangeWindowSchema,
  CloudHandoffCheckSchema,
  CloudHandoffStartSchema,
  type CloudHandoffView,
  type CloudPlanDraftView,
  DEFAULT_LINK_CHECK_DAYS,
  DecisionFactsActSchema,
  DiagnosisRequestSchema,
  environmentMapPage,
  FeatureShapeActSchema,
  HandoffDiscardSchema,
  HandoffStartSchema,
  LeftBehindActSchema,
  LinkCheckActSchema,
  MergeRequestBodySchema,
  OccurrenceActSchema,
  PositionWhyRequestSchema,
  RequestTextSchema,
  roadmapMarkdown,
  roadmapOn,
  SaveFirstDiagnosisSchema,
  ShapeActSchema,
  SliceCandidatesRequestSchema,
  SpecifyChangeRequestSchema,
  SpecifyGatherRequestSchema,
  SpecifyTryRequestSchema,
} from '@rangefinder-dev/core';
import {
  currentTenantId,
  isPullNumber,
  isRepo,
  PortUnavailableError,
  SliceStoriesRefusedError,
  type Telemetry,
  tenantConsole,
} from '@rangefinder-dev/ports';
import type { Store } from '@rangefinder-dev/store';
import { MAX_AUDIT_LISTED } from '@rangefinder-dev/store';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import {
  AgentJobs,
  isJobKind,
  type JobDetail,
  JobsRequestError,
  type JobView,
  StartJobSchema,
} from './agent-jobs.js';
import { bearerOf, clientAddress, looksLikeToken, TokenAuthority, TokensRequestError } from './api-tokens.js';
import {
  API_V1_PREFIX,
  matchV1,
  paginate,
  transformV1,
  V1_KEY,
  V1_ROUTES,
  V1Error,
  v1ErrorOf,
} from './api-v1.js';
import { runAudit } from './audit.js';
import {
  AUDIT_LOG_CSV_HEADER,
  type AuditLogFilter,
  type AuditLogResponse,
  type AuditLogStatusResponse,
  type AuditLogVerifyResponse,
  auditLogCsvRow,
  auditLogRows,
  auditLogStatus,
  noteExport,
  queryOf,
  readAuditLog,
  verifyAuditLog,
} from './audit-log.js';
import type { AuditLogService } from './audit-log-service.js';
import { auditCsv, auditMarkdown, type TicketAuditResponse } from './audit-render.js';
import { Authoring, AuthoringRequestError } from './authoring.js';
import { readAuthority } from './authority.js';
import { type BoardResponse, buildBoard } from './board.js';
import {
  BoardSend,
  type BoardSendOptions,
  type BoardSendPreview,
  BoardSendRequestSchema,
  type BoardSendResult,
} from './board-send.js';
import { BuildStates, buildBoardTopRow } from './board-top-row.js';
import { buildBoardColumns } from './board-views.js';
import { buildChanges, FreshAsks } from './changes.js';
import {
  type CheckOptions,
  type CheckResponse,
  type CheckSectionResponse,
  type CheckSectionsResponse,
  checkAllFor,
  checkSectionFor,
  checkSectionsFor,
  checkSymptomsFor,
} from './check-routes.js';
import { checkCloudPlanDraft, readCloudPlanDraftView, startCloudPlanDraft } from './cloud-plan-draft.js';
import { DiagnosisRequestError, diagnose, saveFirstDiagnosis } from './diagnosis.js';
import { diagnosticsFor, type ErrorJournal, journalFor } from './diagnostics.js';
import { readSliceGateLog, withGateNotices } from './gate-log.js';
import { gateComments, gatesSitting } from './gates.js';
import { GithubConnections, GithubRequestError } from './github-connection.js';
import { discardHandoff, HandoffRequestError, readHandoffView, startHandoff } from './handoff.js';
import { checkCloudHandoff, readCloudHandoffView, startCloudHandoff } from './handoff-cloud.js';
import { boardIncidents, incidentPage, OperateItemError, recordLeftBehind } from './incidents.js';
import { withLearnNotesOnce } from './learn.js';
import { boardLearn } from './learn-undecided.js';
import { makeLinkReader } from './link-reach.js';
import { type MoveSaid, Moves, type MovesOptions, MovesRequestError } from './moves.js';
import { type OnboardingResponse, offerOnboarding, onboardingFor } from './onboarding.js';
import { openApiJson } from './openapi.js';
import { DraftGate, draftAvailability, draftPlan, HANDOFF_WORDS, readContextPack } from './plan-draft.js';
import {
  approveStoredPlan,
  checkPlanText,
  createStoredPlanTasks,
  PlanApproveSchema,
  PlanRequestError,
  PlanSubmitSchema,
  PlanTasksSchema,
  readPlanPage,
  readReviewerSuggestions,
  submitPlan,
} from './plan-page.js';
import {
  KeepSecondOpinionSchema,
  type SecondOpinionOptions,
  type SecondOpinionResponse,
  type SecondOpinionState,
  SecondOpinions,
} from './plan-second-opinion.js';
import {
  type ModelTestResponse,
  type ReposTestResponse,
  ServerDrafting,
  type ServerDraftOptions,
} from './plan-server-draft.js';
import {
  PositionWhyRequestError,
  positionWhysFor,
  readPositionWhy,
  writePositionWhy,
} from './position-why.js';
import { PrActionError, PrActions } from './pr-actions.js';
import { listSlicePullRequests } from './pull-requests.js';
import type { PackOptions } from './release-pack.js';
import { registerReleaseRoutes } from './release-routes.js';
import { buildReleaseView } from './release-view.js';
import { buildReplenishment } from './replenishment.js';
import { Reporting, type ReportingOptions, ReportingRequestError } from './reporting.js';
import { requestLog } from './request-log.js';
import { requestTelemetry } from './request-telemetry.js';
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
import { reworkCauses } from './rework-causes.js';
import { buildRoadmap } from './roadmap.js';
import { scimStateFor } from './scim-admin.js';
import { scimRoutes } from './scim-routes.js';
import {
  currentSessionId,
  type DeactivatedResponse,
  deactivate,
  endAllMine,
  endMine,
  listAll,
  listDeactivated,
  listMine,
  mustBeAdmin,
  reactivate,
  revokeEveryone,
  revokeOne,
  revokePerson,
  SessionBodies,
  type SessionsResponse,
} from './sessions.js';
import {
  type AuditResponse,
  checkDriftFor,
  deleteSecret,
  deleteSetting,
  exportSettingsText,
  type FieldSuggestionResponse,
  listAudit,
  listSecrets,
  putSecret,
  putSetting,
  readSettings,
  type SecretsResponse,
  SettingsRequestError,
  type SettingsResponse,
  type StatusMapSuggestionResponse,
  suggestAdminsRoute,
  suggestBoardLimitsFor,
  suggestFieldsFor,
  suggestIdentityFor,
  suggestMainLineFor,
  suggestPlatformStoriesFor,
  suggestReposFor,
  suggestStatusMapFor,
  suggestTeamIdsFor,
  type TeamIdSuggestionResponse,
  telemetryStatusFor,
  unlinkedSlicesFor,
} from './settings.js';
import {
  actOnDecisionFacts,
  actOnFeatureShape,
  actOnShape,
  boardLinkChecks,
  readFeatureShape,
  readShape,
  recordLinkCheck,
  ShapeRequestError,
  shapesFor,
} from './shape.js';
import { shapedAhead, shapedOver } from './shaped-ahead.js';
import { listSliceSummaries, listTeams } from './slices.js';
import { readSliceCard, SLICE_CARD_MARKER, SlicingRequestError, withCardNotesOnce } from './slicing.js';
import { requestOverlap, requestSummary, sliceCandidates } from './slicing-offers.js';
import { registerSlicingRoutes } from './slicing-routes.js';
import { boardSpecify, Specifying, type SpecifyOptions, SpecifyRequestError } from './specify.js';
import { keepNoteFrom, SHOWN_HEADER, shownStillHolds, storyNotes, takeUpNotes } from './story-notes.js';
import {
  checkTenantSettings,
  listTenantGithubRepos,
  listTenantJira,
  readTenantSettings,
  refuseSecretInUse,
  revertTenantSettings,
  saveTenantSettings,
  suggestTenantJiraStatuses,
} from './tenant-settings.js';
import { recordOccurrence, toilPage } from './toil.js';
import { accessOf, listTokensFor, makeTokenFor, revokeTokenFor } from './tokens-routes.js';
import { buildUpstream } from './upstream.js';

/** The largest thing sent is a pasted plan; this leaves room for one and no more. */
const MAX_BODY_BYTES = 1_000_000;
/**
 * "Gather from sources" alone takes more: five files of 150,000 bytes arrive as a million
 * characters of base64 before anything is pasted. This holds the most its own bounds allow, so
 * that what is too much is refused in that route's own words and not as an oversize request.
 */
const MAX_GATHER_BODY_BYTES = 3_000_000;
const GATHER_PATH = /^\/api\/slices\/[^/]+\/specify\/gather$/;

const RunRequestSchema = z.strictObject({ model: z.boolean() });
/** Drafting takes no input but the slice in the address. */
const DraftRequestSchema = z.strictObject({});

export interface JobsResponse {
  /** False where there is no store: jobs are kept in it. */
  available: boolean;
  jobs: JobView[];
}
export interface SliceJobsResponse extends JobsResponse {
  /** How many more this person may start today, or null when it cannot be told. */
  leftToday: number | null;
}
/** A kind named in a query, only if it is one: anything else is no filter. */
const jobKindFilter = (kind: string | undefined): { kind?: string } =>
  kind !== undefined && isJobKind(kind) ? { kind } : {};

export interface AppOptions {
  /** Prunes this tenant's audit log by age and sends it on where a destination is set (docs/audit-log.md). Left out: neither. */
  auditLog?: Pick<AuditLogService, 'maybe' | 'state'>;
  /**
   * On a shared server: what the platform admin allows this tenant to do with access tokens,
   * asked on each request (a number is the most; left out means off). Left out of the options, the config file's
   * `api` section decides (docs/api.md).
   */
  access?: () => { apiTokens?: number; scimPeople?: number };
  /** For tests: the clock access tokens are checked and rate limited by. */
  tokenNow?: () => number;
  /** This tenant's own telemetry exporter (docs/telemetry.md): its status, for the settings page. Left out: there is none. */
  tenantTelemetry?: { status(): Promise<unknown>; maybe(): void };
  /** Where this tenant's metrics, traces and logs go (docs/telemetry.md). Left out: nothing is measured. */
  telemetry?: Telemetry;
  /**
   * On a shared (multi-tenant) server: the editor that lets this tenant's own admins change its
   * connections, admins, sign-in and modules from the app. Bound to this tenant by whoever builds
   * the app. Left out (one config file, or no platform admin), those routes answer 404.
   */
  tenantSettings?: TenantSettingsEditor;
  /**
   * Limits the routes that make the server reach out to places a person typed or configured (the Setup
   * check, the checks of tenant settings, the suggestions), by who is asking. On a shared server
   * (`tenantSettings` is given) the default is 12 a minute with a burst of 6; left out elsewhere: none.
   */
  checkLimiter?: RateLimiter;
  /** Directory holding the built web app. When absent, only the API is served. */
  staticDir?: string;
  logError?: (error: unknown) => void;
  /** Where the line for a request answered with a 5xx goes. Default: the console, with the tenant. */
  logRequest?: (line: string) => void;
  /** Where the last errors of each backend are kept, for the diagnostics bundle. Left out, the app keeps its own. */
  errorJournal?: ErrorJournal;
  /** For tests: how long a Team board view waits for the code host. Left out, BUILD_BUDGET_MS. */
  buildBudgetMs?: number;
  /** Shown by /healthz so a deployment can be confirmed. */
  version?: string;
  /**
   * The composition that follows the store: asked on every request, so a setting changed in the
   * app is in use at once. Left out, the Deps given are used as they are and there is no store.
   */
  live?: Live;
  /**
   * For drafting on the server (plan.serverDraft): how the model API and git are reached. Tests
   * pass stand-ins; a real server passes nothing.
   */
  serverDraft?: ServerDraftOptions;
  /** For a release's page: how long its pack is held between requests. Tests pass their own. */
  releasePack?: PackOptions;
  /** For the Setup check page: where secrets are read from and how long a section may take. Tests pass their own. */
  check?: CheckOptions;
  /** For moving work from the boards: the clock its bound on how often is held by. Tests pass one. */
  moves?: Pick<MovesOptions, 'now'>;
  /** For a second opinion on a plan: its clock and daily limits. Tests pass their own. */
  secondOpinion?: SecondOpinionOptions;
  /**
   * The runner of jobs (docs/design/agent-jobs.md). Left out, the app makes its own. A server that
   * runs a schedule makes it first, so the schedule and the app share one.
   */
  jobs?: AgentJobs;
  /** For the Specify module: the clock its daily counts go by. Tests pass one. */
  specify?: Pick<SpecifyOptions, 'now'>;
  /** For the reporting module: how long its readings are held, and by which clock. Tests pass their own. */
  /** For posting the board summary to chat: the clock its pause between posts goes by. Tests pass one. */
  boardSend?: Pick<BoardSendOptions, 'now'>;
  reporting?: Pick<ReportingOptions, 'now' | 'keptMs' | 'maxHeld' | 'budget' | 'build'>;
  /** For handing work to an agent: the git program and a shorter time limit than the config allows. Tests pass them. */
  handoff?: {
    git?: string;
    timeoutMs?: number;
    now?: () => number;
    env?: Record<string, string | undefined>;
  };
}

export const DEV_VERSION = '0.0.0-dev';

/** A request made with an access token: who it is, and what it may read. Never holds the secret. */
export interface TokenPrincipal {
  id: string;
  label: string;
  scopes: readonly string[];
  expiresAt: string;
}

type Env = {
  Variables: { user: User; deps: Deps; principal?: TokenPrincipal };
  Bindings: {
    incoming?: { socket?: { remoteAddress?: string } };
    /** Set only by this app, on a request it makes to itself for a v1 route (see readThrough). Never by a client. */
    internal?: { user: User };
  };
};

const NoteKeepSchema = z.strictObject({
  kind: z.enum(['plan', 'specification']),
  story: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/)
    .max(100),
  id: z.string().min(1).max(100),
});
const NoteTakeUpSchema = z.strictObject({ title: z.string().min(1).max(300).nullable() });

export function createApp(deps: Deps, options: AppOptions = {}): Hono<Env> {
  // What the app may not change is read from here, once: who people are, which modules are on,
  // whether this is a demo. Everything a request is answered with comes from `live`, per request.
  const { identity, config } = deps;
  const live = options.live ?? fixedLive(deps);
  const writeError = options.logError ?? ((error: unknown) => tenantConsole.error(error));
  // The last few outages of each backend, for the diagnostics bundle: this app's own, so a tenant never sees another's.
  const journal = options.errorJournal ?? journalFor(live, options.check?.env ?? process.env);
  const logError = (error: unknown): void => {
    journal.record(error);
    writeError(error);
  };
  const app = new Hono<Env>();
  // First of all, so that it sees every request and how it ended (nothing, where telemetry is off).
  if (options.telemetry?.enabled) app.use('*', requestTelemetry(options.telemetry));
  // Every 5xx is a line of its own, with the route and the code it answered with: the one place that says a request failed.
  app.use('*', requestLog(options.logRequest ?? ((line) => tenantConsole.error(line))));
  // A tenant's own exporter follows its settings: looked at again (at most every few seconds) as the tenant is used.
  const tenantTelemetry = options.tenantTelemetry;
  if (tenantTelemetry) {
    app.use('/api/*', async (_c, next) => {
      tenantTelemetry.maybe();
      await next();
    });
  }

  app.onError((error, c) => {
    // A refused request about access tokens: a code and a fixed sentence, never a secret.
    if (error instanceof TokensRequestError) return c.json(error.body, error.status);
    if (error instanceof V1Error) return c.json(error.body, error.status);
    // A team name that could not be one is the caller's mistake, not a fault to log.
    if (error instanceof BadTeamError) return c.json<ErrorResponse>({ error: 'bad_team' }, 400);
    // What was asked for cannot be done as asked: also the caller's, and said in a word the app can show.
    if (error instanceof ReviewRequestError)
      return c.json<ErrorResponse>({ error: error.code }, error.status);
    if (error instanceof PlanRequestError) {
      return c.json<ErrorResponse>(
        {
          error: error.code,
          ...(error.reason ? { reason: error.reason } : {}),
          ...(error.tasks ? { tasks: [...error.tasks] } : {}),
        },
        error.status,
      );
    }
    if (error instanceof DiagnosisRequestError) {
      return c.json<ErrorResponse>(
        { error: error.code, ...(error.reason ? { reason: error.reason } : {}) },
        error.status,
      );
    }
    if (error instanceof HandoffRequestError) {
      return c.json<ErrorResponse>(
        { error: error.code, ...(error.reason ? { reason: error.reason } : {}) },
        error.status,
      );
    }
    if (error instanceof PositionWhyRequestError) {
      return c.json<ErrorResponse>(
        { error: error.code, ...(error.reason ? { reason: error.reason } : {}) },
        error.status,
      );
    }
    if (error instanceof OperateItemError) {
      return c.json<ErrorResponse>(
        { error: error.code, ...(error.reason ? { reason: error.reason } : {}) },
        error.status,
      );
    }
    if (error instanceof ShapeRequestError) {
      return c.json<ErrorResponse>(
        { error: error.code, ...(error.reason ? { reason: error.reason } : {}) },
        error.status,
      );
    }
    if (error instanceof SpecifyRequestError) {
      return c.json<ErrorResponse>(
        { error: error.code, ...(error.reason ? { reason: error.reason } : {}) },
        error.status,
      );
    }
    if (error instanceof ReviewInputError)
      return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    // A period that could not be one: the caller's mistake.
    if (error instanceof ReportingRequestError)
      return c.json<ErrorResponse>({ error: error.code }, error.status);
    // A refused change to a setting or a secret: a code, and for a value that does not fit, where
    // and why. Never logged and never with what was sent: that could be a secret.
    if (error instanceof SettingsRequestError) {
      return c.json({ error: error.code, ...(error.issues ? { issues: error.issues } : {}) }, error.status);
    }
    // A job that cannot be started or found: a code and a sentence of our own.
    if (error instanceof JobsRequestError) {
      return c.json<ErrorResponse>({ error: error.code, reason: error.reason }, error.status);
    }
    // A move or a connection that was refused: a word and its fixed phrase. Never logged from
    // here: the body that was sent may hold a person's token.
    if (
      error instanceof MovesRequestError ||
      error instanceof GithubRequestError ||
      error instanceof PrActionError
    ) {
      return c.json(error.body, error.status);
    }
    // The same for making a feature or a slice: a code and a sentence of our own, never Jira's words.
    if (error instanceof AuthoringRequestError) return c.json(error.body, error.status);
    // Something not written for a slice shown from several stories: a word and its fixed phrase.
    if (error instanceof SliceStoriesRefusedError) {
      return c.json<ErrorResponse>({ error: error.code, reason: error.reason }, 409);
    }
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

  // A line of the gate log that could not be written is never silent: the act stands, the
  // answer says so in a header the page reads, and it is logged here.
  app.use('*', async (c, next) => {
    const { notices } = await withGateNotices(() => next());
    if (notices.length === 0) return;
    const said = [...new Set(notices)].join(' ').slice(0, 1500);
    c.res.headers.set('x-rangefinder-notice', encodeURIComponent(said));
    logError(new Error(`gate log: ${said}`));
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
  // Handing work to an agent starts it on this machine, in the person's own checkouts' worktrees.
  if (config.handoff?.enabled === true) app.use('/api/slices/:key/handoff*', loopbackOnly);

  /**
   * Whether a request says it was made by a page of another site. A browser says where a request
   * comes from in `Sec-Fetch-Site` and `Origin`; one that says "another site", or names an origin
   * that is not this deployment's, is refused before anything is done as the person. A request
   * that carries neither (an older browser, a command line) is held to the JSON rule alone, as
   * every other write is. This deployment's origin is the host the request itself was addressed
   * to, which is what the proxy in front passes on, or `server.publicUrl` where the file gives it.
   */
  const fromAnotherSite = (c: {
    req: { header(name: string): string | undefined; url: string };
  }): boolean => {
    if ((c.req.header('sec-fetch-site') ?? '').trim().toLowerCase() === 'cross-site') return true;
    const origin = c.req.header('origin');
    if (origin === undefined) return false;
    if (config.server.publicUrl !== undefined && origin === config.server.publicUrl) return false;
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      // "null", or anything else that is not an origin: not ours.
      return true;
    }
    const own = c.req.header('host') ?? new URL(c.req.url).host;
    return host === '' || host.toLowerCase() !== own.toLowerCase();
  };
  // Signing in, where Rangefinder does it itself. These routes are outside /api on purpose: nobody
  // is signed in yet. They hold no person's data and answer with fixed words only.
  const signIn = deps.signIn;
  if (signIn) {
    const page = (c: Context<Env>, status: 400 | 502, words: string) => {
      c.header('Cache-Control', 'no-store');
      return c.html(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in</title></head><body><p>${words}</p><p><a href="/auth/login">Try again</a></p></body></html>`,
        status,
      );
    };
    const sendOn = (c: Context<Env>, step: { redirectTo: string; setCookies: string[] }) => {
      c.header('Cache-Control', 'no-store');
      for (const cookie of step.setCookies) c.header('Set-Cookie', cookie, { append: true });
      return c.redirect(step.redirectTo, 302);
    };
    app.get('/auth/login', async (c) => {
      try {
        return sendOn(c, await signIn.begin(c.req.query('returnTo')));
      } catch (error) {
        logError(error);
        return page(c, 502, 'The sign-in provider could not be reached. Nothing was changed.');
      }
    });
    app.get('/auth/callback', async (c) => {
      const done = await signIn.finish(
        { code: c.req.query('code'), state: c.req.query('state'), error: c.req.query('error') },
        c.req.header('cookie'),
        { userAgent: c.req.header('user-agent') },
      );
      if ('failed' in done) {
        for (const cookie of done.setCookies) c.header('Set-Cookie', cookie, { append: true });
        return page(c, 400, `Not signed in: ${done.failed}.`);
      }
      return sendOn(c, done);
    });
    app.post('/auth/logout', (c) => {
      c.header('Cache-Control', 'no-store');
      // Another site must not be able to end someone's session.
      if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      for (const cookie of signIn.end(c.req.header('cookie')))
        c.header('Set-Cookie', cookie, { append: true });
      return c.json({ ok: true });
    });
    // The session is a cookie, which a browser sends on its own: no write may come from another site.
    app.use('/api/*', async (c, next) => {
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && fromAnotherSite(c)) {
        return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      }
      await next();
    });
  }

  app.get('/healthz', (c) => c.json({ status: 'ok', version: options.version ?? DEV_VERSION }));

  const tokenAuthority = new TokenAuthority(options.tokenNow ? { now: options.tokenNow } : {});
  const accessNow = () => accessOf(live, options.access);
  // SCIM for an identity provider (docs/scim.md): its own token kind, checked in its own routes. Nothing under /api is used.
  app.route('/scim/v2', scimRoutes({ live, access: accessNow, authority: tokenAuthority, logError }));
  /** The principal of an access token, as a person the rest of the app can name. It has no rights beyond reading v1. */
  const principalUser = (id: string, label: string): User => ({
    id: `token:${id}`,
    name: `Token ${label}`.slice(0, 120),
    email: `token-${id.toLowerCase()}@tokens.invalid`,
  });
  const tokenRefusal = (c: Context<Env>, error: V1Error): Response => {
    if (error.status === 401) {
      c.header('WWW-Authenticate', `Bearer error="invalid_token", error_description="${error.code}"`);
    }
    return c.json(error.body, error.status);
  };

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    // A request this app made to itself, for a v1 route, as the person or token that asked: no
    // sign-in is looked for, and nothing but a read is let through.
    const internal = c.env?.internal;
    if (internal) {
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD')
        return c.json<ErrorResponse>({ error: 'read_only' }, 403);
      c.set('user', internal.user);
      c.set('deps', live.deps());
      return next();
    }
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    // An access token (rft_...): checked here, held to the v1 routes and its scopes, and never
    // handed on to the sign-in as if it were a person's credential.
    const bearer = bearerOf(headers.authorization);
    if (bearer !== null && looksLikeToken(bearer)) {
      const access = accessNow();
      if (!access.tokens || !live.store) {
        return c.json(
          new V1Error(403, 'tokens_disabled', 'Access tokens are not switched on here.').body,
          403,
        );
      }
      const ip = clientAddress(
        c.env?.incoming?.socket?.remoteAddress ?? '',
        headers['x-forwarded-for'],
        apiOf(live.file).trustedProxyHops,
      );
      const verdict = tokenAuthority.authenticate(live.store, bearer, { ip, kind: 'api' });
      if (verdict.rate) {
        c.header('RateLimit-Limit', String(verdict.rate.limit));
        c.header('RateLimit-Remaining', String(verdict.rate.remaining));
        c.header('RateLimit-Reset', String(verdict.rate.resetSeconds));
      }
      if (!verdict.ok) {
        if (verdict.retryAfterSeconds !== undefined)
          c.header('Retry-After', String(verdict.retryAfterSeconds));
        return tokenRefusal(c, new V1Error(verdict.status, verdict.code, verdict.reason));
      }
      const route = matchV1(c.req.method, c.req.path);
      if (!route) {
        return c.json(
          new V1Error(403, 'route_not_allowed', 'An access token may use only the GET routes under /api/v1/.')
            .body,
          403,
        );
      }
      if (route.scope !== null && !verdict.token.scopes.includes(route.scope)) {
        return c.json(
          new V1Error(403, 'scope_missing', `This token does not have the scope ${route.scope}.`, {
            required_scope: route.scope,
          }).body,
          403,
        );
      }
      tokenAuthority.touch(live.store, verdict.token);
      c.set('principal', {
        id: verdict.token.id,
        label: verdict.token.label,
        scopes: verdict.token.scopes,
        expiresAt: verdict.token.expiresAt,
      });
      c.set('user', principalUser(verdict.token.id, verdict.token.label));
      c.set('deps', live.deps());
      return next();
    }
    const user = await identity.identify({
      headers,
      remoteAddress: c.env?.incoming?.socket?.remoteAddress ?? '',
    });
    // Signed in, but not let in: said apart from "not signed in", so that the page does not send
    // the person round to sign in again. It is the person's own address, from their own session.
    if (!user && signIn?.declined) {
      const email = signIn.declined(c.req.header('cookie'));
      if (email !== null) return c.json({ error: 'not_a_member', email }, 403);
    }
    // Where Rangefinder signs people in itself it says so, and the page sends the browser to do it.
    if (!user)
      return c.json<ErrorResponse & { signIn?: true }>(
        { error: 'unauthenticated', ...(signIn ? { signIn: true } : {}) },
        401,
      );
    // Deactivated by an admin: refused whoever signs them in, and whether or not a session is kept.
    // Where the sign-in keeps sessions it has asked already and fails closed; for a proxy this is the
    // only place it is asked, and a store that cannot answer does not lock everyone out.
    if (live.store && !signIn) {
      let deactivated = false;
      try {
        deactivated = live.store.access.isDeactivated(user.email);
      } catch {
        // Said by the settings routes that need the store; not a reason to refuse here.
      }
      if (deactivated) return c.json<ErrorResponse>({ error: 'deactivated' }, 403);
    }
    // What SCIM says of the person's groups, worked out afresh each request from what the identity
    // provider provisioned: only a member or viewer role, and only in place of the default. Whatever a
    // sign-in may have put in scimRole is dropped first: it is never read from there.
    const { scimRole: _fromSignIn, ...signedIn } = user;
    let known: User = signedIn;
    if (live.store && accessNow().scim) {
      try {
        const role = scimRoleOf(live.file, live.store.scim.groupNamesOf(user.email));
        if (role !== null) known = { ...signedIn, scimRole: role };
      } catch {
        // A store that cannot say must not turn a restriction into a right: the person can only look.
        known = { ...signedIn, scimRole: 'viewer' };
      }
    }
    c.set('user', known);
    // A viewer may look at everything and change nothing: not a move, a note, a model call or a decision.
    // Ending one's own sessions is no change of work, and is the person's to do whatever their role.
    if (
      roleOf(live.file, known) === 'viewer' &&
      c.req.method !== 'GET' &&
      c.req.method !== 'HEAD' &&
      !c.req.path.startsWith('/api/me/sessions')
    ) {
      return c.json<ErrorResponse>({ error: 'read_only' }, 403);
    }
    // Asked once per request: every part of one answer is made with the same settings.
    c.set('deps', live.deps());
    await next();
  });

  // Flow measures and the report hold what they read for a few minutes. Anything recorded or
  // moved from the app lets all of it go, so a report never goes on saying what is no longer so.
  // Only where the module is on: with it off there is nothing here at all.
  const reporting =
    config.modules.reporting === true ? new Reporting({ ...options.reporting, logError }) : null;
  if (reporting) {
    app.use('/api/*', async (c, next) => {
      try {
        await next();
      } finally {
        if (c.req.method !== 'GET' && c.req.method !== 'HEAD') reporting.forget();
      }
    });
  }

  // Nothing this API takes is large. A body past this is refused before it is read.
  const tooLarge = (c: { json: (body: ErrorResponse, status: 413) => Response }) =>
    c.json({ error: 'too_large' }, 413);
  const usualLimit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge });
  const gatherLimit = bodyLimit({ maxSize: MAX_GATHER_BODY_BYTES, onError: tooLarge });
  // One route has a larger limit of its own, and only where its module is on.
  app.use('/api/*', (c, next) =>
    config.modules.specify === true && GATHER_PATH.test(c.req.path)
      ? gatherLimit(c, next)
      : usualLimit(c, next),
  );

  // A hosted tenant with no live tracker has only sample data behind it: say so,
  // so the pages show the setup and no sample data. Read from what is running, not what is saved.
  const LIVE_TRACKERS = new Set(['jira', 'jira-server', 'azure-boards']);
  const setupOf = (): { setup?: { missing: Array<'tracker' | 'sourceControl'> } } => {
    if (!options.tenantSettings) return {};
    const running = live.deps().config;
    const broken = live.storeProblem() !== null;
    const missing: Array<'tracker' | 'sourceControl'> = [];
    if (broken || !LIVE_TRACKERS.has(running.tracker.kind)) missing.push('tracker');
    return missing.length > 0 ? { setup: { missing } } : {};
  };

  // Whether moves are on is the file's alone to say, and is said only when they are: with
  // tracker.moves absent this answer is exactly what it always was.
  app.get('/api/me', (c) =>
    c.json<MeResponse>({
      user: withoutScimRole(c.get('user')),
      // Only where the file has roles (or SCIM gave this person one): without them every answer is as it always was.
      ...(live.file.roles || c.get('user').scimRole ? { role: roleOf(live.file, c.get('user')) } : {}),
      // Only for an admin: the navigation then links the Setup check. The server still checks each request.
      ...(roleOf(live.file, c.get('user')) === 'admin' ? { admin: true as const } : {}),
      // Only for an admin, where the list can be put away and has not been: the menu and the home page then offer it.
      ...(offerOnboarding(live, c.get('user')) ? { onboarding: true as const } : {}),
      ...(options.tenantSettings && roleOf(live.file, c.get('user')) === 'admin'
        ? { tenantSettings: true as const }
        : {}),
      ...setupOf(),
      modules: config.modules,
      ...(movesOf(live.file) ? { moves: { enabled: true } } : {}),
      // Only where the file lets people author: the pages then show the forms.
      ...(c.get('deps').trackerAuthoring ? { authoring: true } : {}),
      ...(c.get('deps').githubUserAuth ? { githubSignIn: true as const } : {}),
      // Only where Rangefinder signs people in itself: the page then offers to sign out.
      ...(signIn ? { signOut: true as const } : {}),
      ...(config.systems?.environmentMap ? { environmentMap: true as const } : {}),
      ...(c.get('deps').tracker.verifyNotes ? { noteSigning: true as const } : {}),
      ...(config.handoff?.enabled === true ? { handoff: true as const } : {}),
      ...(config.handoff?.cloud?.enabled === true ? { cloudHandoff: true as const } : {}),
    }),
  );

  // Systems you do not control: the environment map, as the config file gives it. Read-only:
  // the map is config, with its owner named in it, and nothing here writes it or keeps a copy.
  app.get('/api/systems', (c) => {
    const map = config.systems?.environmentMap;
    const evidence = config.modules.release === true ? releaseSettings(config).environments : null;
    return c.json<SystemsResponse>({ environmentMap: map ? environmentMapPage(map, evidence) : null });
  });

  app.get('/api/teams', async (c) => c.json<TeamsResponse>(await listTeams(c.get('deps'))));

  app.get('/api/slices', async (c) => {
    return c.json<SlicesResponse>(
      await listSliceSummaries(c.get('deps'), chooseTeam(config, c.req.query('team'))),
    );
  });

  app.get('/api/slices/:key', async (c) => {
    const key = c.req.param('key');
    const slice = await c.get('deps').tracker.getSlice(key);
    if (!slice) {
      return c.json<ErrorResponse>({ error: 'slice_not_found', key }, 404);
    }
    const [taskList, feature, notes] = await Promise.all([
      c.get('deps').tracker.listTasks(slice.key),
      slice.featureKey ? c.get('deps').tracker.getFeature(slice.featureKey) : null,
      // Where notes are kept by a slice's title: what its page says of them. Nothing is asked
      // of a tracker that does not keep them so.
      storyNotes(c.get('deps'), slice),
    ]);
    return c.json<SliceDetailResponse>({
      slice,
      feature,
      tasks: taskList.tasks,
      problems: taskList.problems,
      ...(slice.grouped || notes.lines.length > 0 ? { storyNotes: notes.lines } : {}),
      ...(notes.choices.length > 0 && c.get('deps').trackerWriter !== null
        ? { noteChoices: notes.choices }
        : {}),
      ...(notes.takeUp && c.get('deps').trackerWriter !== null ? { noteTakeUp: notes.takeUp } : {}),
      ...(notes.shown ? { sliceShown: notes.shown } : {}),
    });
  });

  // A write from a slice's page carries what the page showed the slice to be. When its title or
  // its stories are no longer so, nothing is written and the answer says what they are now.
  app.use('/api/slices/:key/*', async (c, next) => {
    const header = c.req.header(SHOWN_HEADER);
    if (c.req.method === 'GET' || header === undefined) return next();
    const held = await shownStillHolds(c.get('deps'), c.req.param('key'), header);
    if (held.ok) return next();
    return c.json(
      {
        error: 'grouping_changed',
        reason:
          'The stories of this slice, or its title, changed after this page was read: nothing was written. Read the page again and repeat what you did.',
        ...(held.now ? { now: held.now } : {}),
      },
      409,
    );
  });

  // A person says which story's plan, or specification, is the slice's: see ./story-notes.ts.
  app.post('/api/slices/:key/notes/keep', async (c) => {
    if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = NoteKeepSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    if (c.get('deps').trackerWriter === null) return c.json<ErrorResponse>({ error: 'writes_off' }, 409);
    const done = await keepNoteFrom(
      c.get('deps'),
      c.req.param('key'),
      request.data.kind,
      request.data.story,
      request.data.id,
      c.get('user'),
    );
    return c.json(done);
  });

  // A person takes up every note made under one other title, after a title was edited: the same file.
  app.post('/api/slices/:key/notes/take-up', async (c) => {
    if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = NoteTakeUpSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    if (c.get('deps').trackerWriter === null) return c.json<ErrorResponse>({ error: 'writes_off' }, 409);
    const done = await takeUpNotes(c.get('deps'), c.req.param('key'), request.data.title, c.get('user'));
    // Some were copied and some could not be written: said as that, never as done.
    if (done.failed > 0) {
      return c.json(
        {
          error: 'taken_up_in_part',
          reason: `${done.copied} of the notes were copied and ${done.failed} could not be written. Nothing was lost: take them up again to finish.`,
        },
        502,
      );
    }
    return c.json(done);
  });

  app.get('/api/slices/:key/pull-requests', async (c) => {
    const key = c.req.param('key');
    const slice = await c.get('deps').tracker.getSlice(key);
    if (!slice) {
      return c.json<ErrorResponse>({ error: 'slice_not_found', key }, 404);
    }
    const { tasks } = await c.get('deps').tracker.listTasks(slice.key);
    return c.json<SlicePullRequestsResponse>(await listSlicePullRequests(c.get('deps'), slice, tasks));
  });

  // Part of the slice, not of a module: whichever gates are switched on, what they recorded is read here.
  app.get('/api/slices/:key/gate-log', async (c) => {
    const key = c.req.param('key');
    const slice = await c.get('deps').tracker.getSlice(key);
    if (!slice) {
      return c.json<ErrorResponse>({ error: 'slice_not_found', key }, 404);
    }
    return c.json<GateLogResponse>({ entries: await readSliceGateLog(c.get('deps'), slice.key) });
  });

  // Whether Rangefinder's own notes on the ticket are as it wrote them (docs/signed-notes.md). Only
  // reads, and only advice: it never changes what a note says or whether it counts.
  app.get('/api/slices/:key/note-signing', async (c) => {
    const key = c.req.param('key');
    const { tracker } = c.get('deps');
    const slice = await tracker.getSlice(key);
    if (!slice) {
      return c.json<ErrorResponse>({ error: 'slice_not_found', key }, 404);
    }
    const report = tracker.verifyNotes ? await tracker.verifyNotes(slice.key) : null;
    if (report === null) return c.json<NoteSigningResponse>({ enabled: false, notes: [], personal: 0 });
    return c.json<NoteSigningResponse>({
      enabled: true,
      notes: report.notes
        .map((note) => ({ marker: note.marker, state: note.state, at: note.at }))
        .sort((x, y) => x.marker.localeCompare(y.marker)),
      personal: report.personal,
    });
  });

  // Why a slice is where it is in the order: a note on the slice, by a person. See ./position-why.ts.
  app.get('/api/slices/:key/position-why', async (c) => {
    if (c.req.query('with') !== 'card') {
      return c.json<PositionWhyResponse>(await readPositionWhy(c.get('deps'), c.req.param('key')));
    }
    // With the slice card beside it, for the slice's page: both notes from ONE reading of the
    // ticket, and the slice read once. The card never stands in the way of the why.
    const once = withCardNotesOnce(c.get('deps'));
    const why = await readPositionWhy(once, c.req.param('key'));
    const card = await readSliceCard(once, c.req.param('key'), reporting).catch((error: unknown) => {
      logError(error);
      return undefined;
    });
    // The authority note is on the same ticket: read from the same listing, never in the way either.
    const authority = await readAuthority(once, c.req.param('key')).catch((error: unknown) => {
      logError(error);
      return undefined;
    });
    return c.json<PositionWhyWithCard>({
      ...why,
      ...(card ? { card } : {}),
      ...(authority ? { authority } : {}),
    });
  });
  app.post('/api/slices/:key/position-why', async (c) => {
    if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = PositionWhyRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<PositionWhyResponse>(
      await writePositionWhy(c.get('deps'), c.req.param('key'), request.data.why, c.get('user')),
    );
  });
  // The whys of the slices a board shows, read beside the board and never as part of it.
  app.get('/api/position-whys', async (c) => {
    const keys = (c.req.query('keys') ?? '').split(',').filter((key) => key !== '');
    if (
      keys.length === 0 ||
      keys.length > 500 ||
      keys.some((key) => !/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key))
    ) {
      return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    }
    return c.json<PositionWhysResponse>(await positionWhysFor(c.get('deps'), keys));
  });

  // Reading what linked documents point at: only where the file lists hosts, through the tenant's
  // guarded fetch where it has one. One reader for the app, so that what it learned is kept a while.
  const reading = config.specify?.linkReading;
  const linkReading =
    reading && reading.hosts.length > 0
      ? {
          reader: makeLinkReader({
            hosts: reading.hosts,
            fetch: (input, init) => (live.outbound?.fetch ?? fetch)(input, init),
            timeoutMs: reading.timeoutSeconds * 1000,
            maxBytes: reading.maxBytes,
            cacheMs: reading.cacheMinutes * 60_000,
          }),
          maxLinks: reading.maxLinks,
        }
      : undefined;

  /** The walk-the-board summary as the board page and the chat message are both made from it. */
  const drawBoard = async (c: Context<Env>): Promise<BoardResponse> => {
    const deps = c.get('deps');
    // The gates of the walk and its Learn count read the same notes: each ticket's once. The
    // slice card is among them: the gate on a slice marked too big reads it.
    const learnOnce = withLearnNotesOnce(deps, [SLICE_CARD_MARKER]);
    const linkCheckDays =
      config.specify === undefined ? DEFAULT_LINK_CHECK_DAYS : config.specify.linksCheckedWithinDays;
    return await buildBoard(deps, chooseTeam(config, c.req.query('team')), {
      logError,
      // With the Specify module on, the walk also says which slices in Ready or later are not
      // ready by their specification. With it off the answer is exactly what it always was.
      ...(config.modules.specify === true ? { specify: (slices) => boardSpecify(deps, slices) } : {}),
      // A team with more slices shaped and not started than the limit is pointed out. With
      // none over it the answer is exactly what it always was.
      shaped: async (slices) =>
        shapedOver(await shapedAhead(deps, slices, { specify: config.modules.specify === true })),
      // Linked documents never checked against the code, or not lately. Only with Specify on
      // and the number of days set: off, nothing is read for it.
      ...(config.modules.specify === true && linkCheckDays !== null
        ? { links: (slices) => boardLinkChecks(deps, slices, linkCheckDays, linkReading) }
        : {}),
      // With moves on, the walk also points out the slices sitting past a gate with no comment
      // recorded: what was moved in Jira itself. With moves off there are no gates at all.
      ...(movesOf(live.file) ? { gates: (slices, team) => gatesSitting(learnOnce, slices, team) } : {}),
      // With the release module on, the walk also lists what is released and past its review
      // date with no Learn decision. A tracker that cannot answer costs this reading only.
      ...(config.modules.release === true
        ? {
            learn: (team) =>
              boardLearn(learnOnce, team).catch((error: unknown) => {
                if (!(error instanceof PortUnavailableError)) throw error;
                return undefined;
              }),
          }
        : {}),
      // With Operate on, the walk also lists the incidents closed lately that left nothing
      // recorded. With it off nothing is read of them and nothing is said.
      ...(config.modules.operate === true ? { incidents: (team) => boardIncidents(deps, team) } : {}),
      // What the data shows of the book's symptoms, from what the walk has read. The one row that
      // needs the history asks the reporting module's own held reading, and only where it is on.
      symptoms: {
        ...(reporting
          ? {
              unplanned: async () => {
                const read = await reporting.flow(deps, chooseTeam(config, c.req.query('team')));
                const trend = read.flow?.trends.find((one) => one.id === 'defects-raised');
                return trend && trend.word !== 'n/a' ? trend.word : 'n/a';
              },
            }
          : {}),
      },
    });
  };
  app.get('/api/board', async (c) => {
    // A module that is switched off is simply not there.
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<BoardResponse>(await drawBoard(c));
  });

  // Posting the summary to the team's chat, by the notifier the file configures and nothing else:
  // the person sees the exact words first, and the post says who sent it. See ./board-send.ts.
  const boardSend = new BoardSend({ logError, ...(options.boardSend ?? {}) });
  app.get('/api/board/send', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    const deps = c.get('deps');
    if (!deps.notifier) return c.json<BoardSendPreview>(boardSend.unavailable());
    return c.json<BoardSendPreview>(boardSend.preview(await drawBoard(c), deps.config, c.get('user')));
  });
  app.post('/api/board/send', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    // A post to the team's chat is made in the person's name: a page of another site cannot ask for one.
    if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    const deps = c.get('deps');
    const notifier = deps.notifier;
    if (!notifier) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    const body = await jsonBody(c);
    if (body.status !== 200) return c.json<ErrorResponse>(refused(body.status), body.status);
    const asked = BoardSendRequestSchema.safeParse(body.body);
    if (!asked.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    const done = await boardSend.send(
      notifier,
      await drawBoard(c),
      deps.config,
      c.get('user'),
      asked.data.digest,
    );
    return c.json<BoardSendResult | ErrorResponse>(done.body, done.status);
  });

  // The audit: which tickets may not need to be open, as "rangefinder audit" has it. Reads only. It
  // costs the tracker and source control readings, so a page of another site cannot have one made
  // for whoever is signed in. The report comes with its CSV and Markdown, made from the same
  // reading, so that a download never costs a second one.
  app.get('/api/ticket-audit', async (c) => {
    if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    const report = await runAudit(c.get('deps'), {
      team: chooseTeam(config, c.req.query('team')),
      sourceControl: c.req.query('sourceControl') !== '0',
    });
    return c.json<TicketAuditResponse>({
      report,
      csv: auditCsv(report),
      markdown: auditMarkdown(report),
    });
  });

  // Slices shaped and not started, by team: read beside the Upstream board and never as part of it.
  app.get('/api/shaped-ahead', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    const deps = c.get('deps');
    const team = chooseTeam(config, c.req.query('team'));
    const list = await deps.tracker.listSlices(team === null ? {} : { owningTeam: team });
    return c.json<ShapedAhead>(
      await shapedAhead(deps, list.slices, { specify: config.modules.specify === true }),
    );
  });

  // The boards to look across. Read-only, and part of the same module as the summary.
  app.get('/api/board/columns', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    const team = chooseTeam(config, c.req.query('team'));
    // The top row is made beside the columns and never fails them: without it the board is as it was.
    // Refresh: what is held of the builds is forgotten, under the one bound on reading afresh.
    forgetBuildsIfAsked(c);
    const [columns, topRow] = await Promise.all([
      buildBoardColumns(c.get('deps'), team, { logError }),
      buildBoardTopRow(c.get('deps'), team, topRowOptions).catch((error: unknown) => {
        logError(error);
        return undefined;
      }),
    ]);
    return c.json<BoardColumnsResponse>(topRow ? { ...columns, topRow } : columns);
  });

  // The build states the Team board's top row shows, held between views; and who asked afresh,
  // and when: one bound for every reading afresh there is (the builds here, the history on
  // "what changed").
  const builds = new BuildStates();
  const freshAsks = new FreshAsks();
  const topRowOptions = {
    logError,
    builds,
    ...(options.buildBudgetMs === undefined ? {} : { budgetMs: options.buildBudgetMs }),
  };
  const forgetBuildsIfAsked = (c: {
    req: { query(name: string): string | undefined };
    get(name: 'user'): User;
    get(name: 'deps'): Deps;
  }): void => {
    if (c.req.query('fresh') !== '1') return;
    if (freshAsks.allow(c.get('user').id, c.get('deps').clock.now().getTime()) === true) builds.forget();
  };

  // The replenishment view: Committed in rank order beside the team's free slice slots. Read-only.
  app.get('/api/replenishment', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<Replenishment>(
      await buildReplenishment(c.get('deps'), chooseTeam(config, c.req.query('team')), {
        logError,
        // Asked for by the person: it reads specifications, so it is never done unasked.
        shaped: c.req.query('shaped') === '1',
      }),
    );
  });

  // The Team board's top row: open incidents and the state of the main line's build. Read beside
  // the board, so that a failure costs only the row.
  app.get('/api/board/top-row', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    forgetBuildsIfAsked(c);
    return c.json<BoardTopRow>(
      await buildBoardTopRow(c.get('deps'), chooseTeam(config, c.req.query('team')), topRowOptions),
    );
  });

  app.get('/api/release', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<ReleaseResponse>(
      await buildReleaseView(c.get('deps'), chooseTeam(config, c.req.query('team')), { logError }),
    );
  });

  // The upstream board: what is committed to, and what went out lately. Read-only, the same module.
  app.get('/api/upstream', async (c) => {
    if (!config.modules.boardSummary) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<UpstreamResponse>(
      await buildUpstream(c.get('deps'), chooseTeam(config, c.req.query('team')), { logError }),
    );
  });

  // The roadmap: the ordered list and the Upstream board, redrawn for people who do not read
  // boards. Read-only and never stored. On with the boards unless modules.roadmap says otherwise.
  const drawRoadmap = (deps: Deps, team: string | undefined) =>
    buildRoadmap(deps, chooseTeam(config, team), { reporting, logError });
  app.get('/api/roadmap', async (c) => {
    if (!roadmapOn(config.modules)) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<RoadmapResponse>(await drawRoadmap(c.get('deps'), c.req.query('team')));
  });
  // The same roadmap as Markdown, to share. Ticket keys only when asked for.
  app.get('/api/roadmap.md', async (c) => {
    if (!roadmapOn(config.modules)) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    const text = roadmapMarkdown(await drawRoadmap(c.get('deps'), c.req.query('team')), {
      keys: c.req.query('keys') === '1',
    });
    return c.body(text, 200, { 'content-type': 'text/markdown; charset=utf-8' });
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

  // The repository is as the code host names it: owner/name on GitHub, and on GitLab a group, any
  // subgroups and the project (group/subgroup/project). The number is always the last part of the
  // address and the repository is everything between "reviews/" and it, so owner/name keeps the
  // address it always had and a deeper path cannot be mistaken for anything else.
  const targetOf = (c: { req: { param(name: string): string | undefined } }) =>
    reviewTarget(c.req.param('owner') ?? '', c.req.param('rest') ?? '', c.req.param('number') ?? '');
  const REVIEW = '/api/reviews/:owner/:rest{.+}/:number';

  // Merging as the person (docs/pr-actions.md). Under its own address, not under the review's: the
  // router would otherwise take a greedy "owner/name/number/merge" for the review page of a pull
  // request numbered "merge". Off, and for anyone who has not connected their own GitHub account,
  // the answer says so and nothing more. A module that is switched off is not there either.
  const MERGE = '/api/pr-merge/:owner/:rest{.+}/:number';
  app.all('/api/pr-merge/*', async (c, next) => {
    if (!config.modules.review) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    await next();
  });
  app.get(MERGE, async (c) => {
    const target = targetOf(c);
    if (!target) return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    return c.json<MergePreview>(await prActions.preview(c.get('deps'), target, c.get('user')));
  });
  app.post(MERGE, async (c) => {
    if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    const target = targetOf(c);
    if (!target) return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = MergeRequestBodySchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<MergeResponse>(await prActions.merge(c.get('deps'), target, request.data, c.get('user')));
  });

  app.get(REVIEW, async (c) => {
    const target = targetOf(c);
    if (!target) return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    return c.json<ReviewPageResponse>(await readReviewPage(c.get('deps'), target));
  });

  app.post(`${REVIEW}/run`, async (c) => {
    const target = targetOf(c);
    if (!target) return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = RunRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<ReviewPageResponse>(
      await runReviewPage(
        c.get('deps'),
        target,
        request.data,
        c.get('user'),
        await github.sourceControlFor(c.get('deps'), c.get('user')),
      ),
    );
  });

  app.post(`${REVIEW}/decisions`, async (c) => {
    const target = targetOf(c);
    if (!target) return c.json<ErrorResponse>({ error: 'pull_request_not_found' }, 404);
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = DecisionRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<ReviewPageResponse>(
      await decideOnFinding(c.get('deps'), target, request.data, c.get('user')),
    );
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

  // What is put to a model about a plan or its context pack, one bounded call at a time.
  const packQuestions = new SecondOpinions(live, options.secondOpinion);
  // The context pack, for a person who gives it to an agent of their own by hand. Reads only.
  app.get('/api/slices/:key/context', async (c) => {
    if (!config.modules.plan) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<PlanContextResponse>(await readContextPack(c.get('deps'), c.req.param('key')));
  });

  // "Is it clear?", asked of the context pack by one model call. The other four lines of the
  // pack's check are worked out by rule and come with the pack itself.
  app.post('/api/slices/:key/context/clear', async (c) => {
    if (!config.modules.plan) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<PackLineResponse>(
      await packQuestions.packClear(c.get('deps'), c.req.param('key'), c.get('user')),
    );
  });

  // Drafting starts the configured agent on this machine. The request names the slice and carries
  // nothing else: a body with anything in it is refused, so nothing sent can reach the command.
  const drafts = new DraftGate();
  // Where the config file sets up drafting on the server, that is how plans are drafted here: the
  // server's own clones and a model API, for any signed-in person. A deployment has one way or the
  // other, never both (the config refuses both), and with neither set nothing here is different.
  const drafting = ServerDrafting.of(live, options.serverDraft, logError);
  const page = (c: { get(name: 'user'): User }) => ({ drafting, user: c.get('user') });
  app.post('/api/slices/:key/plan/draft', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = DraftRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    if (drafting) {
      return c.json<PlanDraftResponse>(
        // The request names the slice and nothing else. Aborted when the connection closes.
        await drafting.draft(c.get('deps'), c.req.param('key'), c.get('user'), { signal: c.req.raw.signal }),
      );
    }
    return c.json<PlanDraftResponse>(
      await draftPlan(c.get('deps'), c.req.param('key'), c.get('user'), {
        gate: drafts,
        logError,
        // Aborted when the connection closes before the answer: a closed tab stops the agent.
        signal: c.req.raw.signal,
      }),
    );
  });

  // Handing work to an agent of the person's own, on this machine. The request names the ticket,
  // a task of it and a mode: the repo, the directories and the command come from the config.
  const handoffs = new DraftGate(HANDOFF_WORDS);
  const handoffOptions = (c: { req: { raw: Request } }) => ({
    gate: handoffs,
    logError,
    signal: c.req.raw.signal,
    ...(options.handoff?.git !== undefined ? { git: options.handoff.git } : {}),
    ...(options.handoff?.timeoutMs !== undefined ? { timeoutMs: options.handoff.timeoutMs } : {}),
    ...(options.handoff?.now !== undefined ? { now: options.handoff.now } : {}),
    ...(options.handoff?.env !== undefined ? { env: options.handoff.env } : {}),
  });
  // Starting and discarding start or remove things on this machine: a page of another site must not.
  app.use('/api/slices/:key/handoff*', async (c, next) => {
    if (c.req.method !== 'GET' && fromAnotherSite(c))
      return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    await next();
  });
  app.get('/api/slices/:key/handoff', async (c) => {
    const task = c.req.query('task');
    if (task !== undefined && !/^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/.test(task))
      return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<HandoffView>(
      await readHandoffView(c.get('deps'), c.req.param('key'), task, handoffOptions(c)),
    );
  });
  app.post('/api/slices/:key/handoff', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = HandoffStartSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<HandoffView>(
      await startHandoff(c.get('deps'), c.req.param('key'), request.data, c.get('user'), handoffOptions(c)),
    );
  });
  app.post('/api/slices/:key/handoff/discard', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = HandoffDiscardSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<HandoffView>(
      await discardHandoff(
        c.get('deps'),
        c.req.param('key'),
        request.data.task,
        c.get('user'),
        handoffOptions(c),
      ),
    );
  });

  // Handing work to a cloud-agents run. It starts nothing on this machine and reads no checkout, so
  // it is not held to loopback names the way the hand-off above is: what it acts as is the
  // organisation the token belongs to, and the person who asks is the signed-in person, whose name
  // goes on the line it writes. Asking is the same: the gate holds one start per ticket.
  const cloudOptions = () => ({
    gate: handoffs,
    logError,
    ...(options.handoff?.now !== undefined ? { now: options.handoff.now } : {}),
  });
  // Starting and checking write on the ticket and spend a run: a page of another site must not.
  app.use('/api/slices/:key/cloud-handoff*', async (c, next) => {
    if (c.req.method !== 'GET' && fromAnotherSite(c))
      return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    await next();
  });
  app.get('/api/slices/:key/cloud-handoff', async (c) => {
    const task = c.req.query('task');
    if (task !== undefined && !/^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/.test(task))
      return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<CloudHandoffView>(
      await readCloudHandoffView(c.get('deps'), c.req.param('key'), task, cloudOptions()),
    );
  });
  app.post('/api/slices/:key/cloud-handoff', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = CloudHandoffStartSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<CloudHandoffView>(
      await startCloudHandoff(c.get('deps'), c.req.param('key'), request.data, c.get('user'), cloudOptions()),
    );
  });
  app.post('/api/slices/:key/cloud-handoff/check', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = CloudHandoffCheckSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<CloudHandoffView>(
      await checkCloudHandoff(
        c.get('deps'),
        c.req.param('key'),
        request.data.task,
        c.get('user'),
        cloudOptions(),
      ),
    );
  });

  // A plan draft asked of a read-only planner session in the slice's cloud space, off unless
  // handoff.cloud.spaces.planDraft is set. What comes back is checked as a local draft is, and kept nowhere.
  app.use('/api/slices/:key/cloud-plan-draft*', async (c, next) => {
    if (c.req.method !== 'GET' && fromAnotherSite(c))
      return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    await next();
  });
  app.get('/api/slices/:key/cloud-plan-draft', async (c) =>
    c.json<CloudPlanDraftView>(await readCloudPlanDraftView(c.get('deps'), c.req.param('key'))),
  );
  app.post('/api/slices/:key/cloud-plan-draft', async (c) =>
    c.json<CloudPlanDraftView>(
      await startCloudPlanDraft(c.get('deps'), c.req.param('key'), c.get('user'), cloudOptions()),
    ),
  );
  app.post('/api/slices/:key/cloud-plan-draft/check', async (c) =>
    c.json<CloudPlanDraftView>(
      await checkCloudPlanDraft(c.get('deps'), c.req.param('key'), c.get('user'), cloudOptions()),
    ),
  );

  // The rules' view of a plan in a text. Nothing is kept or logged, so it needs no writing.
  app.post('/api/slices/:key/plan/check', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = PlanSubmitSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<PlanCheckResponse>(
      await checkPlanText(c.get('deps'), c.req.param('key'), request.data.text),
    );
  });

  // A fresh second opinion on the kept plan: advice from one model call, kept only if a person keeps it.
  const opinions = packQuestions;
  app.get('/api/slices/:key/plan/second-opinion', async (c) =>
    c.json<SecondOpinionState>(await opinions.state(c.get('deps'), c.req.param('key'), c.get('user'))),
  );
  app.post('/api/slices/:key/plan/second-opinion', async (c) =>
    c.json<SecondOpinionResponse>(await opinions.ask(c.get('deps'), c.req.param('key'), c.get('user'))),
  );
  app.post('/api/slices/:key/plan/second-opinion/keep', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = KeepSecondOpinionSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<SecondOpinionState>(
      await opinions.keep(c.get('deps'), c.req.param('key'), request.data, c.get('user')),
    );
  });

  app.get('/api/slices/:key/plan', async (c) =>
    c.json<PlanPageResponse>(await readPlanPage(c.get('deps'), c.req.param('key'), page(c))),
  );

  app.post('/api/slices/:key/plan', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = PlanSubmitSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<PlanPageResponse>(
      await submitPlan(
        c.get('deps'),
        c.req.param('key'),
        request.data.text,
        c.get('user'),
        page(c),
        request.data.shown,
      ),
    );
  });

  app.post('/api/slices/:key/plan/approve', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = PlanApproveSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<PlanPageResponse>(
      await approveStoredPlan(
        c.get('deps'),
        c.req.param('key'),
        request.data.hash,
        c.get('user'),
        page(c),
        request.data.story,
        request.data.placing === undefined
          ? undefined
          : { placing: request.data.placing, byHand: request.data.byHand, again: request.data.again },
        {
          reviewers: request.data.reviewers,
          noReviewer: request.data.noReviewer,
          because: request.data.reviewerWhy,
          second: request.data.secondReviewers,
          onePerson: request.data.reviewerOnePerson,
        },
      ),
    );
  });

  // Who might review each medium and high task: names from commit history, for the person
  // approving, asked for when they are about to approve. Read by this route and by nothing else.
  app.get('/api/slices/:key/plan/reviewers', async (c) =>
    c.json<PlanReviewerSuggestions>(await readReviewerSuggestions(c.get('deps'), c.req.param('key'))),
  );

  // The tasks of a plan that is already approved, for a slice shown from several stories: the
  // same confirmation as at approval, and no new approval.
  app.post('/api/slices/:key/plan/tasks', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = PlanTasksSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<PlanPageResponse>(
      await createStoredPlanTasks(
        c.get('deps'),
        c.req.param('key'),
        request.data.hash,
        c.get('user'),
        { placing: request.data.placing, byHand: request.data.byHand, again: request.data.again },
        page(c),
        request.data.story,
      ),
    );
  });

  // --- the specification: kept on the slice's ticket; see ./specify.ts ---

  // A module that is switched off is simply not there.
  // And what writes, or spends, is refused when a browser says the request came from another
  // site: the same check the routes that write as a person have. Reading is not held to it.
  const specifyOn: MiddlewareHandler<Env> = async (c, next) => {
    if (config.modules.specify !== true) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    if (c.req.method !== 'GET' && fromAnotherSite(c)) {
      return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    }
    await next();
  };
  app.all('/api/slices/:key/specify', specifyOn);
  app.all('/api/slices/:key/specify/*', specifyOn);
  const specifying = new Specifying(live, { ...options.specify, logError });

  app.get('/api/slices/:key/specify', async (c) =>
    c.json<SpecifyPageResponse>(await specifying.page(c.get('deps'), c.req.param('key'), c.get('user'))),
  );
  // One act by one person on what is kept. JSON sent as JSON, like every other write.
  app.post('/api/slices/:key/specify', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = SpecifyChangeRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<SpecifyPageResponse>(
      await specifying.change(c.get('deps'), c.req.param('key'), request.data, c.get('user')),
    );
  });
  // The same act on a draft the page holds, where nothing can be kept. Writes nothing.
  app.post('/api/slices/:key/specify/try', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = SpecifyTryRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<SpecifyPageResponse>(
      await specifying.attempt(c.get('deps'), c.req.param('key'), request.data, c.get('user')),
    );
  });
  // Sources are sent to the configured agent for this one request. Offers come back; nothing is kept.
  app.post('/api/slices/:key/specify/gather', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = SpecifyGatherRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<SpecifyGatherResponse>(
      await specifying.gather(c.get('deps'), c.req.param('key'), request.data, c.get('user')),
    );
  });
  // The check of a slice's words against the program's business terms. By rule on a GET, with no
  // model; a model's reading only on a POST, and only where the config allows it. A report only.
  app.get('/api/slices/:key/specify/terms-check', async (c) =>
    c.json<SpecifyTermsResponse>(
      await specifying.termsCheck(c.get('deps'), c.req.param('key'), c.get('user'), { model: false }),
    ),
  );
  app.post('/api/slices/:key/specify/terms-check', async (c) =>
    c.json<SpecifyTermsResponse>(
      await specifying.termsCheck(c.get('deps'), c.req.param('key'), c.get('user'), { model: true }),
    ),
  );
  // Accessibility examples for a slice whose shape links a design: offers only, nothing is kept.
  app.post('/api/slices/:key/specify/accessibility', async (c) =>
    c.json(await specifying.accessibilityExamples(c.get('deps'), c.req.param('key'), c.get('user'))),
  );

  // --- offers for slicing: candidate slices for a feature, a summary of a pasted request, and
  // its overlap with what exists. See ./slicing-offers.ts. Part of Specify, like a gathering:
  // with the module off none of it is there, and each asks the configured agent once.
  app.all('/api/features/:key/slice-candidates', specifyOn);
  app.all('/api/requests/*', specifyOn);
  const offering =
    <S extends z.ZodType, T>(schema: S, run: (c: Context<Env>, request: z.infer<S>) => Promise<T>) =>
    async (c: Context<Env>) => {
      const sent = await jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      const request = schema.safeParse(sent.status === 200 ? sent.body : undefined);
      if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      try {
        return c.json(await run(c, request.data));
      } catch (error) {
        if (!(error instanceof SlicingRequestError)) throw error;
        return c.json({ error: error.code }, error.status);
      }
    };
  app.post(
    '/api/features/:key/slice-candidates',
    offering(SliceCandidatesRequestSchema, (c, request) =>
      sliceCandidates(specifying, c.get('deps'), c.req.param('key') ?? '', request, c.get('user')),
    ),
  );
  app.post(
    '/api/requests/summary',
    offering(RequestTextSchema, (c, request) =>
      requestSummary(specifying, c.get('deps'), request, c.get('user')),
    ),
  );
  app.post(
    '/api/requests/overlap',
    offering(RequestTextSchema, (c, request) =>
      requestOverlap(specifying, c.get('deps'), request, c.get('user')),
    ),
  );

  // --- shape: links and names kept on the slice, and links on its feature; see ./shape.ts ---
  // Part of Specify: ready means shaped and specified. With the module off none of it is there.
  app.all('/api/slices/:key/shape', specifyOn);
  app.all('/api/features/:key/shape', specifyOn);
  app.all('/api/shapes', specifyOn);
  app.all('/api/slices/:key/link-checks', specifyOn);
  app.all('/api/features/:key/link-checks', specifyOn);
  // When a linked document was last checked against the code or the system: a person's act.
  for (const kind of ['slice', 'feature'] as const) {
    app.post(`/api/${kind}s/:key/link-checks`, async (c) => {
      const sent = await jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      const request = LinkCheckActSchema.safeParse(sent.status === 200 ? sent.body : undefined);
      if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      return c.json<ShapeResponse | FeatureShapeResponse>(
        await recordLinkCheck(c.get('deps'), kind, c.req.param('key'), request.data, c.get('user')),
      );
    });
  }
  app.get('/api/slices/:key/shape', async (c) =>
    c.json<ShapeResponse>(await readShape(c.get('deps'), c.req.param('key'))),
  );
  app.post('/api/slices/:key/shape', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = ShapeActSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<ShapeResponse>(
      await actOnShape(c.get('deps'), c.req.param('key'), request.data, c.get('user')),
    );
  });
  app.get('/api/features/:key/shape', async (c) =>
    c.json<FeatureShapeResponse>(await readFeatureShape(c.get('deps'), c.req.param('key'))),
  );
  app.post('/api/features/:key/shape', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const body = sent.status === 200 ? sent.body : undefined;
    // What is recorded of a decision record is another act, kept in a note of its own kind.
    if (
      typeof body === 'object' &&
      body !== null &&
      'type' in body &&
      body.type === 'describe-decision-record'
    ) {
      const described = DecisionFactsActSchema.safeParse(body);
      if (!described.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      return c.json<FeatureShapeResponse>(
        await actOnDecisionFacts(c.get('deps'), c.req.param('key'), described.data, c.get('user')),
      );
    }
    const request = FeatureShapeActSchema.safeParse(body);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<FeatureShapeResponse>(
      await actOnFeatureShape(c.get('deps'), c.req.param('key'), request.data, c.get('user')),
    );
  });
  // The names on the shape notes of the slices a board shows, read beside the board and never as part of it.
  app.get('/api/shapes', async (c) => {
    const keys = (c.req.query('keys') ?? '').split(',').filter((key) => key !== '');
    if (
      keys.length === 0 ||
      keys.length > 500 ||
      keys.some((key) => !/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key))
    ) {
      return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    }
    return c.json<ShapesResponse>(await shapesFor(c.get('deps'), keys));
  });

  // Each of these makes the server connect to addresses a person typed or configured: a person may not
  // use them as a way to probe the network or to make the server busy. Per person, and per tenant (this app is one tenant's).
  const checkLimiter =
    options.checkLimiter ??
    (options.tenantSettings ? new TokenBucketLimiter({ perMinute: 12, burst: 6 }) : undefined);
  if (checkLimiter) {
    // The Setup check page asks for every section at once (about twenty), so it has a bucket of its own,
    // big enough for one full page and one "Check everything again", so opening it never limits itself.
    const pageLimiter = options.checkLimiter ?? new TokenBucketLimiter({ perMinute: 30, burst: 24 });
    const limited = async (c: Context<Env>, next: () => Promise<void>) => {
      const onThePage = c.req.path.startsWith('/api/check/section/') || c.req.path === '/api/check/symptoms';
      const verdict = (onThePage ? pageLimiter : checkLimiter).take(c.get('user').id);
      if (!verdict.ok) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(verdict.retryAfterMs / 1000))));
        options.telemetry?.count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate' });
        return c.json<ErrorResponse>({ error: 'rate_limited' }, 429);
      }
      await next();
    };
    for (const path of [
      '/api/check',
      '/api/check/*',
      '/api/diagnostics',
      '/api/tenant-settings/check',
      '/api/tenant-settings/jira-statuses',
      '/api/tenant-settings/github-repos',
      '/api/settings/suggest/*',
      '/api/settings/drift',
    ]) {
      app.use(path, limited);
    }
  }

  // --- the Setup check: what "rangefinder check" says, a section at a time, for an admin. Reads only. ---

  app.get('/api/check/sections', (c) => c.json<CheckSectionsResponse>(checkSectionsFor(live, c.get('user'))));
  app.get('/api/check/symptoms', async (c) =>
    c.json(await checkSymptomsFor(live, c.get('user'), c.req.query('team'))),
  );
  app.get('/api/check/section/:name', async (c) =>
    c.json<CheckSectionResponse>(
      await checkSectionFor(live, c.get('user'), options.check ?? {}, c.req.param('name')),
    ),
  );
  app.get('/api/check', async (c) =>
    c.json<CheckResponse>(await checkAllFor(live, c.get('user'), options.check ?? {})),
  );
  // The bundle to paste into a chat when something differs from the fakes. Admin only; reads only.
  app.get('/api/diagnostics', async (c) => {
    const bundle = await diagnosticsFor(live, c.get('user'), {
      ...(options.check ?? {}),
      journal,
      version: options.version ?? DEV_VERSION,
    });
    c.header('Content-Disposition', 'attachment; filename="rangefinder-diagnostics.json"');
    c.header('Cache-Control', 'no-store');
    return c.json(bundle);
  });

  // --- the first-run checklist: what is in place, worked out from the settings. Admin only; reads only. ---

  app.get('/api/onboarding', (c) =>
    c.json<OnboardingResponse>(
      onboardingFor(live, c.get('user'), { tenantSettings: options.tenantSettings !== undefined }),
    ),
  );

  // --- settings, the vault and their history: see ./settings.ts ---

  app.get('/api/settings', (c) => c.json<SettingsResponse>(readSettings(live, c.get('user'))));
  // The settings in use as YAML that can be pasted into the config file, as "settings export" prints
  // them. Never a secret: a setting's value is all it holds, and a secret is not a setting.
  app.get('/api/settings/export', (c) =>
    c.body(exportSettingsText(live), 200, {
      'content-type': 'text/yaml; charset=utf-8',
      'content-disposition': 'attachment; filename="rangefinder-settings.yaml"',
    }),
  );

  /**
   * A write to a setting or a secret. As for every other write, it must be JSON sent as JSON, which
   * a form on another site cannot do; a DELETE has no body and must say so all the same.
   */
  const settingsWrite = async (c: {
    req: { header(name: string): string | undefined; json(): Promise<unknown>; method: string };
  }): Promise<{ status: 200; body: unknown } | { status: 400 | 415 }> => {
    if (c.req.method === 'DELETE') {
      return /^application\/json\b/i.test(c.req.header('content-type') ?? '')
        ? { status: 200, body: undefined }
        : { status: 415 };
    }
    return jsonBody(c);
  };
  const refused = (status: 400 | 415): ErrorResponse => ({
    error: status === 415 ? 'json_needed' : 'bad_request',
  });

  // A suggestion read from the Jira workflow. It changes nothing; an admin saves it as the setting.
  app.get('/api/settings/suggest/status-map', async (c) =>
    c.json<StatusMapSuggestionResponse>(await suggestStatusMapFor(live, c.get('user'))),
  );
  app.get('/api/settings/unlinked-slices', async (c) =>
    c.json(await unlinkedSlicesFor(live, c.get('deps'), c.get('user'))),
  );
  app.get('/api/settings/suggest/admins', async (c) => c.json(await suggestAdminsRoute(live, c.get('user'))));
  app.get('/api/settings/suggest/identity', async (c) =>
    c.json(await suggestIdentityFor(live, c.get('user'), c.req.query('team'), c.req.query('issuer'))),
  );
  app.get('/api/settings/drift', async (c) => c.json(await checkDriftFor(live, c.get('user'))));
  // How this tenant's own telemetry exporter stands: a state word, a host and counters. Admin only.
  app.get('/api/settings/telemetry', async (c) => {
    const status = await telemetryStatusFor(live, c.get('user'), options.tenantTelemetry);
    return status === null ? c.json({ error: 'not_found' }, 404) : c.json(status);
  });
  app.get('/api/settings/suggest/board-limits', async (c) =>
    c.json(await suggestBoardLimitsFor(live, c.get('user'), c.req.query('board'))),
  );
  app.get('/api/settings/suggest/platform-stories', async (c) =>
    c.json(await suggestPlatformStoriesFor(live, c.get('user'))),
  );
  app.get('/api/settings/suggest/main-line', async (c) =>
    c.json(await suggestMainLineFor(live, c.get('user'))),
  );
  app.get('/api/settings/suggest/repos', async (c) => c.json(await suggestReposFor(live, c.get('user'))));
  app.get('/api/settings/suggest/team-ids', async (c) =>
    c.json<TeamIdSuggestionResponse>(await suggestTeamIdsFor(live, c.get('user'))),
  );
  app.get('/api/settings/suggest/fields', async (c) =>
    c.json<FieldSuggestionResponse>(await suggestFieldsFor(live, c.get('user'))),
  );
  app.put('/api/settings/:key', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json<SettingsResponse>(putSetting(live, c.get('user'), c.req.param('key'), sent.body));
  });
  app.delete('/api/settings/:key', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json<SettingsResponse>(deleteSetting(live, c.get('user'), c.req.param('key')));
  });

  // --- sessions and deactivation: see ./sessions.ts and docs/sign-in.md ---

  const sessionNow = () => new Date();
  const thisSession = (c: Context<Env>): string | null =>
    currentSessionId(signIn?.currentSession?.(c.req.header('cookie')) ?? null);
  app.get('/api/me/sessions', (c) =>
    c.json<SessionsResponse>(listMine(live, c.get('user'), thisSession(c), sessionNow(), Boolean(signIn))),
  );
  app.post('/api/me/sessions/end-all', (c) => {
    const done = endAllMine(live, c.get('user'), undefined, sessionNow());
    // This browser's cookies go too: the person asked to be signed out everywhere.
    if (signIn)
      for (const cookie of signIn.end(c.req.header('cookie')))
        c.header('Set-Cookie', cookie, { append: true });
    return c.json(done);
  });
  app.post('/api/me/sessions/end', async (c) => {
    const sent = await jsonBody(c);
    const body = SessionBodies.IdBody.safeParse(sent.status === 200 ? sent.body : undefined);
    if (sent.status !== 200 || !body.success)
      return c.json<ErrorResponse>(
        refused(sent.status === 200 ? 400 : sent.status),
        sent.status === 200 ? 400 : sent.status,
      );
    const id = body.data.id;
    const done = endMine(live, c.get('user'), id, sessionNow());
    if (signIn && id === thisSession(c)) {
      for (const cookie of signIn.end(c.req.header('cookie')))
        c.header('Set-Cookie', cookie, { append: true });
    }
    return c.json(done);
  });
  app.get('/api/sessions', (c) => {
    const email = c.req.query('email');
    return c.json<SessionsResponse>(
      listAll(
        live,
        c.get('user'),
        thisSession(c),
        email === '' ? undefined : email,
        sessionNow(),
        Boolean(signIn),
      ),
    );
  });
  app.post('/api/sessions/revoke-all', async (c) => {
    mustBeAdmin(live, c.get('user'));
    const sent = await jsonBody(c);
    const body = SessionBodies.RevokeAllBody.safeParse(sent.status === 200 ? sent.body : undefined);
    if (sent.status !== 200 || !body.success)
      return c.json<ErrorResponse>(
        refused(sent.status === 200 ? 400 : sent.status),
        sent.status === 200 ? 400 : sent.status,
      );
    return c.json(revokeEveryone(live, c.get('user'), body.data.includeMine, thisSession(c), sessionNow()));
  });
  app.post('/api/sessions/revoke-person', async (c) => {
    mustBeAdmin(live, c.get('user'));
    const sent = await jsonBody(c);
    const body = SessionBodies.EmailBody.safeParse(sent.status === 200 ? sent.body : undefined);
    if (sent.status !== 200 || !body.success)
      return c.json<ErrorResponse>(
        refused(sent.status === 200 ? 400 : sent.status),
        sent.status === 200 ? 400 : sent.status,
      );
    return c.json(revokePerson(live, c.get('user'), body.data.email, thisSession(c), sessionNow()));
  });
  app.post('/api/sessions/revoke', async (c) => {
    mustBeAdmin(live, c.get('user'));
    const sent = await jsonBody(c);
    const body = SessionBodies.IdBody.safeParse(sent.status === 200 ? sent.body : undefined);
    if (sent.status !== 200 || !body.success)
      return c.json<ErrorResponse>(
        refused(sent.status === 200 ? 400 : sent.status),
        sent.status === 200 ? 400 : sent.status,
      );
    return c.json(revokeOne(live, c.get('user'), body.data.id, sessionNow()));
  });
  app.get('/api/people/deactivated', (c) =>
    c.json<DeactivatedResponse>(listDeactivated(live, c.get('user'))),
  );
  app.post('/api/people/deactivate', async (c) => {
    mustBeAdmin(live, c.get('user'));
    const sent = await jsonBody(c);
    const body = SessionBodies.EmailBody.safeParse(sent.status === 200 ? sent.body : undefined);
    if (sent.status !== 200 || !body.success)
      return c.json<ErrorResponse>(
        refused(sent.status === 200 ? 400 : sent.status),
        sent.status === 200 ? 400 : sent.status,
      );
    return c.json(deactivate(live, c.get('user'), body.data.email, sessionNow()));
  });
  app.post('/api/people/reactivate', async (c) => {
    mustBeAdmin(live, c.get('user'));
    const sent = await jsonBody(c);
    const body = SessionBodies.EmailBody.safeParse(sent.status === 200 ? sent.body : undefined);
    if (sent.status !== 200 || !body.success)
      return c.json<ErrorResponse>(
        refused(sent.status === 200 ? 400 : sent.status),
        sent.status === 200 ? 400 : sent.status,
      );
    return c.json(reactivate(live, c.get('user'), body.data.email));
  });

  // A tenant's own admins change their tenant's config from here, where there is no file to edit.
  // See ./tenant-settings.ts. Admin only; 404 where the deployment has no such thing.
  app.get('/api/tenant-settings', async (c) =>
    c.json(await readTenantSettings(live, c.get('user'), options.tenantSettings)),
  );
  app.post('/api/tenant-settings/check', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json(await checkTenantSettings(live, c.get('user'), options.tenantSettings, sent.body));
  });
  // The statuses of the Jira project being set up, to build the status map from. Reads only.
  app.post('/api/tenant-settings/jira-statuses', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json(await suggestTenantJiraStatuses(live, c.get('user'), options.tenantSettings, sent.body));
  });
  // A list of the Jira site being set up (projects, team fields, teams), to choose from. Reads only.
  app.post('/api/tenant-settings/jira-list', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json(await listTenantJira(live, c.get('user'), options.tenantSettings, sent.body));
  });
  // The repositories the GitHub token being set up can see, to choose from. Reads only.
  app.post('/api/tenant-settings/github-repos', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json(await listTenantGithubRepos(live, c.get('user'), options.tenantSettings, sent.body));
  });
  app.put('/api/tenant-settings', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json(await saveTenantSettings(live, c.get('user'), options.tenantSettings, sent.body));
  });
  app.post('/api/tenant-settings/revert', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json(await revertTenantSettings(live, c.get('user'), options.tenantSettings, sent.body));
  });

  // Names, who and when. There is no route that gives a value, and none is to be added.
  app.get('/api/secrets', (c) => c.json<SecretsResponse>(listSecrets(live, c.get('user'))));
  app.put('/api/secrets/:name', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json<SecretsResponse>(putSecret(live, c.get('user'), c.req.param('name'), sent.body));
  });
  app.delete('/api/secrets/:name', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    refuseSecretInUse(live, c.get('user'), options.tenantSettings, c.req.param('name'));
    return c.json<SecretsResponse>(deleteSecret(live, c.get('user'), c.req.param('name')));
  });

  // Whether the saved model answers, and whether each repo listed by hand can be cloned. Admins
  // only, and only ever of what is saved: the body is empty, so nothing sent reaches a request to
  // a model or a git command.
  const draftTest = async <T>(
    c: Parameters<typeof jsonBody>[0],
    run: (drafting: ServerDrafting) => Promise<T>,
  ): Promise<{ status: 200; body: T } | { status: 400 | 404 | 415; body: ErrorResponse }> => {
    if (!config.modules.plan || !drafting) return { status: 404, body: { error: 'not_found' } };
    const sent = await jsonBody(c);
    if (sent.status === 415) return { status: 415, body: { error: 'json_needed' } };
    if (!DraftRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined).success) {
      return { status: 400, body: { error: 'bad_request' } };
    }
    return { status: 200, body: await run(drafting) };
  };
  app.post('/api/plan/server-draft/test-model', async (c) => {
    const done = await draftTest<ModelTestResponse>(c, (d) =>
      d.testModel(c.get('deps'), c.get('user'), c.req.raw.signal),
    );
    return c.json(done.body, done.status);
  });
  app.post('/api/plan/server-draft/test-repos', async (c) => {
    const done = await draftTest<ReposTestResponse>(c, (d) =>
      d.testRepos(c.get('deps'), c.get('user'), c.req.raw.signal),
    );
    return c.json(done.body, done.status);
  });

  // --- jobs: a run of a model or an agent that is started, left, and collected later ---

  // Local drafting starts an agent on this machine, so a job that starts one answers to loopback names only.
  if (config.plan.draft !== undefined) app.use('/api/jobs', loopbackOnly);
  const jobs = options.jobs ?? new AgentJobs(live, { logError });
  jobs.useDrafting(
    drafting
      ? {
          availability: (d, slice, user) => drafting.availability(d, slice, user),
          draft: (d, key, actor, signal) => drafting.draft(d, key, actor, { signal }),
        }
      : config.plan.draft !== undefined
        ? {
            availability: (d, slice) => draftAvailability(d, slice),
            draft: (d, key, actor, signal) => draftPlan(d, key, actor, { gate: drafts, logError, signal }),
          }
        : null,
  );
  app.get('/api/jobs', (c) =>
    c.json<JobsResponse>({
      available: jobs.available,
      jobs: jobs.list(c.get('user'), jobKindFilter(c.req.query('kind'))),
    }),
  );
  app.post('/api/jobs', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    const request = StartJobSchema.safeParse(sent.status === 200 ? sent.body : undefined);
    if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json<JobView>(await jobs.start(request.data, c.get('user')), 202);
  });
  // The jobs about one slice's plan that this person may see, for its page; with how many they may start.
  app.get('/api/slices/:key/jobs', (c) => {
    if (!config.modules.plan) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    return c.json<SliceJobsResponse>({
      available: jobs.available,
      leftToday: jobs.leftToday(c.get('user')),
      jobs: jobs.listFor(c.get('user'), c.req.param('key')),
    });
  });
  app.get('/api/jobs/:id', (c) => c.json<JobDetail>(jobs.get(c.req.param('id'), c.get('user'))));
  app.post('/api/jobs/:id/cancel', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
    if (!DraftRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined).success) {
      return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    }
    return c.json<JobView>(jobs.cancel(c.req.param('id'), c.get('user')));
  });

  app.get('/api/audit', (c) => c.json<AuditResponse>(listAudit(live, c.get('user'), c.req.query('limit'))));

  // --- the audit log: who did what, kept in a chain a person can check (docs/audit-log.md) ---

  const auditLogService = options.auditLog;
  if (auditLogService) {
    app.use('/api/audit-log', async (_c, next) => {
      auditLogService.maybe();
      await next();
    });
    app.use('/api/audit-log/*', async (_c, next) => {
      auditLogService.maybe();
      await next();
    });
  }
  const auditFilterOf = (c: Context<Env>): AuditLogFilter => ({
    action: c.req.query('action'),
    person: c.req.query('person'),
    from: c.req.query('from'),
    to: c.req.query('to'),
    cursor: c.req.query('cursor'),
    limit: c.req.query('limit'),
  });
  app.get('/api/audit-log', (c) =>
    c.json<AuditLogResponse>(readAuditLog(live, c.get('user'), auditFilterOf(c))),
  );
  app.get('/api/audit-log/status', (c) =>
    c.json<AuditLogStatusResponse>(auditLogStatus(live, c.get('user'), auditLogService?.state ?? null)),
  );
  app.get('/api/audit-log/verify', (c) =>
    c.json<AuditLogVerifyResponse>(verifyAuditLog(live, c.get('user'))),
  );
  app.get('/api/audit-log/export', (c) => {
    const user = c.get('user');
    const format = c.req.query('format') ?? 'csv';
    if (format !== 'csv' && format !== 'json') throw new SettingsRequestError(400, 'bad_filter');
    // The filters are read before anything is noted or sent: a bad one is refused whole.
    const query = queryOf(auditFilterOf(c));
    delete query.limit;
    delete query.before;
    noteExport(live, user, format);
    const store = live.store as Store;
    const tenant = currentTenantId();
    const pages = auditLogRows(store, query, tenant);
    const encoder = new TextEncoder();
    let first = true;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        try {
          const next = pages.next();
          if (next.done) {
            if (first) controller.enqueue(encoder.encode(format === 'csv' ? AUDIT_LOG_CSV_HEADER : '['));
            if (format === 'json') controller.enqueue(encoder.encode(']\n'));
            controller.close();
            return;
          }
          let text = '';
          for (const entry of next.value) {
            if (format === 'csv') text += (first ? AUDIT_LOG_CSV_HEADER : '') + auditLogCsvRow(entry);
            else text += `${first ? '[\n' : ',\n'}${JSON.stringify(entry)}`;
            first = false;
          }
          controller.enqueue(encoder.encode(text));
        } catch {
          // Headers are gone: the file ends short, and says nothing of why.
          logError(new Error('The audit log export failed.'));
          controller.error(new Error('The audit log export failed.'));
        }
      },
      cancel() {
        pages.return(undefined);
      },
    });
    const day = new Date().toISOString().slice(0, 10);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="audit-log-${tenant}-${day}.${format}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });

  // --- access tokens (docs/api.md): an admin makes, lists and revokes them. A token cannot reach any of this ---
  app.get('/api/tokens', (c) => c.json(listTokensFor(live, c.get('user'), accessNow())));
  app.post('/api/tokens', async (c) => {
    const body = await jsonBody(c);
    if (body.status !== 200) return c.json<ErrorResponse>({ error: 'bad_request' }, body.status);
    // The one answer that holds the secret: never cached, and never logged.
    c.header('Cache-Control', 'no-store');
    return c.json(
      makeTokenFor(live, c.get('user'), accessNow(), body.body, new Date((options.tokenNow ?? Date.now)())),
      201,
    );
  });
  app.delete('/api/tokens/:id', (c) => {
    revokeTokenFor(live, c.get('user'), c.req.param('id'), new Date((options.tokenNow ?? Date.now)()));
    return c.json(listTokensFor(live, c.get('user'), accessNow()));
  });

  // --- SCIM (docs/scim.md): what an admin sees about it. The token routes above make and revoke its tokens ---
  app.get('/api/scim', (c) => {
    const origin = config.server.publicUrl?.replace(/\/+$/, '') ?? new URL(c.req.url).origin;
    return c.json(scimStateFor(live, c.get('user'), accessNow(), `${origin}/scim/v2`));
  });

  // --- the public read API, version 1 (docs/api.md). The table in ./api-v1.ts is the one description of it ---
  app.get('/api/openapi.json', (c) => {
    if (!isAdmin(live.file, c.get('user'))) return c.json<ErrorResponse>({ error: 'not_admin' }, 403);
    return c.body(openApiJson(), 200, { 'content-type': 'application/json; charset=utf-8' });
  });
  /** Asks this app's own router for what the app already reads, as the person or token that asked. */
  const readThrough = async (c: Context<Env>, path: string, query: URLSearchParams) => {
    const url = new URL(c.req.url);
    url.pathname = path;
    url.search = query.toString();
    const headers = new Headers({ accept: 'application/json' });
    const host = c.req.header('host');
    if (host) headers.set('host', host);
    const res = await app.fetch(new Request(url, { method: 'GET', headers }), {
      ...(c.env ?? {}),
      internal: { user: c.get('user') },
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // Not JSON: said as unavailable below.
    }
    return { status: res.status, body };
  };
  for (const route of V1_ROUTES) {
    app.get(route.path, async (c) => {
      const key = route.path.includes(':key') ? (c.req.param('key') ?? '') : '';
      if (route.path.includes(':key') && !V1_KEY.test(key)) {
        throw new V1Error(404, 'not_found', 'There is nothing at that address.');
      }
      if (
        route.adminSession === true &&
        c.get('principal') === undefined &&
        !isAdmin(live.file, c.get('user'))
      ) {
        throw new V1Error(403, 'admin_required', 'Only an admin may read this.');
      }
      const page = { limit: c.req.query('limit'), cursor: c.req.query('cursor') };
      if (!route.paged && (page.limit !== undefined || page.cursor !== undefined)) {
        throw new V1Error(400, 'not_paged', 'This route is not paged.');
      }
      if (route.id === 'getMe') {
        const principal = c.get('principal');
        return c.json({
          data: principal
            ? {
                kind: 'token',
                id: principal.id,
                label: principal.label,
                scopes: [...principal.scopes],
                expiresAt: principal.expiresAt,
              }
            : {
                kind: 'person',
                id: c.get('user').id,
                label: c.get('user').name,
                scopes: [],
                expiresAt: null,
              },
        });
      }
      if (route.id === 'getFeature') {
        const feature = await c.get('deps').tracker.getFeature(key);
        if (!feature) throw new V1Error(404, 'feature_not_found', 'There is no feature with that key.');
        return c.json({ data: feature });
      }
      if (route.id === 'listAudit') {
        const entries = live.store ? live.store.audit.list(MAX_AUDIT_LISTED) : [];
        return c.json(paginate(entries, page));
      }
      if (!route.from) throw new V1Error(404, 'not_found', 'There is nothing at that address.');
      const inner = new URLSearchParams();
      for (const one of route.query) {
        const given = one.name === 'feature' ? undefined : c.req.query(one.name);
        if (given !== undefined && given.length <= 200) inner.set(one.name, given);
      }
      const answer = await readThrough(c, route.from.replace(':key', encodeURIComponent(key)), inner);
      if (answer.status !== 200) throw v1ErrorOf(answer.status, answer.body);
      return c.json(
        transformV1(route, (answer.body ?? {}) as Record<string, unknown>, {
          ...page,
          feature: c.req.query('feature'),
        }),
      );
    });
  }
  // Anything else under /api/v1/ is not there: said in the v1 error shape, not the app's.
  app.all(`${API_V1_PREFIX}/*`, (c) =>
    c.json(new V1Error(404, 'not_found', 'There is nothing at that address.').body, 404),
  );

  // --- moving work, as the person who asks, with their own account in the tracker: see ./moves.ts ---

  const moves = new Moves(live, { ...options.moves, logError });
  const github = new GithubConnections(live, {
    logError,
    ...(options.moves?.now ? { now: options.moves.now } : {}),
  });
  const prActions = new PrActions(live, github, {
    logError,
    ...(options.moves?.now ? { now: options.moves.now } : {}),
  });
  // On every route that writes as a person, and only where there are such routes at all: with
  // moves off they are simply not there, as before.
  const personWrite: MiddlewareHandler<Env> = async (c, next) => {
    if (c.req.method !== 'GET' && moves.enabled && fromAnotherSite(c)) {
      return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
    }
    await next();
  };
  app.use('/api/connection', personWrite);
  app.use('/api/connection/*', personWrite);
  app.use('/api/issues/*', personWrite);
  app.use('/api/slices/:key/claim', personWrite);
  app.use('/api/features', personWrite);
  app.use('/api/features/:key/slices', personWrite);
  app.use('/api/features/:key/slices/order', personWrite);
  app.use('/api/slices/:key', personWrite);
  // A person's own connection. Every signed-in person has these four, and each acts only on the
  // row of whoever is asking: nothing in the address or the body names a person.
  app.get('/api/connection', (c) =>
    c.json<ConnectionResponse>(moves.connection(c.get('deps'), c.get('user'))),
  );
  app.put('/api/connection', async (c) => {
    if (!moves.enabled) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    const sent = await jsonBody(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json<ConnectionResponse>(await moves.connect(c.get('deps'), c.get('user'), sent.body));
  });
  app.post('/api/connection/test', async (c) => {
    if (!moves.enabled) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    const sent = await jsonBody(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json<ConnectionResponse>(await moves.test(c.get('deps'), c.get('user'), sent.body));
  });
  // Connecting with Atlassian's own sign-in. Start is a write like the rest; the callback is the one
  // route reached by the browser's own navigation, and `state` stands in for the cross-site rule.
  app.post('/api/connection/oauth/start', async (c) => {
    if (!moves.enabled) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    const sent = await jsonBody(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json(moves.oauthStart(c.get('deps'), c.get('user'), sent.body));
  });
  app.get('/api/connection/oauth/callback', async (c) => {
    if (!moves.enabled) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    try {
      await moves.oauthCallback(c.get('deps'), c.get('user'), {
        code: c.req.query('code'),
        state: c.req.query('state'),
      });
      return c.redirect('/connections#connection', 302);
    } catch (error) {
      // Back to the page with a word from our own fixed list, never anything Atlassian sent.
      if (error instanceof MovesRequestError) {
        const word = typeof error.body.error === 'string' ? error.body.error : 'oauth_refused';
        return c.redirect(`/connections?oauth_error=${encodeURIComponent(word)}#connection`, 302);
      }
      throw error;
    }
  });
  // The person's own GitHub sign-in. Like Atlassian's: the callback is the one route reached by the
  // browser's own navigation, and `state` stands in for the cross-site rule. Nothing here writes to GitHub.
  app.get('/api/connection/github', (c) =>
    c.json<GithubConnectionResponse>(github.connection(c.get('deps'), c.get('user'))),
  );
  app.post('/api/connection/github/start', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    if (!z.strictObject({}).safeParse(sent.body).success)
      return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
    return c.json(github.start(c.get('deps'), c.get('user')));
  });
  app.get('/api/connection/github/callback', async (c) => {
    try {
      await github.callback(c.get('deps'), c.get('user'), {
        code: c.req.query('code'),
        state: c.req.query('state'),
      });
      return c.redirect('/connections#github', 302);
    } catch (error) {
      // Back to the page with a word from our own fixed list, never anything GitHub sent.
      if (error instanceof GithubRequestError) {
        return c.redirect(`/connections?github_error=${encodeURIComponent(error.body.error)}#github`, 302);
      }
      throw error;
    }
  });
  app.post('/api/connection/github/test', async (c) => {
    const sent = await jsonBody(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json<GithubConnectionResponse>(await github.test(c.get('deps'), c.get('user')));
  });
  app.delete('/api/connection/github', async (c) => {
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json<GithubConnectionResponse>(github.disconnect(c.get('deps'), c.get('user')));
  });
  app.delete('/api/connection', async (c) => {
    if (!moves.enabled) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    const sent = await settingsWrite(c);
    if (sent.status !== 200) return c.json<ErrorResponse>(refused(sent.status), sent.status);
    return c.json<ConnectionResponse>(moves.disconnect(c.get('deps'), c.get('user')));
  });

  // The three moves, each for the one issue the address names. Part of the boards: with that
  // module off, or with tracker.moves absent, they are not there at all. Each is a POST of JSON
  // sent as JSON, which a page on another site cannot make a browser send.
  app.all('/api/slices/:key/claim', async (c, next) => {
    if (!config.modules.boardSummary || !moves.enabled)
      return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    await next();
  });
  app.all('/api/issues/*', async (c, next) => {
    if (!config.modules.boardSummary || !moves.enabled)
      return c.json<ErrorResponse>({ error: 'not_found' }, 404);
    await next();
  });
  const moveRoute = (
    path: string,
    run: (deps: Deps, user: User, key: string, body: unknown) => Promise<MoveSaid>,
  ) =>
    app.post(path, async (c) => {
      const sent = await jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      if (sent.status !== 200) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      return c.json<MoveSaid>(await run(c.get('deps'), c.get('user'), c.req.param('key') ?? '', sent.body));
    });
  moveRoute('/api/issues/:key/move', (deps, user, key, body) => moves.move(deps, user, key, body));
  moveRoute('/api/slices/:key/claim', (deps, user, key, body) => moves.claim(deps, user, key, body));
  moveRoute('/api/issues/:key/rank', (deps, user, key, body) => moves.rank(deps, user, key, body));
  moveRoute('/api/issues/:key/priority', (deps, user, key, body) => moves.setPriority(deps, user, key, body));
  // The priorities Jira allows this person to give this defect: a read, made as the person.
  app.get('/api/issues/:key/priorities', async (c) =>
    c.json<PrioritiesResponse>(await moves.priorities(c.get('deps'), c.get('user'), c.req.param('key'))),
  );

  // --- making a feature, and making, editing and deleting slices, as the person who asks: see
  // ./authoring.ts. Not there at all (404) unless tracker.authoring.enabled is set. Each is JSON
  // sent as JSON, and made with the person's own account in the tracker, never a shared one. ---
  const authoring = new Authoring(moves, { ...(options.moves?.now ? { now: options.moves.now } : {}) });
  const authoringRoute = (
    method: 'post' | 'patch' | 'delete',
    path: string,
    run: (deps: Deps, user: User, key: string, body: unknown) => Promise<AuthoredResponse>,
  ) =>
    app[method](path, async (c) => {
      if (!c.get('deps').trackerAuthoring) return c.json<ErrorResponse>({ error: 'not_found' }, 404);
      const sent = await jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      if (sent.status !== 200) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      return c.json<AuthoredResponse>(
        await run(c.get('deps'), c.get('user'), c.req.param('key') ?? '', sent.body),
      );
    });
  authoringRoute('post', '/api/features', (deps, user, _key, body) =>
    authoring.createFeature(deps, user, body),
  );
  authoringRoute('post', '/api/features/:key/slices', (deps, user, key, body) =>
    authoring.createSlice(deps, user, key, body),
  );
  authoringRoute('post', '/api/features/:key/slices/order', (deps, user, key, body) =>
    authoring.orderSlice(deps, user, key, body),
  );
  authoringRoute('patch', '/api/slices/:key', (deps, user, key, body) =>
    authoring.updateSlice(deps, user, key, body),
  );
  authoringRoute('delete', '/api/slices/:key', (deps, user, key, body) =>
    authoring.deleteSlice(deps, user, key, body),
  );

  // --- proof and release: see ./release-routes.ts. Not there at all unless modules.release is on ---
  registerReleaseRoutes(app, config.modules.release === true, {
    jsonBody,
    fromAnotherSite,
    pack: options.releasePack,
    reporting,
    gateNote: (deps, user, sliceKey, line) => moves.gateNote(deps, user, sliceKey, line),
  });

  // --- slicing: the slice card, and a feature's rough count and fund notes. See ./slicing.ts ---
  registerSlicingRoutes(app, { reporting, jsonBody, fromAnotherSite });

  // --- flow measures and the five-part report: see ./reporting.ts. Read-only, and not there at
  // all unless modules.reporting is on ---
  if (reporting) {
    // Building a report costs the tracker readings, so a page of another site cannot have one
    // built for whoever is signed in: the same check the routes that write are held to.
    app.use('/api/reporting/*', async (c, next) => {
      if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      await next();
    });
    app.get('/api/reporting/flow', async (c) =>
      c.json<FlowResponse>(await reporting.flow(c.get('deps'), chooseTeam(config, c.req.query('team')))),
    );
    // Where the days in progress went, by slice, feature and kind of work: advice only, never per person.
    app.get('/api/reporting/capitalisation', async (c) =>
      c.json<CapitalisationResponse>(
        await reporting.capitalisation(c.get('deps'), chooseTeam(config, c.req.query('team'))),
      ),
    );
    // The rituals' views (the fortnight, the slices passed over): made from the history the measures read.
    app.get('/api/reporting/rituals', async (c) =>
      c.json<RitualsResponse>(
        await reporting.rituals(c.get('deps'), chooseTeam(config, c.req.query('team'))),
      ),
    );
    // The six-week checkpoint: six whole weeks from a day beside the six before. Report only, never per person.
    app.get('/api/reporting/checkpoint', async (c) =>
      c.json<CheckpointResponse>(
        await reporting.checkpoint(
          c.get('deps'),
          chooseTeam(config, c.req.query('team')),
          c.req.query('since'),
        ),
      ),
    );
    // Gate comments by week and by gate, for one team: counted from the slices' gate logs, never by person.
    app.get('/api/reporting/gates', async (c) =>
      c.json<GateCommentsResponse>(
        await gateComments(c.get('deps'), chooseTeam(config, c.req.query('team')), {
          movesOn: movesOf(live.file) !== null,
        }),
      ),
    );
    // Why work was reopened or sent back, counted by cause for one team: never by person.
    app.get('/api/reporting/rework-causes', async (c) =>
      c.json<ReworkCausesResponse>(
        await reworkCauses(c.get('deps'), chooseTeam(config, c.req.query('team'))),
      ),
    );
    app.get('/api/reporting/report', async (c) =>
      c.json<ReportResponse>(
        await reporting.report(
          c.get('deps'),
          chooseTeam(config, c.req.query('team')),
          c.req.query('since'),
          c.get('user').id,
        ),
      ),
    );
  }

  // --- Operate: what changed recently. See ./changes.ts. Read-only, and not there at all unless
  // modules.operate is on ---
  if (config.modules.operate === true) {
    // It costs the tracker and source control readings, so a page of another site cannot have
    // one made for whoever is signed in.
    app.use('/api/changes', async (c, next) => {
      if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      await next();
    });
    app.get('/api/changes', async (c) => {
      const window = ChangeWindowSchema.safeParse(c.req.query('window') ?? '24h');
      if (!window.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      // Refresh on the page: what the tracker holds is forgotten, and read again. At most once a
      // minute for one person: sooner, the answer is from what is held, and says so.
      const asked = c.req.query('fresh') === '1';
      const deps = c.get('deps');
      // And at most MAX_FRESH_A_MINUTE times a minute for everyone together.
      const allowed = asked ? freshAsks.allow(c.get('user').id, deps.clock.now().getTime()) : null;
      // The same Refresh: what is held of the builds is forgotten with it.
      if (allowed === true) builds.forget();
      return c.json<ChangesResponse>(
        await buildChanges(deps, chooseTeam(config, c.req.query('team')), window.data, {
          fresh: allowed === true,
          freshRefused: allowed === null || allowed === true ? null : allowed,
        }),
      );
    });
  }

  // --- Operate: incidents and what each left behind. See ./incidents.ts. Only with
  // modules.operate on. Reading costs the tracker, and recording writes to it, so neither is
  // made for a page of another site ---
  if (config.modules.operate === true) {
    app.use('/api/incidents/*', async (c, next) => {
      if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      await next();
    });
    app.get('/api/incidents/:key', async (c) =>
      c.json<IncidentPage>(await incidentPage(c.get('deps'), c.req.param('key'))),
    );
    // The incident page's own route for a move: for an incident and nothing else. It is the same
    // move, by the same flow. The route says nothing of what the item is to anything that
    // decides a gate: that is read again there, and an item that cannot be read here is passed
    // on, to be asked every gate that could apply. Only with moves on.
    app.post('/api/incidents/:key/move', async (c) => {
      if (!config.modules.boardSummary || !moves.enabled) {
        return c.json<ErrorResponse>({ error: 'not_found' }, 404);
      }
      const sent = await jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      if (sent.status !== 200) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      const deps = c.get('deps');
      const key = c.req.param('key');
      // One read of the item, inside the person's bound on readings for gates: see `moveIncident`.
      const said = await moves.moveIncident(deps, c.get('user'), key, sent.body);
      if (said === null) return c.json<ErrorResponse>({ error: 'incident_not_found' }, 404);
      return c.json<MoveSaid>(said);
    });
    // The first ten minutes: the pack with no model, and a model's hypotheses beside it when asked.
    // Nothing is kept by asking. A person's own words are kept only by their own explicit act.
    app.use('/api/diagnosis', async (c, next) => {
      if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      await next();
    });
    const diagnoses = new DraftGate();
    app.post('/api/diagnosis', async (c) => {
      const sent = await jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      const request = DiagnosisRequestSchema.safeParse(sent.status === 200 ? sent.body : undefined);
      if (!request.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      return c.json<DiagnosisResponse>(
        await diagnose(c.get('deps'), request.data, { gate: diagnoses, logError, signal: c.req.raw.signal }),
      );
    });
    app.post('/api/incidents/:key/first-diagnosis', async (c) => {
      const sent = await jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      const words = SaveFirstDiagnosisSchema.safeParse(sent.status === 200 ? sent.body : undefined);
      if (!words.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      return c.json(
        await saveFirstDiagnosis(c.get('deps'), c.get('user'), c.req.param('key'), words.data.text),
      );
    });
    app.post('/api/incidents/:key/left-behind', async (c) => {
      const sent = await jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      const act = LeftBehindActSchema.safeParse(sent.status === 200 ? sent.body : undefined);
      if (!act.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      return c.json<IncidentPage>(
        await recordLeftBehind(c.get('deps'), c.get('user'), c.req.param('key'), act.data),
      );
    });
    // The toil list. See ./toil.ts. Reading costs the tracker and "happened again" writes to it.
    app.use('/api/toil', async (c, next) => {
      if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      await next();
    });
    app.use('/api/toil/*', async (c, next) => {
      if (fromAnotherSite(c)) return c.json<ErrorResponse>({ error: 'cross_site' }, 403);
      await next();
    });
    app.get('/api/toil', async (c) =>
      c.json<ToilPage>(await toilPage(c.get('deps'), chooseTeam(config, c.req.query('team')))),
    );
    app.post('/api/toil/:key/occurrences', async (c) => {
      const sent = await jsonBody(c);
      if (sent.status === 415) return c.json<ErrorResponse>({ error: 'json_needed' }, 415);
      const act = OccurrenceActSchema.safeParse(sent.status === 200 ? sent.body : undefined);
      if (!act.success) return c.json<ErrorResponse>({ error: 'bad_request' }, 400);
      return c.json<ToilPage>(
        await recordOccurrence(
          c.get('deps'),
          c.get('user'),
          c.req.param('key'),
          act.data,
          chooseTeam(config, c.req.query('team')),
        ),
      );
    });
  }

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

/** A person as the page is told of them: the role SCIM worked out stays on the server. */
function withoutScimRole(user: User): User {
  const { scimRole: _kept, ...visible } = user;
  return visible;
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
