import {
  exploreWithTools,
  type LoopTool,
  modelBaseUrl,
  pingModel,
  type ToolLoopLimits,
} from '@rangefinder-dev/adapter-agent-api';
import {
  CheckoutError,
  type CheckoutLease,
  type CheckoutSpec,
  Checkouts,
  type CheckoutsOptions,
  isRepoRef,
  parseRepoUrl,
  READ_TOOLS,
  type ReadLimits,
  RepoReader,
  repoAllowed,
  resolveOwnerRepo,
  ToolRefusal,
} from '@rangefinder-dev/checkouts';
import {
  type Deps,
  isAdmin,
  type Live,
  type PlanServerDraftConfig,
  type ServerDraftModel,
  serverDraftPatterns,
} from '@rangefinder-dev/compose';
import {
  brief,
  dataIdentifiersOf,
  type PlanDraftAvailability,
  type PlanDraftResponse,
  type Slice,
  type Task,
  type User,
} from '@rangefinder-dev/core';
import { buildContextPack, fence, newMarker, readGuidance } from '@rangefinder-dev/plan';
import { agentFailureOf, agentFailurePhrase, PortUnavailableError } from '@rangefinder-dev/ports';
import { isSecretName, type SecretPurpose, type UsageRequest } from '@rangefinder-dev/store';
import { recordGate } from './gate-log.js';
import { DraftGate, draftText, whysOf, withdrawn } from './plan-draft.js';
import { type PageDrafting, PlanRequestError } from './plan-page.js';
import { SettingsRequestError } from './settings.js';

/**
 * Drafting a plan on a shared server. The server keeps its own clones of the repos (never a path
 * from a request or a ticket), asks a model over its API, and offers it three read-only tools of
 * Rangefinder's own. No command-line agent is started and the model is given no shell.
 *
 * Where anything may be fetched from or sent to is the config file's to say (the allowed hosts and
 * the allowed repos). What admins choose in the app is checked against that when it is saved, when
 * it is read and, here, each time it is used.
 */

export interface ServerDraftOptions {
  /** How the model API is reached. Tests pass a stand-in; nothing else should. */
  fetch?: typeof fetch;
  /** For tests: a stand-in for git, local bare repos in place of the remote, a clock. */
  checkouts?: Partial<
    Pick<CheckoutsOptions, 'git' | 'fileRemotes' | 'refreshAfterMs' | 'gitTimeoutMs' | 'now' | 'env'>
  >;
  loopLimits?: Partial<ToolLoopLimits>;
  readLimits?: Partial<ReadLimits>;
  now?: () => number;
}

interface Resolved {
  /** The name tasks, the prompt and the model know the repo by. */
  name: string;
  spec: CheckoutSpec;
  /** host/owner/repo, for a page to show. */
  from: string;
}

type Code = ConstructorParameters<typeof PlanRequestError>[0];
interface NotReady {
  ok: false;
  code: Code;
  reason: string;
}
interface Ready {
  ok: true;
  model: ServerDraftModel;
  modelHost: string;
  label: string;
  repos: Resolved[];
  listedOnly: boolean;
  tasks: Task[];
  gitSecret: string | null;
}

export interface ModelTestResponse {
  ok: boolean;
  /** One fixed sentence. Never the API's own words. */
  message: string;
}
export interface ReposTestResponse {
  repos: { name: string; ok: boolean; message: string }[];
}

const listed = (names: readonly string[]): string => names.map((name) => brief(name, 80)).join(', ');
const modelLabel = (model: ServerDraftModel): string => brief(`${model.provider} ${model.model}`, 80);
const minutes = (ms: number): string => {
  const whole = Math.max(1, Math.round(ms / 60_000));
  return `${whole} minute${whole === 1 ? '' : 's'}`;
};

const TOOLS: readonly LoopTool[] = READ_TOOLS;

export class ServerDrafting implements PageDrafting {
  readonly #live: Live;
  readonly #options: ServerDraftOptions;
  readonly #checkouts: Checkouts;
  readonly #gate = new DraftGate();
  readonly #logError: (error: unknown) => void;
  readonly #now: () => number;
  #testing = false;

