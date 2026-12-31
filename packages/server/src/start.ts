import { serve } from '@hono/node-server';
import {
  assertSafeToServe,
  defaultTenant,
  HostTenantResolver,
  InMemoryTenantRegistry,
  type PlatformLimits,
  type RangefinderConfig,
  SingleTenantResolver,
  type TelemetryHub,
  type Tenant,
  type TenantExporterPolicy,
  type TenantRegistry,
  type TenantSettingsEditor,
} from '@rangefinder-dev/compose';
import type { AdapterKind, Identity, SessionHooks, SignIn } from '@rangefinder-dev/ports';
import { StoreError, VaultError } from '@rangefinder-dev/store';
import type { AppOptions } from './app.js';
import type { PlatformHealthSource } from './platform-app.js';
import { attachTelemetry } from './telemetry-wiring.js';
import { scheduleBackground } from './tenant-background.js';
import { buildTenantRuntime, createTenantHost, type TenantHost } from './tenants.js';

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

/** The server could not start listening. The message is one plain line, safe to show as it is. */
export class StartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartupError';
  }
}

function describeListenError(error: unknown, host: string, port: number): StartupError {
  const code = (error as { code?: string } | null)?.code;
  switch (code) {
    case 'EADDRINUSE':
      return new StartupError(`Cannot start: port ${port} on ${host} is already in use (server.port).`);
    case 'EACCES':
      return new StartupError(`Cannot start: not permitted to listen on port ${port} (server.port).`);
    case 'EADDRNOTAVAIL':
    case 'ENOTFOUND':
      return new StartupError(`Cannot start: ${host} is not an address on this machine (server.host).`);
    default:
      return new StartupError(
        `Cannot start on ${host}:${port}: ${error instanceof Error ? error.message : String(error)}`,
      );
  }
}

export interface StartOptions extends AppOptions {
  /** Where secrets named by the config are read from. Defaults to the process environment. */
  env?: Record<string, string | undefined>;
  /** Where the server says what it is doing on its own, such as a scheduled summary. One line each. */
  log?: (line: string) => void;
  /**
   * Where the server's own metrics, traces and logs go (docs/telemetry.md). Made by the caller from
   * the config (`makeTelemetryHub`); started when the server listens and flushed when it closes.
   * Left out: nothing is measured.
   */
  telemetryHub?: TelemetryHub;
  /** The adapter kinds a `traceparent` is sent to. Default: the hand-off integration. */
  telemetryPropagateTo?: readonly AdapterKind[];
  /** Where tenants' own exporters are set up from their settings (a shared server whose platform file allows it). */
  tenantExporters?: TenantExporterPolicy;
}

/** The platform admin's app, and the one host it answers on (see `createPlatformApp`). */
export interface PlatformServing {
  host: string;
  /** Made once the tenant host exists, since it reports on the tenant host's runtimes. */
  app(health: PlatformHealthSource): { fetch(request: Request, env?: unknown): Response | Promise<Response> };
  /**
   * The editor that lets one tenant's own admins change that tenant's connections, admins, sign-in
   * and modules from the app. Undefined for a tenant that cannot (one listed in the platform file).
   */
  tenantSettings?(tenantId: string): TenantSettingsEditor | undefined;
}

/** The public sign-up app, and the one host it answers on (see `createSignupApp`). */
export interface SignupServing {
  host: string;
  app: { fetch(request: Request, env?: unknown): Response | Promise<Response> };
  /** Called now and then (about hourly) by the server's look through the registry: removes sign-ups that waited too long. */
  housekeeping?: () => Promise<unknown> | unknown;
  /**
   * The sign-in of a tenant whose `identity.kind` is platform: through the platform's own identity,
   * with the people its admins let in. `members` is read on every request.
   */
  tenantSignIn(
    tenant: Tenant,
    members: () => { emails: readonly string[]; domains: readonly string[] },
    sessions?: () => SessionHooks | undefined,
  ): { identity: Identity; signIn: SignIn };
}

