import { createLocalJWKSet, type JSONWebKeySet, type JWK } from 'jose';
import { z } from 'zod';

/** A real key set is a few kilobytes. Anything larger is not something we should hold or parse. */
export const MAX_JWKS_BYTES = 128 * 1024;
export const MAX_JWKS_KEYS = 50;
/**
 * The key server is asked at most once in this interval, whatever the reason: a routine refresh, a
 * failure being retried, or a token naming a key we have not seen. Without it a flood of forged
 * tokens, each with a made-up key id, would turn every request into a call to the key server.
 */
export const KEY_REFETCH_INTERVAL_MS = 10_000;
/**
 * While the key server is down, keys past their cache time are still used for this long. A short
 * outage then does not sign everyone out, and a key the proxy has withdrawn is not trusted for ever.
 */
export const STALE_KEYS_GRACE_MS = 60 * 60 * 1000;

export type KeyProblem =
  | 'key server unavailable'
  | 'key server answered with an error'
  | 'key set too large'
  | 'key set malformed'
  | 'key set has no usable keys';

export type KeyResolver = ReturnType<typeof createLocalJWKSet>;

const JwksSchema = z.object({ keys: z.array(z.unknown()).max(MAX_JWKS_KEYS) });
const KeySchema = z.looseObject({
  kty: z.enum(['EC', 'RSA', 'OKP']),
  kid: z.string().min(1).max(256).optional(),
});

export interface ProxyKeySetConfig {
  jwksUrl: string;
  jwksCacheSeconds: number;
  timeoutMs: number;
}

export interface ProxyKeySetOptions {
  fetch: typeof fetch;
  now: () => number;
  onProblem: (problem: KeyProblem) => void;
}

/** The proxy's public keys: fetched, checked, cached, and refetched no more often than is polite. */
export class ProxyKeySet {
  readonly #config: ProxyKeySetConfig;
  readonly #options: ProxyKeySetOptions;
  #keys: { resolver: KeyResolver; fetchedAt: number } | null = null;
  #lastAttemptAt: number | null = null;
  #inFlight: Promise<boolean> | null = null;

  constructor(config: ProxyKeySetConfig, options: ProxyKeySetOptions) {
    this.#config = config;
    this.#options = options;
  }

  /** The keys to verify with, or null when there are none we can stand behind. Never throws. */
  async current(): Promise<KeyResolver | null> {
    const fresh = this.#usable(this.#config.jwksCacheSeconds * 1000);
    if (fresh) return fresh;
    await this.#fetchIfDue();
    return this.#usable(this.#config.jwksCacheSeconds * 1000 + STALE_KEYS_GRACE_MS);
  }

  /**
   * A token named a key we do not hold, which is what key rotation looks like. Returns the new keys
   * when a fetch was due and worked, and null otherwise. Never throws.
   */
  async refetchForUnknownKey(): Promise<KeyResolver | null> {
    return (await this.#fetchIfDue()) ? (this.#keys?.resolver ?? null) : null;
  }

  #usable(maxAgeMs: number): KeyResolver | null {
    if (!this.#keys) return null;
    const age = this.#options.now() - this.#keys.fetchedAt;
    // A clock that went backwards is not a reason to trust keys for longer.
    return age >= 0 && age < maxAgeMs ? this.#keys.resolver : null;
  }

  /** True when new keys were stored. Requests that arrive during a fetch share it. */
  #fetchIfDue(): Promise<boolean> {
    if (this.#inFlight) return this.#inFlight;
    const now = this.#options.now();
    if (this.#lastAttemptAt !== null) {
      const since = now - this.#lastAttemptAt;
      if (since >= 0 && since < KEY_REFETCH_INTERVAL_MS) return Promise.resolve(false);
    }
    this.#lastAttemptAt = now;
    this.#inFlight = this.#fetch().finally(() => {
      this.#inFlight = null;
    });
    return this.#inFlight;
  }

  async #fetch(): Promise<boolean> {
    const result = await this.#download();
    if (typeof result === 'string') {
      // The old keys are kept: a bad answer from the key server must not wipe out good ones.
      this.#options.onProblem(result);
      return false;
    }
    this.#keys = { resolver: result, fetchedAt: this.#options.now() };
    return true;
  }

  async #download(): Promise<KeyResolver | KeyProblem> {
    let text: string;
    try {
      const response = await this.#options.fetch(this.#config.jwksUrl, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // A redirect could send us to keys chosen by someone else.
        redirect: 'error',
      });
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        return 'key server answered with an error';
      }
      const declared = Number(response.headers.get('content-length') ?? '0');
      if (declared > MAX_JWKS_BYTES) {
        await response.body?.cancel().catch(() => {});
        return 'key set too large';
      }
      const body = await readCapped(response, MAX_JWKS_BYTES);
      if (body === null) return 'key set too large';
      text = body;
    } catch {
      return 'key server unavailable';
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return 'key set malformed';
    }
    if (isRecord(json) && Array.isArray(json.keys) && json.keys.length > MAX_JWKS_KEYS)
      return 'key set too large';
    const parsed = JwksSchema.safeParse(json);
    if (!parsed.success) return 'key set malformed';

    const keys: JWK[] = [];
    for (const candidate of parsed.data.keys) {
      const key = KeySchema.safeParse(candidate);
      // Shared secrets ("oct") and private keys have no place in a published key set; they are never used.
      if (!key.success || 'd' in key.data) continue;
      keys.push(key.data as JWK);
    }
    if (keys.length === 0) return 'key set has no usable keys';
    try {
      return createLocalJWKSet({ keys } satisfies JSONWebKeySet);
    } catch {
      return 'key set malformed';
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The body as text, or null as soon as it passes the cap, without reading the rest. */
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
