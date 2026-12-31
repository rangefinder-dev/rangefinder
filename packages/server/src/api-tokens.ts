import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { Actor, Store, TokenKind, TokenRecord } from '@rangefinder-dev/store';
import { MAX_TOKEN_CIDRS, MAX_TOKEN_LABEL_CHARS, StoreError, TOKEN_KINDS } from '@rangefinder-dev/store';

/**
 * Access tokens for the public read API and for provisioning (docs/api.md). A token is made by an
 * admin, shown once, and only its SHA-256 is kept. It acts as a service principal that cannot
 * write: the scopes below are read-only on purpose, and none of them moves a ticket, merges a
 * pull request or approves anything (docs/design/api-and-scim.md).
 */

/** What an API token may read. Fixed and small: a new scope is a design decision, not a setting. */
export const API_SCOPES = [
  'read:slices',
  'read:board',
  'read:reports',
  'read:releases',
  'read:audit',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

/** What a SCIM token may do: provision people and groups, and nothing else. */
export const SCIM_SCOPES = ['scim:provision'] as const;

export const SCOPES_OF: Readonly<Record<TokenKind, readonly string[]>> = {
  api: API_SCOPES,
  scim: SCIM_SCOPES,
};

export const SCOPE_WORDS: Readonly<Record<string, string>> = {
  'read:slices': 'Read features, slices and their tasks.',
  'read:board': 'Read the board snapshot.',
  'read:reports': 'Read the flow measures and the report.',
  'read:releases': 'Read the release view and what is known of releases.',
  'read:audit': 'Read the history of settings and secrets (never a secret).',
  'scim:provision': 'Provision and deprovision people and groups over SCIM.',
};

/** `rft_` for an API token and `rfs_` for a SCIM token: a prefix a secret scanner can find. */
const PREFIX: Readonly<Record<TokenKind, string>> = { api: 'rft_', scim: 'rfs_' };
const TOKEN_SHAPE = /^rf([ts])_([A-Za-z0-9]{12})_([A-Za-z0-9_-]{43})$/;
const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export const DEFAULT_RATE_PER_MINUTE = 60;
export const MAX_RATE_PER_MINUTE = 6000;

/** Whether a bearer value looks like one of ours (and so is never handed to the sign-in as a credential). */
export const looksLikeToken = (value: string): boolean => TOKEN_SHAPE.test(value);

export const hashToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** A refused request to make, list or revoke a token: a code and a fixed sentence, never a secret. */
export class TokensRequestError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    readonly code: string,
    readonly reason: string,
  ) {
    super(code);
    this.name = 'TokensRequestError';
  }
  get body(): { error: string; reason: string } {
    return { error: this.code, reason: this.reason };
  }
}

// ---------------------------------------------------------------------------------------------
// Source ranges

interface Cidr {
  version: 4 | 6;
  base: bigint;
  bits: number;
}

