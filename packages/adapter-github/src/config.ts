import { RepoSchema } from '@rangefinder-dev/ports';
import { z } from 'zod';

const ApiUrlSchema = z.string().transform((value, ctx) => {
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

/** A variable NAME. A token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

const ReposSchema = z
  .array(RepoSchema)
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

/** How to reach GitHub, and the only repositories Rangefinder may look at there. */
export const GitHubConfigSchema = z.strictObject({
  kind: z.literal('github'),
  /** github.com's API. Only an origin fits here, so the token cannot be pointed at a path on some other service. */
  apiUrl: ApiUrlSchema.default('https://api.github.com'),
  /** The NAME of the environment variable that holds the token. The secret never goes in this file. */
  tokenEnv: EnvNameSchema,
  /**
   * The login the token acts as. Left out, GitHub is asked once (GET /user). A token that cannot answer
   * that question, such as an app installation token, needs it written here, as in my-app[bot].
   */
  login: z
    .string()
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\[bot\])?$/, 'must be a GitHub login')
    .nullable()
    .default(null),
  /** owner/name, exactly these. Any other repository is treated as not found and is never requested. */
  repos: ReposSchema,
  apiVersion: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a GitHub API version date such as 2022-11-28')
    .default('2022-11-28'),
  timeoutMs: z.number().int().min(1).max(120_000).default(15_000),
  /** A diff larger than this is cut and marked as cut. */
  maxDiffBytes: z.number().int().min(1024).max(5_000_000).default(400_000),
  /** GitHub serves a file's text inline only up to one megabyte, so the limit cannot be set above that. */
  maxFileBytes: z.number().int().min(1024).max(1_000_000).default(256_000),
  /** GitHub itself lists at most 3000 files of a pull request. */
  maxChangedFiles: z.number().int().min(1).max(3000).default(1000),
  /** How many of a repo's most recently updated pull requests are looked through for mentions of a key. */
  maxPullRequestsScanned: z.number().int().min(1).max(3000).default(300),
});
export type GitHubConfig = z.infer<typeof GitHubConfigSchema>;

export interface GitHubCredentials {
  token: string;
}
