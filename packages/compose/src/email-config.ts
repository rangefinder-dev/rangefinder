import { ResendMailerConfigSchema } from '@rangefinder-dev/adapter-mailer-resend';
import { z } from 'zod';

/*
 * The `email` section of a config file, and the same section as `platform.email` in the platform
 * file (docs/email.md). Resend is the first provider; "none" (the default) sends nothing.
 *
 * The limits are the product's own, whatever the provider allows: they bound what a bug, a loop or
 * a person with many addresses can make the product send. They are counted in this process
 * (see `SystemMail`).
 */

export const EmailLimitsSchema = z.strictObject({
  /** The most messages sent to one address (aliases folded as the sign-up quota folds them) in a day. */
  perAddressPerDay: z.number().int().min(1).max(50).default(3),
  /** The most messages about one tenant in a day. */
  perTenantPerDay: z.number().int().min(1).max(100).default(5),
  /** The most messages sent in all in a day. */
  dailyCap: z.number().int().min(1).max(100_000).default(200),
});
export type EmailLimits = z.infer<typeof EmailLimitsSchema>;

export const EmailConfigSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  ResendMailerConfigSchema.extend({
    limits: EmailLimitsSchema.default({ perAddressPerDay: 3, perTenantPerDay: 5, dailyCap: 200 }),
  }),
]);
export type EmailConfig = z.infer<typeof EmailConfigSchema>;
export type ResendEmailConfig = Extract<EmailConfig, { kind: 'resend' }>;
