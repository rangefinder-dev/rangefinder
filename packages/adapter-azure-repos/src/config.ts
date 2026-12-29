import { RepoSchema } from '@rangefinder-dev/ports';
import { z } from 'zod';

/**
 * The address of one Azure DevOps organisation (https://dev.azure.com/your-organisation) or, for Azure DevOps
 * Server, of one collection (https://your-server/tfs/YourCollection). https, no credentials, no query. It is
 * the one address the credential is ever sent to.
 */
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
  // An organisation (or a collection) is one or more path segments; the old *.visualstudio.com form has it in the host.
  const inHost = /\.visualstudio\.com$/i.test(url.hostname);
  if (path === '' ? !inHost : !/^(?:\/[A-Za-z0-9._~-]+)+$/.test(path)) {
    ctx.addIssue({
      code: 'custom',
      message: 'must name the organisation, such as https://dev.azure.com/your-organisation',
    });
  }
  return `${url.origin}${path}`;
});

/** A variable NAME. A token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/**
 * Repositories as Azure Repos names them: project/repository, exactly two parts. (A project whose name has a
 * space in it cannot be written here: the port's repository names have none.) Names ignore letter case.
 */
export const AzureReposReposSchema = z
  .array(
    RepoSchema.refine((repo) => repo.split('/').length === 2, {
      message: 'must be project/repository, such as claims/claims-service',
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

/** How to reach Azure Repos, and the only repositories Rangefinder may look at there. */
export const AzureReposConfigSchema = z.strictObject({
  kind: z.literal('azure-repos'),
  /** The organisation's address (or the collection's, for Azure DevOps Server). */
  baseUrl: BaseUrlSchema,
  /** The NAME of the environment variable that holds a personal access token. The token never goes in this file. */
  tokenEnv: EnvNameSchema,
  /**
   * The REST API version asked for. 7.1 is Azure DevOps Services; an older Azure DevOps Server may need
   * 7.0 or 6.0.
   */
  apiVersion: z
    .string()
    .regex(/^\d{1,2}\.\d(?:-preview(?:\.\d{1,2})?)?$/, 'must look like 7.1')
    .default('7.1'),
  /**
   * The name comments are written as (the account's display name as Azure DevOps shows it). Left out,
   * Azure DevOps is asked once, which a token may not be allowed to answer: set this then.
   */
  login: z
    .string()
    .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._@'()-]{0,98}$/u, 'must be an Azure DevOps display name')
    .nullable()
    .default(null),
  /** project/repository, exactly these. Any other repository is treated as not found and is never requested. */
  repos: AzureReposReposSchema,
  timeoutMs: z.number().int().min(1).max(120_000).default(15_000),
  /** A diff larger than this is cut and marked as cut. */
  maxDiffBytes: z.number().int().min(1024).max(5_000_000).default(400_000),
  /** A file longer than this is cut (when read) or left out of the diff (when compared). */
  maxFileBytes: z.number().int().min(1024).max(1_000_000).default(256_000),
  /** How many changed files of a pull request are listed. */
  maxChangedFiles: z.number().int().min(1).max(3000).default(1000),
  /** How many of a repository's most recent pull requests are looked through for mentions of a key. */
  maxPullRequestsScanned: z.number().int().min(1).max(3000).default(300),
});
export type AzureReposConfig = z.infer<typeof AzureReposConfigSchema>;
export type AzureReposConfigInput = z.input<typeof AzureReposConfigSchema>;

/** The secret, from the environment. The setup, not Azure DevOps, is what is wrong when this throws; the message names the variable only. */
export class AzureReposConfigError extends Error {
  readonly setting: string;
  constructor(message: string, setting: string) {
    super(message);
    this.name = 'AzureReposConfigError';
    this.setting = setting;
  }
}

/** What to send: a personal access token, as HTTP basic authentication with an empty user name. */
export interface AzureReposCredentials {
  token: string;
}

export function readAzureReposCredentials(
  config: AzureReposConfig,
  env: Record<string, string | undefined>,
): AzureReposCredentials {
  const token = env[config.tokenEnv];
  if (!token)
    throw new AzureReposConfigError(`The environment variable ${config.tokenEnv} is not set.`, 'tokenEnv');
  return { token };
}
