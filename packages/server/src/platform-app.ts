import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import {
  AUDIT_CSV_HEADER,
  auditCsvRow,
  ConfigError,
  isAdmin,
  PLATFORM_AUDIT_ACTIONS,
  type PlatformAdmin,
  type PlatformAdminConfig,
  PlatformAdminError,
  type PlatformAdminErrorCode,
  type PlatformAuditAction,
  type RateLimiter,
  TENANT_ID,
  type TenantQuiesce,
  TokenBucketLimiter,
} from '@rangefinder-dev/compose';
import type {
  PlatformAuditResponse,
  PlatformDataKeyRotation,
  PlatformHealthResponse,
  PlatformMe,
  PlatformTenantsResponse,
} from '@rangefinder-dev/core/model';
import type { Identity, SignIn } from '@rangefinder-dev/ports';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import type { TenantRuntimeHealth } from './tenants.js';

/**
 * The platform admin's app: the one answer on the platform host. It signs platform admins in with
 * its own identity, and lets them manage tenants (create, edit, suspend, resume, delete) and see
 * which are healthy. It reaches no tenant's work: there is no `/api` here, no tenant runtime is
 * built for a request, and nothing it returns holds a tenant's config, settings, secret or key.
 * Every write is the signed-in platform admin's own act, and is recorded in the platform audit log.
 */

export interface PlatformHealthSource {
  /** Ids of the tenants whose runtime is held now, and the health of each. */
  health(id: string): TenantRuntimeHealth;
  /** Holds a tenant still while its data key is changed (the tenant host's `quiesce`). Left out: a data key is not changed from this app. */
  quiesce?: TenantQuiesce['quiesce'];
  /** Lines about the platform as a whole for the health panel (a proxy that sign-up does not know of). Fixed words. Left out: none. */
  notes?: () => string[];
}

export interface PlatformAppOptions {
  admin: PlatformAdmin;
  identity: Identity;
  /** Where Rangefinder signs platform admins in itself (OIDC): the three /auth routes. */
  signIn: SignIn | null;
  /** The platform file's identity and admins: who may use this app. */
  access: Pick<PlatformAdminConfig, 'identity' | 'admins'>;
  adminHost: string;
  health: PlatformHealthSource;
  /** The built web app, served here for the Platform page. Left out: API only. */
  staticDir?: string;
  version?: string;
  logError?: (error: unknown) => void;
  /**
   * A platform admin's first request after this long without one is recorded as a sign-in
   * ("platform.signed-in"). The session is a cookie or a proxy's assertion on every request, so a
   * sign-in is the start of a spell of use, not each request. Default 1 hour.
   */
  signInWindowMs?: number;
  /** How often one admin may change a tenant's data key (it stops the tenant for a moment). Default 6 a minute, burst 3. */
  rotateLimiter?: RateLimiter;
  /** For tests. */
  now?: () => number;
}

type ErrorBody = { error: string; reason?: string; problems?: readonly { path: string; message: string }[] };
type Env = { Variables: { user: { name: string; email: string; emailVerified?: boolean } } };

const STATUS: Record<PlatformAdminErrorCode, 400 | 404 | 409 | 422 | 500> = {
  invalid: 400,
  invalid_config: 422,
  not_found: 404,
  conflict: 409,
  listed_in_file: 409,
  deleted: 409,
  not_deleted: 409,
  confirm_mismatch: 400,
  not_pending: 409,
  pending: 409,
  rotation_failed: 500,
  audit_failed: 500,
};

/** What the Platform page looks for, to know it is on the platform host and not a tenant's. */
export const PLATFORM_META = '<meta name="rangefinder-surface" content="platform">';

