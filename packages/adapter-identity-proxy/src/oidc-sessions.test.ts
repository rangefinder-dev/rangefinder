import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, test } from 'vitest';
import { mfaVerdict } from './authentication.js';
import { OidcIdentityConfigSchema } from './oidc-config.js';
import { OidcSignIn } from './oidc-sign-in.js';

const ISSUER = 'https://idp.example';
const REDIRECT = 'https://rf.example/auth/callback';
const NOW = 1_800_000_000_000;
const SECRET = 'a-very-long-random-session-secret-0123456789';
const signing = await generateKeyPair('ES256', { extractable: true });
const publicJwk = { ...(await exportJWK(signing.publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };

const config = (extra: Record<string, unknown> = {}) =>
  OidcIdentityConfigSchema.parse({
    kind: 'oidc',
    issuer: ISSUER,
    clientId: 'rf-client',
    clientSecretEnv: 'RF_CLIENT_SECRET',
    sessionSecretEnv: 'RF_SESSION_SECRET',
    ...extra,
  });

/** A registry kept in a map, with the rules the store has: a stand-in for it, for this package alone. */
function registry() {
  const rows = new Map<
    string,
    {
      who: string;
      email: string;
      start: number;
      seen: number;
      expires: number;
      ended: boolean;
      mfa: boolean | null;
      agent: string | null;
      authTime: string | null;
    }
  >();
  return {
    rows,
    start: (s: {
      sid: string;
      who: string;
      email: string;
      at: string;
      expiresAt: string;
      mfa?: boolean | null;
      agent?: string | null;
      authTime?: string | null;
    }) => {
      rows.set(s.sid, {
        who: s.who,
        email: s.email,
        start: Date.parse(s.at),
        seen: Date.parse(s.at),
        expires: Date.parse(s.expiresAt),
        ended: false,
        mfa: s.mfa ?? null,
        agent: s.agent ?? null,
        authTime: s.authTime ?? null,
      });
      return s.sid;
    },
    check: (sid: string, limits: { absoluteMs: number; idleMs: number }, at: Date) => {
      const row = rows.get(sid);
      if (!row) return 'unknown' as const;
      if (row.ended) return 'revoked' as const;
      const now = at.getTime();
      if (now >= row.expires || (limits.absoluteMs > 0 && now >= row.start + limits.absoluteMs)) {
        return 'expired' as const;
      }
      if (limits.idleMs > 0 && now >= row.seen + limits.idleMs) return 'idle' as const;
      row.seen = now;
      return 'ok' as const;
    },
    end: (sid: string) => {
      const row = rows.get(sid);
      if (!row || row.ended) return false;
      row.ended = true;
      return true;
    },
  };
}

function harness(
  options: {
    extra?: Record<string, unknown>;
    claims?: Record<string, unknown>;
    admit?: () => boolean;
    policy?: { hours: number; idleMinutes: number } | null;
  } = {},
) {
  let now = NOW;
  const warned: string[] = [];
  const sessions = registry();
  let nonce = '';
  const policy = { hours: 8, idleMinutes: 30, ...(options.policy ?? {}) };
  const fake = (async (url: string) => {
    if (url.endsWith('/.well-known/openid-configuration')) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/keys`,
      });
    }
    if (url === `${ISSUER}/keys`) return Response.json({ keys: [publicJwk] });
    if (url === `${ISSUER}/token`) {
      const id_token = await new SignJWT({
        email: 'ann@example.com',
        email_verified: true,
        name: 'Ann',
        nonce,
        ...options.claims,
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience('rf-client')
        .setSubject('u-1')
        .setIssuedAt(Math.floor(NOW / 1000))
        .setExpirationTime(Math.floor(NOW / 1000) + 300)
        .sign(signing.privateKey);
      return Response.json({ id_token });
    }
    return new Response('no', { status: 404 });
  }) as unknown as typeof fetch;
  const flow = new OidcSignIn(
    config(options.extra),
    { clientSecret: 'client-secret-xyz', sessionSecret: SECRET, redirectUri: REDIRECT },
    {
      fetch: fake,
      now: () => now,
      logger: { warn: (m) => warned.push(m) },
      sessions: { registry: sessions, policy: () => policy, admit: options.admit ?? (() => true) },
    },
  );
  async function signIn() {
    const step = await flow.begin('/');
    const url = new URL(step.redirectTo);
    nonce = url.searchParams.get('nonce') ?? '';
    const login = (step.setCookies[0] ?? '').split(';')[0] ?? '';
    return flow.finish({ code: 'c', state: url.searchParams.get('state') ?? '' }, login, {
      userAgent: 'Firefox on a test machine',
    });
  }
  const cookieOf = (setCookies: string[]) =>
    (setCookies.find((c) => c.includes('rangefinder_session=')) ?? '').split(';')[0] ?? '';
  const who = (cookie: string) => flow.identify({ headers: { cookie }, remoteAddress: '' });
  return {
    flow,
    sessions,
    warned,
    signIn,
    cookieOf,
    who,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function signedIn(h: ReturnType<typeof harness>) {
  const done = await h.signIn();
  if ('failed' in done) throw new Error(done.failed);
  return { done, cookie: h.cookieOf(done.setCookies) };
}

describe('sessions kept on the server', () => {
  test('signing in starts a record, and the cookie points to it', async () => {
    const h = harness();
    const { cookie } = await signedIn(h);
    expect(h.sessions.rows.size).toBe(1);
    const [sid, row] = [...h.sessions.rows][0] ?? [];
    expect(row).toMatchObject({
      who: 'u-1',
      email: 'ann@example.com',
      agent: 'Firefox on a test machine',
      mfa: null,
    });
    // The record's key is in the cookie body and nowhere else the person could not see.
    expect(cookie).not.toContain(String(sid)); // inside a signed, encoded body
    expect(await h.who(cookie)).toMatchObject({ email: 'ann@example.com' });
  });

  test('a session ended on the server is no session, though its cookie is still signed and unexpired', async () => {
    const h = harness();
    const { cookie } = await signedIn(h);
    const sid = [...h.sessions.rows.keys()][0] ?? '';
    h.sessions.end(sid);
    expect(await h.who(cookie)).toBeNull();
  });

  test('signing out ends the record, so a copy of the cookie stops working', async () => {
    const h = harness();
    const { cookie } = await signedIn(h);
    expect(h.flow.end(cookie).some((c) => c.includes('Max-Age=0'))).toBe(true);
    expect(await h.who(cookie)).toBeNull();
  });

  test('an idle session ends, and use keeps it alive', async () => {
    const h = harness({ policy: { hours: 8, idleMinutes: 30 } });
    const { cookie } = await signedIn(h);
    h.advance(20 * 60_000);
    expect(await h.who(cookie)).not.toBeNull();
    h.advance(20 * 60_000);
    expect(await h.who(cookie)).not.toBeNull();
    h.advance(31 * 60_000);
    expect(await h.who(cookie)).toBeNull();
  });

  test('a shorter lifetime set later applies to a session already begun', async () => {
    const h = harness({ policy: { hours: 1, idleMinutes: 0 } });
    const { cookie } = await signedIn(h);
    h.advance(59 * 60_000);
    expect(await h.who(cookie)).not.toBeNull();
    h.advance(2 * 60_000);
    expect(await h.who(cookie)).toBeNull();
  });

  test('the cookie is for a shorter time than the file says when the tenant policy is shorter', async () => {
    const h = harness({ policy: { hours: 2, idleMinutes: 0 } });
    const { done } = await signedIn(h);
    expect(done.setCookies.join(' ')).toContain(`Max-Age=${2 * 3600}`);
  });

  test('a cookie from before sessions were kept here is not a session', async () => {
    const h = harness();
    // Same secret and key: the cookie a deployment without sessions made is signed the same way.
    expect(await h.who(await signedInWithoutSessions())).toBeNull();
  });

  test('someone who is deactivated is refused at sign-in and on every request', async () => {
    let allowed = true;
    const h = harness({ admit: () => allowed });
    const { cookie } = await signedIn(h);
    allowed = false;
    expect(await h.who(cookie)).toBeNull();
    const again = await h.signIn();
    expect(again).toMatchObject({ failed: 'this account is not allowed in' });
    expect(h.sessions.rows.size).toBe(1);
  });

  test('a store that cannot be asked is a refusal, not a pass', async () => {
    const h = harness();
    const { cookie } = await signedIn(h);
    h.sessions.check = () => {
      throw new Error('store down');
    };
    expect(await h.who(cookie)).toBeNull();
  });

  test('a sign-in the server cannot record is refused, and no cookie is given', async () => {
    const h = harness();
    h.sessions.start = () => {
      throw new Error('store down');
    };
    const done = await h.signIn();
    expect(done).toMatchObject({ failed: 'the sign-in could not be recorded on the server' });
    expect(
      'setCookies' in done &&
        done.setCookies.some((c) => c.includes('rangefinder_session=') && !c.includes('Max-Age=0')),
    ).toBe(false);
  });

  test("the current session is the cookie's own", async () => {
    const h = harness();
    const { cookie } = await signedIn(h);
    expect(h.flow.currentSession(cookie)).toBe([...h.sessions.rows.keys()][0]);
    expect(h.flow.currentSession(undefined)).toBeNull();
    expect(h.flow.currentSession('rangefinder_session=junk')).toBeNull();
  });
});

/** A sign-in with no registry, made as a deployment without a store makes one: the cookie has no session id. */
async function signedInWithoutSessions(): Promise<string> {
  let nonce = '';
  const flow = new OidcSignIn(
    config(),
    { clientSecret: 'client-secret-xyz', sessionSecret: SECRET, redirectUri: REDIRECT },
    {
      now: () => NOW,
      fetch: (async (url: string) => {
        if (url.endsWith('/.well-known/openid-configuration')) {
          return Response.json({
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}/authorize`,
            token_endpoint: `${ISSUER}/token`,
            jwks_uri: `${ISSUER}/keys`,
          });
        }
        if (url === `${ISSUER}/keys`) return Response.json({ keys: [publicJwk] });
        return Response.json({
          id_token: await new SignJWT({ email: 'ann@example.com', email_verified: true, name: 'Ann', nonce })
            .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
            .setIssuer(ISSUER)
            .setAudience('rf-client')
            .setSubject('u-1')
            .setIssuedAt(Math.floor(NOW / 1000))
            .setExpirationTime(Math.floor(NOW / 1000) + 300)
            .sign(signing.privateKey),
        });
      }) as unknown as typeof fetch,
    },
  );
  const step = await flow.begin('/');
  const url = new URL(step.redirectTo);
  nonce = url.searchParams.get('nonce') ?? '';
  const done = await flow.finish(
    { code: 'c', state: url.searchParams.get('state') ?? '' },
    (step.setCookies[0] ?? '').split(';')[0],
  );
  if ('failed' in done) throw new Error(done.failed);
  return (done.setCookies.find((c) => c.includes('rangefinder_session=')) ?? '').split(';')[0] ?? '';
}

