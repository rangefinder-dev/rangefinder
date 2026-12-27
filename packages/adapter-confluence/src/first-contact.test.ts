import { PortUnavailableError } from '@rangefinder-dev/ports';
import { CANARY, HOSTILE_FAILURES, HOSTILE_RESPONSES, REDIRECT_RESPONSE } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { ConfluenceConfigSchema } from './config.js';
import { ConfluenceDocuments } from './confluence-documents.js';

/*
 * First contact with a real Confluence: the answers a fake never gives. Whatever comes back, a read
 * ends as a PortUnavailableError whose words say what kind of answer it was, never a TypeError or a
 * ZodError, and never repeats the token, the address or anything the service said.
 */

const TOKEN = 'conf-first-contact-secret';
const BASE = 'https://tenant-host.example';
const config = ConfluenceConfigSchema.parse({
  kind: 'confluence',
  baseUrl: BASE,
  emailEnv: 'CE',
  tokenEnv: 'CT',
  allowedSpaces: ['ONE', 'TWO'],
});
const link = `${BASE}/wiki/spaces/ONE/pages/101`;

const answering = (make: () => Response): typeof fetch => (async () => make()) as unknown as typeof fetch;
const failing = (error: () => Error): typeof fetch =>
  (async () => {
    throw error();
  }) as unknown as typeof fetch;
const make = (fetchWith: typeof fetch) =>
  new ConfluenceDocuments(config, { email: 'bot@tenant-host.example', token: TOKEN }, { fetch: fetchWith });

async function causeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(PortUnavailableError);
    return ((error as PortUnavailableError).cause as Error).message;
  }
  throw new Error('it did not fail');
}

function leaks(text: string): void {
  for (const secret of [TOKEN, 'tenant-host', CANARY]) expect(text).not.toContain(secret);
}

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Confluence answers badly', () => {
  for (const hostile of HOSTILE_RESPONSES) {
    // Confluence's wording for its own refusals and faults is its own; the kinds of answer are the same.
    const wanted =
      hostile.name.startsWith('401') ||
      hostile.name.startsWith('403') ||
      hostile.name.startsWith('500') ||
      hostile.name.startsWith('503')
        ? /status (401|403|500|503)|web page|CAPTCHA/
        : hostile.cause;
    test(`${hostile.name}: a specific cause, and nothing leaked`, async () => {
      const cause = await causeOf(make(answering(hostile.make)).fetchPage(link));
      expect(cause).toMatch(wanted);
      leaks(cause);
    });
  }

  test(REDIRECT_RESPONSE.name, async () => {
    const cause = await causeOf(make(answering(REDIRECT_RESPONSE.make)).fetchPage(link));
    expect(cause).toMatch(/status 302/);
    leaks(cause);
  });

  for (const failure of HOSTILE_FAILURES) {
    test(`${failure.name}: a specific cause, and nothing leaked`, async () => {
      const cause = await causeOf(make(failing(failure.error)).fetchPage(link));
      expect(cause).toMatch(failure.cause);
      leaks(cause);
    });
  }

  test('a 404 with a web page is a wrong address, not a missing page', async () => {
    const cause = await causeOf(
      make(
        answering(
          () => new Response('<html>nope</html>', { status: 404, headers: { 'content-type': 'text/html' } }),
        ),
      ).fetchPage(link),
    );
    expect(cause).toMatch(/web page instead of data.*documents\.baseUrl/);
  });

  test('a 404 with JSON is a page that is not there', async () => {
    await expect(make(answering(json({}, 404))).fetchPage(link)).rejects.toThrow(/not_found|not found/i);
  });

  test('a page with a renamed field names the field, and none of its value', async () => {
    const cause = await causeOf(
      make(
        answering(json({ id: '101', title: CANARY, spaceId: '9', bodyRenamed: { storage: { value: 'x' } } })),
      ).fetchPage(link),
    );
    expect(cause).toMatch(/shape this adapter does not understand: body was/);
    leaks(cause);
  });

  test('a space that answers without its key is a shape problem, not "space not allowed"', async () => {
    let call = 0;
    const cause = await causeOf(
      make(
        answering(() => {
          call += 1;
          return call === 1
            ? json({ id: '101', title: 't', spaceId: '9', body: { storage: { value: '<p>x</p>' } } })()
            : json({ keyRenamed: 'ONE' })();
        }),
      ).fetchPage(link),
    );
    expect(cause).toMatch(/shape this adapter does not understand: key was/);
  });

  test('a 429 gives the wait', async () => {
    const cause = await causeOf(
      make(answering(() => new Response('{}', { status: 429, headers: { 'retry-after': '45' } }))).fetchPage(
        link,
      ),
    );
    expect(cause).toMatch(/limiting how often.*retry in 45 seconds/);
  });
});

describe('the read-only probe', () => {
  test('all the allowed spaces visible', async () => {
    const found = await make(answering(json({ results: [{ key: 'ONE' }, { key: 'TWO' }] }))).probe();
    expect(found).toHaveLength(1);
    expect(found[0]?.verdict).toBe('allowed');
  });

  test('a space the account cannot see is named, with the setting to fix', async () => {
    const found = await make(answering(json({ results: [{ key: 'ONE' }] }))).probe();
    expect(found[0]?.verdict).toBe('denied');
    expect(found[0]?.words).toContain('TWO');
    expect(found[0]?.fix).toContain('documents.allowedSpaces');
  });

  test('a renamed field is a shape cause naming it', async () => {
    const cause = await causeOf(make(answering(json({ items: [] }))).probe());
    expect(cause).toMatch(/shape this adapter does not understand: results was/);
  });

  test('only reads', async () => {
    const methods: string[] = [];
    const watching = (async (_input: unknown, init?: RequestInit) => {
      methods.push(init?.method ?? 'GET');
      return json({ results: [] })();
    }) as unknown as typeof fetch;
    await make(watching).probe();
    expect(new Set(methods)).toEqual(new Set(['GET']));
  });
});
