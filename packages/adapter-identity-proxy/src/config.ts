import { z } from 'zod';

/**
 * Signature algorithms that can be allowed. All are asymmetric: the proxy signs with a private key
 * and we check with the public one. "none" and the HS* family are absent on purpose, since a shared
 * secret would let anyone who can read the public keys mint a token.
 */
export const ALLOWABLE_ALGORITHMS = [
  'ES256',
  'ES384',
  'ES512',
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'EdDSA',
] as const;
export type ProxyAlgorithm = (typeof ALLOWABLE_ALGORITHMS)[number];

const AlgorithmSchema = z.string().transform((value, ctx): ProxyAlgorithm => {
  if ((ALLOWABLE_ALGORITHMS as readonly string[]).includes(value)) return value as ProxyAlgorithm;
  const unsafe = value.toLowerCase() === 'none' || /^hs/i.test(value);
  ctx.addIssue({
    code: 'custom',
    message: unsafe
      ? 'must be a public-key algorithm: "none" and the HS* family can never be allowed'
      : `must be one of ${ALLOWABLE_ALGORITHMS.join(', ')}`,
  });
  return z.NEVER;
});

/** An HTTP header name, lower-case as the identity port delivers it. */
const HeaderNameSchema = z
  .string()
  .max(100)
  .regex(/^[a-z0-9!#$%&'*+.^_`|~-]+$/, 'must be a lower-case header name such as cf-access-jwt-assertion');

const JwksUrlSchema = z
  .string()
  .max(2000)
  .transform((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: "must be the https address of the proxy's key set (JWKS)" });
      return z.NEVER;
    }
    // Keys fetched over plain http could be swapped by anyone on the path, and then tokens forged.
    if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
    if (url.username || url.password)
      ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
    if (url.hash) ctx.addIssue({ code: 'custom', message: 'must not contain a fragment' });
    return url.href;
  });

const ClaimNameSchema = z.string().min(1).max(100);

const DomainSchema = z
  .string()
  .max(253)
  .transform((value) => value.trim().toLowerCase())
  .pipe(
    z
      .string()
      .regex(
        /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/,
        'must be a domain such as example.com, with no @',
      ),
  );

const CLAIM_DEFAULTS = { id: 'sub', email: 'email', name: 'name' };

/** How to recognise people signed in by an identity-aware proxy in front of Rangefinder. */
export const TrustedProxyIdentityConfigSchema = z.strictObject({
  kind: z.literal('trusted-proxy'),
  /** The header in which the proxy passes its SIGNED assertion (a JWT). Never an unsigned header. */
  header: HeaderNameSchema,
  /** Where the proxy publishes the public keys it signs with. */
  jwksUrl: JwksUrlSchema,
  issuer: z.string().min(1).max(500),
  /** The audience this deployment was given by the proxy. A token for any other audience is refused. */
  audience: z.union([z.string().min(1).max(500), z.array(z.string().min(1).max(500)).min(1).max(20)]),
  algorithms: z.array(AlgorithmSchema).min(1).max(ALLOWABLE_ALGORITHMS.length).default(['ES256', 'RS256']),
  /** Which claims of the assertion become the user. */
  claims: z
    .strictObject({
      id: ClaimNameSchema.default(CLAIM_DEFAULTS.id),
      email: ClaimNameSchema.default(CLAIM_DEFAULTS.email),
      /** When the assertion has no usable name the email is shown instead. */
      name: ClaimNameSchema.default(CLAIM_DEFAULTS.name),
      /** The claim listing the person's groups, for `roles`. Left out, no groups are read. */
      groups: ClaimNameSchema.optional(),
    })
    .default(CLAIM_DEFAULTS),
  /** When set, only emails at exactly these domains are signed in. Subdomains are not implied. */
  allowedEmailDomains: z.array(DomainSchema).min(1).max(100).optional(),
  /**
   * Whether changing settings and secrets from the app needs an assertion that says
   * `email_verified: true`. On unless switched off: an admin is picked out by email address, so
   * the address has to be one the provider vouches for. A provider that never sends the claim
   * needs this switched off, deliberately, or nobody is an admin. Signing in is not affected.
   */
  adminsNeedVerifiedEmail: z.boolean().default(true),
  clockToleranceSeconds: z.number().int().min(0).max(300).default(30),
  jwksCacheSeconds: z.number().int().min(10).max(86_400).default(600),
  timeoutMs: z.number().int().min(1).max(30_000).default(5000),
});
export type TrustedProxyIdentityConfig = z.infer<typeof TrustedProxyIdentityConfigSchema>;

/** A few plain sentences for an operator: what the proxy must send for people to be signed in. */
export function describeProxyRequirements(config: TrustedProxyIdentityConfig): string {
  const audiences = typeof config.audience === 'string' ? [config.audience] : config.audience;
  const sentences = [
    `Rangefinder signs people in from a signed assertion (a JWT) that the proxy in front of it puts in the "${config.header}" request header.`,
    `The assertion must be issued by "${config.issuer}", be meant for ${
      audiences.length === 1 ? 'the audience' : 'one of the audiences'
    } ${audiences.map((audience) => `"${audience}"`).join(', ')}, and be signed with ${config.algorithms.join(' or ')} by a key published at ${config.jwksUrl}.`,
    `The user's id is read from the "${config.claims.id}" claim, the email from "${config.claims.email}" and the name from "${config.claims.name}" (the email is shown when there is no name).`,
  ];
  if (config.allowedEmailDomains) {
    sentences.push(`Only emails at ${config.allowedEmailDomains.join(', ')} are signed in.`);
  }
  sentences.push(
    'A request without a valid assertion is refused, and no unsigned header is ever trusted.',
    'Rangefinder must accept traffic only from the proxy.',
  );
  return sentences.join(' ');
}
