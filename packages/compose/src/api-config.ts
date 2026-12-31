import { z } from 'zod';

/**
 * The public API, its access tokens and SCIM provisioning (docs/api.md, docs/scim.md). All of it is
 * off unless the file says so; on a shared server the platform admin decides, per tenant, and this
 * section is not read there (only `tokenMaxDays` and `defaultRatePerMinute`, which are settings of
 * the tenant's own and cannot widen what the platform allows).
 */

/** No token lives longer than this, whatever any setting says. */
export const MAX_TOKEN_DAYS = 365;

export const ApiConfigSchema = z.strictObject({
  /** Whether access tokens for the read API may be made and used. Off unless set. */
  tokens: z.boolean().default(false),
  /** Whether people may be provisioned over SCIM with a SCIM token. Off unless set. */
  scim: z.boolean().default(false),
  /** The longest a token may live, in days (365 at most). A setting an admin may lower from the app. */
  tokenMaxDays: z.number().int().min(1).max(MAX_TOKEN_DAYS).default(MAX_TOKEN_DAYS),
  /** The rate a new token gets when its maker names none, in requests a minute. A setting an admin may change from the app. */
  defaultRatePerMinute: z.number().int().min(1).max(6000).default(60),
  /** The most tokens that may be active at once (revoked and expired ones do not count). */
  maxActiveTokens: z.number().int().min(1).max(500).default(50),
  /** The most people SCIM may hold at once: a request past it is refused with a SCIM error. */
  scimMaxUsers: z.number().int().min(1).max(100_000).default(5000),
  /**
   * Reverse proxies you run in front of this server that add to X-Forwarded-For. A token's source
   * ranges (CIDR) are checked against the Nth address from the right; 0 means the socket's address.
   */
  trustedProxyHops: z.number().int().min(0).max(5).default(0),
});
export type ApiConfig = z.infer<typeof ApiConfigSchema>;

/** What the platform admin allows one tenant: absent means off. Both are caps, in tokens and in people. */
export interface ApiAccessLimits {
  apiTokens?: number;
  scimUsers?: number;
}

/** The section with its defaults filled in, whether or not the file has it. */
export const apiOf = (config: { api?: ApiConfig | undefined }): ApiConfig =>
  ApiConfigSchema.parse(config.api ?? {});