describe('multi-factor authentication', () => {
  const need = { requireMfa: true };

  test('nothing is required unless the config says so, and the record says what the provider said', async () => {
    const h = harness({ claims: { amr: ['pwd', 'mfa'] } });
    await signedIn(h);
    expect([...h.sessions.rows.values()][0]?.mfa).toBe(true);
    const silent = harness();
    await signedIn(silent);
    expect([...silent.sessions.rows.values()][0]?.mfa).toBeNull();
    const weak = harness({ claims: { amr: ['pwd'] } });
    await signedIn(weak);
    expect([...weak.sessions.rows.values()][0]?.mfa).toBe(false);
  });

  test('required: a provider that says nothing is refused, in words that say what it did not assert', async () => {
    const h = harness({ extra: need });
    const done = await h.signIn();
    expect(done).toMatchObject({
      failed: 'this sign-in needs a second factor, and the provider did not say that one was used',
    });
    expect(h.sessions.rows.size).toBe(0);
    expect(h.warned).toContain('oidc sign-in: no amr or acr claim');
  });

  test('required: an amr with only a password is refused, and an amr of "mfa" is let in', async () => {
    const weak = harness({ extra: need, claims: { amr: ['pwd'] } });
    expect(await weak.signIn()).toMatchObject({
      failed: 'this sign-in needs a second factor, and what the provider said was not one that is accepted',
    });
    const strong = harness({ extra: need, claims: { amr: ['pwd', 'mfa'] } });
    expect('failed' in (await strong.signIn())).toBe(false);
  });

  test("the accepted amr values are the config's, and an acr value can stand in for them", async () => {
    const hw = harness({ extra: { ...need, mfaAmrValues: ['hwk'] }, claims: { amr: ['mfa'] } });
    expect('failed' in (await hw.signIn())).toBe(true);
    const hwOk = harness({ extra: { ...need, mfaAmrValues: ['hwk'] }, claims: { amr: ['hwk'] } });
    expect('failed' in (await hwOk.signIn())).toBe(false);
    const acr = harness({
      extra: { ...need, mfaAcrValues: ['urn:example:mfa'] },
      claims: { acr: 'urn:example:mfa' },
    });
    expect('failed' in (await acr.signIn())).toBe(false);
    const acrOther = harness({ extra: { ...need, mfaAcrValues: ['urn:example:mfa'] }, claims: { acr: '1' } });
    expect('failed' in (await acrOther.signIn())).toBe(true);
  });

  test('what the provider sent is never put in the log or the refusal', async () => {
    const h = harness({ extra: need, claims: { amr: ['sentinel-method-77'], acr: 'sentinel-acr-77' } });
    const done = await h.signIn();
    expect(JSON.stringify(done)).not.toContain('sentinel');
    expect(h.warned.join(' ')).not.toContain('sentinel');
  });

  test('odd claim shapes are no assertion: the wrong type, or far too long', () => {
    const rule = { amrValues: ['mfa'], acrValues: [] };
    expect(mfaVerdict({ amr: 5 }, rule)).toBe('silent');
    expect(mfaVerdict({ amr: { mfa: true } }, rule)).toBe('silent');
    expect(mfaVerdict({ amr: 'mfa' }, rule)).toBe('asserted');
    expect(mfaVerdict({ amr: ['x'.repeat(300), 'mfa'] }, rule)).toBe('asserted');
    expect(mfaVerdict({ amr: ['x'.repeat(300)] }, rule)).toBe('silent');
    expect(mfaVerdict({ constructor: 'mfa' } as never, rule)).toBe('silent');
  });
});

describe('when the person last proved who they are', () => {
  test('the record keeps auth_time where the provider sends it, and the sign-in time where it does not', async () => {
    const withTime = harness({ claims: { auth_time: Math.floor(NOW / 1000) - 600 } });
    await signedIn(withTime);
    expect([...withTime.sessions.rows.values()][0]?.authTime).toBe(new Date(NOW - 600_000).toISOString());
    const without = harness();
    await signedIn(without);
    expect([...without.sessions.rows.values()][0]?.authTime).toBe(new Date(NOW).toISOString());
  });
});
