import { randomUUID } from 'node:crypto';
import { type Deps, isAdmin, type Live } from '@rangefinder-dev/compose';
import {
  brief,
  type PlanDraftAvailability,
  type PlanDraftResponse,
  type Slice,
  type User,
} from '@rangefinder-dev/core';
import {
  buildDocumentCheckPrompt,
  buildSolutionDesignPrompt,
  checkPlan,
  type DocumentEdit,
  drawDiff,
  newMarker,
  proposalNote,
  readDocumentCheck,
  readSolutionDesign,
} from '@rangefinder-dev/plan';
import {
  type AgentRuntime,
  agentFailureOf,
  agentFailurePhrase,
  DocumentRefusedError,
  noopTelemetry,
  PortUnavailableError,
  type Telemetry,
} from '@rangefinder-dev/ports';
import {
  type JobRecord,
  type JobState,
  MAX_JOB_REASON_CHARS,
  MAX_JOB_RESULT_CHARS,
  type UsageRequest,
} from '@rangefinder-dev/store';
import { z } from 'zod';
import { resolveCheckout, standingGuidance } from './plan-draft.js';
import { PlanRequestError, readStoredPlan } from './plan-page.js';
import { readFeatureShape, ShapeRequestError } from './shape.js';

/**
 * Runs of a model or an agent that are started, left, and collected later (docs/design/agent-jobs.md).
 *
 * A job is a record in the store: what was asked (a kind and a subject, never a prompt), who asked,
 * where it stands, and, when it is done, what it found. This process runs it, at most so many at
 * once, and keeps nothing a run needs beyond the record. Nothing here moves a ticket, approves,
 * merges or edits a document: a job finds, and a person decides.
 */

export const JOB_KINDS = [
  'plan-model-pass',
  'plan-draft',
  'document-check',
  'solution-design-draft',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export const isJobKind = (value: unknown): value is JobKind =>
  typeof value === 'string' && (JOB_KINDS as readonly string[]).includes(value);

/** What is counted in the store for a person in a day, beside the model's own budget. */
export const JOBS_USAGE = 'agent-job';
/** Who the schedule is, for the daily counts. */
const SCHEDULE_WHO = 'schedule:document-check';

/** The process that runs jobs now. A job whose record names another process is not running. */
const PROCESS = randomUUID();

const STOPPED_BY_RESTART =
  'The server stopped or restarted while this job waited or ran, so it was stopped. It was not run again: start it again if it is still wanted.';

/** The system actor a scheduled check writes under. It is no person: the note says what it is. */
export const SCHEDULE_ACTOR: User = {
  id: 'rangefinder-scheduled-document-check',
  name: 'Rangefinder (scheduled document check)',
  email: 'scheduled-check@rangefinder.invalid',
};

export const StartJobSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('plan-model-pass'), slice: z.string().min(1).max(100) }),
  z.strictObject({ kind: z.literal('plan-draft'), slice: z.string().min(1).max(100) }),
  z.strictObject({ kind: z.literal('document-check'), document: z.string().min(1).max(80) }),
  z.strictObject({ kind: z.literal('solution-design-draft'), slice: z.string().min(1).max(100) }),
]);
export type StartJob = z.infer<typeof StartJobSchema>;

export type JobsErrorCode =
  | 'jobs_need_store'
  | 'jobs_paused'
  | 'job_not_possible'
  | 'job_already_active'
  | 'job_limit'
  | 'jobs_busy'
  | 'job_not_found'
  | 'not_admin'
  | 'job_not_stored'
  | 'slice_not_found';

export class JobsRequestError extends Error {
  constructor(
    readonly code: JobsErrorCode,
    readonly status: 400 | 403 | 404 | 409 | 429,
    /** One plain sentence a page can show. */
    readonly reason: string,
  ) {
    super(`${code}: ${reason}`);
    this.name = 'JobsRequestError';
  }
}

