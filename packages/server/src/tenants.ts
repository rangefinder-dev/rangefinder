import {
  ConfigError,
  composeLive,
  DEFAULT_TENANT_ID,
  hostOf,
  type Live,
  notForSharedHosting,
  type PlatformLimits,
  SHARED_AUDIT_TERMS,
  SINGLE_TENANT_AUDIT_TERMS,
  type TelemetryHub,
  type Tenant,
  type TenantExporterPolicy,
  type TenantRegistry,
  type TenantResolver,
  TokenBucketLimiter,
  tenantEnv,
} from '@rangefinder-dev/compose';
import {
  type AdapterKind,
  type Identity,
  runInTenant,
  type SessionHooks,
  type SignIn,
  type Telemetry,
  tenantConsole,
  tenantLogger,
} from '@rangefinder-dev/ports';
import { type Context, Hono } from 'hono';
import { AgentJobs } from './agent-jobs.js';
import { type AppOptions, createApp, DEV_VERSION } from './app.js';
import { AuditLogService } from './audit-log-service.js';
import { redactor } from './diagnostics.js';
import { TenantExporterSync } from './tenant-exporter-sync.js';

/** What one tenant's requests are answered with. Built from the tenant alone: nothing here is shared. */
export interface TenantRuntime {
  readonly app: { fetch(request: Request, env?: unknown): Response | Promise<Response> };
  readonly live: Live;
  /** Where this tenant's own metrics, traces and logs go. Absent where telemetry is off. */
  readonly telemetry?: Telemetry;
  /** The tenant's runner of jobs, which its schedule starts the document check through. */
  readonly jobs?: AgentJobs;
}

/**
 * Work a tenant does on its own, with no request to start it (a scheduled post, say). It is started
 * from that tenant's own runtime and stopped when the tenant is suspended, removed, edited or let
 * go. A tenant whose work is running is pinned: it is never let go to make room.
 */
export interface TenantBackground {
  /** Whether this tenant has background work, judged from its record alone, so it can be built at start. */
  wanted(tenant: Tenant): boolean;
  /** Starts it, inside the tenant's scope. Null: there turned out to be nothing to run. */
  start(tenant: Tenant, runtime: TenantRuntime): { stop(): void } | null;
}

export interface TenantHostOptions {
  resolver: TenantResolver;
  /** Builds a tenant's runtime. Called once per tenant while it is held, and again after it was let go. */
  build(tenant: Tenant): TenantRuntime | Promise<TenantRuntime>;
  /** How many tenants' runtimes are held at once. Past it, the one idle longest is let go. Default 50. */
  maxHeld?: number;
  /** The tenants to look through for background work, at `start` and `sync`. Left out: there is none to look for. */
  registry?: TenantRegistry;
  background?: TenantBackground;
  /** How often `sync` runs by itself once `start` was called. 0 turns it off. Default 60 000. */
  syncEveryMs?: number;
  /**
   * Request limits at the edge (see PlatformLimits). Left out: none, as before. A tenant over its
   * limit, and a host that is no tenant's, are answered 429 with Retry-After before anything is built.
   */
  limits?: PlatformLimits;
  /**
   * The platform admin's app and the one host it answers on. A request to that host goes to it before
   * any tenant is looked for, and no other host reaches it: `/platform-api` is a 404 everywhere else.
   */
  platform?: { host: string; app: { fetch(request: Request, env?: unknown): Response | Promise<Response> } };
  /**
   * The public sign-up app and the one host it answers on (docs/multi-tenancy.md, "Self-service
   * sign-up"). A request to that host goes to it before any tenant is looked for.
   */
  signup?: { host: string; app: { fetch(request: Request, env?: unknown): Response | Promise<Response> } };
  /**
   * Work the platform does for itself now and then, run from the same look through the registry (so
   * only where there is one): sign-ups that waited too long for approval are removed. Runs at most
   * once in `everyMs` (default one hour), at the first look and after. A failure is logged and never
   * stops the look.
   */
  housekeeping?: { everyMs?: number; run(): Promise<unknown> | unknown };
  /** How long `quiesce` waits for the requests a tenant is answering. Default 30 000. */
  quiesceMs?: number;
  /** Shown by /healthz. The check needs no tenant. */
  version?: string;
  logError?: (error: unknown) => void;
  /** For tests. */
  now?: () => number;
}

