import type { Mailer, MailMessage, MailRefusal, MailResult } from '@rangefinder-dev/ports';
import { mailMessageProblem } from '@rangefinder-dev/ports';

/**
 * A mailer that sends nothing: it keeps what it was handed, so a test can say who would have been
 * mailed and what they would have read. It never makes a network call. Set `refuse` to make the
 * next sends fail with a reason, and `throwOnSend` to check that a caller survives a mailer that breaks.
 */
export class FakeMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  /** Every message handed over, accepted or not, in order. */
  readonly attempts: MailMessage[] = [];
  refuse: MailRefusal | null = null;
  throwOnSend = false;
  /** Holds each send until released, to test that a slow provider does not hold up the caller. */
  gate: Promise<void> | null = null;

  async send(message: MailMessage): Promise<MailResult> {
    this.attempts.push(message);
    if (this.gate) await this.gate;
    if (this.throwOnSend) throw new Error('the fake mailer broke');
    const problem = mailMessageProblem(message);
    if (problem) return { outcome: 'refused', reason: problem };
    if (this.refuse) return { outcome: 'refused', reason: this.refuse };
    this.sent.push(message);
    return { outcome: 'accepted' };
  }
}

export interface FakeResendCall {
  url: string;
  init: RequestInit;
  body: Record<string, unknown> | null;
}

/**
 * A stand-in for Resend, as a `fetch`. It answers by the status the test sets, and records each
 * request. Written from memory of the API: not a record of the real one.
 */
export function fakeResend(respond: (call: FakeResendCall) => Response | Promise<Response> = () => ok()) {
  const calls: FakeResendCall[] = [];
  const fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>;
    } catch {
      body = null;
    }
    const call = { url: String(input), init, body };
    calls.push(call);
    return respond(call);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

export const ok = (): Response =>
  new Response(JSON.stringify({ id: 'fake-message-id' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

export const status = (code: number, body = '{"message":"fake provider words"}'): Response =>
  new Response(body, { status: code, headers: { 'content-type': 'application/json' } });
