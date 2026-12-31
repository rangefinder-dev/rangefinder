import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { type User, UserSchema } from '@rangefinder-dev/core';
import type {
  Identity,
  IdentityRequest,
  SessionHooks,
  SignIn,
  SignInFailure,
  SignInStep,
} from '@rangefinder-dev/ports';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { z } from 'zod';
import { authTimeOf, mfaVerdict } from './authentication.js';
import { claim, userFromClaims } from './claims.js';
import { ALLOWABLE_ALGORITHMS } from './config.js';
import type { OidcIdentityConfig } from './oidc-config.js';

const LOGIN_MINUTES = 10;
const DISCOVERY_CACHE_MS = 60 * 60 * 1000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_RETURN_TO = 500;
/** Browsers keep a cookie of about 4 KB, name and attributes included. */
const MAX_COOKIE_VALUE = 3500;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export interface OidcSignInSecrets {
  clientSecret: string;
  /** At least 32 characters. Signs the cookies; anyone who has it can be anybody. */
  sessionSecret: string;
  redirectUri: string;
}

export interface OidcSignInOptions {
  fetch?: typeof fetch;
  now?: () => number;
  logger?: { warn(message: string): void };
  /** The group names the config's roles mention: only these are kept on the person and in the cookie. */
  keepGroups?: ReadonlySet<string>;
  /**
   * The tenant these cookies belong to, where one deployment serves several. The cookies' names
   * and the key that signs them both carry it, so a cookie made for one tenant is no cookie at
   * all for another, even when two tenants share a session secret. Left out, or "default": the
   * names and the key are exactly what they were before tenants.
   */
  tenant?: string;
  /**
   * For a deployment that was one config and became a tenant: until this time (milliseconds since
   * the epoch) a session cookie made before it was a tenant, under the old name and the old key,
   * is still accepted, so nobody is signed out by the move. New sessions are made under the
   * tenant's own name and key. Ignored for the default tenant, whose names never changed.
   */
  carryOverUntil?: number;
  /**
   * Where sessions are kept on the server. Given, a cookie is only a pointer to a record there: the
   * session can be listed and ended early, and is held to an idle limit. Left out, the cookie alone
   * is the session and nothing can end it before it runs out (no store configured).
   */
  sessions?: SessionHooks;
}

const DiscoverySchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
});
type Discovery = z.infer<typeof DiscoverySchema>;

const TokenSchema = z.object({
  id_token: z
    .string()
    .min(1)
    .max(32 * 1024),
});

const SessionSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  ev: z.boolean().optional(),
  groups: z.array(z.string().min(1).max(200)).max(100).optional(),
  /** The server-side session this cookie points to, where sessions are kept there. */
  sid: z.string().min(16).max(100).optional(),
  exp: z.number(),
});
const LoginSchema = z.object({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  returnTo: z.string(),
  exp: z.number(),
});

export class OidcConfigError extends Error {}

/**
 * Signs people in with an OpenID Connect provider, and recognises them afterwards by a signed
 * cookie. Nothing is kept on the server: the login cookie holds the one-use values of a sign-in
 * under way, and the session cookie holds who the person is and until when.
 */
export class OidcSignIn implements Identity, SignIn {
  readonly #config: OidcIdentityConfig;
  readonly #secrets: OidcSignInSecrets;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #logger: OidcSignInOptions['logger'];
  readonly #key: Buffer;
  readonly #secure: boolean;
  readonly #sessionName: string;
  readonly #loginName: string;
  readonly #carryOver: { key: Buffer; sessionName: string; until: number } | null;
  readonly #domains: ReadonlySet<string> | null;
  readonly #keepGroups: ReadonlySet<string> | undefined;
  readonly #sessions: SessionHooks | undefined;
  #discovery: { found: Discovery; at: number } | null = null;
  #jwks: { uri: string; resolver: ReturnType<typeof createRemoteJWKSet> } | null = null;

