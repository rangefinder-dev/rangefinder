import { z } from 'zod';
import { AwsAlbIdentityConfigSchema } from './alb-config.js';

const ClaimNameSchema = z.string().min(1).max(100);
const CLAIM_DEFAULTS = { id: 'sub', email: 'email', name: 'name' };

const HttpsOrLocalUrl = z
  .string()
  .max(500)
  .refine((value) => {
    try {
      const url = new URL(value);
      if (url.username || url.password || url.hash) return false;
      return url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
    } catch {
      return false;
    }
  }, 'must be an https address (or http://localhost for one person on their own machine)');

const EnvName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'is the NAME of an environment variable, not its value')
  .max(100);

/**
 * Rangefinder signs people in itself, with any OpenID Connect provider (authorization code with
 * PKCE). For a deployment with no identity-aware proxy in front of it.
 */
export const OidcIdentityConfigSchema = z.strictObject({
  kind: z.literal('oidc'),
  /** The provider's issuer address. Its settings are read from `<issuer>/.well-known/openid-configuration`. */
  issuer: HttpsOrLocalUrl,
  clientId: z.string().min(1).max(500),
  /** The NAME of the variable holding the client secret. */
  clientSecretEnv: EnvName,
  /** The NAME of a variable holding a long random secret (32 characters or more) that signs sessions. */
  sessionSecretEnv: EnvName,
  /** Exactly the callback registered with the provider. Left out: `server.publicUrl` plus `/auth/callback`. */
  redirectUri: HttpsOrLocalUrl.optional(),
  scopes: z.array(z.string().min(1).max(100)).min(1).max(20).default(['openid', 'email', 'profile']),
  /** How long a person stays signed in, whatever else happens. An admin can end a session sooner (docs/sign-in.md). */
  sessionHours: z.number().int().min(1).max(720).default(8),
  /** A session left unused this long ends. 0 turns the idle limit off. */
  idleMinutes: z.number().int().min(0).max(43_200).default(120),
  /**
   * Refuse a sign-in unless the provider says a second factor was used (its `amr` or `acr` claim).
   * Relies on what the provider asserts; Rangefinder cannot check it.
   */
  requireMfa: z.boolean().default(false),
  /** Values of `amr` (RFC 8176) that count as a second factor. */
  mfaAmrValues: z.array(z.string().min(1).max(100)).max(20).default(['mfa']),
  /** Values of `acr` that count as a second factor: the provider's own, so none by default. */
  mfaAcrValues: z.array(z.string().min(1).max(200)).max(20).default([]),
  claims: z
    .strictObject({
      id: ClaimNameSchema.default(CLAIM_DEFAULTS.id),
      email: ClaimNameSchema.default(CLAIM_DEFAULTS.email),
      name: ClaimNameSchema.default(CLAIM_DEFAULTS.name),
      /** The claim listing the person's groups, for `roles`. Left out, no groups are read. */
      groups: ClaimNameSchema.optional(),
    })
    .default(CLAIM_DEFAULTS),
  allowedEmailDomains: AwsAlbIdentityConfigSchema.shape.allowedEmailDomains,
  adminsNeedVerifiedEmail: z.boolean().default(true),
  clockToleranceSeconds: z.number().int().min(0).max(300).default(30),
  timeoutMs: z.number().int().min(1).max(30_000).default(5000),
});
export type OidcIdentityConfig = z.infer<typeof OidcIdentityConfigSchema>;
