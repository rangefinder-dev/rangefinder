import { isMailAddress } from '@rangefinder-dev/ports';
import { z } from 'zod';

/** A variable NAME. A key pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the key itself');

const AddressSchema = z
  .string()
  .refine(isMailAddress, 'must be one plain email address, such as noreply@example.com');

/** A display name for the sender: plain words only, so nothing can end a header or add an address. */
const SenderNameSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[\p{L}\p{N} .'-]+$/u, 'may hold letters, digits, spaces, dots, hyphens and apostrophes only');

/**
 * How to send system email through Resend. The address of the API is fixed in the adapter and is
 * not a setting: a setting could point the key at another server.
 */
export const ResendMailerConfigSchema = z.strictObject({
  kind: z.literal('resend'),
  /** The NAME of the environment variable that holds the Resend API key. The key is a secret and never goes in the file. */
  keyEnv: EnvNameSchema,
  /** The address mail is sent from. It must be on a domain verified with Resend. */
  from: AddressSchema,
  /** Shown beside the address, such as "Rangefinder". */
  fromName: SenderNameSchema.optional(),
  /** Where a reply goes. Left out: replies go to `from`. */
  replyTo: AddressSchema.optional(),
  timeoutMs: z.number().int().min(1).max(60_000).default(10_000),
});
export type ResendMailerConfig = z.infer<typeof ResendMailerConfigSchema>;

/** The configuration or its environment is wrong. The message names the variable and never its value. */
export class MailerConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MailerConfigError';
  }
}

/**
 * Reads the key from the variable the config names. A key that is empty, too long, or holds a space
 * or control character is refused (it would be put in a header), and the refusal names the variable only.
 */
export function resendKeyFromEnv(
  config: Pick<ResendMailerConfig, 'keyEnv'>,
  env: Record<string, string | undefined>,
): string {
  const value = env[config.keyEnv]?.trim();
  if (!value) {
    throw new MailerConfigError(`The environment variable ${config.keyEnv} (named by keyEnv) is not set.`);
  }
  return checkedKey(config.keyEnv, value);
}

export function checkedKey(keyEnv: string, value: string): string {
  if (value.length > 300 || !/^[\x21-\x7e]+$/.test(value)) {
    throw new MailerConfigError(`The environment variable ${keyEnv} does not hold an API key.`);
  }
  return value;
}
