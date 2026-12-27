import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { GitHubRepoSchema } from '@rangefinder-dev/ports';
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

export const ReposSchema = z
  .array(GitHubRepoSchema)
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

/** YAML reads an unquoted id as a number; it is the same id either way. */
const id = (pattern: RegExp, message: string) =>
  z.preprocess(
    (value) => (typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value),
    z.string().regex(pattern, message),
  );

const ONE_KEY = 'give either privateKeyEnv (the key) or privateKeyFileEnv (the path of the .pem file)';

/**
 * A GitHub App to act as. Its installation tokens last an hour, so Rangefinder mints them itself from
 * the app's private key. The client secret has no setting here: it signs people in, and is not a key.
 */
const AppSchema = z
  .strictObject({
    /**
     * The app's number, or its client id: GitHub takes either as the issuer of the app's signed claim.
     * Nothing else fits, so a client secret pasted here is refused unseen.
     */
    appId: id(
      /^(?:[1-9]\d{0,19}|Iv[A-Za-z0-9.]{1,62})$/,
      'must be the app id (a number) or its client id (Iv...)',
    ),
    /** Which installation of the app to act as. Left out, GitHub is asked which one covers each owner in `repos`. */
    installationId: id(/^[1-9]\d{0,19}$/, 'must be the installation id, a number')
      .nullable()
      .default(null),
    /** The NAME of the environment variable that holds the PEM private key. */
    privateKeyEnv: EnvNameSchema.optional(),
    /** The NAME of an environment variable that holds the PATH of the .pem file, for where a file is easier to mount. */
    privateKeyFileEnv: EnvNameSchema.optional(),
  })
  .superRefine((app, ctx) => {
    if (app.privateKeyEnv !== undefined && app.privateKeyFileEnv !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['privateKeyFileEnv'], message: `${ONE_KEY}, not both` });
    }
    if (app.privateKeyEnv === undefined && app.privateKeyFileEnv === undefined) {
      ctx.addIssue({ code: 'custom', path: ['privateKeyEnv'], message: `${ONE_KEY}; neither is set` });
    }
  });
export type GitHubAppConfig = z.infer<typeof AppSchema>;

/** The app's client id and the NAME of the variable holding its client secret. Neither is a key. */
const UserAuthSchema = z.strictObject({
  /** "Client ID" on the app's page (Iv...). */
  clientId: z.string().regex(/^[A-Za-z0-9._-]{4,100}$/, 'must be the app’s client id'),
  clientSecretEnv: EnvNameSchema,
  /**
   * Exactly what the app has as its callback address: an https origin, or http://localhost, then
   * /api/connection/github/callback. Left out, it is server.publicUrl plus that path.
   */
  redirectUri: z
    .string()
    .regex(
      /^(https:\/\/[^/?#\s]+|http:\/\/localhost(:\d{1,5})?)\/api\/connection\/github\/callback$/,
      'must be an https address (or http://localhost) ending in /api/connection/github/callback',
    )
    .optional(),
});
export type GitHubUserAuthConfig = z.infer<typeof UserAuthSchema>;

const ONE_CREDENTIAL = 'give either tokenEnv (a ready-made token) or app (a GitHub App)';

/** How to reach GitHub, and the only repositories Rangefinder may look at there. */
export const GitHubConfigSchema = z
  .strictObject({
    kind: z.literal('github'),
    /** github.com's API. Only an origin fits here, so the token cannot be pointed at a path on some other service. */
    apiUrl: ApiUrlSchema.default('https://api.github.com'),
    /** The NAME of the environment variable that holds the token. The secret never goes in this file. */
    tokenEnv: EnvNameSchema.optional(),
    /** Instead of a token: the GitHub App to act as. Exactly one of the two is given. */
    app: AppSchema.optional(),
    /**
     * The login comments are written as. Left out, GitHub is asked once: GET /user for a token, GET /app
     * for an app (whose login is its slug followed by [bot]). An installation token pasted into `tokenEnv`
     * cannot answer that question, so it needs the login written here, as in my-app[bot].
     */
    login: z
      .string()
      .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\[bot\])?$/, 'must be a GitHub login')
      .nullable()
      .default(null),
    /**
     * Signing people in through the GitHub App, so that what Rangefinder writes can be written as them
     * (docs/github.md). Left out, nobody connects a GitHub account.
     */
    userAuth: UserAuthSchema.optional(),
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
  })
  .superRefine((config, ctx) => {
    if (config.tokenEnv !== undefined && config.app !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['app'], message: `${ONE_CREDENTIAL}, not both` });
    }
    if (config.tokenEnv === undefined && config.app === undefined) {
      ctx.addIssue({ code: 'custom', path: ['tokenEnv'], message: `${ONE_CREDENTIAL}; neither is set` });
    }
    // The login decides whose comments are trusted as Rangefinder's own. An app can always say who it
    // is, so with an app a written login could only be wrong, and wrong here means trusting someone else.
    if (config.app !== undefined && config.login !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['login'],
        message: 'must be left out when "app" is set: the app says who it is',
      });
    }
    if (config.app?.installationId) {
      const owners = new Set(config.repos.map((repo) => (repo.split('/')[0] ?? '').toLowerCase()));
      if (owners.size > 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['app', 'installationId'],
          message:
            'must be left out when "repos" has more than one owner: each owner has its own installation',
        });
      }
    }
  });
