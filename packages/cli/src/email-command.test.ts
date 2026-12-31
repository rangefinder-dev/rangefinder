import { ConfigError, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { describe, expect, it } from 'vitest';
import { fakeResend, status } from '../../adapter-mailer-resend/src/test-support/fake-mailer.js';
import { EmailUsageError, emailCommand } from './email-command.js';

const KEY = 're_key_for_the_test_0123';
const config = (email?: Record<string, unknown>) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: false },
    tracker: { kind: 'none' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.invalid' } },
    ...(email ? { email } : {}),
  });
const RESEND = { kind: 'resend', keyEnv: 'MAIL_KEY', from: 'noreply@mail.example.test' };

describe('rangefinder email test', () => {
  it('sends exactly one fixed message to the address typed, and says so without printing it or the key', async () => {
    const { fetch, calls } = fakeResend();
    const out = await emailCommand({
      sub: 'test',
      to: 'ada@example.test',
      config: config(RESEND),
      platformPath: undefined,
      env: { MAIL_KEY: KEY },
      fetch,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body?.to).toEqual(['ada@example.test']);
    expect(String(calls[0]?.body?.subject)).toContain('test');
    expect(out.out.join(' ')).toContain('accepted by the email provider');
    expect(out.out.join(' ') + out.err.join(' ')).not.toMatch(/ada@example|re_key/);
  });

  it('says in fixed words when it was not taken, never what the provider said', async () => {
    const { fetch } = fakeResend(() => status(401, `bad key ${KEY} for ada@example.test`));
    const error = await emailCommand({
      sub: 'test',
      to: 'ada@example.test',
      config: config(RESEND),
      platformPath: undefined,
      env: { MAIL_KEY: KEY },
      fetch,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain('did not accept the key');
    expect((error as Error).message).not.toMatch(/ada@example|re_key/);
  });

  it('needs a sender, a key and one plain address, and sends nothing otherwise', async () => {
    const { fetch, calls } = fakeResend();
    const base = { sub: 'test', platformPath: undefined, fetch } as const;
    await expect(
      emailCommand({ ...base, to: 'ada@example.test', config: config(), env: {} }),
    ).rejects.toThrow(/No email sender/);
    await expect(
      emailCommand({ ...base, to: 'ada@example.test', config: config(RESEND), env: {} }),
    ).rejects.toThrow(/MAIL_KEY/);
    await expect(
      emailCommand({ ...base, to: 'a@b.test, c@d.test', config: config(RESEND), env: { MAIL_KEY: KEY } }),
    ).rejects.toBeInstanceOf(EmailUsageError);
    await expect(
      emailCommand({ ...base, to: undefined, config: config(RESEND), env: { MAIL_KEY: KEY } }),
    ).rejects.toBeInstanceOf(EmailUsageError);
    await expect(
      emailCommand({
        sub: 'send',
        to: 'ada@example.test',
        config: config(RESEND),
        platformPath: undefined,
        env: { MAIL_KEY: KEY },
        fetch,
      }),
    ).rejects.toBeInstanceOf(EmailUsageError);
    expect(calls).toHaveLength(0);
  });
});
