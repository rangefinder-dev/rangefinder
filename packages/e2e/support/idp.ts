import { randomBytes } from 'node:crypto';
import type { BrowserContext } from '@playwright/test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

/**
 * A stand-in OpenID Connect provider with no network of its own. The server reaches it through
 * the replaced fetch (discovery, keys, token); the browser reaches it through a route on the
 * context, which answers "authorize" with a redirect straight back, signed in as whoever the test
 * said. It signs an assertion for anyone: it exists only for these tests.
 */
export const ISSUER = 'https://idp.example';
export const CLIENT_ID = 'rangefinder-e2e';

export interface FakeIdp {
  /** Who the next sign-in is for. */
  signInAs(email: string, name?: string): void;
  /** Sets up the browser side on a context: the redirect to the provider and back. */
  attach(context: BrowserContext): Promise<void>;
  /** The server side: answers discovery, the key set and the token request. */
  respond(url: URL, init: RequestInit | undefined): Promise<Response | null>;
  /** How many times a browser has been sent to the provider. */
  readonly visits: number;
  /** Refuse the next token request, as a provider that is down or has refused the code does. */
  failNextToken(): void;
}

export async function fakeIdp(): Promise<FakeIdp> {
  const pair = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'e2e-1', alg: 'ES256', use: 'sig' };
  let who = { email: 'admin@example.test', name: 'Ada Admin' };
  const codes = new Map<string, { nonce: string; email: string; name: string }>();
  let visits = 0;
  let failToken = false;

  return {
    signInAs(email, name) {
      who = { email, name: name ?? email.split('@')[0] ?? email };
    },
    get visits() {
      return visits;
    },
    failNextToken() {
      failToken = true;
    },
    async attach(context) {
      await context.route(`${ISSUER}/authorize*`, async (route) => {
        visits++;
        const url = new URL(route.request().url());
        const redirect = url.searchParams.get('redirect_uri') ?? '';
        const code = randomBytes(12).toString('hex');
        codes.set(code, { nonce: url.searchParams.get('nonce') ?? '', ...who });
        const back = new URL(redirect);
        back.searchParams.set('code', code);
        back.searchParams.set('state', url.searchParams.get('state') ?? '');
        await route.fulfill({ status: 302, headers: { location: back.href } });
      });
    },
    async respond(url, init) {
      if (url.origin !== ISSUER) return null;
      if (url.pathname === '/.well-known/openid-configuration') {
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/keys`,
        });
      }
      if (url.pathname === '/keys') return Response.json({ keys: [jwk] });
      if (url.pathname === '/token') {
        if (failToken) {
          failToken = false;
          return new Response('{}', { status: 500 });
        }
        const form = new URLSearchParams(String(init?.body ?? ''));
        const known = codes.get(form.get('code') ?? '');
        if (!known) return new Response('{"error":"invalid_grant"}', { status: 400 });
        codes.delete(form.get('code') ?? '');
        const idToken = await new SignJWT({
          email: known.email,
          email_verified: true,
          name: known.name,
          nonce: known.nonce,
        })
          .setProtectedHeader({ alg: 'ES256', kid: 'e2e-1' })
          .setIssuer(ISSUER)
          .setAudience(CLIENT_ID)
          .setSubject(known.email)
          .setIssuedAt()
          .setExpirationTime('1h')
          .sign(pair.privateKey);
        return Response.json({ id_token: idToken, access_token: 'ignored', token_type: 'Bearer' });
      }
      return new Response('not found', { status: 404 });
    },
  };
}
