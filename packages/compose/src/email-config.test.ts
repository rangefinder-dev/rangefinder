import { expect, test } from 'vitest';
import { RangefinderConfigSchema } from './config.js';
import { EmailConfigSchema } from './email-config.js';
import { PlatformConfigSchema, platformOwnEnv } from './platform-config.js';
import { notForSharedHosting } from './tenant.js';

const RESEND = { kind: 'resend', keyEnv: 'MAIL_KEY', from: 'noreply@mail.example.test' };
const base = {
  modules: { plan: false, review: false, boardSummary: false },
  tracker: { kind: 'none' },
  identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.invalid' } },
};

test('the section has fixed provider words, default limits, and refuses what is not a name or an address', () => {
  expect(EmailConfigSchema.parse(RESEND)).toMatchObject({
    limits: { perAddressPerDay: 3, perTenantPerDay: 5, dailyCap: 200 },
    timeoutMs: 10_000,
  });
  for (const bad of [
    { ...RESEND, keyEnv: 're_actual_key value' },
    { ...RESEND, from: 'not an address' },
    { ...RESEND, apiUrl: 'https://elsewhere.example' },
    { ...RESEND, limits: { dailyCap: 0 } },
    { kind: 'smtp' },
  ]) {
    expect(EmailConfigSchema.safeParse(bad).success).toBe(false);
  }
});

test('a config may set it, and a shared server refuses it for a tenant (the platform has its own sender)', () => {
  const config = RangefinderConfigSchema.parse({ ...base, email: RESEND });
  expect(config.email?.kind).toBe('resend');
  expect(RangefinderConfigSchema.parse(base).email).toBeUndefined();
  expect(notForSharedHosting(config)).toMatch(/no sender of its own/);
  expect(
    notForSharedHosting(RangefinderConfigSchema.parse({ ...base, email: { kind: 'none' } })),
  ).not.toMatch(/sender/);
});

test("the platform file holds it under platform.email, and its key variable is the platform's own", () => {
  const file = PlatformConfigSchema.parse({
    store: { path: '/x/platform.db', keyEnv: 'PK' },
    platform: {
      adminHost: 'admin.rf.example',
      admins: ['pat@example.test'],
      identity: {
        kind: 'oidc',
        issuer: 'https://login.example',
        clientId: 'c',
        clientSecretEnv: 'CS',
        sessionSecretEnv: 'SS',
        redirectUri: 'https://admin.rf.example/auth/callback',
      },
      email: RESEND,
    },
  });
  expect(file.platform?.email?.kind).toBe('resend');
  expect(platformOwnEnv(file)).toContain('MAIL_KEY');
});
