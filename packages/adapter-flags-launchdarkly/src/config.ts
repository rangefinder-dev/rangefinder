import { z } from 'zod';

/** The default is LaunchDarkly's own address. Another region or a dedicated instance has its own; the credential is only ever sent to the one given. */
const DEFAULT_BASE_URL = 'https://app.launchdarkly.com';

const BaseUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: `must be a URL such as ${DEFAULT_BASE_URL}` });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.pathname !== '/' || url.search || url.hash) {
    ctx.addIssue({ code: 'custom', message: 'must be the address only, with no path' });
  }
  return url.origin;
});

/** A variable NAME. A token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/** A project or environment key as LaunchDarkly spells it. */
const KeySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, 'must be a key such as my-project');

/**
 * Reading flags from LaunchDarkly. Read-only: the token needs only a reader's role, and nothing
 * here switches a flag. The one project and the one environment the ladder is held against are
 * set here, so a slice's flag is only ever looked for in them.
 */
export const LaunchDarklyConfigSchema = z.strictObject({
  kind: z.literal('launchdarkly'),
  baseUrl: BaseUrlSchema.default(DEFAULT_BASE_URL),
  /** The NAME of the environment variable that holds an API access token. The token never goes in this file. */
  tokenEnv: EnvNameSchema,
  projectKey: KeySchema,
  /** The environment the ladder is held against: the one customers use, in LaunchDarkly's key for it. */
  environment: KeySchema.default('production'),
  timeoutMs: z.number().int().min(1).max(120_000).default(15_000),
});
export type LaunchDarklyConfig = z.infer<typeof LaunchDarklyConfigSchema>;
export type LaunchDarklyConfigInput = z.input<typeof LaunchDarklyConfigSchema>;

/** The setup, not LaunchDarkly, is what is wrong when this throws; the message names the variable only. */
export class LaunchDarklyConfigError extends Error {
  readonly setting: string;
  constructor(message: string, setting: string) {
    super(message);
    this.name = 'LaunchDarklyConfigError';
    this.setting = setting;
  }
}

export function readLaunchDarklyToken(
  config: Pick<LaunchDarklyConfig, 'tokenEnv'>,
  env: Record<string, string | undefined>,
): string {
  const token = env[config.tokenEnv]?.trim();
  if (!token) {
    throw new LaunchDarklyConfigError(`The environment variable ${config.tokenEnv} is not set.`, 'tokenEnv');
  }
  return token;
}
