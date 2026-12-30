import {
  InMemorySourceControl,
  InMemoryTracker,
  sampleData,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import { type RangefinderConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { fakeResend } from '../../adapter-mailer-resend/src/test-support/fake-mailer.js';
import { CHECK_TITLES, type CheckParts, checkSetup } from './check.js';
import { checkParts, secretsOf } from './check-parts.js';

/*
 * The Setup check of email: nothing is sent and the provider is not asked. The key is never printed.
 */

const KEY = 're_secret_check_key_0123';
const config = (email?: Record<string, unknown>): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: false },
    tracker: { kind: 'memory' },
    sourceControl: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@example.com' } },
    ...(email ? { email } : {}),
  });
const RESEND = {
  kind: 'resend',
  keyEnv: 'MAIL_KEY',
  from: 'noreply@mail.example.test',
  replyTo: 'help@example.test',
};

function parts(
  given: RangefinderConfig,
  env: Record<string, string | undefined>,
  fetch?: typeof globalThis.fetch,
): CheckParts {
  const tracker = new InMemoryTracker(sampleData());
  const real = checkParts(given, '/etc/rangefinder/config.yaml', env);
  return {
    ...real,
    tracker: () => ({ tracker, trackerWriter: null }),
    sourceControl: () => new InMemorySourceControl(sampleSourceControl()),
    agent: () => null,
    notifier: () => null,
    ...(fetch
      ? { email: () => checkParts(given, '', env, { fetch, wrapAgent: (a) => a }).email?.() ?? null }
      : {}),
  };
}
const find = (report: Awaited<ReturnType<typeof checkSetup>>) =>
  report.sections.find((one) => one.name === 'email');

test('with no email section the report has no such section, as before', async () => {
  expect(find(await checkSetup(parts(config(), {})))).toBeUndefined();
});

test('a sender that is set up is ok, says the provider is not known to accept the key, and sends nothing', async () => {
  const { fetch, calls } = fakeResend();
  const report = await checkSetup(parts(config(RESEND), { MAIL_KEY: KEY }, fetch));
  const one = find(report);
  expect(one?.title).toBe(CHECK_TITLES.email);
  expect(one?.title).toBe('Email');
  expect(one?.status).toBe('ok');
  const words = one?.lines.join('\n') ?? '';
  expect(words).toContain('not known');
  expect(words).toContain('rangefinder email test --to ADDRESS');
  expect(words).toContain('No email is sent on a schedule');
  expect(words).not.toContain(KEY);
  expect(calls).toHaveLength(0);
});

test('a key that is not set is a problem that names the variable and the setting', async () => {
  const one = find(await checkSetup(parts(config(RESEND), {})));
  expect(one?.status).toBe('problem');
  expect(one?.problems[0]?.message).toContain('MAIL_KEY');
  expect(one?.problems[0]?.message).toContain('email.keyEnv');
});

test('kind none is not configured', async () => {
  expect(find(await checkSetup(parts(config({ kind: 'none' }), {})))?.status).toBe('not configured');
});

test('the key, bare and as a bearer value, is among the secrets taken out of what is said', () => {
  const secrets = secretsOf(config(RESEND), { MAIL_KEY: KEY });
  expect(secrets).toContain(KEY);
  expect(secrets).toContain(`Bearer ${KEY}`);
});