/** Many tenants, one deployment: who is served is whatever the registry says, found by host name. */
export interface TenantServing {
  registry: TenantRegistry;
  server: { host: string; port: number };
  /** How many tenants' runtimes are held at once. Default 50. */
  maxHeld?: number;
  /** The platform admin page and API, on their own host. Left out, tenants are managed from the command line alone. */
  platform?: PlatformServing;
  /** Self-service sign-up on its own public host. Left out: tenants are made by a platform admin alone. */
  signup?: SignupServing;
  /**
   * Request limits, outbound and model budgets and the deny list (see PlatformLimits), passed to
   * the tenant host and to every tenant's runtime. `serve --platform` sets them from the platform
   * file (generous defaults unless `limits: off`). Left out: none, as before.
   */
  limits?: PlatformLimits;
  /** Called when the server closes, after every runtime has been let go (to close the registry's store). */
  onClose?: () => void;
}

/**
 * Serves one config file as the one tenant "default" (every request is its), or, given a registry,
 * serves each tenant its own app by the host name of the request.
 */
export async function startServer(
  config: RangefinderConfig | TenantServing,
  options: StartOptions = {},
): Promise<RunningServer> {
  if ('registry' in config) return startTenants(config, options);
  return startSingle(config, options);
}

const DEFAULT_MAX_HELD = 50;

/**
 * A tenant with scheduled work is pinned: it is never let go to make room. So the cap on held
 * runtimes must be above the number of such tenants, or no other tenant could be answered.
 */
export function assertRoomForScheduled(
  tenants: readonly Tenant[],
  maxHeld: number,
  wanted: (tenant: Tenant) => boolean,
): void {
  const scheduled = tenants.filter((tenant) => tenant.status === 'active' && wanted(tenant)).length;
  if (scheduled >= maxHeld) {
    throw new StartupError(
      `Cannot start: ${scheduled} tenant${scheduled === 1 ? ' has' : 's have'} scheduled work, which keeps each of them held in memory, but maxHeld is ${maxHeld}. Set maxHeld above ${scheduled} so that other tenants can still be answered.`,
    );
  }
}

async function startTenants(serving: TenantServing, given: StartOptions): Promise<RunningServer> {
  // Every tenant is checked as the single-tenant server checks its config, before anything listens.
  const listed = await serving.registry.list();
  for (const tenant of listed) {
    assertSafeToServe(tenant.config);
    if (tenant.config.identity.kind === 'platform' && !serving.signup) {
      throw new StartupError(
        `Cannot start: the tenant "${tenant.id}" signs in through the platform (identity.kind platform), which needs signup.enabled in the platform file.`,
      );
    }
  }
  assertRoomForScheduled(listed, serving.maxHeld ?? DEFAULT_MAX_HELD, scheduleBackground().wanted);
  const attached = given.telemetryHub
    ? attachTelemetry(given.telemetryHub, {
        log: given.log,
        registry: serving.registry,
        limits: serving.limits,
      })
    : null;
  const options: StartOptions = attached?.log ? { ...given, log: attached.log } : given;
  const telemetry = given.telemetryHub
    ? {
        hub: given.telemetryHub,
        ...(given.telemetryPropagateTo ? { propagateTo: given.telemetryPropagateTo } : {}),
        ...(given.tenantExporters ? { exporters: given.tenantExporters } : {}),
      }
    : undefined;
  const background = scheduleBackground(options.log ? { log: options.log } : {});
  const platform = serving.platform;
  const tenants: TenantHost = createTenantHost({
    resolver: new HostTenantResolver(serving.registry),
    ...(platform
      ? {
          platform: {
            host: platform.host,
            app: platform.app({ health: (id) => tenants.health(id), quiesce: (id) => tenants.quiesce(id) }),
          },
        }
      : {}),
    ...(serving.signup ? { signup: { host: serving.signup.host, app: serving.signup.app } } : {}),
    ...(serving.signup?.housekeeping ? { housekeeping: { run: serving.signup.housekeeping } } : {}),
    build: (tenant) => {
      assertSafeToServe(tenant.config);
      const editor = platform?.tenantSettings?.(tenant.id);
      return buildTenantRuntime(
        tenant,
        editor ? { ...options, tenantSettings: editor } : options,
        options.log,
        serving.limits,
        serving.signup,
        telemetry,
      );
    },
    ...(serving.maxHeld ? { maxHeld: serving.maxHeld } : {}),
    ...(serving.limits ? { limits: serving.limits } : {}),
    // Each tenant's own schedule, started from its own runtime once the server listens and kept
    // up to date as tenants are added, edited, suspended or removed.
    registry: serving.registry,
    background,
    ...(options.version ? { version: options.version } : {}),
    ...(options.log
      ? {
          logError: (error: unknown) =>
            options.log?.(`A tenant could not be built or answered${whyOf(error)}.`),
        }
      : {}),
  });
  const { host, port } = serving.server;
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: tenants.app.fetch, hostname: host, port }, (info) => {
      const shown = host.includes(':') ? `[${host}]` : host;
      // Only once it is listening: a server that failed to start must not post anything.
      tenants
        .start()
        .catch((error: unknown) =>
          options.log?.(
            `Background work could not start (${error instanceof Error ? error.name : 'error'}). It is tried again every minute, and /readyz answers 503 until it has.`,
          ),
        )
        .finally(() =>
          resolve({
            url: `http://${shown}:${info.port}`,
            close: () =>
              new Promise<void>((done, fail) =>
                server.close(async (error) => {
                  await tenants.close();
                  await attached?.close();
                  serving.onClose?.();
                  if (error) fail(error);
                  else done();
                }),
              ),
          }),
        );
    });
    server.on('error', async (error) => {
      await tenants.close();
      await attached?.close();
      serving.onClose?.();
      reject(describeListenError(error, host, port));
    });
  });
}

