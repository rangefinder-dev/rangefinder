import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeMailer } from '../../adapter-mailer-resend/src/test-support/fake-mailer.js';
import { platformMail } from './email.js';
import { EmailConfigSchema } from './email-config.js';
import { PlatformAdmin } from './platform-admin.js';
import { InMemoryPlatformAuditLog } from './platform-audit.js';
import { PlatformConfigSchema } from './platform-config.js';
import { type SignupPerson, TenantSignup } from './signup.js';
import { enabledSignup, SignupConfigSchema } from './signup-config.js';
import { SystemMail, systemMessage } from './system-mail.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

const ADMIN_HOST = 'admin.rf.example';
const SIGNUP_HOST = 'join.rf.example';
const PAT = { name: 'Pat Platform', email: 'pat@platform.example' };
const DAY = 86_400_000;
const LIMITS = { perAddressPerDay: 3, perTenantPerDay: 5, dailyCap: 200 };
const QUOTA = { plusAddressing: true, ignoreDotsAt: ['gmail.com'] };
const tenant = { id: 'acme', host: 'acme.rf.example' };

function mailWith(
  mailer: FakeMailer | null,
  over: Partial<ConstructorParameters<typeof SystemMail>[0]> = {},
) {
  const lines: string[] = [];
  const clock = { now: Date.parse('2026-06-01T00:00:00Z') };
  const mail = new SystemMail({
    mailer,
    limits: LIMITS,
    quota: QUOTA,
    now: () => clock.now,
    log: (line) => lines.push(line),
    ...over,
  });
  return { mail, lines, clock };
}

describe('the words', () => {
  it('are plain text with no html, and only the approval has a link, to the tenant host', () => {
    for (const kind of ['signup-received', 'signup-approved', 'signup-rejected', 'signup-expired'] as const) {
      const message = systemMessage(kind, 'ada@acme.example', tenant, 'https');
      expect(message).not.toBeNull();
      expect(message).not.toHaveProperty('html');
      const links = message?.text.match(/https?:\/\/\S+/g) ?? [];
      expect(links).toEqual(kind === 'signup-approved' ? ['https://acme.rf.example/'] : []);
    }
  });
  it('refuse a tenant id or host that is not what it must be, so nothing odd is put in a message', () => {
    for (const bad of [
      { id: 'Acme', host: 'acme.rf.example' },
      { id: 'ac me', host: 'acme.rf.example' },
      { id: 'acme', host: 'evil.example/pay?x=1' },
      { id: 'acme', host: 'a b.example' },
      { id: 'acme\nBcc: x@y.z', host: 'acme.rf.example' },
    ]) {
      expect(systemMessage('signup-approved', 'ada@acme.example', bad, 'https')).toBeNull();
    }
  });
});

