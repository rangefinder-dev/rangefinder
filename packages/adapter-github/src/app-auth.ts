import { createPrivateKey, type KeyObject, sign } from 'node:crypto';
import { z } from 'zod';
import { appKeySource, type GitHubConfig, GitHubConfigError, wrongKeyKind } from './config.js';
import {
  describe,
  isRefusedRedirect,
  JSON_TYPE,
  parse,
  REDIRECTED,
  rateLimit,
  readBounded,
  unavailable,
} from './http.js';

/** GitHub allows a claim ten minutes; nine leaves room for a clock that runs a little fast. */
const JWT_LIFETIME_SECONDS = 9 * 60;
/** Dated a minute back, as GitHub advises, so a clock that runs a little fast is not "issued in the future". */
const JWT_BACKDATE_SECONDS = 60;
/** An installation token is replaced this long before it runs out, so no request sets off with one about to die. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** GitHub gives an installation token one hour. */
const MAX_TOKEN_MS = 60 * 60_000;
const MIN_HOLD_MS = 60_000;
/** The answers to the app's own questions are a few hundred bytes; an installation's details a few thousand. */
const MAX_APP_JSON_BYTES = 200_000;

const GhInstallation = z.object({ id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
const GhAccessToken = z.object({
  // It goes into a header, so only printable characters with no spaces: nothing that could start a new line there.
  // GitHub's newer installation tokens are a signed claim, not 40 characters, and grow with what
  // they are allowed: nothing here may assume a length beyond a generous bound.
  token: z.string().regex(/^[\x21-\x7e]{1,8000}$/),
  expires_at: z
    .string()
    .max(40)
    .refine((value) => !Number.isNaN(new Date(value).getTime())),
});
/** A slug is made of what a login is made of. Anything else is not trusted to become one. */
const GhApp = z.object({ slug: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,98}[A-Za-z0-9])?$/) });

interface HeldToken {
  token: string;
  expiresAt: number;
}

interface TokenState {
  held: HeldToken | null;
  /** The one mint under way, shared by everyone who asks while it is. */
  minting: Promise<HeldToken> | null;
}

export interface AppAuthOptions {
  fetch: typeof fetch;
  now: () => Date;
}

/**
 * Acts as a GitHub App: signs a short-lived claim with the app's private key, exchanges it for an
 * installation token, and keeps that token until shortly before it expires.
 *
 * The key is held as a key object and is only ever used to sign. Nothing here puts it, a claim or a
 * token into an error.
 */
export class AppAuth {
  readonly #config: GitHubConfig;
  readonly #appId: string;
  readonly #configuredInstallation: string | null;
  readonly #key: KeyObject;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  /** Owner in lower case to the first configured repo of that owner. Only these owners can ever be asked about. */
  readonly #repoOfOwner = new Map<string, string>();
  /** Owner to its installation's id, as a lookup under way or done. As many entries as there are owners, at most. */
  readonly #installations = new Map<string, Promise<string>>();
  /** Installation id to its token. As many entries as there are installations, at most. */
  readonly #tokens = new Map<string, TokenState>();
  #slug: Promise<string> | null = null;

