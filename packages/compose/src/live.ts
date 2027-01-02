import type { JiraTrackerConfig } from '@rangefinder-dev/adapter-jira';
import {
  DEFAULT_TENANT_ID,
  noopTelemetry,
  readsDeployments,
  type SessionHooks,
  type Telemetry,
  tenantConsole,
} from '@rangefinder-dev/ports';
import {
  isSecretName,
  KeyError,
  openPostgresStore,
  openStore,
  readKey,
  type Store,
  StoreError,
  VaultError,
} from '@rangefinder-dev/store';
import {
  type AuditLogPolicy,
  type AuditLogTerms,
  auditPolicyOf,
  SINGLE_TENANT_AUDIT_TERMS,
} from './audit-log.js';
import {
  type ComposeOptions,
  compose,
  type Deps,
  type Env,
  makeObservability,
  makeSourceControl,
  makeTracker,
} from './compose.js';
import { ConfigError, type RangefinderConfig } from './config.js';
import type { OutboundControls } from './limits.js';
import { type SessionMaximums, sessionPolicyOf } from './sessions.js';
import { type Effective, effectiveConfig, settingSchemas } from './settings.js';
import {
  checkDriftFrom,
  driftInputOf,
  type GithubCandidate,
  type JiraListing,
  listGithubReposOfCandidate,
  listJiraOfCandidate,
  type StatusMapSuggestion,
  sourceHelpOf,
  suggestAdminsFrom,
  suggestBoardLimitsFrom,
  suggestFieldsFrom,
  suggestIdentityFrom,
  suggestMainLineFrom,
  suggestPlatformStoriesFrom,
  suggestReposFrom,
  suggestStatusMapFrom,
  suggestStatusMapOfCandidate,
  suggestTeamIdsFrom,
} from './status-map.js';
import { measuredStore } from './store-telemetry.js';
import { adapterKindOf, DEFAULT_PROPAGATE_TO, measuredOutbound } from './telemetry.js';

export interface OpenStoreChoice {
  /**
   * "serve" (the default) is for the server: the key is required and the file is made when it is
   * not there. "read" is for a command that only reads settings: no key is asked for, nothing is
   * made or changed, and a store that has not been made yet is as if there were none.
   * "read-with-key" is the same but the key is read as well (a missing or wrong one stops it, as it
   * does the server), so the vault answers and the secrets a tenant keeps there can be used: for a
   * command that only reads on behalf of one tenant of a shared server.
   */
  mode?: 'serve' | 'read' | 'read-with-key';
}

/**
 * The store the config names, or null when it names none.
 *
 * A store that is configured and cannot be used stops whoever asked, with a ConfigError that names
 * the setting: the app does not start on the file's values alone. Doing so would quietly drop every
 * change an admin had made and every secret a later feature needs, while looking healthy.
 */
export function openConfiguredStore(
  config: RangefinderConfig,
  env: Env = process.env,
  choice: OpenStoreChoice = {},
): Store | null {
  const { store } = config;
  if (!store) return null;
  const reading = choice.mode === 'read' || choice.mode === 'read-with-key';
  let key: Buffer | null = null;
  if (!reading || choice.mode === 'read-with-key') {
    try {
      key = readKey(env[store.keyEnv], store.keyEnv);
    } catch (error) {
      // The message names the variable and the shape wanted, and never holds what the variable held.
      if (error instanceof KeyError) throw new ConfigError(`${error.message} (store.keyEnv)`);
      throw error;
    }
  }
  let url = '';
  if (store.kind === 'postgres') {
    const given = env[store.urlEnv];
    if (given === undefined || given.trim() === '') {
      throw new ConfigError(`The Postgres connection string is not set: set ${store.urlEnv} (store.urlEnv).`);
    }
    url = given.trim();
  }
  try {
    return store.kind === 'postgres'
      ? openPostgresStore({
          postgres: { url, schema: store.schema, poolMax: store.poolMax },
          key,
          schemas: settingSchemas(),
          readOnly: reading,
        })
      : openStore({ path: store.path, key, schemas: settingSchemas(), readOnly: reading });
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    if (reading && error.reason === 'absent') return null;
    // Said by where it is kept, never by the connection string: that holds a password.
    const where =
      store.kind === 'postgres'
        ? `The Postgres store in the schema ${store.schema} (store.schema)`
        : `The store at ${store.path} (store.path)`;
    throw new ConfigError(
      `${where} cannot be used: ${error.message}${
        error.reason === 'wrong-key' ? ` The key is read from ${store.keyEnv} (store.keyEnv).` : ''
      }`,
    );
  }
}

