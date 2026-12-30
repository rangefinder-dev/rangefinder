/*
 * Mail: the one way the product sends an email to a person (docs/email.md).
 *
 * The port is deliberately small. It sends ONE message to ONE address and says, in fixed words,
 * whether the provider took it. There are no attachments, no copies, no lists and no templates here:
 * what is said, and to whom, is decided by the caller (the system-mail layer in `compose`), and the
 * adapter only hands it over. A refusal is a value, never a thrown error, so that a failed send can
 * never break the act that caused it.
 */

/** The bounds of a message. A system message is a few lines; anything near these sizes is a mistake. */
export const MAIL_LIMITS = { address: 254, subject: 200, text: 10_000, html: 20_000 } as const;

export interface MailMessage {
  /** One address, as a person typed it into a form of this product. Never a list. */
  to: string;
  /** One line of plain text. */
  subject: string;
  /** The message as plain text. Always present. */
  text: string;
  /** The same message as HTML, where the destination can show it. Left out by every message built today. */
  html?: string;
}

/**
 * Why a message was not sent, as a fixed code. The words for each (`MAIL_REFUSAL_WORDS`) say what
 * kind of thing went wrong and nothing the provider said, no address and no key.
 */
export type MailRefusal =
  | 'bad_message'
  | 'not_configured'
  | 'key_refused'
  | 'message_refused'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'suppressed'
  | 'limit_reached';

export type MailResult = { outcome: 'accepted' } | { outcome: 'refused'; reason: MailRefusal };

export const MAIL_REFUSAL_WORDS: Readonly<Record<MailRefusal, string>> = {
  bad_message: 'the message was not well formed, so nothing was sent',
  not_configured: 'no email sender is set up',
  key_refused: 'the email provider did not accept the key',
  message_refused: 'the email provider refused the message',
  rate_limited: 'the email provider asked us to slow down',
  provider_unavailable: 'the email provider could not be reached',
  suppressed: 'the same message was sent to this address recently, so it was not sent again',
  limit_reached: 'a sending limit is used up for now, so nothing was sent',
};

/** What a mail check says about a result, in the fixed words. */
export const mailResultWords = (result: MailResult): string =>
  result.outcome === 'accepted' ? 'accepted by the email provider' : MAIL_REFUSAL_WORDS[result.reason];

/**
 * Sends one message. Never rejects for a failure of the provider or the network: those are
 * `{ outcome: 'refused' }`. The one thing it never does is send twice: there is no retry.
 */
export interface Mailer {
  send(message: MailMessage): Promise<MailResult>;
}

const ADDRESS =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** A single plain address: no name part, no angle brackets, no list, no control character. */
export function isMailAddress(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAIL_LIMITS.address &&
    ADDRESS.test(value) &&
    !value.includes('..')
  );
}

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const LINE_BREAK = /[\r\n\u2028\u2029]/;

/**
 * Whether a message may be handed to a provider at all: one plain address, a one-line subject
 * (a line break in a subject is how a header gets injected), a body of a sane size, and no control
 * characters. Both a caller and an adapter check it, so neither trusts the other.
 */
export function mailMessageProblem(message: MailMessage): MailRefusal | null {
  if (!isMailAddress(message.to)) return 'bad_message';
  const { subject, text, html } = message;
  if (typeof subject !== 'string' || subject.trim() === '' || subject.length > MAIL_LIMITS.subject) {
    return 'bad_message';
  }
  if (LINE_BREAK.test(subject) || CONTROL.test(subject)) return 'bad_message';
  if (typeof text !== 'string' || text.trim() === '' || text.length > MAIL_LIMITS.text) return 'bad_message';
  if (CONTROL.test(text)) return 'bad_message';
  if (html !== undefined && (typeof html !== 'string' || html.length > MAIL_LIMITS.html))
    return 'bad_message';
  return null;
}
