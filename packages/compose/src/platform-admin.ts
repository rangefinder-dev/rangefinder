import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { PlatformTelemetryResponse } from '@rangefinder-dev/core';
import {
  isSecretName,
  MAX_SECRET_VALUE_BYTES,
  MAX_SECRETS,
  newKey,
  openStore,
  PlatformConflictError,
  type PlatformStore,
  readKey,
  StoreError,
  type TenantRecord,
} from '@rangefinder-dev/store';
import { z } from 'zod';
import type { Env } from './compose.js';
import { asciiLower, ConfigError, type RangefinderConfig, RangefinderConfigSchema } from './config.js';
import { identityClashMessage } from './identity-clash.js';
import {
  isTenantLimit,
  MAX_TENANT_LIMIT,
  type PlatformLimits,
  parseTenantLimits,
  type TenantLimitOverride,
  type TenantUsage,
} from './limits.js';
import {
  isAuditStore,
  type PlatformAuditEntry,
  type PlatformAuditLog,
  type PlatformAuditPage,
  type PlatformAuditQuery,
  type PlatformAuditStats,
} from './platform-audit.js';
import { describePassable, envNamesOf, refuseEnv } from './platform-config.js';
import { settingSchemas } from './settings.js';
import type { SignupNotices } from './system-mail.js';
import { DEFAULT_TENANT_ID, notForSharedHosting, TENANT_HOST, TENANT_ID } from './tenant.js';
import type { TenantExporterPolicy } from './tenant-exporter.js';
import { type DataKeyRotation, type RotationStep, rotateTenantDataKey } from './tenant-key-rotation.js';
import type { PlatformTenantRegistry } from './tenant-registry.js';
import { type TenantSettingsEditor, TenantSettingsService } from './tenant-settings.js';

/**
 * What the platform admin may do to tenants. It writes only through the platform store and the
 * registry, records every act in the platform audit log, and reads nothing of any tenant's work: a
 * tenant is shown by id, name, status, host names, counts and the names of environment variables.
 * No config, no admin address, no key and no secret is ever returned.
 */

/** The id the platform's own sign-in cookies carry: no tenant may have it. */
const RESERVED_IDS: readonly string[] = [DEFAULT_TENANT_ID, 'platform', 'signup'];
/** The variable a new tenant's data key is handed over in. The key itself never leaves the store. */
export const TENANT_STORE_KEY_ENV = 'RANGEFINDER_TENANT_STORE_KEY';

/**
 * What stops a tenant's requests for the length of one act that needs its store to be still, and
 * lets them go again afterwards (even when the act failed). Given by the running server; a command
 * line has none and may only change the data key of a tenant that is not being served.
 */
export interface TenantQuiesce {
  /**
   * Refuses the tenant's new requests (503 "tenant_busy"), stops its scheduled work, waits for the
   * requests it is answering, and lets its runtime go. Throws when the requests do not end in time.
   */
  quiesce(id: string): Promise<{ release(): void }>;
}

export interface PlatformActor {
  name: string;
  email: string;
}

export type PlatformAdminErrorCode =
  | 'invalid'
  | 'invalid_config'
  | 'not_found'
  | 'conflict'
  | 'listed_in_file'
  | 'deleted'
  | 'not_deleted'
  | 'confirm_mismatch'
  | 'not_pending'
  | 'pending'
  | 'rotation_failed'
  | 'audit_failed';

