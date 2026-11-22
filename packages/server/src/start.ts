import { serve } from '@hono/node-server';
import { assertSafeToServe, compose, type RangefinderConfig } from '@rangefinder-dev/compose';
import { type AppOptions, createApp } from './app.js';

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

export async function startServer(
  config: RangefinderConfig,
  options: AppOptions = {},
): Promise<RunningServer> {
  assertSafeToServe(config);
  const app = createApp(compose(config), options);
  const { host, port } = config.server;
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
      const shown = host.includes(':') ? `[${host}]` : host;
      resolve({
        url: `http://${shown}:${info.port}`,
        close: () =>
          new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
    server.on('error', reject);
  });
}
