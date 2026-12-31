import { MailerConfigError, ResendMailer } from '@rangefinder-dev/adapter-mailer-resend';
import type { Mailer, Telemetry } from '@rangefinder-dev/ports';
import type { Env } from './compose.js';
import { ConfigError } from './config.js';
import type { EmailConfig } from './email-config.js';
import type { PlatformConfig } from './platform-config.js';
import { enabledSignup, type QuotaNormalisation } from './signup-config.js';
import { SystemMail } from './system-mail.js';

/**
 * The sender an `email` section describes, or null where it describes none. Every request goes
 * through `fetch` where one is given (the guarded fetch: the platform's deny list and budgets).
 * The error names the variable and never its value.
 */
export function makeMailer(
  config: EmailConfig | undefined,
  env: Env,
  setting: string,
  options: { fetch?: typeof fetch } = {},
): Mailer | null {
  if (!config || config.kind === 'none') return null;
  try {
    return ResendMailer.fromEnv(config, env, options.fetch ? { fetch: options.fetch } : {});
  } catch (error) {
    if (error instanceof MailerConfigError) throw new ConfigError(`${error.message} (${setting}.keyEnv)`);
    throw error;
  }
}

const DEFAULT_QUOTA: QuotaNormalisation = {
  plusAddressing: true,
  ignoreDotsAt: ['gmail.com', 'googlemail.com'],
};

/**
 * The platform's own sender of system email, from `platform.email`. A sender that cannot be made
 * (the key's variable is not set) never stops the server: the sender is then absent, and the
 * health says why, in words that name the variable and never its value.
 */
export function platformMail(
  file: Pick<PlatformConfig, 'platform' | 'signup'>,
  env: Env,
  options: {
    fetch?: typeof fetch | undefined;
    now?: () => number;
    log?: (line: string) => void;
    telemetry?: Telemetry | undefined;
  } = {},
): SystemMail {
  const email = file.platform?.email;
  const signup = enabledSignup(file.signup);
  let mailer: Mailer | null = null;
  let problem: string | undefined;
  try {
    mailer = makeMailer(email, env, 'platform.email', options.fetch ? { fetch: options.fetch } : {});
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    problem = error.message;
    options.log?.(`Email is not set up: ${error.message}`);
  }
  return new SystemMail({
    mailer,
    limits:
      email?.kind === 'resend' ? email.limits : { perAddressPerDay: 3, perTenantPerDay: 5, dailyCap: 200 },
    quota: signup?.quotaNormalisation ?? DEFAULT_QUOTA,
    ...(signup ? { scheme: signup.scheme } : {}),
    ...(problem ? { problem } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.log ? { log: options.log } : {}),
    ...(options.telemetry ? { telemetry: options.telemetry } : {}),
  });
}
