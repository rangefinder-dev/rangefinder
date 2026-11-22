import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Deps } from '@rangefinder-dev/compose';
import {
  type ErrorResponse,
  type MeResponse,
  type SliceDetailResponse,
  type SliceSummary,
  type SlicesResponse,
  sliceProgress,
  stageIndex,
  type User,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { Hono } from 'hono';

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
    const slices = await tracker.listSlices(config.owningTeam ? { owningTeam: config.owningTeam } : {});
    const summaries: SliceSummary[] = await Promise.all(
      slices.map(async (slice) => {
        const [tasks, feature] = await Promise.all([
          tracker.listTasks(slice.key),
          slice.featureKey ? tracker.getFeature(slice.featureKey) : null,
        ]);
        return { ...slice, progress: sliceProgress(tasks), feature };
      }),
    );
    // Nearest to done first: a board is read from the right.
    summaries.sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || a.key.localeCompare(b.key));
    return c.json<SlicesResponse>({ slices: summaries });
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
