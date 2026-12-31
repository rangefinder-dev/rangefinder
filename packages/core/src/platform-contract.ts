import { z } from 'zod';

/**
 * What the platform admin page and API say (docs/multi-tenancy.md). They hold ids, names, status,
 * host names, counts, the names of environment variables and error classes: never a tenant's
 * config, admins' addresses, settings, secrets, keys or work.
 */

export const PlatformTenantStatusSchema = z.enum(['active', 'suspended', 'pending', 'deleted']);
export type PlatformTenantStatus = z.infer<typeof PlatformTenantStatusSchema>;

export const PlatformTenantSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: PlatformTenantStatusSchema,
  hosts: z.array(z.string()),
  source: z.enum(['config file', 'platform store']),
  identityKind: z.string().nullable(),
  adminCount: z.number().nullable(),
  /** For a tenant that asked to be made through sign-up and waits for approval: who asked. Null otherwise. */
  requestedBy: z.string().nullable().optional(),
  env: z.array(z.object({ name: z.string(), set: z.boolean() })),
  deletedAt: z.string().nullable(),
});
export type PlatformTenant = z.infer<typeof PlatformTenantSchema>;

export const PlatformMeSchema = z.object({
  user: z.object({ name: z.string(), email: z.string() }),
  adminHost: z.string(),
  signOut: z.literal(true).optional(),
  /**
   * The environment variable names a tenant made or changed here may name in its settings: whole
   * names, and prefixes (a name that starts with one is allowed). Empty: none. Names only.
   */
  passableEnv: z.object({ names: z.array(z.string()), prefixes: z.array(z.string()) }).optional(),
});
export type PlatformMe = z.infer<typeof PlatformMeSchema>;

export const PlatformTenantsResponseSchema = z.object({ tenants: z.array(PlatformTenantSchema) });
export type PlatformTenantsResponse = z.infer<typeof PlatformTenantsResponseSchema>;

export const PlatformHealthSchema = z.object({
  id: z.string(),
  status: PlatformTenantStatusSchema,
  /** Whether the tenant's runtime is held in memory now. A tenant not used for a while is let go: that is not a fault. */
  held: z.boolean(),
  /** Whether the tenant's scheduled work is running. */
  scheduleRunning: z.boolean(),
  /** The last time building or answering for the tenant failed: the class of the error and when, and nothing else. */
  lastError: z.object({ stage: z.enum(['build', 'request']), kind: z.string(), at: z.string() }).nullable(),
  /** Names of the variables the tenant is passed that are not set on the platform. */
  missingEnv: z.array(z.string()),
});
export type PlatformHealth = z.infer<typeof PlatformHealthSchema>;

/** How big the platform audit log is and how long it is kept. */
export const PlatformAuditHealthSchema = z.object({
  entries: z.number(),
  /** The log file's size, or null for a log kept in memory. */
  bytes: z.number().nullable(),
  oldestAt: z.string().nullable(),
  newestAt: z.string().nullable(),
  /** Days entries are kept; 0 is for ever. */
  retentionDays: z.number(),
});
export type PlatformAuditHealth = z.infer<typeof PlatformAuditHealthSchema>;

export const PlatformHealthResponseSchema = z.object({
  tenants: z.array(PlatformHealthSchema),
  audit: PlatformAuditHealthSchema.optional(),
  /** Lines about the deployment as a whole, in fixed plain words (for example a proxy that sign-up does not know of). Empty when all is well. */
  notes: z.array(z.string()).default([]),
});
export type PlatformHealthResponse = z.infer<typeof PlatformHealthResponseSchema>;

