import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import {
  ConfigError,
  PlatformAdminError,
  type PlatformTenantRegistry,
  type RateLimiter,
  SignupError,
  type SignupRefusalCode,
  TENANT_ID,
  type TenantSignup,
  TokenBucketLimiter,
} from '@rangefinder-dev/compose';
import type { Identity, SignIn } from '@rangefinder-dev/ports';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import type { ProxyWatch } from './proxy-watch.js';

/**
 * The public sign-up host's app: a person signs in with the platform's identity, picks a name and an
 * address, and gets a tenant of their own with themselves as its first admin. It also carries the
 * sign-in of those tenants (`/tenant-signin`): the identity provider is only ever visited here, and
 * a tenant's own host gets a short token that is good for that tenant and that one attempt.
 *
 * It reaches no tenant's work and reads no tenant's settings. What it says of other tenants is
 * "available" or "not available", never why.
 */

export interface SignupAppOptions {
  signup: TenantSignup;
  registry: PlatformTenantRegistry;
  /** Who is signed in on this host: the platform's identity. */
  identity: Identity;
  /** Where Rangefinder signs people in itself (OIDC): the three /auth routes. */
  signIn: SignIn | null;
  /** Makes the token a tenant's host takes in place of an identity provider's answer (`PlatformHandoff`). */
  handoff: {
    issue(
      tenant: string,
      state: string,
      person: { id: string; email: string; name: string; emailVerified: boolean },
    ): string;
  };
  /** At least 32 characters: signs the form's CSRF token. */
  secret: string;
  /** The one host this app answers on. */
  host: string;
  scheme: 'https' | 'http';
  /** Reverse proxies that add to X-Forwarded-For: the client is the Nth from the right. 0: the socket's address. */
  trustedProxyHops?: number;
  /** With `trustedProxyHops` 0: told of each request, to notice a proxy the setting does not know of. Never reads or keeps an address. */
  proxyWatch?: ProxyWatch;
  staticDir?: string;
  version?: string;
  logError?: (error: unknown) => void;
  /** Replaces a limiter, for tests. */
  limiters?: Partial<SignupLimiters>;
  now?: () => number;
}

export interface SignupLimiters {
  /** Looking at an address, by client address. */
  slugByIp: RateLimiter;
  /** Looking at an address, by person. */
  slugByPerson: RateLimiter;
  /** Asking for a tenant, by client address. */
  signupByIp: RateLimiter;
  /** Asking for a tenant, by person. */
  signupByPerson: RateLimiter;
  /** Asking for a tenant, everyone together: a flood from many addresses is still a flood. */
  signupAll: RateLimiter;
  /** Starting a sign-in or a hand-off, by client address. */
  authByIp: RateLimiter;
}

/** What each limit is, a minute. Documented in docs/multi-tenancy.md. */
export function defaultSignupLimiters(now?: () => number): SignupLimiters {
  const clock = now ? { now } : {};
  return {
    slugByIp: new TokenBucketLimiter({ perMinute: 60, burst: 20, ...clock }),
    slugByPerson: new TokenBucketLimiter({ perMinute: 30, burst: 15, ...clock }),
    signupByIp: new TokenBucketLimiter({ perMinute: 6, burst: 3, ...clock }),
    signupByPerson: new TokenBucketLimiter({ perMinute: 3, burst: 3, ...clock }),
    signupAll: new TokenBucketLimiter({ perMinute: 60, burst: 20, ...clock }),
    authByIp: new TokenBucketLimiter({ perMinute: 30, burst: 15, ...clock }),
  };
}

/** What the sign-up page looks for, to know it is on the sign-up host and not a tenant's. */
export const SIGNUP_META = '<meta name="rangefinder-surface" content="signup">';

type Person = { id: string; name: string; email: string; emailVerified?: boolean };
type Env = { Variables: { person: Person } };
type ErrorBody = { error: string; reason?: string; signIn?: true };

const REFUSAL_STATUS: Record<SignupRefusalCode, 400 | 403 | 409 | 503> = {
  email_not_verified: 403,
  email_domain: 403,
  invalid: 400,
  unavailable: 409,
  quota_total: 403,
  quota_person: 403,
  invite_needed: 400,
  invite_wrong: 403,
  audit_failed: 503,
};

