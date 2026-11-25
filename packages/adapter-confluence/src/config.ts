import { z } from 'zod';

const BaseUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be a URL such as https://your-site.atlassian.net' });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.pathname !== '/' || url.search || url.hash) {
    ctx.addIssue({
      code: 'custom',
      message: 'must be the site address only, with no path (not even /wiki)',
    });
  }
  return url.origin;
});

/** A variable NAME. An email address or a token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/** A space key as it stands in a page's address. A personal space's key begins with "~". */
export const SPACE_KEY = /^~?[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;

/**
 * Reading pages from Confluence Cloud, by link, for the Specify module. Set only in the config
 * file. The account is the deployment's own and is used for whoever asks, so `allowedSpaces` is
 * the whole of what anyone using Specify can have read: list only spaces every user may read.
 */
export const ConfluenceConfigSchema = z.strictObject({
  kind: z.literal('confluence'),
  /** The site's address and nothing more: https://your-site.atlassian.net */
  baseUrl: BaseUrlSchema,
  emailEnv: EnvNameSchema,
  tokenEnv: EnvNameSchema,
  /** The keys of the spaces pages may be read from, exactly as they stand in a page's address. No wildcard. */
  allowedSpaces: z
    .array(z.string().regex(SPACE_KEY, 'must be a space key such as CLAIMS, exactly as in a page address'))
    .min(1, 'needs at least one space: with none, no page could be read')
    .max(50)
    .refine((keys) => new Set(keys).size === keys.length, 'names a space twice'),
  /** How long one request may take. */
  timeoutSeconds: z.number().int().min(1).max(60).default(15),
});
export type ConfluenceConfig = z.infer<typeof ConfluenceConfigSchema>;
