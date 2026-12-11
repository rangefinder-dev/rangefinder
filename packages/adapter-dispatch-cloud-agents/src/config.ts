import { z } from 'zod';

/** A variable NAME. A token does not fit the pattern, so one pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the token itself');

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Where the token may be sent: an https address, or cloud-agents on this machine (http, for
 * development). No credentials and no query, since either would put a secret in the config file.
 */
export function isCloudAgentsUrl(value: string): boolean {
  // Before any parsing: a parser forgives spaces, treats "\" as "/" and reads "@" as the end of a
  // sign-in, so what it makes of such an address may not be what the person reading the config sees.
  if (/[\s\p{Cc}@\\]/u.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const local = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !local) return false;
  return (
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    !value.includes('?') &&
    !value.includes('#')
  );
}

/** An address a repository is cloned from: https, no sign-in, no query. Never http, not even on this machine. */
export function isRepoUrl(value: string): boolean {
  if (/[\s\p{Cc}@\\]/u.test(value) || value.length > 300) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    url.pathname.length > 1 &&
    !value.includes('?') &&
    !value.includes('#')
  );
}

const SafeWord = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, 'must be one word of letters, digits and . _ : / -');

/**
 * cloud-agents, reached over its HTTPS API with an `rf_` service token (a hand-off token minted
 * by an owner or admin of an organisation). The token is read from the environment variable
 * named here and is never in the config file.
 */
export const CloudAgentsConfigSchema = z.strictObject({
  /** Where cloud-agents is. An https address; http only for localhost, 127.0.0.1 or [::1]. */
  baseUrl: z
    .string()
    .max(300)
    // The message never repeats what was given: an address is where a credential gets pasted.
    .refine(
      isCloudAgentsUrl,
      'must be an https address with no credentials, no query, no spaces and no "@" or "\\" (http is allowed only for localhost, 127.0.0.1 or [::1])',
    )
    .transform((value) => {
      if (!isCloudAgentsUrl(value)) return value;
      const url = new URL(value);
      return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    }),
  /** The NAME of the environment variable that holds the `rf_` token. */
  tokenEnv: EnvNameSchema,
  /** The harness a run uses. Left out, cloud-agents uses its own default. */
  harness: SafeWord.optional(),
  /** The model a run uses. Left out, cloud-agents uses the harness's default. */
  model: SafeWord.optional(),
  /** How long an ordinary request may take, in milliseconds. */
  timeoutMs: z.number().int().min(1).max(120_000).default(30_000),
  /** How long to wait for cloud-agents to say a run began, once the pack is sent. Past it the run is read, not assumed. */
  startTimeoutMs: z.number().int().min(1).max(300_000).default(60_000),
  /** How long the request that carries a run may be held open. cloud-agents answers it for as long as the run lasts. */
  runTimeoutMs: z.number().int().min(1000).max(7_200_000).default(1_800_000),
});
export type CloudAgentsConfig = z.infer<typeof CloudAgentsConfigSchema>;

/** The variable that should hold the token does not, or what it holds is not one. The message names the variable and never its value. */
export class CloudAgentsConfigError extends Error {
  readonly variable: string;
  readonly problem: string;
  constructor(variable: string, problem: string) {
    super(`The environment variable ${variable} ${problem}.`);
    this.name = 'CloudAgentsConfigError';
    this.variable = variable;
    this.problem = problem;
  }
}

/** The token as it must look: the `rf_` prefix and printable characters, no spaces. */
export const TOKEN_SHAPE = /^rf_[\x21-\x7e]{1,500}$/;