/**
 * The rate-limit key for a client address: an IPv4-mapped IPv6 address is the IPv4 address, and an
 * IPv6 address is its /64 (one subscriber is given a whole /64, so a limit on single addresses can
 * be walked round for free). Null when the text is not an address.
 */
export function limitKey(address: string | undefined): string | null {
  if (address === undefined) return null;
  const text = address.trim().replace(/^\[|\]$/g, '');
  const kind = isIP(text);
  if (kind === 4) return text;
  if (kind !== 6) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(text);
  if (mapped?.[1] && isIP(mapped[1]) === 4) return mapped[1];
  const [head = '', tail = ''] = text.split('::');
  const first = head === '' ? [] : head.split(':');
  const last = !text.includes('::') || tail === '' ? [] : tail.split(':');
  const groups = text.includes('::')
    ? [...first, ...Array<string>(Math.max(0, 8 - first.length - last.length)).fill('0'), ...last]
    : first;
  return `${groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group || '0', 16).toString(16))
    .join(':')}::/64`;
}

const CSRF_HOURS = 2;
const STATE = /^[A-Za-z0-9_-]{20,100}$/;

export function createSignupApp(options: SignupAppOptions): Hono<Env> {
  const { signup, registry, identity, signIn, handoff, host, scheme } = options;
  const logError = options.logError ?? ((error: unknown) => console.error(error));
  const now = options.now ?? Date.now;
  const limits: SignupLimiters = { ...defaultSignupLimiters(options.now), ...options.limiters };
  const hops = options.trustedProxyHops ?? 0;
  const app = new Hono<Env>();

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

  const watch = options.proxyWatch;
  if (watch && hops < 1) {
    app.use('*', async (c, next) => {
      const socket =
        (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
          ?.remoteAddress ?? '';
      watch.observe(socket, c.req.header('x-forwarded-for') !== undefined);
      await next();
    });
  }

  /** The client's address: the socket's, or, behind proxies the operator says it runs, from X-Forwarded-For. */
  const clientIp = (c: Context<Env>): string => {
    const socket =
      (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket
        ?.remoteAddress ?? '';
    if (hops < 1) return limitKey(socket) ?? (socket || 'unknown');
    const parts = (c.req.header('x-forwarded-for') ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    // A value that is not an address is not trusted as a key of its own: the connection's is used.
    return limitKey(parts[parts.length - hops]) ?? limitKey(socket) ?? (socket || 'unknown');
  };
  const tooMany = (c: Context<Env>, retryAfterMs: number) => {
    c.header('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
    return c.json<ErrorBody>({ error: 'rate_limited' }, 429);
  };
  /** Spends one from each limiter; the first that is used up answers. Nothing is spent from later ones. */
  const spend = (c: Context<Env>, ...pairs: [RateLimiter, string][]): Response | null => {
    for (const [limiter, key] of pairs) {
      const verdict = limiter.take(key);
      if (!verdict.ok) return tooMany(c, verdict.retryAfterMs);
    }
    return null;
  };

  const fromAnotherSite = (c: Context<Env>): boolean => {
    if ((c.req.header('sec-fetch-site') ?? '').trim().toLowerCase() === 'cross-site') return true;
    const origin = c.req.header('origin');
    if (origin === undefined) return false;
    try {
      return new URL(origin).host.toLowerCase() !== (c.req.header('host') ?? host).toLowerCase();
    } catch {
      return true;
    }
  };

  const csrfFor = (person: Person, expires: number): string =>
    `${expires}.${createHmac('sha256', options.secret).update(`signup csrf\u0000${person.id}\u0000${expires}`).digest('base64url')}`;
  const csrfValid = (person: Person, token: string | undefined): boolean => {
    if (token === undefined) return false;
    const [at, tag] = token.split('.');
    const expires = Number(at);
    if (!tag || !Number.isFinite(expires) || expires <= now()) return false;
    const want = Buffer.from(csrfFor(person, expires));
    const got = Buffer.from(token);
    return want.length === got.length && timingSafeEqual(want, got);
  };

  const page = (c: Context<Env>, status: 200 | 400 | 401 | 404 | 502, words: string, retry?: string) => {
    c.header('Cache-Control', 'no-store');
    return c.html(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in</title></head><body><p>${words}</p>${retry ? `<p><a href="${retry}">Try again</a></p>` : ''}</body></html>`,
      status,
    );
  };

  // Signing in, where Rangefinder does it itself (OIDC). Outside /signup-api: nobody is signed in yet.
  if (signIn) {
    const sendOn = (c: Context<Env>, step: { redirectTo: string; setCookies: string[] }) => {
      c.header('Cache-Control', 'no-store');
      for (const cookie of step.setCookies) c.header('Set-Cookie', cookie, { append: true });
      return c.redirect(step.redirectTo, 302);
    };
    app.get('/auth/login', async (c) => {
      const limited = spend(c, [limits.authByIp, clientIp(c)]);
      if (limited) return limited;
      try {
        return sendOn(c, await signIn.begin(c.req.query('returnTo')));
      } catch (error) {
        logError(error);
        return page(c, 502, 'The sign-in provider could not be reached. Nothing was changed.', '/auth/login');
      }
    });
    app.get('/auth/callback', async (c) => {
      const limited = spend(c, [limits.authByIp, clientIp(c)]);
      if (limited) return limited;
      const done = await signIn.finish(
        { code: c.req.query('code'), state: c.req.query('state'), error: c.req.query('error') },
        c.req.header('cookie'),
      );
      if ('failed' in done) {
        for (const cookie of done.setCookies) c.header('Set-Cookie', cookie, { append: true });
        return page(c, 400, `Not signed in: ${done.failed}.`, '/auth/login');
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

  const who = async (c: Context<Env>): Promise<Person | null> => {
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
    return user
      ? { id: user.id, name: user.name, email: user.email, emailVerified: user.emailVerified === true }
      : null;
  };

  // The tenants' sign-in: the provider is visited here, and the tenant's own host gets a short token.
  app.get('/tenant-signin', async (c) => {
    c.header('Cache-Control', 'no-store');
    const limited = spend(c, [limits.authByIp, clientIp(c)]);
    if (limited) return limited;
    const tenantId = c.req.query('tenant') ?? '';
    const state = c.req.query('state') ?? '';
    if (!TENANT_ID.test(tenantId) || !STATE.test(state)) {
      return page(c, 400, 'That sign-in link is not right. Go back to the page you came from and try again.');
    }
    const person = await who(c);
    if (!person) {
      if (!signIn)
        return page(c, 401, 'You are not signed in. Sign in through your organisation, then try again.');
      const back = `/tenant-signin?tenant=${encodeURIComponent(tenantId)}&state=${encodeURIComponent(state)}`;
      return c.redirect(`/auth/login?returnTo=${encodeURIComponent(back)}`, 302);
    }
    if (!person.emailVerified) {
      return page(
        c,
        400,
        'Your sign-in provider has not confirmed your email address, so you cannot be signed in here.',
      );
    }
    // A tenant that is missing, waiting, suspended or signs in another way all look the same from here.
    const tenant = await registry.get(tenantId);
    const target = tenant?.hosts[0];
    if (tenant?.status !== 'active' || tenant.config.identity.kind !== 'platform' || !target) {
      return page(c, 404, 'There is no place to sign you in to. Go back to the page you came from.');
    }
    const code = handoff.issue(tenant.id, state, {
      id: person.id,
      email: person.email,
      name: person.name,
      emailVerified: true,
    });
    const back = new URL(`${scheme}://${target}/auth/callback`);
    back.searchParams.set('code', code);
    back.searchParams.set('state', state);
    return c.redirect(back.href, 302);
  });

  // The sign-up API. Public: what the page needs before anyone is signed in.
  app.get('/signup-api/info', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({
      mode: signup.config.mode,
      baseDomain: signup.config.baseDomain,
      inviteNeeded: signup.config.mode === 'invite',
      signIn: signIn !== null,
    });
  });

  app.use('/signup-api/*', async (c, next) => {
    if (c.req.path === '/signup-api/info') return next();
    c.header('Cache-Control', 'no-store');
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && fromAnotherSite(c)) {
      return c.json<ErrorBody>({ error: 'cross_site' }, 403);
    }
    const person = await who(c);
    if (!person) {
      return c.json<ErrorBody>(
        { error: 'unauthenticated', ...(signIn ? { signIn: true as const } : {}) },
        401,
      );
    }
    c.set('person', person);
    await next();
  });
  app.use(
    '/signup-api/*',
    bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json({ error: 'too_large' }, 413) }),
  );

  app.get('/signup-api/me', (c) => {
    const person = c.get('person');
    return c.json({
      user: { name: person.name, email: person.email, emailVerified: person.emailVerified === true },
      tenants: signup.mine(person).map((one) => ({ ...one, url: `${scheme}://${one.host}/first-run` })),
      csrf: csrfFor(person, now() + CSRF_HOURS * 3_600_000),
      ...(signIn ? { signOut: true as const } : {}),
    });
  });

  app.get('/signup-api/slug', (c) => {
    const person = c.get('person');
    const limited = spend(c, [limits.slugByIp, clientIp(c)], [limits.slugByPerson, person.id]);
    if (limited) return limited;
    // Yes or no: the answer never says whether "no" is because the address is taken, reserved or waiting.
    const answer = signup.availability(c.req.query('slug'));
    return c.json(answer.available ? { available: true } : answer);
  });

  app.post('/signup-api/signup', async (c) => {
    const person = c.get('person');
    if (!/^application\/json\b/i.test(c.req.header('content-type') ?? '')) {
      return c.json<ErrorBody>({ error: 'json_needed' }, 415);
    }
    if (!csrfValid(person, c.req.header('x-csrf-token'))) {
      return c.json<ErrorBody>(
        { error: 'csrf', reason: 'This page is out of date. Reload it and try again.' },
        403,
      );
    }
    const limited = spend(
      c,
      [limits.signupByIp, clientIp(c)],
      [limits.signupByPerson, person.id],
      [limits.signupAll, 'all'],
    );
    if (limited) return limited;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<ErrorBody>({ error: 'bad_request' }, 400);
    }
    const input = (body ?? {}) as { name?: unknown; slug?: unknown; inviteCode?: unknown };
    try {
      const made = await signup.signUp(person, {
        name: input.name,
        slug: input.slug,
        inviteCode: input.inviteCode,
      });
      return c.json({ tenant: made, url: `${scheme}://${made.host}/first-run` }, 201);
    } catch (error) {
      if (error instanceof SignupError) {
        if (error.code === 'audit_failed') logError(error);
        return c.json<ErrorBody>({ error: error.code, reason: error.message }, REFUSAL_STATUS[error.code]);
      }
      if (error instanceof PlatformAdminError) {
        logError(error);
        return c.json<ErrorBody>({ error: 'unavailable', reason: 'That could not be made just now.' }, 409);
      }
      logError(error instanceof ConfigError ? error : new Error('Sign-up could not make a tenant.'));
      return c.json<ErrorBody>(
        { error: 'unavailable', reason: 'That could not be done just now. Nothing was changed.' },
        500,
      );
    }
  });

  app.all('/signup-api/*', (c) => c.json<ErrorBody>({ error: 'not_found' }, 404));
  // No tenant API and no platform API here, and no tenant runtime to ask.
  app.all('/api/*', (c) => c.json<ErrorBody>({ error: 'not_found' }, 404));
  app.all('/platform-api/*', (c) => c.json<ErrorBody>({ error: 'not_found' }, 404));

  const staticDir = options.staticDir;
  if (staticDir) {
    let indexHtml: string;
    try {
      indexHtml = readFileSync(join(staticDir, 'index.html'), 'utf8').replace(
        '</head>',
        `${SIGNUP_META}</head>`,
      );
    } catch {
      throw new ConfigError(`The web app directory ${staticDir} has no readable index.html`);
    }
    const files = serveStatic({ root: staticDir });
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