  constructor(config: OidcIdentityConfig, secrets: OidcSignInSecrets, options: OidcSignInOptions = {}) {
    if (secrets.sessionSecret.length < 32) {
      throw new OidcConfigError(
        `The variable named by identity.sessionSecretEnv must hold at least 32 characters (it holds ${secrets.sessionSecret.length}).`,
      );
    }
    this.#config = config;
    this.#secrets = secrets;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#logger = options.logger;
    this.#keepGroups = options.keepGroups;
    this.#sessions = options.sessions;
    const tenant = options.tenant && options.tenant !== 'default' ? options.tenant : null;
    if (tenant !== null && !/^[a-z][a-z0-9-]{0,39}$/.test(tenant)) {
      throw new OidcConfigError(
        'The tenant of a sign-in must be a lower case name of letters, digits and hyphens.',
      );
    }
    this.#key = createHmac('sha256', secrets.sessionSecret)
      .update(
        tenant === null ? 'rangefinder oidc cookies v1' : `rangefinder oidc cookies v1\u0000tenant:${tenant}`,
      )
      .digest();
    this.#secure = secrets.redirectUri.startsWith('https://');
    this.#carryOver =
      tenant !== null && options.carryOverUntil !== undefined
        ? {
            key: createHmac('sha256', secrets.sessionSecret).update('rangefinder oidc cookies v1').digest(),
            sessionName: `${this.#secure ? '__Host-' : ''}rangefinder_session`,
            until: options.carryOverUntil,
          }
        : null;
    const suffix = tenant === null ? '' : `_${tenant.replaceAll('-', '_')}`;
    // "__Host-" tells the browser to refuse the cookie unless it is Secure, on this host only, for every path.
    this.#sessionName = `${this.#secure ? '__Host-' : ''}rangefinder_session${suffix}`;
    this.#loginName = `${this.#secure ? '__Host-' : ''}rangefinder_login${suffix}`;
    this.#domains = config.allowedEmailDomains ? new Set(config.allowedEmailDomains) : null;
  }

  // Who is making a request ---------------------------------------------------------------

