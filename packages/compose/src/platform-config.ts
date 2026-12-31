import { dirname, isAbsolute, resolve } from 'node:path';
import {
  AwsAlbIdentityConfigSchema,
  OidcIdentityConfigSchema,
  TrustedProxyIdentityConfigSchema,
} from '@rangefinder-dev/adapter-identity-proxy';
import { z } from 'zod';
import { AUDIT_RETENTION_DEFAULT_DAYS, AUDIT_RETENTION_MAX_DAYS } from './audit-log.js';
import type { Env } from './compose.js';
import {
  asciiLower,
  ConfigError,
  FileStoreConfigSchema,
  loadConfig,
  type RangefinderConfig,
  RangefinderConfigSchema,
  readConfigData,
} from './config.js';
import { EmailConfigSchema } from './email-config.js';
import { firstIdentityClash, identityClashMessage } from './identity-clash.js';
import { PlatformLimits, type PlatformLimitsConfig } from './limits.js';
import { SignupConfigSchema } from './signup-config.js';
import { PlatformTelemetryFileSchema } from './telemetry.js';
import {
  InMemoryTenantRegistry,
  notForSharedHosting,
  TENANT_HOST,
  TENANT_ID,
  type Tenant,
} from './tenant.js';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * An entry of `platform.passableEnv`: a variable name, or a prefix when it ends in an underscore
 * ("TENANT_" lets any variable that starts with TENANT_ be passed). A prefix needs 3 characters.
 */
const PASSABLE_ENTRY = z
  .string()
  .max(100)
  .regex(ENV_NAME, 'must be the name of an environment variable, or a prefix that ends in "_"')
  .refine((entry) => !entry.endsWith('_') || entry.length >= 3, 'a prefix needs at least 3 characters');

/** One tenant listed in the platform config file. */
export const PlatformTenantEntrySchema = z.strictObject({
  /** Lower case letters, digits and hyphens, starting with a letter; at most 40. */
  id: z.string().regex(TENANT_ID, 'must be lower case letters, digits and hyphens, starting with a letter'),
  name: z.string().min(1).max(100).optional(),
  /** The host names that mean this tenant: lower case, no port. */
  hosts: z.array(z.string().regex(TENANT_HOST, 'must be a lower case host name with no port')).min(1).max(20),
  /** The tenant's own config file (the same format as a single-tenant config). Relative to this file. */
  config: z.string().min(1).max(1000),
  /**
   * The NAMES of platform environment variables this tenant's config may read (its Jira token, its
   * sign-in secret, the key of its store). A tenant reads no other variable. Names only, never values.
   */
  passEnv: z
    .array(z.string().max(100).regex(ENV_NAME, 'must be the name of an environment variable'))
    .max(50)
    .default([]),
});

/**
 * The platform admin: a separate role on its own host, with its own sign-in. It manages tenants and
 * can see no tenant's work. Its identity is never `local`: everyone would be the one person.
 */
