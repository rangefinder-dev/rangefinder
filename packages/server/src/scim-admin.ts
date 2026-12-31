import {
  apiOf,
  isAdmin,
  type Live,
  type ScimRole,
  scimGroupRoleWord,
  scimOf,
} from '@rangefinder-dev/compose';
import type { User } from '@rangefinder-dev/core';
import { StoreError } from '@rangefinder-dev/store';
import { MAX_RATE_PER_MINUTE, TokensRequestError, type TokenView, viewOf } from './api-tokens.js';
import { type Access, MAX_ACTIVE_SCIM_TOKENS, SCIM_DEFAULT_RATE_PER_MINUTE } from './tokens-routes.js';

/**
 * What an admin sees of SCIM on its page (docs/scim.md): whether it is on and who decides, the
 * SCIM tokens, what the identity provider has provisioned and the group-to-role mapping. Read only:
 * tokens are made and revoked with the token routes, and the mapping is saved as the settings
 * `scim.memberGroups` and `scim.viewerGroups`.
 */
export interface ScimStateResponse {
  /** Whether an identity provider may provision here; when false, `why` says who decides. */
  enabled: boolean;
  why: string | null;
  /** Where the identity provider is pointed: the base address of the SCIM service. */
  endpoint: string;
  tokens: TokenView[];
  counts: { people: number; active: number; inactive: number; groups: number };
  /** When the identity provider last changed a person or a group, or null when it never has. */
  lastProvisionedAt: string | null;
  limits: {
    maxPeople: number;
    maxDays: number;
    defaultRatePerMinute: number;
    maxRatePerMinute: number;
    maxActiveTokens: number;
    activeTokens: number;
  };
  /** The group names that give a role: the settings, and what the file's roles section adds. */
  mapping: {
    memberGroups: string[];
    viewerGroups: string[];
    fromFile: { memberGroups: string[]; viewerGroups: string[] };
  };
  /** The groups the provider has sent, each with the role it gives now and how many people are in it. */
  groups: { name: string; role: ScimRole | 'none'; members: number }[];
}

export function scimStateFor(
  live: Live,
  user: User,
  access: Access,
  endpoint: string,
  now = Date.now(),
): ScimStateResponse {
  if (!isAdmin(live.file, user)) throw new TokensRequestError(403, 'not_admin', 'Only an admin may do this.');
  const scim = scimOf(live.file);
  const api = apiOf(live.file);
  const store = live.store;
  const empty = { people: 0, active: 0, groups: 0, lastProvisionedAt: null };
  let summary = empty as { people: number; active: number; groups: number; lastProvisionedAt: string | null };
  let tokens: TokenView[] = [];
  let groups: ScimStateResponse['groups'] = [];
  try {
    if (store) {
      summary = store.scim.summary();
      tokens = store.tokens
        .list()
        .filter((one) => one.kind === 'scim')
        .map((one) => viewOf(one, now));
      groups = store.scim.listGroups({ startIndex: 1, count: 200 }).rows.map((group) => ({
        name: group.displayName,
        role: scimGroupRoleWord(live.file, group.displayName),
        members: group.members.length,
      }));
    }
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    throw new TokensRequestError(409, 'store_unavailable', 'The store could not be used just now.');
  }
  return {
    enabled: access.scim && store !== null,
    why: !access.scim
      ? 'SCIM is off. The config file (scim.enabled), or on a shared server the platform admin, switches it on.'
      : store === null
        ? 'SCIM keeps what it is sent in the store, and this deployment has none: set store in the config file.'
        : null,
    endpoint,
    tokens,
    counts: {
      people: summary.people,
      active: summary.active,
      inactive: summary.people - summary.active,
      groups: summary.groups,
    },
    lastProvisionedAt: summary.lastProvisionedAt,
    limits: {
      maxPeople: access.scimMaxPeople,
      maxDays: api.tokenMaxDays,
      defaultRatePerMinute: SCIM_DEFAULT_RATE_PER_MINUTE,
      maxRatePerMinute: MAX_RATE_PER_MINUTE,
      maxActiveTokens: MAX_ACTIVE_SCIM_TOKENS,
      activeTokens: tokens.filter((one) => one.state === 'active').length,
    },
    mapping: {
      memberGroups: scim.memberGroups,
      viewerGroups: scim.viewerGroups,
      fromFile: {
        memberGroups: live.file.roles?.memberGroups ?? [],
        viewerGroups: live.file.roles?.viewerGroups ?? [],
      },
    },
    groups,
  };
}
