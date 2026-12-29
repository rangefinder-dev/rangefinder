import { GitHubRepoSchema, RepoSchema } from '@rangefinder-dev/ports';
import { z } from 'zod';

/** A variable NAME. A token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/** GitHub's API address: an origin only, as for source control, so the token cannot be pointed at a path on another service. */
const GitHubApiUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be a URL such as https://api.github.com' });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.pathname !== '/' || url.search || url.hash) {
    ctx.addIssue({ code: 'custom', message: 'must be the API address only, with no path' });
  }
  return url.origin;
});

/** GitLab's API address: https, no credentials, a path that ends in /api/v4, as for source control. */
const GitLabBaseUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be a URL such as https://gitlab.com/api/v4' });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.search || url.hash) ctx.addIssue({ code: 'custom', message: 'must have no query or fragment' });
  const path = url.pathname.replace(/\/+$/, '');
  if (!/^(?:\/[A-Za-z0-9._~-]+)*\/api\/v4$/.test(path)) {
    ctx.addIssue({ code: 'custom', message: 'must end in /api/v4, such as https://gitlab.com/api/v4' });
  }
  return `${url.origin}${path}`;
});

const noDuplicates =
  (what: string) =>
  (repos: readonly string[], ctx: z.RefinementCtx): void => {
    const seen = new Set<string>();
    for (const repo of repos) {
      const lower = repo.toLowerCase();
      if (seen.has(lower)) {
        ctx.addIssue({
          code: 'custom',
          message: `${repo} is listed more than once (${what} ignore letter case)`,
        });
      }
      seen.add(lower);
    }
  };

/**
 * The environments whose deployments count as deployments to production, by the name the source
 * gives them. Letter case is ignored. Every other environment is read and shown as what it is,
 * and none is counted in the DORA measures.
 */
export const ProductionEnvironmentsSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(100)
      // No control character: a name is shown in a page and in Markdown.
      .regex(/^[^\p{Cc}\p{Cf}]+$/u, 'must be an environment name'),
  )
  .min(1, 'must name at least one environment')
  .max(20)
  .default(['production']);

const SHARED = {
  /** The NAME of the environment variable that holds the token. The token never goes in this file. */
  tokenEnv: EnvNameSchema,
  productionEnvironments: ProductionEnvironmentsSchema,
  timeoutMs: z.number().int().min(1).max(120_000).default(15_000),
  /** The most deployments read from one repository in one reading. More are left out, and it is said. */
  maxPerRepo: z.number().int().min(1).max(300).default(100),
} as const;

/** Deployments read from GitHub's Deployments API (github.com or GitHub Enterprise by its API address). */
export const GitHubDeploymentsConfigSchema = z.strictObject({
  kind: z.literal('github'),
  /** github.com's API, or a GitHub Enterprise's own address. An origin only. */
  apiUrl: GitHubApiUrlSchema.default('https://api.github.com'),
  ...SHARED,
  /** owner/name, exactly these. Any other repository is never requested. */
  repos: z
    .array(GitHubRepoSchema)
    .min(1, 'must list at least one repository')
    .max(100)
    .superRefine(noDuplicates('names')),
  apiVersion: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a GitHub API version date such as 2022-11-28')
    .default('2022-11-28'),
});
export type GitHubDeploymentsConfig = z.infer<typeof GitHubDeploymentsConfigSchema>;

/** Deployments read from GitLab's deployments API (gitlab.com or a self-managed GitLab). */
export const GitLabDeploymentsConfigSchema = z.strictObject({
  kind: z.literal('gitlab'),
  baseUrl: GitLabBaseUrlSchema.default('https://gitlab.com/api/v4'),
  ...SHARED,
  /** group/project or group/subgroup/project, exactly these. */
  repos: z
    .array(RepoSchema)
    .min(1, 'must list at least one project')
    .max(100)
    .superRefine(noDuplicates('names')),
});
export type GitLabDeploymentsConfig = z.infer<typeof GitLabDeploymentsConfigSchema>;

/** The secret, from the environment. The setup, not the service, is what is wrong when this throws; the message names the variable only. */
export class DeploymentsConfigError extends Error {
  readonly setting: string;
  constructor(message: string, setting: string) {
    super(message);
    this.name = 'DeploymentsConfigError';
    this.setting = setting;
  }
}

export function readDeploymentsToken(
  config: { tokenEnv: string },
  env: Record<string, string | undefined>,
): string {
  const token = env[config.tokenEnv];
  if (!token)
    throw new DeploymentsConfigError(`The environment variable ${config.tokenEnv} is not set.`, 'tokenEnv');
  return token;
}