  async identify(request: IdentityRequest): Promise<User | null> {
    try {
      const cookie = this.#cookie(request.headers.cookie, this.#sessionName);
      let held = cookie === null ? null : this.#unseal('session', cookie, SessionSchema);
      const old = this.#carryOver;
      if (held === null && cookie === null && old !== null && this.#now() < old.until) {
        // Only when the tenant's own cookie is absent: one that is present and bad is not second-guessed.
        const before = this.#cookie(request.headers.cookie, old.sessionName);
        if (before !== null) held = this.#unseal('session', before, SessionSchema, old.key);
      }
      if (held === null) return null;
      const user = UserSchema.safeParse({
        id: held.id,
        email: held.email,
        name: held.name,
        ...(held.ev === true ? { emailVerified: true } : {}),
        ...(held.groups ? { groups: held.groups } : {}),
      });
      if (!user.success) return null;
      // Narrowing the allowed domains takes effect at once, not when sessions run out.
      if (
        this.#domains &&
        !this.#domains.has(held.email.slice(held.email.lastIndexOf('@') + 1).toLowerCase())
      )
        return null;
      if (this.#sessions && !this.#standing(held)) return null;
      return user.data;
    } catch {
      return null;
    }
  }

  /**
   * Whether the server still holds this session: not ended, not past its lifetime, not idle too
   * long, and its person not deactivated. A cookie from before sessions were kept here has no id
   * and is no session. Anything that goes wrong asking is a no.
   */
  #standing(held: { sid?: string | undefined; email: string }): boolean {
    const sessions = this.#sessions;
    if (!sessions || held.sid === undefined) return false;
    const policy = sessions.policy();
    const verdict = sessions.registry.check(
      held.sid,
      { absoluteMs: policy.hours * 3_600_000, idleMs: policy.idleMinutes * 60_000 },
      new Date(this.#now()),
    );
    return verdict === 'ok' && sessions.admit(held.email);
  }

  /** The value of the session cookie that this request carries, once it is checked to be ours. */
  currentSession(cookieHeader: string | undefined): string | null {
    try {
      const cookie = this.#cookie(cookieHeader, this.#sessionName);
      const held = cookie === null ? null : this.#unseal('session', cookie, SessionSchema);
      return held?.sid ?? null;
    } catch {
      return null;
    }
  }

  // Signing in ----------------------------------------------------------------------------

  async begin(returnTo: string | undefined): Promise<SignInStep> {
    const found = await this.#discover();
    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const url = new URL(found.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.#config.clientId);
    url.searchParams.set('redirect_uri', this.#secrets.redirectUri);
    url.searchParams.set('scope', this.#config.scopes.join(' '));
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
    url.searchParams.set('code_challenge_method', 'S256');
    const login = this.#seal('login', {
      state,
      nonce,
      verifier,
      returnTo: safeReturnTo(returnTo),
      exp: this.#now() + LOGIN_MINUTES * 60_000,
    });
    return {
      redirectTo: url.href,
      // Lax, because the provider sends the browser back with a top-level navigation.
      setCookies: [this.#set(this.#loginName, login, LOGIN_MINUTES * 60)],
    };
  }

  async finish(
    query: { code?: string | undefined; state?: string | undefined; error?: string | undefined },
    cookieHeader: string | undefined,
    context: { userAgent?: string | undefined } = {},
  ): Promise<SignInStep | { failed: SignInFailure; setCookies: string[] }> {
    const clear = [this.#clear(this.#loginName)];
    const fail = (failed: SignInFailure) => ({ failed, setCookies: clear });
    try {
      const raw = this.#cookie(cookieHeader, this.#loginName);
      const login = raw === null ? null : this.#unseal('login', raw, LoginSchema);
      if (!login || typeof query.state !== 'string' || !same(query.state, login.state)) {
        return fail('sign-in was not started here, took too long, or was used twice');
      }
      if (query.error !== undefined) return fail('the provider refused the sign-in');
      if (typeof query.code !== 'string' || query.code === '' || query.code.length > 4096) {
        return fail('the provider refused the sign-in');
      }
      const found = await this.#discover();
      const idToken = await this.#exchange(found, query.code, login.verifier);
      if (idToken === null) return fail('the provider refused the sign-in');
      const payload = await this.#verify(found, idToken, login.nonce);
      if (payload === null) return fail('the provider sent something we would not accept');
      const user = userFromClaims(payload, {
        claims: this.#config.claims,
        domains: this.#domains,
        keepGroups: this.#keepGroups,
      });
      if (typeof user === 'string') {
        this.#warn(user);
        return fail(
          user === 'email domain not allowed' || user === 'email not verified'
            ? 'this account is not allowed in'
            : 'the provider sent something we would not accept',
        );
      }
      // What the provider says about a second factor: refused here where the config requires one.
      const mfa = mfaVerdict(payload, {
        amrValues: this.#config.mfaAmrValues,
        acrValues: this.#config.mfaAcrValues,
      });
      if (this.#config.requireMfa && mfa !== 'asserted') {
        // The reason is kept to which kind of silence it was: never the values the provider sent.
        this.#warn(mfa === 'silent' ? 'no amr or acr claim' : 'amr and acr not among those accepted');
        return fail(
          mfa === 'silent'
            ? 'this sign-in needs a second factor, and the provider did not say that one was used'
            : 'this sign-in needs a second factor, and what the provider said was not one that is accepted',
        );
      }
      if (this.#sessions && !this.#sessions.admit(user.email)) {
        this.#warn('person not allowed in');
        return fail('this account is not allowed in');
      }
      const policy = this.#sessions?.policy();
      const hours = policy ? Math.min(this.#config.sessionHours, policy.hours) : this.#config.sessionHours;
      const seconds = hours * 3600;
      const sid = this.#sessions ? randomBytes(24).toString('base64url') : undefined;
      const session = this.#seal('session', {
        ...(sid ? { sid } : {}),
        id: user.id,
        email: user.email,
        name: user.name,
        ...(user.emailVerified === true ? { ev: true } : {}),
        ...(user.groups ? { groups: user.groups } : {}),
        exp: this.#now() + seconds * 1000,
      });
      // A cookie a browser would drop is a session that silently loses a group, and with it a role.
      if (session.length > MAX_COOKIE_VALUE) return fail('the provider sent something we would not accept');
      if (this.#sessions && sid) {
        const at = new Date(this.#now());
        try {
          this.#sessions.registry.start({
            sid,
            who: user.id,
            email: user.email,
            name: user.name,
            at: at.toISOString(),
            expiresAt: new Date(at.getTime() + seconds * 1000).toISOString(),
            authTime: authTimeOf(payload) ?? at.toISOString(),
            mfa: mfa === 'silent' ? null : mfa === 'asserted',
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
    } catch (error) {
      this.#warn(error instanceof ProviderUnreachable ? 'provider unreachable' : 'sign-in failed');
      return fail(
        error instanceof ProviderUnreachable
          ? 'the provider could not be reached'
          : 'the provider sent something we would not accept',
      );
    }
  }

  end(cookieHeader?: string): string[] {
    // The server's record of the session ends too, where there is one: a cookie kept by someone
    // else is then no session. Failing to say so must not stop the cookies being cleared.
    try {
      const sid = this.#sessions ? this.currentSession(cookieHeader) : null;
      if (sid) this.#sessions?.registry.end(sid, new Date(this.#now()));
    } catch {
      // The cookies are cleared all the same.
    }
    return [
      this.#clear(this.#sessionName),
      this.#clear(this.#loginName),
      ...(this.#carryOver ? [this.#clear(this.#carryOver.sessionName)] : []),
    ];
  }

  // The provider --------------------------------------------------------------------------

  async #discover(): Promise<Discovery> {
    const now = this.#now();
    if (this.#discovery && now - this.#discovery.at >= 0 && now - this.#discovery.at < DISCOVERY_CACHE_MS) {
      return this.#discovery.found;
    }
    const base = this.#config.issuer.replace(/\/+$/, '');
    const text = await this.#get(`${base}/.well-known/openid-configuration`);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('discovery malformed');
    }
    const parsed = DiscoverySchema.safeParse(json);
    if (!parsed.success) throw new Error('discovery malformed');
    const found = parsed.data;
    // A document that names another issuer is not this provider's, whatever address it came from.
    if (found.issuer !== this.#config.issuer) throw new Error('discovery names another issuer');
    const local = new URL(this.#config.issuer).protocol === 'http:';
    for (const address of [found.authorization_endpoint, found.token_endpoint, found.jwks_uri]) {
      const url = new URL(address);
      if (url.protocol !== 'https:' && !(local && url.protocol === 'http:' && url.hostname === 'localhost')) {
        throw new Error('discovery names an address that is not https');
      }
    }
    this.#discovery = { found, at: now };
    return found;
  }

  async #get(address: string): Promise<string> {
    let response: Response;
    try {
      response = await this.#fetch(address, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new ProviderUnreachable();
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      throw new ProviderUnreachable();
    }
    return await readCapped(response);
  }

  async #exchange(found: Discovery, code: string, verifier: string): Promise<string | null> {
    let response: Response;
    try {
      response = await this.#fetch(found.token_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: this.#secrets.redirectUri,
          client_id: this.#config.clientId,
          client_secret: this.#secrets.clientSecret,
          code_verifier: verifier,
        }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw new ProviderUnreachable();
    }
    if (response.status >= 500) {
      await response.body?.cancel().catch(() => {});
      throw new ProviderUnreachable();
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    let json: unknown;
    try {
      json = JSON.parse(await readCapped(response));
    } catch {
      return null;
    }
    const parsed = TokenSchema.safeParse(json);
    return parsed.success ? parsed.data.id_token : null;
  }

  async #verify(found: Discovery, idToken: string, nonce: string) {
    if (!this.#jwks || this.#jwks.uri !== found.jwks_uri) {
      this.#jwks = {
        uri: found.jwks_uri,
        resolver: createRemoteJWKSet(new URL(found.jwks_uri), {
          timeoutDuration: this.#config.timeoutMs,
          [customFetch]: async (url, init) => this.#fetch(url, { ...init, redirect: 'error' }),
        }),
      };
    }
    try {
      const { payload } = await jwtVerify(idToken, this.#jwks.resolver, {
        algorithms: [...ALLOWABLE_ALGORITHMS],
        issuer: this.#config.issuer,
        audience: this.#config.clientId,
        clockTolerance: this.#config.clockToleranceSeconds,
        currentDate: new Date(this.#now()),
        requiredClaims: ['exp'],
      });
      if (!same(String(claim(payload, 'nonce') ?? ''), nonce)) return null;
      // A token made for several audiences must say which of them asked.
      const aud = claim(payload, 'aud');
      if (Array.isArray(aud) && aud.length > 1 && claim(payload, 'azp') !== this.#config.clientId)
        return null;
      return payload;
    } catch {
      return null;
    }
  }

  // Cookies -------------------------------------------------------------------------------

  #seal(purpose: string, value: object): string {
    const body = Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${body}.${this.#mac(purpose, body)}`;
  }

  #unseal<T>(
    purpose: string,
    text: string,
    schema: z.ZodType<T & { exp: number }>,
    key: Buffer = this.#key,
  ): T | null {
    const parts = text.split('.');
    if (parts.length !== 2 || text.length > MAX_COOKIE_VALUE + 400) return null;
    const [body, mac] = parts as [string, string];
    // The purpose is part of what is signed: a login cookie cannot be passed off as a session.
    if (!same(mac, this.#mac(purpose, body, key))) return null;
    let json: unknown;
    try {
      json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success || parsed.data.exp <= this.#now()) return null;
    return parsed.data;
  }

  #mac(purpose: string, body: string, key: Buffer = this.#key): string {
    return createHmac('sha256', key).update(`${purpose}.${body}`).digest('base64url');
  }

  #set(name: string, value: string, maxAgeSeconds: number): string {
    return `${name}=${value}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; SameSite=Lax${this.#secure ? '; Secure' : ''}`;
  }

  #clear(name: string): string {
    return `${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${this.#secure ? '; Secure' : ''}`;
  }

  /** The one cookie of that name; two of the same name are ambiguous and so are none. */
  #cookie(header: string | undefined, name: string): string | null {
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

  #warn(reason: string): void {
    try {
      this.#logger?.warn(`oidc sign-in: ${reason}`);
    } catch {
      // A broken logger must not turn a refusal into a crash.
    }
  }
}

class ProviderUnreachable extends Error {}

/** A path on this site, and nothing a browser could take for another address. */
export function safeReturnTo(value: string | undefined): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_RETURN_TO) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\') || CONTROL.test(value))
    return '/';
  if (value === '/auth' || value.startsWith('/auth/')) return '/';
  return value;
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('too large');
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