export const PlatformAdminConfigSchema = z
  .strictObject({
    /** The one host the platform admin page and API answer on. No tenant may have it. */
    adminHost: z.string().regex(TENANT_HOST, 'must be a lower case host name with no port'),
    /** How platform admins sign in: the same kinds as a tenant's `identity`, but its own provider settings and secrets. */
    identity: z.discriminatedUnion('kind', [
      TrustedProxyIdentityConfigSchema,
      AwsAlbIdentityConfigSchema,
      OidcIdentityConfigSchema,
    ]),
    /** The platform admins, by the address their sign-in gives. Letter case is ignored. Only set here. */
    admins: z
      .array(z.email().max(254))
      .min(1)
      .max(50)
      .transform((emails) => [...new Set(emails.map(asciiLower))]),
    /**
     * The platform environment variables a tenant made or changed here may name (the `...Env`
     * settings of its config): names, or a prefix that ends in "_" such as "TENANT_". Empty (the
     * default): none, so a platform admin can pass nothing through the API. The platform's own
     * variables (its key, its sign-in and session secrets) are refused whatever this says.
     */
    passableEnv: z.array(PASSABLE_ENTRY).max(100).default([]),
    /**
     * How many days the platform audit log keeps its entries; older ones are removed (on a write, at
     * most once an hour, and when the server starts). 0 keeps them for ever. Default 365.
     */
    auditRetentionDays: z.number().int().min(0).max(36_500).default(365),
    /**
     * The platform's own sender of system email (docs/email.md): sign-up received, approved,
     * rejected and expired. One sender for the platform; a tenant has none of its own yet.
     * Left out (or kind "none"): nothing is sent.
     */
    email: EmailConfigSchema.optional(),
  })
  .superRefine((admin, ctx) => {
    if (admin.identity.kind === 'oidc' && admin.identity.redirectUri === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['identity', 'redirectUri'],
        message: 'is needed: it is the callback registered with the identity provider, on the admin host',
      });
    }
  });
export type PlatformAdminConfig = z.infer<typeof PlatformAdminConfigSchema>;

const perMinute = (what: string) =>
  z.number().int().min(1).max(10_000_000).describe(`${what}, requests a minute`).optional();

/**
 * The `limits` section of the platform file. Every field is optional: one left out keeps the
 * generous default (see `DEFAULT_PLATFORM_LIMITS`). Units are in the names.
 */
export const PlatformLimitsFileSchema = z.strictObject({
  /** Requests to any one tenant, a minute. */
  perTenantRequestsPerMinute: perMinute('Requests to any one tenant'),
  /** Requests to every tenant together, a minute. */
  platformRequestsPerMinute: perMinute('Requests to every tenant together'),
  /** Requests on the platform admin host, a minute. */
  adminRequestsPerMinute: perMinute('Requests on the platform admin host'),
  /** Requests on a host that is no tenant's, a minute in all; each name gets a quarter of it (at least 1). */
  unknownHostPerMinute: perMinute("Requests on hosts that are no tenant's"),
  /** Outbound HTTP requests from one tenant's adapters, an hour. */
  outboundPerHour: z.number().int().min(1).max(100_000_000).optional(),
  /** Model calls by one tenant, a day. */
  modelCallsPerDay: z.number().int().min(1).max(100_000_000).optional(),
  /**
   * The longest any tenant's sign-in may last, in hours, whatever the tenant sets (docs/sign-in.md).
   * Left out: a tenant's own value stands (up to 720).
   */
  maxSessionHours: z.number().int().min(1).max(720).optional(),
  /**
   * The longest any tenant's sign-in may sit unused, in minutes. A tenant that turns the idle limit
   * off is held to this one. Left out: a tenant's own value stands.
   */
  maxSessionIdleMinutes: z.number().int().min(1).max(43_200).optional(),
  /**
   * How many days a tenant's audit log is kept when the tenant says nothing (docs/audit-log.md).
   * Default 365. A tenant's own setting is held to `maxAuditRetentionDays`.
   */
  auditRetentionDays: z.number().int().min(7).max(3650).optional(),
  /** The most days any tenant may keep its audit log, whatever it sets. Default 3650. Not less than `auditRetentionDays`. */
  maxAuditRetentionDays: z.number().int().min(7).max(3650).optional(),
  /**
   * Whether a tenant's admins may send their audit log to a destination of their own (a signed
   * webhook, or the telemetry exporters). Off by default: until it is on, no tenant sends it anywhere.
   */
  tenantAuditStreamAllowed: z.boolean().optional(),
  /** Lower case host names a tenant's audit webhook may be at. Empty or left out: any public host. */
  tenantAuditStreamHosts: z
    .array(z.string().regex(TENANT_HOST, 'must be a lower case host name with no port'))
    .max(50)
    .optional(),
  /** Connect to the address the deny list checked (default true). False only to go through a proxy. */
  pinConnections: z.boolean().optional(),
  /** Lower case host names a tenant may reach although they resolve inside a network. */
  allowHosts: z
    .array(z.string().regex(TENANT_HOST, 'must be a lower case host name with no port'))
    .max(100)
    .optional(),
});
export type PlatformLimitsFile = z.infer<typeof PlatformLimitsFileSchema>;

