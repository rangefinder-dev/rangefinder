import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isInternalAddress } from '@rangefinder-dev/adapter-identity-proxy';
import {
  AgentFailure,
  type AgentRuntime,
  DEFAULT_TENANT_ID,
  type EditRequest,
  type ExploreRequest,
  PortUnavailableError,
} from '@rangefinder-dev/ports';

/*
 * Budgets and network controls for a deployment that serves many tenants (multi-tenancy phase 7).
 * Everything here is in memory and per process, like the rest of the tenant host. A limit that is
 * not set is not applied: the single default tenant is never blocked unless someone configures it.
 */

/** Decides if one more of something may happen now. */
export interface RateLimiter {
  take(key: string): RateVerdict;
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

  constructor(options: { limit: number; windowMs: number; maxKeys?: number; now?: () => number }) {
    this.#limit = options.limit;
    this.#windowMs = options.windowMs;
    this.#maxKeys = options.maxKeys ?? 10_000;
    this.#now = options.now ?? Date.now;
  }

  spend(key: string, units = 1): BudgetVerdict {
    const now = this.#now();
    let window = this.#windows.get(key);
    if (!window || now - window.start >= this.#windowMs) window = { start: now, used: 0 };
    this.#windows.delete(key);
    this.#windows.set(key, window);
    if (this.#windows.size > this.#maxKeys) {
      const oldest = this.#windows.keys().next().value;
      if (oldest !== undefined) this.#windows.delete(oldest);
    }
    if (window.used + units > this.#limit) {
      return { ok: false, resetInMs: Math.max(0, window.start + this.#windowMs - now) };
    }
    window.used += units;
    return { ok: true, remaining: this.#limit - window.used };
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
 * caller can give a connection a `lookup` function (node `net`/`tls`/`https.Agent`, or undici's
 * `connect.lookup`); the global `fetch` cannot be given one without the undici package.
 */
export async function assertPublicHost(host: string, options: DenyOptions = {}): Promise<void> {
  const name = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (options.allowHosts?.includes(name)) return;
  if (name === '' || name === 'localhost' || /\.(local|internal|localhost)\.?$/.test(name)) {
    throw new OutboundRefused(`The host ${name || '(none)'} is not a public one.`);
  }
  if (isIP(name) !== 0) {
    if (isInternalAddress(name)) throw new OutboundRefused(`The address ${name} is not a public one.`);
    return;
  }
  let addresses: string[];
  try {
    addresses = await (options.resolve ?? systemResolve)(name);
  } catch {
    throw new OutboundRefused(`The host ${name} could not be found.`);
  }
  if (addresses.length === 0 || addresses.some(isInternalAddress)) {
    throw new OutboundRefused(`The host ${name} points inside a network, so it is not reached.`);
  }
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
}): typeof fetch {
  return async (input, init) => {
    if (options.deny) await assertPublicHost(hostOfInput(input), options.deny);
    const verdict = options.budget?.spend(options.key);
    if (verdict && !verdict.ok) throw new OutboundRefused('The outbound request budget is used up.');
    return (options.inner ?? fetch)(input, init);
  };
}

/** A model runtime that counts each call against a budget, and refuses once it is used up. */
export function budgetedAgent(agent: AgentRuntime, budget: Budget, key: string): AgentRuntime {
  const spend = () => {
    const verdict = budget.spend(key);
    if (!verdict.ok) {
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
  /** Requests on a host that is no tenant's: one bucket for all of them, and one for each name. */
  unknownHosts?: { all: Rate; perHost: Rate };
  /** Outbound requests by one tenant's adapters. */
  tenantOutbound?: WindowLimit;
  /** Model calls by one tenant. */
  tenantModelCalls?: WindowLimit;
  /** Refuse hosts that are or resolve to non-public addresses. */
  denyPrivate?: DenyOptions | false;
  /** Apply the tenant limits and the deny list to the default tenant too. Default false. */
  includeDefaultTenant?: boolean;
}

/**
 * Generous defaults for a deployment that serves many tenants. Far above what one organisation's
 * team does, meant to stop a runaway client, not to meter use. They apply only where a deployment
 * asks for them (`PlatformLimits.withDefaults`), never to a single-tenant deployment.
 */
export const DEFAULT_PLATFORM_LIMITS: PlatformLimitsConfig = {
  tenantRequests: { perMinute: 1200, burst: 200 },
  platformRequests: { perMinute: 12_000, burst: 2000 },
  unknownHosts: { all: { perMinute: 120, burst: 30 }, perHost: { perMinute: 30, burst: 10 } },
  tenantOutbound: { limit: 20_000, windowMs: 3_600_000 },
  tenantModelCalls: { limit: 2000, windowMs: 86_400_000 },
  denyPrivate: {},
};

/** The limiters of one process, applied at the request edge and on a tenant's outbound calls. */
export class PlatformLimits {
  readonly #config: PlatformLimitsConfig;
  readonly #tenantRequests: RateLimiter | undefined;
  readonly #platformRequests: RateLimiter | undefined;
  readonly #unknownAll: RateLimiter | undefined;
  readonly #unknownHost: RateLimiter | undefined;
  readonly #outbound: Budget | undefined;
  readonly #models: Budget | undefined;

  constructor(config: PlatformLimitsConfig = {}, now?: () => number) {
    this.#config = config;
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
    this.#unknownAll = bucket(config.unknownHosts?.all);
    this.#unknownHost = bucket(config.unknownHosts?.perHost, 2000);
    const window = (limit: WindowLimit | undefined) =>
      limit ? new WindowBudget({ ...limit, ...(now ? { now } : {}) }) : undefined;
    this.#outbound = window(config.tenantOutbound);
    this.#models = window(config.tenantModelCalls);
  }

  static withDefaults(overrides: PlatformLimitsConfig = {}, now?: () => number): PlatformLimits {
    return new PlatformLimits({ ...DEFAULT_PLATFORM_LIMITS, ...overrides }, now);
  }

  #applies(tenantId: string): boolean {
    return tenantId !== DEFAULT_TENANT_ID || this.#config.includeDefaultTenant === true;
  }

  /** A request for a tenant that was found. Checked before anything is built or run for it. */
  admit(tenantId: string): RateVerdict {
    // The platform-wide limit is checked for every tenant it is set for, the default included.
    if (this.#applies(tenantId) || this.#config.platformRequests) {
      const own = this.#applies(tenantId) ? this.#tenantRequests?.take(tenantId) : undefined;
      if (own && !own.ok) return own;
      const all = this.#platformRequests?.take('platform');
      if (all && !all.ok) return all;
    }
    return { ok: true };
  }

  /** A request on a host that is no tenant's. */
  admitUnknownHost(host: string): RateVerdict {
    const all = this.#unknownAll?.take('unknown');
    if (all && !all.ok) return all;
    return this.#unknownHost?.take(host.toLowerCase()) ?? { ok: true };
  }

  /** What a tenant's adapters are held to, or undefined when nothing applies to it. */
  outboundFor(tenantId: string): OutboundControls | undefined {
    if (!this.#applies(tenantId)) return undefined;
    const deny = this.#config.denyPrivate;
    if (!this.#outbound && !this.#models && !deny) return undefined;
    const models = this.#models;
    return {
      fetch: guardedFetch({ key: tenantId, budget: this.#outbound, deny }),
      wrapAgent: (agent) => (models ? budgetedAgent(agent, models, tenantId) : agent),
    };
  }
}
