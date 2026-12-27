import { PortUnavailableError } from '@rangefinder-dev/ports';
import { CANARY, HOSTILE_FAILURES, HOSTILE_RESPONSES, REDIRECT_RESPONSE } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { BitbucketSourceControl } from './bitbucket-source-control.js';
import { BitbucketConfigSchema } from './config.js';

/*
 * First contact with a real Bitbucket: the answers a fake never gives. Whatever comes back, a read
 * ends as a PortUnavailableError whose words say what kind of answer it was, never a TypeError or a
 * ZodError, and never repeats the token, the address or anything the service said.
 */

const TOKEN = 'bbat-first-contact-secret';
const REPO = 'insurer/claims-service';
const config = BitbucketConfigSchema.parse({
  kind: 'bitbucket',
  tokenEnv: 'BB_TOKEN',
  repos: [REPO],
  baseUrl: 'https://tenant-host.example/2.0',
});

const answering = (make: () => Response): typeof fetch => (async () => make()) as unknown as typeof fetch;
const failing = (error: () => Error): typeof fetch =>
  (async () => {
    throw error();
  }) as unknown as typeof fetch;

async function causeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(PortUnavailableError);
    const cause = (error as PortUnavailableError).cause;
    expect(cause).toBeInstanceOf(Error);
    return (cause as Error).message;
  }
  throw new Error('it did not fail');
}

function leaks(text: string): void {
  for (const secret of [TOKEN, 'tenant-host', CANARY]) expect(text).not.toContain(secret);
}

const make = (fetchWith: typeof fetch) =>
  new BitbucketSourceControl(config, { token: TOKEN }, { fetch: fetchWith });

describe('Bitbucket answers badly', () => {
  for (const hostile of HOSTILE_RESPONSES) {
    test(`${hostile.name}: a specific cause, and nothing leaked`, async () => {
      const cause = await causeOf(make(answering(hostile.make)).getPullRequest(REPO, 42));
      expect(cause).toMatch(hostile.cause);
      leaks(cause);
    });
  }

  test(REDIRECT_RESPONSE.name, async () => {
    const cause = await causeOf(make(answering(REDIRECT_RESPONSE.make)).getPullRequest(REPO, 42));
    expect(cause).toMatch(REDIRECT_RESPONSE.cause);
    leaks(cause);
  });

  for (const failure of HOSTILE_FAILURES) {
    test(`${failure.name}: a specific cause, and nothing leaked`, async () => {
      const cause = await causeOf(make(failing(failure.error)).getPullRequest(REPO, 42));
      expect(cause).toMatch(failure.cause);
      leaks(cause);
    });
  }

  test('every other read fails the same way, not with a stack', async () => {
    const reader = make(
      answering(() => new Response('<html>{', { status: 200, headers: { 'content-type': 'text/html' } })),
    );
    for (const read of [
      () => reader.checkRepo(REPO),
      () => reader.whoAmI(),
      () => reader.listChangedFiles(REPO, 42),
    ]) {
      const cause = await causeOf(read());
      expect(cause).toMatch(/web page instead of data/);
      leaks(cause);
    }
  });
});

const json =
  (body: unknown, headers: Record<string, string> = {}, status = 200) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });

describe('the read-only probe', () => {
  test('"pullrequest:write" can comment', async () => {
    const found = await make(
      answering(json({}, { 'x-oauth-scopes': 'repository, pullrequest:write' })),
    ).probe();
    expect(found.map((f) => f.verdict)).toEqual(['allowed', 'allowed']);
  });

  test('"pullrequest" alone reads but cannot comment', async () => {
    const found = await make(answering(json({}, { 'x-oauth-scopes': 'repository, pullrequest' }))).probe();
    expect(found[1]?.verdict).toBe('denied');
    expect(found[1]?.fix).toContain('BB_TOKEN');
  });

  test('no scopes header gives "unknown", not a guess', async () => {
    const found = await make(answering(json({}))).probe();
    expect(found[1]?.verdict).toBe('unknown');
  });

  test('a repository that is not there is denied, naming the setting', async () => {
    const found = await make(answering(() => new Response('{}', { status: 404 }))).probe();
    expect(found[0]?.fix).toContain('sourceControl.repos');
  });

  test('a fault at the service is an outage in plain words', async () => {
    const cause = await causeOf(make(answering(() => new Response('', { status: 502 }))).probe());
    expect(cause).toMatch(/answered 502, a fault at the service/);
  });
});