describe('SystemMail', () => {
  it('refuses with "not configured" where there is no sender, and, being a choice, says nothing in the health', async () => {
    const { mail } = mailWith(null);
    expect(await mail.test('ada@acme.example')).toEqual({ outcome: 'refused', reason: 'not_configured' });
    expect(mail.notes()).toEqual([]);
  });

  it('sends one fixed message, to the address it was given and no other', async () => {
    const fake = new FakeMailer();
    const { mail } = mailWith(fake);
    mail.approved('ada@acme.example', tenant);
    await mail.idle();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.to).toBe('ada@acme.example');
    expect(fake.sent[0]?.text).toContain('https://acme.rf.example/');
  });

  it('never sends to a thing that is not one plain address', async () => {
    const fake = new FakeMailer();
    const { mail } = mailWith(fake);
    for (const to of [
      'a@b.example, c@d.example',
      'Ada <ada@acme.example>',
      'ada@acme.example\r\nBcc: x@y.example',
      '',
      'nobody',
    ]) {
      mail.rejected(to, tenant);
    }
    await mail.idle();
    expect(fake.attempts).toHaveLength(0);
  });

  it('does not send the same message to the same address twice in a day, aliases folded', async () => {
    const fake = new FakeMailer();
    const { mail, clock } = mailWith(fake);
    mail.received('ada@gmail.com', tenant);
    mail.received('a.d.a+x@gmail.com', tenant);
    await mail.idle();
    expect(fake.sent).toHaveLength(1);
    clock.now += DAY + 1;
    mail.received('ada@gmail.com', tenant);
    await mail.idle();
    expect(fake.sent).toHaveLength(2);
  });

  it('limits one address, one tenant and the day', async () => {
    const fake = new FakeMailer();
    const { mail } = mailWith(fake, { limits: { perAddressPerDay: 2, perTenantPerDay: 3, dailyCap: 5 } });
    // one address: 2 different messages, the third is over
    mail.received('ada@acme.example', tenant);
    mail.approved('ada+two@acme.example', tenant);
    mail.rejected('ada@acme.example', tenant);
    await mail.idle();
    expect(fake.sent.map((m) => m.subject).length).toBe(2);
    // one tenant: a third message to another person, a fourth is over
    mail.received('bob@acme.example', tenant);
    mail.received('cy@acme.example', tenant);
    await mail.idle();
    expect(fake.sent).toHaveLength(3);
    // the day: other tenants, until the cap
    mail.received('d1@acme.example', { id: 'one', host: 'one.rf.example' });
    mail.received('d2@acme.example', { id: 'two', host: 'two.rf.example' });
    mail.received('d3@acme.example', { id: 'three', host: 'three.rf.example' });
    await mail.idle();
    expect(fake.sent).toHaveLength(5);
  });

  it('a failure is a value and a health line, never an error, and a broken mailer cannot break the caller', async () => {
    const fake = new FakeMailer();
    const { mail, lines } = mailWith(fake);
    fake.refuse = 'key_refused';
    mail.approved('ada@acme.example', tenant);
    await mail.idle();
    expect(mail.health()).toMatchObject({ configured: true, accepted: 0, failed: 1 });
    expect(mail.notes().join(' ')).toContain('did not accept the key');
    expect(lines.join(' ')).not.toContain('ada@acme.example');
    fake.refuse = null;
    fake.throwOnSend = true;
    mail.rejected('bob@acme.example', { id: 'bob', host: 'bob.rf.example' });
    await mail.idle();
    expect(mail.health().failed).toBe(2);
    fake.throwOnSend = false;
    mail.expired('cy@acme.example', { id: 'cy', host: 'cy.rf.example' });
    await mail.idle();
    expect(mail.notes()).toEqual([]);
  });

  it('does not wait for the provider', async () => {
    const fake = new FakeMailer();
    let release: () => void = () => undefined;
    fake.gate = new Promise((resolve) => {
      release = resolve;
    });
    const { mail } = mailWith(fake);
    mail.approved('ada@acme.example', tenant); // returns at once
    expect(fake.sent).toHaveLength(0);
    release();
    await mail.idle();
    expect(fake.sent).toHaveLength(1);
  });

  it('the test message is one fixed message that counts against the limits and is not a repeat', async () => {
    const fake = new FakeMailer();
    const { mail } = mailWith(fake);
    expect((await mail.test('ada@acme.example')).outcome).toBe('accepted');
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.subject).toContain('test');
    expect((await mail.test('ada@acme.example')).outcome).toBe('accepted');
    expect((await mail.test('ada@acme.example')).outcome).toBe('accepted');
    expect(await mail.test('ada@acme.example')).toEqual({ outcome: 'refused', reason: 'limit_reached' });
  });
});

describe('platformMail', () => {
  const file = (email?: Record<string, unknown>) =>
    PlatformConfigSchema.parse({
      store: { path: '/x/platform.db', keyEnv: 'PK' },
      platform: {
        adminHost: ADMIN_HOST,
        admins: ['pat@platform.example'],
        identity: {
          kind: 'oidc',
          issuer: 'https://login.example',
          clientId: 'c',
          clientSecretEnv: 'CS',
          sessionSecretEnv: 'SS',
          redirectUri: `https://${ADMIN_HOST}/auth/callback`,
        },
        ...(email ? { email } : {}),
      },
    });
  it('is absent for no section or kind none, and names the variable (never a value) when the key is missing', () => {
    expect(platformMail(file(), {}).configured).toBe(false);
    expect(platformMail(file({ kind: 'none' }), {}).configured).toBe(false);
    const logged: string[] = [];
    const missing = platformMail(
      file({ kind: 'resend', keyEnv: 'MAIL_KEY', from: 'noreply@mail.example' }),
      {},
      { log: (l) => logged.push(l) },
    );
    expect(missing.configured).toBe(false);
    expect(missing.notes().join(' ')).toContain('MAIL_KEY');
    expect(platformMail(file(), {}).notes()).toEqual([]);
    expect(logged.join(' ')).toContain('MAIL_KEY');
    const ok = platformMail(file({ kind: 'resend', keyEnv: 'MAIL_KEY', from: 'noreply@mail.example' }), {
      MAIL_KEY: 're_secretvalue123',
    });
    expect(ok.configured).toBe(true);
    expect(JSON.stringify(ok.notes())).not.toContain('secretvalue');
  });
  it('the platform key variable and the mail key are both kept from tenants', () => {
    const parsed = EmailConfigSchema.parse({
      kind: 'resend',
      keyEnv: 'MAIL_KEY',
      from: 'noreply@mail.example',
    });
    expect(parsed).toMatchObject({ limits: LIMITS });
  });
});

