import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';

/**
 * A stand-in for the identity-aware proxies of several tenants, for end-to-end tests. Each provider
 * ("name") has its own key, key set address and audience, so an assertion made for one is refused by
 * every other. It answers key requests like the real thing would, at
 * `https://idp.example/<name>/keys`; give it to the code under test through `fetch`.
 */
export interface FakeProxy {
  /** The key set address and the issuer and audience a config should name for a provider. */
  settings(name: string): { jwksUrl: string; issuer: string; audience: string };
  /** A signed assertion for this person, as the provider `name` would make it. */
  assert(name: string, email: string, claims?: Record<string, unknown>): Promise<string>;
  /** Answers a request for a key set, or null when the address is not one of this proxy's. */
  respond(url: string): Promise<Response | null>;
}

export function fakeProxy(base = 'https://idp.example'): FakeProxy {
  const providers = new Map<
    string,
    Promise<{ pair: Awaited<ReturnType<typeof generateKeyPair>>; jwk: JWK }>
  >();
  const provider = (name: string) => {
    let found = providers.get(name);
    if (!found) {
      found = (async () => {
        const pair = await generateKeyPair('ES256', { extractable: true });
        return {
          pair,
          jwk: { ...(await exportJWK(pair.publicKey)), kid: `${name}-1`, alg: 'ES256', use: 'sig' },
        };
      })();
      providers.set(name, found);
    }
    return found;
  };
  const settings = (name: string) => ({
    jwksUrl: `${base}/${name}/keys`,
    issuer: `${base}/${name}`,
    audience: `rangefinder-${name}`,
  });
  return {
    settings,
    async assert(name, email, claims = {}) {
      const { pair, jwk } = await provider(name);
      return new SignJWT({ sub: email, email, email_verified: true, name: email.split('@')[0], ...claims })
        .setProtectedHeader({ alg: 'ES256', kid: jwk.kid as string })
        .setIssuer(settings(name).issuer)
        .setAudience(settings(name).audience)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(pair.privateKey);
    },
    async respond(url) {
      const match = new RegExp(`^${base.replace(/[.]/g, '\\.')}/([a-z][a-z0-9-]*)/keys$`).exec(url);
      const name = match?.[1];
      if (!name) return null;
      return Response.json({ keys: [(await provider(name)).jwk] });
    },
  };
}
