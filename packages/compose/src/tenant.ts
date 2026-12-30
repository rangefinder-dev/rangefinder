import { DEFAULT_TENANT_ID } from '@rangefinder-dev/ports';
import type { Env } from './compose.js';
import { ConfigError, fileStoreOf, type RangefinderConfig } from './config.js';

export { DEFAULT_TENANT_ID };

/** A tenant's id: short, lower case, safe in a cookie name, a file name and a log line. */
export const TENANT_ID = /^[a-z][a-z0-9-]{0,39}$/;

/** "platform" names the platform admin's own sign-in cookies and limits, so no tenant may have it. */
export const PLATFORM_ID = 'platform';

/** A host name a tenant answers to: lower case, no port, no wildcard. */
export const TENANT_HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

/**
 * One organisation served by this deployment. Everything a deployment is (its connections, its
 * settings store, its secrets, its sign-in, its admins) hangs from one of these, and nothing is
 * shared between two.
 */
export interface Tenant {
  readonly id: string;
  readonly name: string;
  /**
   * A suspended tenant is known but answers nothing, and keeps its data. A pending one was asked for
   * through sign-up and waits for a platform admin: it answers a page that says so, and nothing else.
   */
  readonly status: 'active' | 'suspended' | 'pending';
  /** The host names (lower case, no port) that mean this tenant. */
  readonly hosts: readonly string[];
  /** What a single-tenant deployment reads from its config file. */
  readonly config: RangefinderConfig;
  /**
   * Where this tenant's secrets named by environment variable are read from. A tenant other than
   * the default never falls back to the process environment, which belongs to the platform.
   */
  readonly env: Env;
  /**
   * For a deployment that became a tenant: until when (ms since the epoch) its sign-in cookie of
   * before is still accepted, so that nobody is signed out by the move. Left out: not carried over.
   */
  readonly carryOverUntil?: number;
}

export interface TenantRegistry {
  get(id: string): Promise<Tenant | null>;
  /** The tenant a host name belongs to, or null. */
  byHost(host: string): Promise<Tenant | null>;
  list(): Promise<readonly Tenant[]>;
}

export interface TenantRequest {
  /** The Host header, as sent. */
  host: string;
  path: string;
}

/**
 * Says which tenant a request is for. Small on purpose, so that how a tenant is found (the host
 * today; a path prefix or a header from a gateway tomorrow) can be replaced without touching
 * anything else. Null means "no tenant here": the request is refused, never given a default.
 */
export interface TenantResolver {
  resolve(request: TenantRequest): Promise<Tenant | null>;
}

/** The host of a Host header: lower case, without the port. */
export function hostOf(header: string): string {
  const lower = header.trim().toLowerCase();
  if (lower.startsWith('[')) return lower.slice(0, lower.indexOf(']') + 1);
  const colon = lower.indexOf(':');
  return colon < 0 ? lower : lower.slice(0, colon);
}

/** The recommended resolver: each tenant has its own host name. */
export class HostTenantResolver implements TenantResolver {
  constructor(private readonly registry: TenantRegistry) {}
  async resolve(request: TenantRequest): Promise<Tenant | null> {
    const host = hostOf(request.host);
    return host === '' ? null : this.registry.byHost(host);
  }
}

/** Every request is for the one tenant. How a deployment behaves with no tenants configured. */
export class SingleTenantResolver implements TenantResolver {
  constructor(private readonly tenant: Tenant) {}
  async resolve(): Promise<Tenant | null> {
    return this.tenant;
  }
}

/** A registry held in memory: for the default tenant, and for tests. A stored one comes later. */
export class InMemoryTenantRegistry implements TenantRegistry {
  readonly #byId = new Map<string, Tenant>();

  constructor(tenants: readonly Tenant[] = []) {
    for (const tenant of tenants) this.add(tenant);
  }

  /**
   * Adds a tenant. Two tenants may not share an id, a host name or a settings store file: the
   * last would let one write into the other's settings and vault.
   */
  add(tenant: Tenant): void {
    if (!TENANT_ID.test(tenant.id)) {
      throw new ConfigError(
        `A tenant id must be lower case letters, digits and hyphens, starting with a letter.`,
      );
    }
    if (tenant.id === PLATFORM_ID) {
      throw new ConfigError(`The tenant id "${PLATFORM_ID}" is kept for the platform admin.`);
    }
    if (tenant.id !== DEFAULT_TENANT_ID) {
      const problem = notForSharedHosting(tenant.config);
      if (problem) throw new ConfigError(`The tenant "${tenant.id}" cannot be served here: ${problem}`);
    }
    if (this.#byId.has(tenant.id)) throw new ConfigError(`There is already a tenant "${tenant.id}".`);
    for (const other of this.#byId.values()) {
      const host = tenant.hosts.find((one) => other.hosts.includes(one));
      if (host !== undefined) {
        throw new ConfigError(`The host ${host} already belongs to the tenant "${other.id}".`);
      }
      const path = fileStoreOf(tenant.config.store)?.path;
      if (path !== undefined && path === fileStoreOf(other.config.store)?.path) {
        throw new ConfigError(`The tenants "${other.id}" and "${tenant.id}" must not share a store file.`);
      }
    }
    this.#byId.set(tenant.id, { ...tenant, hosts: tenant.hosts.map((host) => host.toLowerCase()) });
  }

  async get(id: string): Promise<Tenant | null> {
    return this.#byId.get(id) ?? null;
  }

  async byHost(host: string): Promise<Tenant | null> {
    const wanted = host.toLowerCase();
    for (const tenant of this.#byId.values()) if (tenant.hosts.includes(wanted)) return tenant;
    return null;
  }

  async list(): Promise<readonly Tenant[]> {
    return [...this.#byId.values()];
  }
}

/**
 * What a config may not ask for when many tenants share one server. Each of these reaches the
 * machine itself (its disk, its processes, its loopback) or says that everyone is one person, and
 * the machine has no walls between tenants. Null when nothing is wrong.
 */
export function notForSharedHosting(config: RangefinderConfig): string | null {
  if (config.demo) return 'demo mode answers to anyone.';
  if (config.email !== undefined && config.email.kind !== 'none') {
    return 'email sends from a key the server holds: a tenant has no sender of its own yet (the platform has one, platform.email).';
  }
  if (config.telemetry !== undefined) {
    return "telemetry is the platform's (platform.telemetry); a tenant points its own at a collector under Settings, not in its file.";
  }
  if (config.identity.kind === 'local') return 'local identity makes everyone one person.';
  if (config.plan.draft !== undefined) return 'plan.draft works in checkouts on the server itself.';
  if (config.handoff?.enabled === true) return 'handoff starts an agent on the server itself.';
  if (config.agent.kind === 'command' || config.review.disprove.highTierAgent?.kind === 'command') {
    return 'a command agent runs a program on the server itself.';
  }
  if (config.handoff?.cloud?.enabled === true)
    return 'handoff.cloud sends work from the server to an agent service.';
  if (config.plan.serverDraft !== undefined) return 'plan.serverDraft clones into a directory on the server.';
  if (config.store?.kind === 'postgres') {
    return "a tenant's own store is a file for now: a store kept in Postgres is for a server with one tenant, or the platform store (docs/design/clustering.md).";
  }
  return null;
}

/**
 * The tenant an existing config file becomes. It answers to every host and reads secrets from the
 * environment it was given, so a deployment with one config behaves exactly as it did before.
 */
export function defaultTenant(config: RangefinderConfig, env: Env = process.env): Tenant {
  return { id: DEFAULT_TENANT_ID, name: 'Default', status: 'active', hosts: [], config, env };
}
