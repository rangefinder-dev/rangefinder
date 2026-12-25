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

/** The four bytes of a dotted IPv4 address, or null when it is not one. */
function v4Bytes(address: string): number[] | null {
  if (isIP(address) !== 4) return null;
  return address.split('.').map(Number);
}

/**
 * The sixteen bytes of an IPv6 address in any of its written forms (compressed, full, with a
 * dotted tail, with a zone), or null when it is not one.
 */
function v6Bytes(address: string): number[] | null {
  const bare = address.split('%')[0] ?? '';
  if (isIP(bare) !== 6) return null;
  let text = bare;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (tail) {
    const four = v4Bytes(tail);
    if (!four) return null;
    const hex = (a: number, b: number) => ((a << 8) | b).toString(16);
    text = `${text.slice(0, -tail.length)}${hex(four[0] ?? 0, four[1] ?? 0)}:${hex(four[2] ?? 0, four[3] ?? 0)}`;
  }
  const [head = '', rest, ...extra] = text.split('::');
  if (extra.length > 0) return null;
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const front = groups(head);
  const back = rest === undefined ? [] : groups(rest);
  const missing = 8 - front.length - back.length;
  if (rest === undefined ? missing !== 0 : missing < 1) return null;
  const all = [...front, ...Array<string>(rest === undefined ? 0 : missing).fill('0'), ...back];
  const bytes: number[] = [];
  for (const group of all) {
    const n = Number.parseInt(group, 16);
    if (!/^[0-9a-f]{1,4}$/i.test(group) || Number.isNaN(n)) return null;
    bytes.push(n >> 8, n & 255);
  }
  return bytes.length === 16 ? bytes : null;
}

function internalV4([a = 0, b = 0, c = 0]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

/**
 * True for an address that is not a public one: loopback, private, link-local, unspecified,
 * unique-local, documentation, multicast, shared and benchmarking ranges; an IPv6 address that
 * carries an IPv4 one (mapped, compatible, NAT64, 6to4) in whichever form it is written is judged
 * by the IPv4 address inside it. Anything that is not an address at all is not called public.
 */
export function isInternalAddress(address: string): boolean {
  const v = address.trim().toLowerCase();
  const four = v4Bytes(v);
  if (four) return internalV4(four);
  const six = v6Bytes(v);
  if (!six) return true;
  const zeros = (from: number, to: number) => six.slice(from, to).every((byte) => byte === 0);
  // ::/96 holds the unspecified, loopback and compatible addresses: none is public.
  if (zeros(0, 12)) return true;
  // ::ffff:0:0/96, IPv4-mapped.
  if (zeros(0, 10) && six[10] === 255 && six[11] === 255) return internalV4(six.slice(12));
  // 64:ff9b::/96, NAT64: the address inside is the one reached. 64:ff9b:1::/48 is for local use.
  if (six[0] === 0 && six[1] === 0x64 && six[2] === 0xff && six[3] === 0x9b) {
    return zeros(4, 12) ? internalV4(six.slice(12)) : true;
  }
  // 2002::/16, 6to4: the address inside is the one reached.
  if (six[0] === 0x20 && six[1] === 0x02) return internalV4(six.slice(2, 6));
  const first = six[0] ?? 0;
  const second = six[1] ?? 0;
  return (
    // 2001::/32 Teredo and 2001:db8::/32 documentation
    (first === 0x20 &&
      second === 0x01 &&
      ((six[2] === 0 && six[3] === 0) || (six[2] === 0x0d && six[3] === 0xb8))) ||
    // 100::/64 discard-only
    (first === 0x01 && second === 0 && zeros(2, 8)) ||
    // fc00::/7 unique local, fe80::/10 link-local, fec0::/10 site-local, ff00::/8 multicast
    (first & 0xfe) === 0xfc ||
    (first === 0xfe && (second & 0xc0) !== 0x00 && (second & 0xc0) !== 0x40) ||
    first === 0xff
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

/** The answer as text, read only as far as the cap: a longer one is cancelled, not buffered. */
async function readCapped(response: Response): Promise<string> {
  const tooMuch = () => new DiscoveryRefused('The provider sent too much.');
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw tooMuch();
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw tooMuch();
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof DiscoveryRefused) throw error;
    throw new DiscoveryRefused('The provider did not answer.');
  }
  const whole = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(whole);
  } catch {
    throw new DiscoveryRefused('The provider did not send a usable description.');
  }
}

export interface DiscoveryDeps {
  fetch?: typeof fetch;
  /** Every address a name resolves to. */
  resolve?: (host: string) => Promise<string[]>;
}

/**
 * Whether a host is a name on the public internet: no address in any form, no `localhost`, no name
 * with no dot in it, none that ends in `.local`, `.internal` or `.localhost`. A name ending in a dot
 * is the same name to a resolver but slips past a test on its ending, so it is refused too.
 */
function isPublicName(host: string): boolean {
  return !(
    host.endsWith('.') ||
    isIP(host) !== 0 ||
    host.startsWith('[') ||
    !host.includes('.') ||
    /\.(local|internal|localhost)$/.test(host) ||
    host === 'localhost'
  );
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
  if (!isPublicName(host))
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
  // An answer that came by a redirect is not from the address that was checked.
  if (response.redirected) throw new DiscoveryRefused('The provider redirected, which is not followed.');
  if (!response.ok) throw new DiscoveryRefused(`The provider answered ${response.status}.`);
  const text = await readCapped(response);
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
  // The keys are fetched by the server later, so the address the provider names gets the same test
  // as the one an admin typed. It is refused in words, not shown, so it cannot be copied into the file.
  if (!isPublicName(keys.hostname.toLowerCase()))
    throw new DiscoveryRefused(
      'The provider names a keys address that is not a public name (an address, localhost or an internal name), so it is not offered. Find the real keys address with the provider and enter it yourself.',
    );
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