  private constructor(
    live: Live,
    file: PlanServerDraftConfig,
    options: ServerDraftOptions,
    logError: (error: unknown) => void,
  ) {
    this.#live = live;
    this.#options = options;
    this.#logError = logError;
    this.#now = options.now ?? Date.now;
    this.#checkouts = new Checkouts({
      dir: file.dir,
      allowed: serverDraftPatterns(file),
      maxRepos: file.maxRepos,
      maxRepoBytes: file.maxRepoBytes,
      ...options.checkouts,
    });
  }

  /** Drafting on the server, when the config file sets it up; null when it does not, and nothing changes. */
  static of(
    live: Live,
    options: ServerDraftOptions = {},
    logError: (error: unknown) => void = () => undefined,
  ): ServerDrafting | null {
    const file = live.file.plan.serverDraft;
    return file === undefined ? null : new ServerDrafting(live, file, options, logError);
  }

  /** The file's own part, which the app cannot change: every bound is read from here. */
  #file(): PlanServerDraftConfig {
    return this.#live.file.plan.serverDraft as PlanServerDraftConfig;
  }

  /**
   * A secret from the vault, by name, provided it is kept for this purpose. Only the vault: a name
   * is chosen in the app, and one that fell through to the environment could name any secret the
   * deployment holds. And only for the purpose: a secret set for something else (the tracker's
   * token, kept as "other") is not a model's key however it is named, and is never sent as one.
   */
  #secret(name: string, purpose: SecretPurpose): string | null {
    const store = this.#live.store;
    if (!store?.hasKey || !isSecretName(name)) return null;
    try {
      return store.vault.reveal(name, purpose);
    } catch {
      this.#logError(`The secret ${name} could not be read from the vault as a secret kept for ${purpose}.`);
      return null;
    }
  }

  /** Whether the vault lists a secret of that name kept for that purpose. Reveals nothing. */
  #hasSecret(name: string, purpose: SecretPurpose): boolean {
    const store = this.#live.store;
    if (!store || !isSecretName(name)) return false;
    try {
      return store.vault.list().some((secret) => secret.name === name && secret.purpose === purpose);
    } catch {
      return false;
    }
  }

  /**
   * What is counted for a person today. The person is the identity's id exactly as it was given:
   * with a sign-in proxy that is the assertion's `sub`, which the identity provider promises is
   * one person and never reused. It is not lower-cased, trimmed or matched to an email address:
   * two ids that differ at all are two people, as the provider says, and each has a count of their
   * own. (An identity provider that hands one person several subjects hands them several counts;
   * the limit for everyone together still holds.)
   */
  #use(actor: Pick<User, 'id'>): UsageRequest {
    const { limits } = this.#file();
    return {
      what: 'server-draft',
      day: new Date(this.#now()).toISOString().slice(0, 10),
      who: actor.id,
      perPerson: limits.perPersonPerDay,
      perDay: limits.perDay,
    };
  }

  /** Why no more may be drafted today, in fixed words that say when the count starts again. */
  #atLimit(which: 'person' | 'all'): string {
    const { limits } = this.#file();
    return which === 'person'
      ? `You have had ${limits.perPersonPerDay} plans drafted today, which is as many as one person may here in a day (plan.serverDraft.limits.perPersonPerDay). The count starts again at 00:00 UTC.`
      : `${limits.perDay} plans have been drafted here today, which is as many as may be in a day (plan.serverDraft.limits.perDay). The count starts again at 00:00 UTC.`;
  }

  /** How many more this person may have drafted today, or null when the counts cannot be read. */
  #leftToday(actor: Pick<User, 'id'> | null): number | null {
    const store = this.#live.store;
    if (!store || actor === null) return null;
    try {
      const use = this.#use(actor);
      const { person, all } = store.usage.count(use);
      return Math.max(0, Math.min(use.perPerson - person, use.perDay - all));
    } catch {
      return null;
    }
  }

  /** The repo a name stands for, provided the file allows it. Checked here, at use, whatever was checked before. */
  #resolve(name: string, settings: PlanServerDraftConfig): Resolved | null {
    const patterns = serverDraftPatterns(this.#file());
    if (Object.hasOwn(settings.repos, name)) {
      const row = settings.repos[name];
      const id = row ? parseRepoUrl(row.url) : null;
      if (!row || id === null || !repoAllowed(id, patterns)) return null;
      if (row.ref !== undefined && !isRepoRef(row.ref)) return null;
      return {
        name,
        spec: { id, ...(row.ref ? { ref: row.ref } : {}) },
        from: `${id.host}/${id.owner}/${id.repo}`,
      };
    }
    const id = resolveOwnerRepo(name, patterns);
    return id === null ? null : { name, spec: { id }, from: `${id.host}/${id.owner}/${id.repo}` };
  }

  /** Everything a draft needs, or the one reason it cannot be made. Runs nothing and reveals no secret. */
  async #ready(
    deps: Deps,
    slice: Pick<Slice, 'key'>,
    admin: boolean,
    actor: Pick<User, 'id'> | null,
  ): Promise<Ready | NotReady> {
    const no = (code: Code, reason: string): NotReady => ({ ok: false, code, reason });
    const who = admin ? 'Set it on the Settings page.' : 'Ask an admin to set it on the Settings page.';
    const file = this.#file();
    // The values in use: the file's, with what admins changed in the app. Never the request's.
    const settings = deps.config.plan.serverDraft;
    if (!settings || !this.#live.store) {
      return no('draft_not_configured', 'Drafting a plan on the server is not set up here.');
    }
    const { model } = settings;
    if (model === null) {
      return no('server_draft_model_not_set', `No model has been chosen to draft plans. ${who}`);
    }
    const address = modelBaseUrl(model.baseUrl, file.allowedModelHosts, model.provider);
    if (!address.ok) {
      return no(
        'server_draft_host_not_allowed',
        "The model's address is not at a host the config file allows (plan.serverDraft.allowedModelHosts).",
      );
    }
    if (!this.#hasSecret(model.keySecret, 'model-key')) {
      return no(
        'server_draft_secret_missing',
        `The secret ${model.keySecret} is not in the vault as a model's key (a secret set with the purpose "model-key"), so nothing was sent. ${who}`,
      );
    }
    if (settings.gitSecret !== null && !this.#hasSecret(settings.gitSecret, 'git-token')) {
      return no(
        'server_draft_secret_missing',
        `The secret ${settings.gitSecret} is not in the vault as a token for cloning (a secret set with the purpose "git-token"), so nothing was cloned. ${who}`,
      );
    }
    // Before anything is cloned: a person at their limit costs the server nothing more today.
    if (actor !== null && this.#live.store) {
      try {
        const use = this.#use(actor);
        const { person, all } = this.#live.store.usage.count(use);
        if (person >= use.perPerson) return no('server_draft_daily_limit', this.#atLimit('person'));
        if (all >= use.perDay) return no('server_draft_daily_limit', this.#atLimit('all'));
      } catch {
        // The counts are asked for again, and must answer, before a model is asked anything.
      }
    }
    const { tasks } = await deps.tracker.listTasks(slice.key);
    const named = [...new Set(tasks.flatMap((task) => (task.repo ? [task.repo] : [])))].sort();
    const listedOnly = named.length === 0;
    const names = listedOnly ? Object.keys(settings.repos).sort() : named;
    if (names.length === 0) {
      return no(
        'server_draft_no_repos',
        "None of this slice's tasks names a repo yet, and no repo is listed by hand on the Settings page, so there is nothing to read. Give a task its repo first.",
      );
    }
    if (names.length > file.maxRepos) {
      return no(
        'server_draft_limits_reached',
        `This slice names ${names.length} repos, and the server keeps at most ${file.maxRepos} (plan.serverDraft.maxRepos).`,
      );
    }
    const repos: Resolved[] = [];
    const refused: string[] = [];
    for (const name of names) {
      const found = this.#resolve(name, settings);
      if (found) repos.push(found);
      else refused.push(name);
    }
    if (refused.length > 0) {
      return no(
        'server_draft_repo_not_allowed',
        `The server may not clone ${listed(refused)}: ${refused.length === 1 ? 'it is' : 'they are'} not among the repos the config file allows (plan.serverDraft.allowedRepos), nor listed by hand on the Settings page with an address that is.`,
      );
    }
    return {
      ok: true,
      model,
      modelHost: address.host,
      label: modelLabel(model),
      repos,
      listedOnly,
      tasks,
      gitSecret: settings.gitSecret,
    };
  }

  /** Whether a plan can be drafted for this slice now, with what would be cloned and where contents would be sent. */
  async availability(
    deps: Deps,
    slice: Pick<Slice, 'key'>,
    user: User | null,
  ): Promise<PlanDraftAvailability> {
    const settings = deps.config.plan.serverDraft;
    const model = settings?.model ?? null;
    const label = model ? modelLabel(model) : null;
    const none = (reason: string): PlanDraftAvailability => ({
      available: false,
      agent: label,
      repos: [],
      allCheckouts: false,
      reason,
      readOnlyBy: null,
      server: { modelHost: null, listedOnly: false, leftToday: this.#leftToday(user), repos: [] },
    });
    let state: Ready | NotReady;
    try {
      state = await this.#ready(deps, slice, user !== null && isAdmin(this.#live.file, user), user);
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      return none(
        "A plan cannot be drafted just now: this slice's tasks could not be read from the tracker, so the repos to read are not known. Load the page again in a moment.",
      );
    }
    if (!state.ok) return none(state.reason);
    const repos = [];
    for (const repo of state.repos) {
      const at = await this.#checkouts.fetchedAt(repo.spec);
      repos.push({
        name: repo.name,
        from: repo.from,
        ref: repo.spec.ref ?? null,
        fetchedAt: at === null ? null : new Date(at).toISOString(),
      });
    }
    return {
      available: true,
      agent: state.label,
      repos: state.repos.map((repo) => repo.name),
      allCheckouts: false,
      reason: null,
      readOnlyBy: null,
      server: {
        modelHost: state.modelHost,
        listedOnly: state.listedOnly,
        leftToday: this.#leftToday(user),
        repos,
      },
    };
  }

  /** What went wrong with a clone, as a refusal in fixed words. git's own account goes to the log. */
  #cloneFailure(repo: Resolved, error: CheckoutError, gone: boolean): PlanRequestError {
    if (error.code === 'cancelled' && gone) return withdrawn();
    this.#logError(
      `plan.serverDraft: clone of ${repo.from} failed (${error.code})${error.detail ? `: ${error.detail}` : ''}`,
    );
    const name = brief(repo.name, 80);
    switch (error.code) {
      case 'too_big':
        return new PlanRequestError(
          'server_draft_repo_too_big',
          409,
          `${name} is larger than the server keeps a copy of (plan.serverDraft.maxRepoBytes), so it was not read.`,
        );
      case 'full':
        return new PlanRequestError(
          'server_draft_limits_reached',
          429,
          'The server holds as many copies of repos as it may, and all are being read by drafts now running. Try again when one has finished.',
        );
      case 'not_allowed':
        return new PlanRequestError(
          'server_draft_repo_not_allowed',
          409,
          `The server may not clone ${name}: it is not among the repos the config file allows.`,
        );
      case 'bad_token':
        return new PlanRequestError(
          'server_draft_secret_missing',
          409,
          'The secret that should hold the token for cloning does not hold one: a token is one line of plain characters.',
        );
      default:
        return new PlanRequestError(
          'server_draft_clone_failed',
          502,
          `The server could not get a copy of ${name}. Check that the repo exists, that the token for cloning may read it, and that git is installed where Rangefinder runs.`,
        );
    }
  }

  /**
   * Has the chosen model read the server's clones of the slice's repos, through the three tools,
   * and write a plan. What comes back is text for a person to challenge and change, exactly as a
   * draft made on a person's own machine is.
   */
  async draft(
    deps: Deps,
    sliceKey: string,
    actor: User,
    { signal }: { signal?: AbortSignal | undefined } = {},
  ): Promise<PlanDraftResponse> {
    const slice = await deps.tracker.getSlice(sliceKey);
    if (!slice) throw new PlanRequestError('slice_not_found', 404);
    const state = await this.#ready(deps, slice, isAdmin(this.#live.file, actor), actor);
    if (!state.ok) {
      throw new PlanRequestError(
        state.code,
        state.code === 'server_draft_daily_limit' ? 429 : 409,
        state.reason,
      );
    }
    // Revealed only now, for the draft that is about to use them, and kept in no field.
    const apiKey = this.#secret(state.model.keySecret, 'model-key');
    const token = state.gitSecret === null ? undefined : (this.#secret(state.gitSecret, 'git-token') ?? null);
    if (apiKey === null || token === null) {
      throw new PlanRequestError(
        'server_draft_secret_missing',
        409,
        'A secret this needs is not in the vault for the purpose it is named for, so nothing was sent.',
      );
    }
    if (signal?.aborted) throw withdrawn();

    const file = this.#file();
    this.#gate.enter(slice.key, actor.id);
    const started = this.#now();
    const deadline = started + file.timeoutSeconds * 1000;
    // One limit over the clones and the model together; also stopped when whoever asked has gone.
    const limit = AbortSignal.timeout(file.timeoutSeconds * 1000);
    const stop = signal ? AbortSignal.any([signal, limit]) : limit;
    const leases: CheckoutLease[] = [];
    const notices: string[] = [];
    let answer: string;
    try {
      const clones: { name: string; dir: string }[] = [];
      for (const repo of state.repos) {
        let lease: CheckoutLease;
        try {
          lease = await this.#checkouts.ensure(repo.spec, token, { signal: stop });
        } catch (error) {
          if (!(error instanceof CheckoutError)) throw error;
          throw this.#cloneFailure(repo, error, signal?.aborted === true);
        }
        leases.push(lease);
        clones.push({ name: repo.name, dir: lease.dir });
        if (lease.how === 'kept') {
          notices.push(
            `The server could not refresh its copy of ${brief(repo.name, 80)}, so the copy from ${minutes(this.#now() - lease.fetchedAt)} ago was read.`,
          );
        }
      }
      const [feature, guidance] = await Promise.all([
        slice.featureKey ? deps.tracker.getFeature(slice.featureKey).catch(() => null) : null,
        readGuidance(clones),
      ]);
      const marker = newMarker();
      // The repos are named as tasks name them. No path on this server is in the prompt.
      const prompt = buildContextPack({
        slice,
        feature,
        guidance: guidance.files,
        marker,
        tasks: state.tasks,
        repoTools: clones.map((clone) => clone.name),
        whys: await whysOf(deps, slice),
        dataIdentifiers: dataIdentifiersOf(deps.config.systems?.environmentMap),
      });
      const reader = new RepoReader({
        repos: new Map(clones.map((clone) => [clone.name, clone.dir])),
        ...(this.#options.readLimits ? { limits: this.#options.readLimits } : {}),
      });
      if (signal?.aborted) throw withdrawn();
      // Counted now, in the store, in one step with the check: the clones are had and the model
      // is about to be asked. A draft that fails before this point has cost nothing and counts
      // for nothing.
      const use = this.#use(actor);
      const store = this.#live.store;
      let taken: ReturnType<NonNullable<typeof store>['usage']['take']>;
      try {
        if (!store) throw new Error('no store');
        taken = store.usage.take(use);
      } catch {
        // Not counted is not drafted: a limit that cannot be kept is not waved through.
        throw new PlanRequestError(
          'server_draft_limits_reached',
          502,
          "Today's drafts could not be counted just now, so no draft was started. Try again in a moment.",
        );
      }
      if (!taken.ok) throw new PlanRequestError('server_draft_daily_limit', 429, this.#atLimit(taken.limit));
      // Whether a request has gone to the model: one that never did is taken off the count again.
      let asked = false;
      const reach = this.#options.fetch ?? fetch;
      const counted = ((...args: Parameters<typeof fetch>) => {
        asked = true;
        return reach(...args);
      }) as typeof fetch;
      const uncount = () => {
        if (asked) return;
        try {
          store?.usage.giveBack(use);
        } catch {
          // The count stays one too high: the safe way to be wrong.
        }
      };
      try {
        const result = await exploreWithTools({
          provider: state.model.provider,
          baseUrl: state.model.baseUrl,
          // Checked again inside, against the file's list: the key goes nowhere else.
          allowedHosts: file.allowedModelHosts,
          model: state.model.model,
          apiKey,
          prompt,
          tools: TOOLS,
          callTool: async (name, args) => {
            try {
              return { ok: true, text: await reader.call(name, args) };
            } catch (error) {
              if (error instanceof ToolRefusal) return { ok: false, message: error.message };
              throw error;
            }
          },
          fence: (label, text) => fence(label, text, marker),
          limits: { ...this.#options.loopLimits, timeoutMs: Math.max(1, deadline - this.#now()) },
          signal,
          fetch: counted,
        });
        answer = result.text;
      } catch (error) {
        uncount();
        if (!(error instanceof PortUnavailableError) || error.port !== 'agent') throw error;
        const code = agentFailureOf(error)?.code;
        if (signal?.aborted || code === 'cancelled') throw withdrawn();
        // The fuller account, with the key already removed, is the operator's; the page gets fixed words.
        this.#logError(error);
        if (code === 'limits') {
          throw new PlanRequestError(
            'server_draft_limits_reached',
            502,
            'The model was still reading when the limits on one draft were reached, so there is no draft. Try again; a slice with fewer repos or narrower tasks needs less reading.',
          );
        }
        throw new PlanRequestError(
          'server_draft_model_failed',
          502,
          `The model did not produce a draft: ${agentFailurePhrase(error)}.`,
        );
      }
      if (signal?.aborted) throw withdrawn();
    } finally {
      for (const lease of leases) lease.release();
      this.#gate.leave(slice.key);
    }

    const text = draftText(answer, slice);
    await recordGate(
      deps,
      slice.key,
      `Plan drafted by ${state.label} on the server, at the request of ${brief(actor.name, 80)}`,
      actor,
    );
    return {
      plan: text.plan,
      draftedBy: state.label,
      repos: state.repos.map((repo) => repo.name),
      tookMs: Math.max(0, Math.round(this.#now() - started)),
      notices: [...notices, ...text.notices],
    };
  }

  /** One test at a time: each spends money or bandwidth, and an admin pressing twice gains nothing. */
  async #oneTest<T>(user: User, work: () => Promise<T>): Promise<T> {
    if (!isAdmin(this.#live.file, user)) throw new SettingsRequestError(403, 'not_admin');
    if (!this.#live.store) throw new SettingsRequestError(409, 'no_store');
    if (this.#testing) throw new SettingsRequestError(409, 'test_running');
    this.#testing = true;
    try {
      return await work();
    } finally {
      this.#testing = false;
    }
  }

  /** Whether the saved model answers one small request. Admins only; the answer is a fixed sentence. */
  testModel(deps: Deps, user: User, signal?: AbortSignal): Promise<ModelTestResponse> {
    return this.#oneTest(user, async () => {
      const file = this.#file();
      const model = deps.config.plan.serverDraft?.model ?? null;
      if (model === null) return { ok: false, message: 'No model is saved yet. Save one first.' };
      if (!modelBaseUrl(model.baseUrl, file.allowedModelHosts, model.provider).ok) {
        return { ok: false, message: 'The address is not at a host the config file allows.' };
      }
      const apiKey = this.#secret(model.keySecret, 'model-key');
      if (apiKey === null)
        return { ok: false, message: `The secret ${model.keySecret} is not in the vault as a model's key.` };
      try {
        await pingModel({
          provider: model.provider,
          baseUrl: model.baseUrl,
          allowedHosts: file.allowedModelHosts,
          model: model.model,
          apiKey,
          signal,
          ...(this.#options.fetch ? { fetch: this.#options.fetch } : {}),
        });
        return { ok: true, message: 'The model answered.' };
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        this.#logError(error);
        return { ok: false, message: `The model did not answer: ${agentFailurePhrase(error)}.` };
      }
    });
  }

  /** Whether each repo listed by hand can be cloned or fetched now. Admins only; fixed sentences. */
  testRepos(deps: Deps, user: User, signal?: AbortSignal): Promise<ReposTestResponse> {
    return this.#oneTest(user, async () => {
      const settings = deps.config.plan.serverDraft;
      const repos: ReposTestResponse['repos'] = [];
      if (!settings) return { repos };
      let token: string | undefined;
      if (settings.gitSecret !== null) {
        const held = this.#secret(settings.gitSecret, 'git-token');
        if (held === null) {
          return {
            repos: Object.keys(settings.repos).map((name) => ({
              name,
              ok: false,
              message: `The secret ${settings.gitSecret} is not in the vault as a token for cloning.`,
            })),
          };
        }
        token = held;
      }
      for (const name of Object.keys(settings.repos).sort()) {
        const found = this.#resolve(name, settings);
        if (!found) {
          repos.push({ name, ok: false, message: 'Not a repo the config file allows to be cloned.' });
          continue;
        }
        try {
          const lease = await this.#checkouts.ensure(found.spec, token, { signal, refresh: true });
          lease.release();
          repos.push(
            lease.how === 'kept'
              ? {
                  name,
                  ok: false,
                  message: `Could not be fetched. The copy from ${minutes(this.#now() - lease.fetchedAt)} ago is kept.`,
                }
              : { name, ok: true, message: lease.how === 'cloned' ? 'Cloned.' : 'Fetched.' },
          );
        } catch (error) {
          if (!(error instanceof CheckoutError)) throw error;
          if (error.detail)
            this.#logError(`plan.serverDraft: test of ${found.from} failed (${error.code}): ${error.detail}`);
          const messages: Partial<Record<CheckoutError['code'], string>> = {
            too_big: 'Larger than the server keeps a copy of.',
            full: 'The server holds as many copies as it may, and all are in use.',
            not_allowed: 'Not a repo the config file allows to be cloned.',
            bad_token: 'The secret for cloning does not hold a token.',
            unusable: 'git, or the directory for clones, cannot be used on the server.',
            cancelled: 'Stopped before it finished.',
          };
          repos.push({ name, ok: false, message: messages[error.code] ?? 'Could not be cloned.' });
        }
      }
      return { repos };
    });
  }
}