/**
 * The platform config file: what a deployment serving several tenants is, in place of one
 * config file. A deployment with one config file never needs this.
 */
export const PlatformConfigSchema = z
  .strictObject({
    server: RangefinderConfigSchema.shape.server,
    /**
     * The platform store (see docs/multi-tenancy.md): where tenants are kept. `keyEnv` names the PLATFORM key.
     * A file for now: the platform store in Postgres is built (docs/design/clustering.md) but not yet
     * wired into the server, so `kind: postgres` is refused here.
     */
    store: FileStoreConfigSchema.optional(),
    /** How many tenants' runtimes are held at once. Past it, the one idle longest is let go. */
    maxHeld: z.number().int().min(1).max(500).default(50),
    /**
     * Limits on requests, outbound calls and model calls (docs/operations-multi-tenant.md). Left
     * out: the generous defaults apply. `off`: none. A section: those fields, the rest default.
     */
    limits: z.union([z.literal('off'), PlatformLimitsFileSchema]).optional(),
    /**
     * Let tenants' connections, and the addresses a tenant admin types, reach private, loopback and
     * link-local addresses (cloud metadata included). Off by default, and `limits: off` does not
     * switch the deny list off: only this does. For a deployment whose tenants are all trusted and
     * whose Jira or code host is on a private network. Do not set it where a tenant admin is not the operator.
     */
    unsafeAllowPrivateTenantUrls: z.boolean().optional(),
    /** Tenants listed here are served as they are written; they cannot be changed from the command line. */
    tenants: z.array(PlatformTenantEntrySchema).max(500).default([]),
    /** The platform admin page and API. Left out, tenants are managed from the command line alone. Needs `store`. */
    platform: PlatformAdminConfigSchema.optional(),
    /**
     * Self-service sign-up (docs/multi-tenancy.md): a person signs in at the public host, picks a name
     * and an address, and gets a tenant of their own. Off unless `enabled: true`. Needs `platform`
     * (its sign-in is the one people use here) and `store`.
     */
    signup: SignupConfigSchema.optional(),
    /**
     * Where the platform's own metrics, traces and logs go, every tenant's included (with the tenant
     * id as an attribute): docs/telemetry.md. Off unless `enabled: true`. `tenantExportersAllowed`
     * lets a tenant's admins point their own tenant's telemetry elsewhere; off by default.
     */
    telemetry: PlatformTelemetryFileSchema.optional(),
  })
  .superRefine((platform, ctx) => {
    const signup = platform.signup;
    if (signup?.enabled) {
      const issue = (path: (string | number)[], message: string) =>
        ctx.addIssue({ code: 'custom', path: ['signup', ...path], message });
      if (!platform.platform) {
        issue(['enabled'], 'needs "platform": people sign in at the sign-up host with the platform sign-in');
      }
      if (!platform.store)
        issue(['enabled'], 'needs "store": the tenants made here are kept in the platform store');
      if (platform.platform && signup.host === platform.platform.adminHost) {
        issue(['host'], 'is the platform admin host: sign-up needs a host of its own');
      }
      if (
        signup.host !== undefined &&
        platform.tenants.some((tenant) => tenant.hosts.includes(signup.host as string))
      ) {
        issue(['host'], 'is a host a tenant listed in this file answers to');
      }
      if (envNamesOf(signup.template).length > 0) {
        issue(['template'], 'may not name environment variables: every tenant made from it would share them');
      }
      // The template is checked once now, with stand-ins for what a person's sign-up fills in, as a
      // tenant would be checked when made: a template that could never make a tenant stops start-up.
      const sample = RangefinderConfigSchema.safeParse({
        modules: { plan: false, review: false, boardSummary: false },
        tracker: { kind: 'none' },
        ...signup.template,
        identity: { kind: 'platform' },
        admins: ['first@example.com'],
        store: { path: '/sample/store.db', keyEnv: 'SAMPLE_KEY' },
      });
      if (!sample.success) {
        for (const one of sample.error.issues.slice(0, 5)) {
          issue(
            ['template', ...one.path.map((part) => (typeof part === 'symbol' ? String(part) : part))],
            one.message,
          );
        }
      } else {
        const problem = notForSharedHosting(sample.data);
        if (problem) issue(['template'], `cannot be used on a shared server: ${problem}`);
      }
    }
    if (platform.tenants.length === 0 && !platform.store) {
      ctx.addIssue({
        code: 'custom',
        path: ['tenants'],
        message: 'lists no tenant, and no store is set to keep any: set "tenants" or "store"',
      });
    }
    if (platform.platform && !platform.store) {
      ctx.addIssue({
        code: 'custom',
        path: ['platform'],
        message: 'needs "store": the platform admin keeps the tenants it makes in the platform store',
      });
    }
    // A name in the allow-list that is the platform's own is a mistake of whoever wrote the file: said now.
    const own = platformOwnEnv(platform).map(asciiLower);
    platform.platform?.passableEnv.forEach((entry, index) => {
      if (!isPrefix(entry) && own.includes(asciiLower(entry))) {
        ctx.addIssue({
          code: 'custom',
          path: ['platform', 'passableEnv', index],
          message: `${entry} is the platform's own variable: it can never be passed to a tenant`,
        });
      }
    });
  });