/**
 * One place to ask for a secret by name: the vault first, then the environment. Undefined when
 * neither has it. A vault row that cannot be read is an error and not a reason to use the
 * environment's value: quietly using an older secret is worse than saying so.
 */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function secretResolver(store: Store | null, env: Env): (name: string) => string | undefined {
  return (name) => {
    if (typeof name !== 'string' || name.length > 100 || !ENV_NAME.test(name)) return undefined;
    // The vault's names are upper case only; a variable's name in the environment need not be.
    if (store?.hasKey && isSecretName(name)) {
      let held: string | null;
      try {
        held = store.vault.reveal(name);
      } catch (error) {
        // The vault's words name the secret and never hold a value.
        if (error instanceof VaultError) throw new ConfigError(error.message);
        throw new ConfigError(`The secret ${name} could not be read from the vault.`);
      }
      if (held !== null) return held;
    }
    return Object.hasOwn(env, name) ? env[name] || undefined : undefined;
  };
}

/** The purposes a secret may be kept for and still be read by a connection (Jira, GitHub, Confluence, chat). */
export const CONNECTION_PURPOSES: readonly string[] = ['other', 'git-token'];

function revealForConnection(store: Store, name: string): string | null {
  try {
    return store.vault.reveal(name, 'other');
  } catch (error) {
    if (!(error instanceof VaultError) || error.code !== 'wrong_purpose') throw error;
  }
  return store.vault.reveal(name, 'git-token');
}

/**
 * The environment a tenant's adapters read the secrets their config names from (`tokenEnv: JIRA_TOKEN`),
 * on a shared server where a tenant has no environment of its own to set: the tenant's own vault
 * first, then the variables the platform passed it. Only a secret kept for a connection (or as a token for cloning repos) answers: one kept for
 * a model's key, telemetry or the audit log is not handed to a connection.
 * Nothing is copied: each read asks the vault, so a secret that was replaced is used at once, and
 * a value is never held anywhere but in the adapter that is about to use it.
 */
export function tenantEnv(
  store: Store | null,
  env: Env,
  refused: readonly string[] = [],
  modelKeyEnv?: string,
): Env {
  const read = (name: string | symbol): string | undefined => {
    if (typeof name !== 'string') return undefined;
    if (store?.hasKey && isSecretName(name)) {
      let held: string | null = null;
      try {
        // The name the agent's key is kept under: read for a model's key, and only under that name.
        held =
          name === modelKeyEnv ? store.vault.reveal(name, 'model-key') : revealForConnection(store, name);
      } catch (error) {
        // A secret kept for another purpose is not this one's: the platform's variable of that name is used, if it passed one.
        if (!(error instanceof VaultError) || error.code !== 'wrong_purpose') {
          if (error instanceof VaultError) throw new ConfigError(error.message);
          throw new ConfigError(`The secret ${name} could not be read from the vault.`);
        }
      }
      if (held !== null) return held;
    }
    // Only what the platform passed, and never the tenant's own store key (a connection cannot be pointed at it).
    if (refused.includes(name)) return undefined;
    return Object.hasOwn(env, name) ? env[name] || undefined : undefined;
  };
  return new Proxy({} as Env, {
    get: (_target, name) => read(name),
    has: (_target, name) => read(name) !== undefined,
    ownKeys: () => Reflect.ownKeys(env),
    getOwnPropertyDescriptor: (_target, name) => {
      const value = read(name);
      return value === undefined
        ? undefined
        : { value, enumerable: true, configurable: true, writable: false };
    },
  });
}

