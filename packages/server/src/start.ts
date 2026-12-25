import { serve } from '@hono/node-server';
import {
  assertSafeToServe,
  defaultTenant,
  InMemoryTenantRegistry,
  type RangefinderConfig,
  SingleTenantResolver,
} from '@rangefinder-dev/compose';
import type { AppOptions } from './app.js';
import { scheduleBackground } from './tenant-background.js';
import { buildTenantRuntime, createTenantHost } from './tenants.js';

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
}

export async function startServer(
  config: RangefinderConfig,
  options: StartOptions = {},
): Promise<RunningServer> {
  assertSafeToServe(config);
  // The store is opened here, before anything listens: one that is configured and cannot be used
  // (no key, the wrong key, a damaged or foreign file) stops start-up with a ConfigError that says so.
  // The config file is the one "default" tenant: every request is its, and is answered through
  // the same path a tenant of a multi-tenant deployment is.
  const tenant = defaultTenant(config, options.env);
  const runtime = buildTenantRuntime(tenant, options, options.log);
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
                  void tenants.close().finally(() => {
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
      reject(describeListenError(error, host, port));
    });
  });
}
