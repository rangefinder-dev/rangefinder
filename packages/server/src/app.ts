import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Deps } from '@rangefinder-dev/compose';
import type {
  ErrorResponse,
  MeResponse,
  SliceDetailResponse,
  SlicesResponse,
  User,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { listSliceSummaries } from './slices.js';

export interface AppOptions {
  /** Directory holding the built web app. When absent, only the API is served. */
  staticDir?: string;
  logError?: (error: unknown) => void;
}

type Env = { Variables: { user: User }; Bindings: { incoming?: { socket?: { remoteAddress?: string } } } };

export function createApp(deps: Deps, options: AppOptions = {}): Hono<Env> {
  const { tracker, identity, config } = deps;
  const logError = options.logError ?? ((error: unknown) => console.error(error));
  const app = new Hono<Env>();

  app.onError((error, c) => {
    if (error instanceof PortUnavailableError) {
      return c.json<ErrorResponse>({ error: `${error.port}_unavailable` }, 502);
    }
    logError(error);
    return c.json<ErrorResponse>({ error: 'internal' }, 500);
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
    }),
  );

  app.get('/healthz', (c) => c.json({ status: 'ok' }));

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    const user = await identity.identify({
      headers,
      remoteAddress: c.env?.incoming?.socket?.remoteAddress ?? '',
    });
    if (!user) return c.json<ErrorResponse>({ error: 'unauthenticated' }, 401);
    c.set('user', user);
    await next();
  });

  app.get('/api/me', (c) => c.json<MeResponse>({ user: c.get('user'), modules: config.modules }));

  app.get('/api/slices', async (c) => {
    return c.json<SlicesResponse>({ slices: await listSliceSummaries(deps) });
  });

  app.get('/api/slices/:key', async (c) => {
    const key = c.req.param('key');
    const slice = await tracker.getSlice(key);
    if (!slice) return c.json<ErrorResponse>({ error: 'slice_not_found', key }, 404);
    const [tasks, feature] = await Promise.all([
      tracker.listTasks(slice.key),
      slice.featureKey ? tracker.getFeature(slice.featureKey) : null,
    ]);
    return c.json<SliceDetailResponse>({ slice, feature, tasks });
  });

  app.all('/api/*', (c) => c.json<ErrorResponse>({ error: 'not_found' }, 404));

  const staticDir = options.staticDir;
  if (staticDir) {
    app.use('*', serveStatic({ root: staticDir }));
    // Client-side routes: anything that is not a file is the app itself.
    app.get('*', async (c) => c.html(await readFile(join(staticDir, 'index.html'), 'utf8')));
  }

  return app;
}
