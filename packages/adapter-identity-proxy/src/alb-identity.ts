import { createPublicKey, type KeyObject, verify } from 'node:crypto';
import type { User } from '@rangefinder-dev/core';
import type { Identity, IdentityRequest } from '@rangefinder-dev/ports';
import type { JWTPayload } from 'jose';
import { type AwsAlbIdentityConfig, regionOfLoadBalancer } from './alb-config.js';
import { type ClaimRefusal, userFromClaims } from './claims.js';

const MAX_TOKEN_LENGTH = 16 * 1024;
const MAX_KEY_BYTES = 4096;
/** Most keys kept at once. An ALB has a handful: more is somebody trying to fill the cache. */
const MAX_KEYS_KEPT = 20;
/** The key server is asked at most this often for a key it has not been asked for, whatever the reason. */
const KEY_FETCH_INTERVAL_MS = 5000;
/** A key id as AWS makes them: a UUID. Anything else never becomes part of an address. */
const KEY_ID = /^[A-Za-z0-9-]{1,64}$/;
/** Standard or URL-safe base64, with or without padding: what the ALB sends, and what a real JWT is. */
const SEGMENT = /^[A-Za-z0-9_+/-]+={0,2}$/;
const LOG_PREFIX = 'aws-alb identity: ';

export type AlbRefusal =
  | ClaimRefusal
  | 'assertion header missing'
  | 'token too long'
  | 'malformed token'
  | 'unsupported algorithm'
  | 'signer mismatch'
  | 'client mismatch'
  | 'key id unusable'
  | 'key unavailable'
  | 'bad signature'
  | 'issuer mismatch'
  | 'token expired'
  | 'token has no expiry'
  | 'token not yet valid'
  | 'token rejected';

export interface AwsAlbIdentityOptions {
  fetch?: typeof fetch;
  logger?: { warn(message: string): void };
  /** Milliseconds since the epoch. For tests. */
  now?: () => number;
  /** The group names the config's roles mention: only these are kept on the person. */
  keepGroups?: ReadonlySet<string>;
}

/**
 * Signs people in from the assertion an AWS Application Load Balancer adds after its own OIDC
 * sign-in. The signature is checked against the public key AWS publishes for the key id in the
 * token, and the token must name the load balancer in the config as its signer. Any doubt means null.
 */
export class AwsAlbIdentity implements Identity {
  readonly #config: AwsAlbIdentityConfig;
  readonly #fetch: typeof fetch;
  readonly #logger: AwsAlbIdentityOptions['logger'];
  readonly #now: () => number;
  readonly #region: string;
  readonly #domains: ReadonlySet<string> | null;
  readonly #keepGroups: ReadonlySet<string> | undefined;
  readonly #keys = new Map<string, { key: KeyObject; at: number }>();
  readonly #inFlight = new Map<string, Promise<KeyObject | null>>();
  #lastFetchAt: number | null = null;

  constructor(config: AwsAlbIdentityConfig, options: AwsAlbIdentityOptions = {}) {
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#logger = options.logger;
    this.#now = options.now ?? Date.now;
    this.#keepGroups = options.keepGroups;
    this.#region = regionOfLoadBalancer(config.loadBalancerArn);
    this.#domains = config.allowedEmailDomains ? new Set(config.allowedEmailDomains) : null;
  }

  async identify(request: IdentityRequest): Promise<User | null> {
    let outcome: User | AlbRefusal;
    try {
      outcome = await this.#identify(request);
    } catch {
      outcome = 'token rejected';
    }
    if (typeof outcome !== 'string') return outcome;
    try {
      this.#logger?.warn(`${LOG_PREFIX}${outcome}`);
    } catch {
      // A broken logger must not turn a refusal into a crash.
    }
    return null;
  }

