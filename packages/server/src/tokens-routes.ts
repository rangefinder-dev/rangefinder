import { apiOf, DEFAULT_SCIM_PEOPLE, isAdmin, type Live, scimOf } from '@rangefinder-dev/compose';
import type { User } from '@rangefinder-dev/core';
import type { Store } from '@rangefinder-dev/store';
import { StoreError } from '@rangefinder-dev/store';
import { z } from 'zod';
import {
  API_SCOPES,
  MAX_RATE_PER_MINUTE,
  type MintedToken,
  mintToken,
  SCOPE_WORDS,
  TokensRequestError,
  type TokenView,
  viewOf,
} from './api-tokens.js';

/**
 * What an admin sees and does about access tokens (docs/api.md): the page's list and settings, making
 * one, revoking one. Only a signed-in admin; a token can neither make nor list tokens, and a token's
 * secret is in the answer to the one request that made it and nowhere else.
 */

/** What this deployment lets tokens and SCIM do now: from the file, or on a shared server from the platform admin. */
export interface Access {
  tokens: boolean;
  /** The most API tokens active at once. */
  maxActiveTokens: number;
  /** Whether an identity provider may provision people over SCIM here. */
  scim: boolean;
  /** The most people SCIM may keep active at once (0 where SCIM is off). */
  scimMaxPeople: number;
}

export const accessOf = (
  live: Live,
  platform?: () => { apiTokens?: number; scimPeople?: number },
): Access => {
  const api = apiOf(live.file);
  const scim = scimOf(live.file);
  if (platform) {
    const own = platform();
    // A tenant's own setting may lower what the platform allows and never raise it.
    const cap = own.scimPeople === undefined ? 0 : Math.min(own.scimPeople, scim.maxPeople ?? own.scimPeople);
    return {
      tokens: own.apiTokens !== undefined,
      maxActiveTokens: own.apiTokens ?? 0,
      scim: own.scimPeople !== undefined,
      scimMaxPeople: cap,
    };
  }
  return {
    tokens: api.tokens,
    maxActiveTokens: api.maxActiveTokens,
    scim: scim.enabled,
    scimMaxPeople: scim.enabled ? (scim.maxPeople ?? DEFAULT_SCIM_PEOPLE) : 0,
  };
};

export interface TokensResponse {
  /** Whether tokens may be made and used here; when false, `why` says who decides. */
  enabled: boolean;
  why: string | null;
  tokens: TokenView[];
  /** The scopes an API token may be given, with a sentence each. */
  scopes: { name: string; description: string }[];
  limits: {
    maxDays: number;
    defaultRatePerMinute: number;
    maxRatePerMinute: number;
    maxActive: number;
    active: number;
  };
}

/** A SCIM token is for one identity provider: a few at once is enough (one to rotate to). */
export const MAX_ACTIVE_SCIM_TOKENS = 5;
export const SCIM_DEFAULT_RATE_PER_MINUTE = 600;

const MakeBodySchema = z.strictObject({
  label: z.string().max(200),
  kind: z.enum(['api', 'scim']).default('api'),
  scopes: z.array(z.string().max(60)).max(20),
  expiresInDays: z.number(),
  ratePerMinute: z.number().optional(),
  cidrs: z.array(z.string().max(80)).max(40).optional(),
});

function mustBeAdmin(live: Live, user: User): void {
  if (!isAdmin(live.file, user)) throw new TokensRequestError(403, 'not_admin', 'Only an admin may do this.');
}

function storeOf(live: Live): Store {
  if (!live.store) {
    throw new TokensRequestError(
      409,
      'no_store',
      'Tokens are kept in the store, and this deployment has none: set store in the config file.',
    );
  }
  return live.store;
}

/** A store that cannot be read or written is the deployment's, said without its cause. */
function guarded<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof StoreError) {
      throw new TokensRequestError(409, 'store_unavailable', 'The store could not be used just now.');
    }
    throw error;
  }
}

export function listTokensFor(live: Live, user: User, access: Access, now = Date.now()): TokensResponse {
  mustBeAdmin(live, user);
  const api = apiOf(live.file);
  const tokens = live.store ? guarded(() => live.store?.tokens.list() ?? []) : [];
  const views = tokens.map((token) => viewOf(token, now));
  return {
    enabled: access.tokens && live.store !== null,
    why: !access.tokens
      ? 'Access tokens are off. The config file (api.tokens), or on a shared server the platform admin, switches them on.'
      : live.store === null
        ? 'Tokens are kept in the store, and this deployment has none.'
        : null,
    tokens: views,
    scopes: API_SCOPES.map((name) => ({ name, description: SCOPE_WORDS[name] ?? '' })),
    limits: {
      maxDays: api.tokenMaxDays,
      defaultRatePerMinute: api.defaultRatePerMinute,
      maxRatePerMinute: MAX_RATE_PER_MINUTE,
      maxActive: access.maxActiveTokens,
      active: views.filter((view) => view.kind === 'api' && view.state === 'active').length,
    },
  };
}

/** Makes a token. The answer holds the secret, once; nothing else ever does. */
export function makeTokenFor(
  live: Live,
  user: User,
  access: Access,
  body: unknown,
  now: Date = new Date(),
): { token: string; view: TokenView } {
  mustBeAdmin(live, user);
  const parsed = MakeBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new TokensRequestError(
      400,
      'bad_request',
      'Send a label, scopes, expiresInDays (required) and, if you like, ratePerMinute and cidrs.',
    );
  }
  const { kind, ...asked } = parsed.data;
  if (kind === 'scim' ? !access.scim : !access.tokens) {
    throw new TokensRequestError(
      403,
      kind === 'scim' ? 'scim_disabled' : 'tokens_disabled',
      kind === 'scim'
        ? 'SCIM is off here. The config file (scim.enabled), or on a shared server the platform admin, switches it on.'
        : 'Access tokens are off here. The config file, or on a shared server the platform admin, switches them on.',
    );
  }
  const api = apiOf(live.file);
  const store = storeOf(live);
  const made: MintedToken = guarded(() =>
    mintToken(
      store,
      { kind, ...asked },
      { name: user.name, email: user.email },
      {
        maxDays: api.tokenMaxDays,
        // A provisioning run is a burst: a SCIM token gets a higher rate unless its maker says otherwise.
        defaultRatePerMinute: kind === 'scim' ? SCIM_DEFAULT_RATE_PER_MINUTE : api.defaultRatePerMinute,
        maxActive: kind === 'scim' ? MAX_ACTIVE_SCIM_TOKENS : access.maxActiveTokens,
      },
      now,
    ),
  );
  return { token: made.token, view: viewOf(made.record, now.getTime()) };
}

export function revokeTokenFor(live: Live, user: User, id: string, now = new Date()): TokensResponse | null {
  mustBeAdmin(live, user);
  if (!/^[A-Za-z0-9]{6,24}$/.test(id)) {
    throw new TokensRequestError(404, 'token_not_found', 'There is no such token.');
  }
  const store = storeOf(live);
  const revoked = guarded(() =>
    store.tokens.revoke(id, { name: user.name, email: user.email }, now.toISOString()),
  );
  if (!revoked) {
    throw new TokensRequestError(404, 'token_not_found', 'There is no such token, or it is already revoked.');
  }
  return null;
}
