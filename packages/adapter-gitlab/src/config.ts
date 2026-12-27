import { RepoSchema } from '@rangefinder-dev/ports';
import { z } from 'zod';

/**
 * GitLab's REST API address: https, no credentials, no query, and a path that ends in /api/v4 (a
 * self-managed GitLab may sit under a path of its own before that). It is the one address the token is
 * ever sent to.
 */
const BaseUrlSchema = z.string().transform((value, ctx) => {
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

/** A variable NAME. A token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/** Projects as GitLab names them by path: group/project, or group/subgroup/project. */
export const GitLabReposSchema = z
  .array(RepoSchema)
  .min(1, 'must list at least one project')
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

/** How to reach GitLab (gitlab.com or a self-managed one), and the only projects Rangefinder may look at there. */
export const GitLabConfigSchema = z.strictObject({
  kind: z.literal('gitlab'),
  /** GitLab's API address. gitlab.com by default; a self-managed GitLab's own ends in /api/v4 too. */
  baseUrl: BaseUrlSchema.default('https://gitlab.com/api/v4'),
  /**
   * The NAME of the environment variable that holds a personal, project or group access token (with
   * the read_api scope, and api where comments are to be written). The secret never goes in this file.
   */
  tokenEnv: EnvNameSchema,
  /**
   * The username comments are written as. Left out, GitLab is asked once (GET /user).
   */
  login: z
    .string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,254}$/, 'must be a GitLab username')
    .nullable()
    .default(null),
  /** group/project or group/subgroup/project, exactly these. Any other project is treated as not found and is never requested. */
  repos: GitLabReposSchema,
  timeoutMs: z.number().int().min(1).max(120_000).default(15_000),
  /** A diff larger than this is cut and marked as cut. */
  maxDiffBytes: z.number().int().min(1024).max(5_000_000).default(400_000),
  /** A file longer than this is cut and marked as cut. */
  maxFileBytes: z.number().int().min(1024).max(1_000_000).default(256_000),
  /** How many changed files of a merge request are listed. */
  maxChangedFiles: z.number().int().min(1).max(3000).default(1000),
  /** How many of a project's most recently updated merge requests are looked through for mentions of a key. */
  maxPullRequestsScanned: z.number().int().min(1).max(3000).default(300),
});
export type GitLabConfig = z.infer<typeof GitLabConfigSchema>;
export type GitLabConfigInput = z.input<typeof GitLabConfigSchema>;

/** The token, from the environment. The setup, not GitLab, is what is wrong when this throws; the message names the variable only. */
export class GitLabConfigError extends Error {
  readonly setting: string;
  constructor(message: string, setting: string) {
    super(message);
    this.name = 'GitLabConfigError';
    this.setting = setting;
  }
}

export function readGitLabToken(config: GitLabConfig, env: Record<string, string | undefined>): string {
  const value = env[config.tokenEnv];
  if (!value) {
    throw new GitLabConfigError(`The environment variable ${config.tokenEnv} is not set.`, 'tokenEnv');
  }
  return value;
}
