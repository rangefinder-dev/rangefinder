import { PortUnavailableError } from '@rangefinder-dev/ports';
import { CANARY, HOSTILE_FAILURES, HOSTILE_RESPONSES, REDIRECT_RESPONSE } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { GitLabConfigSchema } from './config.js';
import { GitLabSourceControl } from './gitlab-source-control.js';

/*
 * First contact with a real GitLab: the answers a fake never gives. Whatever comes back, a read
 * ends as a PortUnavailableError whose words say what kind of answer it was, never a TypeError or a
 * ZodError, and never repeats the token, the address or anything the service said.
 */

const TOKEN = 'glpat-first-contact-secret';
const REPO = 'insurer/claims-service';
const config = GitLabConfigSchema.parse({
  kind: 'gitlab',
  tokenEnv: 'GL_TOKEN',
  repos: [REPO],
  baseUrl: 'https://tenant-host.example/api/v4',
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
  new GitLabSourceControl(config, { token: TOKEN }, { fetch: fetchWith });

describe('GitLab answers badly', () => {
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
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the read-only probe', () => {
  test('"read_api" reads but cannot comment, and the fix names the setting', async () => {
    const found = await make(answering(json({ scopes: ['read_api'] }))).probe();
    expect(found.map((f) => [f.feature, f.verdict])).toEqual([
      ['Read merge requests', 'allowed'],
      ['Comment on merge requests', 'denied'],
    ]);
    expect(found[1]?.fix).toContain('GL_TOKEN');
    expect(found[1]?.fix).toContain('"api"');
  });

  test('"api" can do both', async () => {
    const found = await make(answering(json({ scopes: ['api'] }))).probe();
    expect(found.map((f) => f.verdict)).toEqual(['allowed', 'allowed']);
  });

  test('a token with neither scope cannot read', async () => {
    const found = await make(answering(json({ scopes: ['read_user'] }))).probe();
    expect(found).toHaveLength(1);
    expect(found[0]?.verdict).toBe('denied');
  });

  test.each([
    ['a 404 (an older GitLab)', () => new Response('{}', { status: 404 })],
    ['a 403', () => new Response('{}', { status: 403 })],
    ['a renamed field', json({ scope_list: ['api'] })],
  ])('%s gives "unknown" for commenting, not a guess and not a failure', async (_name, make_) => {
    const found = await make(answering(make_)).probe();
    expect(found[1]?.verdict).toBe('unknown');
  });

  test('a rate limit is an outage in plain words', async () => {
    const cause = await causeOf(
      make(answering(() => new Response('{}', { status: 429, headers: { 'retry-after': '12' } }))).probe(),
    );
    expect(cause).toMatch(/retry in 12 seconds/);
  });
});
