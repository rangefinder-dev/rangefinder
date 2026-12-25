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

test.each([
  // The same loopback and private addresses, written the other ways IPv6 allows.
  '0:0:0:0:0:0:0:1',
  '0000:0000:0000:0000:0000:0000:0000:0001',
  '::ffff:7f00:1',
  '::ffff:a00:1',
  '::ffff:a9fe:a9fe',
  '0:0:0:0:0:ffff:7f00:1',
  '::127.0.0.1',
  '::10.0.0.1',
  '64:ff9b::7f00:1',
  '64:ff9b::a00:1',
  '2002:7f00:1::',
  '2002:a00:1::1',
  'fec0::1',
  'fe80::1%eth0',
  'FD00::1',
  // IPv4 ranges that are never public.
  '192.0.0.1',
  '198.18.0.1',
  '198.19.255.255',
  '192.0.2.1',
  '198.51.100.1',
  '203.0.113.1',
  '255.255.255.255',
  '0.0.0.0',
  '100.64.0.1',
])('%s is recognised as not public', (address) => {
  expect(isInternalAddress(address)).toBe(true);
});

test.each([
  '93.184.216.34',
  '8.8.8.8',
  '2606:2800:220:1:248:1893:25c8:1946',
  '::ffff:5db8:d822',
  '2002:5db8:d822::1',
])('%s is a public address', (address) => {
  expect(isInternalAddress(address)).toBe(false);
});

test('something that is not an address at all is not called public', () => {
  expect(isInternalAddress('')).toBe(true);
  expect(isInternalAddress('not an address')).toBe(true);
});

test.each([
  // Ways of writing an address that the URL parser turns into one.
  'https://2130706433',
  'https://0x7f000001',
  'https://0x7f.1',
  'https://017700000001',
  'https://127.1',
  'https://127。0。0。1',
  'https://[::1]',
  'https://[::ffff:7f00:1]',
  'https://[0:0:0:0:0:0:0:1]',
  // A name that is the machine itself, written so the usual suffix test misses it.
  'https://localhost.',
  'https://LOCALHOST.',
  'https://x.internal.',
  'https://x.local.',
  'https://x.localhost.',
  'https://id.example.com.',
  'https://a.localhost',
])('%s is refused before anything is asked or resolved', async (asked) => {
  let resolved = false;
  let called = false;
  await expect(
    discoverIssuer(asked, {
      resolve: async () => {
        resolved = true;
        return ['93.184.216.34'];
      },
      fetch: (async () => {
        called = true;
        return new Response('{}');
      }) as typeof fetch,
    }),
  ).rejects.toThrow(DiscoveryRefused);
  expect(resolved).toBe(false);
  expect(called).toBe(false);
});

test('a name with non-ASCII letters is asked for by its punycode name', async () => {
  const asked: string[] = [];
  const fetchSpy = (async (url: string | URL | Request) => {
    asked.push(String(url));
    return new Response(
      JSON.stringify({
        issuer: 'https://xn--bcher-kva.example',
        jwks_uri: 'https://xn--bcher-kva.example/k',
      }),
    );
  }) as typeof fetch;
  const found = await discoverIssuer('https://bücher.example', { fetch: fetchSpy, resolve: PUBLIC });
  expect(asked).toEqual(['https://xn--bcher-kva.example/.well-known/openid-configuration']);
  expect(found.issuer).toBe('https://xn--bcher-kva.example');
});

test('every address a name resolves to is checked, in whatever form the resolver gives it', async () => {
  for (const address of ['::ffff:7f00:1', '0:0:0:0:0:0:0:1', '64:ff9b::a00:1']) {
    let called = false;
    await expect(
      discoverIssuer('https://id.example.com', {
        resolve: async () => ['93.184.216.34', address],
        fetch: (async () => {
          called = true;
          return new Response('{}');
        }) as typeof fetch,
      }),
    ).rejects.toThrow('inside a network');
    expect(called).toBe(false);
  }
});

test('a redirect is never followed, and an answer that came by one is refused', async () => {
  let seen: RequestInit | undefined;
  const spy = (async (_url: string | URL | Request, init?: RequestInit) => {
    seen = init;
    return new Response('{}', { status: 302, headers: { location: 'http://169.254.169.254/' } });
  }) as typeof fetch;
  await expect(discoverIssuer('https://id.example.com', { fetch: spy, resolve: PUBLIC })).rejects.toThrow(
    DiscoveryRefused,
  );
  expect(seen?.redirect).toBe('error');
  // A fetch that followed one anyway: the answer says so, and is not read.
  const followed = (async () => {
    const response = new Response(JSON.stringify(doc()), { status: 200 });
    Object.defineProperty(response, 'redirected', { value: true });
    return response;
  }) as typeof fetch;
  await expect(
    discoverIssuer('https://id.example.com', { fetch: followed, resolve: PUBLIC }),
  ).rejects.toThrow('redirect');
});