export interface LiveOptions extends OpenStoreChoice {
  /** A store already open, in place of the one the config names. For tests. */
  store?: Store | null;
  /** Where it is said, once per outage, that the store stopped answering. */
  logError?: (line: string) => void;
  /** Milliseconds since the epoch. For tests. */
  now?: () => number;
  /** The tenant this composition is for. Left out: the default tenant. */
  tenant?: string;
  /** Until when (ms since the epoch) the sign-in cookie of before this was a tenant is still accepted. */
  carryOverUntil?: number;
  /** Budgets and network controls for this tenant's outbound calls (see limits.ts). Left out: none. */
  outbound?: OutboundControls;
  /** The sign-in of a tenant whose `identity.kind` is platform (see ComposeOptions). */
  platformSignIn?: ComposeOptions['platformSignIn'];
  /** Where this tenant's metrics, traces and logs go. Left out: nowhere, and nothing is measured. */
  telemetry?: Telemetry;
  /** The adapter kinds a `traceparent` is sent to. */
  propagateTo?: ComposeOptions['propagateTo'];
  /** The longest sessions and idle time the platform allows this tenant (limits.sessions). Left out: only the tenant's own settings. */
  sessionMaximums?: SessionMaximums;
  /** What the platform lets this tenant do with its audit log. Left out: a single config file's own terms. */
  auditTerms?: AuditLogTerms;
}

/** The composition as it stands now: the file's config with what the store overrides, read afresh each time. */
export interface Live {
  /** The config exactly as the file gave it. Everything the app may not change is read from here. */
  readonly file: RangefinderConfig;
  /**
   * The controls this tenant's outbound calls are held to (the guarded, pinned fetch with the deny
   * list and the budgets), or undefined where none apply (a single config file). Whatever reaches out
   * on this tenant's behalf (the Setup check, the suggestions) must be built with these.
   */
  readonly outbound?: OutboundControls;
  /** Null when no store is configured (or, for a reading command, not made yet). */
  readonly store: Store | null;
  /**
   * Sessions kept in the store, with the policy in use and who is deactivated, for the sign-in
   * that keeps them. Null where there is no store: the cookie alone is then the session.
   */
  readonly sessions: SessionHooks | null;
  /**
   * The adapters and the config in use. Called once per request: the store is asked each time, so a
   * change takes effect at once and without a restart, and the same Deps are handed back for as
   * long as nothing has changed.
   */
  deps(): Deps;
  /** Each setting with its value in use, where that came from, and the stored values left out. */
  settings(): Effective;
  /** Why the store could not be read just now, or null. While it cannot, the file's values are in use. */
  storeProblem(): string | null;
  /** How long the audit log is kept and where it is sent, from the settings in use held to what the platform allows. */
  auditLog(): AuditLogPolicy;
  /** The status map the Jira workflow suggests, or null where the tracker is not Jira. Changes nothing. */
  suggestStatusMap(): Promise<StatusMapSuggestion | null>;
  /** What the source control in use can help with on the Settings page, by what the adapter declares. */
  sourceHelp(): ReturnType<typeof sourceHelpOf>;
  /**
   * The statuses of a Jira project that is not connected yet, read with the secrets the candidate names and
   * the tenant's guarded fetch. For a tenant's admin setting Jira up from the app. Changes nothing.
   */
  suggestStatusMapOf(config: JiraTrackerConfig): Promise<StatusMapSuggestion>;
  /** One list of a Jira site that is not connected yet (its projects, team fields or teams), read the same way. Changes nothing. */
  listJiraOf(config: JiraTrackerConfig, what: JiraListing['what']): Promise<JiraListing>;
  /**
   * Every repository the token a GitHub connection names can see, for a tenant's admin choosing repositories
   * in the app, read with the tenant's own secret and guarded fetch. Changes nothing.
   */
  listGithubReposOf(candidate: GithubCandidate): Promise<{ repos: string[]; cut: boolean }>;
  /** The teams on recent tickets with the ids Jira gave them, or null where the tracker is not Jira. Changes nothing. */
  suggestTeamIds(): ReturnType<typeof suggestTeamIdsFrom>;
  /** The repos the credential can see, of the owners or groups listed, or null where the source control cannot say. Changes nothing. */
  suggestRepos(): ReturnType<typeof suggestReposFrom>;
  /** The default branch of each repo, or null where the source control cannot say. Changes nothing. */
  suggestMainLine(): ReturnType<typeof suggestMainLineFrom>;
  /** Who Jira and GitHub say are its admins, for a person to copy into the file. Changes nothing, and nothing here ever makes an admin. */
  suggestAdmins(): ReturnType<typeof suggestAdminsFrom>;
  /** What a provider says to put in the file for sign-in by a proxy. Changes nothing. */
  suggestIdentity(input: { team?: string; issuer?: string }): ReturnType<typeof suggestIdentityFrom>;
  /** The configured values set against what Jira and GitHub hold now. Changes nothing. */
  checkDrift(): ReturnType<typeof checkDriftFrom>;
  /** Which title prefixes repeat across stories, so that they could be grouped by platform. Changes nothing. */
  suggestPlatformStories(): ReturnType<typeof suggestPlatformStoriesFrom>;
  /** The Team board's limits a Jira board's column maximums suggest, or null where the tracker is not Jira. Changes nothing. */
  suggestBoardLimits(boardId?: number): ReturnType<typeof suggestBoardLimitsFrom>;
  /** The site's fields that could be each field setting, or null where the tracker is not Jira. Changes nothing. */
  suggestFields(): ReturnType<typeof suggestFieldsFrom>;
  /** A secret by name: the vault first, then the environment. For later features; nothing uses it yet. */
  secretOf(name: string): string | undefined;
  close(): void;
}

