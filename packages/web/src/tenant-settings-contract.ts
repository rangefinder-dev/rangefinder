import { z } from 'zod';

/**
 * What the server says on the tenant-settings routes (Settings, Connections), checked on arrival.
 * Every word is shown as plain text. A secret is only ever a name and where it is read from.
 */

export const SecretUseSchema = z.object({
  name: z.string(),
  path: z.string(),
  source: z.enum(['secret', 'platform', 'missing']),
});
export type SecretUse = z.infer<typeof SecretUseSchema>;

export const ProblemSchema = z.object({ path: z.string(), message: z.string() });
export type Problem = z.infer<typeof ProblemSchema>;

export const TenantSettingsSchema = z.object({
  version: z.number().int().nonnegative(),
  sections: z.record(z.string(), z.unknown()),
  hosts: z.array(z.string()),
  history: z.array(
    z.object({
      seq: z.number().int().positive(),
      at: z.string(),
      by: z.object({ name: z.string(), email: z.string() }),
      sections: z.array(z.string()),
    }),
  ),
  passable: z.object({ names: z.array(z.string()), prefixes: z.array(z.string()) }),
  platformSignIn: z.boolean().default(false),
  secrets: z.array(SecretUseSchema),
  statusStages: z.array(z.string()).default([]),
  vault: z.boolean(),
});
export type TenantSettings = z.infer<typeof TenantSettingsSchema>;

export const TenantCheckSchema = z.object({
  ok: z.boolean(),
  problems: z.array(ProblemSchema),
  warnings: z.array(z.string()),
  changed: z.array(z.string()),
  secrets: z.array(SecretUseSchema),
  signIn: z.enum(['unchanged', 'checked', 'failed']),
});
export type TenantCheck = z.infer<typeof TenantCheckSchema>;

/** What Jira's project holds for the status map: each status with the stage its name suggests, if any. */
export const JiraStatusesSchema = z.object({
  statuses: z.array(z.object({ status: z.string(), stage: z.string().nullable() })),
  map: z.record(z.string(), z.string()),
  unplaced: z.array(z.string()),
});
export type JiraStatuses = z.infer<typeof JiraStatusesSchema>;
