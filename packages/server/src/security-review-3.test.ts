import { expect, test } from 'vitest';
import { as, ask, harness } from './signup-test-support.js';

/**
 * Findings of the third security review (docs/design/multi-tenancy.md, "Security review 3"):
 * the sign-up host's rate-limit key.
 */

test('addresses in one IPv6 /64 share a limit, so rotating the low bits does not dodge it', async () => {
  const h = harness({}, { trustedProxyHops: 1 });
  let blocked = 0;
  for (let i = 0; i < 40; i += 1) {
    const res = await ask(h, 'GET', '/signup-api/slug?slug=abc', {
      who: as(`p${i}@x.example`),
      headers: { 'x-forwarded-for': `2001:db8:1:2::${i.toString(16)}:${(i * 7).toString(16)}` },
    });
    if (res.status === 429) blocked += 1;
  }
  expect(blocked).toBeGreaterThan(0);
});

test('an IPv4-mapped IPv6 address and the IPv4 address are one client', async () => {
  const h = harness({}, { trustedProxyHops: 1 });
  let blocked = 0;
  for (let i = 0; i < 40; i += 1) {
    const res = await ask(h, 'GET', '/signup-api/slug?slug=abc', {
      who: as(`p${i}@x.example`),
      headers: { 'x-forwarded-for': i % 2 === 0 ? '203.0.113.9' : '::ffff:203.0.113.9' },
    });
    if (res.status === 429) blocked += 1;
  }
  // 40 requests from one client against a burst of 20 and 60 a minute: at least 15 are refused.
  expect(blocked).toBeGreaterThanOrEqual(15);
});

test('a forwarded value that is not an address is not a key of its own: it falls back to the connection', async () => {
  const h = harness({}, { trustedProxyHops: 1 });
  let blocked = 0;
  for (let i = 0; i < 40; i += 1) {
    const res = await ask(h, 'GET', '/signup-api/slug?slug=abc', {
      who: as(`p${i}@x.example`),
      headers: { 'x-forwarded-for': `not-an-address-${i}` },
    });
    if (res.status === 429) blocked += 1;
  }
  expect(blocked).toBeGreaterThan(0);
});