export type PlatformConfig = z.infer<typeof PlatformConfigSchema>;

const isPrefix = (entry: string): boolean => entry.endsWith('_');

/**
 * The environment variables the platform itself reads: its store key, its sign-in and session
 * secrets (every `...Env` setting of `server`, `store` and `platform`). A tenant is never passed
 * one of these, whatever `platform.passableEnv` lists.
 */
export function platformOwnEnv(file: {
  server?: unknown;
  store?: unknown;
  platform?: unknown;
  signup?: unknown;
  telemetry?: unknown;
}): string[] {
  const { server, store, platform, signup, telemetry } = file;
  const names = new Set(
    envNamesOf({
      server,
      store,
      platform: withoutAllowList(platform),
      signup: withoutTemplate(signup),
      telemetry,
    }),
  );
  return [...names].sort();
}

function withoutTemplate(signup: unknown): unknown {
  if (signup === null || typeof signup !== 'object') return signup;
  const { template: _ignored, ...rest } = signup as Record<string, unknown>;
  return rest;
}

function withoutAllowList(platform: unknown): unknown {
  if (platform === null || typeof platform !== 'object') return platform;
  const { passableEnv: _ignored, ...rest } = platform as Record<string, unknown>;
  return rest;
}

/** What `platform.passableEnv` lets through, split for showing: whole names, and prefixes. */
export function describePassable(list: readonly string[]): { names: string[]; prefixes: string[] } {
  return {
    names: list.filter((entry) => !isPrefix(entry)).sort(),
    prefixes: list.filter(isPrefix).sort(),
  };
}

export interface EnvRules {
  /** `platform.passableEnv`. Undefined: no allow-list is applied (a deployment with no platform admin). */
  passable: readonly string[] | undefined;
  /** Variables the platform itself reads: refused always. */
  own: readonly string[];
  /** A name that is the tenant's own and needs no listing (its data key). */
  except?: readonly string[];
}

/**
 * The first variable a tenant may not be passed, in plain words that name the variable and nothing
 * else (no value, no other name), or null when all of `names` are fine.
 */