test('the size cap is held while the answer streams in, not after all of it is in memory', async () => {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(16_384).fill(97));
      if (pulled > 10_000) controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const endless = (async () => new Response(body, { status: 200 })) as typeof fetch;
  await expect(discoverIssuer('https://id.example.com', { fetch: endless, resolve: PUBLIC })).rejects.toThrow(
    'too much',
  );
  expect(pulled).toBeLessThan(10);
  expect(cancelled).toBe(true);
});

test('a declared length over the cap is refused without reading the body', async () => {
  let read = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull() {
        read = true;
      },
    },
    { highWaterMark: 0 },
  );
  const big = (async () =>
    new Response(body, { status: 200, headers: { 'content-length': '900000' } })) as typeof fetch;
  await expect(discoverIssuer('https://id.example.com', { fetch: big, resolve: PUBLIC })).rejects.toThrow(
    'too much',
  );
  expect(read).toBe(false);
});

test('the cap counts bytes, not characters', async () => {
  // 40,000 three-byte characters are 120,000 bytes but under 65,536 characters.
  const wide = JSON.stringify({
    issuer: 'https://id.example.com',
    jwks_uri: 'https://id.example.com/k',
    pad: '€'.repeat(40_000),
  });
  await expect(
    discoverIssuer('https://id.example.com', { fetch: answer(wide), resolve: PUBLIC }),
  ).rejects.toThrow('too much');
});

test('a body that is not valid text is refused, not read as something else', async () => {
  const bad = (async () =>
    new Response(new Uint8Array([0xff, 0xfe, 0x7b, 0x7d]), { status: 200 })) as typeof fetch;
  await expect(discoverIssuer('https://id.example.com', { fetch: bad, resolve: PUBLIC })).rejects.toThrow(
    'usable',
  );
});

test('what the provider sends back is never repeated in a refusal', async () => {
  const hostile = doc({
    issuer: 'https://evil.example/MARKER-hostile-words',
    jwks_uri: 'ftp://MARKER-hostile-words',
  });
  const error = await discoverIssuer('https://id.example.com', {
    fetch: answer(hostile),
    resolve: PUBLIC,
  }).catch((one) => one);
  expect(String(error.message)).not.toContain('MARKER');
});

test('a fetch that fails is refused in fixed words that leave out its own', async () => {
  const failing = (async () => {
    throw new Error('connect ECONNREFUSED 10.0.0.5:443 MARKER-cause');
  }) as typeof fetch;
  const error = await discoverIssuer('https://id.example.com', { fetch: failing, resolve: PUBLIC }).catch(
    (one) => one,
  );
  expect(error).toBeInstanceOf(DiscoveryRefused);
  expect(String(error.message)).not.toContain('MARKER');
  expect(String(error.message)).not.toContain('10.0.0.5');
});

test.each([
  'https://127.0.0.1/keys',
  'https://10.1.2.3/keys',
  'https://[::1]/keys',
  'https://[::ffff:127.0.0.1]/keys',
  'https://0x7f.1/keys',
  'https://2130706433/keys',
  'https://localhost/keys',
  'https://LOCALHOST/keys',
  'https://keys.localhost/keys',
  'https://vault/keys',
  'https://idp.internal/keys',
  'https://idp.local/keys',
  'https://id.example.com./keys',
])('a keys address of %s is refused, and the refusal says why', async (keysAddress) => {
  const refusal = await discoverIssuer('https://id.example.com', {
    fetch: answer(doc({ jwks_uri: keysAddress })),
    resolve: PUBLIC,
  }).then(
    () => null,
    (error: unknown) => error,
  );
  expect(refusal).toBeInstanceOf(DiscoveryRefused);
  expect((refusal as Error).message).toContain('keys address that is not a public name');
  // What the provider sent is not echoed back.
  expect((refusal as Error).message).not.toContain(keysAddress);
});

test('a keys address on another public host is still offered', async () => {
  const found = await discoverIssuer('https://id.example.com', {
    fetch: answer(doc({ jwks_uri: 'https://keys.cdn.example.net/jwks' })),
    resolve: PUBLIC,
  });
  expect(found.jwksUrl).toBe('https://keys.cdn.example.net/jwks');
});