export interface ModelPassResult {
  kind: 'plan-model-pass';
  planHash: string;
  /** What the rules found, as a count: the page shows them itself, from the plan as it is now. */
  rulesFound: number;
  findings: Array<{ code: string; message: string; taskId?: string }>;
  notices: string[];
}
export interface DraftResult {
  kind: 'plan-draft';
  plan: string;
  draftedBy: string;
  repos: string[];
  tookMs: number;
  notices: string[];
}
export interface DocumentCheckResult {
  kind: 'document-check';
  name: string;
  /** What the document is called where it is kept. Text from outside: shown as text. */
  title: string;
  status: 'matches' | 'proposals' | 'record';
  edits: DocumentEdit[];
  /** Important things the code does that the document does not say: told, never proposed as an edit. */
  omissions: string[];
  /** For a record: that it is one, and whether a later decision replaced it. A record is not corrected. */
  note: string;
  /** Edits the model proposed that could not be held against the document, so were left out. */
  left: number;
  /** The changes, drawn from the document and the edits. */
  diff: string;
  /** Where the proposal was left as a note, or why it was not. */
  posted: { on: string } | { why: string };
}
/**
 * A first draft of a solution design from a model, for a person to read. Kept as text in the job's
 * record, never written to the tracker or to a document, and never linked: a person copies what
 * they want to where they keep their designs.
 */
export interface SolutionDesignResult {
  kind: 'solution-design-draft';
  design: string;
  /** What the model was given, in words: so a reader knows what the draft could and could not have seen. */
  basis: string[];
  notices: string[];
}
export type JobResult = ModelPassResult | DraftResult | DocumentCheckResult | SolutionDesignResult;

export interface JobView {
  id: string;
  kind: string;
  subject: string;
  state: JobState;
  /** Who asked, as they were named then; null for a job the schedule started. */
  requestedBy: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequested: boolean;
  /** One fixed sentence: why it failed or was cancelled. */
  reason: string | null;
  /** True when it is done and holds something to read. */
  hasResult: boolean;
}
export interface JobDetail extends JobView {
  result: JobResult | null;
}

/** How a plan is drafted here, which the page's own route knows and this runner is told. */
export interface JobDrafting {
  availability(deps: Deps, slice: Pick<Slice, 'key'>, user: User | null): Promise<PlanDraftAvailability>;
  draft(deps: Deps, sliceKey: string, actor: User, signal: AbortSignal): Promise<PlanDraftResponse>;
}

export interface AgentJobsOptions {
  now?: () => number;
  /** For tests: how often a running job is asked whether it was cancelled elsewhere. */
  pollMs?: number;
  /** For tests: how long a job may run, in place of agentJobs.timeoutSeconds. */
  timeoutMs?: number;
  /** Where a failure's fuller cause goes: the operator's log, never a page. */
  logError?: (error: unknown) => void;
  drafting?: JobDrafting | null;
  /** Counts what happens to jobs and times them (docs/telemetry.md). Left out: nothing is measured. */
  telemetry?: Telemetry;
}

type Outcome = { state: 'done'; result: JobResult } | { state: 'failed'; reason: string };
type StopWhy = 'cancel' | 'timeout' | 'shutdown';

const fail = (reason: string): Outcome => ({ state: 'failed', reason: brief(reason, MAX_JOB_REASON_CHARS) });

const DAY = 86_400_000;

/** A job's page for people: never the id of whoever asked, never a prompt. */
function viewOf(job: JobRecord): JobView {
  return {
    id: job.id,
    kind: job.kind,
    subject: job.subject,
    state: job.state,
    requestedBy: job.scheduled ? null : job.name,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    cancelRequested: job.cancelRequested,
    reason: job.reason,
    hasResult: job.state === 'done' && job.result !== null,
  };
}

/** A name for a note's marker: plain, short, and the same for the same document. */
const noteMarkerOf = (name: string): string =>
  `document-check-${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)}`;

/** An agent that carries a job's signal into each run, so cancelling stops the work and not only the wait. */
function withSignal(agent: AgentRuntime, signal: AbortSignal): AgentRuntime {
  const wrapped: AgentRuntime = { run: (request) => agent.run({ ...request, signal }) };
  const { explore } = agent;
  if (explore) {
    wrapped.explore = (request) => explore.call(agent, { ...request, signal });
  }
  return wrapped;
}

export class AgentJobs {
  readonly #live: Live;
  readonly #now: () => number;
  readonly #pollMs: number;
  readonly #timeoutMs: number | undefined;
  readonly #logError: (error: unknown) => void;
  readonly #telemetry: Telemetry;
  #drafting: JobDrafting | null;
  /** Waiting to run, oldest first. Lost with the process, like the jobs they name (see recover). */
  readonly #waiting: string[] = [];
  readonly #running = new Map<string, { stop: (why: StopWhy) => void }>();
  /** Who asked for a job, for the run only: the store keeps a name and a hash, and a run needs a person. */
  readonly #actors = new Map<string, User>();
  #watcher: ReturnType<typeof setInterval> | null = null;