  constructor(config: GitHubConfig, privateKey: string, options: AppAuthOptions) {
    const app = config.app;
    if (app === undefined) throw new GitHubConfigError('No GitHub App is configured.', 'app');
    this.#config = config;
    this.#appId = app.appId;
    this.#configuredInstallation = app.installationId;
    this.#key = parseKey(privateKey, appKeySource(app));
    this.#fetch = options.fetch;
    this.#now = options.now;
    for (const repo of config.repos) {
      const owner = ownerKey(repo);
      if (!this.#repoOfOwner.has(owner)) this.#repoOfOwner.set(owner, repo);
    }
  }

  get appId(): string {
    return this.#appId;
  }

  /** A token that can see `owner`'s repositories, minted now if none is held or the one held is about to expire. */
  async tokenFor(owner: string): Promise<string> {
    const installation = await this.installationFor(owner);
    const state = this.#state(installation);
    if (state.held && this.#now().getTime() < state.held.expiresAt - RENEW_BEFORE_MS) return state.held.token;
    return (await this.#mint(installation, state)).token;
  }

  /**
   * GitHub refused `refused`: a token for `owner` that is not that one. Callers refused at the same
   * moment share the one new token. Whether to try again, and how often, is the caller's business.
   */
  async replace(owner: string, refused: string): Promise<string> {
    const installation = await this.installationFor(owner);
    const state = this.#state(installation);
    // Somebody else may have replaced it already; their new token is not thrown away.
    if (state.held?.token === refused) state.held = null;
    return state.held ? state.held.token : (await this.#mint(installation, state)).token;
  }

  /** The id of the installation that covers `owner`: the configured one, or else whichever GitHub names. */
  installationFor(owner: string): Promise<string> {
    const key = owner.toLowerCase();
    const repo = this.#repoOfOwner.get(key);
    if (!repo) return Promise.reject(unavailable('no repository of that owner is configured'));
    if (this.#configuredInstallation !== null) return Promise.resolve(this.#configuredInstallation);
    const known = this.#installations.get(key);
    if (known) return known;
    const lookup = this.#lookUp(repo, key);
    this.#installations.set(key, lookup);
    // A failure is not remembered: the app may be installed a minute from now.
    lookup.catch(() => {
      if (this.#installations.get(key) === lookup) this.#installations.delete(key);
    });
    return lookup;
  }

  /** The account the app's comments are written as: its slug followed by [bot]. Asked once. */
  async login(): Promise<string> {
    if (!this.#slug) {
      const asked = this.#ask('GET', '/app').then(({ status, value }) => {
        if (status !== 200) throw unavailable(`GitHub answered ${status}`);
        return parse(GhApp, value).slug;
      });
      this.#slug = asked;
      asked.catch(() => {
        if (this.#slug === asked) this.#slug = null;
      });
    }
    return `${await this.#slug}[bot]`;
  }

  #state(installation: string): TokenState {
    let state = this.#tokens.get(installation);
    if (!state) {
      state = { held: null, minting: null };
      this.#tokens.set(installation, state);
    }
    return state;
  }

  async #lookUp(repo: string, owner: string): Promise<string> {
    const { status, value } = await this.#ask('GET', `/repos/${repo}/installation`);
    // GitHub says "not found" both when the app is not installed there and when the repo does not exist.
    if (status === 404) throw unavailable(`the app is not installed where it can see ${owner}`);
    if (status !== 200) throw unavailable(`GitHub answered ${status}`);
    return String(parse(GhInstallation, value).id);
  }

  #mint(installation: string, state: TokenState): Promise<HeldToken> {
    if (state.minting) return state.minting;
    const minting = this.#ask('POST', `/app/installations/${installation}/access_tokens`)
      .then(({ status, value }) => {
        if (status === 404) {
          throw unavailable(
            this.#configuredInstallation === null
              ? `GitHub no longer has installation ${installation} of this app`
              : `GitHub has no installation ${installation} of this app: check app.installationId`,
          );
        }
        if (status !== 201 && status !== 200) throw unavailable(`GitHub answered ${status}`);
        const minted = parse(GhAccessToken, value);
        // What GitHub says, held to sense: never believed past the hour a token is given, and kept a
        // minute at least, so a wrong clock or a strange answer cannot mean a new token for every call.
        const now = this.#now().getTime();
        const said = new Date(minted.expires_at).getTime();
        const expiresAt = Math.min(Math.max(said, now + RENEW_BEFORE_MS + MIN_HOLD_MS), now + MAX_TOKEN_MS);
        state.held = { token: minted.token, expiresAt };
        return state.held;
      })
      .finally(() => {
        state.minting = null;
      });
    state.minting = minting;
    return minting;
  }

  /** One of the app's own requests, authenticated with a freshly signed claim. */
  async #ask(method: 'GET' | 'POST', path: string): Promise<{ status: number; value: unknown }> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.apiUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.#claim()}`,
          Accept: JSON_TYPE,
          'X-GitHub-Api-Version': this.#config.apiVersion,
          'User-Agent': 'rangefinder',
        },
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The claim goes to the configured address and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      if (isRefusedRedirect(error)) throw unavailable(REDIRECTED);
      throw unavailable(`GitHub could not be reached: ${describe(error)}`);
    }
    if (response.status >= 300 && response.status < 400) {
      throw unavailable('GitHub answered with a redirect, which is never followed');
    }
    const retry = rateLimit(response);
    if (retry) throw unavailable(`GitHub is limiting how often this app may ask; ${retry}`);
    // A claim is new each time, so there is nothing stale to replace: asking again would be refused again.
    if (response.status === 401) {
      throw unavailable('GitHub refused the app’s key (401): check the app id and private key');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, value: null };
    }
    const { bytes, cut } = await readBounded(response, MAX_APP_JSON_BYTES);
    if (cut) throw unavailable('GitHub answered with more than could be real');
    try {
      return { status: response.status, value: JSON.parse(bytes.toString('utf8')) };
    } catch {
      throw unavailable('GitHub answered with something that is not JSON');
    }
  }

  /** The app saying who it is, signed with its key: a JSON web token, RS256. */
  #claim(): string {
    const seconds = Math.floor(this.#now().getTime() / 1000);
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
      iat: seconds - JWT_BACKDATE_SECONDS,
      exp: seconds + JWT_LIFETIME_SECONDS,
      iss: this.#appId,
    })}`;
    return `${unsigned}.${sign('sha256', Buffer.from(unsigned), this.#key).toString('base64url')}`;
  }
}

/** The owner half of owner/name, in lower case: GitHub ignores letter case in both halves. */
export const ownerKey = (repo: string): string => (repo.split('/')[0] ?? '').toLowerCase();

function parseKey(pem: string, source: { name: string; setting: string }): KeyObject {
  let key: KeyObject | null = null;
  try {
    key = createPrivateKey({ key: pem, format: 'pem' });
  } catch {
    // Whatever the parser said is dropped: it was said about the secret.
  }
  if (key?.asymmetricKeyType !== 'rsa') {
    // Said only when the first line names something known; otherwise the words are as they always were.
    const kind = wrongKeyKind(pem);
    throw new GitHubConfigError(
      `${source.name} does not hold an RSA private key in PEM form${kind ? `: ${kind}. The app’s key is` : '. It is'} ` +
        'the .pem file GitHub gives you under "Private keys" on the app’s page; the client secret is not a key.',
      source.setting,
    );
  }
  return key;
}
