import {
  type AtlassianOAuth,
  type OAuthGrant,
  OAuthRefusedError,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { describeFailure, readJson } from './http.js';

/** The two hosts, fixed. A grant, a code or a secret is never sent anywhere else. */
export const ATLASSIAN_AUTHORIZE_URL = 'https://auth.atlassian.com/authorize';
const TOKEN_URL = 'https://auth.atlassian.com/oauth/token';
const SITES_URL = 'https://api.atlassian.com/oauth/token/accessible-resources';
/** Where a request made with an OAuth access token goes: the gateway, for the one site. */
export const atlassianGateway = (cloudId: string): string => `https://api.atlassian.com/ex/jira/${cloudId}`;

/** What every connection asks for. Reading and writing issues, who the person is, and a refresh token. */
export const BASE_SCOPES = ['read:jira-work', 'write:jira-work', 'read:jira-user', 'offline_access'] as const;

const MAX_BYTES = 200_000;
const TIMEOUT_MS = 15_000;

const GrantSchema = z.object({
  access_token: z.string().min(1).max(20_000),
  refresh_token: z.string().min(1).max(20_000),
  expires_in: z.number().int().min(1).max(86_400),
});
const TenantSchema = z.object({ cloudId: z.string().regex(/^[A-Za-z0-9-]{8,100}$/) });
const SitesSchema = z.array(z.object({ id: z.string().min(1).max(200) }));

export interface AtlassianOAuthOptions {
  clientId: string;
  /** The value, read by the caller from the environment variable the config names. */
  clientSecret: string;
  /** Exactly what the app was registered with. */
  redirectUri: string;
  extraScopes: readonly string[];
  /** The site's id, when the config names it. */
  cloudId?: string;
  /** The configured Jira site (an origin): where the id is read from when the config does not name it. */
  siteUrl: string;
  fetch?: typeof fetch;
}

/**
 * Atlassian's OAuth 2.0 (3LO) for Jira Cloud. The client secret is held here and goes in the body of
 * a request to the token address, and nowhere else. Atlassian's documentation does not mention PKCE,
 * so `state` (bound to the person, one use) and the secret are what guard the flow.
 */
export class AtlassianOAuthClient implements AtlassianOAuth {
  readonly #options: AtlassianOAuthOptions;
  readonly #fetch: typeof fetch;

  /** The id, once it is known. A failure is not kept: the next ask tries again. */
  #cloudId: string | null;

  constructor(options: AtlassianOAuthOptions) {
    this.#cloudId = options.cloudId ?? null;
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
  }

  authorizeUrl(state: string): string {
    const url = new URL(ATLASSIAN_AUTHORIZE_URL);
    url.searchParams.set('audience', 'api.atlassian.com');
    url.searchParams.set('client_id', this.#options.clientId);
    url.searchParams.set('scope', [...BASE_SCOPES, ...this.#options.extraScopes].join(' '));
    url.searchParams.set('redirect_uri', this.#options.redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('prompt', 'consent');
    return url.toString();
  }

  exchange(code: string): Promise<OAuthGrant> {
    return this.#token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.#options.redirectUri,
    });
  }

  refresh(refreshToken: string): Promise<OAuthGrant> {
    return this.#token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  async cloudId(): Promise<string> {
    if (this.#cloudId !== null) return this.#cloudId;
    // The configured site's own public answer. No credential is sent, and no redirect is followed.
    const answer = await this.#send(`${this.#options.siteUrl}/_edge/tenant_info`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const parsed = TenantSchema.safeParse(this.#okBody(answer));
    if (!parsed.success)
      throw this.#unavailable('The Jira site did not say its id: set cloudId in the config');
    this.#cloudId = parsed.data.cloudId;
    return parsed.data.cloudId;
  }

  async sites(accessToken: string): Promise<string[]> {
    const answer = await this.#send(SITES_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (answer.status === 401 || answer.status === 403) throw new OAuthRefusedError();
    const parsed = SitesSchema.safeParse(this.#okBody(answer));
    if (!parsed.success) throw this.#unavailable('Atlassian answered in a way not understood');
    return parsed.data.map((site) => site.id);
  }

  async #token(fields: Record<string, string>): Promise<OAuthGrant> {
    const answer = await this.#send(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        ...fields,
        client_id: this.#options.clientId,
        client_secret: this.#options.clientSecret,
      }),
    });
    // A code or refresh token Atlassian will not take: the grant is over. Anything else is not.
    if (answer.status === 400 || answer.status === 401 || answer.status === 403)
      throw new OAuthRefusedError();
    const parsed = GrantSchema.safeParse(this.#okBody(answer));
    if (!parsed.success) throw this.#unavailable('Atlassian answered in a way not understood');
    return {
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token,
      expiresInSeconds: parsed.data.expires_in,
    };
  }

  async #send(url: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
    let response: Response;
    try {
      response = await this.#fetch(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
    } catch (error) {
      throw this.#unavailable(`Atlassian could not be reached: ${describeFailure(error)}`);
    }
    let body: unknown;
    try {
      body = await readJson(response, MAX_BYTES);
    } catch {
      body = undefined;
    }
    return { status: response.status, body };
  }

  #okBody(answer: { status: number; body: unknown }): unknown {
    if (answer.status < 200 || answer.status > 299)
      throw this.#unavailable(`Atlassian answered ${answer.status}`);
    return answer.body;
  }

  /** Only our own few words: nothing Atlassian sent, and no token, is ever in the message. */
  #unavailable(words: string): PortUnavailableError {
    return new PortUnavailableError('tracker', new Error(words));
  }
}
