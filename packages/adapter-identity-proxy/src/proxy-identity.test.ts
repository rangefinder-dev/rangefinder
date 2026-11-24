import { exportJWK, exportSPKI, generateKeyPair, type JWK, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { TrustedProxyIdentityConfigSchema } from './config.js';
import { KEY_REFETCH_INTERVAL_MS, MAX_JWKS_BYTES, MAX_JWKS_KEYS, STALE_KEYS_GRACE_MS } from './key-set.js';
import { LOG_PREFIX, MAX_TOKEN_LENGTH, TrustedProxyIdentity } from './proxy-identity.js';

const HEADER = 'x-proxy-assertion';
const ISSUER = 'https://proxy.example';
const AUDIENCE = 'rangefinder-prod';
const JWKS_URL = 'https://proxy.example/keys';
/** A fixed "now", in milliseconds, on a whole second. */
const T0 = 1_800_000_000_000;
const NOW_S = T0 / 1000;

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
interface Signer {
  alg: string;
  kid: string;
  pair: KeyPair;
  jwk: JWK;
}

async function signer(alg: 'ES256' | 'RS256', kid: string): Promise<Signer> {
  const pair = await generateKeyPair(alg, { extractable: true });
  const jwk = { ...(await exportJWK(pair.publicKey)), kid, alg, use: 'sig' };
  return { alg, kid, pair, jwk };
}

let es: Signer;
let rs: Signer;
let other: Signer;
let rotated: Signer;

beforeAll(async () => {
  [es, rs, other, rotated] = await Promise.all([
    signer('ES256', 'es-1'),
    signer('RS256', 'rs-1'),
    signer('ES256', 'es-1'), // same key id as `es`, different key
    signer('ES256', 'es-2'),
  ]);
});

const CLAIMS = { sub: 'user-17', email: 'ada@example.com', name: 'Ada Lovelace' };

interface TokenOptions {
  claims?: Record<string, unknown>;
  iss?: string | null;
  aud?: string | string[] | null;
  exp?: number | null;
  nbf?: number;
  iat?: number;
  kid?: string | null;
}

function token(by: Signer, options: TokenOptions = {}): Promise<string> {
  const jwt = new SignJWT({ ...CLAIMS, ...options.claims });
  const kid = options.kid === undefined ? by.kid : options.kid;
  jwt.setProtectedHeader(kid === null ? { alg: by.alg } : { alg: by.alg, kid });
  if (options.iss !== null) jwt.setIssuer(options.iss ?? ISSUER);
  if (options.aud !== null) jwt.setAudience(options.aud ?? AUDIENCE);
  if (options.exp !== null) jwt.setExpirationTime(options.exp ?? NOW_S + 300);
  if (options.nbf !== undefined) jwt.setNotBefore(options.nbf);
  jwt.setIssuedAt(options.iat ?? NOW_S - 10);
  return jwt.sign(by.pair.privateKey);
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A key server whose answer and health can be changed between requests. */
class KeyServer {
  calls = 0;
  down = false;
  respond: (init?: RequestInit) => Response | Promise<Response>;
  lastInit: RequestInit | undefined;
  lastUrl = '';

  constructor(keys: JWK[]) {
    this.respond = () => Response.json({ keys });
  }
  serve(keys: JWK[]) {
    this.respond = () => Response.json({ keys });
  }
  fetch: typeof fetch = async (input, init) => {
    this.calls += 1;
    this.lastUrl = String(input);
    this.lastInit = init;
    if (this.down) throw new TypeError('fetch failed: connect ECONNREFUSED secret-internal-host');
    return this.respond(init);
  };
}

function setUp(configExtra: Record<string, unknown> = {}, keys: JWK[] = [es.jwk, rs.jwk]) {
  const server = new KeyServer(keys);
  const logged: string[] = [];
  const clock = { now: T0 };
  const identity = new TrustedProxyIdentity(
    TrustedProxyIdentityConfigSchema.parse({
      kind: 'trusted-proxy',
      header: HEADER,
      jwksUrl: JWKS_URL,
      issuer: ISSUER,
      audience: AUDIENCE,
      ...configExtra,
    }),
    { fetch: server.fetch, logger: { warn: (message) => logged.push(message) }, now: () => clock.now },
  );
  const identify = (value: string | undefined, extra: Record<string, string> = {}) =>
    identity.identify({ headers: { ...extra, [HEADER]: value }, remoteAddress: '10.0.0.1' });
  /** The reasons logged, without the fixed prefix. */
  const reasons = () => logged.map((message) => message.slice(LOG_PREFIX.length));
  return { identity, identify, server, logged, reasons, clock };
}

describe('TrustedProxyIdentity: a valid assertion', () => {
  it('gives the mapped user, for ES256 and for RS256', async () => {
    const { identify, logged } = setUp();
    const expected = { id: 'user-17', email: 'ada@example.com', name: 'Ada Lovelace' };
    expect(await identify(await token(es))).toEqual(expected);
    expect(await identify(await token(rs))).toEqual(expected);
    expect(logged).toEqual([]);
  });

  it('maps the configured claims', async () => {
    const { identify } = setUp({ claims: { id: 'user_id', email: 'mail', name: 'display' } });
    const jwt = await token(es, { claims: { user_id: 'u-9', mail: 'grace@example.com', display: 'Grace' } });
    expect(await identify(jwt)).toEqual({ id: 'u-9', email: 'grace@example.com', name: 'Grace' });
  });

  it('falls back to the email when the name is missing, blank, not text or absurd', async () => {
    const { identify } = setUp();
    for (const name of [undefined, '', '   ', 42, 'x'.repeat(5000), 'Ada\u0000Lovelace']) {
      const user = await identify(await token(es, { claims: { name } }));
      expect(user).toEqual({ id: 'user-17', email: 'ada@example.com', name: 'ada@example.com' });
    }
  });

  it('accepts any one of several configured audiences', async () => {
    const { identify } = setUp({ audience: ['other', AUDIENCE] });
    expect(await identify(await token(es))).not.toBeNull();
    expect(await identify(await token(es, { aud: ['x', 'other'] }))).not.toBeNull();
  });

  it('asks the key server carefully', async () => {
    const { identify, server } = setUp();
    await identify(await token(es));
    expect(server.lastUrl).toBe(JWKS_URL);
    expect(server.lastInit?.redirect).toBe('error');
    expect(server.lastInit?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('TrustedProxyIdentity: fails closed', () => {
  it('missing header, even beside unsigned identity headers', async () => {
    const { identify, reasons, server } = setUp();
    const unsigned = { 'x-forwarded-email': 'ada@example.com', 'x-forwarded-user': 'ada' };
    expect(await identify(undefined, unsigned)).toBeNull();
    expect(await identify('', unsigned)).toBeNull();
    expect(reasons()).toEqual(['assertion header missing', 'assertion header missing']);
    expect(server.calls).toBe(0);
  });

  it.each([
    'not-a-token',
    'a.b',
    'a.b.c.d',
    '....',
    'Bearer aaa.bbb.ccc',
    'aaa.bbb.ccc ',
    '!!!.???.***',
    'bm90anNvbg.bm90anNvbg.c2ln',
    `${b64(['ES256'])}.${b64({})}.c2ln`,
  ])('malformed token %s', async (value) => {
    const { identify, reasons, server } = setUp();
    expect(await identify(value)).toBeNull();
    expect(reasons()).toEqual(['malformed token']);
    expect(server.calls).toBe(0);
  });

  it('bad signature: a tampered payload, and another key under the same key id', async () => {
    const { identify, reasons } = setUp();
    const [head, , signature] = (await token(es)).split('.');
    const payload = b64({
      ...CLAIMS,
      email: 'root@example.com',
      iss: ISSUER,
      aud: AUDIENCE,
      exp: NOW_S + 300,
    });
    expect(await identify(`${head}.${payload}.${signature}`)).toBeNull();
    expect(await identify(await token(other))).toBeNull();
    expect(reasons()).toEqual(['bad signature', 'bad signature']);
  });

  it('wrong or missing issuer', async () => {
    const { identify, reasons } = setUp();
    expect(await identify(await token(es, { iss: 'https://evil.example' }))).toBeNull();
    expect(await identify(await token(es, { iss: null }))).toBeNull();
    expect(reasons()).toEqual(['issuer mismatch', 'issuer mismatch']);
  });

  it('wrong or missing audience', async () => {
    const { identify, reasons } = setUp();
    expect(await identify(await token(es, { aud: 'another-app' }))).toBeNull();
    expect(await identify(await token(es, { aud: ['a', 'b'] }))).toBeNull();
    expect(await identify(await token(es, { aud: null }))).toBeNull();
    expect(reasons()).toEqual(['audience mismatch', 'audience mismatch', 'audience mismatch']);
  });

  it('expiry, exactly at the tolerance boundary', async () => {
    const { identify, reasons } = setUp(); // tolerance 30 seconds
    expect(await identify(await token(es, { exp: NOW_S - 29 }))).not.toBeNull();
    expect(await identify(await token(es, { exp: NOW_S - 30 }))).toBeNull();
    expect(await identify(await token(es, { exp: NOW_S - 3600 }))).toBeNull();
    expect(reasons()).toEqual(['token expired', 'token expired']);
  });

  it('no tolerance when it is set to nought', async () => {
    const { identify } = setUp({ clockToleranceSeconds: 0 });
    expect(await identify(await token(es, { exp: NOW_S + 1 }))).not.toBeNull();
    expect(await identify(await token(es, { exp: NOW_S }))).toBeNull();
  });

  it('a token with no expiry', async () => {
    const { identify, reasons } = setUp();
    expect(await identify(await token(es, { exp: null }))).toBeNull();
    expect(reasons()).toEqual(['token has no expiry']);
  });

  it('not yet valid, by nbf or by iat, beyond the tolerance', async () => {
    const { identify, reasons } = setUp();
    expect(await identify(await token(es, { nbf: NOW_S + 30 }))).not.toBeNull();
    expect(await identify(await token(es, { nbf: NOW_S + 31 }))).toBeNull();
    expect(await identify(await token(es, { iat: NOW_S + 30 }))).not.toBeNull();
    expect(await identify(await token(es, { iat: NOW_S + 31 }))).toBeNull();
    expect(reasons()).toEqual(['token not yet valid', 'token not yet valid']);
  });

  it('an algorithm that is allowable but not on this allow-list', async () => {
    const { identify, reasons, server } = setUp({ algorithms: ['ES256'] });
    expect(await identify(await token(rs))).toBeNull();
    expect(reasons()).toEqual(['unsupported algorithm']);
    expect(server.calls).toBe(0);
  });

  it('alg none, with and without a made-up signature', async () => {
    const { identify, reasons, server } = setUp();
    const payload = b64({ ...CLAIMS, iss: ISSUER, aud: AUDIENCE, exp: NOW_S + 300 });
    for (const alg of ['none', 'None', 'NONE']) {
      expect(await identify(`${b64({ alg, typ: 'JWT' })}.${payload}.`)).toBeNull();
      expect(await identify(`${b64({ alg, typ: 'JWT' })}.${payload}.c2ln`)).toBeNull();
    }
    expect(await identify(`${b64({ typ: 'JWT' })}.${payload}.c2ln`)).toBeNull();
    expect(new Set(reasons())).toEqual(new Set(['unsupported algorithm']));
    expect(server.calls).toBe(0);
  });

  it('HS256 signed with the public key as the secret (algorithm confusion)', async () => {
    const { identify, reasons } = setUp();
    const secrets = [
      new TextEncoder().encode(await exportSPKI(rs.pair.publicKey)),
      new TextEncoder().encode(JSON.stringify(rs.jwk)),
    ];
    for (const secret of secrets) {
      const forged = await new SignJWT(CLAIMS)
        .setProtectedHeader({ alg: 'HS256', kid: rs.kid })
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setExpirationTime(NOW_S + 300)
        .sign(secret);
      expect(await identify(forged)).toBeNull();
    }
    expect(reasons()).toEqual(['unsupported algorithm', 'unsupported algorithm']);
  });

  it('a shared-secret or private key published in the key set is never used', async () => {
    const secret = new TextEncoder().encode('0123456789abcdef0123456789abcdef');
    const oct = { kty: 'oct', kid: 'shared', k: Buffer.from(secret).toString('base64url') };
    const { identify, reasons } = setUp({}, [
      oct,
      { ...(await exportJWK(other.pair.privateKey)), kid: 'private' },
    ]);
    expect(await identify(await token(other, { kid: 'private' }))).toBeNull();
    expect(reasons()).toEqual(['key set has no usable keys', 'keys unavailable']);
  });

  it('a key the header carries itself is ignored', async () => {
    const { identify, reasons } = setUp();
    const forged = await new SignJWT(CLAIMS)
      .setProtectedHeader({ alg: 'ES256', kid: 'mine', jwk: await exportJWK(other.pair.publicKey) })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime(NOW_S + 300)
      .sign(other.pair.privateKey);
    expect(await identify(forged)).toBeNull();
    expect(reasons()).toEqual(['key not found']);
  });

  it('a token that names no key when several would fit', async () => {
    const { identify, reasons } = setUp({}, [es.jwk, rotated.jwk]);
    expect(await identify(await token(es, { kid: null }))).toBeNull();
    expect(reasons()).toEqual(['key not found']);
  });

  it('a repeated or comma-joined header value', async () => {
    const { identify, reasons } = setUp();
    const good = await token(es);
    const forged = await token(other, { claims: { email: 'root@example.com' } });
    for (const value of [`${good}, ${good}`, `${forged}, ${good}`, `${good}, ${forged}`, `${good},${good}`]) {
      expect(await identify(value)).toBeNull();
    }
    expect(new Set(reasons())).toEqual(new Set(['malformed token']));
  });

  it('an id or email that is missing, not text, or absurd', async () => {
    const { identify, reasons } = setUp();
    for (const sub of [null, '', 17, 'x'.repeat(257), ['a'], 'a\nb']) {
      expect(await identify(await token(es, { claims: { sub } }))).toBeNull();
    }
    for (const email of [
      null,
      '',
      17,
      'not-an-email',
      `${'x'.repeat(250)}@example.com`,
      ['ada@example.com'],
    ]) {
      expect(await identify(await token(es, { claims: { email } }))).toBeNull();
    }
    expect(reasons()).toEqual([
      ...Array(6).fill('id claim unusable'),
      ...Array(6).fill('email claim unusable'),
    ]);
  });

  it('a claim name that exists only on the prototype', async () => {
    const { identify, reasons } = setUp({ claims: { id: 'constructor' } });
    expect(await identify(await token(es))).toBeNull();
    expect(reasons()).toEqual(['id claim unusable']);
  });

  it('an email the provider says is unverified', async () => {
    const { identify, reasons } = setUp();
    expect(await identify(await token(es, { claims: { email_verified: false } }))).toBeNull();
    expect(await identify(await token(es, { claims: { email_verified: true } }))).not.toBeNull();
    expect(reasons()).toEqual(['email not verified']);
  });

  it('says the email is verified only when the provider says so outright; absent, the person still signs in', async () => {
    const { identify } = setUp();
    const plain = { id: 'user-17', email: 'ada@example.com', name: 'Ada Lovelace' };
    expect(await identify(await token(es, { claims: { email_verified: true } }))).toEqual({
      ...plain,
      emailVerified: true,
    });
    const absent = await identify(await token(es));
    expect(absent).toEqual(plain);
    expect(absent).not.toHaveProperty('emailVerified');
    for (const said of ['true', 1, 'yes', null, {}]) {
      const user = await identify(await token(es, { claims: { email_verified: said } }));
      expect(user).toEqual(plain);
      expect(user).not.toHaveProperty('emailVerified');
    }
  });

  it('an email outside the allowed domains', async () => {
    const { identify, reasons } = setUp({ allowedEmailDomains: ['example.com'] });
    expect(await identify(await token(es))).not.toBeNull();
    expect(await identify(await token(es, { claims: { email: 'Ada@EXAMPLE.com' } }))).not.toBeNull();
    for (const email of [
      'ada@evil.example',
      'ada@sub.example.com',
      'ada@example.com.evil.example',
      'ada@notexample.com',
      'example.com@evil.example',
    ]) {
      expect(await identify(await token(es, { claims: { email } }))).toBeNull();
    }
    expect(reasons()).toEqual(Array(5).fill('email domain not allowed'));
  });

  it('never logs the token, a claim, or the cause of a fetch failure', async () => {
    const { identify, logged, server } = setUp();
    server.down = true;
    const jwt = await token(es, { iss: 'https://evil.example' });
    await identify(jwt);
    server.down = false;
    await identify(jwt);
    await identify(`${jwt}x`);
    const all = logged.join('\n');
    expect(logged.length).toBeGreaterThan(0);
    for (const part of [...jwt.split('.'), 'evil.example', 'ada@example.com', 'secret-internal-host']) {
      expect(all).not.toContain(part);
    }
    for (const message of logged) expect(message.length).toBeLessThan(80);
  });

  it('does not throw when the logger does', async () => {
    const server = new KeyServer([es.jwk]);
    const identity = new TrustedProxyIdentity(
      TrustedProxyIdentityConfigSchema.parse({
        kind: 'trusted-proxy',
        header: HEADER,
        jwksUrl: JWKS_URL,
        issuer: ISSUER,
        audience: AUDIENCE,
      }),
      {
        fetch: server.fetch,
        logger: {
          warn: () => {
            throw new Error('disk full');
          },
        },
      },
    );
    expect(await identity.identify({ headers: {}, remoteAddress: '' })).toBeNull();
  });
});

describe('TrustedProxyIdentity: keys', () => {
  it('fetches the key set once and caches it across many requests', async () => {
    const { identify, server } = setUp();
    const jwt = await token(es);
    const users = await Promise.all(Array.from({ length: 50 }, () => identify(jwt)));
    for (let i = 0; i < 50; i += 1) users.push(await identify(jwt));
    expect(users.every((user) => user?.id === 'user-17')).toBe(true);
    expect(server.calls).toBe(1);
  });

  it('fetches again once the cache time has passed', async () => {
    const { identify, server, clock } = setUp({ jwksCacheSeconds: 60 });
    const jwt = await token(es, { exp: NOW_S + 3600 });
    await identify(jwt);
    clock.now += 59_000;
    await identify(jwt);
    expect(server.calls).toBe(1);
    clock.now += 1000;
    expect(await identify(jwt)).not.toBeNull();
    expect(server.calls).toBe(2);
  });

  it('key rotation: an unknown key id triggers one refetch, then succeeds', async () => {
    const { identify, server, clock, logged } = setUp({}, [es.jwk]);
    expect(await identify(await token(es))).not.toBeNull();
    server.serve([es.jwk, rotated.jwk]);
    clock.now += KEY_REFETCH_INTERVAL_MS;
    expect(await identify(await token(rotated))).toMatchObject({ id: 'user-17' });
    expect(server.calls).toBe(2);
    expect(await identify(await token(rotated))).not.toBeNull();
    expect(server.calls).toBe(2);
    expect(logged).toEqual([]);
  });

  it('a flood of unknown key ids triggers at most one refetch per interval', async () => {
    const { identify, server, clock, reasons } = setUp({}, [es.jwk]);
    const forged = await Promise.all(
      Array.from({ length: 40 }, (_, i) => token(other, { kid: `made-up-${i}` })),
    );
    // The first request fetches the keys; that is the one call the interval allows.
    expect(await Promise.all(forged.map((jwt) => identify(jwt)))).toEqual(Array(40).fill(null));
    expect(server.calls).toBe(1);
    clock.now += KEY_REFETCH_INTERVAL_MS - 1;
    for (const jwt of forged) await identify(jwt);
    expect(server.calls).toBe(1);

    clock.now += 1;
    await Promise.all(forged.map((jwt) => identify(jwt)));
    for (const jwt of forged) await identify(jwt);
    expect(server.calls).toBe(2);

    clock.now += KEY_REFETCH_INTERVAL_MS;
    for (const jwt of forged) await identify(jwt);
    expect(server.calls).toBe(3);
    expect(new Set(reasons())).toEqual(new Set(['key not found']));
    // And real people are still signed in throughout.
    expect(await identify(await token(es))).not.toBeNull();
  });

  it('key server down with a warm cache still verifies, for a bounded time', async () => {
    const { identify, server, clock, reasons } = setUp({ jwksCacheSeconds: 600 });
    const jwt = () =>
      token(es, { exp: Math.floor(clock.now / 1000) + 60, iat: Math.floor(clock.now / 1000) });
    expect(await identify(await jwt())).not.toBeNull();
    server.down = true;
    clock.now += 601_000;
    expect(await identify(await jwt())).not.toBeNull();
    expect(reasons()).toEqual(['key server unavailable']);
    // The failed refresh is not retried on every request either.
    const calls = server.calls;
    for (let i = 0; i < 20; i += 1) expect(await identify(await jwt())).not.toBeNull();
    expect(server.calls).toBe(calls);

    clock.now = T0 + 600_000 + STALE_KEYS_GRACE_MS;
    expect(await identify(await jwt())).toBeNull();
    expect(reasons().at(-1)).toBe('keys unavailable');

    server.down = false;
    clock.now += KEY_REFETCH_INTERVAL_MS;
    expect(await identify(await jwt())).not.toBeNull();
  });

  it('a bad answer from the key server does not wipe out good keys', async () => {
    const { identify, server, clock, reasons } = setUp({ jwksCacheSeconds: 60 });
    const jwt = await token(es, { exp: NOW_S + 3600 });
    await identify(jwt);
    server.respond = () => Response.json({ keys: [] });
    clock.now += 61_000;
    expect(await identify(jwt)).not.toBeNull();
    expect(reasons()).toEqual(['key set has no usable keys']);
  });

  it('key server down with a cold cache gives nobody, without throwing, and does not hammer', async () => {
    const { identify, server, reasons, clock } = setUp();
    server.down = true;
    const jwt = await token(es);
    expect(await identify(jwt)).toBeNull();
    expect(reasons()).toEqual(['key server unavailable', 'keys unavailable']);
    for (let i = 0; i < 20; i += 1) expect(await identify(jwt)).toBeNull();
    expect(server.calls).toBe(1);
    server.down = false;
    clock.now += KEY_REFETCH_INTERVAL_MS;
    expect(await identify(jwt)).not.toBeNull();
  });

  it.each([
    [
      'an error status',
      () => new Response('{"keys":[]}', { status: 500 }),
      'key server answered with an error',
    ],
    [
      'a redirect followed anyway',
      () => new Response('', { status: 302 }),
      'key server answered with an error',
    ],
    ['not JSON', () => new Response('<html>sign in</html>'), 'key set malformed'],
    ['the wrong shape', () => Response.json({ keys: 'yes' }), 'key set malformed'],
    ['a list', () => Response.json([1, 2, 3]), 'key set malformed'],
    [
      'keys that are not keys',
      () => Response.json({ keys: [1, null, 'x', {}] }),
      'key set has no usable keys',
    ],
    [
      'too many keys',
      () => Response.json({ keys: Array.from({ length: MAX_JWKS_KEYS + 1 }, () => ({ kty: 'EC' })) }),
      'key set too large',
    ],
  ] as const)('a key server that answers with %s', async (_name, respond, reason) => {
    const { identify, server, reasons } = setUp();
    server.respond = respond;
    expect(await identify(await token(es))).toBeNull();
    expect(reasons()).toEqual([reason, 'keys unavailable']);
  });

  it('a timeout or hang at the key server gives nobody', async () => {
    const { identify, server, reasons } = setUp({ timeoutMs: 20 });
    server.respond = (init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    expect(await identify(await token(es))).toBeNull();
    expect(reasons()).toEqual(['key server unavailable', 'keys unavailable']);
  });
});

describe('TrustedProxyIdentity: bounded', () => {
  it('rejects an oversized token before decoding it or fetching keys', async () => {
    const { identify, server, reasons } = setUp();
    const [head, payload] = (await token(es)).split('.');
    const started = performance.now();
    expect(await identify(`${head}.${payload}.${'A'.repeat(MAX_TOKEN_LENGTH)}`)).toBeNull();
    expect(await identify('A'.repeat(20_000_000))).toBeNull();
    expect(performance.now() - started).toBeLessThan(500);
    expect(reasons()).toEqual(['token too long', 'token too long']);
    expect(server.calls).toBe(0);
  });

  it('rejects an oversized key set by its declared length without reading it', async () => {
    const { identify, server, reasons } = setUp();
    let pulled = 0;
    server.respond = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulled += 1;
            controller.enqueue(new Uint8Array(1024));
          },
        }),
        { headers: { 'content-length': String(MAX_JWKS_BYTES + 1) } },
      );
    expect(await identify(await token(es))).toBeNull();
    expect(reasons()).toEqual(['key set too large', 'keys unavailable']);
    expect(pulled).toBeLessThan(5);
  });

  it('stops reading an endless key set that declares no length', async () => {
    const { identify, server, reasons } = setUp();
    let pulled = 0;
    let cancelled = false;
    server.respond = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulled += 1;
            controller.enqueue(new Uint8Array(16 * 1024).fill(32));
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
    expect(await identify(await token(es))).toBeNull();
    expect(reasons()).toEqual(['key set too large', 'keys unavailable']);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(MAX_JWKS_BYTES / (16 * 1024) + 5);
  });
});