export const PlatformAuditEntrySchema = z.object({
  id: z.number(),
  at: z.string(),
  by: z.object({ name: z.string(), email: z.string() }),
  action: z.string(),
  tenant: z.string().nullable(),
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
export const PlatformAuditResponseSchema = z.object({
  entries: z.array(PlatformAuditEntrySchema),
  /** The `cursor` that asks for the next page (older entries), or null at the end. */
  nextCursor: z.number().nullable().optional(),
});
export type PlatformAuditResponse = z.infer<typeof PlatformAuditResponseSchema>;

/** What changing a tenant's data key did (or, for a dry run, would do). Counts only: never a key or a value. */
export const PlatformDataKeyRotationSchema = z.object({
  dryRun: z.boolean(),
  /** An earlier change was begun and did not finish: this one went on with its key. */
  resumed: z.boolean(),
  noStoreFile: z.boolean(),
  alreadySealed: z.boolean(),
  secrets: z.number(),
  people: z.number(),
  /** People's own tokens that could not be sealed again and were removed (or would be): those people connect again. */
  peopleDropped: z.number(),
  vacuumed: z.boolean(),
});
export type PlatformDataKeyRotation = z.infer<typeof PlatformDataKeyRotationSchema>;
/** A tenant's limits set by a platform admin: a number, or left out where the platform's own applies. */
export const PlatformTenantLimitsSchema = z.object({
  requestsPerMinute: z.number().optional(),
  outboundPerHour: z.number().optional(),
  modelCallsPerDay: z.number().optional(),
  /** The most access tokens active at once. Left out: tokens are off for this tenant. */
  apiTokens: z.number().optional(),
  /** The most people SCIM may keep active at once. Left out: SCIM is off for this tenant. */
  scimPeople: z.number().optional(),
});
export type PlatformTenantLimits = z.infer<typeof PlatformTenantLimitsSchema>;

const PlatformBudgetUseSchema = z.object({
  used: z.number(),
  limit: z.number(),
  /** Milliseconds until the window ends, or null when none is open. */
  resetInMs: z.number().nullable(),
});

/** One tenant's limits and use. Numbers only: never a tenant's work, address or secret. */
export const PlatformTenantUsageSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: PlatformTenantStatusSchema,
  /** Requests let in and turned away by the running server since it started (not kept across a restart). */
  requests: z.object({ admitted: z.number(), refused: z.number(), sinceMs: z.number() }),
  /** Outbound calls (an hour's window). Null where the platform has no such limit. */
  outbound: PlatformBudgetUseSchema.nullable(),
  /** Model calls (a day's window). Null where the platform has no such limit. */
  models: PlatformBudgetUseSchema.nullable(),
  /** The limit in force a minute, or null where there is none. */
  requestsPerMinute: z.number().nullable(),
  /** What a platform admin set for this tenant. */
  limits: PlatformTenantLimitsSchema,
  /** The platform's own numbers; null where that limit is off. */
  platform: z.object({
    requestsPerMinute: z.number().nullable(),
    outboundPerHour: z.number().nullable(),
    modelCallsPerDay: z.number().nullable(),
  }),
});
export type PlatformTenantUsage = z.infer<typeof PlatformTenantUsageSchema>;
export const PlatformUsageResponseSchema = z.object({
  tenants: z.array(PlatformTenantUsageSchema),
  /** False on a command line with no running server: use is then what was last saved, and requests are not counted. */
  limitsOn: z.boolean(),
});
export type PlatformUsageResponse = z.infer<typeof PlatformUsageResponseSchema>;
export const PlatformTenantUsageAnswerSchema = z.object({ usage: PlatformTenantUsageSchema });

export const PlatformDataKeyRotationResponseSchema = z.object({ rotation: PlatformDataKeyRotationSchema });

/**
 * Where telemetry goes and what came of sending it (docs/telemetry.md). A host and counters and
 * fixed words: never an address with a path, a header, a token or a tenant's own words.
 */
export const PlatformTelemetryStatusSchema = z.enum([
  'ok',
  'partial',
  'rejected',
  'server-error',
  'unreachable',
  'timeout',
  'refused',
  'not-sent',
]);
export type PlatformTelemetryStatus = z.infer<typeof PlatformTelemetryStatusSchema>;

export const PlatformTelemetryExporterSchema = z.object({
  /** "platform", or a tenant's id. */
  id: z.string(),
  kind: z.enum(['platform', 'tenant']),
  enabled: z.boolean(),
  /** The collector's host (and port) only. */
  endpointHost: z.string(),
  sampling: z.number(),
  signals: z.object({ metrics: z.boolean(), traces: z.boolean(), logs: z.boolean() }),
  /** An address, or "config file". */
  setBy: z.string(),
  setAt: z.string(),
  /** The platform admin's kill switch. */
  suspended: z.boolean(),
  suspendedBy: z.string().nullable(),
  suspendedAt: z.string().nullable(),
  sent: z.number(),
  dropped: z.number(),
  failed: z.number(),
  attributesDropped: z.number(),
  lastStatus: PlatformTelemetryStatusSchema,
  lastAt: z.string().nullable(),
});
export type PlatformTelemetryExporter = z.infer<typeof PlatformTelemetryExporterSchema>;

export const PlatformTelemetryResponseSchema = z.object({
  exporters: z.array(PlatformTelemetryExporterSchema),
  /** Whether the platform file sets an exporter of its own. */
  platformConfigured: z.boolean(),
  /** `platform.telemetry.tenantExportersAllowed`: until it is true no tenant exports anything. */
  tenantExportersAllowed: z.boolean(),
});
export type PlatformTelemetryResponse = z.infer<typeof PlatformTelemetryResponseSchema>;
