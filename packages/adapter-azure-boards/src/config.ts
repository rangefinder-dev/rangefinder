import { type Stage, StageWrittenSchema } from '@rangefinder-dev/core';
import { NoteSigningConfigSchema } from '@rangefinder-dev/ports';
import { z } from 'zod';

/**
 * How Azure Boards is read. The shapes it is read through were written from memory of the Azure DevOps
 * REST API (7.1) and have not been checked against a real organisation: see docs/azure-boards.md.
 */

/** The organisation's address: `https://dev.azure.com/<organisation>`, `https://<organisation>.visualstudio.com` or a Server collection. */
const BaseUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({
      code: 'custom',
      message: 'must be a URL such as https://dev.azure.com/your-organisation',
    });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.search || url.hash) ctx.addIssue({ code: 'custom', message: 'must have no query or fragment' });
  const path = url.pathname.replace(/\/+$/, '');
  if (path === '' && !url.hostname.endsWith('.visualstudio.com')) {
    ctx.addIssue({
      code: 'custom',
      message:
        'must name the organisation, such as https://dev.azure.com/your-organisation (or a Server collection)',
    });
  }
  return `${url.origin}${path}`;
});

/** A variable NAME: a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/** One line of plain text that can sit inside a query or an address. */
const NameSchema = (what: string) =>
  z
    .string()
    .trim()
    .min(1, `${what} must not be blank`)
    .max(256)
    .regex(
      /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029'"\\/<>|:*?#%&+;]*$/,
      `${what} must be one plain line of text`,
    );

/**
 * Azure Boards states that mean something here, for the processes it ships (Agile, Scrum, Basic). A map
 * in the config replaces this whole list. A state that is in neither is reported and never guessed.
 */
export const DEFAULT_STATE_MAP: Readonly<Record<string, Stage>> = {
  New: 'proposed',
  Approved: 'committed',
  Committed: 'committed',
  Active: 'in-build',
  Doing: 'in-build',
  'To Do': 'ready',
  Resolved: 'in-testing',
  Done: 'released',
  Closed: 'released',
};

const StateMapSchema = z
  .record(z.string().min(1), StageWrittenSchema)
  .refine((map) => Object.keys(map).length > 0, { message: 'must map at least one Azure Boards state' })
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
    { message: 'a state is mapped more than once (names ignore letter case)' },
  );

export const AzureBoardsConfigSchema = z.strictObject({
  kind: z.literal('azure-boards'),
  /** The organisation (or collection) address: https, no credentials. */
  baseUrl: BaseUrlSchema,
  /** The project whose work is read. Its name, as in its address. */
  project: NameSchema('project'),
  /** The NAME of the variable that holds a personal access token ("Work Items (Read)"; add "Read & write" to leave notes and create tasks). */
  tokenEnv: EnvNameSchema,
  apiVersion: z
    .string()
    .regex(/^\d{1,2}\.\d{1,2}$/, 'must be a version such as 7.1')
    .default('7.1'),
  /**
   * The prefix of a work item's key here. Azure Boards numbers are the organisation's, so a key is
   * `<prefix>-<number>`: "AB" gives AB-123. It is only a spelling: the number is Azure's.
   */
  keyPrefix: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,19}$/, 'must be letters, digits and underscores, starting with a letter')
    .default('AB'),
  /** Azure Boards state to stage. A state that is not listed is reported, never guessed. */
  statusMap: StateMapSchema.default({ ...DEFAULT_STATE_MAP }),
  /** The work item types, by name, as the project's process calls them. */
  types: z
    .strictObject({
      feature: NameSchema('type').default('Feature'),
      slice: NameSchema('type').default('User Story'),
      task: NameSchema('type').default('Task'),
    })
    .default({ feature: 'Feature', slice: 'User Story', task: 'Task' }),
  /**
   * Only work under this area path is read (the team's area, as `Project\\Team`). Left out, the whole
   * project. The owning team of a slice is the part of its area path under the project.
   */
  areaPath: z.string().trim().min(1).max(500).optional(),
  /** Only work under this iteration path is read. Left out, every iteration. */
  iterationPath: z.string().trim().min(1).max(500).optional(),
  /** The tag that marks a work item as dark: merged, and not switched on. Default "dark". */
  darkTag: z.string().trim().min(1).max(50).default('dark'),
  /** The most slices one listing reads. */
  maxSlices: z.number().int().min(1).max(5000).default(1000),
  maxReleased: z.number().int().min(1).max(5000).default(500),
  maxTasks: z.number().int().min(1).max(5000).default(2000),
  timeoutMs: z.number().int().min(1000).max(120_000).default(15_000),
  /** Writing is off until it is asked for: only a note on a slice and the tasks of an approved plan, and only with `Read & write`. */
  writes: z.strictObject({ enabled: z.boolean().default(false) }).default({ enabled: false }),
  /**
   * Where the keys are that sign Rangefinder's notes, and the switch for signing (off unless turned on; the
   * app may turn it on and off). See docs/signed-notes.md. Left out, notes are never signed.
   */
  noteSigning: NoteSigningConfigSchema.optional(),
  /** Not supported for Azure Boards: moving and authoring work are Jira only. */
  moves: z.undefined().optional(),
  authoring: z.undefined().optional(),
});
export type AzureBoardsConfig = z.infer<typeof AzureBoardsConfigSchema>;

export class AzureBoardsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AzureBoardsConfigError';
  }
}

/** The token from the environment, by the name the config gives; never put in a message. */
export function readAzureBoardsCredentials(
  config: Pick<AzureBoardsConfig, 'tokenEnv'>,
  env: Record<string, string | undefined> = process.env,
): { token: string } {
  const token = env[config.tokenEnv];
  if (!token) {
    throw new AzureBoardsConfigError(
      `The environment variable ${config.tokenEnv} (named by tracker.tokenEnv) is not set.`,
    );
  }
  return { token };
}
