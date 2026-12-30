import { SystemMail } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { FakeMailer } from '../../adapter-mailer-resend/src/test-support/fake-mailer.js';
import { as, ask, csrfOf, harness, PAT } from './signup-test-support.js';

/** The sign-up flows through the real sign-up app, the real store and platform admin, with a fake mailer. Nothing is sent anywhere. */

const ADA = as('ada@acme.example');

function withMail(over: Record<string, unknown> = {}) {
  const fake = new FakeMailer();
  const mail = new SystemMail({
    mailer: fake,
    limits: { perAddressPerDay: 3, perTenantPerDay: 5, dailyCap: 200 },
    quota: { plusAddressing: true, ignoreDotsAt: ['gmail.com'] },
  });
  const h = harness({ mode: 'approval', ...over }, {}, {}, mail);
  return { fake, mail, h };
}

async function signUp(
  h: ReturnType<typeof harness>,
  who: Record<string, string>,
  body: Record<string, unknown>,
) {
  return ask(h, 'POST', '/signup-api/signup', {
    who,
    body,
    headers: { 'x-csrf-token': await csrfOf(h, who) },
  });
}

test('a request that waits for approval gets one "received" message, then one "approved" with the tenant host', async () => {
  const { fake, mail, h } = withMail();
  const res = await signUp(h, ADA, { name: 'Acme', slug: 'acme' });
  expect(res.status).toBe(201);
  await mail.idle();
  expect(fake.sent).toHaveLength(1);
  expect(fake.sent[0]).toMatchObject({ to: 'ada@acme.example' });
  expect(fake.sent[0]?.subject).toContain('received');
  await h.admin.approve(PAT, 'acme');
  await mail.idle();
  expect(fake.sent).toHaveLength(2);
  expect(fake.sent[1]?.text).toContain('https://acme.rf.example/');
});

test('one person with two requests is told of each, once', async () => {
  const { fake, mail, h } = withMail({ maxTenantsPerPerson: 3 });
  await signUp(h, ADA, { name: 'Acme', slug: 'acme' });
  await signUp(h, as('ada+x@acme.example'), { name: 'Acme two', slug: 'acme-two' });
  await mail.idle();
  // Same person (alias folded), same kind of message, but a different tenant: one each is sent, none twice for one tenant.
  expect(fake.sent.map((m) => m.subject).sort()).toEqual([
    'Rangefinder: your sign-up "acme" was received',
    'Rangefinder: your sign-up "acme-two" was received',
  ]);
});

test('open mode sends nothing, and a failing provider does not stop a sign-up', async () => {
  const open = withMail({ mode: 'open' });
  expect((await signUp(open.h, ADA, { name: 'Acme', slug: 'acme' })).status).toBe(201);
  await open.mail.idle();
  expect(open.fake.attempts).toHaveLength(0);

  const broken = withMail();
  broken.fake.refuse = 'provider_unavailable';
  const res = await signUp(broken.h, ADA, { name: 'Acme', slug: 'acme' });
  expect(res.status).toBe(201);
  await broken.mail.idle();
  expect(broken.mail.notes().join(' ')).toContain('could not be reached');
  const mine = (await (await ask(broken.h, 'GET', '/signup-api/me', { who: ADA })).json()) as {
    tenants: { status: string }[];
  };
  expect(mine.tenants[0]?.status).toBe('pending');
});
