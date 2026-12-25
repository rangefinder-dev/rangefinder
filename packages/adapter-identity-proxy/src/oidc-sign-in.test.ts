import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, test } from 'vitest';
import { OidcIdentityConfigSchema } from './oidc-config.js';
import { OidcConfigError, OidcSignIn, safeReturnTo } from './oidc-sign-in.js';

const ISSUER = 'https://idp.example';
const REDIRECT = 'https://rf.example/auth/callback';
const NOW = 1_800_000_000_000;
const SECRET = 'a-very-long-random-session-secret-0123456789';
const CLIENT_SECRET = 'client-secret-xyz';

const signing = await generateKeyPair('ES256', { extractable: true });
const stranger = await generateKeyPair('ES256', { extractable: true });
const publicJwk = { ...(await exportJWK(signing.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };

type IdTokenMaker = (nonce: string, over?: Record<string, unknown>, key?: CryptoKey) => Promise<string>;

const harnessMake: IdTokenMaker = async (nonce, over = {}, key = signing.privateKey) =>
  new SignJWT({ email: 'ann@example.com', email_verified: true, name: 'Ann', nonce, ...over })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setIssuer((over.iss as string | undefined) ?? ISSUER)
    .setAudience((over.aud as string | undefined) ?? 'rf-client')
    .setSubject('u-1')
    .setIssuedAt(Math.floor(NOW / 1000))
    .setExpirationTime(Math.floor(NOW / 1000) + 300)
    .sign(key);

const config = (extra: Record<string, unknown> = {}) =>
  OidcIdentityConfigSchema.parse({
    kind: 'oidc',
    issuer: ISSUER,
    clientId: 'rf-client',
    clientSecretEnv: 'RF_CLIENT_SECRET',
    sessionSecretEnv: 'RF_SESSION_SECRET',
    ...extra,
  });

interface Setup {
  discovery?: Record<string, unknown>;
  tokenStatus?: number;
  idToken?: (nonce: string, make: IdTokenMaker) => Promise<string>;
  extra?: Record<string, unknown>;
  redirectUri?: string;
  keepGroups?: ReadonlySet<string>;
  tenant?: string;
}

function harness(setup: Setup = {}) {
  let now = NOW;
  const calls: { url: string; body?: string }[] = [];
  const warned: string[] = [];
  let lastNonce = '';
  const discovery = {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    jwks_uri: `${ISSUER}/keys`,
    ...setup.discovery,
  };
  const idTokenFor = async (nonce: string, over: Record<string, unknown> = {}, key = signing.privateKey) =>
    new SignJWT({ email: 'ann@example.com', email_verified: true, name: 'Ann', nonce, ...over })
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setIssuer(ISSUER)
      .setAudience('rf-client')
      .setSubject('u-1')
      .setIssuedAt(Math.floor(NOW / 1000))
      .setExpirationTime(Math.floor(NOW / 1000) + 300)
      .sign(key);
  const fake = (async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      ...(typeof init?.body === 'string' || init?.body instanceof URLSearchParams
        ? { body: String(init.body) }
        : {}),
    });
    if (url.endsWith('/.well-known/openid-configuration')) return Response.json(discovery);
    if (url === `${ISSUER}/keys`) return Response.json({ keys: [publicJwk] });
    if (url === `${ISSUER}/token`) {
      if (setup.tokenStatus && setup.tokenStatus !== 200)
        return new Response('{}', { status: setup.tokenStatus });
      return Response.json({
        id_token: await (setup.idToken ? setup.idToken(lastNonce, idTokenFor) : idTokenFor(lastNonce)),
        access_token: 'ignored',
      });
    }
    return new Response('no', { status: 404 });
  }) as unknown as typeof fetch;
  const flow = new OidcSignIn(
    config(setup.extra),
    { clientSecret: CLIENT_SECRET, sessionSecret: SECRET, redirectUri: setup.redirectUri ?? REDIRECT },
    {
      fetch: fake,
      now: () => now,
      logger: { warn: (m) => warned.push(m) },
      ...(setup.keepGroups ? { keepGroups: setup.keepGroups } : {}),
      ...(setup.tenant ? { tenant: setup.tenant } : {}),
    },
  );
  /** Starts a sign-in the way a browser would, and returns what comes back from the provider. */
  async function start(returnTo?: string) {
    const step = await flow.begin(returnTo);
    const url = new URL(step.redirectTo);
    lastNonce = url.searchParams.get('nonce') ?? '';
    const cookie = (step.setCookies[0] ?? '').split(';')[0] ?? '';
    return { step, url, cookie, state: url.searchParams.get('state') ?? '' };
  }
  return {
    flow,
    calls,
    warned,
    start,
    idTokenFor,
    setNonce: (n: string) => {
      lastNonce = n;
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const sessionOf = (setCookies: string[]) =>
  (setCookies.find((c) => c.includes('rangefinder_session=')) ?? '').split(';')[0] ?? '';

describe('starting a sign-in', () => {
  test('sends the browser to the provider with state, nonce and a PKCE challenge, and keeps the secrets in a cookie', async () => {
    const h = harness();
    const { step, url } = await h.start('/slices/RAN-1');
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('rf-client');
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(step.redirectTo).not.toContain(CLIENT_SECRET);
    const cookie = step.setCookies[0] ?? '';
    expect(cookie).toMatch(/^__Host-rangefinder_login=/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Domain');
  });

  test('on a plain-http localhost callback the cookies are not Secure, and not __Host-', async () => {
    const h = harness({ redirectUri: 'http://localhost:4400/auth/callback' });
    const { step } = await h.start();
    expect(step.setCookies[0]).toMatch(/^rangefinder_login=/);
    expect(step.setCookies[0]).not.toContain('Secure');
  });

  test('return addresses are only paths on this site', () => {
    expect(safeReturnTo('/slices/RAN-1?x=1')).toBe('/slices/RAN-1?x=1');
    for (const bad of [
      '//evil.example',
      'https://evil.example',
      '/\\evil',
      '/a\nb',
      '/auth/login',
      '',
      undefined,
      `/${'a'.repeat(600)}`,
    ]) {
      expect(safeReturnTo(bad)).toBe('/');
    }
  });
});

describe('finishing a sign-in', () => {
  test('a good return signs the person in, and the session cookie then says who they are', async () => {
    const h = harness();
    const { cookie, state } = await h.start('/slices/RAN-1');
    const done = await h.flow.finish({ code: 'abc', state }, cookie);
    if ('failed' in done) throw new Error(done.failed);
    expect(done.redirectTo).toBe('/slices/RAN-1');
    const session = done.setCookies[0] ?? '';
    expect(session).toMatch(/^__Host-rangefinder_session=/);
    expect(session).toContain('HttpOnly');
    expect(session).toContain(`Max-Age=${8 * 3600}`);
    expect(
      done.setCookies.some((c) => c.startsWith('__Host-rangefinder_login=;') && c.includes('Max-Age=0')),
    ).toBe(true);
    const user = await h.flow.identify({ headers: { cookie: session.split(';')[0] }, remoteAddress: '' });
    expect(user).toMatchObject({ id: 'u-1', email: 'ann@example.com', name: 'Ann', emailVerified: true });
  });

  test('the code, the PKCE verifier and the client secret go to the token address, and only there', async () => {
    const h = harness();
    const { cookie, state, url } = await h.start();
    await h.flow.finish({ code: 'the-code', state }, cookie);
    const token = h.calls.find((c) => c.url === `${ISSUER}/token`);
    const form = new URLSearchParams(token?.body);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('the-code');
    expect(form.get('client_secret')).toBe(CLIENT_SECRET);
    expect(form.get('redirect_uri')).toBe(REDIRECT);
    const challenge = createHash('sha256')
      .update(form.get('code_verifier') ?? '')
      .digest('base64url');
    expect(challenge).toBe(url.searchParams.get('code_challenge'));
    expect(h.calls.filter((c) => c.body?.includes(CLIENT_SECRET))).toHaveLength(1);
  });

  const failing = async (
    h: ReturnType<typeof harness>,
    query: { code?: string; state?: string; error?: string },
    cookie?: string,
  ) => {
    const done = await h.flow.finish(query, cookie);
    expect('failed' in done).toBe(true);
    return done as { failed: string; setCookies: string[] };
  };

  test('no login cookie, a wrong state, or a stranger’s cookie means nobody is signed in', async () => {
    const h = harness();
    const { cookie, state } = await h.start();
    const wording = 'sign-in was not started here, took too long, or was used twice';
    expect((await failing(h, { code: 'c', state }, undefined)).failed).toBe(wording);
    expect((await failing(h, { code: 'c', state: 'other' }, cookie)).failed).toBe(wording);
    expect((await failing(h, { code: 'c' }, cookie)).failed).toBe(wording);
    const tampered = `${cookie.slice(0, -2)}xx`;
    expect((await failing(h, { code: 'c', state }, tampered)).failed).toBe(wording);
    expect(h.calls.some((c) => c.url.endsWith('/token'))).toBe(false);
  });

  test('a sign-in left for more than ten minutes is refused', async () => {
    const h = harness();
    const { cookie, state } = await h.start();
    h.advance(11 * 60_000);
    expect((await failing(h, { code: 'c', state }, cookie)).failed).toMatch(/took too long/);
  });

  test('a refusal at the provider is passed on, and the login cookie is cleared', async () => {
    const h = harness();
    const { cookie, state } = await h.start();
    const out = await failing(h, { error: 'access_denied', state }, cookie);
    expect(out.failed).toBe('the provider refused the sign-in');
    expect(out.setCookies[0]).toContain('Max-Age=0');
  });

  test('an id token for another nonce, audience, issuer or key is refused', async () => {
    const wrong = 'the provider sent something we would not accept';
    const variants: IdTokenMaker[] = [
      (_nonce, over, key) => harnessMake('other-nonce', over, key),
      (nonce, _over, key) => harnessMake(nonce, { aud: 'someone-else' }, key),
      (nonce, _over, key) => harnessMake(nonce, { iss: 'https://other' }, key),
      (nonce) => harnessMake(nonce, {}, stranger.privateKey),
    ];
    for (const variant of variants) {
      const h = harness({ idToken: (nonce) => variant(nonce) });
      const { cookie, state } = await h.start();
      expect((await failing(h, { code: 'c', state }, cookie)).failed).toBe(wrong);
    }
  });

  test('the same token with the right nonce, audience, issuer and key is let in', async () => {
    const h = harness({ idToken: (nonce) => harnessMake(nonce) });
    const { cookie, state } = await h.start();
    expect('failed' in (await h.flow.finish({ code: 'c', state }, cookie))).toBe(false);
  });

  test('an expired id token is refused', async () => {
    const h = harness({
      idToken: async () =>
        new SignJWT({ email: 'ann@example.com', nonce: 'x' })
          .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
          .setIssuer(ISSUER)
          .setAudience('rf-client')
          .setSubject('u-1')
          .setExpirationTime(Math.floor(NOW / 1000) - 600)
          .sign(signing.privateKey),
    });
    const { cookie, state } = await h.start();
    expect((await failing(h, { code: 'c', state }, cookie)).failed).toMatch(/would not accept/);
  });

  test('a provider that is down is said to be unreachable', async () => {
    const h = harness({ tokenStatus: 503 });
    const { cookie, state } = await h.start();
    expect((await failing(h, { code: 'c', state }, cookie)).failed).toBe('the provider could not be reached');
    const refused = harness({ tokenStatus: 400 });
    const again = await refused.start();
    expect((await failing(refused, { code: 'c', state: again.state }, again.cookie)).failed).toBe(
      'the provider refused the sign-in',
    );
  });

  test('an address not on the allowed domains is not let in, and no session is made', async () => {
    const h = harness({ extra: { allowedEmailDomains: ['corp.example'] } });
    const { cookie, state } = await h.start();
    const out = await failing(h, { code: 'c', state }, cookie);
    expect(out.failed).toBe('this account is not allowed in');
    expect(sessionOf(out.setCookies)).toBe('');
  });

  test('an address the provider says is unconfirmed is not let in', async () => {
    const holder: { h?: ReturnType<typeof harness> } = {};
    const h = harness({
      idToken: async (nonce) =>
        (holder.h as ReturnType<typeof harness>).idTokenFor(nonce, { email_verified: false }),
    });
    holder.h = h;
    const { cookie, state } = await h.start();
    expect((await failing(h, { code: 'c', state }, cookie)).failed).toBe('this account is not allowed in');
  });
});

describe('the provider’s settings', () => {
  test('a settings document that names another issuer is not used', async () => {
    const h = harness({ discovery: { issuer: 'https://other.example' } });
    await expect(h.flow.begin(undefined)).rejects.toThrow();
  });
  test('an authorization address that is not https is not used', async () => {
    const h = harness({ discovery: { authorization_endpoint: 'http://idp.example/authorize' } });
    await expect(h.flow.begin(undefined)).rejects.toThrow();
  });
  test('they are asked for once, then kept', async () => {
    const h = harness();
    await h.start();
    await h.start();
    expect(h.calls.filter((c) => c.url.endsWith('/.well-known/openid-configuration'))).toHaveLength(1);
  });
});

describe('recognising a session', () => {
  async function signedIn() {
    const h = harness();
    const { cookie, state } = await h.start();
    const done = await h.flow.finish({ code: 'c', state }, cookie);
    if ('failed' in done) throw new Error(done.failed);
    return { h, session: sessionOf(done.setCookies), login: cookie };
  }
  const who = (h: ReturnType<typeof harness>, cookie: string | undefined) =>
    h.flow.identify({ headers: cookie === undefined ? {} : { cookie }, remoteAddress: '' });

  test('the session ends when its hours do', async () => {
    const { h, session } = await signedIn();
    expect(await who(h, session)).not.toBeNull();
    h.advance(8 * 3600_000 + 1000);
    expect(await who(h, session)).toBeNull();
  });
  test('no cookie, a changed cookie, and two cookies of the one name are nobody', async () => {
    const { h, session } = await signedIn();
    expect(await who(h, undefined)).toBeNull();
    expect(await who(h, `${session.slice(0, -3)}abc`)).toBeNull();
    expect(await who(h, `${session}; ${session}`)).toBeNull();
    const [name, value] = session.split('=') as [string, string];
    const body = Buffer.from(
      JSON.stringify({ id: 'admin', email: 'a@example.com', name: 'A', exp: NOW + 1e9 }),
    ).toString('base64url');
    expect(await who(h, `${name}=${body}.${value.split('.')[1]}`)).toBeNull();
  });
  test('a login cookie is not a session', async () => {
    const { h, login } = await signedIn();
    const value = login.split('=')[1] ?? '';
    expect(await who(h, `__Host-rangefinder_session=${value}`)).toBeNull();
  });
  test('another secret does not recognise the session', async () => {
    const { session } = await signedIn();
    const other = new OidcSignIn(config(), {
      clientSecret: 'x',
      sessionSecret: 'another-long-random-session-secret-9876543210',
      redirectUri: REDIRECT,
    });
    expect(await other.identify({ headers: { cookie: session }, remoteAddress: '' })).toBeNull();
  });
  test('groups ride in the session, only the wanted ones, and come back with the person', async () => {
    const h = harness({
      extra: { claims: { groups: 'groups' } },
      idToken: (nonce, make) => make(nonce, { groups: ['readers', 'noise'] }),
      keepGroups: new Set(['readers']),
    });
    const { cookie, state } = await h.start();
    const done = await h.flow.finish({ code: 'c', state }, cookie);
    if ('failed' in done) throw new Error(done.failed);
    const user = await h.flow.identify({
      headers: { cookie: sessionOf(done.setCookies) },
      remoteAddress: '',
    });
    expect(user?.groups).toEqual(['readers']);
  });

  test('narrowing the allowed domains ends sessions that no longer qualify', async () => {
    const { session } = await signedIn();
    const narrower = new OidcSignIn(
      config({ allowedEmailDomains: ['corp.example'] }),
      { clientSecret: 'x', sessionSecret: SECRET, redirectUri: REDIRECT },
      { now: () => NOW },
    );
    expect(await narrower.identify({ headers: { cookie: session }, remoteAddress: '' })).toBeNull();
  });
  test('signing out clears both cookies', async () => {
    const { h } = await signedIn();
    expect(h.flow.end().every((c) => c.includes('Max-Age=0'))).toBe(true);
  });
});

describe('set up', () => {
  test('a session secret under 32 characters is refused, and not repeated back', () => {
    try {
      new OidcSignIn(config(), { clientSecret: 'x', sessionSecret: 'short', redirectUri: REDIRECT });
      throw new Error('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(OidcConfigError);
      expect(String(error)).not.toContain('short');
    }
  });
  test('the config takes names of variables, never the secrets themselves', () => {
    expect(() => config({ clientSecretEnv: 'not a name!' })).toThrow();
    expect(() => config({ issuer: 'http://idp.example' })).toThrow();
    expect(config({ issuer: 'http://localhost:9000' }).issuer).toBe('http://localhost:9000');
  });
});

describe('tenants', () => {
  const secrets = { clientSecret: CLIENT_SECRET, sessionSecret: SECRET, redirectUri: REDIRECT };
  const signedIn = async (tenant?: string) => {
    const h = harness(tenant ? { tenant } : {});
    const { cookie, state } = await h.start('/');
    const done = await h.flow.finish({ code: 'c', state }, cookie);
    if ('failed' in done) throw new Error(done.failed);
    return (done.setCookies.find((c) => /rangefinder_session(_\w+)?=[^;]/.test(c)) ?? '').split(';')[0] ?? '';
  };
  const identify = (flow: OidcSignIn, cookie: string) =>
    flow.identify({ headers: { cookie }, remoteAddress: '' });

  test('a session made for one tenant is no session for another, though the secret is the same', async () => {
    const cookie = await signedIn('acme');
    expect(cookie).toMatch(/^__Host-rangefinder_session_acme=/);
    const acme = new OidcSignIn(config(), secrets, { now: () => NOW, tenant: 'acme' });
    const globex = new OidcSignIn(config(), secrets, { now: () => NOW, tenant: 'globex' });
    const plain = new OidcSignIn(config(), secrets, { now: () => NOW });
    expect((await identify(acme, cookie))?.email).toBe('ann@example.com');
    // Another tenant's flow, shown the same bytes under its own cookie name, or under the first's: nobody.
    expect(await identify(globex, cookie.replace('session_acme', 'session_globex'))).toBeNull();
    expect(await identify(globex, cookie)).toBeNull();
    expect(await identify(plain, cookie.replace('session_acme', 'session'))).toBeNull();
    expect(await identify(plain, cookie)).toBeNull();
  });

  test('the default tenant keeps the names and the key it always had', async () => {
    const cookie = await signedIn();
    expect(cookie).toMatch(/^__Host-rangefinder_session=/);
    const named = await signedIn('default');
    expect(named).toBe(cookie);
    const plain = new OidcSignIn(config(), secrets, { now: () => NOW });
    expect((await identify(plain, cookie))?.email).toBe('ann@example.com');
  });

  test('a deployment that became a tenant keeps its sessions for as long as it was told to, and not for another tenant', async () => {
    const before = await signedIn();
    expect(before).toMatch(/^__Host-rangefinder_session=/);
    const carried = (now: number, until: number | undefined, tenant = 'acme') =>
      new OidcSignIn(config(), secrets, {
        now: () => now,
        tenant,
        ...(until === undefined ? {} : { carryOverUntil: until }),
      });
    // Signed in before the move, still signed in after it.
    expect((await identify(carried(NOW, NOW + 1000), before))?.email).toBe('ann@example.com');
    // Not once the time is up, and not at all where no time was given.
    expect(await identify(carried(NOW + 1000, NOW + 1000), before)).toBeNull();
    expect(await identify(carried(NOW, undefined), before)).toBeNull();
    // A session made after the move is under the tenant's own name, and the earlier cookie is not it.
    const flow = carried(NOW, NOW + 1000);
    expect(flow.end().filter((line) => line.startsWith('__Host-rangefinder_session='))).toHaveLength(1);
    expect(flow.end().filter((line) => line.startsWith('__Host-rangefinder_session_acme='))).toHaveLength(1);
    // The default tenant has nothing to carry over: its names never changed.
    const plain = new OidcSignIn(config(), secrets, { now: () => NOW, carryOverUntil: NOW + 1000 });
    expect(plain.end()).toHaveLength(2);
  });

  test('a tenant name that could not be one is refused', () => {
    expect(() => new OidcSignIn(config(), secrets, { tenant: 'Not Ok' })).toThrow(OidcConfigError);
  });
});
