import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { z } from 'zod';

/** What a person needs to fill in the file for a signed-in-by-proxy deployment, found from the provider. */
export interface ProxyDiscovery {
  issuer: string;
  jwksUrl: string;
  /** The header the proxy puts its signed assertion in, where the provider is known to use one. */
  header: string | null;
  algorithms: string[];
  notes: string[];
}

export class DiscoveryRefused extends Error {}

const TEAM = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_BYTES = 65_536;

/** True for an address that is not a public one: loopback, private, link-local, unspecified, unique-local. */
export function isInternalAddress(address: string): boolean {
  const v = address.toLowerCase();
  if (isIP(v) === 4) {
    const [a = 0, b = 0] = v.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  if (v.startsWith('::ffff:')) return isInternalAddress(v.slice(7));
  return (
    v === '::' ||
    v === '::1' ||
    v.startsWith('fe8') ||
    v.startsWith('fe9') ||
    v.startsWith('fea') ||
    v.startsWith('feb') ||
    v.startsWith('fc') ||
    v.startsWith('fd')
  );
}

/**
 * Cloudflare Access: the team's address is the issuer and its keys are at a fixed path. Nothing is
 * fetched, so nothing can be pointed at an address the server should not reach.
 */
export function cloudflareAccess(team: string): ProxyDiscovery {
  const name = team
    .trim()
    .toLowerCase()
    .replace(/\.cloudflareaccess\.com\/?$/, '');
  if (!TEAM.test(name))
    throw new DiscoveryRefused('A Cloudflare team name is letters, digits and hyphens, such as acme.');
  const issuer = `https://${name}.cloudflareaccess.com`;
  return {
    issuer,
    jwksUrl: `${issuer}/cdn-cgi/access/certs`,
    header: 'cf-access-jwt-assertion',
    algorithms: ['RS256'],
    notes: [
      'The audience is the application AUD tag shown on the application in Cloudflare Access; enter it yourself.',
    ],
  };
}

const DiscoverySchema = z.object({
  issuer: z.string(),
  jwks_uri: z.string(),
  id_token_signing_alg_values_supported: z.array(z.string()).optional(),
});

export interface DiscoveryDeps {
  fetch?: typeof fetch;
  /** Every address a name resolves to. */
  resolve?: (host: string) => Promise<string[]>;
}

/**
 * An OpenID provider's own description of itself (`<issuer>/.well-known/openid-configuration`). The
 * server fetches an address an admin typed, so it is strict: https on the default port, a real
 * public name (never an address, `localhost` or a name that resolves inside the network), no
 * redirects, a small answer, and a document that names the same issuer it was asked from.
 */
export async function discoverIssuer(asked: string, deps: DiscoveryDeps = {}): Promise<ProxyDiscovery> {
  let url: URL;
  try {
    url = new URL(asked.trim());
  } catch {
    throw new DiscoveryRefused('The issuer must be an https address.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || url.port)
    throw new DiscoveryRefused(
      'The issuer must be a plain https address, with no port, login, query or fragment.',
    );
  const host = url.hostname.toLowerCase();
  if (
    isIP(host) !== 0 ||
    host.startsWith('[') ||
    !host.includes('.') ||
    /\.(local|internal|localhost)$/.test(host) ||
    host === 'localhost'
  )
    throw new DiscoveryRefused('The issuer must be a public name, not an address or an internal one.');
  const resolve =
    deps.resolve ?? (async (name) => (await lookup(name, { all: true })).map((one) => one.address));
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new DiscoveryRefused('That name could not be found.');
  }
  if (addresses.length === 0 || addresses.some(isInternalAddress))
    throw new DiscoveryRefused('That name points inside a network, so it is not asked.');
  const issuer = url.href.replace(/\/+$/, '');
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(`${issuer}/.well-known/openid-configuration`, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { accept: 'application/json' },
    });
  } catch {
    throw new DiscoveryRefused('The provider did not answer.');
  }
  if (!response.ok) throw new DiscoveryRefused(`The provider answered ${response.status}.`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new DiscoveryRefused('The provider sent too much.');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new DiscoveryRefused('The provider did not send a usable description.');
  }
  const parsed = DiscoverySchema.safeParse(json);
  if (!parsed.success) throw new DiscoveryRefused('The provider did not send a usable description.');
  if (parsed.data.issuer.replace(/\/+$/, '') !== issuer)
    throw new DiscoveryRefused('The description names another issuer, so it is not this provider.');
  let keys: URL;
  try {
    keys = new URL(parsed.data.jwks_uri);
  } catch {
    throw new DiscoveryRefused('The keys address is not an address.');
  }
  if (keys.protocol !== 'https:' || keys.username || keys.password)
    throw new DiscoveryRefused('The keys address is not plain https.');
  const algorithms = (parsed.data.id_token_signing_alg_values_supported ?? []).filter((one) =>
    ['ES256', 'ES384', 'ES512', 'RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'EdDSA'].includes(one),
  );
  return {
    issuer: parsed.data.issuer,
    jwksUrl: keys.href,
    header: null,
    algorithms,
    notes: [
      'The header the proxy sends, and the audience, are set where the proxy is; enter them yourself.',
      'For Rangefinder signing people in itself, set identity.kind to oidc with only this issuer: it reads the rest on its own.',
    ],
  };
}
