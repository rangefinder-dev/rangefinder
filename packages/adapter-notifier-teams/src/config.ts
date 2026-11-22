import { z } from 'zod';

/** A variable NAME. A webhook address does not fit, so one pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the address itself');

/** How to post a card to a Microsoft Teams channel through a Workflows webhook. */
export const TeamsNotifierConfigSchema = z.strictObject({
  kind: z.literal('teams'),
  /**
   * The NAME of the environment variable that holds the workflow's address. The address carries its
   * own signature (`sig=`), so anyone who has it can post to the channel: the address itself is the
   * secret and never goes in this file.
   */
  urlEnv: EnvNameSchema,
  timeoutMs: z.number().int().min(1).max(60_000).default(10_000),
});
export type TeamsNotifierConfig = z.infer<typeof TeamsNotifierConfigSchema>;

/** The configuration or its environment is wrong. The message names the variable and never its value. */
export class TeamsConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TeamsConfigError';
  }
}

/** Reads the workflow's address from the variable the config names. */
export function teamsUrlFromEnv(
  config: Pick<TeamsNotifierConfig, 'urlEnv'>,
  env: Record<string, string | undefined>,
): string {
  const value = env[config.urlEnv];
  if (!value) {
    throw new TeamsConfigError(`The environment variable ${config.urlEnv} (named by urlEnv) is not set.`);
  }
  return checkedUrl(config.urlEnv, value);
}

/**
 * The address, if it is one we are willing to post to. Every refusal says which variable to fix
 * and nothing about what was in it: the value is a secret even when it is wrong.
 */
export function checkedUrl(urlEnv: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TeamsConfigError(`The environment variable ${urlEnv} does not hold a URL.`);
  }
  if (url.protocol !== 'https:') {
    throw new TeamsConfigError(`The environment variable ${urlEnv} must hold an https URL.`);
  }
  if (url.username || url.password) {
    throw new TeamsConfigError(
      `The environment variable ${urlEnv} must hold a URL with no credentials in it.`,
    );
  }
  return url.href;
}
