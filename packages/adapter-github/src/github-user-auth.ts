import {
  type GithubAccount,
  type GithubGrant,
  type GithubUserAuth,
  OAuthRefusedError,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { readBounded } from './http.js';

/** The hosts, fixed. A code, a token or the client secret is never sent anywhere else. */
export const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const TOKEN_URL = 'https://github.com/login/oauth/access_token';
const USER_URL = 'https://api.github.com/user';

const MAX_BYTES = 100_000;
const TIMEOUT_MS = 15_000;

const unavailable = (cause: string): PortUnavailableError =>
  new PortUnavailableError('source-control', new Error(cause));

/** GitHub answers a refused code with status 200 and an `error` word, so both shapes are read. */
const GrantSchema = z.union([
  z.object({ error: z.string().max(100) }),
  z.object({
    access_token: z.string().min(1).max(20_000),
    expires_in: z.number().int().min(1).max(31_536_000).optional(),
    refresh_token: z.string().min(1).max(20_000).optional(),
    refresh_token_expires_in: z.number().int().min(1).max(315_360_000).optional(),
  }),
]);
const UserSchema = z.object({
  login: z.string().min(1).max(100),
  id: z.number().int().min(1),
  name: z.string().max(200).nullish(),
});

export interface GithubUserAuthOptions {
  clientId: string;
  /** The value, read by the caller from the environment variable the config names. */
  clientSecret: string;
  /** Exactly what the app was registered with. */
  redirectUri: string;
  fetch?: typeof fetch;
}

/**
 * GitHub's "sign in with GitHub" for a GitHub App (user access tokens). Words of GitHub's own are
 * never repeated: what comes back to a person is one of our own fixed phrases.
 */
export class GithubUserAuthClient implements GithubUserAuth {
  readonly #options: GithubUserAuthOptions;
  readonly #fetch: typeof fetch;

  constructor(options: GithubUserAuthOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
  }

  authorizeUrl(state: string): string {
    const url = new URL(GITHUB_AUTHORIZE_URL);
    url.searchParams.set('client_id', this.#options.clientId);
    url.searchParams.set('redirect_uri', this.#options.redirectUri);
    url.searchParams.set('state', state);
    return url.toString();
  }

  exchange(code: string): Promise<GithubGrant> {
    return this.#token({ code, redirect_uri: this.#options.redirectUri });
  }

  refresh(refreshToken: string): Promise<GithubGrant> {
    return this.#token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  async whoAmI(accessToken: string): Promise<GithubAccount> {
    const body = await this.#send(USER_URL, {
      method: 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${accessToken}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    const parsed = UserSchema.safeParse(body);
    if (!parsed.success) throw unavailable('GitHub answered in a shape this adapter does not understand');
    return { login: parsed.data.login, id: String(parsed.data.id), name: parsed.data.name ?? null };
  }

  async #token(extra: Record<string, string>): Promise<GithubGrant> {
    const body = await this.#send(TOKEN_URL, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: this.#options.clientId,
        client_secret: this.#options.clientSecret,
        ...extra,
      }),
    });
    const parsed = GrantSchema.safeParse(body);
    if (!parsed.success) throw unavailable('GitHub answered in a shape this adapter does not understand');
    if ('error' in parsed.data) throw new OAuthRefusedError();
    const grant = parsed.data;
    return {
      accessToken: grant.access_token,
      expiresInSeconds: grant.expires_in ?? null,
      refreshToken: grant.refresh_token ?? null,
      refreshTokenExpiresInSeconds: grant.refresh_token_expires_in ?? null,
    };
  }

  /** One request: no redirect followed, bounded in time and size, and 400, 401 and 403 are a refusal. */
  async #send(url: string, init: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await this.#fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw unavailable('GitHub could not be reached');
    }
    if ([400, 401, 403].includes(response.status)) throw new OAuthRefusedError();
    if (!response.ok) throw unavailable(`GitHub answered ${response.status}`);
    // Read no further than the limit: a body is never held whole before its size is known.
    const { bytes, cut } = await readBounded(response, MAX_BYTES);
    if (cut) throw unavailable('GitHub answered with more than expected');
    try {
      return JSON.parse(bytes.toString('utf8'));
    } catch {
      throw unavailable('GitHub answered in a shape this adapter does not understand');
    }
  }
}