export function refuseEnv(names: readonly string[], rules: EnvRules): string | null {
  const own = rules.own.map(asciiLower);
  for (const name of names) {
    if (rules.except?.includes(name)) continue;
    if (own.includes(asciiLower(name))) {
      return `The variable ${name} belongs to the platform itself, so a tenant may not be passed it: name another variable.`;
    }
    if (rules.passable !== undefined) {
      const listed = rules.passable.some((entry) =>
        isPrefix(entry) ? name.startsWith(entry) : name === entry,
      );
      if (!listed) {
        return `The variable ${name} is not one a tenant may be passed: use a name the platform lists as passable, or ask an operator to add it to platform.passableEnv.`;
      }
    }
  }
  return null;
}

/** The platform config with its tenants' own config files read. */
export interface LoadedPlatform {
  readonly file: PlatformConfig;
  /** The tenants listed in the file, each with its config read and the environment it may see. */
  readonly tenants: readonly Tenant[];
}

/** The names of the environment variables a config reads: every `...Env` setting, by name only. */
export function envNamesOf(config: unknown): string[] {
  const found = new Set<string>();
  const walk = (value: unknown, depth: number): void => {
    if (depth > 12 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const one of value) walk(one, depth + 1);
      return;
    }
    for (const [key, one] of Object.entries(value)) {
      if (key.endsWith('Env') && typeof one === 'string' && ENV_NAME.test(one)) found.add(one);
      else walk(one, depth + 1);
    }
  };
  walk(config, 0);
  return [...found].sort();
}

/** The part of an environment a tenant may see: the named variables, and nothing else. */
export function pickEnv(env: Env, names: readonly string[]): Env {
  const picked: Record<string, string | undefined> = {};
  for (const name of names) if (Object.hasOwn(env, name)) picked[name] = env[name];
  return picked;
}

/**
 * Reads the platform config file and each tenant's config file it lists. Tenants are checked
 * against each other as the registry would (id, host, store file, and what a shared host may not
 * do), so a deployment that cannot be served is refused here, before anything listens.
 */
export function loadPlatform(path: string, env: Env = process.env): LoadedPlatform {
  const raw = readConfigData(path, 'Platform config file');
  const parsed = PlatformConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => {
        const where = issue.path.join('.');
        if (issue.code === 'unrecognized_keys') {
          return issue.keys.map((key) => `${where ? `${where}.` : ''}${key}: unknown setting`).join('; ');
        }
        return `${where || '(root)'}: ${issue.message}`;
      })
      .join('; ');
    throw new ConfigError(`Platform config file ${path} is invalid: ${problems}`);
  }
  const file = parsed.data;
  const base = dirname(resolve(path));
  const tenants: Tenant[] = [];
  for (const entry of file.tenants) {
    const configPath = isAbsolute(entry.config) ? entry.config : resolve(base, entry.config);
    let config: RangefinderConfig;
    try {
      config = loadConfig(configPath);
    } catch (error) {
      if (error instanceof ConfigError) throw new ConfigError(`Tenant "${entry.id}": ${error.message}`);
      throw error;
    }
    if (config.store && !entry.passEnv.includes(config.store.keyEnv)) {
      throw new ConfigError(
        `Tenant "${entry.id}": its store key is read from ${config.store.keyEnv} (store.keyEnv), which must be listed in its passEnv.`,
      );
    }
    tenants.push({
      id: entry.id,
      name: entry.name ?? entry.id,
      status: 'active',
      hosts: entry.hosts,
      config,
      env: pickEnv(env, entry.passEnv),
    });
  }
  // The registry's own refusals, said now and not at the first request.
  new InMemoryTenantRegistry(tenants);
  const sharing = firstIdentityClash(tenants.map((one) => ({ id: one.id, identity: one.config.identity })));
  if (sharing !== null) throw new ConfigError(identityClashMessage(sharing[0], sharing[1]));
  const adminHost = file.platform?.adminHost;
  if (adminHost !== undefined) {
    const clash = tenants.find((one) => one.hosts.includes(adminHost));
    if (clash) {
      throw new ConfigError(
        `The host ${adminHost} is the platform admin host (platform.adminHost), so the tenant "${clash.id}" may not answer to it.`,
      );
    }
  }
  return { file, tenants };
}

