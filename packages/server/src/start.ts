import { serve } from '@hono/node-server';
import { assertSafeToServe, compose, type RangefinderConfig } from '@rangefinder-dev/compose';
import { type AppOptions, createApp } from './app.js';
import { startSchedule } from './schedule.js';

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
  const deps = compose(config, options.env);
  const app = createApp(deps, options);
  const { host, port } = config.server;
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
      const shown = host.includes(':') ? `[${host}]` : host;
      // Only once it is listening: a server that failed to start must not post anything.
      const schedule = startSchedule(deps, options.log ? { log: options.log } : {});
      resolve({
        url: `http://${shown}:${info.port}`,
        close: () => {
          schedule?.stop();
          return new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
        },
      });
    });
    server.on('error', (error) => reject(describeListenError(error, host, port)));
  });
}