  async #identify(request: IdentityRequest): Promise<User | AlbRefusal> {
    const token = Object.hasOwn(request.headers, this.#config.header)
      ? request.headers[this.#config.header]
      : undefined;
    if (typeof token !== 'string' || token === '') return 'assertion header missing';
    if (token.length > MAX_TOKEN_LENGTH) return 'token too long';
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((part) => !SEGMENT.test(part))) return 'malformed token';
    const [head, body, signature] = parts as [string, string, string];

    const header = decodeObject(head);
    const payload = decodeObject(body);
    const sig = Buffer.from(signature, 'base64');
    if (!header || !payload || sig.length !== 64) return 'malformed token';

    // Before any key is asked for: only our own load balancer's tokens are worth a call to AWS.
    if (header.alg !== 'ES256') return 'unsupported algorithm';
    if (header.signer !== this.#config.loadBalancerArn) return 'signer mismatch';
    if (this.#config.clientId !== undefined && header.client !== this.#config.clientId)
      return 'client mismatch';
    const kid = header.kid;
    if (typeof kid !== 'string' || !KEY_ID.test(kid)) return 'key id unusable';

    const key = await this.#key(kid);
    if (!key) return 'key unavailable';
    // The ALB signs the text as it sends it, padding and all. A real JWT would be signed unpadded.
    const asSent = `${head}.${body}`;
    const unpadded = `${strip(head)}.${strip(body)}`;
    const good = [asSent, unpadded].some(
      (text, index) => (index === 0 || text !== asSent) && ok(text, sig, key),
    );
    if (!good) return 'bad signature';

    const refusal = this.#claimsRefusal(payload);
    if (refusal) return refusal;
    return userFromClaims(payload, {
      claims: this.#config.claims,
      domains: this.#domains,
      keepGroups: this.#keepGroups,
      textTrueCounts: true,
    });
  }

  #claimsRefusal(payload: JWTPayload): AlbRefusal | null {
    const now = Math.floor(this.#now() / 1000);
    const tolerance = this.#config.clockToleranceSeconds;
    if (payload.iss !== this.#config.issuer) return 'issuer mismatch';
    if (typeof payload.exp !== 'number') return 'token has no expiry';
    if (payload.exp + tolerance <= now) return 'token expired';
    if (typeof payload.nbf === 'number' && payload.nbf > now + tolerance) return 'token not yet valid';
    if (typeof payload.iat === 'number' && payload.iat > now + tolerance) return 'token not yet valid';
    return null;
  }

  async #key(kid: string): Promise<KeyObject | null> {
    const held = this.#keys.get(kid);
    const now = this.#now();
    if (held && now - held.at >= 0 && now - held.at < this.#config.keyCacheSeconds * 1000) return held.key;
    const running = this.#inFlight.get(kid);
    if (running) return running;
    if (this.#lastFetchAt !== null) {
      const since = now - this.#lastFetchAt;
      // Too soon after the last ask: an old key is still better than none, a new one has to wait.
      if (since >= 0 && since < KEY_FETCH_INTERVAL_MS) return held?.key ?? null;
    }
    this.#lastFetchAt = now;
    const fetching = this.#download(kid)
      .then((key) => {
        if (key) {
          if (this.#keys.size >= MAX_KEYS_KEPT && !this.#keys.has(kid)) {
            const oldest = this.#keys.keys().next().value;
            if (oldest !== undefined) this.#keys.delete(oldest);
          }
          this.#keys.set(kid, { key, at: this.#now() });
        }
        return key ?? held?.key ?? null;
      })
      .finally(() => this.#inFlight.delete(kid));
    this.#inFlight.set(kid, fetching);
    return fetching;
  }

  async #download(kid: string): Promise<KeyObject | null> {
    try {
      const response = await this.#fetch(
        `https://public-keys.auth.elb.${this.#region}.amazonaws.com/${kid}`,
        {
          method: 'GET',
          signal: AbortSignal.timeout(this.#config.timeoutMs),
          // A redirect could send us to a key chosen by someone else.
          redirect: 'error',
        },
      );
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        return null;
      }
      const text = await readCapped(response, MAX_KEY_BYTES);
      if (text === null) return null;
      const key = createPublicKey(text);
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
        return null;
      return key;
    } catch {
      return null;
    }
  }
}

function strip(segment: string): string {
  return segment.replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_');
}

function ok(text: string, signature: Buffer, key: KeyObject): boolean {
  try {
    return verify('sha256', Buffer.from(text), { key, dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    return false;
  }
}

function decodeObject(segment: string): JWTPayload | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, 'base64').toString('utf8'));
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as JWTPayload)
      : null;
  } catch {
    return null;
  }
}

async function readCapped(response: Response, maxBytes: number): Promise<string | null> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
