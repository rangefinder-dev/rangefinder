import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { type User, UserSchema } from '@rangefinder-dev/core';
import type {
  Identity,
  IdentityRequest,
  SessionHooks,
  SignIn,
  SignInFailure,
  SignInStep,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { safeReturnTo } from './oidc-sign-in.js';

/*
 * Sign-in for the tenants of a platform that offers self-service sign-up, through the platform's
 * own identity (see docs/multi-tenancy.md, "Self-service sign-up").
 *
 * An identity provider only sends people back to addresses registered with it, and a platform that
 * makes tenants by itself cannot register one address for each. So the provider is only ever
 * visited on the platform's public host. A tenant that needs someone signed in sends the browser
 * there; the public host (already signed in, or signing in) answers with a short-lived token that
 * is signed for that one tenant and that one sign-in attempt, and the browser carries it back to
 * the tenant's own host, which makes its own session cookie. Nothing is kept on the server.
 */

const HANDOFF_SECONDS = 60;
const LOGIN_MINUTES = 10;
/** Browsers keep a cookie of about 4 KB. */
const MAX_COOKIE_VALUE = 3500;
const TENANT = /^[a-z][a-z0-9-]{0,39}$/;

/** Who the person is, as the platform's identity vouched for them. */
export interface HandoffPerson {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
}

const HandoffSchema = z.object({
  /** The tenant this is for. */
  t: z.string(),
  /** The sign-in attempt (the tenant's `state`) this is for. */
  s: z.string(),
  id: z.string().max(500),
  email: z.string().max(254),
  name: z.string().max(500),
  ev: z.boolean(),
  exp: z.number(),
});
const SessionSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  sid: z.string().min(16).max(100).optional(),
  exp: z.number(),
});
const LoginSchema = z.object({ state: z.string(), returnTo: z.string(), exp: z.number() });

export class PlatformSignInConfigError extends Error {}

function checkSecret(secret: string): void {
  if (secret.length < 32) {
    throw new PlatformSignInConfigError(
      `The variable named by signup.secretEnv must hold at least 32 characters (it holds ${secret.length}).`,
    );
  }
}

/** ASCII letters only: Unicode lower-casing turns some look-alikes (the Kelvin sign) into ASCII letters. */
const asciiLower = (text: string): string => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

const keyFor = (secret: string, purpose: string, tenant: string): Buffer =>
  createHmac('sha256', secret)
    .update(`rangefinder platform sign-in v1\u0000${purpose}\u0000tenant:${tenant}`)
    .digest();

