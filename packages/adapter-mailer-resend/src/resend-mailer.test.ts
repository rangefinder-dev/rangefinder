import { describe, expect, it } from 'vitest';
import {
  MailerConfigError,
  RESEND_SEND_URL,
  ResendMailer,
  ResendMailerConfigSchema,
  resendKeyFromEnv,
} from './index.js';
import { fakeResend, ok, status } from './test-support/fake-mailer.js';

const KEY = 're_test_key_0123456789';
const config = (over: Record<string, unknown> = {}) =>
  ResendMailerConfigSchema.parse({
    kind: 'resend',
    keyEnv: 'MAIL_KEY',
    from: 'noreply@mail.example.test',
    ...over,
  });
const MESSAGE = { to: 'ada@example.test', subject: 'Hello', text: 'A plain note.' };

function seen(value: unknown): string {
  return JSON.stringify(value, Object.getOwnPropertyNames(value as object));
}

describe('config', () => {
  it('has a timeout default and refuses a key where a name belongs', () => {
    expect(config().timeoutMs).toBe(10_000);
    expect(
      ResendMailerConfigSchema.safeParse({ kind: 'resend', keyEnv: `${KEY} x`, from: 'a@b.test' }).success,
    ).toBe(false);
  });
  it('refuses an address list, a name part and an address setting', () => {
    expect(
      ResendMailerConfigSchema.safeParse({ kind: 'resend', keyEnv: 'K', from: 'a@b.test, c@d.test' }).success,
    ).toBe(false);
    expect(
      ResendMailerConfigSchema.safeParse({ kind: 'resend', keyEnv: 'K', from: 'Bob <a@b.test>' }).success,
    ).toBe(false);
    expect(
      ResendMailerConfigSchema.safeParse({
        kind: 'resend',
        keyEnv: 'K',
        from: 'a@b.test',
        url: 'https://x.test',
      }).success,
    ).toBe(false);
    expect(
      ResendMailerConfigSchema.safeParse({
        kind: 'resend',
        keyEnv: 'K',
        from: 'a@b.test',
        fromName: 'A <x@y.test>',
      }).success,
    ).toBe(false);
  });
  it('names the variable and never the value when the key is wrong', () => {
    expect(() => resendKeyFromEnv(config(), {})).toThrow(/MAIL_KEY/);
    const bad = 'has a space and secret';
    try {
      resendKeyFromEnv(config(), { MAIL_KEY: bad });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(MailerConfigError);
      expect(seen(error)).not.toContain('secret');
      expect(seen(error)).toContain('MAIL_KEY');
    }
  });
});

describe('ResendMailer', () => {
  it('posts one JSON message to the fixed address with the bearer key', async () => {
    const { fetch, calls } = fakeResend();
    const mailer = ResendMailer.fromEnv(
      config({ fromName: 'Rangefinder', replyTo: 'help@example.test' }),
      { MAIL_KEY: KEY },
      { fetch },
    );
    expect(await mailer.send(MESSAGE)).toEqual({ outcome: 'accepted' });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw new Error('no request');
    expect(call.url).toBe(RESEND_SEND_URL);
    expect(call.init.method).toBe('POST');
    expect((call.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(call.init.redirect).toBe('error');
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(call.body).toEqual({
      from: 'Rangefinder <noreply@mail.example.test>',
      to: ['ada@example.test'],
      subject: 'Hello',
      text: 'A plain note.',
      reply_to: 'help@example.test',
    });
  });

  it('sends html only when given, and no attachment field ever', async () => {
    const { fetch, calls } = fakeResend();
    const mailer = new ResendMailer(config(), KEY, { fetch });
    await mailer.send({ ...MESSAGE, html: '<p>Hi</p>' });
    expect(calls[0]?.body).toMatchObject({ html: '<p>Hi</p>' });
    expect(Object.keys(calls[0]?.body ?? {})).not.toContain('attachments');
  });

  it.each([
    [401, 'key_refused'],
    [403, 'key_refused'],
    [422, 'message_refused'],
    [400, 'message_refused'],
    [302, 'message_refused'],
    [429, 'rate_limited'],
    [500, 'provider_unavailable'],
    [503, 'provider_unavailable'],
  ])('maps %i to %s by number alone', async (code, reason) => {
    const { fetch } = fakeResend(() => status(code, `provider said ${KEY} and ada@example.test`));
    const result = await new ResendMailer(config(), KEY, { fetch }).send(MESSAGE);
    expect(result).toEqual({ outcome: 'refused', reason });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it('makes a network failure, a timeout and a refused redirect into fixed words with nothing quoted', async () => {
    for (const make of [
      () =>
        Object.assign(new TypeError(`fetch failed for ${KEY} ada@example.test`), {
          cause: { code: 'ECONNRESET' },
        }),
      () => Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
      () => new TypeError(`redirect mode is set to error: https://evil.test/${KEY}`),
    ]) {
      const { fetch } = fakeResend(() => {
        throw make();
      });
      const result = await new ResendMailer(config(), KEY, { fetch }).send(MESSAGE);
      expect(result).toEqual({ outcome: 'refused', reason: 'provider_unavailable' });
    }
  });

  it('tries exactly once, with no retry, even on a server fault', async () => {
    const { fetch, calls } = fakeResend(() => status(500));
    await new ResendMailer(config(), KEY, { fetch }).send(MESSAGE);
    expect(calls).toHaveLength(1);
  });

  it('refuses a malformed message before any request: list, header injection, size, control characters', async () => {
    const { fetch, calls } = fakeResend();
    const mailer = new ResendMailer(config(), KEY, { fetch });
    const bad = [
      { ...MESSAGE, to: 'a@example.test, b@example.test' },
      { ...MESSAGE, to: 'Ada <ada@example.test>' },
      { ...MESSAGE, to: 'ada@example.test\r\nBcc: x@y.test' },
      { ...MESSAGE, subject: 'Hi\r\nBcc: x@y.test' },
      { ...MESSAGE, subject: '' },
      { ...MESSAGE, text: 'x'.repeat(10_001) },
      { ...MESSAGE, text: 'bell\u0007' },
    ];
    for (const message of bad) {
      expect(await mailer.send(message)).toEqual({ outcome: 'refused', reason: 'bad_message' });
    }
    expect(calls).toHaveLength(0);
  });

  it('never reads the answer body', async () => {
    let read = false;
    const { fetch } = fakeResend(() => {
      const response = ok();
      Object.defineProperty(response, 'text', {
        value: () => {
          read = true;
          return Promise.resolve('');
        },
      });
      return response;
    });
    await new ResendMailer(config(), KEY, { fetch }).send(MESSAGE);
    expect(read).toBe(false);
  });

  it('refuses a key that is not a key when it is built', () => {
    expect(() => new ResendMailer(config(), 'two words')).toThrow(MailerConfigError);
    expect(() => new ResendMailer(config(), 'two words')).toThrow(/MAIL_KEY/);
  });
});