const STORE_UNREADABLE =
  "The store could not be read, so the config file's values are in use until it can be.";
/**
 * A saved setting names a secret that the vault does not hold (yet). Said in fixed words: the name
 * is in the setting, and what a failure holds is not known.
 */
const SECRET_MISSING =
  'A saved setting names a secret that is not set, so the last working values are in use. Set the secret and it is used at once.';
/** The same, naming the secret and the setting, which the refusal already holds and which is never a value. */
const secretMissingFor = (error: unknown, store: Store | null = null): string => {
  const found =
    error instanceof Error
      ? /^The environment variable (\S+) (?:\(named by ([\w.]+)\) )?is not set\.(?: \(([\w.]+)\))?$/.exec(
          error.message,
        )
      : null;
  if (!found) return SECRET_MISSING;
  // Saved, but for something else: a connection can only use one kept for a connection (or a token for cloning repos).
  let elsewhere = false;
  try {
    elsewhere =
      store?.vault
        .list()
        .some((one) => one.name === found[1] && !CONNECTION_PURPOSES.includes(one.purpose)) ?? false;
  } catch {
    elsewhere = false;
  }
  const setting = found[2] ?? found[3];
  const where = setting ? `, named by ${setting}` : '';
  if (elsewhere) {
    return `${found[1]}${where} is saved, but for another purpose, and a connection can only use a secret kept for "A connection". Save it again with that choice, and it is used at once. The last working values are in use until then.`;
  }
  return `A saved setting names a secret that is not set (${found[1]}${where}), so the last working values are in use. Set the secret and it is used at once.`;
};
/** The refusal `secret()` makes for a variable that is not set: it names the variable and the setting, never a value. */
const MISSING_SECRET = /^The environment variable \S+ (?:\(named by [\w.]+\) )?is not set\.(?: \([\w.]+\))?$/;
const isMissingSecret = (error: unknown): error is ConfigError =>
  error instanceof ConfigError && MISSING_SECRET.test(error.message);
const STORE_LOCKED =
  'The store is locked by another program, so the values last read are in use until it is free.';
/**
 * After a read fails the store is left alone for this long. A file locked from outside then costs
 * one short wait every few seconds, and not one on every request.
 */
const HOLD_AFTER_FAILURE_MS = 5000;

/**
 * Composes the adapters and keeps their config in step with the store.
 *
 * Reading the store is one small query in the same process, so it is asked on every call and not
 * held for a while; only after a read has failed is it left alone for a few seconds. Only the Jira tracker is ever rebuilt, and only when a setting it was built
 * with has changed: identity, source control, the agent, the notifier and the sample tracker are
 * made once, from the file.
 */