  constructor(live: Live, options: AgentJobsOptions = {}) {
    this.#live = live;
    this.#now = options.now ?? Date.now;
    this.#pollMs = options.pollMs ?? 2000;
    this.#timeoutMs = options.timeoutMs;
    this.#logError = options.logError ?? (() => undefined);
    this.#telemetry = options.telemetry ?? noopTelemetry;
    this.#drafting = options.drafting ?? null;
    this.recover();
  }

  /** How plans are drafted here. Set by whoever knows: the app, once it has made its drafting. */
  useDrafting(drafting: JobDrafting | null): void {
    this.#drafting = drafting;
  }

  /** Whether jobs can be kept here at all: they need the store. */
  get available(): boolean {
    return this.#live.store !== null;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  /**
   * What a process that starts does about the jobs of the one before it. Whatever was waiting or
   * running then is marked failed, and is never run again by itself: a model or an agent that is
   * run twice is paid for twice, and may have done something the first time. Also lets go of what
   * is past its retention.
   */
  recover(): void {
    const store = this.#live.store;
    if (!store) return;
    try {
      store.jobs.failOrphans(PROCESS, STOPPED_BY_RESTART, this.#iso());
      this.#purge();
    } catch (error) {
      this.#logError(error);
    }
  }

  #purge(): void {
    const store = this.#live.store;
    if (!store) return;
    const { retentionDays } = this.#live.deps().config.agentJobs;
    store.jobs.purge(new Date(this.#now() - retentionDays * DAY).toISOString());
  }

  #config() {
    // The values in use: the file's, with what an admin changed in the app.
    const inUse = this.#live.deps().config.agentJobs;
    // The bounds on cost are the file's alone.
    const file = this.#live.file.agentJobs;
    return {
      maxConcurrent: inUse.maxConcurrent,
      paused: inUse.paused,
      maxActive: file.maxActive,
      timeoutSeconds: file.timeoutSeconds,
      limits: file.limits,
    };
  }

  #use(who: string): UsageRequest {
    const { limits } = this.#config();
    return {
      what: JOBS_USAGE,
      day: new Date(this.#now()).toISOString().slice(0, 10),
      who,
      perPerson: limits.perPersonPerDay,
      perDay: limits.perDay,
    };
  }

  /** How many more this person may start today, or null when it cannot be told. */
  leftToday(user: Pick<User, 'id'>): number | null {
    const store = this.#live.store;
    if (!store) return null;
    try {
      const use = this.#use(user.id);
      const { person, all } = store.usage.count(use);
      return Math.max(0, Math.min(use.perPerson - person, use.perDay - all));
    } catch {
      return null;
    }
  }

  // --- starting ---

  /**
   * Checks that what is asked can be done, takes one from the day's count, makes the record and
   * queues it. Answers at once: the work is done later, by this process, and collected by id.
   * `actor` is null for the schedule.
   */
  async start(request: StartJob, actor: User | null): Promise<JobView> {
    const store = this.#live.store;
    if (!store) {
      throw new JobsRequestError(
        'jobs_need_store',
        409,
        'Jobs are kept in the store, and none is set up here (store in the config file).',
      );
    }
    const config = this.#config();
    if (config.paused) {
      throw new JobsRequestError(
        'jobs_paused',
        409,
        'New jobs are paused here: an admin switched them off (agentJobs.paused on the Settings page).',
      );
    }
    if (request.kind === 'document-check' && actor !== null && !isAdmin(this.#live.file, actor)) {
      throw new JobsRequestError('not_admin', 403, 'Only an admin can run the document check.');
    }
    const subject = request.kind === 'document-check' ? request.document : request.slice;
    await this.#preflight(request, actor);
    this.#purge();
    const already = store.jobs
      .list({ kind: request.kind, subject, limit: 200 })
      .some((job) => job.state === 'queued' || job.state === 'running');
    if (already) {
      throw new JobsRequestError(
        'job_already_active',
        409,
        'The same job is waiting or running already. Collect its result, or cancel it first.',
      );
    }
    const use = this.#use(actor?.id ?? SCHEDULE_WHO);
    const taken = store.usage.take(use);
    if (!taken.ok) {
      throw new JobsRequestError(
        'job_limit',
        429,
        taken.limit === 'person'
          ? `You have started ${use.perPerson} jobs today, which is as many as one person may here in a day (agentJobs.limits.perPersonPerDay). The count starts again at 00:00 UTC.`
          : `${use.perDay} jobs have been started here today, which is as many as may be in a day (agentJobs.limits.perDay). The count starts again at 00:00 UTC.`,
      );
    }
    let job: JobRecord | null;
    try {
      job = store.jobs.create(
        {
          kind: request.kind,
          subject,
          who: actor?.id ?? null,
          name: actor?.name ?? '',
        },
        config.maxActive,
        this.#iso(),
      );
    } catch (error) {
      store.usage.giveBack(use);
      throw error;
    }
    if (job === null) {
      store.usage.giveBack(use);
      throw new JobsRequestError(
        'jobs_busy',
        429,
        `${config.maxActive} jobs are waiting or running already, which is as many as may be (agentJobs.maxActive). Try again when one has finished.`,
      );
    }
    if (actor) this.#actors.set(job.id, actor);
    this.#waiting.push(job.id);
    this.#pump();
    return viewOf(store.jobs.get(job.id) ?? job);
  }

  /** What can be told before anything is queued, so that a job that cannot run is refused now and not failed later. */
  async #preflight(request: StartJob, actor: User | null): Promise<void> {
    const deps = this.#live.deps();
    if (request.kind === 'document-check') {
      if (!this.#documentOf(deps, request.document)) {
        throw new JobsRequestError(
          'job_not_possible',
          409,
          'No document of that name is set up for the check (agentJobs.documentCheck in the config file).',
        );
      }
      return;
    }
    if (request.kind === 'solution-design-draft') {
      if (!deps.config.modules.specify) {
        throw new JobsRequestError('job_not_possible', 409, 'The Specify module is switched off here.');
      }
      if (!deps.agent) {
        throw new JobsRequestError(
          'job_not_possible',
          409,
          'No model is configured here, so a solution design cannot be drafted.',
        );
      }
      if (!(await deps.tracker.getSlice(request.slice))) {
        throw new JobsRequestError('slice_not_found', 404, 'That slice was not found.');
      }
      return;
    }
    if (!deps.config.modules.plan) {
      throw new JobsRequestError('job_not_possible', 409, 'The plan module is switched off here.');
    }
    const slice = await deps.tracker.getSlice(request.slice);
    if (!slice) throw new JobsRequestError('slice_not_found', 404, 'That slice was not found.');
    if (request.kind === 'plan-model-pass') {
      if (!deps.agent) {
        throw new JobsRequestError(
          'job_not_possible',
          409,
          'No model is configured here, so the model pass cannot run.',
        );
      }
      const { stored } = await readStoredPlan(deps, slice);
      if (!stored) {
        throw new JobsRequestError(
          'job_not_possible',
          409,
          'No plan is kept on this slice yet. Keep one first.',
        );
      }
      return;
    }
    if (!this.#drafting) {
      throw new JobsRequestError('job_not_possible', 409, 'Drafting a plan is not set up here.');
    }
    const available = await this.#drafting.availability(deps, slice, actor);
    if (!available.available) {
      throw new JobsRequestError(
        'job_not_possible',
        409,
        available.reason ?? 'A plan cannot be drafted for this slice now.',
      );
    }
  }

  #documentOf(deps: Deps, name: string) {
    return deps.config.agentJobs.documentCheck?.documents.find((document) => document.name === name) ?? null;
  }

  // --- running ---

  /** Starts as many waiting jobs as there is room for. Never throws: a job's failure is its own. */
  #pump(): void {
    const store = this.#live.store;
    if (!store) return;
    const { maxConcurrent } = this.#config();
    while (this.#running.size < maxConcurrent) {
      const id = this.#waiting.shift();
      if (id === undefined) break;
      let job: JobRecord | null = null;
      try {
        // Not started when it was cancelled while it waited.
        if (store.jobs.start(id, PROCESS, this.#iso())) job = store.jobs.get(id);
      } catch (error) {
        this.#logError(error);
      }
      if (job === null) {
        this.#actors.delete(id);
        continue;
      }
      void this.#run(job);
    }
    this.#telemetry.gauge('rangefinder.agent.jobs.queue_depth', this.#waiting.length);
  }

  async #run(job: JobRecord): Promise<void> {
    const store = this.#live.store;
    if (!store) return;
    const controller = new AbortController();
    let why: StopWhy | null = null;
    const stop = (reason: StopWhy) => {
      why ??= reason;
      controller.abort();
    };
    const timer = setTimeout(() => stop('timeout'), this.#timeoutMs ?? this.#config().timeoutSeconds * 1000);
    timer.unref();
    this.#running.set(job.id, { stop });
    this.#watch();
    const telemetry = this.#telemetry;
    const kind = job.kind === 'document-check' ? 'document-check' : 'other';
    telemetry.count('rangefinder.agent.jobs', 1, {
      'rangefinder.job.kind': kind,
      'rangefinder.job.event': 'started',
    });
    const span = telemetry.startSpan('rangefinder.job.run', { 'rangefinder.job.kind': kind });
    let outcome: Outcome;
    try {
      outcome = await telemetry.within(span, () => this.#execute(job, controller.signal));
    } catch (error) {
      outcome = this.#failure(error);
    }
    const ended: 'finished' | 'failed' | 'cancelled' =
      why === 'cancel'
        ? 'cancelled'
        : why === 'timeout' || outcome.state === 'failed'
          ? 'failed'
          : 'finished';
    telemetry.count('rangefinder.agent.jobs', 1, {
      'rangefinder.job.kind': kind,
      'rangefinder.job.event': ended,
    });
    span.setAttribute(
      'rangefinder.outcome',
      ended === 'finished' ? 'ok' : ended === 'cancelled' ? 'cancelled' : 'error',
    );
    span.setStatus(ended === 'failed' ? 'error' : 'ok');
    span.end();
    clearTimeout(timer);
    this.#running.delete(job.id);
    this.#actors.delete(job.id);
    try {
      const at = this.#iso();
      if (why === 'cancel') {
        store.jobs.finish(
          job.id,
          { state: 'cancelled', reason: 'Cancelled. Nothing it found was kept.' },
          at,
        );
      } else if (why === 'timeout') {
        store.jobs.finish(
          job.id,
          {
            state: 'failed',
            reason:
              'It did not finish within the time a job may take (agentJobs.timeoutSeconds), so it was stopped.',
          },
          at,
        );
      } else if (outcome.state === 'done') {
        const text = JSON.stringify(outcome.result);
        if (text.length > MAX_JOB_RESULT_CHARS) {
          store.jobs.finish(
            job.id,
            { state: 'failed', reason: 'What it found is longer than a job keeps.' },
            at,
          );
        } else {
          store.jobs.finish(job.id, { state: 'done', result: text }, at);
        }
      } else {
        store.jobs.finish(job.id, { state: 'failed', reason: outcome.reason }, at);
      }
    } catch (error) {
      // The store could not be written: the job stays as it was, and the next start fails it.
      this.#logError(error);
    }
    if (this.#running.size === 0 && this.#watcher) {
      clearInterval(this.#watcher);
      this.#watcher = null;
    }
    this.#pump();
  }

  /** While anything runs, asks now and then whether another process (the command line) cancelled it. */
  #watch(): void {
    if (this.#watcher) return;
    this.#watcher = setInterval(() => {
      const store = this.#live.store;
      if (!store) return;
      for (const [id, run] of this.#running) {
        try {
          if (store.jobs.cancelRequested(id)) run.stop('cancel');
        } catch (error) {
          this.#logError(error);
        }
      }
    }, this.#pollMs);
    this.#watcher.unref();
  }

  /** What an error that was not expected becomes: fixed words for the page, the cause for the log. */
  #failure(error: unknown): Outcome {
    if (error instanceof PlanRequestError) {
      return fail(error.reason ?? `It could not be done (${error.code}).`);
    }
    if (error instanceof PortUnavailableError && error.port === 'agent') {
      if (agentFailureOf(error)?.code !== 'cancelled') this.#logError(error);
      return fail(`The agent did not answer: ${agentFailurePhrase(error)}.`);
    }
    if (error instanceof PortUnavailableError) {
      this.#logError(error);
      return fail(`${error.port} could not be reached just now, so the job did not finish.`);
    }
    this.#logError(error);
    return fail('It failed in a way that is not described here. The server log has the cause.');
  }

  async #execute(job: JobRecord, signal: AbortSignal): Promise<Outcome> {
    const deps = this.#live.deps();
    switch (job.kind) {
      case 'plan-model-pass':
        return this.#modelPass(deps, job, signal);
      case 'plan-draft':
        return this.#draft(deps, job, signal);
      case 'document-check':
        return this.#documentCheck(deps, job, signal);
      case 'solution-design-draft':
        return this.#solutionDesign(deps, job, signal);
      default:
        return fail('This version does not know that kind of job.');
    }
  }

  async #modelPass(deps: Deps, job: JobRecord, signal: AbortSignal): Promise<Outcome> {
    const slice = await deps.tracker.getSlice(job.subject);
    if (!slice) return fail('The slice was not found.');
    const { stored } = await readStoredPlan(deps, slice);
    if (!stored) return fail('No plan is kept on the slice.');
    if (!deps.agent) return fail('No model is configured here.');
    const guidance = await standingGuidance(deps, stored.plan);
    // Why a run that failed failed, in the adapter's fixed words and not the agent's own.
    let said: string | null = null;
    const agent: AgentRuntime = {
      run: async (request) => {
        try {
          return await withSignal(deps.agent as AgentRuntime, signal).run(request);
        } catch (error) {
          if (error instanceof PortUnavailableError && error.port === 'agent') {
            said = agentFailurePhrase(error);
            if (agentFailureOf(error)?.code !== 'cancelled') this.#logError(error);
          }
          throw error;
        }
      },
    };
    const report = await checkPlan({ slice, plan: stored.plan, guidance: guidance.files, agent });
    if (report.modelPass.status !== 'ran') {
      return fail(
        said !== null
          ? `The agent did not answer: ${said}.`
          : report.modelPass.status === 'skipped'
            ? report.modelPass.reason
            : report.modelPass.reason.startsWith('The agent could not be run')
              ? 'The agent could not be run.'
              : report.modelPass.reason,
      );
    }
    return {
      state: 'done',
      result: {
        kind: 'plan-model-pass',
        planHash: report.planHash,
        rulesFound: report.findings.filter((finding) => finding.source === 'rule').length,
        findings: report.findings
          .filter((finding) => finding.source === 'model')
          .map((finding) => ({
            code: finding.code,
            message: finding.message,
            ...(finding.taskId ? { taskId: finding.taskId } : {}),
          })),
        notices: guidance.notices,
      },
    };
  }