/** What can be said of a tenant's runtime without reading anything of its work. */
export interface TenantRuntimeHealth {
  /** Whether its runtime is held in memory now. */
  held: boolean;
  /** Whether its scheduled work is running. */
  scheduleRunning: boolean;
  /** The last failure to build or answer: the class of the error and when, never its words. */
  lastError: { stage: 'build' | 'request'; kind: string; at: string } | null;
}

export interface TenantHost {
  readonly app: Hono;
  /** Whether a tenant's runtime is held, its work running, and how it last failed. For the platform admin. */
  health(id: string): TenantRuntimeHealth;
  /** Tenants held now, by id. For tests and for an operator. */
  held(): string[];
  /**
   * Builds every active tenant that has background work and starts it. Call once the server is
   * listening. From then on the registry is looked through again every `syncEveryMs`, so a tenant
   * that was suspended, edited, removed or added is brought up to date without a request.
   */
  start(): Promise<void>;
  /** One look through the registry now: stops work of tenants that went, starts work of tenants that came. */
  sync(): Promise<void>;
  /** Tenants whose background work is running now, by id. */
  running(): string[];
  /**
   * Whether the server may be sent traffic: where there is background work, once the registry has
   * been read and every tenant that has some was tried (a tenant that could not be built is logged and
   * shown by its health, and does not hold the others back). False again once `close` was called.
   */
  ready(): boolean;
  /** Lets go of one tenant's runtime (it was edited, suspended or removed). Closes its store. */
  release(id: string): Promise<void>;
  /**
   * Holds a tenant still for an act that needs its store to be still (changing its data key). From
   * the call until `release`: the tenant's new requests are answered 503 `tenant_busy` and its
   * runtime is not built (not by a request, not by the look through the registry); its scheduled work
   * is stopped; the requests it was answering are waited for (at most `quiesceMs`: past that the call
   * throws a `TenantBusyError` and the tenant carries on as before, nothing having been changed);
   * and its runtime is let go, so that the next one is built from the tenant as it is by then. The
   * tenant's status is not touched. Two holds on one tenant: the second throws.
   */
  quiesce(id: string): Promise<{ release(): void }>;
  close(): Promise<void>;
}

interface Held {
  tenant: Tenant;
  runtime: Promise<TenantRuntime>;
  /** Stops this tenant's background work. Set once it is running; its presence is what pins the tenant. */
  stopBackground?: () => void;
  busy: number;
  /** Called when the last request in flight ends. Set by `dispose`, which waits for it. */
  drained?: () => void;
  lastUsed: number;
}

/** A tenant could not be held still: another hold is on it, or its requests did not end in time. The words are safe to show. */
export class TenantBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantBusyError';
  }
}

/** Longest a runtime that was let go waits for the requests it is still answering, before it is closed anyway. */
const DRAIN_MS = 30_000;

/** How long a host that answered as a tenant's is taken to still be one, for the limiter's look before the registry. */
const KNOWN_HOST_MS = 60_000;
const KNOWN_HOSTS_MAX = 2000;

/**
 * Host names recently seen to belong to a tenant: bounded, least recently used out first. Only
 * the unknown-host limiter reads it, to leave real tenants out of it. A name that is wrongly
 * missing here (a tenant not yet asked for since start-up) is simply counted as unknown for its first request.
 */
