import { expect, test } from 'vitest';
import { PROXY_WATCH_WARNING, ProxyWatch } from './proxy-watch.js';
import { as, ask, harness } from './signup-test-support.js';

test('one address with X-Forwarded-For on every request is said once, and is on the health notes', () => {
  const said: string[] = [];
  const watch = new ProxyWatch({ minRequests: 3, warn: (line) => said.push(line) });
  watch.observe('10.0.0.5', true);
  watch.observe('10.0.0.5', true);
  expect(watch.active()).toBe(false);
  expect(watch.notes()).toEqual([]);
  watch.observe('10.0.0.5', true);
  for (let i = 0; i < 20; i += 1) watch.observe('10.0.0.5', true);
  expect(watch.active()).toBe(true);
  expect(watch.notes()).toEqual([PROXY_WATCH_WARNING]);
  expect(said).toEqual([PROXY_WATCH_WARNING]);
});

test('requests with no X-Forwarded-For, or from more than one address, are not a misconfigured proxy', () => {
  const direct = new ProxyWatch({ minRequests: 2 });
  for (let i = 0; i < 50; i += 1) direct.observe('10.0.0.5', false);
  expect(direct.active()).toBe(false);

  const many = new ProxyWatch({ minRequests: 2 });
  many.observe('10.0.0.5', true);
  many.observe('10.0.0.6', true);
  for (let i = 0; i < 50; i += 1) many.observe('10.0.0.5', true);
  expect(many.active()).toBe(false);

  // A connection with no known address is not evidence of anything.
  const unknown = new ProxyWatch({ minRequests: 2 });
  for (let i = 0; i < 50; i += 1) unknown.observe('', true);
  expect(unknown.active()).toBe(false);
});

test('a second address clears the note, and the warning is still said only once', () => {
  const said: string[] = [];
  const watch = new ProxyWatch({ minRequests: 2, warn: (line) => said.push(line) });
  for (let i = 0; i < 5; i += 1) watch.observe('10.0.0.5', true);
  expect(watch.active()).toBe(true);
  watch.observe('10.0.0.9', true);
  expect(watch.active()).toBe(false);
  for (let i = 0; i < 5; i += 1) watch.observe('10.0.0.5', true);
  expect(said).toHaveLength(1);
});

test('the warning says what to do and holds no address, secret or person', () => {
  expect(PROXY_WATCH_WARNING).toContain('signup.trustedProxyHops');
  expect(PROXY_WATCH_WARNING).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
});

const through = (h: ReturnType<typeof harness>, address: string, forwarded: boolean) =>
  h.app.request(
    '/signup-api/info',
    { headers: { host: 'join.rf.example', ...(forwarded ? { 'x-forwarded-for': '203.0.113.7' } : {}) } },
    { incoming: { socket: { remoteAddress: address } } },
  );

test('the sign-up app tells the watch about each request when trustedProxyHops is 0', async () => {
  const said: string[] = [];
  const watch = new ProxyWatch({ minRequests: 4, warn: (line) => said.push(line) });
  const h = harness({}, { proxyWatch: watch });
  for (let i = 0; i < 4; i += 1) await through(h, '10.1.1.1', true);
  expect(watch.active()).toBe(true);
  expect(said).toHaveLength(1);
  // The request is answered as usual.
  expect((await through(h, '10.1.1.1', true)).status).toBe(200);
  await ask(h, 'GET', '/signup-api/me', { who: as('ada@acme.example') });
});

test('with trustedProxyHops set the watch is not told: the operator already knows of the proxy', async () => {
  const watch = new ProxyWatch({ minRequests: 1 });
  const h = harness({}, { proxyWatch: watch, trustedProxyHops: 1 });
  for (let i = 0; i < 5; i += 1) await through(h, '10.1.1.1', true);
  expect(watch.active()).toBe(false);
});
