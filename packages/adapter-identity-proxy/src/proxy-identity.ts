import { type User, UserSchema } from '@rangefinder-dev/core';
import type { Identity, IdentityRequest } from '@rangefinder-dev/ports';
import { decodeProtectedHeader, errors, type JWTPayload, jwtVerify } from 'jose';
import type { TrustedProxyIdentityConfig } from './config.js';
import { type KeyProblem, type KeyResolver, ProxyKeySet } from './key-set.js';

/** Longer than any real assertion. Checked before anything is decoded, so a huge header costs nothing. */
export const MAX_TOKEN_LENGTH = 16 * 1024;
const MAX_ID_LENGTH = 256;
/** The longest address the email standards allow. */
const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 200;

/**
 * Exactly three base64url parts. Two copies of the header reach us joined with ", ", and that
 * does not fit, so a client cannot slip its own token in beside the proxy's. The signature may be
 * empty here only so that an unsigned token is turned away for its algorithm, by name.
 */
const COMPACT_JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Why nobody was signed in. Fixed strings: nothing from the request is ever part of one. */
export type ProxyRefusal =
  | 'assertion header missing'
  | 'token too long'
  | 'malformed token'
  | 'unsupported algorithm'
  | 'keys unavailable'
  | 'key not found'
  | 'bad signature'
  | 'issuer mismatch'
  | 'audience mismatch'
  | 'token expired'
  | 'token has no expiry'
  | 'token not yet valid'
  | 'token rejected'
  | 'id claim unusable'
  | 'email claim unusable'
  | 'email not verified'
  | 'email domain not allowed';

export interface ProxyIdentityLogger {
  warn(message: string): void;
}

export interface TrustedProxyIdentityOptions {
  fetch?: typeof fetch;
  /** Told, in a short fixed phrase, why a request was not signed in or why keys could not be fetched. */
  logger?: ProxyIdentityLogger;
  /** Milliseconds since the epoch. For tests. */
  now?: () => number;
}

export const LOG_PREFIX = 'trusted-proxy identity: ';

/**
 * Signs people in from the signed assertion an identity-aware proxy adds to each request.
 * Any doubt at all means null. It never throws, and never reads an unsigned header.
 */
export class TrustedProxyIdentity implements Identity {
  readonly #config: TrustedProxyIdentityConfig;
  readonly #keys: ProxyKeySet;
  readonly #logger: ProxyIdentityLogger | undefined;
  readonly #now: () => number;
  readonly #algorithms: ReadonlySet<string>;
  readonly #domains: ReadonlySet<string> | null;

