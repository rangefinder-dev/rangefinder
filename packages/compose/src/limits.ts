import { lookup as dnsLookup } from 'node:dns/promises';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Readable, Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { isInternalAddress } from '@rangefinder-dev/adapter-identity-proxy';
import {
  AgentFailure,
  type AgentRuntime,
  DEFAULT_TENANT_ID,
  type EditRequest,
  type ExploreRequest,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { type AuditLogTerms, SHARED_AUDIT_TERMS } from './audit-log.js';

/*
 * Budgets and network controls for a deployment that serves many tenants (multi-tenancy phase 7).
 * Everything here is in memory and per process, like the rest of the tenant host. A limit that is
 * not set is not applied: the single default tenant is never blocked unless someone configures it.
 */

/** Decides if one more of something may happen now. */
export interface RateLimiter {
  take(key: string): RateVerdict;
  /** What `take` would say now, without spending anything or remembering the key. */
  peek(key: string): RateVerdict;
}
export type RateVerdict = { ok: true } | { ok: false; retryAfterMs: number };

/** A count of work over a window (outbound requests an hour, model calls a day). */
export interface Budget {
  /** Spends `units` for `key`. Refused when that would pass the limit; nothing is spent then. */
  spend(key: string, units?: number): BudgetVerdict;
}
export type BudgetVerdict = { ok: true; remaining: number } | { ok: false; resetInMs: number };

interface BucketOptions {
  /** Steady rate: how many a minute. */
  perMinute: number;
  /** How many at once after a quiet time. Default: the rate for ten seconds, at least 5. */
  burst?: number;
  /** Most keys remembered; past it the least recently used is forgotten. Default 10000. */
  maxKeys?: number;
  now?: () => number;
}

/** A token bucket per key, held in memory. */
export class TokenBucketLimiter implements RateLimiter {
  readonly #perMs: number;
  readonly #burst: number;
  readonly #maxKeys: number;
  readonly #now: () => number;
  readonly #buckets = new Map<string, { tokens: number; at: number }>();

  constructor(options: BucketOptions) {
    this.#perMs = options.perMinute / 60_000;
    this.#burst = options.burst ?? Math.max(5, Math.ceil(options.perMinute / 6));
    this.#maxKeys = options.maxKeys ?? 10_000;
    this.#now = options.now ?? Date.now;
  }

  peek(key: string): RateVerdict {
    const found = this.#buckets.get(key);
    if (!found) return { ok: true };
    const tokens = Math.min(this.#burst, found.tokens + (this.#now() - found.at) * this.#perMs);
    return tokens >= 1 ? { ok: true } : { ok: false, retryAfterMs: Math.ceil((1 - tokens) / this.#perMs) };
  }

  take(key: string): RateVerdict {
    const now = this.#now();
    const found = this.#buckets.get(key);
    const bucket = found ?? { tokens: this.#burst, at: now };
    bucket.tokens = Math.min(this.#burst, bucket.tokens + (now - bucket.at) * this.#perMs);
    bucket.at = now;
    // Re-inserted so that the Map's order is least recently used first.
    this.#buckets.delete(key);
    this.#buckets.set(key, bucket);
    if (this.#buckets.size > this.#maxKeys) {
      const oldest = this.#buckets.keys().next().value;
      if (oldest !== undefined) this.#buckets.delete(oldest);
    }
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryAfterMs: Math.ceil((1 - bucket.tokens) / this.#perMs) };
  }
}

/** A fixed window per key: `limit` units in each `windowMs`, counted from the key's first spend. */
export class WindowBudget implements Budget {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #maxKeys: number;
  readonly #now: () => number;
  readonly #windows = new Map<string, { start: number; used: number }>();
  /** A limit of one key's own, set by a platform admin, in place of the common one. */
  readonly #own = new Map<string, number>();
  #changes = 0;

  constructor(options: { limit: number; windowMs: number; maxKeys?: number; now?: () => number }) {
    this.#limit = options.limit;
    this.#windowMs = options.windowMs;
    this.#maxKeys = options.maxKeys ?? 10_000;
    this.#now = options.now ?? Date.now;
  }

  /** The limit for `key`: its own where one was set, else the common one. */
  limitFor(key: string): number {
    return this.#own.get(key) ?? this.#limit;
  }

  /** Sets a limit for one key alone, or (with undefined) takes it away. What was already spent stays spent. */
  setLimit(key: string, limit: number | undefined): void {
    if (limit === undefined) this.#own.delete(key);
    else this.#own.set(key, limit);
  }

  /** What `key` has spent in the window open now (nothing when it has none), looked at and not changed. */
  usage(key: string): { used: number; limit: number; resetInMs: number | null } {
    const now = this.#now();
    const window = this.#windows.get(key);
    const open = window !== undefined && now - window.start < this.#windowMs;
    return {
      used: open ? window.used : 0,
      limit: this.limitFor(key),
      resetInMs: open ? Math.max(0, window.start + this.#windowMs - now) : null,
    };
  }

  spend(key: string, units = 1): BudgetVerdict {
    const limit = this.limitFor(key);
    const now = this.#now();
    let window = this.#windows.get(key);
    if (!window || now - window.start >= this.#windowMs) window = { start: now, used: 0 };
    this.#windows.delete(key);
    this.#windows.set(key, window);
    if (this.#windows.size > this.#maxKeys) {
      const oldest = this.#windows.keys().next().value;
      if (oldest !== undefined) this.#windows.delete(oldest);
    }
    if (window.used + units > limit) {
      return { ok: false, resetInMs: Math.max(0, window.start + this.#windowMs - now) };
    }
    window.used += units;
    this.#changes += 1;
    return { ok: true, remaining: limit - window.used };
  }

  /** Counts up with every spend, so that a saver can tell nothing changed and write nothing. */
  get changes(): number {
    return this.#changes;
  }

  /** The windows still open now, for saving. A window that has ended is not worth keeping. */
  snapshot(): { key: string; start: number; used: number }[] {
    const now = this.#now();
    const out: { key: string; start: number; used: number }[] = [];
    for (const [key, window] of this.#windows) {
      if (now - window.start < this.#windowMs && window.used > 0) out.push({ key, ...window });
    }
    return out;
  }

  /**
   * Takes back what `snapshot` gave, at start. A window that has ended by now, or a value that makes
   * no sense (a negative count, a start in the future), is left out: a damaged saved value can only
   * cost a tenant its budget back, never take more of it than was spent.
   */
  restore(rows: readonly { key: string; start: number; used: number }[]): void {
    const now = this.#now();
    for (const row of rows) {
      if (!Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.used)) continue;
      if (row.used <= 0 || row.start > now || now - row.start >= this.#windowMs) continue;
      if (this.#windows.has(row.key)) continue;
      this.#windows.set(row.key, { start: row.start, used: Math.min(row.used, this.limitFor(row.key)) });
      if (this.#windows.size > this.#maxKeys) {
        const oldest = this.#windows.keys().next().value;
        if (oldest !== undefined) this.#windows.delete(oldest);
      }
    }
  }
}

export class OutboundRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutboundRefused';
  }
}

/** Addresses a tenant-supplied host may never reach, whatever the tenant. */
export interface DenyOptions {
  /** Host names (exact, lower case) the operator allows although they resolve inside a network. */
  allowHosts?: readonly string[];
  /** Every address a name resolves to. For tests; default is the system resolver. */
  resolve?: (host: string) => Promise<string[]>;
}

const systemResolve = async (host: string): Promise<string[]> =>
  (await dnsLookup(host, { all: true })).map((one) => one.address);

/**
 * Refuses a host that is, or resolves to, a loopback, private, link-local or otherwise non-public
 * address (the ranges `isInternalAddress` knows). Throws OutboundRefused; the message names the
 * host and never anything else.
 *
 * Honest limit: this checks the name, then the connection is made by whoever calls next, which
 * resolves the name again. A name that answers publicly to this check and privately a moment later
 * (DNS rebinding) is not caught by this function alone. `denyingLookup` closes that gap where the
 * caller can give a connection a `lookup` function, and `pinnedFetch` does exactly that for a
 * `fetch`, with no new dependency (the global `fetch` cannot be given one without undici).
 */
export async function assertPublicHost(host: string, options: DenyOptions = {}): Promise<void> {
  const name = bareHost(host);
  if (options.allowHosts?.includes(name)) return;
  await checkedAddresses(name, options);
}

const bareHost = (host: string): string =>
  host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

/**
 * The addresses to connect to for `name`, after the deny list has looked at every one of them.
 * A name the operator allows is resolved but not judged. Throws OutboundRefused.
 */
async function checkedAddresses(name: string, options: DenyOptions): Promise<string[]> {
  const allowed = options.allowHosts?.includes(name) === true;
  if (!allowed && (name === '' || name === 'localhost' || /\.(local|internal|localhost)\.?$/.test(name))) {
    throw new OutboundRefused(`The host ${name || '(none)'} is not a public one.`);
  }
  if (isIP(name) !== 0) {
    if (!allowed && isInternalAddress(name))
      throw new OutboundRefused(`The address ${name} is not a public one.`);
    return [name];
  }
  let addresses: string[];
  try {
    addresses = await (options.resolve ?? systemResolve)(name);
  } catch {
    throw new OutboundRefused(`The host ${name} could not be found.`);
  }
  if (addresses.length === 0 || (!allowed && addresses.some(isInternalAddress))) {
    throw new OutboundRefused(`The host ${name} points inside a network, so it is not reached.`);
  }
  return addresses;
}

/** What `pinnedFetch` may be given: for tests and for a deployment with unusual needs. */
export interface PinOptions {
  /** Makes the request. Default: node's `http.request` or `https.request` by the address's scheme. */
  request?: (options: RequestOptions, onResponse: (response: IncomingMessage) => void) => ClientRequest;
  /** Most redirects followed (each one checked again). Default 5. */
  maxRedirects?: number;
  /**
   * Most bytes of an answer, after it is unpacked. Past it the answer fails as it is read: a server
   * a tenant points us at cannot fill this process's memory with endless data or a compressed
   * bomb. Default `DEFAULT_MAX_RESPONSE_BYTES`.
   */
  maxResponseBytes?: number;
}

/** 64 MiB: far above any answer a tracker, code host, model or sign-in provider gives. */
export const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const NO_BODY = new Set([204, 205, 304]);

/**
 * A `fetch` that closes DNS rebinding without a new dependency. For each request (and each
 * redirect) it resolves the name ONCE with node:dns, has the deny list judge every answer, and then
 * connects to the address it judged: the connection gets a `lookup` that can only answer with that
 * address, while the URL's own name stays in the Host header and as the TLS server name, so
 * certificates are still checked against the name. A second resolution never happens, so a name
 * that changes its answer a moment later changes nothing.
 *
 * What it is not: it does not use HTTP_PROXY or HTTPS_PROXY (node's own `http` does not), it speaks
 * HTTP/1.1 only, it holds a whole request body in memory, and it does not keep connections alive
 * between requests. Where a deployment must go through a proxy, give `guardedFetch` an `inner`
 * fetch instead and the check-then-connect window returns (see docs/operations-multi-tenant.md).
 */
export function pinnedFetch(
  deny: DenyOptions = {},
  pin: PinOptions = {},
  beforeConnect?: () => void,
): typeof fetch {
  const send = (
    url: URL,
    address: string,
    method: string,
    headers: Headers,
    body: Buffer | undefined,
    signal: AbortSignal,
  ): Promise<Response> =>
    new Promise<Response>((resolve, reject) => {
      const family = isIP(address) === 6 ? 6 : 4;
      const out: Record<string, string> = {};
      headers.forEach((value, name) => {
        out[name] = value;
      });
      if (!headers.has('accept-encoding')) out['accept-encoding'] = 'gzip, deflate, br';
      if (body !== undefined && !headers.has('content-length')) out['content-length'] = String(body.length);
      const secure = url.protocol === 'https:';
      const options: RequestOptions = {
        protocol: url.protocol,
        // The name, not the address: it is the Host header and the TLS server name.
        host: bareHost(url.hostname),
        ...(url.port ? { port: Number(url.port) } : {}),
        path: `${url.pathname}${url.search}`,
        method,
        headers: out,
        signal,
        lookup: ((_host: string, lookupOptions: unknown, callback?: unknown) => {
          const done = (typeof lookupOptions === 'function' ? lookupOptions : callback) as (
            error: Error | null,
            address: string | { address: string; family: number }[],
            family?: number,
          ) => void;
          const all =
            typeof lookupOptions === 'object' && (lookupOptions as { all?: boolean } | null)?.all === true;
          if (all) done(null, [{ address, family }]);
          else done(null, address, family);
        }) as RequestOptions['lookup'],
      };
      const make = pin.request ?? (secure ? httpsRequest : httpRequest);
      const clientRequest = make(options, (response) =>
        resolve(toResponse(response, method, pin.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES)),
      );
      clientRequest.on('error', reject);
      if (body !== undefined) clientRequest.write(body);
      clientRequest.end();
    });

  return async (input, init) => {
    const first = new Request(input, init);
    const mode = first.redirect;
    const limit = pin.maxRedirects ?? 5;
    let url = new URL(first.url);
    let method = first.method;
    const headers = new Headers(first.headers);
    let body: Buffer | undefined = first.body ? Buffer.from(await first.arrayBuffer()) : undefined;
    for (let hops = 0; ; hops += 1) {
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new OutboundRefused('Only http and https addresses are called.');
      }
      const name = bareHost(url.hostname);
      const addresses = await checkedAddresses(name, deny);
      beforeConnect?.();
      let response: Response | undefined;
      let failure: unknown;
      for (const address of addresses) {
        try {
          response = await send(url, address, method, headers, body, first.signal);
          break;
        } catch (error) {
          failure = error;
          // Another address is tried only where no connection was made, never after an abort.
          if (first.signal.aborted) throw error;
        }
      }
      if (!response) throw failure instanceof Error ? failure : new TypeError('fetch failed');
      if (!REDIRECTS.has(response.status) || mode === 'manual') return response;
      const location = response.headers.get('location');
      if (location === null) return response;
      await response.body?.cancel().catch(() => undefined);
      if (mode === 'error') throw new TypeError('The server redirected, which is not followed.');
      if (hops >= limit) throw new TypeError('Too many redirects.');
      const next = new URL(location, url);
      if (next.origin !== url.origin) {
        headers.delete('authorization');
        headers.delete('cookie');
      }
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && method === 'POST')
      ) {
        method = 'GET';
        body = undefined;
        headers.delete('content-type');
        headers.delete('content-length');
      }
      url = next;
    }
  };
}

function toResponse(message: IncomingMessage, method: string, maxBytes: number): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    if (Array.isArray(value)) for (const one of value) headers.append(name, one);
    else if (value !== undefined) headers.append(name, value);
  }
  const status = message.statusCode ?? 502;
  const init = { status, statusText: message.statusMessage ?? '', headers };
  if (NO_BODY.has(status) || method === 'HEAD') {
    message.resume();
    return new Response(null, init);
  }
  let stream: Readable = message;
  const encoding = String(message.headers['content-encoding'] ?? '').toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'deflate'
        ? createInflate()
        : encoding === 'br'
          ? createBrotliDecompress()
          : null;
  if (decoder) {
    message.on('error', (error) => decoder.destroy(error));
    stream = message.pipe(decoder);
    headers.delete('content-encoding');
    headers.delete('content-length');
  }
  // The cap counts what is handed on, after unpacking: that is what the caller would hold in memory.
  let seen = 0;
  const capped = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      if (seen > maxBytes) done(new OutboundRefused('The answer is larger than a tenant may be sent.'));
      else done(null, chunk);
    },
  });
  stream.on('error', (error) => capped.destroy(error));
  // The rest of a refused answer is not downloaded.
  capped.on('error', () => {
    stream.destroy();
    message.destroy();
  });
  return new Response(Readable.toWeb(stream.pipe(capped)) as unknown as ReadableStream<Uint8Array>, init);
}

type LookupCallback = (
  error: Error | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;

/**
 * A `lookup` function for a connection: it resolves, then refuses when any answer is not public,
 * so the check and the connect use the same answer. Pass it to `https.Agent({ lookup })` or
 * undici's `connect: { lookup }`.
 */
export function denyingLookup(
  options: DenyOptions & { lookup?: (host: string) => Promise<{ address: string; family: number }[]> } = {},
) {
  const find =
    options.lookup ??
    (async (host: string) => (await dnsLookup(host, { all: true })) as { address: string; family: number }[]);
  return (host: string, lookupOptions: { all?: boolean } | LookupCallback, maybe?: LookupCallback): void => {
    const callback = typeof lookupOptions === 'function' ? lookupOptions : maybe;
    const all = typeof lookupOptions === 'object' && lookupOptions.all === true;
    if (!callback) return;
    const name = host.toLowerCase();
    void (async () => {
      try {
        const found = await find(name);
        const first = found[0];
        if (!first) throw new OutboundRefused(`The host ${name} could not be found.`);
        if (!options.allowHosts?.includes(name) && found.some((one) => isInternalAddress(one.address))) {
          throw new OutboundRefused(`The host ${name} points inside a network, so it is not reached.`);
        }
        if (all) callback(null, found);
        else callback(null, first.address, first.family);
      } catch (error) {
        callback(error instanceof Error ? error : new OutboundRefused('Refused.'), '');
      }
    })();
  };
}

/** What outbound calls of one tenant are held to. */
export interface OutboundControls {
  /** Wraps a fetch: counted against the tenant's outbound budget and checked against the deny list. */
  fetch: typeof fetch;
  /** Wraps a model runtime: each call is counted against the tenant's model budget. */
  wrapAgent(agent: AgentRuntime): AgentRuntime;
}

function hostOfInput(input: Parameters<typeof fetch>[0]): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(url).hostname;
}

/** A fetch that spends from a budget and, where asked, refuses non-public hosts. */
export function guardedFetch(options: {
  inner?: typeof fetch;
  key: string;
  budget?: Budget | undefined;
  deny?: DenyOptions | false | undefined;
  /**
   * With a deny list and no `inner` fetch, the connection is made to the address that was checked
   * (see `pinnedFetch`). `false` goes back to check-then-connect with the global fetch.
   */
  pin?: PinOptions | boolean | undefined;
  /** Told when the budget refused a call (for telemetry: a count, nothing more). */
  onBudgetRefused?: () => void;
}): typeof fetch {
  const spend = () => {
    const verdict = options.budget?.spend(options.key);
    if (verdict && !verdict.ok) {
      options.onBudgetRefused?.();
      throw new OutboundRefused('The outbound request budget is used up.');
    }
  };
  const pinned =
    options.deny && !options.inner && options.pin !== false
      ? pinnedFetch(options.deny, typeof options.pin === 'object' ? options.pin : {}, spend)
      : undefined;
  // Pinned: the check, the count and the connect happen in one place, once for each redirect too.
  if (pinned) return pinned;
  return async (input, init) => {
    if (options.deny) await assertPublicHost(hostOfInput(input), options.deny);
    spend();
    return (options.inner ?? fetch)(input, init);
  };
}

/** A model runtime that counts each call against a budget, and refuses once it is used up. */
export function budgetedAgent(
  agent: AgentRuntime,
  budget: Budget,
  key: string,
  onRefused?: () => void,
): AgentRuntime {
  const spend = () => {
    const verdict = budget.spend(key);
    if (!verdict.ok) {
      onRefused?.();
      throw new PortUnavailableError(
        'agent',
        new AgentFailure('limits', 'The model-call budget for this organisation is used up for now.'),
      );
    }
  };
  const wrapped: AgentRuntime = {
    run: async (request) => {
      spend();
      return agent.run(request);
    },
  };
  const { explore, edit } = agent;
  if (explore) {
    wrapped.explore = async (request: ExploreRequest) => {
      spend();
      return explore.call(agent, request);
    };
  }
  if (edit) {
    wrapped.edit = async (request: EditRequest) => {
      spend();
      return edit.call(agent, request);
    };
  }
  return wrapped;
}

export interface Rate {
  perMinute: number;
  burst?: number;
}
export interface WindowLimit {
  limit: number;
  windowMs: number;
}

/** The limits of a deployment. Anything left out is not applied. */
export interface PlatformLimitsConfig {
  /** Requests to any one tenant. */
  tenantRequests?: Rate;
  /** Requests to every tenant together. */
  platformRequests?: Rate;
  /**
   * Requests on the platform admin host, all together (one bucket: the host is one place and its
   * admins are few). Over it: 429 `rate_limited`, before the admin app sees the request.
   */
  platformAdminRequests?: Rate;
  /** Requests on a host that is no tenant's: one bucket for all of them, and one for each name. */
  unknownHosts?: { all: Rate; perHost: Rate };
  /** Outbound requests by one tenant's adapters. */
  tenantOutbound?: WindowLimit;
  /** Model calls by one tenant. */
  tenantModelCalls?: WindowLimit;
  /** Refuse hosts that are or resolve to non-public addresses. */
  denyPrivate?: DenyOptions | false;
  /**
   * Connect to the address the deny list checked, not to a second answer from DNS (default true).
   * Set false (or give a transport) only for a deployment that must reach its tenants' sites through a proxy.
   */
  pinConnections?: PinOptions | boolean;
  /** Apply the tenant limits and the deny list to the default tenant too. Default false. */
  includeDefaultTenant?: boolean;
  /** The longest a tenant's sessions may last and sit idle, whatever the tenant's own settings say. */
  sessions?: { hours: number; idleMinutes: number };
  /** What a tenant may do with its audit log: how long it is kept, and where it may be sent. */
  audit?: AuditLogTerms;
}

/**
 * Generous defaults for a deployment that serves many tenants. Far above what one organisation's
 * team does, meant to stop a runaway client, not to meter use. They apply only where a deployment
 * asks for them (`PlatformLimits.withDefaults`), never to a single-tenant deployment.
 */
export const DEFAULT_PLATFORM_LIMITS: PlatformLimitsConfig = {
  tenantRequests: { perMinute: 1200, burst: 200 },
  platformRequests: { perMinute: 12_000, burst: 2000 },
  platformAdminRequests: { perMinute: 600, burst: 60 },
  unknownHosts: { all: { perMinute: 120, burst: 30 }, perHost: { perMinute: 30, burst: 10 } },
  tenantOutbound: { limit: 20_000, windowMs: 3_600_000 },
  tenantModelCalls: { limit: 2000, windowMs: 86_400_000 },
  denyPrivate: {},
};

/** Where budget counts are kept: the platform store. */
export interface BudgetCounterSink {
  saveBudgetCounters(name: string, rows: readonly { key: string; windowStart: number; used: number }[]): void;
  loadBudgetCounters(name: string): { key: string; windowStart: number; used: number }[];
  /** The limits a platform admin set for single tenants, as saved. Left out by a sink that keeps none. */
  allTenantLimits?(): { tenantId: string; limits: string }[];
}

/**
 * What a platform admin may set for one tenant, in place of the platform's own numbers. A number
 * left out leaves the platform's. Each applies only where the platform has that limit on at all.
 */
export interface TenantLimitOverride {
  /** Requests a minute to this tenant. */
  requestsPerMinute?: number;
  /** Outbound requests by this tenant's adapters, in the platform's outbound window (an hour). */
  outboundPerHour?: number;
  /** Model calls by this tenant, in the platform's model window (a day). */
  modelCallsPerDay?: number;
  /** Access tokens for the public API: the most active at once. Left out, tokens are off for this tenant. */
  apiTokens?: number;
  /** SCIM provisioning: the most people active at once. Left out, SCIM is off for this tenant. */
  scimPeople?: number;
}

/** The largest number a limit may be: far beyond any use, and safe in a count. */
export const MAX_TENANT_LIMIT = 100_000_000;

/** One budget's use by a tenant now. */
export interface BudgetUse {
  used: number;
  limit: number;
  resetInMs: number | null;
}

/** What `limits.usage` says of one tenant. Numbers only. */
export interface TenantUsage {
  /** Requests this process has let in or turned away for the tenant since it started. Not saved across a restart. */
  requests: { admitted: number; refused: number; sinceMs: number };
  /** Null where the platform has no such limit on. */
  outbound: BudgetUse | null;
  models: BudgetUse | null;
  /** The limit in force a minute: null where there is none. */
  requestsPerMinute: number | null;
}

/** Whether `value` is a limit that may be set. */
export const isTenantLimit = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_TENANT_LIMIT;

/** Reads saved limits, never trusting them: a part that is not a good number is left out. */
export function parseTenantLimits(text: string): TenantLimitOverride {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {};
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const out: TenantLimitOverride = {};
  if (isTenantLimit(record.requestsPerMinute)) out.requestsPerMinute = record.requestsPerMinute;
  if (isTenantLimit(record.outboundPerHour)) out.outboundPerHour = record.outboundPerHour;
  if (isTenantLimit(record.modelCallsPerDay)) out.modelCallsPerDay = record.modelCallsPerDay;
  if (isTenantLimit(record.apiTokens)) out.apiTokens = record.apiTokens;
  if (isTenantLimit(record.scimPeople)) out.scimPeople = record.scimPeople;
  return out;
}

/** The limiters of one process, applied at the request edge and on a tenant's outbound calls. */
export class PlatformLimits {
  readonly #config: PlatformLimitsConfig;
  readonly #tenantRequests: RateLimiter | undefined;
  readonly #platformRequests: RateLimiter | undefined;
  readonly #platformAdmin: RateLimiter | undefined;
  readonly #unknownAll: RateLimiter | undefined;
  readonly #unknownHost: RateLimiter | undefined;
  readonly #outbound: WindowBudget | undefined;
  readonly #models: WindowBudget | undefined;
  readonly #now: () => number;
  readonly #started: number;
  /** What a platform admin set for single tenants, and the request bucket each of those has. */
  readonly #overrides = new Map<string, TenantLimitOverride>();
  readonly #ownBuckets = new Map<string, TokenBucketLimiter>();
  /** Requests let in and turned away for each tenant, since this process started. Bounded like the buckets. */
  readonly #seen = new Map<string, { admitted: number; refused: number }>();

  /** What the platform lets a tenant do with its audit log: the default and longest retention, and whether it may send the log elsewhere. */
  auditTerms(): AuditLogTerms {
    return this.#config.audit ?? SHARED_AUDIT_TERMS;
  }

  /** The longest sessions and idle time a tenant may have, or undefined where the platform sets none. */
  sessionMaximums(): { hours: number; idleMinutes: number } | undefined {
    return this.#config.sessions;
  }

  constructor(config: PlatformLimitsConfig = {}, now?: () => number) {
    this.#config = config;
    this.#now = now ?? Date.now;
    this.#started = this.#now();
    const bucket = (rate: Rate | undefined, maxKeys?: number) =>
      rate
        ? new TokenBucketLimiter({
            ...rate,
            ...(maxKeys ? { maxKeys } : {}),
            ...(now ? { now } : {}),
          })
        : undefined;
    this.#tenantRequests = bucket(config.tenantRequests);
    this.#platformRequests = bucket(config.platformRequests);
    this.#platformAdmin = bucket(config.platformAdminRequests);
    this.#unknownAll = bucket(config.unknownHosts?.all);
    this.#unknownHost = bucket(config.unknownHosts?.perHost, 2000);
    const window = (limit: WindowLimit | undefined) =>
      limit ? new WindowBudget({ ...limit, ...(now ? { now } : {}) }) : undefined;
    this.#outbound = window(config.tenantOutbound);
    this.#models = window(config.tenantModelCalls);
  }

  /**
   * Keeps the outbound and model budgets across a restart: takes back what was saved, then saves
   * again when something was spent, at most once in `everyMs` (default 30 seconds), and once more
   * from `stop()` or when the process exits. The request limiters are not kept: they refill in a minute. Spent counts are
   * saved only, never a tenant's work. A save that fails is tried again at the next one, and is
   * reported to `onError` (the class of failure, never a path).
   *
   * Still one process: two processes on one store would each save their own counts over the
   * other's. The server refuses to start a second one (see `acquireStoreLock`).
   */
  persistTo(
    sink: BudgetCounterSink,
    options: { everyMs?: number; onError?: (error: unknown) => void; setTimer?: typeof setInterval } = {},
  ): { flush(): void; stop(): void } {
    const budgets: [string, WindowBudget | undefined][] = [
      ['outbound', this.#outbound],
      ['models', this.#models],
    ];
    this.restoreFrom(sink, options.onError);
    const saved = new Map<string, number>(budgets.map(([name, budget]) => [name, budget?.changes ?? 0]));
    const flush = (): void => {
      for (const [name, budget] of budgets) {
        if (!budget || budget.changes === saved.get(name)) continue;
        const seen = budget.changes;
        try {
          sink.saveBudgetCounters(
            name,
            budget.snapshot().map((row) => ({ key: row.key, windowStart: row.start, used: row.used })),
          );
          saved.set(name, seen);
        } catch (error) {
          options.onError?.(error);
        }
      }
    };
    const timer = (options.setTimer ?? setInterval)(flush, Math.max(1000, options.everyMs ?? 30_000));
    timer.unref?.();
    // A process stopped by a signal exits through here (the command line makes it so): one last save.
    process.once('exit', flush);
    let stopped = false;
    return {
      flush,
      stop: () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        process.removeListener('exit', flush);
        flush();
      },
    };
  }

  /** Takes back the limits saved for single tenants and what was spent of the budgets, from `sink`. */
  restoreFrom(sink: BudgetCounterSink, onError?: (error: unknown) => void): void {
    this.restoreTenantLimits(sink, onError);
    for (const [name, budget] of [
      ['outbound', this.#outbound],
      ['models', this.#models],
    ] as const) {
      if (!budget) continue;
      try {
        budget.restore(
          sink
            .loadBudgetCounters(name)
            .map((row) => ({ key: row.key, start: row.windowStart, used: row.used })),
        );
      } catch (error) {
        onError?.(error);
      }
    }
  }

  /** Takes back the limits saved for single tenants (a part that cannot be read is left out). */
  restoreTenantLimits(sink: BudgetCounterSink, onError?: (error: unknown) => void): void {
    try {
      for (const row of sink.allTenantLimits?.() ?? []) {
        this.setTenantLimits(row.tenantId, parseTenantLimits(row.limits));
      }
    } catch (error) {
      onError?.(error);
    }
  }

  /** Which limits the platform has on at all: a tenant's own number applies only to these. */
  kinds(): { requests: boolean; outbound: boolean; models: boolean } {
    return {
      requests: this.#tenantRequests !== undefined,
      outbound: this.#outbound !== undefined,
      models: this.#models !== undefined,
    };
  }

  /** The platform's own numbers, null where a limit is off. */
  platformNumbers(): {
    requestsPerMinute: number | null;
    outboundPerHour: number | null;
    modelCallsPerDay: number | null;
  } {
    return {
      requestsPerMinute: this.#config.tenantRequests?.perMinute ?? null,
      outboundPerHour: this.#config.tenantOutbound?.limit ?? null,
      modelCallsPerDay: this.#config.tenantModelCalls?.limit ?? null,
    };
  }

  /**
   * What this tenant may do with access tokens: the number a platform admin set, and nothing
   * where none was set (they are then off). Asked on each request, so a change is in force at once.
   */
  accessFor(tenantId: string): { apiTokens?: number; scimPeople?: number } {
    const own = this.#overrides.get(tenantId);
    return {
      ...(own?.apiTokens !== undefined ? { apiTokens: own.apiTokens } : {}),
      ...(own?.scimPeople !== undefined ? { scimPeople: own.scimPeople } : {}),
    };
  }

  /** Puts a tenant's own limits in force now (an empty object, or undefined, takes them away). */
  setTenantLimits(tenantId: string, limits: TenantLimitOverride | undefined): void {
    const own = limits && Object.keys(limits).length > 0 ? limits : undefined;
    if (own) this.#overrides.set(tenantId, own);
    else this.#overrides.delete(tenantId);
    if (own?.requestsPerMinute !== undefined && this.#tenantRequests) {
      // The burst is the platform's (or the usual one for the rate) cut to the tenant's own rate,
      // so a rate of 1 a minute lets one request in at once and not five.
      const rate = own.requestsPerMinute;
      const burst = this.#config.tenantRequests?.burst ?? Math.max(5, Math.ceil(rate / 6));
      this.#ownBuckets.set(
        tenantId,
        new TokenBucketLimiter({ perMinute: rate, maxKeys: 4, burst: Math.min(burst, rate), now: this.#now }),
      );
    } else {
      this.#ownBuckets.delete(tenantId);
    }
    this.#outbound?.setLimit(tenantId, own?.outboundPerHour);
    this.#models?.setLimit(tenantId, own?.modelCallsPerDay);
  }

  /** What one tenant has used and may use. Looks only; spends nothing. */
  usage(tenantId: string): TenantUsage {
    const seen = this.#seen.get(tenantId) ?? { admitted: 0, refused: 0 };
    return {
      requests: { ...seen, sinceMs: this.#started },
      outbound: this.#outbound?.usage(tenantId) ?? null,
      models: this.#models?.usage(tenantId) ?? null,
      requestsPerMinute: this.#tenantRequests
        ? (this.#overrides.get(tenantId)?.requestsPerMinute ?? this.#config.tenantRequests?.perMinute ?? null)
        : null,
    };
  }

  #count(tenantId: string, verdict: RateVerdict): RateVerdict {
    let row = this.#seen.get(tenantId);
    if (!row) {
      if (this.#seen.size >= 10_000) {
        const oldest = this.#seen.keys().next().value;
        if (oldest !== undefined) this.#seen.delete(oldest);
      }
      row = { admitted: 0, refused: 0 };
      this.#seen.set(tenantId, row);
    }
    if (verdict.ok) row.admitted += 1;
    else row.refused += 1;
    return verdict;
  }

  static withDefaults(overrides: PlatformLimitsConfig = {}, now?: () => number): PlatformLimits {
    return new PlatformLimits({ ...DEFAULT_PLATFORM_LIMITS, ...overrides }, now);
  }

  #applies(tenantId: string): boolean {
    return tenantId !== DEFAULT_TENANT_ID || this.#config.includeDefaultTenant === true;
  }

  /**
   * Told each time a limit refuses something, with the tenant it was for where there is one. For
   * telemetry: a fixed word and an id, never a request. Set by the server; left out, nothing happens.
   */
  onRefused:
    | ((what: 'rate' | 'quota' | 'outbound' | 'model' | 'host', tenantId: string | null) => void)
    | undefined;

  /** A request for a tenant that was found. Checked before anything is built or run for it. */
  admit(tenantId: string): RateVerdict {
    // The platform-wide limit is checked for every tenant it is set for, the default included.
    if (this.#applies(tenantId) || this.#config.platformRequests) {
      const limiter = this.#ownBuckets.get(tenantId) ?? this.#tenantRequests;
      const own = this.#applies(tenantId) ? limiter?.take(tenantId) : undefined;
      if (own && !own.ok) {
        this.onRefused?.('rate', tenantId);
        return this.#count(tenantId, own);
      }
      const all = this.#platformRequests?.take('platform');
      if (all && !all.ok) {
        this.onRefused?.('rate', tenantId);
        return this.#count(tenantId, all);
      }
      return this.#count(tenantId, { ok: true });
    }
    return { ok: true };
  }

  /** A request on the platform admin host. */
  admitPlatformAdmin(): RateVerdict {
    const verdict = this.#platformAdmin?.take('platform-admin') ?? { ok: true as const };
    if (!verdict.ok) this.onRefused?.('rate', null);
    return verdict;
  }

  /**
   * Whether a host that is no tenant's would be refused now, looked at and not counted. Asked
   * before the registry is read, so a flood of unknown names costs no lookup once the limit is used.
   */
  unknownHostBlocked(host: string): RateVerdict {
    const all = this.#unknownAll?.peek('unknown');
    if (all && !all.ok) {
      this.onRefused?.('host', null);
      return all;
    }
    const one = this.#unknownHost?.peek(host.toLowerCase()) ?? { ok: true as const };
    if (!one.ok) this.onRefused?.('host', null);
    return one;
  }

  /** A request on a host that is no tenant's. */
  admitUnknownHost(host: string): RateVerdict {
    const all = this.#unknownAll?.take('unknown');
    if (all && !all.ok) return all;
    return this.#unknownHost?.take(host.toLowerCase()) ?? { ok: true };
  }

  /**
   * Refuses (OutboundRefused) a host the deny list would not let a tenant reach: for checking an
   * address a tenant admin typed, before it is saved. Nothing is connected to. Does nothing where
   * no deny list is set.
   */
  async assertReachable(host: string): Promise<void> {
    const deny = this.#config.denyPrivate;
    if (deny) await assertPublicHost(host, deny);
  }

  /**
   * The fetch the platform's own calls go through (system email): the deny list and the pinned
   * connection, and no tenant's budget. Undefined where no deny list applies (the global fetch is then used).
   */
  platformFetch(): typeof fetch | undefined {
    const deny = this.#config.denyPrivate;
    if (!deny) return undefined;
    return guardedFetch({ key: '(platform)', deny, pin: this.#config.pinConnections });
  }

  /**
   * The fetch for a tenant's own telemetry exporter: always refuses non-public hosts (whatever the
   * deny setting for its adapters), spends the tenant's outbound budget, connects to the address that
   * was checked. The tenant sets the address, so there is no way to put it on the platform's network.
   */
  exporterFetchFor(tenantId: string): typeof fetch {
    return guardedFetch({
      key: tenantId,
      budget: this.#applies(tenantId) ? this.#outbound : undefined,
      deny: this.#config.denyPrivate || {},
      pin: this.#config.pinConnections,
      onBudgetRefused: () => this.onRefused?.('outbound', tenantId),
    });
  }

  /** What a tenant's adapters are held to, or undefined when nothing applies to it. */
  outboundFor(tenantId: string): OutboundControls | undefined {
    if (!this.#applies(tenantId)) return undefined;
    const deny = this.#config.denyPrivate;
    if (!this.#outbound && !this.#models && !deny) return undefined;
    const models = this.#models;
    return {
      fetch: guardedFetch({
        key: tenantId,
        budget: this.#outbound,
        deny,
        pin: this.#config.pinConnections,
        onBudgetRefused: () => this.onRefused?.('outbound', tenantId),
      }),
      wrapAgent: (agent) =>
        models ? budgetedAgent(agent, models, tenantId, () => this.onRefused?.('model', tenantId)) : agent,
    };
  }
}