class KnownHosts {
  readonly #until = new Map<string, number>();
  has(host: string, at: number): boolean {
    const until = this.#until.get(host);
    if (until === undefined) return false;
    if (until <= at) {
      this.#until.delete(host);
      return false;
    }
    return true;
  }
  remember(host: string, at: number): void {
    this.#until.delete(host);
    this.#until.set(host, at + KNOWN_HOST_MS);
    if (this.#until.size > KNOWN_HOSTS_MAX) {
      const oldest = this.#until.keys().next().value;
      if (oldest !== undefined) this.#until.delete(oldest);
    }
  }
  forget(host: string): void {
    this.#until.delete(host);
  }
}

const PENDING_WORDS =
  'This workspace has been asked for and is waiting for a platform administrator to approve it. Nothing can be opened here until then. Try again later.';

/** The answer for a tenant that waits for approval: a plain page for a browser, a fixed code for anything else. */
function pending(c: Context): Response {
  c.header('cache-control', 'no-store');
  c.header('retry-after', '300');
  if ((c.req.header('accept') ?? '').includes('text/html')) {
    return c.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Waiting for approval</title></head><body><main><h1>Waiting for approval</h1><p>${PENDING_WORDS}</p></main></body></html>`,
      503,
    );
  }
  return c.json({ error: 'tenant_pending' }, 503);
}

function tooMany(c: Context, retryAfterMs: number): Response {
  c.header('retry-after', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  return c.json({ error: 'rate_limited' }, 429);
}

/**
 * Finds the tenant a request is for, then answers it with that tenant's own app: its own
 * composition, store, sign-in and every per-app limiter and cache, all made fresh for it. A tenant
 * is found before anything else is looked at (before sign-in), and a request that finds none is
 * refused: there is no tenant to fall back on.
 */
export function createTenantHost(options: TenantHostOptions): TenantHost {
  const maxHeld = options.maxHeld ?? 50;
  const now = options.now ?? Date.now;
  const knownHosts = new KnownHosts();
  const logError = options.logError ?? ((error: unknown) => tenantConsole.error(error));
  const held = new Map<string, Held>();
  /** Tenants held still by `quiesce`: their requests are refused and their runtime is not built. */
  const quiesced = new Set<string>();
  const lastErrors = new Map<string, NonNullable<TenantRuntimeHealth['lastError']>>();
  const failed = (id: string, stage: 'build' | 'request', error: unknown): void => {
    const name = error instanceof Error ? error.name : '';
    lastErrors.set(id, {
      stage,
      kind: /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : 'Error',
      at: new Date(now()).toISOString(),
    });
  };

  const dispose = async (entry: Held): Promise<void> => {
    try {
      const runtime = await entry.runtime;
      // The work stops before the store it reads from is closed, and a request being answered is finished first.
      stopBackground(entry);
      if (entry.busy > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, DRAIN_MS);
          timer.unref();
          entry.drained = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      runtime.live.close();
    } catch {
      // A build that failed has nothing to close.
    }
  };

  const stopBackground = (entry: Held): void => {
    const stop = entry.stopBackground;
    delete entry.stopBackground;
    try {
      stop?.();
    } catch (error) {
      logError(error);
    }
  };

  /** Builds a tenant's runtime and, if it has background work, starts it in the tenant's scope. */
  const make = async (tenant: Tenant, entry: () => Held | undefined): Promise<TenantRuntime> => {
    const runtime = await options.build(tenant);
    const background = options.background;
    if (background?.wanted(tenant)) {
      try {
        const running = runInTenant(tenant.id, () => background.start(tenant, runtime));
        const mine = entry();
        if (running && mine) mine.stopBackground = () => running.stop();
        else running?.stop();
      } catch (error) {
        // One tenant's work failing to start is its own: it is logged and the tenant still answers.
        runInTenant(tenant.id, () => logError(error));
      }
    }
    return runtime;
  };

  /** Makes room for one more: lets go of the idle one used longest ago. False when every one is busy. */
  const makeRoom = (): boolean => {
    if (held.size < maxHeld) return true;
    let oldest: [string, Held] | null = null;
    for (const pair of held) {
      if (
        pair[1].busy === 0 &&
        !pair[1].stopBackground &&
        (oldest === null || pair[1].lastUsed < oldest[1].lastUsed)
      )
        oldest = pair;
    }
    if (oldest === null) return false;
    held.delete(oldest[0]);
    void dispose(oldest[1]);
    return true;
  };

  /** The held runtime of a tenant, made if there is none. Null when every held tenant is busy or pinned. */
  const obtain = (tenant: Tenant): Held | null => {
    let entry = held.get(tenant.id);
    if (entry && entry.tenant !== tenant) {
      held.delete(tenant.id);
      void dispose(entry);
      entry = undefined;
    }
    if (entry) return entry;
    if (!makeRoom()) return null;
    const made: Held = {
      tenant,
      runtime: Promise.resolve().then(() =>
        make(tenant, () => (held.get(tenant.id) === made ? made : undefined)),
      ),
      busy: 0,
      lastUsed: now(),
    };
    // A build that failed is not kept: the next request tries again.
    made.runtime.catch((error: unknown) => {
      failed(tenant.id, 'build', error);
      if (held.get(tenant.id) === made) held.delete(tenant.id);
    });
    held.set(tenant.id, made);
    return made;
  };

  let housekept = Number.NEGATIVE_INFINITY;
  const keepHouse = async (): Promise<void> => {
    const work = options.housekeeping;
    if (!work) return;
    const at = (options.now ?? Date.now)();
    if (at - housekept < (work.everyMs ?? 3_600_000)) return;
    housekept = at;
    try {
      await work.run();
    } catch (error) {
      logError(error);
    }
  };

  const sync = async (): Promise<void> => {
    await keepHouse();
    await look();
    looked = true;
  };

  const look = async (): Promise<void> => {
    const registry = options.registry;
    if (!registry) return;
    const tenants = await registry.list();
    // Their host names are known as tenants', so a flood of other names never holds them back.
    for (const tenant of tenants) for (const name of tenant.hosts) knownHosts.remember(name, now());
    // A tenant that is gone, suspended or edited is dropped, which stops its work; it is built again below if it has any.
    for (const [id, entry] of [...held]) {
      const current = tenants.find((tenant) => tenant.id === id);
      if (current === undefined || current.status !== 'active' || current !== entry.tenant) {
        held.delete(id);
        void dispose(entry);
      }
    }
    const background = options.background;
    if (!background) return;
    const building: Promise<unknown>[] = [];
    for (const tenant of tenants) {
      if (tenant.status !== 'active' || !background.wanted(tenant)) continue;
      // Held still for the moment: it is built again by the first look after it is let go.
      if (quiesced.has(tenant.id)) continue;
      const entry = obtain(tenant);
      // A runtime that cannot be built is logged, and tried again at the next look.
      if (entry)
        building.push(entry.runtime.catch((error: unknown) => runInTenant(tenant.id, () => logError(error))));
      else runInTenant(tenant.id, () => logError(new Error('No room to start background work.')));
    }
    await Promise.all(building);
  };

  let syncTimer: ReturnType<typeof setInterval> | undefined;
  let syncing = false;
  // A host with no background work has nothing to wait for. One with some is ready after a look through the registry completed.
  let looked = !(options.registry && options.background);
  let closing = false;
  const isReady = (): boolean => looked && !closing;

  const app = new Hono();
  app.get('/healthz', (c) => c.json({ status: 'ok', version: options.version ?? DEV_VERSION }));
  // Readiness, for a proxy or orchestrator: no tenant is needed, and nothing of any tenant is said.
  app.get('/readyz', (c) =>
    isReady()
      ? c.json({ status: 'ready', version: options.version ?? DEV_VERSION })
      : c.json({ status: closing ? 'closing' : 'starting' }, 503),
  );
  app.all('*', async (c) => {
    const platform = options.platform;
    // The host the request was addressed to: the one every decision below, and the app's own checks, go by.
    const asked = c.req.header('host') ?? new URL(c.req.url).host;
    const host = hostOf(asked);
    if (platform && host === platform.host) {
      // Its own limit, before the admin app sees anything: the one host that can change every tenant.
      const verdict = options.limits?.admitPlatformAdmin();
      if (verdict && !verdict.ok) return tooMany(c, verdict.retryAfterMs);
      return platform.app.fetch(c.req.raw, c.env);
    }
    const signup = options.signup;
    if (signup && host === signup.host) return signup.app.fetch(c.req.raw, c.env);
    // The platform's API is on its own host and nowhere else: a tenant's host does not answer for it.
    if (platform && (c.req.path === '/platform-api' || c.req.path.startsWith('/platform-api/'))) {
      return c.json({ error: 'not_found' }, 404);
    }
    // The Host header alone says whether this is a name seen before as a tenant's. Any other name
    // is refused here, before the registry is read, once its allowance (or everyone's) is used.
    if (options.limits && !knownHosts.has(host, now())) {
      const blocked = options.limits.unknownHostBlocked(host);
      if (!blocked.ok) return tooMany(c, blocked.retryAfterMs);
    }
    let tenant: Tenant | null;
    try {
      tenant = await options.resolver.resolve({
        host: asked,
        path: c.req.path,
      });
    } catch (error) {
      // A record that cannot be read answers for that tenant alone, in fixed words.
      logError(error);
      return c.json({ error: 'tenant_unavailable' }, 503);
    }
    if (!tenant) {
      knownHosts.forget(host);
      const unknown = options.limits?.admitUnknownHost(host);
      if (unknown && !unknown.ok) return tooMany(c, unknown.retryAfterMs);
      return c.json({ error: 'unknown_tenant' }, 404);
    }
    knownHosts.remember(host, now());
    if (tenant.status !== 'active') {
      const stale = held.get(tenant.id);
      if (stale) {
        held.delete(tenant.id);
        void dispose(stale);
      }
      // Asked for through sign-up, not yet approved: a person is told so in words; anything else gets the fixed code.
      if (tenant.status === 'pending') return pending(c);
      // Plain on purpose: no page, no name of the tenant, nothing but the fact that it is not answering.
      return c.json({ error: 'tenant_suspended' }, 503);
    }
    // Held still (its data key is being changed): said at once, in fixed words, before anything is built or touched.
    if (quiesced.has(tenant.id)) {
      c.header('retry-after', '5');
      return c.json({ error: 'tenant_busy' }, 503);
    }
    const admitted = options.limits?.admit(tenant.id);
    if (admitted && !admitted.ok) return tooMany(c, admitted.retryAfterMs);
    // A tenant edited since it was built is built again from what it is now.
    const entry = obtain(tenant);
    if (!entry) return c.json({ error: 'busy' }, 503);
    entry.busy += 1;
    entry.lastUsed = now();
    try {
      const runtime = await entry.runtime;
      return await runInTenant(tenant.id, () => Promise.resolve(runtime.app.fetch(c.req.raw, c.env)));
    } catch (error) {
      // A runtime that could not be built was noted as that; this is for a failure after it was built.
      if (
        await entry.runtime.then(
          () => true,
          () => false,
        )
      )
        failed(tenant.id, 'request', error);
      runInTenant(tenant.id, () => logError(error));
      return c.json({ error: 'tenant_unavailable' }, 503);
    } finally {
      entry.busy -= 1;
      if (entry.busy === 0) entry.drained?.();
    }
  });

  return {
    app,
    health: (id) => ({
      held: held.has(id),
      scheduleRunning: Boolean(held.get(id)?.stopBackground),
      lastError: lastErrors.get(id) ?? null,
    }),
    held: () => [...held.keys()],
    running: () => [...held].filter(([, entry]) => entry.stopBackground).map(([id]) => id),
    sync,
    ready: isReady,
    start: async () => {
      const every = options.syncEveryMs ?? 60_000;
      try {
        await sync();
      } finally {
        // A first look that failed is tried again at the next one, so the host becomes ready by itself.
        scheduleLooks(every);
      }
    },
    release: async (id) => {
      const entry = held.get(id);
      if (!entry) return;
      held.delete(id);
      await dispose(entry);
    },
    quiesce: async (id) => {
      if (quiesced.has(id)) {
        throw new TenantBusyError(`The tenant "${id}" is already being held still for another change.`);
      }
      // From here no request for it reaches a runtime: the check is before `obtain`, with no wait between.
      quiesced.add(id);
      try {
        const entry = held.get(id);
        if (entry) {
          if (entry.busy > 0) {
            const ended = await new Promise<boolean>((resolve) => {
              const timer = setTimeout(() => resolve(false), options.quiesceMs ?? DRAIN_MS);
              timer.unref();
              entry.drained = () => {
                clearTimeout(timer);
                resolve(true);
              };
            });
            delete entry.drained;
            if (!ended) {
              throw new TenantBusyError(
                `The tenant "${id}" is still answering requests, so nothing was changed. Try again in a moment.`,
              );
            }
          }
          if (held.get(id) === entry) held.delete(id);
          await dispose(entry);
        }
      } catch (error) {
        quiesced.delete(id);
        throw error;
      }
      let released = false;
      return {
        release: () => {
          if (released) return;
          released = true;
          quiesced.delete(id);
        },
      };
    },
    close: async () => {
      closing = true;
      if (syncTimer) clearInterval(syncTimer);
      syncTimer = undefined;
      const all = [...held.values()];
      held.clear();
      await Promise.all(all.map(dispose));
    },
  };

  function scheduleLooks(every: number): void {
    if (every <= 0 || !options.registry || !options.background || syncTimer) return;
    syncTimer = setInterval(() => {
      // A look still going on is not started again over itself.
      if (syncing) return;
      syncing = true;
      sync()
        .catch((error: unknown) => logError(error))
        .finally(() => {
          syncing = false;
        });
    }, every);
    syncTimer.unref();
  }
}

/**
 * The usual way to make a tenant's runtime: its config and secrets, its own store, its own app.
 * A tenant other than the default is composed with its id, so that its sign-in cookies carry it.
 */
export function buildTenantRuntime(
  tenant: Tenant,
  appOptions: AppOptions = {},
  log?: (line: string) => void,
  limits?: PlatformLimits,
  signup?: {
    tenantSignIn(
      tenant: Tenant,
      members: () => { emails: readonly string[]; domains: readonly string[] },
      sessions?: () => SessionHooks | undefined,
    ): { identity: Identity; signIn: SignIn };
  },
  telemetry?: { hub: TelemetryHub; propagateTo?: readonly AdapterKind[]; exporters?: TenantExporterPolicy },
): TenantRuntime {
  // A record stored before a rule existed is still held to it: nothing that reaches the machine runs for a tenant.
  if (tenant.id !== DEFAULT_TENANT_ID) {
    const problem = notForSharedHosting(tenant.config);
    if (problem) throw new ConfigError(`The tenant "${tenant.id}" cannot be served here: ${problem}`);
  }
  // Every line this tenant's composition writes says whose it is (the default tenant's is unchanged).
  const line = tenantLogger(tenant.id, log ?? ((text: string) => console.error(text)));
  const outbound = limits?.outboundFor(tenant.id);
  const sessionMaximums = limits?.sessionMaximums();
  // What this tenant does is told to the platform's exporter, with its id, and to its own, without one;
  // a log line is cleaned of this tenant's secrets and addresses first (the same words the diagnostics use).
  const measured = telemetry?.hub.active
    ? telemetry.hub.forTenant(tenant.id, redactor(tenant.config, tenant.env))
    : undefined;
  // A tenant signed in through the platform reads who it lets in from its own settings, at each request.
  let live: Live | undefined;
  const platformSignIn =
    tenant.config.identity.kind === 'platform' && signup
      ? signup.tenantSignIn(
          tenant,
          () => {
            const members = live?.deps().config.members;
            return { emails: members?.emails ?? [], domains: members?.domains ?? [] };
          },
          () => live?.sessions ?? undefined,
        )
      : undefined;
  live = composeLive(tenant.config, tenant.env, {
    tenant: tenant.id,
    ...(platformSignIn ? { platformSignIn } : {}),
    ...(outbound ? { outbound } : {}),
    ...(sessionMaximums ? { sessionMaximums } : {}),
    // One config file has no platform: its operator may set what the audit log keeps and where it goes.
    auditTerms:
      limits?.auditTerms() ??
      (tenant.id === DEFAULT_TENANT_ID ? SINGLE_TENANT_AUDIT_TERMS : SHARED_AUDIT_TERMS),
    ...(measured ? { telemetry: measured } : {}),
    ...(measured && telemetry?.propagateTo ? { propagateTo: telemetry.propagateTo } : {}),
    logError: line,
    ...(tenant.carryOverUntil !== undefined ? { carryOverUntil: tenant.carryOverUntil } : {}),
  });
  // Made here, not by the app, so that the schedule and the app share one: a job asked for by the
  // timer is counted, limited and listed with the ones people ask for. Whatever an earlier process
  // left waiting or running is failed as it is made.
  const jobs = new AgentJobs(live, {
    ...(measured ? { telemetry: measured } : {}),
    logError: (error) => line(`A job failed (${error instanceof Error ? error.name : 'error'}).`),
  });
  // A tenant of a shared server may send its own telemetry where the platform allows it: followed from its settings.
  const exporterSync =
    telemetry?.exporters && tenant.id !== DEFAULT_TENANT_ID
      ? new TenantExporterSync({ tenantId: tenant.id, live, policy: telemetry.exporters })
      : undefined;
  void exporterSync?.sync();
  // Prunes the log by age and sends it on where the tenant set a destination: looked at as the tenant is used.
  const auditLog = new AuditLogService({ live, tenantId: tenant.id });
  auditLog.start();
  const app = createApp(live.deps(), {
    auditLog,
    ...(exporterSync ? { tenantTelemetry: exporterSync } : {}),
    // A shared server's tenant may not use the checks to make it reach out without limit.
    ...(tenant.id !== DEFAULT_TENANT_ID
      ? { checkLimiter: new TokenBucketLimiter({ perMinute: 12, burst: 6 }) }
      : {}),
    // Access tokens are the platform admin's to switch on, tenant by tenant: off until a number is set
    // (and off for good where the platform runs with limits off, which keeps no such numbers).
    ...(tenant.id !== DEFAULT_TENANT_ID ? { access: () => limits?.accessFor(tenant.id) ?? {} } : {}),
    ...appOptions,
    ...(measured ? { telemetry: measured } : {}),
    live,
    jobs,
    // The Setup check looks where the adapters look: for a tenant of a shared server, its own vault first.
    check: {
      env:
        tenant.id === DEFAULT_TENANT_ID
          ? tenant.env
          : tenantEnv(
              live.store,
              tenant.env,
              [],
              tenant.config.agent.kind === 'api' ? tenant.config.agent.apiKeyEnv : undefined,
            ),
      // The file's own exporter (one config file): the running server's last send.
      ...(telemetry && tenant.id === DEFAULT_TENANT_ID && tenant.config.telemetry
        ? {
            telemetryStatus: () =>
              telemetry.hub.exporters().find((one) => one.kind === 'platform')?.stats ?? null,
          }
        : {}),
      ...appOptions.check,
    },
  });
  return { app, live, jobs, ...(measured ? { telemetry: measured } : {}) };
}
