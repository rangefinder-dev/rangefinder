import { RepoSchema } from '@rangefinder-dev/ports';
import { z } from 'zod';

/**
 * Bitbucket Cloud's REST API address: https, no credentials, no query, and a path that ends in /2.0.
 * It is the one address the credential is ever sent to.
 */
const BaseUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be a URL such as https://api.bitbucket.org/2.0' });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.search || url.hash) ctx.addIssue({ code: 'custom', message: 'must have no query or fragment' });
  const path = url.pathname.replace(/\/+$/, '');
  if (!/^(?:\/[A-Za-z0-9._~-]+)*\/2\.0$/.test(path)) {
    ctx.addIssue({ code: 'custom', message: 'must end in /2.0, such as https://api.bitbucket.org/2.0' });
  }
  return `${url.origin}${path}`;
});

/** A variable NAME. A token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/**
 * Repositories as Bitbucket Cloud names them: workspace/repo, exactly two parts (the workspace slug,
 * then the repository slug). There are no nested groups.
 */
export const BitbucketReposSchema = z
  .array(
    RepoSchema.refine((repo) => repo.split('/').length === 2, {
      message: 'must be workspace/repository, such as acme/claims-service',
    }),
  )
  .min(1, 'must list at least one repository')
  .max(500)
  .superRefine((repos, ctx) => {
    const seen = new Set<string>();
    for (const repo of repos) {
      const lower = repo.toLowerCase();
      if (seen.has(lower)) {
        ctx.addIssue({
          code: 'custom',
          message: `${repo} is listed more than once (names ignore letter case)`,
        });
      }
      seen.add(lower);
    }
  });

/** How to reach Bitbucket Cloud, and the only repositories Rangefinder may look at there. */
export const BitbucketConfigSchema = z.strictObject({
  kind: z.literal('bitbucket'),
  /** Bitbucket Cloud's API address. */
  baseUrl: BaseUrlSchema.default('https://api.bitbucket.org/2.0'),
  /**
   * The NAME of the environment variable that holds the secret: a repository, project or workspace
   * access token (sent as a bearer token), or, with `usernameEnv`, an app password. The secret never
   * goes in this file.
   */
  tokenEnv: EnvNameSchema,
  /**
   * The NAME of the environment variable that holds a Bitbucket username, when `tokenEnv` holds an
   * app password. Left out, the secret is sent as a bearer token.
   */
  usernameEnv: EnvNameSchema.nullable().default(null),
  /**
   * The name comments are written as (the account's nickname as Bitbucket shows it). Left out,
   * Bitbucket is asked once (GET /user), which a repository or workspace access token may not be
   * allowed to answer: set this then.
   */
  login: z
    .string()
    .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._@-]{0,98}$/u, 'must be a Bitbucket nickname')
    .nullable()
    .default(null),
  /** workspace/repo, exactly these. Any other repository is treated as not found and is never requested. */
  repos: BitbucketReposSchema,
  timeoutMs: z.number().int().min(1).max(120_000).default(15_000),
  /** A diff larger than this is cut and marked as cut. */
  maxDiffBytes: z.number().int().min(1024).max(5_000_000).default(400_000),
  /** A file longer than this is cut and marked as cut. */
  maxFileBytes: z.number().int().min(1024).max(1_000_000).default(256_000),
  /** How many changed files of a pull request are listed. */
  maxChangedFiles: z.number().int().min(1).max(3000).default(1000),
  /** How many of a repository's most recently updated pull requests are looked through for mentions of a key. */
  maxPullRequestsScanned: z.number().int().min(1).max(3000).default(300),
});
export type BitbucketConfig = z.infer<typeof BitbucketConfigSchema>;
export type BitbucketConfigInput = z.input<typeof BitbucketConfigSchema>;

/** The secret, from the environment. The setup, not Bitbucket, is what is wrong when this throws; the message names the variable only. */
export class BitbucketConfigError extends Error {
  readonly setting: string;
  constructor(message: string, setting: string) {
    super(message);
    this.name = 'BitbucketConfigError';
    this.setting = setting;
  }
}

/** What to send: a bearer token, or (with a username) an app password. */
export interface BitbucketCredentials {
  token: string;
  /** Present for an app password, sent with it as HTTP basic authentication. */
  username?: string;
}

export function readBitbucketCredentials(
  config: BitbucketConfig,
  env: Record<string, string | undefined>,
): BitbucketCredentials {
  const token = env[config.tokenEnv];
  if (!token)
    throw new BitbucketConfigError(`The environment variable ${config.tokenEnv} is not set.`, 'tokenEnv');
  if (config.usernameEnv === null) return { token };
  const username = env[config.usernameEnv];
  if (!username) {
    throw new BitbucketConfigError(
      `The environment variable ${config.usernameEnv} is not set.`,
      'usernameEnv',
    );
  }
  return { token, username };
}