export function composeLive(
  config: RangefinderConfig,
  env: Env = process.env,
  options: LiveOptions = {},
): Live {
  // Opened first: a store that cannot be used stops start-up before anything else is built.
  const telemetry = options.telemetry ?? noopTelemetry;
  const propagateTo = options.propagateTo ?? DEFAULT_PROPAGATE_TO;
  const through = (kind: string | undefined) =>
    measuredOutbound(adapterKindOf(kind), options.outbound, telemetry, propagateTo);
  const opened = options.store !== undefined ? options.store : openConfiguredStore(config, env, options);
  // Each store operation is timed and counted where telemetry is on (see store-telemetry.ts).
  const store = opened && telemetry.enabled ? measuredStore(opened, telemetry, 'tenant') : opened;
  // The sample data is dated from the clock given here, where one is.
  const given = options.now;
  // A tenant of a shared server reads the secrets its config names from its own vault first. One
  // config file (the default tenant) reads them from its environment, exactly as before.
  const adapterEnv =
    options.tenant !== undefined && options.tenant !== DEFAULT_TENANT_ID
      ? tenantEnv(
          store,
          env,
          config.store ? [config.store.keyEnv] : [],
          config.agent.kind === 'api' ? config.agent.apiKeyEnv : undefined,
        )
      : env;
  // Asked again on every request: a session's limits follow the settings in use, and a person
  // deactivated a moment ago is refused at the next request. `current` is defined below.
  const sessions: SessionHooks | null = store
    ? {
        registry: store.sessions,
        policy: () => sessionPolicyOf(current().effective.config.identity, options.sessionMaximums),
        admit: (email) => !store.access.isDeactivated(email),
      }
    : null;
  const composeOptions = {
    ...(sessions ? { sessions } : {}),
    ...(given ? { today: { now: () => new Date(given()) } } : {}),
    ...(options.tenant ? { tenant: options.tenant } : {}),
    ...(options.carryOverUntil !== undefined ? { carryOverUntil: options.carryOverUntil } : {}),
    ...(options.outbound ? { outbound: options.outbound } : {}),
    ...(options.platformSignIn ? { platformSignIn: options.platformSignIn } : {}),
    ...(telemetry.enabled ? { telemetry, propagateTo } : {}),
  };
  /**
   * A tenant's connection can be saved before the secret it names (the Jira email, say). Building
   * its adapters then fails, and so would every request, including the one that sets the secret.
   * So a tenant is built with no tracker and no source control until the secrets are there; each
   * request tries again to build the real ones (see `current`).
   */
  let degraded = false;
  let degradedWhy = SECRET_MISSING;
  const composeAll = (): Deps => {
    try {
      return compose(config, adapterEnv, composeOptions);
    } catch (error) {
      const ofATenant = options.tenant !== undefined && options.tenant !== DEFAULT_TENANT_ID;
      if (!ofATenant || !isMissingSecret(error)) throw error;
      degraded = true;
      degradedWhy = secretMissingFor(error, store);
      // Every connection that names a secret is left out, not only the two: any of them may be the one.
      // (Chat posts are not: a webhook that is not set still stops the tenant, as it always has.)
      const bare: Record<string, unknown> = {
        ...config,
        tracker: { kind: 'memory' },
        sourceControl: { kind: 'none' },
      };
      for (const left of ['documents', 'deployments', 'flagService', 'observability']) delete bare[left];
      return compose(bare as unknown as RangefinderConfig, adapterEnv, composeOptions);
    }
  };
  let base = composeAll();
  const fileOnly: Effective = effectiveConfig(config, { overrides: [], problems: [] });
  const logError = options.logError ?? ((line: string) => tenantConsole.error(line));
  if (degraded) logError(degradedWhy);

  let held: { signature: string; effective: Effective; deps: Deps } = {
    signature: '',
    effective: fileOnly,
    deps: base,
  };
  /** The tracker config the tracker now in use was built from, as text: a change means a rebuild. */
  let trackerBuiltFrom = degraded ? '' : JSON.stringify(config.tracker);
  /** Likewise for source control: a changed repo list means a rebuild, and nothing else of it can change. */
  let sourceBuiltFrom = degraded ? '' : JSON.stringify(config.sourceControl);
  let sourceControl = base.sourceControl;
  /** Likewise for alerts and measures: only a change to their settings (the queries, say) rebuilds them. */
  let observabilityBuiltFrom = JSON.stringify(config.observability ?? null);
  let observability = base.observability ?? null;
  let tracker: ReturnType<typeof makeTracker> = {
    tracker: base.tracker,
    trackerWriter: base.trackerWriter,
    trackerMoves: base.trackerMoves ?? null,
    trackerAuthoring: base.trackerAuthoring ?? null,
    configuredAccount: base.configuredAccount ?? null,
    releases: base.releases ?? null,
    releaseRecords: base.releaseRecords ?? null,
    flags: base.flags ?? null,
    releaseFlags: base.releaseFlags ?? null,
    deployments: base.deployments ?? null,
  };
  // The sign-in provider's description is asked for through the tenant's guarded fetch, where it has one.
  const discoveryDeps = options.outbound ? { fetch: options.outbound.fetch } : undefined;
  let problem: string | null = null;
  /** Set while a rebuild from the stored settings is refused for want of a secret; null when it is not. */
  let unbuilt: string | null = degraded ? degradedWhy : null;
  let askAgainAt = 0;
  const now = options.now ?? Date.now;

  const current = (): { effective: Effective; deps: Deps } => {
    if (degraded) {
      // Built without its connections for want of a secret: try the whole build again, so that one set
      // since is used at once. Any other failure is raised, as it is for the first build.
      degraded = false;
      base = composeAll();
      if (!degraded) {
        trackerBuiltFrom = JSON.stringify(config.tracker);
        sourceBuiltFrom = JSON.stringify(config.sourceControl);
        observabilityBuiltFrom = JSON.stringify(config.observability ?? null);
        sourceControl = base.sourceControl;
        observability = base.observability ?? null;
        tracker = {
          tracker: base.tracker,
          trackerWriter: base.trackerWriter,
          trackerMoves: base.trackerMoves ?? null,
          trackerAuthoring: base.trackerAuthoring ?? null,
          configuredAccount: base.configuredAccount ?? null,
          releases: base.releases ?? null,
          releaseRecords: base.releaseRecords ?? null,
          flags: base.flags ?? null,
          releaseFlags: base.releaseFlags ?? null,
          deployments: base.deployments ?? null,
        };
        unbuilt = null;
        held = { signature: '', effective: fileOnly, deps: base };
      }
    }
    if (!store) return held;
    if (problem !== null && now() < askAgainAt) return held;
    let stored: ReturnType<Store['settings']['all']>;
    try {
      stored = store.settings.all();
      problem = null;
    } catch (error) {
      const locked = error instanceof StoreError && error.reason === 'busy';
      const words = locked ? STORE_LOCKED : STORE_UNREADABLE;
      // Said once per outage, in fixed words: what the failure itself holds is not known.
      if (problem === null) logError(words);
      problem = words;
      askAgainAt = now() + HOLD_AFTER_FAILURE_MS;
      // Only locked: the file is whole and someone else has it for a moment. What was last read
      // is still the best answer, and falling back to the file's values would flap the boards.
      if (locked) return held;
      stored = { overrides: [], problems: [] };
    }
    const signature = JSON.stringify(stored);
    if (signature === held.signature && !degraded) return held;
    const effective = effectiveConfig(config, stored);
    // A setting that names a secret not yet in the vault (the connection saved before its secret, say)
    // must not make every request fail, the one that sets the secret included: the last working
    // adapters stay in use and the next request tries again.
    try {
      const trackerConfig = JSON.stringify(effective.config.tracker);
      if (trackerConfig !== trackerBuiltFrom) {
        // Only Jira, Jira Server and Azure Boards have settings here. The sample tracker holds what was written to it: never rebuilt.
        if (
          effective.config.tracker.kind === 'jira' ||
          effective.config.tracker.kind === 'jira-server' ||
          effective.config.tracker.kind === 'azure-boards'
        )
          tracker = makeTracker(
            effective.config,
            adapterEnv,
            undefined,
            through(effective.config.tracker.kind),
          );
        trackerBuiltFrom = trackerConfig;
      }
      const sourceConfig = JSON.stringify(effective.config.sourceControl);
      if (sourceConfig !== sourceBuiltFrom) {
        // Only GitHub, GitLab, Bitbucket and Azure Repos have settings here; the sample is never rebuilt.
        if (
          effective.config.sourceControl.kind === 'github' ||
          effective.config.sourceControl.kind === 'gitlab' ||
          effective.config.sourceControl.kind === 'bitbucket' ||
          effective.config.sourceControl.kind === 'azure-repos'
        ) {
          sourceControl = makeSourceControl(
            effective.config,
            adapterEnv,
            through(effective.config.sourceControl.kind),
          );
        }
        sourceBuiltFrom = sourceConfig;
      }
      const observabilityConfig = JSON.stringify(effective.config.observability ?? null);
      if (observabilityConfig !== observabilityBuiltFrom) {
        observability = makeObservability(effective.config, adapterEnv, through('observability'));
        observabilityBuiltFrom = observabilityConfig;
      }
      // Still short of a secret for another connection: that is said until the whole build succeeds (at the top).
      unbuilt = degraded ? degradedWhy : null;
    } catch (error) {
      if (!isMissingSecret(error)) throw error;
      const why = secretMissingFor(error, store);
      if (unbuilt === null) logError(why);
      unbuilt = why;
      return held;
    }
    // Deployments read from a service are built once from the file and kept; only the fix versions' ones follow the tracker.
    const read = readsDeployments(base.deployments) ? base.deployments : null;
    held = {
      signature,
      effective,
      deps: {
        ...base,
        config: effective.config,
        ...tracker,
        ...(observability ? { observability } : {}),
        ...(read ? { deployments: read } : {}),
        sourceControl,
      },
    };
    return held;
  };

  return {
    file: config,
    ...(options.outbound ? { outbound: options.outbound } : {}),
    store,
    sessions,
    deps: () => current().deps,
    settings: () => current().effective,
    storeProblem: () => {
      current();
      return problem ?? unbuilt;
    },
    auditLog: () =>
      auditPolicyOf(current().effective.config, options.auditTerms ?? SINGLE_TENANT_AUDIT_TERMS),
    suggestStatusMap: () => suggestStatusMapFrom(current().deps.tracker),
    sourceHelp: () => sourceHelpOf(current().deps.sourceControl),
    suggestStatusMapOf: (candidate) =>
      suggestStatusMapOfCandidate(candidate, adapterEnv, options.outbound?.fetch),
    listJiraOf: (candidate, what) =>
      listJiraOfCandidate(candidate, what, adapterEnv, options.outbound?.fetch),
    listGithubReposOf: (candidate) =>
      listGithubReposOfCandidate(candidate, adapterEnv, options.outbound?.fetch),
    suggestFields: () => suggestFieldsFrom(current().deps.tracker),
    suggestTeamIds: () => suggestTeamIdsFrom(current().deps.tracker),
    suggestRepos: () => suggestReposFrom(current().deps.sourceControl),
    suggestMainLine: () => suggestMainLineFrom(current().deps.sourceControl),
    suggestAdmins: () => suggestAdminsFrom(current().deps.tracker, current().deps.sourceControl),
    suggestPlatformStories: () => suggestPlatformStoriesFrom(current().deps.tracker),
    suggestIdentity: (input) => suggestIdentityFrom(input, discoveryDeps),
    checkDrift: () =>
      checkDriftFrom(
        driftInputOf(current().effective.config),
        current().deps.tracker,
        current().deps.sourceControl,
      ),
    suggestBoardLimits: (boardId) => suggestBoardLimitsFrom(current().deps.tracker, boardId),
    secretOf: secretResolver(store, env),
    close: () => store?.close(),
  };
}