export function createPlatformApp(options: PlatformAppOptions): Hono<Env> {
  const { admin, identity, signIn, access, adminHost } = options;
  const logError = options.logError ?? ((error: unknown) => console.error(error));
  const app = new Hono<Env>();
  const now = options.now ?? Date.now;
  const signInWindowMs = options.signInWindowMs ?? 3_600_000;
  /** When each admin (by email, lower case) was last seen. Bounded: a new name past the cap is not remembered. */
  const lastSeen = new Map<string, number>();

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
      strictTransportSecurity: false,
    }),
  );

  /** A request that says it was made by a page of another site (the session is a cookie the browser sends by itself). */
  const fromAnotherSite = (c: Context<Env>): boolean => {
    if ((c.req.header('sec-fetch-site') ?? '').trim().toLowerCase() === 'cross-site') return true;
    const origin = c.req.header('origin');
    if (origin === undefined) return false;
    try {
      return new URL(origin).host.toLowerCase() !== (c.req.header('host') ?? adminHost).toLowerCase();
    } catch {
      return true;
    }
  };

  // Signing in, where Rangefinder does it itself. Outside /platform-api on purpose: nobody is signed in yet.
  if (signIn) {
    const page = (c: Context<Env>, status: 400 | 502, words: string) => {
      c.header('Cache-Control', 'no-store');
      return c.html(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in</title></head><body><p>${words}</p><p><a href="/auth/login">Try again</a></p></body></html>`,
        status,
      );
    };
    const sendOn = (c: Context<Env>, step: { redirectTo: string; setCookies: string[] }) => {
      c.header('Cache-Control', 'no-store');
      for (const cookie of step.setCookies) c.header('Set-Cookie', cookie, { append: true });
      return c.redirect(step.redirectTo, 302);
    };
    app.get('/auth/login', async (c) => {
      try {
        return sendOn(c, await signIn.begin(c.req.query('returnTo')));
      } catch (error) {
        logError(error);
        return page(c, 502, 'The sign-in provider could not be reached. Nothing was changed.');
      }
    });
    app.get('/auth/callback', async (c) => {
      const done = await signIn.finish(
        { code: c.req.query('code'), state: c.req.query('state'), error: c.req.query('error') },
        c.req.header('cookie'),
      );
      if ('failed' in done) {
        for (const cookie of done.setCookies) c.header('Set-Cookie', cookie, { append: true });
        return page(c, 400, `Not signed in: ${done.failed}.`);
      }
      return sendOn(c, done);
    });
    app.post('/auth/logout', (c) => {
      c.header('Cache-Control', 'no-store');
      if (fromAnotherSite(c)) return c.json<ErrorBody>({ error: 'cross_site' }, 403);
      for (const cookie of signIn.end()) c.header('Set-Cookie', cookie, { append: true });
      return c.json({ ok: true });
    });
  }

  // Who is asking, and whether they are a platform admin. Everything under /platform-api needs both.
  app.use('/platform-api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && fromAnotherSite(c)) {
      return c.json<ErrorBody>({ error: 'cross_site' }, 403);
    }
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    const user = await identity.identify({
      headers,
      remoteAddress:
        (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
          ?.remoteAddress ?? '',
    });
    if (!user) {
      return c.json<ErrorBody & { signIn?: true }>(
        { error: 'unauthenticated', ...(signIn ? { signIn: true } : {}) },
        401,
      );
    }
    // Being signed in is not enough: only the platform file's admins, and not a tenant's admin, as such.
    if (!isAdmin(access, user)) return c.json<ErrorBody>({ error: 'forbidden' }, 403);
    c.set('user', user);
    // The start of a spell of use is a sign-in, and is recorded. A log that cannot be written is
    // logged and does not lock the admin out: every write they make is audited on its own.
    const key = user.email.toLowerCase();
    const seen = lastSeen.get(key);
    const at = now();
    if (seen === undefined || at - seen >= signInWindowMs) {
      if (lastSeen.size < 1000 || seen !== undefined) lastSeen.set(key, at);
      try {
        await admin.signedIn({ name: user.name, email: user.email });
      } catch (error) {
        logError(error);
      }
    } else {
      lastSeen.set(key, at);
    }
    await next();
  });
  app.use(
    '/platform-api/*',
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'too_large' }, 413) }),
  );

  const actorOf = (c: Context<Env>) => {
    const user = c.get('user');
    return { name: user.name, email: user.email };
  };
  const jsonBody = async (
    c: Context<Env>,
  ): Promise<{ status: 200; body: unknown } | { status: 400 | 415 }> => {
    if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) return { status: 415 };
    try {
      return { status: 200, body: await c.req.json() };
    } catch {
      return { status: 400 };
    }
  };
  /** Runs one act. A refusal is said in its own plain words; anything else is logged and said in fixed ones. */
  const act = async (c: Context<Env>, run: () => Promise<Response>): Promise<Response> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof PlatformAdminError) {
        if (error.code === 'audit_failed') logError(error);
        return c.json<ErrorBody>(
          {
            error: error.code,
            reason: error.message,
            ...(error.problems.length > 0 ? { problems: error.problems } : {}),
          },
          STATUS[error.code],
        );
      }
      logError(error instanceof ConfigError ? error : new Error('The platform admin could not do that.'));
      return c.json<ErrorBody>({ error: 'unavailable' }, 500);
    }
  };
  const withBody = async (c: Context<Env>, run: (body: unknown) => Promise<Response>): Promise<Response> => {
    const sent = await jsonBody(c);
    if (!('body' in sent)) {
      return sent.status === 415
        ? c.json<ErrorBody>({ error: 'json_needed' }, 415)
        : c.json<ErrorBody>({ error: 'bad_request' }, 400);
    }
    return act(c, () => run(sent.body));
  };
  const idOf = (c: Context<Env>): string | null => {
    const id = c.req.param('id') ?? '';
    return TENANT_ID.test(id) ? id : null;
  };
  const notFound = (c: Context<Env>) => c.json<ErrorBody>({ error: 'not_found' }, 404);

  app.get('/platform-api/me', (c) =>
    c.json<PlatformMe>({
      user: actorOf(c),
      adminHost,
      passableEnv: admin.passable(),
      ...(signIn ? { signOut: true as const } : {}),
    }),
  );

  app.get('/platform-api/tenants', (c) =>
    act(c, async () => c.json<PlatformTenantsResponse>({ tenants: await admin.list() })),
  );

  app.post('/platform-api/tenants', (c) =>
    withBody(c, async (body) => c.json({ tenant: await admin.create(actorOf(c), body) }, 201)),
  );

  app.get('/platform-api/tenants/:id', async (c) => {
    const id = idOf(c);
    if (!id) return notFound(c);
    return act(c, async () => c.json({ tenant: await admin.get(id) }));
  });

  app.patch('/platform-api/tenants/:id', async (c) => {
    const id = idOf(c);
    if (!id) return notFound(c);
    return withBody(c, async (body) => c.json({ tenant: await admin.edit(actorOf(c), id, body) }));
  });

  for (const [verb, run] of [
    ['suspend', (a: PlatformAdmin, c: Context<Env>, id: string) => a.suspend(actorOf(c), id)],
    ['resume', (a: PlatformAdmin, c: Context<Env>, id: string) => a.resume(actorOf(c), id)],
    ['restore', (a: PlatformAdmin, c: Context<Env>, id: string) => a.restore(actorOf(c), id)],
  ] as const) {
    app.post(`/platform-api/tenants/:id/${verb}`, async (c) => {
      const id = idOf(c);
      if (!id) return notFound(c);
      return act(c, async () => c.json({ tenant: await run(admin, c, id) }));
    });
  }

  app.delete('/platform-api/tenants/:id', async (c) => {
    const id = idOf(c);
    if (!id) return notFound(c);
    return withBody(c, async (body) => c.json({ tenant: await admin.remove(actorOf(c), id, body) }));
  });

  app.post('/platform-api/tenants/:id/approve', async (c) => {
    const id = idOf(c);
    if (!id) return notFound(c);
    return act(c, async () => c.json({ tenant: await admin.approve(actorOf(c), id) }));
  });

  app.post('/platform-api/tenants/:id/reject', async (c) => {
    const id = idOf(c);
    if (!id) return notFound(c);
    return act(c, async () => c.json(await admin.reject(actorOf(c), id)));
  });

  const rotateLimiter = options.rotateLimiter ?? new TokenBucketLimiter({ perMinute: 6, burst: 3 });
  // Changes the tenant's own data key. Not a read: the tenant stops answering for a moment, so it is limited and confirmed by its id.
  app.post('/platform-api/tenants/:id/rotate-key', async (c) => {
    const id = idOf(c);
    if (!id) return notFound(c);
    const quiesce = options.health.quiesce;
    return withBody(c, async (body) => {
      const verdict = rotateLimiter.take(c.get('user').email.toLowerCase());
      if (!verdict.ok) {
        c.header('retry-after', String(Math.max(1, Math.ceil(verdict.retryAfterMs / 1000))));
        return c.json<ErrorBody>({ error: 'rate_limited' }, 429);
      }
      const result = await admin.rotateDataKey(actorOf(c), id, body, quiesce ? { quiesce } : undefined);
      return c.json<{ rotation: PlatformDataKeyRotation }>({ rotation: result });
    });
  });

  // What each tenant has used and may use, and a tenant's own limits. Numbers only.
  app.get('/platform-api/usage', (c) => act(c, async () => c.json(await admin.usage())));
  // Where telemetry goes and how sending is going: hosts, counters and fixed words, as recorded.
  app.get('/platform-api/telemetry', (c) => act(c, async () => c.json(admin.telemetry())));
  // The kill switch for one tenant's own exporter: stops it at once, or lets it go again. Audited.
  app.put('/platform-api/telemetry/exporters/:id/suspended', async (c) => {
    const id = idOf(c);
    if (!id) return notFound(c);
    return withBody(c, async (body) => c.json(await admin.setExporterSuspended(actorOf(c), id, body)));
  });
  app.put('/platform-api/tenants/:id/limits', async (c) => {
    const id = idOf(c);
    if (!id) return notFound(c);
    return withBody(c, async (body) => c.json({ usage: await admin.setLimits(actorOf(c), id, body) }));
  });

  // Removes the sign-ups that waited longer than signup.pendingTtlDays for approval. Not tied to a tenant.
  app.post('/platform-api/signups/expire', async (c) =>
    act(c, async () => c.json(await admin.expirePending(actorOf(c)))),
  );

  app.post('/platform-api/tenants/:id/purge', async (c) => {
    const id = idOf(c);
    if (!id) return notFound(c);
    return withBody(c, async (body) => c.json(await admin.purge(actorOf(c), id, body)));
  });

  app.get('/platform-api/health', (c) =>
    act(c, async () => {
      const tenants = await admin.list();
      // A log that cannot be measured leaves the line out; it never fails the health view.
      const audit = await admin.auditStats().catch(() => null);
      return c.json<PlatformHealthResponse>({
        ...(audit ? { audit } : {}),
        notes: options.health.notes?.() ?? [],
        tenants: tenants.map((tenant) => ({
          id: tenant.id,
          status: tenant.status,
          ...options.health.health(tenant.id),
          missingEnv: tenant.env.filter((one) => !one.set).map((one) => one.name),
        })),
      });
    }),
  );

  /** The filters of the audit routes. A filter that is not valid is refused, never dropped: dropping it would show everything. */
  const auditFilter = (
    c: Context<Env>,
  ): { tenant?: string; action?: PlatformAuditAction } | { bad: string } => {
    const tenant = c.req.query('tenant');
    const action = c.req.query('action');
    if (tenant !== undefined && tenant !== '' && !TENANT_ID.test(tenant))
      return { bad: 'That is not a tenant id.' };
    if (
      action !== undefined &&
      action !== '' &&
      !(PLATFORM_AUDIT_ACTIONS as readonly string[]).includes(action)
    ) {
      return { bad: 'That is not a kind of act the log records.' };
    }
    return {
      ...(tenant ? { tenant } : {}),
      ...(action ? { action: action as PlatformAuditAction } : {}),
    };
  };

  app.get('/platform-api/audit', (c) =>
    act(c, async () => {
      const filter = auditFilter(c);
      if ('bad' in filter) return c.json<ErrorBody>({ error: 'invalid', reason: filter.bad }, 400);
      const cursor = c.req.query('cursor');
      if (cursor !== undefined && cursor !== '' && !/^[0-9]{1,15}$/.test(cursor)) {
        return c.json<ErrorBody>({ error: 'invalid', reason: 'That is not a place in the log.' }, 400);
      }
      const limitText = c.req.query('limit');
      if (limitText !== undefined && !/^[0-9]{1,4}$/.test(limitText)) {
        return c.json<ErrorBody>({ error: 'invalid', reason: 'The page size must be a number.' }, 400);
      }
      const page = await admin.auditPage({
        ...filter,
        ...(limitText !== undefined ? { limit: Number(limitText) } : {}),
        ...(cursor ? { before: Number(cursor) } : {}),
      });
      return c.json<PlatformAuditResponse>(page);
    }),
  );

  // The whole log (or the part a filter picks) as a file, written as it is read: the server holds one entry at a time.
  app.get('/platform-api/audit/export', (c) =>
    act(c, async () => {
      const filter = auditFilter(c);
      if ('bad' in filter) return c.json<ErrorBody>({ error: 'invalid', reason: filter.bad }, 400);
      const format = c.req.query('format') ?? 'csv';
      if (format !== 'csv' && format !== 'json') {
        return c.json<ErrorBody>({ error: 'invalid', reason: 'The format is csv or json.' }, 400);
      }
      const entries = admin.auditExport(filter);
      const encoder = new TextEncoder();
      let first = true;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await entries.next();
            if (next.done) {
              if (first) controller.enqueue(encoder.encode(format === 'csv' ? AUDIT_CSV_HEADER : '['));
              if (format === 'json') controller.enqueue(encoder.encode(']\n'));
              controller.close();
              return;
            }
            let text: string;
            if (format === 'csv') text = (first ? AUDIT_CSV_HEADER : '') + auditCsvRow(next.value);
            else text = `${first ? '[\n' : ',\n'}${JSON.stringify(next.value)}`;
            first = false;
            controller.enqueue(encoder.encode(text));
          } catch (error) {
            // Headers are gone: all that can be done is to end the file short and say nothing of why.
            logError(error instanceof ConfigError ? error : new Error('The audit export failed.'));
            controller.error(new Error('The audit export failed.'));
          }
        },
        async cancel() {
          await entries.return(undefined);
        },
      });
      const day = new Date(now()).toISOString().slice(0, 10);
      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="platform-audit-${day}.${format}"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }),
  );

  app.all('/platform-api/*', (c) => c.json<ErrorBody>({ error: 'not_found' }, 404));
  // There is no tenant API here, and no tenant runtime to ask: not even to be told it is missing.
  app.all('/api/*', (c) => c.json<ErrorBody>({ error: 'not_found' }, 404));

  const staticDir = options.staticDir;
  if (staticDir) {
    let indexHtml: string;
    try {
      indexHtml = readFileSync(join(staticDir, 'index.html'), 'utf8').replace(
        '</head>',
        `${PLATFORM_META}</head>`,
      );
    } catch {
      throw new ConfigError(`The web app directory ${staticDir} has no readable index.html`);
    }
    const files = serveStatic({ root: staticDir });
    // The page itself is always the one with the platform marker in it, never the bare file.
    app.use('*', (c, next) => (c.req.path === '/' || c.req.path === '/index.html' ? next() : files(c, next)));
    app.get('*', (c) => {
      const path = c.req.path;
      if (path.startsWith('/assets/') || (/\.[a-z0-9]{2,5}$/i.test(path) && path !== '/index.html')) {
        return c.json<ErrorBody>({ error: 'not_found' }, 404);
      }
      c.header('Cache-Control', 'no-cache');
      return c.html(indexHtml);
    });
  }

  return app;
}
