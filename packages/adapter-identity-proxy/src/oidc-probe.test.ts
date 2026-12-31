import { CANARY } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { probeOidcProvider } from './oidc-probe.js';

const ISSUER = 'https://login.tenant-host.example/tenant-1';
const CONFIG = { issuer: ISSUER, timeoutMs: 1000 };
const doc = (over: Record<string, unknown> = {}) => ({
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/keys`,
  code_challenge_methods_supported: ['S256'],
  ...over,
});
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** Answers each address from a table, or with a refusal for one it does not know. */
function provider(answers: Record<string, () => Response>): typeof fetch {
  return (async (input: unknown) => {
    const address = String(input);
    const answer = answers[address];
    return answer ? answer() : new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
}
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
const KEYS = `${ISSUER}/keys`;
const good = { [DISCOVERY]: () => json(doc()), [KEYS]: () => json({ keys: [{ kty: 'RSA' }] }) };

function leaks(text: string): void {
  for (const bad of ['tenant-host', CANARY]) expect(text).not.toContain(bad);
}

async function one(fetchWith: typeof fetch, config = CONFIG) {
  const found = await probeOidcProvider(config, fetchWith);
  expect(found).toHaveLength(1);
  const [finding] = found;
  leaks(JSON.stringify(finding));
  return finding;
}

describe('the OpenID Connect provider, read only', () => {
  test('a good provider is read, and the words say what is still only found by signing in', async () => {
    const finding = await one(provider(good));
    expect(finding?.verdict).toBe('allowed');
    expect(finding?.words).toMatch(/client id, secret and redirect address/);
  });

  test('only reads', async () => {
    const methods: string[] = [];
    const watching = (async (input: unknown, init?: RequestInit) => {
      methods.push(init?.method ?? 'GET');
      return good[String(input)]?.() ?? new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    await probeOidcProvider(CONFIG, watching);
    expect(new Set(methods)).toEqual(new Set(['GET']));
  });

  test('a wrong issuer address (404) says to set identity.issuer exactly as the provider writes it', async () => {
    const finding = await one(provider({}));
    expect(finding?.verdict).toBe('denied');
    expect(finding?.words).toMatch(/answered 404/);
    expect(finding?.fix).toMatch(/identity\.issuer.*exactly/);
  });

  test('a trailing slash that differs is named as that', async () => {
    const finding = await one(provider({ ...good, [DISCOVERY]: () => json(doc({ issuer: `${ISSUER}/` })) }));
    expect(finding?.words).toMatch(/trailing slash/);
    expect(finding?.fix).toContain('identity.issuer');
  });

  test('a different issuer is named as that, without quoting it', async () => {
    const finding = await one(
      provider({ ...good, [DISCOVERY]: () => json(doc({ issuer: 'https://elsewhere.example' })) }),
    );
    expect(finding?.words).toMatch(/different issuer/);
    expect(JSON.stringify(finding)).not.toContain('elsewhere');
  });

  test('a configured issuer with a trailing slash is asked at the right address', async () => {
    const asked: string[] = [];
    const watching = (async (input: unknown) => {
      asked.push(String(input));
      return json(doc({ issuer: `${ISSUER}/` }));
    }) as unknown as typeof fetch;
    await probeOidcProvider({ ...CONFIG, issuer: `${ISSUER}/` }, watching);
    expect(asked[0]).toBe(DISCOVERY);
  });

  test('a field missing from the document is named', async () => {
    const { token_endpoint: _gone, ...rest } = doc();
    const finding = await one(provider({ ...good, [DISCOVERY]: () => json(rest) }));
    expect(finding?.words).toMatch(/no usable token_endpoint/);
  });

  test('an endpoint that is not https is refused in words', async () => {
    const finding = await one(
      provider({ ...good, [DISCOVERY]: () => json(doc({ token_endpoint: 'http://x.example/token' })) }),
    );
    expect(finding?.words).toMatch(/not https/);
  });

  test('a provider without S256 is named', async () => {
    const finding = await one(
      provider({ ...good, [DISCOVERY]: () => json(doc({ code_challenge_methods_supported: ['plain'] })) }),
    );
    expect(finding?.words).toMatch(/S256/);
  });

  test('a provider that does not list the method at all is let through', async () => {
    const { code_challenge_methods_supported: _omitted, ...rest } = doc();
    expect((await one(provider({ ...good, [DISCOVERY]: () => json(rest) })))?.verdict).toBe('allowed');
  });

  test.each([
    [
      'a sign-in page',
      () => new Response(`<html>${CANARY}</html>`, { status: 200, headers: { 'content-type': 'text/html' } }),
      /web page/,
    ],
    ['an empty body', () => new Response('', { status: 200 }), /empty body/],
    ['a cut-off body', () => new Response('{"issuer": "x', { status: 200 }), /cut off/],
    ['plain text', () => new Response(`down ${CANARY}`, { status: 200 }), /not JSON/],
    [
      'a fault at the provider',
      () => new Response('', { status: 503 }),
      /answered 503, a fault at the service/,
    ],
    [
      'a sign-in page with a 401',
      () => new Response('<html>', { status: 401, headers: { 'content-type': 'text/html' } }),
      /answered 401, a web page, not data/,
    ],
  ])('%s', async (_name, answer, words) => {
    const finding = await one(provider({ [DISCOVERY]: answer }));
    expect(finding?.verdict).toBe('denied');
    expect(finding?.words).toMatch(words);
  });

  test('keys that cannot be read are said, with the discovery fine', async () => {
    const finding = await one(provider({ ...good, [KEYS]: () => new Response('', { status: 500 }) }));
    expect(finding?.words).toMatch(/provider’s key list answered 500/);
    const empty = await one(provider({ ...good, [KEYS]: () => json({ keys: [] }) }));
    expect(empty?.words).toMatch(/no "keys"/);
  });

  test.each([
    [
      'a refused connection',
      () =>
        Object.assign(new Error('fetch failed'), {
          cause: Object.assign(new Error(CANARY), { code: 'ECONNREFUSED' }),
        }),
      /ECONNREFUSED/,
    ],
    ['a timeout', () => Object.assign(new Error(CANARY), { name: 'TimeoutError' }), /did not answer in time/],
    [
      'a redirect',
      () => Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') }),
      /redirect, which is never followed/,
    ],
  ])('%s', async (_name, error, words) => {
    const failing = (async () => {
      throw error();
    }) as unknown as typeof fetch;
    const finding = await one(failing);
    expect(finding?.words).toMatch(words);
    expect(finding?.fix).toContain('identity.issuer');
  });
});