async function startSingle(config: RangefinderConfig, given: StartOptions): Promise<RunningServer> {
  assertSafeToServe(config);
  const attached = given.telemetryHub ? attachTelemetry(given.telemetryHub, { log: given.log }) : null;
  const options: StartOptions = attached?.log ? { ...given, log: attached.log } : given;
  const telemetry = given.telemetryHub
    ? {
        hub: given.telemetryHub,
        ...(given.telemetryPropagateTo ? { propagateTo: given.telemetryPropagateTo } : {}),
      }
    : undefined;
  // The store is opened here, before anything listens: one that is configured and cannot be used
  // (no key, the wrong key, a damaged or foreign file) stops start-up with a ConfigError that says so.
  // The config file is the one "default" tenant: every request is its, and is answered through
  // the same path a tenant of a multi-tenant deployment is.
  const tenant = defaultTenant(config, options.env);
  let runtime: ReturnType<typeof buildTenantRuntime>;
  try {
    runtime = buildTenantRuntime(tenant, options, options.log, undefined, undefined, telemetry);
  } catch (error) {
    await attached?.close();
    throw error;
  }
  const { live } = runtime;
  const tenants = createTenantHost({
    resolver: new SingleTenantResolver(tenant),
    build: () => runtime,
    maxHeld: 1,
    // The schedule is the tenant's own, started from its own runtime once the server listens.
    registry: new InMemoryTenantRegistry([tenant]),
    background: scheduleBackground(options.log ? { log: options.log } : {}),
    ...(options.version ? { version: options.version } : {}),
  });
  const app = tenants.app;
  const { host, port } = config.server;
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
      const shown = host.includes(':') ? `[${host}]` : host;
      // Only once it is listening: a server that failed to start must not post anything.
      tenants
        .start()
        .catch((error: unknown) =>
          options.log?.(
            `Background work could not start (${error instanceof Error ? error.name : 'error'}).`,
          ),
        )
        // Listening, and any schedule running, by the time the caller has the server.
        .finally(() => {
          resolve({
            url: `http://${shown}:${info.port}`,
            close: () => {
              return new Promise<void>((done, fail) =>
                server.close((error) => {
                  // Stops the schedule first, then closes the store (closing twice is harmless).
                  void tenants.close().finally(async () => {
                    await attached?.close();
                    live.close();
                    if (error) fail(error);
                    else done();
                  });
                }),
              );
            },
          });
        });
    });
    server.on('error', (error) => {
      live.close();
      void attached?.close();
      reject(describeListenError(error, host, port));
    });
  });
}

/**
 * The kind of failure, and nothing it holds: the class of the error, and the reason or code where the
 * store gives one. What an error says can repeat what was sent, so its words are not copied (a ConfigError, which only names settings, is the exception).
 */
function whyOf(error: unknown): string {
  if (!(error instanceof Error)) return '';
  const detail =
    error instanceof StoreError ? error.reason : error instanceof VaultError ? error.code : undefined;
  // A ConfigError is worded by Rangefinder: it names a setting or a variable, never a value, so it is the one
  // error whose words are written. Kept to one short line.
  const said = error.name === 'ConfigError' ? error.message.replace(/\s+/g, ' ').slice(0, 300) : undefined;
  return ` (${error.name}${detail ? `: ${detail}` : ''}${said ? `: ${said}` : ''})`;
}