  async #draft(deps: Deps, job: JobRecord, signal: AbortSignal): Promise<Outcome> {
    const actor = this.#actors.get(job.id);
    if (!this.#drafting || !actor) return fail('Drafting a plan is not set up here.');
    const drafted = await this.#drafting.draft(deps, job.subject, actor, signal);
    return {
      state: 'done',
      result: {
        kind: 'plan-draft',
        plan: drafted.plan,
        draftedBy: drafted.draftedBy,
        repos: drafted.repos,
        tookMs: drafted.tookMs,
        notices: drafted.notices,
      },
    };
  }

  /**
   * Asks the model, once, for a draft solution design from what the tracker holds of the slice and
   * its feature. The draft is the result and is written nowhere else: not to the ticket, not to a
   * document. What the tracker holds goes in as fenced data, and the reply counts only if it carries
   * this run's marker.
   */
  async #solutionDesign(deps: Deps, job: JobRecord, signal: AbortSignal): Promise<Outcome> {
    const slice = await deps.tracker.getSlice(job.subject);
    if (!slice) return fail('The slice was not found.');
    if (!deps.agent) return fail('No model is configured here.');
    const notices: string[] = [];
    let feature: string | null = null;
    let records: string[] = [];
    if (slice.featureKey !== null) {
      try {
        const kept = await readFeatureShape(deps, slice.featureKey);
        feature = kept.feature.title;
        records = (kept.decisionRecords ?? []).map(
          (one) =>
            `${one.label ?? 'a decision record'} (${one.url})${one.decision ? `: ${one.decision}` : ''}`,
        );
      } catch (error) {
        if (!(error instanceof PortUnavailableError) && !(error instanceof ShapeRequestError)) throw error;
        notices.push("The slice's feature could not be read, so the draft was made without it.");
      }
    }
    const marker = newMarker();
    const answered = await withSignal(deps.agent, signal).run({
      prompt: buildSolutionDesignPrompt({
        slice: {
          key: slice.key,
          title: slice.title,
          intent: slice.intent,
          examples: slice.examples,
        },
        feature,
        decisionRecords: records,
        marker,
      }),
      signal,
    });
    const read = readSolutionDesign(answered.text, marker);
    if (read.status === 'unusable') return fail(read.reason);
    return {
      state: 'done',
      result: {
        kind: 'solution-design-draft',
        design: read.design,
        basis: [
          `The slice's title, intent and ${slice.examples.length} acceptance ${slice.examples.length === 1 ? 'example' : 'examples'}.`,
          feature ? `Its feature, ${brief(feature, 120)}.` : 'No feature: the slice has none.',
          `${records.length} decision ${records.length === 1 ? 'record' : 'records'} linked on the feature, by label and address only.`,
          'No code and no other document was read.',
        ],
        notices,
      },
    };
  }

  async #documentCheck(deps: Deps, job: JobRecord, signal: AbortSignal): Promise<Outcome> {
    const document = this.#documentOf(deps, job.subject);
    if (!document) return fail('That document is no longer set up for the check.');
    if (!deps.documents) return fail('Documents cannot be read here: `documents` is not set up.');
    const explore = deps.agent?.explore?.bind(deps.agent);
    const checkouts = deps.config.plan.draft?.checkouts;
    if (!deps.agent || !explore || !checkouts) {
      return fail(
        'The check needs an agent that can read repos read-only, and the repos checked out (plan.draft.checkouts).',
      );
    }
    let page: Awaited<ReturnType<NonNullable<Deps['documents']>['fetchPage']>>;
    try {
      page = await deps.documents.fetchPage(document.link);
    } catch (error) {
      if (error instanceof DocumentRefusedError) return fail(error.message);
      if (error instanceof PortUnavailableError) {
        this.#logError(error);
        return fail('The document could not be read just now.');
      }
      throw error;
    }
    const dirs: string[] = [];
    for (const name of document.repos) {
      const state = await resolveCheckout(checkouts[name] ?? '');
      if (!state.ok) {
        return fail(
          `The checkout configured for ${brief(name, 80)} is not a directory on this machine (plan.draft.checkouts).`,
        );
      }
      dirs.push(state.dir);
    }
    const marker = newMarker();
    const timeoutMs = Math.min(
      this.#config().timeoutSeconds,
      deps.config.plan.draft?.timeoutSeconds ?? this.#config().timeoutSeconds,
    );
    const answered = await explore({
      prompt: buildDocumentCheckPrompt({
        name: document.name,
        text: page.text,
        repos: document.repos,
        marker,
      }),
      dirs,
      timeoutMs: timeoutMs * 1000,
      signal,
    });
    const read = readDocumentCheck(answered.text, marker, page.text);
    if (read.status === 'unusable') return fail(read.reason);
    const base = { kind: 'document-check' as const, name: document.name, title: brief(page.title, 200) };
    if (read.status === 'record') {
      return {
        state: 'done',
        result: {
          ...base,
          status: 'record',
          edits: [],
          omissions: [],
          note: read.note,
          left: 0,
          diff: '',
          posted: { why: 'The document is a record, which is not corrected, so there is nothing to post.' },
        },
      };
    }
    if (read.status === 'matches') {
      return {
        state: 'done',
        result: {
          ...base,
          status: 'matches',
          edits: [],
          omissions: read.omissions,
          note: '',
          left: 0,
          diff: '',
          posted: { why: 'The document still matches the code, so there is nothing to post.' },
        },
      };
    }
    const diff = drawDiff(page.text, read.edits);
    const posted = await this.#post(deps, job, document, read.edits, diff, read.omissions);
    return {
      state: 'done',
      result: {
        ...base,
        status: 'proposals',
        edits: read.edits,
        omissions: read.omissions,
        note: '',
        left: read.left,
        diff,
        posted,
      },
    };
  }

  /**
   * Leaves the proposal as a note on the document's ticket: only for a run the schedule started,
   * only where an admin switched posting on, and only where the tracker may be written to. It is a
   * suggestion with the changes drawn, never an edit of the document, and it is the one thing here
   * that writes.
   */
  async #post(
    deps: Deps,
    job: JobRecord,
    document: { name: string; link: string; ticket?: string | undefined },
    edits: readonly DocumentEdit[],
    diff: string,
    omissions: readonly string[],
  ): Promise<{ on: string } | { why: string }> {
    if (!job.scheduled) return { why: 'It was run by hand, so it is shown here and not posted.' };
    if (!deps.config.agentJobs.documentCheck?.postProposals) {
      return { why: 'Posting is off (agentJobs.documentCheck.postProposals), so it is shown here only.' };
    }
    if (!document.ticket) return { why: 'The document names no ticket to post on.' };
    if (!deps.trackerWriter) {
      return { why: 'The tracker may not be written to here (tracker.writes), so it is shown here only.' };
    }
    try {
      const written = await deps.trackerWriter.upsertNote(document.ticket, {
        marker: noteMarkerOf(document.name),
        text: proposalNote({
          name: document.name,
          link: document.link,
          edits,
          diff,
          omissions,
          at: this.#iso().slice(0, 10),
        }),
        actor: SCHEDULE_ACTOR,
      });
      return written ? { on: document.ticket } : { why: 'The ticket was not found, so nothing was posted.' };
    } catch (error) {
      this.#logError(error);
      return { why: 'The note could not be written just now, so it is shown here only.' };
    }
  }

  // --- reading and cancelling ---

  #canSee(job: JobRecord, user: User): boolean {
    const store = this.#live.store;
    return isAdmin(this.#live.file, user) || (store?.jobs.owns(job.id, user.id) ?? false);
  }

  /** Every job, newest first. For an admin. */
  list(user: User, filter: { kind?: string; limit?: number } = {}): JobView[] {
    if (!isAdmin(this.#live.file, user)) {
      throw new JobsRequestError('not_admin', 403, 'Only an admin can see every job.');
    }
    const store = this.#live.store;
    if (!store) return [];
    this.#purge();
    return store.jobs
      .list({ ...(filter.kind ? { kind: filter.kind } : {}), limit: filter.limit ?? 100 })
      .map(viewOf);
  }

  /** The jobs about one slice that this person may see: their own, or all of them for an admin. */
  listFor(user: User, sliceKey: string): JobView[] {
    const store = this.#live.store;
    if (!store) return [];
    const admin = isAdmin(this.#live.file, user);
    this.#purge();
    return ['plan-model-pass', 'plan-draft', 'solution-design-draft'].flatMap((kind) =>
      store.jobs.list({ kind, subject: sliceKey, ...(admin ? {} : { who: user.id }), limit: 10 }).map(viewOf),
    );
  }

  /** One job, with what it found, for whoever asked for it and for an admin. */
  get(id: string, user: User): JobDetail {
    const store = this.#live.store;
    const job = store?.jobs.get(id) ?? null;
    // A job that is not yours is no more than one that is not there.
    if (!job || !this.#canSee(job, user)) {
      throw new JobsRequestError(
        'job_not_found',
        404,
        'That job was not found. It may have been removed after its retention.',
      );
    }
    let result: JobResult | null = null;
    if (job.state === 'done' && job.result !== null) {
      try {
        result = JSON.parse(job.result) as JobResult;
      } catch {
        throw new JobsRequestError('job_not_stored', 404, 'What this job found could not be read.');
      }
    }
    return { ...viewOf(job), result };
  }

  /**
   * Stops a job. One that waits is cancelled at once; one that runs is stopped, and what it found,
   * if anything, is not kept. Whoever asked for it may, and an admin may any.
   */
  cancel(id: string, user: User): JobView {
    const store = this.#live.store;
    const job = store?.jobs.get(id) ?? null;
    if (!store || !job || !this.#canSee(job, user)) {
      throw new JobsRequestError('job_not_found', 404, 'That job was not found.');
    }
    const done = store.jobs.cancel(id, `Cancelled by ${brief(user.name, 80)}.`, this.#iso());
    if (done === 'requested') this.#running.get(id)?.stop('cancel');
    if (done === 'cancelled') {
      this.#actors.delete(id);
      const at = this.#waiting.indexOf(id);
      if (at !== -1) this.#waiting.splice(at, 1);
    }
    return viewOf(store.jobs.get(id) ?? job);
  }
}
