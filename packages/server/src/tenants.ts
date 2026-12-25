import {
  composeLive,
  hostOf,
  type Live,
  type PlatformLimits,
  type Tenant,
  type TenantResolver,
} from '@rangefinder-dev/compose';
import { runInTenant } from '@rangefinder-dev/ports';
import { type Context, Hono } from 'hono';
import { type AppOptions, createApp, DEV_VERSION } from './app.js';

/** What one tenant's requests are answered with. Built from the tenant alone: nothing here is shared. */
export interface TenantRuntime {
  readonly app: { fetch(request: Request, env?: unknown): Response | Promise<Response> };
  readonly live: Live;
}

export interface TenantHostOptions {
  resolver: TenantResolver;
  /** Builds a tenant's runtime. Called once per tenant while it is held, and again after it was let go. */
  build(tenant: Tenant): TenantRuntime | Promise<TenantRuntime>;
  /** How many tenants' runtimes are held at once. Past it, the one idle longest is let go. Default 50. */
  maxHeld?: number;
  /**
   * Request limits at the edge (see PlatformLimits). Left out: none, as before. A tenant over its
   * limit, and a host that is no tenant's, are answered 429 with Retry-After before anything is built.
   */
  limits?: PlatformLimits;
  /** Shown by /healthz. The check needs no tenant. */
  version?: string;
  logError?: (error: unknown) => void;
  /** For tests. */
  now?: () => number;
}

export interface TenantHost {
  readonly app: Hono;
  /** Tenants held now, by id. For tests and for an operator. */
  held(): string[];
  /** Lets go of one tenant's runtime (it was edited, suspended or removed). Closes its store. */
  release(id: string): Promise<void>;
  close(): Promise<void>;
}

interface Held {
  tenant: Tenant;
  runtime: Promise<TenantRuntime>;
  busy: number;
  lastUsed: number;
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
  const logError = options.logError ?? ((error: unknown) => console.error(error));
  const held = new Map<string, Held>();

  const dispose = async (entry: Held): Promise<void> => {
    try {
      (await entry.runtime).live.close();
    } catch {
      // A build that failed has nothing to close.
    }
  };

  /** Makes room for one more: lets go of the idle one used longest ago. False when every one is busy. */
  const makeRoom = (): boolean => {
    if (held.size < maxHeld) return true;
    let oldest: [string, Held] | null = null;
    for (const pair of held) {
      if (pair[1].busy === 0 && (oldest === null || pair[1].lastUsed < oldest[1].lastUsed)) oldest = pair;
    }
    if (oldest === null) return false;
    held.delete(oldest[0]);
    void dispose(oldest[1]);
    return true;
  };

  const app = new Hono();
  app.get('/healthz', (c) => c.json({ status: 'ok', version: options.version ?? DEV_VERSION }));
  app.all('*', async (c) => {
    const tenant = await options.resolver.resolve({
      host: c.req.header('host') ?? new URL(c.req.url).host,
      path: c.req.path,
    });
    if (!tenant) {
      const unknown = options.limits?.admitUnknownHost(hostOf(c.req.header('host') ?? c.req.url));
      if (unknown && !unknown.ok) return tooMany(c, unknown.retryAfterMs);
      return c.json({ error: 'unknown_tenant' }, 404);
    }
    if (tenant.status !== 'active') {
      const stale = held.get(tenant.id);
      if (stale) {
        held.delete(tenant.id);
        void dispose(stale);
      }
      return c.json({ error: 'tenant_suspended' }, 403);
    }
    const admitted = options.limits?.admit(tenant.id);
    if (admitted && !admitted.ok) return tooMany(c, admitted.retryAfterMs);
    let entry = held.get(tenant.id);
    // A tenant edited since it was built is built again from what it is now.
    if (entry && entry.tenant !== tenant) {
      held.delete(tenant.id);
      void dispose(entry);
      entry = undefined;
    }
    if (!entry) {
      if (!makeRoom()) return c.json({ error: 'busy' }, 503);
      const made: Held = {
        tenant,
        runtime: Promise.resolve().then(() => options.build(tenant)),
        busy: 0,
        lastUsed: now(),
      };
      // A build that failed is not kept: the next request tries again.
      made.runtime.catch(() => {
        if (held.get(tenant.id) === made) held.delete(tenant.id);
      });
      held.set(tenant.id, made);
      entry = made;
    }
    entry.busy += 1;
    entry.lastUsed = now();
    try {
      const runtime = await entry.runtime;
      return await runInTenant(tenant.id, () => Promise.resolve(runtime.app.fetch(c.req.raw, c.env)));
    } catch (error) {
      logError(error);
      return c.json({ error: 'tenant_unavailable' }, 503);
    } finally {
      entry.busy -= 1;
    }
  });

  return {
    app,
    held: () => [...held.keys()],
    release: async (id) => {
      const entry = held.get(id);
      if (!entry) return;
      held.delete(id);
      await dispose(entry);
    },
    close: async () => {
      const all = [...held.values()];
      held.clear();
      await Promise.all(all.map(dispose));
    },
  };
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
): TenantRuntime {
  const outbound = limits?.outboundFor(tenant.id);
  const live = composeLive(tenant.config, tenant.env, {
    tenant: tenant.id,
    ...(outbound ? { outbound } : {}),
    ...(log ? { logError: log } : {}),
  });
  const app = createApp(live.deps(), {
    ...appOptions,
    live,
    check: { env: tenant.env, ...appOptions.check },
  });
  return { app, live };
}