function mac(key: Buffer, purpose: string, body: string): string {
  return createHmac('sha256', key).update(`${purpose}.${body}`).digest('base64url');
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function seal(key: Buffer, purpose: string, value: object): string {
  const body = Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${body}.${mac(key, purpose, body)}`;
}

function unseal<T extends { exp: number }>(
  key: Buffer,
  purpose: string,
  text: string,
  schema: z.ZodType<T>,
  now: number,
): T | null {
  const parts = text.split('.');
  if (parts.length !== 2 || text.length > MAX_COOKIE_VALUE + 400) return null;
  const [body, tag] = parts as [string, string];
  if (!same(tag, mac(key, purpose, body))) return null;
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success || parsed.data.exp <= now) return null;
  return parsed.data;
}

/**
 * The public host's half: turns a person it has signed in into a token for one tenant and one
 * attempt. The tenant checks it with the same secret. A token for one tenant is no token at all
 * for another: each tenant's key is derived from the secret and its id.
 */
export class PlatformHandoff {
  readonly #secret: string;
  readonly #now: () => number;

  constructor(secret: string, options: { now?: () => number } = {}) {
    checkSecret(secret);
    this.#secret = secret;
    this.#now = options.now ?? Date.now;
  }

  /** The `code` for `/auth/callback` on the tenant's host. Valid for a minute. */
  issue(tenant: string, state: string, person: HandoffPerson): string {
    return seal(keyFor(this.#secret, 'handoff', tenant), 'handoff', {
      t: tenant,
      s: state,
      id: person.id,
      email: person.email,
      name: person.name,
      ev: person.emailVerified,
      exp: this.#now() + HANDOFF_SECONDS * 1000,
    });
  }
}

export interface TenantPlatformSignInOptions {
  tenant: string;
  secret: string;
  /** Where a browser is sent to be signed in: the public host's `/tenant-signin` address. */
  signInUrl: string;
  /** Whether the tenant is served over https (then cookies are Secure and `__Host-`). */
  secure: boolean;
  sessionHours: number;
  /** The tenant's admins (tier 1): always let in. */
  admins: () => readonly string[];
  /** The addresses and domains the tenant's admins let in. Read on every request, so a change is seen at once. */
  members: () => { emails: readonly string[]; domains: readonly string[] };
  now?: () => number;
  logger?: { warn(message: string): void };
  /** Where this tenant's sessions are kept on the server. Left out: the cookie alone is the session. */
  sessions?: () => SessionHooks | undefined;
}

/**
 * A tenant's sign-in through the platform's identity. Only a person whose email the platform's
 * provider vouches for is let in, and only if the tenant's admins (or the tenant's own list of
 * addresses and domains) let them in. The list is read on every request: taking someone off it ends
 * their access now, not when their session runs out.
 */
export class TenantPlatformSignIn implements Identity, SignIn {
  readonly #o: TenantPlatformSignInOptions;
  readonly #now: () => number;
  readonly #sessionKey: Buffer;
  readonly #handoffKey: Buffer;
  readonly #sessionName: string;
  readonly #loginName: string;

  constructor(options: TenantPlatformSignInOptions) {
    if (!TENANT.test(options.tenant)) {
      throw new PlatformSignInConfigError(
        'The tenant of a sign-in must be a lower case name of letters, digits and hyphens.',
      );
    }
    checkSecret(options.secret);
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#sessionKey = keyFor(options.secret, 'session', options.tenant);
    this.#handoffKey = keyFor(options.secret, 'handoff', options.tenant);
    const suffix = `_${options.tenant.replaceAll('-', '_')}`;
    this.#sessionName = `${options.secure ? '__Host-' : ''}rangefinder_session${suffix}`;
    this.#loginName = `${options.secure ? '__Host-' : ''}rangefinder_login${suffix}`;
  }

  #allowed(email: string): boolean {
    const lower = asciiLower(email);
    if (this.#o.admins().some((one) => asciiLower(one) === lower)) return true;
    const { emails, domains } = this.#o.members();
    if (emails.some((one) => asciiLower(one) === lower)) return true;
    const domain = lower.slice(lower.lastIndexOf('@') + 1);
    return domains.some((one) => asciiLower(one) === domain);
  }

  async identify(request: IdentityRequest): Promise<User | null> {
    try {
      const cookie = readCookie(request.headers.cookie, this.#sessionName);
      if (cookie === null) return null;
      const held = unseal(this.#sessionKey, 'session', cookie, SessionSchema, this.#now());
      if (held === null || !this.#allowed(held.email)) return null;
      if (!this.#standing(held)) return null;
      const user = UserSchema.safeParse({
        id: held.id,
        email: held.email,
        name: held.name,
        emailVerified: true,
      });
      return user.success ? user.data : null;
    } catch {
      return null;
    }
  }

  /** Whether the server still holds this session (see OidcSignIn): with no sessions kept there, the cookie is enough. */
  #standing(held: { sid?: string | undefined; email: string }): boolean {
    const sessions = this.#o.sessions?.();
    if (!sessions) return true;
    if (held.sid === undefined) return false;
    const policy = sessions.policy();
    const verdict = sessions.registry.check(
      held.sid,
      { absoluteMs: policy.hours * 3_600_000, idleMs: policy.idleMinutes * 60_000 },
      new Date(this.#now()),
    );
    return verdict === 'ok' && sessions.admit(held.email);
  }

  currentSession(cookieHeader: string | undefined): string | null {
    try {
      const cookie = readCookie(cookieHeader, this.#sessionName);
      if (cookie === null) return null;
      return unseal(this.#sessionKey, 'session', cookie, SessionSchema, this.#now())?.sid ?? null;
    } catch {
      return null;
    }
  }

  declined(cookieHeader: string | undefined): string | null {
    try {
      const cookie = readCookie(cookieHeader, this.#sessionName);
      if (cookie === null) return null;
      const held = unseal(this.#sessionKey, 'session', cookie, SessionSchema, this.#now());
      return held !== null && !this.#allowed(held.email) ? held.email : null;
    } catch {
      return null;
    }
  }

  async begin(returnTo: string | undefined): Promise<SignInStep> {
    const state = randomBytes(32).toString('base64url');
    const login = seal(this.#sessionKey, 'login', {
      state,
      returnTo: safeReturnTo(returnTo),
      exp: this.#now() + LOGIN_MINUTES * 60_000,
    });
    const url = new URL(this.#o.signInUrl);
    url.searchParams.set('tenant', this.#o.tenant);
    url.searchParams.set('state', state);
    return { redirectTo: url.href, setCookies: [this.#set(this.#loginName, login, LOGIN_MINUTES * 60)] };
  }

  async finish(
    query: { code?: string | undefined; state?: string | undefined; error?: string | undefined },
    cookieHeader: string | undefined,
    context: { userAgent?: string | undefined } = {},
  ): Promise<SignInStep | { failed: SignInFailure; setCookies: string[] }> {
    const clear = [this.#clear(this.#loginName)];
    const fail = (failed: SignInFailure) => ({ failed, setCookies: clear });
    try {
      const raw = readCookie(cookieHeader, this.#loginName);
      const login = raw === null ? null : unseal(this.#sessionKey, 'login', raw, LoginSchema, this.#now());
      if (!login || typeof query.state !== 'string' || !same(query.state, login.state)) {
        return fail('sign-in was not started here, took too long, or was used twice');
      }
      if (query.error !== undefined) return fail('the provider refused the sign-in');
      if (typeof query.code !== 'string' || query.code === '' || query.code.length > 4096) {
        return fail('the provider refused the sign-in');
      }
      const token = unseal(this.#handoffKey, 'handoff', query.code, HandoffSchema, this.#now());
      if (token === null || token.t !== this.#o.tenant || !same(token.s, login.state)) {
        return fail('the provider sent something we would not accept');
      }
      // An address the provider does not vouch for is no address to let in by.
      if (!token.ev) {
        this.#warn('person not allowed in');
        return fail('this account is not allowed in');
      }
      // A verified address that nobody let in gets a session that opens nothing (`identify` asks
      // again on every request) so that the page can say who they signed in as and why they are not in.
      if (!this.#allowed(token.email)) this.#warn('person not allowed in');
      const sessions = this.#o.sessions?.();
      if (sessions && !sessions.admit(token.email)) {
        this.#warn('person not allowed in');
        return fail('this account is not allowed in');
      }
      const hours = sessions ? Math.min(this.#o.sessionHours, sessions.policy().hours) : this.#o.sessionHours;
      const seconds = hours * 3600;
      const sid = sessions ? randomBytes(24).toString('base64url') : undefined;
      const session = seal(this.#sessionKey, 'session', {
        ...(sid ? { sid } : {}),
        id: token.id,
        email: token.email,
        name: token.name,
        exp: this.#now() + seconds * 1000,
      });
      if (session.length > MAX_COOKIE_VALUE) return fail('the provider sent something we would not accept');
      if (sessions && sid) {
        const at = new Date(this.#now());
        try {
          sessions.registry.start({
            sid,
            who: token.id,
            email: token.email,
            name: token.name,
            at: at.toISOString(),
            expiresAt: new Date(at.getTime() + seconds * 1000).toISOString(),
            authTime: at.toISOString(),
            mfa: null,
            agent: context.userAgent ?? null,
          });
        } catch {
          this.#warn('session could not be recorded');
          return fail('the sign-in could not be recorded on the server');
        }
      }
      return {
        redirectTo: login.returnTo,
        setCookies: [this.#set(this.#sessionName, session, seconds), ...clear],
      };
    } catch {
      this.#warn('sign-in failed');
      return fail('the provider sent something we would not accept');
    }
  }

  end(cookieHeader?: string): string[] {
    try {
      const sessions = this.#o.sessions?.();
      const sid = sessions ? this.currentSession(cookieHeader) : null;
      if (sessions && sid) sessions.registry.end(sid, new Date(this.#now()));
    } catch {
      // The cookies are cleared all the same.
    }
    return [this.#clear(this.#sessionName), this.#clear(this.#loginName)];
  }

  #set(name: string, value: string, maxAge: number): string {
    return `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Lax${this.#o.secure ? '; Secure' : ''}`;
  }

  #clear(name: string): string {
    return `${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${this.#o.secure ? '; Secure' : ''}`;
  }

  #warn(reason: string): void {
    try {
      this.#o.logger?.warn(`platform sign-in: ${reason}`);
    } catch {
      // A broken logger must not turn a refusal into a crash.
    }
  }
}

/** The one cookie of that name; two of the same name are ambiguous and so are none. */
function readCookie(header: string | undefined, name: string): string | null {
  if (typeof header !== 'string' || header.length > 8192) return null;
  let found: string | null = null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0 || part.slice(0, at).trim() !== name) continue;
    if (found !== null) return null;
    found = part.slice(at + 1).trim();
  }
  return found === '' ? null : found;
}
