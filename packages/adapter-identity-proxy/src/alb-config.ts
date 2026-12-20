import { z } from 'zod';
import { TrustedProxyIdentityConfigSchema } from './config.js';

/** `arn:aws:elasticloadbalancing:<region>:<account>:loadbalancer/app/<name>/<id>`, in any AWS partition. */
const ARN =
  /^arn:aws[a-z-]*:elasticloadbalancing:([a-z]{2}(?:-[a-z]+)+-\d):(\d{12}):loadbalancer\/app\/[A-Za-z0-9-]{1,32}\/[a-f0-9]{1,32}$/;

const LoadBalancerArnSchema = z
  .string()
  .max(300)
  .regex(
    ARN,
    'must be the ARN of an Application Load Balancer, such as arn:aws:elasticloadbalancing:ap-southeast-2:123456789012:loadbalancer/app/my-alb/50dc6c495c0c9188',
  );

/** The region an ALB's ARN names: the only place its public keys are asked for. */
export function regionOfLoadBalancer(arn: string): string {
  return ARN.exec(arn)?.[1] ?? '';
}

const ClaimNameSchema = z.string().min(1).max(100);
const CLAIM_DEFAULTS = { id: 'sub', email: 'email', name: 'name' };
const DomainSchema = TrustedProxyIdentityConfigSchema.shape.allowedEmailDomains;

/**
 * People signed in by an AWS Application Load Balancer's own OIDC sign-in. The ALB adds a signed
 * assertion in a header; its tokens are not quite standard (padded base64), and its keys are one
 * address per key id, so it is a kind of its own.
 */
export const AwsAlbIdentityConfigSchema = z.strictObject({
  kind: z.literal('aws-alb'),
  /** The ALB that signs. A token signed by any other load balancer, in any account, is refused. */
  loadBalancerArn: LoadBalancerArnSchema,
  /** The identity provider's issuer, as the token's `iss` says it. */
  issuer: z.string().min(1).max(500),
  header: z
    .string()
    .max(100)
    .regex(/^[a-z0-9!#$%&'*+.^_`|~-]+$/, 'must be a lower-case header name')
    .default('x-amzn-oidc-data'),
  /** When set, the token must also say it was made for this client of the identity provider. */
  clientId: z.string().min(1).max(500).optional(),
  claims: z
    .strictObject({
      id: ClaimNameSchema.default(CLAIM_DEFAULTS.id),
      email: ClaimNameSchema.default(CLAIM_DEFAULTS.email),
      name: ClaimNameSchema.default(CLAIM_DEFAULTS.name),
      /** The claim listing the person's groups, for `roles`. Left out, no groups are read. */
      groups: ClaimNameSchema.optional(),
    })
    .default(CLAIM_DEFAULTS),
  allowedEmailDomains: DomainSchema,
  /** As for a trusted proxy: changing settings needs an address the provider vouches for. */
  adminsNeedVerifiedEmail: z.boolean().default(true),
  clockToleranceSeconds: z.number().int().min(0).max(300).default(30),
  /** A key id names one key for ever, so this is only how long one is kept before it is asked for again. */
  keyCacheSeconds: z.number().int().min(10).max(604_800).default(86_400),
  timeoutMs: z.number().int().min(1).max(30_000).default(5000),
});
export type AwsAlbIdentityConfig = z.infer<typeof AwsAlbIdentityConfigSchema>;
