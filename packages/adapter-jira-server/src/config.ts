import { type Stage, StageWrittenSchema } from '@rangefinder-dev/core';
import { NoteSigningConfigSchema } from '@rangefinder-dev/ports';
import { z } from 'zod';

/**
 * How Jira Server and Data Center are read: personal access token as a bearer token, REST API version 2,
 * wiki markup text and the Epic Link and rank fields by id. The shapes were written from memory and have
 * not been checked against a real Jira Server or Data Center: see docs/jira-server.md.
 */

/** The site's address, with a context path if Jira is served under one (`https://host/jira`). */
const BaseUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be a URL such as https://jira.your-company.example' });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.search || url.hash) ctx.addIssue({ code: 'custom', message: 'must have no query or fragment' });
  const path = url.pathname.replace(/\/+$/, '');
  if (!/^(\/[A-Za-z0-9._~-]+)*$/.test(path)) {
    ctx.addIssue({ code: 'custom', message: 'may only have a context path of plain names, such as /jira' });
  }
  return `${url.origin}${path}`;
});

/** A variable NAME: a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

const FieldIdSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'must be a Jira field id such as customfield_10014');

/** A name that goes inside a query: one plain line. */
const NameSchema = (what: string) =>
  z
    .string()
    .trim()
    .min(1, `${what} must not be blank`)
    .max(255)
    .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/, `${what} must be one line of text`);

/**
 * The statuses of Jira's own default workflows. A map in the config replaces this whole list. A status that
 * is in neither is reported and never guessed.
 */
export const DEFAULT_STATUS_MAP: Readonly<Record<string, Stage>> = {
  Backlog: 'backlog',
  Open: 'proposed',
  'To Do': 'ready',
  'Selected for Development': 'committed',
  'In Progress': 'in-build',
  'In Review': 'in-review',
  Resolved: 'in-testing',
  Done: 'released',
  Closed: 'closed',
};

const StatusMapSchema = z
  .record(z.string().min(1), StageWrittenSchema)
  .refine((map) => Object.keys(map).length > 0, { message: 'must map at least one Jira status' })
  .refine(
    (map) => {
      const seen = new Set<string>();
      for (const name of Object.keys(map)) {
        const lower = name.trim().toLowerCase();
        if (seen.has(lower)) return false;
        seen.add(lower);
      }
      return true;
    },
    { message: 'a status is mapped more than once (names ignore letter case)' },
  );

export const JiraServerConfigSchema = z.strictObject({
  kind: z.literal('jira-server'),
  /** Jira Server or Data Center's address, with its context path if it has one. */
  baseUrl: BaseUrlSchema,
  /** The project's key, such as CLAIM. */
  projectKey: z.string().regex(/^[A-Z][A-Z0-9_]{1,19}$/, 'must be capital letters and digits, such as CLAIM'),
  /** The NAME of the variable that holds a personal access token (Jira 8.14 and later). Sent as a bearer token. */
  tokenEnv: EnvNameSchema,
  issueTypes: z
    .strictObject({
      feature: NameSchema('issue type').default('Epic'),
      slice: NameSchema('issue type').default('Story'),
      task: NameSchema('issue type').default('Sub-task'),
    })
    .default({ feature: 'Epic', slice: 'Story', task: 'Sub-task' }),
  /** Jira status name (letter case ignored) to the book's stage. A status not listed is reported, never guessed. */
  statusMap: StatusMapSchema.default({ ...DEFAULT_STATUS_MAP }),
  /**
   * The id of the "Epic Link" field, such as customfield_10014: Jira Server links a story to its epic with
   * a field of the site's own, not with a parent. Left out, no slice has a feature.
   */
  epicLinkField: FieldIdSchema.nullable().default(null),
  /** The id of the field that holds the owning team (text or a select). Left out, no slice has a team. */
  owningTeamField: FieldIdSchema.nullable().default(null),
  /** The id of the "Rank" field. Left out, slices have no rank and none is said to be missing. */
  rankField: FieldIdSchema.nullable().default(null),
  /** The name of the link type whose inward side is "is blocked by". Default "Blocks". */
  blocksLinkType: NameSchema('link type').default('Blocks'),
  /** A task's repository is a label of this prefix. */
  repoLabelPrefix: z
    .string()
    .regex(/^[A-Za-z0-9._:-]{1,20}$/, 'must be a short prefix with no spaces')
    .default('repo:'),
  /** The label that marks work as dark: merged, and not switched on. Read nowhere yet; kept for the release page. */
  darkLabel: z
    .string()
    .regex(/^[^\s]{1,50}$/, 'a label has no spaces')
    .default('dark'),
  maxSlices: z.number().int().min(1).max(5000).default(1000),
  maxReleased: z.number().int().min(1).max(5000).default(500),
  maxTasks: z.number().int().min(1).max(5000).default(2000),
  timeoutMs: z.number().int().min(1000).max(120_000).default(15_000),
  /** Writing is off until it is asked for: a note on a slice, and the tasks of an approved plan. */
  writes: z.strictObject({ enabled: z.boolean().default(false) }).default({ enabled: false }),
  /**
   * Where the keys are that sign Rangefinder's notes, and the switch for signing (off unless turned on; the
   * app may turn it on and off). See docs/signed-notes.md. Left out, notes are never signed.
   */
  noteSigning: NoteSigningConfigSchema.optional(),
  /** Not supported for Jira Server: moving and authoring work are Jira Cloud only. */
  moves: z.undefined().optional(),
  authoring: z.undefined().optional(),
});
export type JiraServerConfig = z.infer<typeof JiraServerConfigSchema>;

export class JiraServerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JiraServerConfigError';
  }
}

/** The token from the environment, by the name the config gives; never put in a message. */
export function readJiraServerCredentials(
  config: Pick<JiraServerConfig, 'tokenEnv'>,
  env: Record<string, string | undefined> = process.env,
): { token: string } {
  const token = env[config.tokenEnv];
  if (!token) {
    throw new JiraServerConfigError(
      `The environment variable ${config.tokenEnv} (named by tracker.tokenEnv) is not set.`,
    );
  }
  return { token };
}