function v4ToBig(text: string): bigint | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let out = 0n;
  for (const part of parts) {
    if (!/^[0-9]{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out = (out << 8n) | BigInt(n);
  }
  return out;
}

function v6ToBig(text: string): bigint | null {
  let address = text;
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);
  // A tail in dotted form (::ffff:1.2.3.4) is two groups.
  const dot = address.lastIndexOf('.');
  if (dot >= 0) {
    const colon = address.lastIndexOf(':');
    const tail = v4ToBig(address.slice(colon + 1));
    if (tail === null) return null;
    address = `${address.slice(0, colon + 1)}${(tail >> 16n).toString(16)}:${(tail & 0xffffn).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const head = groups(halves[0] ?? '');
  const tail = groups(halves[1] ?? '');
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  let out = 0n;
  for (const group of all) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
    out = (out << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return out;
}

/** An address as a number, with an IPv4-mapped IPv6 address read as the IPv4 one it carries. */
function addressOf(text: string): { version: 4 | 6; value: bigint } | null {
  const kind = isIP(text);
  if (kind === 4) {
    const value = v4ToBig(text);
    return value === null ? null : { version: 4, value };
  }
  if (kind === 6) {
    const value = v6ToBig(text);
    if (value === null) return null;
    if (value >> 32n === 0xffffn) return { version: 4, value: value & 0xffffffffn };
    return { version: 6, value };
  }
  return null;
}

/** "203.0.113.0/24", "2001:db8::/32" or a single address. Null for anything else. */
export function parseCidr(text: string): Cidr | null {
  if (typeof text !== 'string' || text.length > 60) return null;
  const [address = '', length, ...extra] = text.trim().split('/');
  if (extra.length > 0) return null;
  const parsed = addressOf(address);
  if (!parsed) return null;
  const max = parsed.version === 4 ? 32 : 128;
  let bits = max;
  if (length !== undefined) {
    if (!/^[0-9]{1,3}$/.test(length)) return null;
    bits = Number(length);
    if (bits > max) return null;
  }
  const shift = BigInt(max - bits);
  return { version: parsed.version, base: (parsed.value >> shift) << shift, bits };
}

/** Whether `ip` is inside any of the ranges. An address that cannot be read is in none. */
export function inAnyCidr(ip: string, ranges: readonly string[]): boolean {
  const address = addressOf(ip);
  if (!address) return false;
  for (const range of ranges) {
    const cidr = parseCidr(range);
    if (!cidr || cidr.version !== address.version) continue;
    const max = cidr.version === 4 ? 32 : 128;
    const shift = BigInt(max - cidr.bits);
    if (address.value >> shift === cidr.base >> shift) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Making a token

export interface MintRequest {
  kind: TokenKind;
  label: string;
  scopes: readonly string[];
  /** How many days from now it lives: required, 1 to the setting's maximum (365 at most). */
  expiresInDays: number;
  ratePerMinute?: number | undefined;
  cidrs?: readonly string[] | undefined;
}

export interface MintLimits {
  /** The longest life, in days (365 at most). */
  maxDays: number;
  defaultRatePerMinute: number;
  /** The most tokens that may be active at once. */
  maxActive: number;
}

export interface MintedToken {
  /** The whole token: shown once, to the person who made it, and kept nowhere. */
  token: string;
  record: TokenRecord;
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Makes a token and keeps its hash. Throws TokensRequestError for a request that cannot be met. */
export function mintToken(
  store: Store,
  request: MintRequest,
  by: Actor,
  limits: MintLimits,
  now: Date = new Date(),
): MintedToken {
  const kind = request.kind;
  if (!TOKEN_KINDS.includes(kind)) throw new TokensRequestError(400, 'bad_kind', 'The kind is api or scim.');
  const label = typeof request.label === 'string' ? request.label.trim() : '';
  if (label === '' || label.length > MAX_TOKEN_LABEL_CHARS || CONTROL.test(label)) {
    throw new TokensRequestError(
      400,
      'bad_label',
      `A token needs a label of 1 to ${MAX_TOKEN_LABEL_CHARS} characters, to tell it from others.`,
    );
  }
  const allowed = SCOPES_OF[kind];
  const scopes = [...new Set(request.scopes)];
  if (scopes.length === 0 || scopes.some((scope) => typeof scope !== 'string' || !allowed.includes(scope))) {
    throw new TokensRequestError(
      400,
      'bad_scopes',
      `Choose at least one scope, from: ${allowed.join(', ')}.`,
    );
  }
  const maxDays = Math.min(limits.maxDays, 365);
  const days = request.expiresInDays;
  if (!Number.isInteger(days) || days < 1 || days > maxDays) {
    throw new TokensRequestError(
      400,
      'bad_expiry',
      `A token must expire: say in how many days, from 1 to ${maxDays}.`,
    );
  }
  const rate = request.ratePerMinute ?? limits.defaultRatePerMinute;
  if (!Number.isInteger(rate) || rate < 1 || rate > MAX_RATE_PER_MINUTE) {
    throw new TokensRequestError(
      400,
      'bad_rate',
      `The rate is a whole number of requests a minute, from 1 to ${MAX_RATE_PER_MINUTE}.`,
    );
  }
  const cidrs = [...new Set((request.cidrs ?? []).map((one) => (typeof one === 'string' ? one.trim() : '')))];
  if (cidrs.length > MAX_TOKEN_CIDRS || cidrs.some((one) => parseCidr(one) === null)) {
    throw new TokensRequestError(
      400,
      'bad_cidr',
      `Source ranges are addresses or CIDR ranges such as 203.0.113.0/24, at most ${MAX_TOKEN_CIDRS}.`,
    );
  }
  if (store.tokens.countActive(kind, now.toISOString()) >= limits.maxActive) {
    throw new TokensRequestError(
      409,
      'too_many_tokens',
      'The most active tokens is reached: revoke one that is not needed, or wait for one to expire.',
    );
  }
  const id = Array.from(randomBytes(12), (byte) => BASE62[byte % BASE62.length]).join('');
  const token = `${PREFIX[kind]}${id}_${randomBytes(32).toString('base64url')}`;
  const expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString();
  try {
    const record = store.tokens.create(
      { id, kind, label, scopes, hash: hashToken(token), expiresAt, ratePerMinute: rate, cidrs },
      by,
    );
    return { token, record };
  } catch (error) {
    if (error instanceof StoreError && error.reason === 'too-many') {
      throw new TokensRequestError(409, 'too_many_tokens', 'The store holds as many tokens as it may.');
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Recognising a token on a request

export interface RateInfo {
  limit: number;
  remaining: number;
  /** Seconds until the window ends. */
  resetSeconds: number;
}

export type TokenVerdict =
  | { ok: true; token: TokenRecord; rate: RateInfo }
  | {
      ok: false;
      status: 401 | 403 | 429;
      code: string;
      reason: string;
      rate?: RateInfo;
      retryAfterSeconds?: number;
    };

const WINDOW_MS = 60_000;
/** How seldom a token's last use is written: its first use is written at once, and each later one at most this often. */
const TOUCH_EVERY_MS = 60_000;
const MAX_TRACKED = 5000;

export interface TokenAuthorityOptions {
  now?: () => number;
  /** Failed lookups one address may make in a minute before it is answered 429 without a lookup. */
  failuresPerMinute?: number;
}

/**
 * Finds the token a request carries and decides whether it may be used now: known, not revoked, not
 * expired, from an allowed address and under its rate. It says why not in a fixed code and never
 * repeats what was sent.
 */
export class TokenAuthority {
  readonly #now: () => number;
  readonly #failuresPerMinute: number;
  readonly #windows = new Map<string, { start: number; count: number }>();
  readonly #failures = new Map<string, { start: number; count: number }>();
  readonly #touched = new Map<string, number>();

  constructor(options: TokenAuthorityOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#failuresPerMinute = options.failuresPerMinute ?? 30;
  }

  #bump(map: Map<string, { start: number; count: number }>, key: string): { start: number; count: number } {
    const now = this.#now();
    let window = map.get(key);
    if (!window || now - window.start >= WINDOW_MS) window = { start: now, count: 0 };
    map.delete(key);
    map.set(key, window);
    if (map.size > MAX_TRACKED) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    return window;
  }

  authenticate(
    store: Store,
    secret: string,
    context: { ip: string; kind: TokenKind },
  ): TokenVerdict {
    const now = this.#now();
    const shaped = TOKEN_SHAPE.exec(secret);
    // An address that keeps sending tokens that do not exist is slowed before the store is asked.
    const failed = this.#bump(this.#failures, context.ip);
    if (failed.count >= this.#failuresPerMinute) {
      return {
        ok: false,
        status: 429,
        code: 'rate_limited',
        reason: 'Too many requests with a token that is not known. Wait a minute.',
        retryAfterSeconds: Math.max(1, Math.ceil((failed.start + WINDOW_MS - now) / 1000)),
      };
    }
    const unknown: TokenVerdict = {
      ok: false,
      status: 401,
      code: 'invalid_token',
      reason: 'The token is not known.',
    };
    if (!shaped) {
      failed.count += 1;
      return unknown;
    }
    const token = store.tokens.find(hashToken(secret));
    if (!token) {
      failed.count += 1;
      return unknown;
    }
    if (token.revokedAt !== null) {
      return { ok: false, status: 401, code: 'token_revoked', reason: 'The token was revoked.' };
    }
    if (Date.parse(token.expiresAt) <= now) {
      return { ok: false, status: 401, code: 'token_expired', reason: 'The token has expired.' };
    }
    if (token.kind !== context.kind) {
      return {
        ok: false,
        status: 403,
        code: 'token_kind_mismatch',
        reason:
          token.kind === 'scim'
            ? 'A SCIM token may be used only for SCIM.'
            : 'An API token may not be used for SCIM.',
      };
    }
    if (token.cidrs.length > 0 && !inAnyCidr(context.ip, token.cidrs)) {
      return {
        ok: false,
        status: 403,
        code: 'source_not_allowed',
        reason: 'The token may not be used from this address.',
      };
    }
    const window = this.#bump(this.#windows, token.id);
    const resetSeconds = Math.max(1, Math.ceil((window.start + WINDOW_MS - now) / 1000));
    if (window.count >= token.ratePerMinute) {
      return {
        ok: false,
        status: 429,
        code: 'rate_limited',
        reason: 'The token is over its rate. See Retry-After.',
        rate: { limit: token.ratePerMinute, remaining: 0, resetSeconds },
        retryAfterSeconds: resetSeconds,
      };
    }
    window.count += 1;
    return {
      ok: true,
      token,
      rate: { limit: token.ratePerMinute, remaining: token.ratePerMinute - window.count, resetSeconds },
    };
  }

  /** Notes a use: at once the first time, and then no more than once a minute. Never throws. */
  touch(store: Store, token: TokenRecord): void {
    const now = this.#now();
    const last = this.#touched.get(token.id);
    if (token.firstUsedAt !== null && last !== undefined && now - last < TOUCH_EVERY_MS) return;
    if (token.firstUsedAt !== null && last === undefined && token.lastUsedAt !== null) {
      // Written by another process or before a restart: still only once a minute.
      if (now - Date.parse(token.lastUsedAt) < TOUCH_EVERY_MS) {
        this.#touched.set(token.id, now);
        return;
      }
    }
    this.#touched.delete(token.id);
    this.#touched.set(token.id, now);
    if (this.#touched.size > MAX_TRACKED) {
      const oldest = this.#touched.keys().next().value;
      if (oldest !== undefined) this.#touched.delete(oldest);
    }
    try {
      store.tokens.markUsed(token.id, new Date(now).toISOString());
    } catch {
      // A use that cannot be noted does not stop the request: the history is for people, not for the gate.
    }
  }
}

/** The bearer value of an Authorization header, or null. */
export function bearerOf(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer[ \t]+(\S{1,200})[ \t]*$/i.exec(header);
  return match?.[1] ?? null;
}

/** The address a request came from: the socket's, or, behind `hops` proxies you run, the Nth from the right of X-Forwarded-For. */
export function clientAddress(socket: string, forwardedFor: string | undefined, hops: number): string {
  const own = socket.startsWith('::ffff:') && isIP(socket.slice(7)) === 4 ? socket.slice(7) : socket;
  if (hops < 1) return own;
  const parts = (forwardedFor ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const picked = parts[parts.length - hops];
  return picked !== undefined && isIP(picked) !== 0 ? picked : own;
}

/** A token as the page and the command line list it: no hash and no secret. */
export interface TokenView {
  id: string;
  kind: TokenKind;
  label: string;
  scopes: string[];
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  firstUsedAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  ratePerMinute: number;
  cidrs: string[];
  /** One word: active, expired or revoked. */
  state: 'active' | 'expired' | 'revoked';
}

export function viewOf(token: TokenRecord, now: number = Date.now()): TokenView {
  return {
    id: token.id,
    kind: token.kind,
    label: token.label,
    scopes: token.scopes,
    createdAt: token.createdAt,
    createdBy: token.createdBy.email || token.createdBy.name,
    expiresAt: token.expiresAt,
    firstUsedAt: token.firstUsedAt,
    lastUsedAt: token.lastUsedAt,
    revokedAt: token.revokedAt,
    ratePerMinute: token.ratePerMinute,
    cidrs: token.cidrs,
    state: token.revokedAt !== null ? 'revoked' : Date.parse(token.expiresAt) <= now ? 'expired' : 'active',
  };
}