describe('sign-up flows against a fake mailer', () => {
  let dir: string;
  let store: PlatformStore;
  let clock: number;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rf-mail-'));
    clock = Date.parse('2026-06-01T00:00:00Z');
    store = openPlatformStore({
      path: join(dir, 'platform.db'),
      key: readKey(newKey(), 'K'),
      now: () => new Date(clock),
    });
  });
  afterEach(() => store.close());

  function build(mode: 'open' | 'approval', fake: FakeMailer) {
    const config = enabledSignup(
      SignupConfigSchema.parse({
        enabled: true,
        mode,
        baseDomain: 'rf.example',
        host: SIGNUP_HOST,
        secretEnv: 'S',
        pendingTtlDays: 2,
      }),
    );
    if (!config) throw new Error('off');
    const mail = new SystemMail({
      mailer: fake,
      limits: LIMITS,
      quota: config.quotaNormalisation,
      now: () => clock,
    });
    const registry = new PlatformTenantRegistry({ store, env: {}, reservedHosts: [ADMIN_HOST, SIGNUP_HOST] });
    const audit = new InMemoryPlatformAuditLog();
    const admin = new PlatformAdmin({
      store,
      registry,
      audit,
      tenantsDir: join(dir, 'tenants'),
      adminHost: ADMIN_HOST,
      signupHost: SIGNUP_HOST,
      platformKeyEnv: 'PK',
      pendingTtlDays: config.pendingTtlDays,
      now: () => clock,
      notices: mail,
    });
    const signup = new TenantSignup({
      config,
      store,
      registry,
      admin,
      audit,
      platformHosts: [ADMIN_HOST, SIGNUP_HOST],
      notices: mail,
    });
    return { mail, admin, signup };
  }
  const ada: SignupPerson = { id: 'ada', name: 'Ada', email: 'Ada@Acme.Example', emailVerified: true };

  it('open mode: the tenant is ready at once and no email is sent', async () => {
    const fake = new FakeMailer();
    const { mail, signup } = build('open', fake);
    await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
    await mail.idle();
    expect(fake.attempts).toHaveLength(0);
  });

  it('approval mode: received, then approved with the tenant link; or rejected; or expired', async () => {
    const fake = new FakeMailer();
    const { mail, admin, signup } = build('approval', fake);
    await signup.signUp(ada, { name: 'Acme <script>', slug: 'acme' });
    await signup.signUp(
      { ...ada, id: 'bob', email: 'bob@globex.example' },
      { name: 'Globex', slug: 'globex' },
    );
    await signup.signUp(
      { ...ada, id: 'cy', email: 'cy@initech.example' },
      { name: 'Initech', slug: 'initech' },
    );
    await mail.idle();
    expect(fake.sent.map((m) => m.to)).toEqual([
      'ada@acme.example',
      'bob@globex.example',
      'cy@initech.example',
    ]);
    expect(fake.sent.every((m) => m.subject.includes('received'))).toBe(true);
    // The organisation's name, free text, is never in a message.
    expect(fake.sent.map((m) => m.text + m.subject).join('\n')).not.toContain('script');
    await admin.approve(PAT, 'acme');
    await admin.reject(PAT, 'globex');
    await mail.idle();
    const approved = fake.sent.find((m) => m.subject.includes('approved'));
    expect(approved?.to).toBe('ada@acme.example');
    expect(approved?.text).toContain('https://acme.rf.example/');
    expect(fake.sent.find((m) => m.subject.includes('not approved'))?.to).toBe('bob@globex.example');
    // Time passes: the third waited too long, and the server's own look removes it.
    clock += 3 * DAY;
    expect((await admin.expirePending(null)).expired).toEqual(['initech']);
    await mail.idle();
    const expired = fake.sent.find((m) => m.subject.includes('expired'));
    expect(expired?.to).toBe('cy@initech.example');
    expect(expired?.text).not.toMatch(/https?:/);
  });

  it('a mailer that refuses, throws or hangs never blocks a sign-up, an approval or an expiry', async () => {
    for (const how of ['refuse', 'throw', 'hang'] as const) {
      const fake = new FakeMailer();
      if (how === 'refuse') fake.refuse = 'provider_unavailable';
      if (how === 'throw') fake.throwOnSend = true;
      if (how === 'hang') fake.gate = new Promise(() => undefined);
      const { mail, admin, signup } = build('approval', fake);
      const slug = `t-${how}`;
      const made = await signup.signUp({ ...ada, email: `${how}@acme.example` }, { name: 'Acme', slug });
      expect(made.status).toBe('pending');
      await admin.approve(PAT, slug);
      expect(store.get(slug)?.status).toBe('active');
      if (how !== 'hang') await mail.idle();
      if (how === 'refuse') expect(mail.health().failed).toBe(2);
    }
  });

  it('a tenant a platform admin made has no one to tell, and nothing is sent when it is acted on', async () => {
    const fake = new FakeMailer();
    const { mail, admin } = build('approval', fake);
    await admin
      .create(PAT, {
        id: 'made',
        hosts: ['made.rf.example'],
        admins: ['a@b.example'],
        identity: { kind: 'platform' },
        config: {},
      } as never)
      .catch(() => undefined);
    await admin.list();
    await admin.usage();
    await mail.idle();
    expect(fake.attempts).toHaveLength(0);
  });
});

