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

export const PlatformHealthResponseSchema = z.object({ tenants: z.array(PlatformHealthSchema) });
export type PlatformHealthResponse = z.infer<typeof PlatformHealthResponseSchema>;

export const PlatformAuditEntrySchema = z.object({
  id: z.number(),
  at: z.string(),
  by: z.object({ name: z.string(), email: z.string() }),
  action: z.string(),
  tenant: z.string().nullable(),
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
export const PlatformAuditResponseSchema = z.object({ entries: z.array(PlatformAuditEntrySchema) });
export type PlatformAuditResponse = z.infer<typeof PlatformAuditResponseSchema>;
