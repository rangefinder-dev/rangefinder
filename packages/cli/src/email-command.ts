import {
  ConfigError,
  type EmailConfig,
  loadPlatform,
  makeMailer,
  platformLimitsFromFile,
  type RangefinderConfig,
  SystemMail,
} from '@rangefinder-dev/compose';
import { isMailAddress, mailResultWords } from '@rangefinder-dev/ports';

type Env = Record<string, string | undefined>;

export class EmailUsageError extends Error {}

export interface EmailInput {
  sub: string | undefined;
  /** The address the person typed after --to. */
  to: string | undefined;
  /** The loaded single-tenant config, when no platform file was given. */
  config: RangefinderConfig | null;
  platformPath: string | undefined;
  env: Env;
  /** For tests: stands in for the network. */
  fetch?: typeof fetch;
}

/**
 * `rangefinder email test --to ADDRESS`: sends ONE fixed test message, to the one address the
 * person running it typed, and says in fixed words whether the provider took it. It is the only
 * way to find out that a key and a sender address work, and it runs only when somebody runs it.
 * Nothing on a schedule, in a page or in a check ever calls it. It prints neither the address nor the key.
 */
export async function emailCommand(input: EmailInput): Promise<{ out: string[]; err: string[] }> {
  if (input.sub !== 'test') throw new EmailUsageError('email has one sub-command: test.');
  if (!isMailAddress(input.to)) {
    throw new EmailUsageError(
      'email test needs --to with one plain email address, such as --to you@example.com.',
    );
  }
  let email: EmailConfig | undefined;
  let setting: string;
  let guard: typeof fetch | undefined;
  if (input.platformPath) {
    const platform = loadPlatform(input.platformPath, input.env);
    email = platform.file.platform?.email;
    setting = 'platform.email';
    guard = platformLimitsFromFile(platform.file.limits, undefined, {
      unsafeAllowPrivateTenantUrls: platform.file.unsafeAllowPrivateTenantUrls,
    })?.platformFetch();
  } else {
    email = input.config?.email;
    setting = 'email';
  }
  const through = input.fetch ?? guard;
  const mailer = makeMailer(email, input.env, setting, through ? { fetch: through } : {});
  if (!mailer) {
    throw new ConfigError(`No email sender is set up: set ${setting} (kind: resend). See docs/email.md.`);
  }
  const mail = new SystemMail({
    mailer,
    limits: { perAddressPerDay: 3, perTenantPerDay: 5, dailyCap: 200 },
    quota: { plusAddressing: true, ignoreDotsAt: [] },
  });
  const result = await mail.test(input.to);
  if (result.outcome === 'refused')
    throw new ConfigError(`The test message was not sent: ${mailResultWords(result)}.`);
  return {
    out: [
      `The test message was ${mailResultWords(result)}. That means the key and the sender address were taken; it does not show that the message reached the inbox.`,
    ],
    err: [],
  };
}