/**
 * The limits a platform file asks for. No section: the generous defaults, because a deployment
 * serving several tenants should not run unlimited unless it says so. Fields left out keep their
 * defaults.
 *
 * `limits: off` switches off the request limits and the budgets, and nothing else: addresses a
 * tenant admin controls still go through the deny list (private, loopback and link-local
 * addresses are refused, connections pinned to the address judged). Only
 * `unsafeAllowPrivateTenantUrls: true` removes that, and then nothing is applied at all (undefined,
 * as before) or, with a `limits` section, the section's limits without the deny list.
 */
export function platformLimitsFromFile(
  limits: PlatformConfig['limits'],
  now?: () => number,
  options: { unsafeAllowPrivateTenantUrls?: boolean | undefined } = {},
): PlatformLimits | undefined {
  const unsafe = options.unsafeAllowPrivateTenantUrls === true;
  if (limits === 'off') return unsafe ? undefined : new PlatformLimits({ denyPrivate: {} }, now);
  const given = limits ?? {};
  const config: PlatformLimitsConfig = {};
  if (given.perTenantRequestsPerMinute !== undefined) {
    config.tenantRequests = { perMinute: given.perTenantRequestsPerMinute };
  }
  if (given.platformRequestsPerMinute !== undefined) {
    config.platformRequests = { perMinute: given.platformRequestsPerMinute };
  }
  if (given.adminRequestsPerMinute !== undefined) {
    config.platformAdminRequests = { perMinute: given.adminRequestsPerMinute };
  }
  if (given.unknownHostPerMinute !== undefined) {
    config.unknownHosts = {
      all: { perMinute: given.unknownHostPerMinute },
      perHost: { perMinute: Math.max(1, Math.floor(given.unknownHostPerMinute / 4)) },
    };
  }
  if (given.outboundPerHour !== undefined) {
    config.tenantOutbound = { limit: given.outboundPerHour, windowMs: 3_600_000 };
  }
  if (given.modelCallsPerDay !== undefined) {
    config.tenantModelCalls = { limit: given.modelCallsPerDay, windowMs: 86_400_000 };
  }
  if (given.allowHosts !== undefined) config.denyPrivate = { allowHosts: given.allowHosts };
  if (given.pinConnections !== undefined) config.pinConnections = given.pinConnections;
  if (given.maxSessionHours !== undefined || given.maxSessionIdleMinutes !== undefined) {
    config.sessions = { hours: given.maxSessionHours ?? 720, idleMinutes: given.maxSessionIdleMinutes ?? 0 };
  }
  if (
    given.auditRetentionDays !== undefined ||
    given.maxAuditRetentionDays !== undefined ||
    given.tenantAuditStreamAllowed !== undefined ||
    given.tenantAuditStreamHosts !== undefined
  ) {
    const maxRetentionDays = given.maxAuditRetentionDays ?? AUDIT_RETENTION_MAX_DAYS;
    config.audit = {
      // A default above the longest allowed would never apply: the longest wins.
      defaultRetentionDays: Math.min(
        given.auditRetentionDays ?? AUDIT_RETENTION_DEFAULT_DAYS,
        maxRetentionDays,
      ),
      maxRetentionDays,
      streamAllowed: given.tenantAuditStreamAllowed ?? false,
      allowedHosts: given.tenantAuditStreamHosts ?? [],
    };
  }
  if (unsafe) config.denyPrivate = false;
  return PlatformLimits.withDefaults(config, now);
}
