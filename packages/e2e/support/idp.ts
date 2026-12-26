import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

/**
 * A stand-in OpenID Connect provider: a small HTTP server on localhost, so that the server (which
 * fetches discovery, keys and the token) and the browser (which is sent to "authorize") both reach
 * it as they would a real one, with no network and nothing special in the browser. "authorize"
 * answers with a redirect straight back, signed in as whoever the test said. It signs an assertion
 * for anyone: it exists only for these tests.
 */
export const CLIENT_ID = 'rangefinder-e2e';

export interface FakeIdp {
  /** Who the next sign-in is for. */
  signInAs(email: string, name?: string): void;
  /** The provider's address, which is also its issuer name. */
  readonly issuer: string;
  close(): Promise<void>;
  /** How many times a browser has been sent to the provider. */
  readonly visits: number;
  /** Refuse the next token request, as a provider that is down or has refused the code does. */
  failNextToken(): void;
}

export async function fakeIdp(): Promise<FakeIdp> {
  const pair = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'e2e-1', alg: 'ES256', use: 'sig' };
  let who = { email: 'admin@example.test', name: 'Ada Admin' };
  const codes = new Map<string, { nonce: string; email: string; name: string; clientId: string }>();
  let visits = 0;
  let failToken = false;

  type Reply = { status: number; headers: Record<string, string>; body: string };
  const json = (value: unknown, status = 200): Reply => ({
    status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  });

  async function answer(url: URL, method: string, request: IncomingMessage): Promise<Reply> {
    if (url.pathname === '/.well-known/openid-configuration') {
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/keys`,
      });
    }
    if (url.pathname === '/keys') return json({ keys: [jwk] });
    if (url.pathname === '/authorize') {
      visits++;
      const code = randomBytes(12).toString('hex');
      codes.set(code, {
        nonce: url.searchParams.get('nonce') ?? '',
        clientId: url.searchParams.get('client_id') ?? CLIENT_ID,
        ...who,
      });
      const back = new URL(url.searchParams.get('redirect_uri') ?? '');
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      return { status: 302, headers: { location: back.href }, body: '' };
    }
    if (url.pathname === '/token' && method === 'POST') {
      if (failToken) {
        failToken = false;
        return json({}, 500);
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      const known = codes.get(form.get('code') ?? '');
      if (!known) return json({ error: 'invalid_grant' }, 400);
      codes.delete(form.get('code') ?? '');
      const idToken = await new SignJWT({
        email: known.email,
        email_verified: true,
        name: known.name,
        nonce: known.nonce,
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'e2e-1' })
        .setIssuer(issuer)
        .setAudience(known.clientId)
        .setSubject(known.email)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(pair.privateKey);
      return json({ id_token: idToken, access_token: 'ignored', token_type: 'Bearer' });
    }
    return json({ error: 'not found' }, 404);
  }

  const listener = createServer((request, response) => {
    void answer(new URL(request.url ?? '/', issuer), request.method ?? 'GET', request).then((reply) => {
      response.writeHead(reply.status, reply.headers);
      response.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const issuer = `http://localhost:${(listener.address() as AddressInfo).port}`;

  return {
    issuer,
    close: () => new Promise<void>((resolve) => listener.close(() => resolve())),
    signInAs(email, name) {
      who = { email, name: name ?? email.split('@')[0] ?? email };
    },
    get visits() {
      return visits;
    },
    failNextToken() {
      failToken = true;
    },
  };
}