/** A refusal in plain words that is safe to show: it names no secret and no tenant data. */
export class PlatformAdminError extends Error {
  readonly code: PlatformAdminErrorCode;
  /** For `invalid_config`: where, and what is wrong (never the value). */
  readonly problems: readonly { path: string; message: string }[];
  constructor(
    code: PlatformAdminErrorCode,
    message: string,
    problems: readonly { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'PlatformAdminError';
    this.code = code;
    this.problems = problems;
  }
}

/** What the platform admin sees of one tenant. Counts and names only. */
export interface PlatformTenantView {
  id: string;
  name: string;
  status: 'active' | 'suspended' | 'pending' | 'deleted';
  hosts: string[];
  source: 'config file' | 'platform store';
  /** For a tenant waiting for approval: the address of the person who asked, so that it can be decided. Null otherwise. */
  requestedBy: string | null;
  /** The kind of sign-in the tenant uses ("oidc", "trusted-proxy", "aws-alb"), or null when its config cannot be read. */
  identityKind: string | null;
  /** How many tenant admins are named. Their addresses are not shown. */
  adminCount: number | null;
  /** Names of the platform environment variables the tenant is passed, and whether each is set. Never a value. */
  env: { name: string; set: boolean }[];
  deletedAt: string | null;
}

const Hosts = z
  .array(
    z
      .string()
      .transform(asciiLower)
      .pipe(z.string().regex(TENANT_HOST, 'must be a lower case host name with no port')),
  )
  .min(1)
  .max(20);
const Admins = z
  .array(z.email().max(254))
  .min(1)
  .max(50)
  .transform((emails) => [...new Set(emails.map(asciiLower))]);

/** What a tenant has when it is made with no settings of its own: nothing connected, nothing switched on. */
const MINIMAL_CONFIG = {
  modules: { plan: false, review: false, boardSummary: false },
  tracker: { kind: 'none' },
} as const;

export const CreateTenantSchema = z.strictObject({
  id: z.string().regex(TENANT_ID, 'must be lower case letters, digits and hyphens, starting with a letter'),
  name: z.string().trim().min(1).max(100).optional(),
  hosts: Hosts,
  /** The tenant's first admins, by address. */
  admins: Admins,
  /** The tenant's sign-in: the same as `identity` in a config file. Secrets are named by environment variable. */
  identity: z.record(z.string(), z.unknown()),
  /** The rest of the tenant's config (modules, tracker, source control and so on), as in a config file. Left out, no module is on and there is no tracker. */
  config: z.record(z.string(), z.unknown()).default({}),
  /**
   * Secrets written into the tenant's own vault as it is made, by name (the name a setting names,
   * such as `tokenEnv: ACME_JIRA_TOKEN`): write-only, sealed with the tenant's own data key, never
   * shown again. Each is kept for the purpose "other", the one connections read.
   */
  secrets: z.record(z.string(), z.string().min(1)).optional(),
});

/** The limits a platform admin sets for one tenant. A number sets it; null takes that one back to the platform's. */
export const TenantLimitsSchema = z
  .strictObject({
    requestsPerMinute: z.number().int().min(1).max(MAX_TENANT_LIMIT).nullable().optional(),
    outboundPerHour: z.number().int().min(1).max(MAX_TENANT_LIMIT).nullable().optional(),
    modelCallsPerDay: z.number().int().min(1).max(MAX_TENANT_LIMIT).nullable().optional(),
    /** The most access tokens active at once. Null switches tokens off for the tenant (they are off until set). */
    apiTokens: z.number().int().min(1).max(500).nullable().optional(),
    /** The most people SCIM may keep active at once. Null switches SCIM off for the tenant (it is off until set). */
    scimPeople: z.number().int().min(1).max(100_000).nullable().optional(),
  })
  .refine((limits) => Object.keys(limits).length > 0, 'says nothing to change');

/** The platform's own numbers: null where that limit is off. */
export interface PlatformNumbers {
  requestsPerMinute: number | null;
  outboundPerHour: number | null;
  modelCallsPerDay: number | null;
}

/** One tenant's limits and use, as the platform admin sees them. Numbers only. */
export interface PlatformTenantUsage extends TenantUsage {
  id: string;
  name: string;
  status: PlatformTenantView['status'];
  /** What a platform admin set for this tenant; a part left out is the platform's. */
  limits: TenantLimitOverride;
  /** The platform's own numbers, null where that limit is off. */
  platform: PlatformNumbers;
}

export const EditTenantSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    hosts: Hosts.optional(),
    identity: z.record(z.string(), z.unknown()).optional(),
    admins: Admins.optional(),
  })
  .refine((edit) => Object.keys(edit).length > 0, 'says nothing to change');

export const ConfirmSchema = z.strictObject({ confirm: z.string().max(100) });
export const RotateDataKeySchema = z.strictObject({
  confirm: z.string().max(100),
  /** Check what would be sealed again and change nothing. */
  dryRun: z.boolean().optional(),
});

export interface PlatformAdminOptions {
  store: PlatformStore;
  registry: PlatformTenantRegistry;
  audit: PlatformAuditLog;
  /** Where a new tenant's settings store file is made: `<dir>/<id>.db`. */
  tenantsDir: string;
  /** The platform admin host: no tenant may answer to it. */
  adminHost: string;
  /** The public sign-up host, where there is one: no tenant may answer to it either. Its presence means sign-up is on. */
  signupHost?: string;
  /**
   * Days a sign-up may wait for approval (`signup.pendingTtlDays`). Left out: a waiting sign-up
   * never expires (a deployment with no sign-up has none).
   */
  pendingTtlDays?: number;
  /** For tests: the clock, in milliseconds. */
  now?: () => number;
  /** What the platform file says about telemetry (docs/telemetry.md), for the Telemetry section. */
  telemetry?: {
    platformConfigured: boolean;
    tenantExportersAllowed: boolean;
    /** Where a tenant's own exporter is set up and stopped; it writes its audit entries through this admin. */
    policy?: TenantExporterPolicy;
  };
  /**
   * Tells the person who asked for a tenant how it went (approved, rejected, expired): see
   * docs/email.md. Left out: nobody is told. Handing over never waits and never fails.
   */
  notices?: SignupNotices;
  /** The platform's environment, only to say which named variables are set. Values are never read out. */
  env?: Env;
  /** The name of the platform key's variable: no tenant may be passed it. */
  platformKeyEnv: string;
  /** Every other variable the platform itself reads (sign-in and session secrets): no tenant may be passed one. */
  ownEnv?: readonly string[];
  /**
   * The names (or prefixes ending in "_") a tenant made or edited here may be passed: the platform
   * file's `platform.passableEnv`. Empty or left out: none.
   */
  passableEnv?: readonly string[];
  /** For the editor a tenant's own admins use (see `settingsFor`): how it checks addresses and the sign-in provider. */
  /** For tests: called between the steps of a change of a data key; a throw is a crash at that step. */
  rotationFault?: (step: RotationStep) => void;
  /** The running limits: what a tenant has used, and where its own limits are put in force. Left out (a command line with no server): limits are saved and not applied. */
  limits?: PlatformLimits;
  tenantSettings?: {
    /** Refuses (throws) a host a tenant may not reach, as the platform's deny list does. */
    checkHost?: (host: string) => Promise<void>;
    /** The tenant's guarded fetch, for trying a sign-in provider. */
    fetchFor?: (tenantId: string) => typeof fetch | undefined;
    /** Every address a host resolves to, for the sign-in provider check. For tests. */
    resolve?: (host: string) => Promise<string[]>;
  };
}

/** The members of an options object that are set, so that an unset one is left out (not given as undefined). */
const pickDefined = <T extends object>(options: T): Partial<T> =>
  Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as Partial<T>;

const problemsOf = (error: z.ZodError): { path: string; message: string }[] =>
  error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.join('.') || '(root)',
    message: issue.code === 'unrecognized_keys' ? `unknown setting: ${issue.keys.join(', ')}` : issue.message,
  }));

