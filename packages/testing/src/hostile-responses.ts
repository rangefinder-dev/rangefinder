/**
 * Answers a real service gives that a fake never does, for the adapters' first-contact tests: an
 * HTML sign-in page, an empty body, a cut-off body, rate limits with and without Retry-After, a
 * fault at the service, a redirect. Every body carries CANARY text, and every test is to show that
 * none of it comes out in an error: what a service says is never quoted.
 */

export const CANARY = 'CANARY-do-not-repeat';

export interface HostileResponse {
  name: string;
  /** A fresh response each time: a body can only be read once. */
  make: () => Response;
  /** What the error's cause must say. */
  cause: RegExp;
  /** The check's plain words for it must mention this (a regexp on the problem's message and fix together). */
  words?: RegExp;
}

const html = `<!doctype html><html><head><title>Sign in</title></head><body>${CANARY}</body></html>`;

/** Answers to a read that has no special meaning for 404 (a 404 may mean "not there" and so is left out). */
export const HOSTILE_RESPONSES: HostileResponse[] = [
  {
    name: '401 with a JSON refusal',
    make: () => new Response(JSON.stringify({ message: CANARY }), { status: 401 }),
    cause: /answered 401/,
  },
  {
    name: '401 with a single sign-on page',
    make: () => new Response(html, { status: 401, headers: { 'content-type': 'text/html' } }),
    cause: /answered 401, a web page, not data/,
    words: /web page/,
  },
  {
    name: '403 with a CAPTCHA demand',
    make: () =>
      new Response('{}', {
        status: 403,
        headers: {
          'x-authentication-denied-reason': 'CAPTCHA_CHALLENGE; login-url=https://tenant-host.example/login',
        },
      }),
    cause: /wants a CAPTCHA solved/,
    words: /CAPTCHA/,
  },
  {
    name: '429 with Retry-After in seconds',
    make: () => new Response('{}', { status: 429, headers: { 'retry-after': '30' } }),
    cause: /limiting how often.*retry in 30 seconds/,
    words: /rate limited/,
  },
  {
    name: '429 with Retry-After as a date',
    make: () =>
      new Response('{}', {
        status: 429,
        headers: { 'retry-after': new Date(Date.now() + 90_000).toUTCString() },
      }),
    cause: /limiting how often.*retry in \d+ seconds/,
    words: /rate limited/,
  },
  {
    name: '429 with no Retry-After',
    make: () => new Response('{}', { status: 429 }),
    cause: /limiting how often.*retry later/,
    words: /rate limited/,
  },
  {
    name: '500 with an HTML error page',
    make: () => new Response(html, { status: 500, headers: { 'content-type': 'text/html' } }),
    cause: /answered 500, a fault at the service/,
    words: /fault of its own/,
  },
  {
    name: '503 with an empty body',
    make: () => new Response(null, { status: 503 }),
    cause: /answered 503, a fault at the service/,
    words: /fault of its own/,
  },
  {
    name: '200 with an HTML page',
    make: () => new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
    cause: /web page instead of data/,
    words: /web page, not data/,
  },
  {
    name: '200 with an empty body',
    make: () => new Response('', { status: 200, headers: { 'content-type': 'application/json' } }),
    cause: /empty body/,
    words: /nothing where data was expected/,
  },
  {
    name: '200 with truncated JSON',
    make: () =>
      new Response(`{"values":[{"id":1,"title":"${CANARY}`, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    cause: /JSON that was cut off/,
    words: /cut off/,
  },
  {
    name: '200 with plain text',
    make: () =>
      new Response(`maintenance ${CANARY}`, { status: 200, headers: { 'content-type': 'text/plain' } }),
    cause: /not JSON/,
  },
  {
    name: '200 with JSON null',
    make: () => new Response('null', { status: 200, headers: { 'content-type': 'application/json' } }),
    cause: /shape this adapter does not understand: the answer itself was/,
    words: /not as expected, so this feature is unavailable/,
  },
  {
    name: '200 with a list where an object belongs, and a value as a canary',
    make: () =>
      new Response(JSON.stringify([CANARY]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    cause: /shape this adapter does not understand/,
    words: /not as expected, so this feature is unavailable/,
  },
  {
    name: '200 with every field renamed',
    make: () =>
      new Response(JSON.stringify({ renamedThing: CANARY, values: CANARY, issues: CANARY }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    cause: /shape this adapter does not understand|answered 200/,
  },
];

/** Failures of the connection itself, as fetch rejects with them. */
export const HOSTILE_FAILURES: { name: string; error: () => Error; cause: RegExp }[] = [
  {
    name: 'a timeout',
    error: () => Object.assign(new Error(`timed out ${CANARY}`), { name: 'TimeoutError' }),
    cause: /timed out/,
  },
  {
    name: 'a refused connection',
    error: () =>
      Object.assign(new Error(`fetch failed ${CANARY}`), {
        cause: Object.assign(new Error(CANARY), { code: 'ECONNREFUSED' }),
      }),
    cause: /ECONNREFUSED/,
  },
  {
    name: 'a refused redirect',
    error: () =>
      Object.assign(new TypeError(`fetch failed ${CANARY}`), { cause: new Error('unexpected redirect') }),
    cause: /redirect/,
  },
];

/** A redirect that arrives as a response, for a fetch that does not refuse it itself. */
export const REDIRECT_RESPONSE: HostileResponse = {
  name: '302 to somewhere else',
  make: () => new Response(null, { status: 302, headers: { location: 'https://tenant-host.example/login' } }),
  cause: /redirect/,
};
