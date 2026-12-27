import { describeBadBody, type ProbeFinding, pathWords, statusNote } from '@rangefinder-dev/ports';
import { z } from 'zod';

/*
 * A read-only look at an OpenID Connect provider, for the Setup check: is the discovery document
 * where identity.issuer says, does it name the same issuer, and can the keys be read. It signs
 * nobody in and sends no secret. The provider's own words are never quoted: only what kind of
 * answer it was and which field was wrong. The discovery fields are those of OpenID Connect
 * Discovery 1.0, from memory of the standard and not checked against a real provider here.
 */

const MAX_BYTES = 262_144;
const FEATURE = 'Sign in with the provider';

const Document = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
});
const Keys = z.object({ keys: z.array(z.unknown()).min(1) });

export interface OidcProbeConfig {
  issuer: string;
  timeoutMs: number;
}

const fail = (words: string, fix: string): ProbeFinding[] => [
  { feature: FEATURE, verdict: 'denied', needed: true, words, fix },
];

const FIX_ISSUER =
  'Set identity.issuer to the provider’s issuer address exactly as the provider writes it: open the issuer address followed by /.well-known/openid-configuration in a browser, and use the "issuer" it shows, with any trailing slash or tenant id.';

type Read = { ok: true; value: unknown } | { ok: false; findings: ProbeFinding[] };

async function readJson(
  fetchWith: typeof fetch,
  address: string,
  timeoutMs: number,
  what: string,
): Promise<Read> {
  let response: Response;
  try {
    response = await fetchWith(address, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    const redirected =
      error instanceof Error && error.cause instanceof Error && /redirect/i.test(error.cause.message);
    const code = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
    return {
      ok: false,
      findings: fail(
        redirected
          ? `the ${what} answered with a redirect, which is never followed`
          : timedOut
            ? `the ${what} did not answer in time`
            : `the ${what} could not be reached${typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? ` (${code})` : ''}`,
        redirected
          ? 'Set identity.issuer to the address the provider itself uses: open it in a browser and use where it ends up (no http where https is meant, no sign-in page in front).'
          : 'Check identity.issuer, and that this machine can reach the provider.',
      ),
    };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (response.body) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, findings: fail(`the ${what} was too large to be real`, FIX_ISSUER) };
        }
        chunks.push(value);
      }
    } catch {
      return {
        ok: false,
        findings: fail(
          `the ${what} was cut off part way`,
          'Run the check again; if it repeats, check the network.',
        ),
      };
    }
  }
  if (response.status !== 200) {
    return {
      ok: false,
      findings: fail(
        `the ${what} answered ${response.status}${statusNote(response)}`,
        response.status === 404
          ? FIX_ISSUER
          : 'Check identity.issuer, and that nothing in front of the provider (a sign-in page, a proxy) intercepts this address.',
      ),
    };
  }
  const bytes = Buffer.concat(chunks);
  try {
    return { ok: true, value: JSON.parse(bytes.toString('utf8')) };
  } catch {
    const kind = describeBadBody(bytes, response.headers.get('content-type'));
    return {
      ok: false,
      findings: fail(
        kind === 'html'
          ? `the ${what} answered with a web page instead of data (a sign-in page or a proxy is probably in front of it)`
          : kind === 'empty'
            ? `the ${what} answered with an empty body`
            : kind === 'cut off'
              ? `the ${what} was cut off part way`
              : `the ${what} answered with something that is not JSON`,
        FIX_ISSUER,
      ),
    };
  }
}

/** One finding on whether the provider can sign people in as the config says. Never throws. */
export async function probeOidcProvider(
  config: OidcProbeConfig,
  fetchWith: typeof fetch = fetch,
): Promise<ProbeFinding[]> {
  const base = config.issuer.replace(/\/+$/, '');
  const read = await readJson(
    fetchWith,
    `${base}/.well-known/openid-configuration`,
    config.timeoutMs,
    'provider’s discovery address',
  );
  if (!read.ok) return read.findings;
  const parsed = Document.safeParse(read.value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return fail(
      `the provider’s discovery document has no usable ${first ? pathWords(first.path) : 'content'} (missing, or another type)`,
      'Check that identity.issuer is an OpenID Connect provider (not just a web site). Download the diagnostics and send them if it should be.',
    );
  }
  const found = parsed.data;
  if (found.issuer !== config.issuer) {
    const slash = found.issuer.replace(/\/+$/, '') === config.issuer.replace(/\/+$/, '');
    return fail(
      slash
        ? 'the provider names its issuer with or without a trailing slash where identity.issuer has the other'
        : 'the provider names a different issuer from identity.issuer',
      FIX_ISSUER,
    );
  }
  for (const address of [found.authorization_endpoint, found.token_endpoint, found.jwks_uri]) {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return fail(
        'the provider names an address that is not an address',
        'Check the provider’s configuration; Rangefinder cannot sign in against it.',
      );
    }
    const local =
      url.protocol === 'http:' && url.hostname === 'localhost' && new URL(config.issuer).protocol === 'http:';
    if (url.protocol !== 'https:' && !local) {
      return fail(
        'the provider names an endpoint that is not https',
        'Rangefinder refuses sign-in endpoints that are not https. Check the provider’s configuration, and that identity.issuer is its https address.',
      );
    }
  }
  if (found.code_challenge_methods_supported && !found.code_challenge_methods_supported.includes('S256')) {
    return fail(
      'the provider does not list S256 among the code challenge methods it supports',
      'Rangefinder signs in with PKCE (S256). Turn it on at the provider, or use a provider that supports it.',
    );
  }
  const keys = await readJson(fetchWith, found.jwks_uri, config.timeoutMs, 'provider’s key list');
  if (!keys.ok) return keys.findings;
  if (!Keys.safeParse(keys.value).success) {
    return fail(
      'the provider’s key list has no "keys"',
      'Check the provider’s configuration: its jwks_uri should list the keys that sign its tokens.',
    );
  }
  return [
    {
      feature: FEATURE,
      verdict: 'allowed',
      needed: true,
      words:
        'the provider’s discovery document and keys were read and the issuer matches. Whether the client id, secret and redirect address are right is only found out by signing in once.',
    },
  ];
}