export type GitHubConfig = z.infer<typeof GitHubConfigSchema>;

/** What the adapter authenticates with: a ready-made token, or a GitHub App's private key (PEM text). */
export type GitHubCredentials = { token: string } | { privateKey: string };

/**
 * The setup, not GitHub, is what is wrong: a variable is not set, or does not hold what it should.
 * The message names the variable and never holds what was in it.
 */
export class GitHubConfigError extends Error {
  /** The setting concerned, as a path inside the GitHub config: `tokenEnv`, `app.privateKeyEnv`. */
  readonly setting: string;
  constructor(message: string, setting: string) {
    super(message);
    this.name = 'GitHubConfigError';
    this.setting = setting;
  }
}

/** A 4096-bit RSA key in PEM form is about 3,300 bytes. Nothing several times that is one. */
const MAX_KEY_FILE_BYTES = 16_384;

/** The name of the variable that leads to the app's key, and the setting that named it. */
export function appKeySource(app: GitHubAppConfig): { name: string; setting: string } {
  return app.privateKeyEnv !== undefined
    ? { name: app.privateKeyEnv, setting: 'app.privateKeyEnv' }
    : { name: app.privateKeyFileEnv ?? '', setting: 'app.privateKeyFileEnv' };
}

/**
 * The secret the config names, from the environment (and, for a key file, from the one file named there).
 * Read once, when the adapter is put together. Throws GitHubConfigError.
 */
export function readGitHubCredentials(
  config: GitHubConfig,
  env: Record<string, string | undefined>,
): GitHubCredentials {
  const need = (name: string, setting: string): string => {
    const value = env[name];
    if (!value) throw new GitHubConfigError(`The environment variable ${name} is not set.`, setting);
    return value;
  };
  if (config.app === undefined) return { token: need(config.tokenEnv ?? '', 'tokenEnv') };
  const { name, setting } = appKeySource(config.app);
  const value = need(name, setting);
  // A PEM pasted into a one-line setting has its line breaks written out as \n.
  if (config.app.privateKeyEnv !== undefined) {
    // Pasted on one line, sometimes with the quotes it was copied in.
    const text = value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
    return { privateKey: text.replace(/\\r\\n|\\n/g, '\n') };
  }
  return { privateKey: readKeyFile(value, name, setting) };
}

function readKeyFile(path: string, name: string, setting: string): string {
  const refuse = (what: string) => new GitHubConfigError(`The file named by ${name} ${what}.`, setting);
  let fd: number;
  try {
    // Without blocking: a path that turns out to be a pipe must not hang the start.
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    // Only the error's code. Its message repeats the path, which may be a key pasted in the wrong place.
    const code = (error as { code?: unknown }).code;
    throw refuse(
      `could not be read (${typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'unknown error'})`,
    );
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw refuse('is not a regular file');
    if (stat.size > MAX_KEY_FILE_BYTES) throw refuse('is too large to be a private key');
    // The size it reported is not trusted to bound the read: a file can grow after it is measured.
    // One byte past the limit is room enough to see that there is more, and nothing beyond is held.
    const bytes = Buffer.alloc(MAX_KEY_FILE_BYTES + 1);
    let held = 0;
    while (held < bytes.byteLength) {
      const read = readSync(fd, bytes, held, bytes.byteLength - held, null);
      if (read <= 0) break;
      held += read;
    }
    if (held > MAX_KEY_FILE_BYTES) throw refuse('is too large to be a private key');
    return bytes.toString('utf8', 0, held);
  } catch (error) {
    if (error instanceof GitHubConfigError) throw error;
    throw refuse('could not be read');
  } finally {
    closeSync(fd);
  }
}

/**
 * What the first line of a PEM file calls itself, for the kinds people most often put where the
 * app's key belongs. The list is fixed: a label that is not on it is never repeated to anyone.
 */
const WRONG_KEY_KINDS: ReadonlyMap<string, string> = new Map([
  ['OPENSSH PRIVATE KEY', 'it is an OpenSSH key, the kind used for git over SSH, not the app’s key'],
  ['PUBLIC KEY', 'it is a public key'],
  ['RSA PUBLIC KEY', 'it is a public key'],
  ['CERTIFICATE', 'it is a certificate'],
  ['ENCRYPTED PRIVATE KEY', 'it is protected by a passphrase, which is not supported'],
  ['EC PRIVATE KEY', 'it is not an RSA key'],
  ['DSA PRIVATE KEY', 'it is not an RSA key'],
]);
/** Longer than any label on the list, with its dashes; nothing past it is looked at. */
const MAX_HEADER_CHARS = 64;

/**
 * What a text that failed to be the app's key recognisably is, in words that can be shown, or null
 * when its first line says nothing known. Only that line's label is read, and only to look it up:
 * nothing of the text itself, key or not, is in the answer.
 */
export function wrongKeyKind(text: string): string | null {
  const first = text.trimStart().slice(0, MAX_HEADER_CHARS);
  const label = /^-----BEGIN ([A-Z0-9 ]{1,40})-----/.exec(first)?.[1];
  return (label !== undefined && WRONG_KEY_KINDS.get(label)) || null;
}
