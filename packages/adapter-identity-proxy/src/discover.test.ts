import { expect, test } from 'vitest';
import { cloudflareAccess, DiscoveryRefused, discoverIssuer, isInternalAddress } from './discover.js';

const PUBLIC = async () => ['93.184.216.34'];
const answer = (body: unknown, status = 200) =>
  (async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as typeof fetch;
const doc = (extra: object = {}) => ({
  issuer: 'https://id.example.com',
  jwks_uri: 'https://id.example.com/keys',
  id_token_signing_alg_values_supported: ['RS256', 'HS256', 'none'],
  ...extra,
});

test('a Cloudflare team gives its issuer, keys address and header with nothing fetched', () => {
  const found = cloudflareAccess('Acme.cloudflareaccess.com/');
  expect(found.issuer).toBe('https://acme.cloudflareaccess.com');
  expect(found.jwksUrl).toBe('https://acme.cloudflareaccess.com/cdn-cgi/access/certs');
  expect(found.header).toBe('cf-access-jwt-assertion');
  expect(() => cloudflareAccess('bad name/../x')).toThrow(DiscoveryRefused);
});

test('an issuer is read from its own description, keeping only algorithms that can be allowed', async () => {
  const found = await discoverIssuer('https://id.example.com/', { fetch: answer(doc()), resolve: PUBLIC });
  expect(found).toMatchObject({
    issuer: 'https://id.example.com',
    jwksUrl: 'https://id.example.com/keys',
    algorithms: ['RS256'],
  });
});

test.each([
  ['http://id.example.com', 'plain https'],
  ['https://127.0.0.1', 'public name'],
  ['https://localhost', 'public name'],
  ['https://intranet', 'public name'],
  ['https://x.internal', 'public name'],
  ['https://id.example.com:8443', 'plain https'],
  ['https://u:p@id.example.com', 'plain https'],
  ['nonsense', 'https address'],
])('%s is refused before anything is asked', async (asked, why) => {
  let called = false;
  const spy = (async () => {
    called = true;
    return new Response('{}');
  }) as typeof fetch;
  await expect(discoverIssuer(asked, { fetch: spy, resolve: PUBLIC })).rejects.toThrow(why);
  expect(called).toBe(false);
});

test('a name that resolves inside a network is not asked', async () => {
  let called = false;
  const spy = (async () => {
    called = true;
    return new Response('{}');
  }) as typeof fetch;
  await expect(
    discoverIssuer('https://id.example.com', {
      fetch: spy,
      resolve: async () => ['93.184.216.34', '10.0.0.5'],
    }),
  ).rejects.toThrow('inside a network');
  expect(called).toBe(false);
});

test('a description naming another issuer, a non-https keys address, or too much is refused', async () => {
  const ask = (body: unknown) =>
    discoverIssuer('https://id.example.com', { fetch: answer(body), resolve: PUBLIC });
  await expect(ask(doc({ issuer: 'https://evil.example.com' }))).rejects.toThrow('another issuer');
  await expect(ask(doc({ jwks_uri: 'http://id.example.com/keys' }))).rejects.toThrow('plain https');
  await expect(ask('x'.repeat(70_000))).rejects.toThrow('too much');
  await expect(ask('not json')).rejects.toThrow('usable');
  await expect(
    discoverIssuer('https://id.example.com', { fetch: answer({}, 404), resolve: PUBLIC }),
  ).rejects.toThrow('404');
});

test('addresses that are not public are recognised', () => {
  for (const a of [
    '10.1.2.3',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.1',
    '::1',
    'fd00::1',
    '::ffff:10.0.0.1',
  ])
    expect(isInternalAddress(a), a).toBe(true);
  expect(isInternalAddress('93.184.216.34')).toBe(false);
});
