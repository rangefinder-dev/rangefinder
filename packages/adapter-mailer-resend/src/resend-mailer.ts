import {
  MAIL_LIMITS,
  type Mailer,
  type MailMessage,
  type MailRefusal,
  type MailResult,
  mailMessageProblem,
} from '@rangefinder-dev/ports';
import { checkedKey, type ResendMailerConfig, resendKeyFromEnv } from './config.js';

/**
 * The one address mail is sent to. It is fixed here, not configured, so a setting cannot point the
 * key at another server.
 *
 * The shape of the request (POST, a bearer key, a JSON body with from, to, subject, text, html and
 * reply_to) is written from memory of Resend's API and has NOT been tried against Resend, a test
 * account or its current documentation.
 */
export const RESEND_SEND_URL = 'https://api.resend.com/emails';

/** The most a request body may weigh. A message is held to far less (`MAIL_LIMITS`); this is the second lock. */
export const MAX_REQUEST_BYTES = 64_000;

export interface ResendMailerOptions {
  fetch?: typeof fetch;
}

/**
 * Hands one message to Resend. It can do nothing else: no list, no attachment, no template, no
 * read. Exactly one attempt: a send that timed out may still have been taken, and a retry would
 * mail a person twice. It never returns or throws the provider's words, an address or the key.
 */
export class ResendMailer implements Mailer {
  readonly #config: ResendMailerConfig;
  readonly #key: string;
  readonly #fetch: typeof fetch;

  /** `key` is the API key: see `resendKeyFromEnv`. It is checked again here. */
  constructor(config: ResendMailerConfig, key: string, options: ResendMailerOptions = {}) {
    this.#config = config;
    this.#key = checkedKey(config.keyEnv, key);
    this.#fetch = options.fetch ?? fetch;
  }

  static fromEnv(
    config: ResendMailerConfig,
    env: Record<string, string | undefined>,
    options: ResendMailerOptions = {},
  ): ResendMailer {
    return new ResendMailer(config, resendKeyFromEnv(config, env), options);
  }

  async send(message: MailMessage): Promise<MailResult> {
    const problem = mailMessageProblem(message);
    if (problem) return { outcome: 'refused', reason: problem };
    const body = JSON.stringify(requestBody(this.#config, message));
    if (Buffer.byteLength(body) > MAX_REQUEST_BYTES) return { outcome: 'refused', reason: 'bad_message' };
    let response: Response;
    try {
      response = await this.#fetch(RESEND_SEND_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.#key}`, 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The key goes to Resend and nowhere else.
        redirect: 'error',
      });
    } catch {
      // Whatever the error was (a timeout, a refused redirect, a network code), its words can quote
      // the address or the request, so none are kept.
      return { outcome: 'refused', reason: 'provider_unavailable' };
    }
    // The answer is never read: it is not needed, and an error body can repeat the address or the key.
    void response.body?.cancel().catch(() => {});
    return response.ok
      ? { outcome: 'accepted' }
      : { outcome: 'refused', reason: refusalFor(response.status) };
  }
}

/** The body Resend is understood to take. A display name goes beside the address only when one is set. */
export function requestBody(config: ResendMailerConfig, message: MailMessage): Record<string, unknown> {
  const from = config.fromName === undefined ? config.from : `${config.fromName} <${config.from}>`;
  return {
    from,
    to: [message.to],
    subject: message.subject,
    text: message.text.slice(0, MAIL_LIMITS.text),
    ...(message.html === undefined ? {} : { html: message.html }),
    ...(config.replyTo === undefined ? {} : { reply_to: config.replyTo }),
  };
}

/** What a status means, by number alone. The words the provider sent with it are never read. */
function refusalFor(status: number): MailRefusal {
  if (status === 401 || status === 403) return 'key_refused';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'provider_unavailable';
  // A redirect that came back anyway, or any other 3xx or 4xx: the message was not taken.
  return 'message_refused';
}