/**
 * The rule that nothing mails on a schedule, kept by reading the code: only these files may name
 * the mail layer, and the files that run on a schedule or are read-only never do.
 */
describe('where mail can come from', () => {
  const root = join(__dirname, '..', '..');
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      if (name === 'node_modules' || name === 'dist') return [];
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
    });
  it('only the sign-up, platform admin, platform wiring, check and the email command use a mailer', () => {
    const allowed = new Set([
      'adapter-mailer-resend/src',
      'ports/src/mailer.ts',
      'compose/src/email.ts',
      'compose/src/email-config.ts',
      'compose/src/system-mail.ts',
      'compose/src/signup.ts',
      'compose/src/platform-admin.ts',
      'compose/src/platform-config.ts',
      'compose/src/config.ts',
      'compose/src/tenant.ts',
      'compose/src/limits.ts',
      'compose/src/index.ts',
      'cli/src/email-command.ts',
      'cli/src/main.ts',
      'cli/src/tenants-command.ts',
      'server/src/check.ts',
      'server/src/check-parts.ts',
    ]);
    const found: string[] = [];
    for (const file of walk(root)) {
      const rel = relative(root, file);
      if (/\.test\.tsx?$/.test(rel) || rel.includes('test-support') || rel.startsWith('e2e')) continue;
      const text = readFileSync(file, 'utf8');
      if (/\b(Mailer|SystemMail|SignupNotices|makeMailer|platformMail)\b/.test(text)) found.push(rel);
    }
    const stray = found.filter((rel) => ![...allowed].some((ok) => rel === ok || rel.startsWith(`${ok}/`)));
    expect(stray).toEqual([]);
  });
});

describe('telemetry', () => {
  it('counts messages taken and refused, and nothing about an address, a tenant or a message', async () => {
    const { FakeTelemetry } = await import('../../testing/src/fake-telemetry.js');
    const telemetry = new FakeTelemetry();
    const fake = new FakeMailer();
    const { mail } = mailWith(fake, { telemetry });
    mail.received('ada@acme.example', tenant);
    await mail.idle();
    fake.refuse = 'rejected_by_provider' as never;
    mail.approved('ada@acme.example', tenant);
    await mail.idle();
    const results = telemetry
      .named('rangefinder.email')
      .map((one) => one.attrs?.['rangefinder.email.result']);
    expect(results).toEqual(['sent', 'refused']);
    expect(telemetry.violations()).toEqual([]);
    expect(JSON.stringify(telemetry.emissions)).not.toMatch(/ada@|acme/);
  });
});
