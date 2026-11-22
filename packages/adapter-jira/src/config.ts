import { StageSchema } from '@rangefinder-dev/core';
import { z } from 'zod';

const BaseUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be a URL such as https://your-site.atlassian.net' });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.pathname !== '/' || url.search || url.hash) {
    ctx.addIssue({ code: 'custom', message: 'must be the site address only, with no path' });
  }
  return url.origin;
});

/** A variable NAME. An email address or a token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

const StatusMapSchema = z
  .record(z.string().min(1), StageSchema)
  .transform((map) => Object.entries(map).map(([name, stage]) => [name.trim(), stage] as const))
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    const reported = new Set<string>();
    for (const [name] of entries) {
      const lower = name.toLowerCase();
      if (name === '') ctx.addIssue({ code: 'custom', message: 'a status name must not be blank' });
      if (seen.has(lower) && !reported.has(lower)) {
        reported.add(lower);
        ctx.addIssue({
          code: 'custom',
          message: `the status "${name}" is mapped more than once (names ignore letter case)`,
        });
      }
      seen.add(lower);
    }
  })
  .transform((entries) => Object.fromEntries(entries))
  .refine((map) => Object.keys(map).length > 0, { message: 'must map at least one Jira status to a stage' });

const FieldIdSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'must be a Jira field id such as customfield_10001');

/** How to read one Jira Cloud project as features, slices and tasks. */
export const JiraTrackerConfigSchema = z.strictObject({
  kind: z.literal('jira'),
  baseUrl: BaseUrlSchema,
  projectKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'must be a Jira project key such as CLAIM'),
  /** The NAMES of the environment variables that hold the credentials. Secrets never go in this file. */
  auth: z.strictObject({ emailEnv: EnvNameSchema, tokenEnv: EnvNameSchema }),
  issueTypes: z
    .strictObject({
      feature: z.string().min(1).default('Epic'),
      slice: z.string().min(1).default('Story'),
      task: z.string().min(1).default('Sub-task'),
    })
    .default({ feature: 'Epic', slice: 'Story', task: 'Sub-task' }),
  /** Jira status name (letter case ignored) to the book's stage. A status not listed here is reported, never guessed. */
  statusMap: StatusMapSchema,
  /** The one routing field: the id of the field holding the owning team, such as customfield_10001. */
  owningTeamField: FieldIdSchema.nullable().default(null),
  /**
   * An issue is blocked by the open issues linked to it under this name: the INWARD name of the link
   * type, as Jira shows it on the blocked issue. Link type names vary by site; this is Jira's default.
   */
  blockedByLinkName: z.string().trim().min(1).max(100).default('is blocked by'),
  /** The id of Jira's "Flagged" field. When set, an issue with anything in it is shown as blocked. */
  flaggedField: FieldIdSchema.nullable().default(null),
  /** A task's repo is read from a label with this prefix, such as repo:org/name. */
  repoLabelPrefix: z.string().min(1).default('repo:'),
  maxSlices: z.number().int().min(1).max(5000).default(500),
  /**
   * Whether Rangefinder may write to this project at all: a note on a slice, and the tasks of an
   * approved plan. Off unless switched on, and the writer cannot be built while it is off.
   */
  writes: z.strictObject({ enabled: z.boolean().default(false) }).default({ enabled: false }),
  timeoutMs: z.number().int().min(1).max(120_000).default(15_000),
});
export type JiraTrackerConfig = z.infer<typeof JiraTrackerConfigSchema>;

export interface JiraCredentials {
  email: string;
  token: string;
}

/** The config does not allow what was asked of it. The message names the setting and holds no secret. */
export class JiraConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JiraConfigError';
  }
}