/** A sign-up that has waited longer than `days` days for approval, as of `at` (milliseconds). */
export function isExpiredPending(
  record: { status: string; deletedAt: string | null; pendingSince: string | null },
  days: number | undefined,
  at: number,
): boolean {
  if (days === undefined || record.status !== 'pending' || record.deletedAt !== null) return false;
  const since = record.pendingSince === null ? Number.NaN : Date.parse(record.pendingSince);
  return Number.isFinite(since) && since + days * 86_400_000 <= at;
}

const NO_USAGE: TenantUsage = {
  requests: { admitted: 0, refused: 0, sinceMs: 0 },
  outbound: null,
  models: null,
  requestsPerMinute: null,
};

const MISSING = (id: string): PlatformAdminError =>
  new PlatformAdminError('not_found', `There is no tenant "${id}".`);

export class PlatformAdmin {
  readonly #settings: TenantSettingsService;
  /** Tenants whose data key is being changed now: a second request for one is refused. */
  readonly #rotating = new Set<string>();

  constructor(private readonly options: PlatformAdminOptions) {
    this.#settings = new TenantSettingsService({
      store: options.store,
      registry: options.registry,
      audit: options.audit,
      passableEnv: options.passableEnv ?? [],
      ownEnv: [options.platformKeyEnv, ...(options.ownEnv ?? [])],
      envSet: (name) => (options.env?.[name] ?? '') !== '',
      platformSignIn: options.signupHost !== undefined,
      ...(options.limits ? { sessionMaximums: () => options.limits?.sessionMaximums() } : {}),
      ...pickDefined(options.tenantSettings ?? {}),
    });
    const policy = options.telemetry?.policy;
    if (policy) {
      policy.audit = (action, tenant, by, detail) => this.#record(by, action, tenant, detail);
    }
  }

  /**
   * The narrow door a tenant's own admins use: it can replace the editable sections of that one
   * tenant's config (connections, admins, sign-in, modules) and read its earlier versions, and
   * nothing else. It cannot change the tenant's id, name, hosts, status, limits, store or key, and
   * it is bound to one tenant, so it cannot reach another. The platform's writer does the saving.
   */
  settingsFor(id: string): TenantSettingsEditor {
    return this.#settings.forTenant(id);
  }

  // Reading ---------------------------------------------------------------------------------

  async list(): Promise<PlatformTenantView[]> {
    const views: PlatformTenantView[] = [];
    for (const summary of this.options.registry.summaries()) views.push(await this.#view(summary.id));
    return views;
  }

  async get(id: string): Promise<PlatformTenantView> {
    return this.#view(id);
  }

  /**
   * Each tenant's limits and what it has used: counts and numbers only. Requests are counted by
   * this process since it started; outbound calls and model calls are the budgets' own windows.
   */
  async usage(): Promise<{ tenants: PlatformTenantUsage[]; limitsOn: boolean }> {
    const saved = new Map(
      this.options.store.allTenantLimits().map((row) => [row.tenantId, parseTenantLimits(row.limits)]),
    );
    const live = this.options.limits;
    const platform: PlatformNumbers = live?.platformNumbers() ?? {
      requestsPerMinute: null,
      outboundPerHour: null,
      modelCallsPerDay: null,
    };
    return {
      limitsOn: live !== undefined,
      tenants: this.options.registry.summaries().map((summary) => ({
        id: summary.id,
        name: summary.name,
        status: summary.status,
        ...(live?.usage(summary.id) ?? NO_USAGE),
        limits: saved.get(summary.id) ?? {},
        platform,
      })),
    };
  }

  /**
   * Sets (or, with null, takes back) a tenant's own limits: requests a minute, outbound calls an
   * hour, model calls a day. They are kept in the platform store and put in force at once where the
   * server is running. Each applies only where the platform has that limit on, and the platform-wide
   * ceiling stays above them. Only a tenant kept in the platform store has them.
   */
  async setLimits(actor: PlatformActor, id: string, input: unknown): Promise<PlatformTenantUsage> {
    const parsed = TenantLimitsSchema.safeParse(input);
    if (!parsed.success)
      throw new PlatformAdminError('invalid', 'That is not a change of limits.', problemsOf(parsed.error));
    const record = this.#stored(id);
    if (record.deletedAt !== null) {
      throw new PlatformAdminError(
        'deleted',
        `The tenant "${id}" is deleted: restore it before changing it.`,
      );
    }
    const kinds = this.options.limits?.kinds();
    const asked = parsed.data;
    const refuse = (what: string, on: boolean | undefined): void => {
      if (on === false) {
        throw new PlatformAdminError(
          'invalid',
          `The platform has no limit on ${what}: there is nothing to set for a tenant.`,
        );
      }
    };
    if (typeof asked.requestsPerMinute === 'number') refuse('requests', kinds?.requests);
    if (typeof asked.outboundPerHour === 'number') refuse('outbound calls', kinds?.outbound);
    if (typeof asked.modelCallsPerDay === 'number') refuse('model calls', kinds?.models);
    const next: TenantLimitOverride = parseTenantLimits(
      this.options.store.allTenantLimits().find((row) => row.tenantId === id)?.limits ?? '{}',
    );
    for (const key of [
      'requestsPerMinute',
      'outboundPerHour',
      'modelCallsPerDay',
      'apiTokens',
      'scimPeople',
    ] as const) {
      const value = asked[key];
      if (value === null) delete next[key];
      else if (value !== undefined && isTenantLimit(value)) next[key] = value;
    }
    const empty = Object.keys(next).length === 0;
    this.options.store.setTenantLimits(id, empty ? null : JSON.stringify(next));
    this.options.limits?.setTenantLimits(id, empty ? undefined : next);
    // 0 says "the platform's own number": a limit is never 0.
    await this.#record(actor, 'tenant.limits-changed', id, {
      requestsPerMinute: next.requestsPerMinute ?? 0,
      outboundPerHour: next.outboundPerHour ?? 0,
      modelCallsPerDay: next.modelCallsPerDay ?? 0,
      apiTokens: next.apiTokens ?? 0,
      scimPeople: next.scimPeople ?? 0,
    });
    const view = (await this.usage()).tenants.find((one) => one.id === id);
    if (!view) throw MISSING(id);
    return view;
  }

  /**
   * Where telemetry goes and how sending is going, from what the platform store recorded: the
   * platform's exporter and each tenant's. Hosts, counters and fixed words only.
   */
  telemetry(): PlatformTelemetryResponse {
    return {
      exporters: this.options.store.telemetryExporters(),
      platformConfigured: this.options.telemetry?.platformConfigured ?? false,
      tenantExportersAllowed: this.options.telemetry?.tenantExportersAllowed ?? false,
    };
  }

  /**
   * The kill switch: stops one tenant's own exporter at once (or lets it go again). Its setting stays
   * as the tenant wrote it; the platform's own exporter is not touched. Audited.
   */
  async setExporterSuspended(
    actor: PlatformActor,
    id: string,
    input: unknown,
  ): Promise<PlatformTelemetryResponse> {
    const parsed = z.strictObject({ suspended: z.boolean() }).safeParse(input);
    if (!parsed.success) {
      throw new PlatformAdminError(
        'invalid',
        'Say whether to stop the exporter: { "suspended": true } or false.',
      );
    }
    const { suspended } = parsed.data;
    const policy = this.options.telemetry?.policy;
    if (!policy) throw new PlatformAdminError('not_found', 'Tenant exporters are not set up here.');
    if (!(await policy.setSuspended(id, suspended, { name: actor.name, email: actor.email }))) {
      throw new PlatformAdminError('not_found', `There is no exporter recorded for "${id}".`);
    }
    return this.telemetry();
  }

  /** Which variable names a tenant made or edited here may name: whole names and prefixes. For the create form. */
  passable(): { names: string[]; prefixes: string[] } {
    return describePassable(this.options.passableEnv ?? []);
  }

  audit(query: PlatformAuditQuery = {}): Promise<PlatformAuditEntry[]> {
    return this.options.audit.list(query);
  }

  /** A page of the log, newest first, after the cursor of an earlier page. */
  async auditPage(query: PlatformAuditQuery = {}): Promise<PlatformAuditPage> {
    const log = this.options.audit;
    if (isAuditStore(log)) return log.page(query);
    const limit = Math.min(200, Math.max(1, Math.floor(query.limit ?? 50)));
    const found = await log.list({ ...query, limit: 500 });
    const after = found.filter((entry) => query.before === undefined || entry.id < query.before);
    const entries = after.slice(0, limit);
    const last = entries[entries.length - 1];
    return { entries, nextCursor: after.length > limit && last ? last.id : null };
  }

  /** Every matching entry, oldest first, one at a time. Empty for a log that cannot be streamed. */
  auditExport(query: Pick<PlatformAuditQuery, 'tenant' | 'action'> = {}): AsyncGenerator<PlatformAuditEntry> {
    const log = this.options.audit;
    if (isAuditStore(log)) return log.export(query);
    return (async function* () {
      yield* (await log.list({ ...query, limit: 500 })).reverse();
    })();
  }

  /** How big the log is and how long it is kept, for the Health line. Null for a log that cannot say. */
  async auditStats(): Promise<PlatformAuditStats | null> {
    const log = this.options.audit;
    return isAuditStore(log) ? log.stats() : null;
  }

  /** Removes entries past the retention now (a write does it at most once an hour by itself). */
  async pruneAudit(): Promise<{ removed: number }> {
    const log = this.options.audit;
    return isAuditStore(log) ? log.prune() : { removed: 0 };
  }

  /** A platform admin signed in. Recorded as an act on the platform itself, with no tenant. Throws `audit_failed`. */
  async signedIn(actor: PlatformActor): Promise<void> {
    try {
      await this.options.audit.record({
        by: { name: actor.name, email: actor.email },
        action: 'platform.signed-in',
        tenant: null,
        detail: {},
      });
    } catch {
      throw new PlatformAdminError('audit_failed', 'The sign-in could not be written to the audit log.');
    }
  }

  // Acts ------------------------------------------------------------------------------------

  /**
   * Makes a tenant: its own settings store file and its own data key (sealed under the platform key
   * and never handed back), its first admins, its sign-in and the rest of its config, all checked as
   * a config file is.
   */
  async create(actor: PlatformActor, input: unknown): Promise<PlatformTenantView> {
    const parsed = CreateTenantSchema.safeParse(input);
    if (!parsed.success)
      throw new PlatformAdminError('invalid', 'That is not a tenant.', problemsOf(parsed.error));
    const { id, hosts, admins } = parsed.data;
    const config = this.#insert(parsed.data, { by: actor });
    await this.#record(actor, 'tenant.created', id, {
      hosts: hosts.length,
      admins: admins.length,
      identity: config.identity.kind,
      // How many, never which: the names of a tenant's secrets are its own.
      secrets: Object.keys(parsed.data.secrets ?? {}).length,
    });
    return this.#view(id);
  }

  /**
   * Makes a tenant that a person asked for through self-service sign-up: their address is its first
   * admin, its sign-in is the platform's, and `pending` holds it until a platform admin approves it.
   * Writes no audit entry: the sign-up service records its own. Everything else is checked as for `create`.
   */
  async createForSignup(input: {
    id: string;
    name: string;
    host: string;
    admin: string;
    config: Record<string, unknown>;
    pending: boolean;
    inviteHash?: string;
  }): Promise<PlatformTenantView> {
    this.#insert(
      {
        id: input.id,
        name: input.name,
        hosts: [input.host],
        admins: [input.admin],
        identity: { kind: 'platform' },
        config: input.config,
      },
      {
        pending: input.pending,
        createdBy: asciiLower(input.admin),
        ...(input.inviteHash !== undefined ? { inviteHash: input.inviteHash } : {}),
      },
    );
    return this.#view(input.id);
  }

  /** Approves a tenant that sign-up made and held. It starts answering at once. */
  async approve(actor: PlatformActor, id: string): Promise<PlatformTenantView> {
    const record = this.#stored(id);
    if (record.status !== 'pending' || record.deletedAt !== null) {
      throw new PlatformAdminError('not_pending', `The tenant "${id}" is not waiting for approval.`);
    }
    if (this.isExpiredPending(record)) {
      throw new PlatformAdminError(
        'not_pending',
        `The sign-up "${id}" waited too long and has expired: remove it, and ask the person to sign up again.`,
      );
    }
    if (!this.options.store.approve(id)) {
      throw new PlatformAdminError('not_pending', `The tenant "${id}" is not waiting for approval.`);
    }
    this.#tell('approved', record);
    await this.#record(actor, 'signup.approved', id, {});
    return this.#view(id);
  }

  /** Turns down a tenant that sign-up made and held: it is removed, and its address is free again. */
  async reject(actor: PlatformActor, id: string): Promise<{ id: string; rejected: true }> {
    const record = this.#stored(id);
    if (record.status !== 'pending' || record.deletedAt !== null || !this.options.store.discardPending(id)) {
      throw new PlatformAdminError('not_pending', `The tenant "${id}" is not waiting for approval.`);
    }
    this.#tell('rejected', record);
    await this.#record(actor, 'signup.rejected', id, {});
    return { id, rejected: true };
  }

  /**
   * Tells the person who asked for this tenant (the address they signed up with, never anything
   * else) what became of it. A tenant a platform admin made has no such person and nothing is sent.
   */
  #tell(what: keyof SignupNotices, record: { id: string; hosts: string[]; createdBy: string | null }): void {
    const notices = this.options.notices;
    if (!notices || record.createdBy === null) return;
    try {
      notices[what](record.createdBy, { id: record.id, host: record.hosts[0] ?? '' });
    } catch {
      // Telling is a courtesy: whatever it does, the act itself is done.
    }
  }

  /** Whether waiting sign-ups expire here (`pendingTtlDays` is set). */
  get expiresPending(): boolean {
    return this.options.pendingTtlDays !== undefined;
  }

  /**
   * Whether a tenant is a sign-up that waited longer than `pendingTtlDays` for approval. A deployment
   * that sets no limit has none. A waiting sign-up with no readable start is not expired.
   */
  isExpiredPending(record: {
    status: string;
    deletedAt: string | null;
    pendingSince: string | null;
  }): boolean {
    return isExpiredPending(record, this.options.pendingTtlDays, (this.options.now ?? Date.now)());
  }

  /**
   * Removes every sign-up that waited longer than `pendingTtlDays` for approval, as a rejection does
   * (it never ran, so nothing of it exists, and its address is free again). One audit entry
   * `signup.expired` for each, naming the tenant id and the number of days and no person. `actor` is
   * the platform admin who asked, or null when the server's own look does it. If an entry cannot be
   * written the rest are still removed, and the answer is `audit_failed` after all are done.
   */
  async expirePending(actor: PlatformActor | null): Promise<{ expired: string[] }> {
    const days = this.options.pendingTtlDays;
    if (days === undefined) {
      throw new PlatformAdminError('invalid', 'Sign-up is not switched on, so no sign-up can expire.');
    }
    const by = actor ?? { name: 'Sign-up', email: 'sign-up-expiry' };
    const expired: string[] = [];
    let unwritten = 0;
    for (const record of this.options.store.list()) {
      if (!this.isExpiredPending(record)) continue;
      if (!this.options.store.discardPending(record.id)) continue;
      expired.push(record.id);
      // The one message that follows a schedule: the person is told that their request ended.
      this.#tell('expired', record);
      try {
        await this.options.audit.record({
          by,
          action: 'signup.expired',
          tenant: record.id,
          detail: { days },
        });
      } catch {
        unwritten += 1;
      }
    }
    if (unwritten > 0) {
      throw new PlatformAdminError(
        'audit_failed',
        `${expired.length} expired sign-up${expired.length === 1 ? ' was' : 's were'} removed, but ${unwritten} could not be written to the audit log. Check the log file.`,
      );
    }
    return { expired };
  }

  /** Checks and stores a new tenant. No await: the checks and the insert are one step, so two requests cannot both pass. */
  #insert(
    data: z.output<typeof CreateTenantSchema>,
    extra: { pending?: boolean; createdBy?: string; inviteHash?: string; by?: PlatformActor },
  ): RangefinderConfig {
    const { id, hosts, admins, identity } = data;
    if (RESERVED_IDS.includes(id)) {
      throw new PlatformAdminError('invalid', `The id "${id}" is kept for the platform: choose another.`);
    }
    if ('store' in data.config) {
      throw new PlatformAdminError(
        'invalid',
        'The platform decides where a tenant keeps its settings: leave "store" out.',
      );
    }
    this.#refuseReservedHost(hosts);
    const storePath = join(this.options.tenantsDir, `${id}.db`);
    const config = this.#checked({
      // A tenant made with little or nothing starts with no tracker and every module off, and its
      // first admin is shown the first-run checklist (docs/setup-walkthrough.md) in place of an error.
      ...MINIMAL_CONFIG,
      ...data.config,
      identity,
      admins,
      store: { path: storePath, keyEnv: TENANT_STORE_KEY_ENV },
    });
    if (existsSync(storePath)) {
      throw new PlatformAdminError(
        'conflict',
        `A settings file from an earlier tenant "${id}" is still on disk. Remove it, or choose another id.`,
      );
    }
    const secrets = this.#checkedSecrets(data.secrets);
    // A name written to the vault is read from there first, so it is not one the platform passes.
    const passEnv = this.#passEnvOf(config, Object.keys(secrets));
    const dataKey = readKey(newKey(), 'tenant key');
    let wroteStore = false;
    try {
      this.options.registry.refuseClash(id, hosts, storePath);
      this.#refuseSharedSignIn(id, config.identity);
      mkdirSync(this.options.tenantsDir, { recursive: true, mode: 0o700 });
      if (Object.keys(secrets).length > 0) {
        wroteStore = true;
        this.#writeSecrets(
          storePath,
          dataKey,
          secrets,
          extra.by ?? { name: 'Platform admin', email: 'platform-admin' },
        );
      }
      this.options.store.insert(
        {
          id,
          name: data.name ?? id,
          hosts,
          config: JSON.stringify(config),
          passEnv,
          storePath,
          legacySessionsUntil: null,
          ...(extra.pending ? { pending: true } : {}),
          ...(extra.createdBy !== undefined ? { createdBy: extra.createdBy } : {}),
          ...(extra.inviteHash !== undefined ? { inviteHash: extra.inviteHash } : {}),
        },
        dataKey,
      );
    } catch (error) {
      // The settings file was made by this very call and holds nothing else: it goes with the refusal.
      if (wroteStore) rmSync(storePath, { force: true });
      throw this.#asConflict(error);
    }
    return config;
  }

  /** Renames, moves to other hosts, or changes the sign-in or first admins. Each change is its own audit entry. */
  async edit(actor: PlatformActor, id: string, input: unknown): Promise<PlatformTenantView> {
    const parsed = EditTenantSchema.safeParse(input);
    if (!parsed.success)
      throw new PlatformAdminError('invalid', 'That is not a change.', problemsOf(parsed.error));
    const record = this.#stored(id);
    if (record.deletedAt !== null) {
      throw new PlatformAdminError(
        'deleted',
        `The tenant "${id}" is deleted: restore it before changing it.`,
      );
    }
    const edit = parsed.data;
    if (edit.hosts) this.#refuseAdminHost(edit.hosts);
    let config: string | undefined;
    if (edit.identity !== undefined || edit.admins !== undefined) {
      let current: Record<string, unknown>;
      try {
        current = JSON.parse(record.config) as Record<string, unknown>;
      } catch {
        throw new PlatformAdminError('invalid', 'The stored config of this tenant cannot be read.');
      }
      const next = this.#checked({
        ...current,
        ...(edit.identity !== undefined ? { identity: edit.identity } : {}),
        ...(edit.admins !== undefined ? { admins: edit.admins } : {}),
      });
      try {
        this.#refuseSharedSignIn(id, next.identity);
      } catch (error) {
        throw this.#asConflict(error);
      }
      config = JSON.stringify(next);
    }
    const passEnv = config ? this.#passEnvOf(JSON.parse(config) as RangefinderConfig) : undefined;
    try {
      if (edit.hosts) this.options.registry.refuseClash(id, edit.hosts, record.storePath);
      this.options.store.update(id, {
        ...(edit.name !== undefined ? { name: edit.name } : {}),
        ...(edit.hosts ? { hosts: edit.hosts } : {}),
        ...(config ? { config } : {}),
        ...(passEnv ? { passEnv } : {}),
      });
    } catch (error) {
      throw this.#asConflict(error);
    }
    if (edit.name !== undefined) await this.#record(actor, 'tenant.renamed', id, {});
    if (edit.hosts) await this.#record(actor, 'tenant.hosts-changed', id, { hosts: edit.hosts.length });
    if (edit.identity !== undefined)
      await this.#record(actor, 'tenant.config-changed', id, { changed: 'identity' });
    if (edit.admins !== undefined)
      await this.#record(actor, 'tenant.admins-changed', id, { admins: edit.admins.length });
    return this.#view(id);
  }

  async suspend(actor: PlatformActor, id: string): Promise<PlatformTenantView> {
    this.#refusePending(this.#stored(id));
    this.options.registry.setStatus(id, 'suspended');
    await this.#record(actor, 'tenant.suspended', id, {});
    return this.#view(id);
  }

  async resume(actor: PlatformActor, id: string): Promise<PlatformTenantView> {
    const record = this.#stored(id);
    if (record.deletedAt !== null) {
      throw new PlatformAdminError('deleted', `The tenant "${id}" is deleted: restore it first.`);
    }
    this.#refusePending(record);
    this.options.registry.setStatus(id, 'active');
    await this.#record(actor, 'tenant.resumed', id, {});
    return this.#view(id);
  }

  /** The first delete: the tenant stops answering and is marked, with all it holds kept. The person types its id to confirm. */
  async remove(actor: PlatformActor, id: string, input: unknown): Promise<PlatformTenantView> {
    this.#confirmed(id, input);
    const record = this.#stored(id);
    if (record.deletedAt !== null) {
      throw new PlatformAdminError('deleted', `The tenant "${id}" is already deleted.`);
    }
    this.options.store.setDeleted(id, true);
    await this.#record(actor, 'tenant.deleted', id, { stage: 'soft' });
    return this.#view(id);
  }

  /** Undoes the first delete. The tenant stays suspended until it is resumed. */
  async restore(actor: PlatformActor, id: string): Promise<PlatformTenantView> {
    const record = this.#stored(id);
    if (record.deletedAt === null) {
      throw new PlatformAdminError('not_deleted', `The tenant "${id}" is not deleted.`);
    }
    this.options.store.setDeleted(id, false);
    await this.#record(actor, 'tenant.restored', id, {});
    return this.#view(id);
  }

  /**
   * The second, permanent delete: the record, the host names and the sealed data key go, so the
   * tenant's settings file can no longer be opened by anyone. The file itself is left on disk for an
   * operator to remove: the platform admin does not delete files.
   */
  async purge(actor: PlatformActor, id: string, input: unknown): Promise<{ id: string; purged: true }> {
    this.#confirmed(id, input);
    const record = this.#stored(id);
    if (record.deletedAt === null) {
      throw new PlatformAdminError(
        'not_deleted',
        `Delete the tenant "${id}" first: only a deleted tenant is purged.`,
      );
    }
    this.options.store.purge(id);
    await this.#record(actor, 'tenant.purged', id, { stage: 'purged' });
    return { id, purged: true };
  }

  /**
   * Changes the tenant's own data key: a new key is made, everything the tenant's store holds sealed
   * under the old one is sealed again in one transaction, and the new key is made current (see
   * tenant-key-rotation.ts for why a crash anywhere leaves a state that opens and can be finished).
   * While it runs the tenant answers 503 "tenant_busy" (`quiesce`), and afterwards it is built again
   * from its new key. Its status is never changed, so a suspended or waiting tenant stays so. Without
   * `quiesce` (a command line) only a tenant that is not active may be changed. `dryRun` writes
   * nothing and stops nothing. Two at once for one tenant: the second is refused.
   */
  async rotateDataKey(
    actor: PlatformActor,
    id: string,
    input: unknown,
    control?: TenantQuiesce,
  ): Promise<DataKeyRotation> {
    const parsed = RotateDataKeySchema.safeParse(input);
    if (!parsed.success) throw new PlatformAdminError('invalid', 'That is not a request to change a key.');
    if (parsed.data.confirm !== id) {
      throw new PlatformAdminError('confirm_mismatch', `Type the tenant's id, "${id}", to confirm.`);
    }
    const dryRun = parsed.data.dryRun === true;
    const record = this.#stored(id);
    if (record.deletedAt !== null) {
      throw new PlatformAdminError('deleted', `The tenant "${id}" is deleted: restore it first.`);
    }
    if (!record.hasDataKey || record.storePath === null) {
      throw new PlatformAdminError('invalid', `The tenant "${id}" has no data key of its own to change.`);
    }
    if (!dryRun && !control && record.status === 'active') {
      throw new PlatformAdminError(
        'conflict',
        `The tenant "${id}" is active, and this program cannot stop its requests. Suspend it first (and give a running server a minute to let go of it), or stop the server.`,
      );
    }
    if (this.#rotating.has(id)) {
      throw new PlatformAdminError(
        'conflict',
        `The data key of the tenant "${id}" is already being changed.`,
      );
    }
    this.#rotating.add(id);
    let result: DataKeyRotation;
    try {
      let held: { release(): void } | null = null;
      if (!dryRun && control) {
        try {
          held = await control.quiesce(id);
        } catch (error) {
          throw new PlatformAdminError(
            'conflict',
            error instanceof Error && error.name === 'TenantBusyError'
              ? error.message
              : `The tenant "${id}" could not be stopped for a moment, so nothing was changed. Try again.`,
          );
        }
      }
      try {
        result = rotateTenantDataKey(this.options.store, id, {
          dryRun,
          ...(this.options.rotationFault ? { fault: this.options.rotationFault } : {}),
        });
      } catch (error) {
        if (error instanceof StoreError) throw new PlatformAdminError('rotation_failed', error.message);
        throw error;
      } finally {
        // Whatever happened, the tenant is built again from what is on disk now, and its requests go on.
        this.options.registry.refresh(id);
        held?.release();
      }
    } finally {
      this.#rotating.delete(id);
    }
    if (!dryRun) {
      await this.#record(actor, 'tenant.key-rotated', id, {
        secrets: result.secrets,
        people: result.people,
        peopleDropped: result.peopleDropped,
        resumed: result.resumed,
        vacuumed: result.vacuumed,
      });
    }
    return result;
  }

  // Inside ----------------------------------------------------------------------------------

  #stored(id: string): TenantRecord {
    const record = this.options.store.get(id);
    if (record) return record;
    if (this.options.registry.summaries().some((one) => one.id === id)) {
      throw new PlatformAdminError(
        'listed_in_file',
        `The tenant "${id}" is listed in the platform config file: change it there.`,
      );
    }
    throw MISSING(id);
  }

  #refusePending(record: TenantRecord): void {
    if (record.status === 'pending') {
      throw new PlatformAdminError(
        'pending',
        `The tenant "${record.id}" waits for approval: approve or reject it instead.`,
      );
    }
  }

  #confirmed(id: string, input: unknown): void {
    const parsed = ConfirmSchema.safeParse(input);
    if (!parsed.success || parsed.data.confirm !== id) {
      throw new PlatformAdminError('confirm_mismatch', `Type the tenant's id, "${id}", to confirm.`);
    }
  }

  #refuseAdminHost(hosts: readonly string[]): void {
    this.#refuseReservedHost(hosts);
  }

  #refuseReservedHost(hosts: readonly string[]): void {
    if (hosts.includes(this.options.adminHost)) {
      throw new PlatformAdminError(
        'conflict',
        `The host ${this.options.adminHost} is the platform admin host.`,
      );
    }
    const signup = this.options.signupHost;
    if (signup !== undefined && hosts.includes(signup)) {
      throw new PlatformAdminError('conflict', `The host ${signup} is the sign-up host.`);
    }
  }

  /** A tenant's config, checked as a config file is, and as a shared host requires. */
  #checked(raw: unknown): RangefinderConfig {
    const parsed = RangefinderConfigSchema.safeParse(raw);
    if (!parsed.success) {
      throw new PlatformAdminError('invalid_config', 'The settings are not valid.', problemsOf(parsed.error));
    }
    const problem = notForSharedHosting(parsed.data);
    if (problem) throw new PlatformAdminError('invalid_config', `Not for a shared server: ${problem}`);
    if (parsed.data.identity.kind === 'platform' && this.options.signupHost === undefined) {
      throw new PlatformAdminError(
        'invalid_config',
        'The sign-in "platform" needs sign-up to be switched on in the platform file (signup.enabled): it is how the tenant is signed in.',
      );
    }
    return parsed.data;
  }

  /**
   * The variables a tenant's config names, after the rules: never one the platform itself reads, and
   * only those in `platform.passableEnv` (the tenant's own data key is its own and needs no listing).
   */
  #passEnvOf(config: RangefinderConfig, inVault: readonly string[] = []): string[] {
    const own = config.store?.keyEnv;
    const names = envNamesOf(config).filter((name) => name !== own && !inVault.includes(name));
    const problem = refuseEnv(names, {
      passable: this.options.passableEnv ?? [],
      own: [this.options.platformKeyEnv, ...(this.options.ownEnv ?? [])],
    });
    if (problem) throw new PlatformAdminError('invalid_config', problem);
    return names;
  }

  /** The secrets given at creation, checked: names fit the vault and are not the platform's own, count and size fit. A value never appears in a refusal. */
  #checkedSecrets(given: Record<string, string> | undefined): Record<string, string> {
    const secrets = given ?? {};
    const names = Object.keys(secrets);
    if (names.length > MAX_SECRETS) {
      throw new PlatformAdminError('invalid', `A tenant's vault holds at most ${MAX_SECRETS} secrets.`);
    }
    for (const name of names) {
      if (!isSecretName(name)) {
        throw new PlatformAdminError(
          'invalid',
          'A secret name is capital letters, digits and underscores, starting with a letter, at most 100 characters.',
        );
      }
      if (Buffer.byteLength(secrets[name] ?? '', 'utf8') > MAX_SECRET_VALUE_BYTES) {
        throw new PlatformAdminError(
          'invalid',
          `The secret ${name} is longer than ${MAX_SECRET_VALUE_BYTES} bytes.`,
        );
      }
    }
    const problem = refuseEnv(names, {
      passable: undefined,
      own: [this.options.platformKeyEnv, TENANT_STORE_KEY_ENV, ...(this.options.ownEnv ?? [])],
    });
    if (problem) throw new PlatformAdminError('invalid', problem);
    return secrets;
  }

  /** Makes the tenant's own settings file and writes each secret into its vault, sealed with the tenant's own data key. */
  #writeSecrets(path: string, dataKey: Buffer, secrets: Record<string, string>, by: PlatformActor): void {
    const store = openStore({ path, key: dataKey, schemas: settingSchemas() });
    try {
      for (const [name, value] of Object.entries(secrets)) store.vault.set(name, value, by, 'other');
    } finally {
      store.close();
    }
  }

  /** Refuses a sign-in that another tenant already has (same OpenID Connect issuer and client id). */
  #refuseSharedSignIn(id: string, identity: unknown): void {
    const other = this.options.registry.identityClash(id, identity);
    if (other !== null) throw new ConfigError(identityClashMessage(id, other));
  }

  #asConflict(error: unknown): unknown {
    if (error instanceof PlatformConflictError || error instanceof ConfigError) {
      return new PlatformAdminError('conflict', error.message);
    }
    return error;
  }

  async #record(
    actor: PlatformActor,
    action: Parameters<PlatformAuditLog['record']>[0]['action'],
    tenant: string,
    detail: Record<string, string | number | boolean>,
  ): Promise<void> {
    try {
      await this.options.audit.record({
        by: { name: actor.name, email: actor.email },
        action,
        tenant,
        detail,
      });
    } catch {
      throw new PlatformAdminError(
        'audit_failed',
        'It was done, but the audit log could not be written. Check the log file, then look at the tenant.',
      );
    }
  }

  async #view(id: string): Promise<PlatformTenantView> {
    const summary = this.options.registry.summaries().find((one) => one.id === id);
    if (!summary) throw MISSING(id);
    const record = summary.source === 'platform store' ? this.options.store.get(id) : null;
    let config: RangefinderConfig | null = null;
    let passEnv: string[] = [];
    if (record) {
      passEnv = record.passEnv;
      try {
        config = RangefinderConfigSchema.parse(JSON.parse(record.config));
      } catch {
        config = null;
      }
    } else {
      const fixed = await this.options.registry.get(id);
      config = fixed?.config ?? null;
      passEnv = config ? envNamesOf(config) : [];
    }
    const env = this.options.env ?? {};
    return {
      id: summary.id,
      name: summary.name,
      status: summary.status,
      hosts: [...summary.hosts],
      source: summary.source,
      identityKind: config?.identity.kind ?? null,
      adminCount: config ? config.admins.length : null,
      requestedBy: summary.status === 'pending' ? summary.requestedBy : null,
      env: passEnv.map((name) => ({ name, set: (env[name] ?? '') !== '' })),
      deletedAt: record?.deletedAt ?? null,
    };
  }
}