/** Deps that are already made, as a Live with no store: for an app built without one, and for tests. */
export function fixedLive(deps: Deps, env: Env = {}): Live {
  const effective = effectiveConfig(deps.config, { overrides: [], problems: [] });
  return {
    file: deps.config,
    store: null,
    sessions: null,
    deps: () => deps,
    settings: () => effective,
    storeProblem: () => null,
    auditLog: () => auditPolicyOf(deps.config, SINGLE_TENANT_AUDIT_TERMS),
    suggestStatusMap: () => suggestStatusMapFrom(deps.tracker),
    sourceHelp: () => sourceHelpOf(deps.sourceControl),
    suggestStatusMapOf: (candidate) => suggestStatusMapOfCandidate(candidate, env),
    listJiraOf: (candidate, what) => listJiraOfCandidate(candidate, what, env),
    listGithubReposOf: (candidate) => listGithubReposOfCandidate(candidate, env),
    suggestFields: () => suggestFieldsFrom(deps.tracker),
    suggestTeamIds: () => suggestTeamIdsFrom(deps.tracker),
    suggestRepos: () => suggestReposFrom(deps.sourceControl),
    suggestMainLine: () => suggestMainLineFrom(deps.sourceControl),
    suggestAdmins: () => suggestAdminsFrom(deps.tracker, deps.sourceControl),
    suggestPlatformStories: () => suggestPlatformStoriesFrom(deps.tracker),
    suggestIdentity: (input) => suggestIdentityFrom(input),
    checkDrift: () => checkDriftFrom(driftInputOf(deps.config), deps.tracker, deps.sourceControl),
    suggestBoardLimits: (boardId) => suggestBoardLimitsFrom(deps.tracker, boardId),
    secretOf: secretResolver(null, env),
    close: () => undefined,
  };
}