  constructor(config: TrustedProxyIdentityConfig, options: TrustedProxyIdentityOptions = {}) {
    this.#config = config;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
    this.#algorithms = new Set(config.algorithms);
    this.#domains = config.allowedEmailDomains ? new Set(config.allowedEmailDomains) : null;
    this.#keys = new ProxyKeySet(config, {
      fetch: options.fetch ?? fetch,
      now: this.#now,
      onProblem: (problem) => this.#log(problem),
    });
  }

  async identify(request: IdentityRequest): Promise<User | null> {
    let outcome: User | ProxyRefusal;
    try {
      outcome = await this.#identify(request);
    } catch {
      // Nothing here should throw, but if something does the answer is still nobody.
      outcome = 'token rejected';
    }
    if (typeof outcome !== 'string') return outcome;
    this.#log(outcome);
    return null;
  }

  async #identify(request: IdentityRequest): Promise<User | ProxyRefusal> {
    const token = Object.hasOwn(request.headers, this.#config.header)
      ? request.headers[this.#config.header]
      : undefined;
    if (typeof token !== 'string' || token === '') return 'assertion header missing';
    if (token.length > MAX_TOKEN_LENGTH) return 'token too long';
    if (!COMPACT_JWT.test(token)) return 'malformed token';

    // The algorithm is checked against the allow-list before any key is fetched or any signature
    // tried, so junk costs neither a call to the key server nor real CPU. jose checks it again.
    let alg: unknown;
    try {
      alg = decodeProtectedHeader(token).alg;
    } catch {
      return 'malformed token';
    }
    if (typeof alg !== 'string' || !this.#algorithms.has(alg)) return 'unsupported algorithm';

    const keys = await this.#keys.current();
    if (!keys) return 'keys unavailable';

    let verified = await this.#verify(token, keys);
    if (verified === 'key not found') {
      const refreshed = await this.#keys.refetchForUnknownKey();
      if (refreshed) verified = await this.#verify(token, refreshed);
    }
    if (typeof verified === 'string') return verified;
    return this.#toUser(verified);
  }

  async #verify(token: string, keys: KeyResolver): Promise<JWTPayload | ProxyRefusal> {
    const now = this.#now();
    const tolerance = this.#config.clockToleranceSeconds;
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, keys, {
        algorithms: [...this.#algorithms],
        issuer: this.#config.issuer,
        audience: this.#config.audience,
        clockTolerance: tolerance,
        currentDate: new Date(now),
        // A token that never expires would be a permanent pass if it ever leaked.
        requiredClaims: ['exp'],
      }));
    } catch (error) {
      return refusalFor(error);
    }
    // jose checks nbf and exp. A token dated in the future is as suspect as one not yet valid.
    if (payload.iat !== undefined && payload.iat > Math.floor(now / 1000) + tolerance)
      return 'token not yet valid';
    return payload;
  }

  #toUser(payload: JWTPayload): User | ProxyRefusal {
    const id = claim(payload, this.#config.claims.id);
    if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH || CONTROL.test(id)) {
      return 'id claim unusable';
    }
    const email = claim(payload, this.#config.claims.email);
    if (typeof email !== 'string' || email === '' || email.length > MAX_EMAIL_LENGTH || CONTROL.test(email)) {
      return 'email claim unusable';
    }
    // Where the provider says outright that the address is unconfirmed, it proves nothing about who this is.
    const emailVerified = claim(payload, 'email_verified');
    if (emailVerified === false || emailVerified === 'false') return 'email not verified';
    if (this.#domains) {
      const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
      if (!this.#domains.has(domain)) return 'email domain not allowed';
    }
    const rawName = claim(payload, this.#config.claims.name);
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const usableName = name !== '' && name.length <= MAX_NAME_LENGTH && !CONTROL.test(name);
    const user = UserSchema.safeParse({
      id,
      email,
      name: usableName ? name : email,
      // Only the provider's own outright "true": absent, or anything else, vouches for nothing.
      ...(emailVerified === true ? { emailVerified: true } : {}),
    });
    return user.success ? user.data : 'email claim unusable';
  }

  #log(reason: ProxyRefusal | KeyProblem): void {
    try {
      this.#logger?.warn(`${LOG_PREFIX}${reason}`);
    } catch {
      // A broken logger must not turn a refusal into a crash.
    }
  }
}

/** Own properties only: a claim named "constructor" must not find something on the prototype. */
function claim(payload: JWTPayload, name: string): unknown {
  return Object.hasOwn(payload, name) ? payload[name] : undefined;
}

function refusalFor(error: unknown): ProxyRefusal {
  if (error instanceof errors.JWTExpired) return 'token expired';
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.claim === 'iss') return 'issuer mismatch';
    if (error.claim === 'aud') return 'audience mismatch';
    if (error.claim === 'nbf') return 'token not yet valid';
    if (error.claim === 'exp') return 'token has no expiry';
    return 'token rejected';
  }
  if (error instanceof errors.JWSSignatureVerificationFailed) return 'bad signature';
  if (error instanceof errors.JWKSNoMatchingKey) return 'key not found';
  // Several keys fit and the token does not say which: we do not guess.
  if (error instanceof errors.JWKSMultipleMatchingKeys) return 'key not found';
  if (error instanceof errors.JOSEAlgNotAllowed) return 'unsupported algorithm';
  if (error instanceof errors.JWSInvalid || error instanceof errors.JWTInvalid) return 'malformed token';
  return 'token rejected';
}
