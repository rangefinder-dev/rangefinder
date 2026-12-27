import { PortUnavailableError } from '@rangefinder-dev/ports';
import { CANARY, HOSTILE_FAILURES, HOSTILE_RESPONSES, REDIRECT_RESPONSE } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';

/*
 * First contact with a real GitHub: the answers a fake never gives. Whatever comes back, a read
 * ends as a PortUnavailableError whose words say what kind of answer it was, never a TypeError or a
 * ZodError, and never repeats the token, the address or anything the service said.
 */

const TOKEN = 'ghp_first-contact-secret';
const REPO = 'insurer/claims-service';
const config = GitHubConfigSchema.parse({
  kind: 'github',
  tokenEnv: 'GH_TOKEN',
  repos: [REPO],
  apiUrl: 'https://tenant-host.example/api/v3',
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
  new GitHubSourceControl(config, { token: TOKEN }, { fetch: fetchWith });

describe('GitHub answers badly', () => {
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

describe('GitHub specifics', () => {
  test('a token that single sign-on has not authorised is said so, without the address GitHub gave', async () => {
    const cause = await causeOf(
      make(
        answering(
          () =>
            new Response('{}', {
              status: 403,
              headers: {
                'x-github-sso':
                  'required; url=https://tenant-host.example/orgs/x/sso?authorization_request=CANARY',
              },
            }),
        ),
      ).getPullRequest(REPO, 42),
    );
    expect(cause).toMatch(/single sign-on, and this token has not been authorised/);
    leaks(cause);
  });

  test('the permission GitHub says a refused request needed is named', async () => {
    const cause = await causeOf(
      make(
        answering(
          () =>
            new Response('{}', {
              status: 403,
              headers: { 'x-accepted-github-permissions': 'pull_requests=write' },
            }),
        ),
      ).getPullRequest(REPO, 42),
    );
    expect(cause).toMatch(/the token or app needs: pull_requests=write/);
  });

  test('a header that is not a list of permissions is ignored', async () => {
    const cause = await causeOf(
      make(
        answering(
          () => new Response('{}', { status: 403, headers: { 'x-accepted-github-permissions': '<script>' } }),
        ),
      ).getPullRequest(REPO, 42),
    );
    expect(cause).toBe('GitHub answered 403');
  });

  test('the primary rate limit gives the time it ends', async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 600);
    const cause = await causeOf(
      make(
        answering(
          () =>
            new Response('{}', {
              status: 403,
              headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset },
            }),
        ),
      ).getPullRequest(REPO, 42),
    );
    expect(cause).toMatch(/limiting how often.*retry after 20\d\d-/);
  });

  describe('the read-only probe', () => {
    test('a classic token with "repo" can comment', async () => {
      const found = await make(
        answering(
          json({ private: true, permissions: { pull: true } }, { 'x-oauth-scopes': 'repo, read:org' }),
        ),
      ).probe();
      expect(found.map((f) => [f.feature, f.verdict])).toEqual([
        ['Read pull requests', 'allowed'],
        ['Comment on pull requests', 'allowed'],
      ]);
    });

    test('a classic token without "repo" can read but not comment, and the fix names the setting', async () => {
      const found = await make(answering(json({ private: true }, { 'x-oauth-scopes': 'read:user' }))).probe();
      const comment = found.find((f) => f.feature.startsWith('Comment'));
      expect(comment?.verdict).toBe('denied');
      expect(comment?.fix).toContain('GH_TOKEN');
    });

    test('"public_repo" is enough only for a public repository', async () => {
      const header = { 'x-oauth-scopes': 'public_repo' };
      const pub = await make(answering(json({ private: false }, header))).probe();
      const priv = await make(answering(json({ private: true }, header))).probe();
      expect(pub[1]?.verdict).toBe('allowed');
      expect(priv[1]?.verdict).toBe('denied');
    });

    test('a fine-grained token does not say, so commenting is "unknown", not guessed', async () => {
      const found = await make(answering(json({ private: true, permissions: { pull: true } }))).probe();
      expect(found[1]?.verdict).toBe('unknown');
      expect(found[1]?.fix).toMatch(/Pull requests/);
    });

    test('no read access is denied', async () => {
      const found = await make(answering(json({ permissions: { pull: false } }))).probe();
      expect(found[0]?.verdict).toBe('denied');
    });

    test('a repository that is not there is denied, naming the setting', async () => {
      const found = await make(answering(() => new Response('{}', { status: 404 }))).probe();
      expect(found[0]?.verdict).toBe('denied');
      expect(found[0]?.fix).toContain('sourceControl.repos');
    });

    test('a hostile answer to the probe is an outage with the same words as any other read', async () => {
      const cause = await causeOf(make(answering(() => new Response('', { status: 200 }))).probe());
      expect(cause).toMatch(/empty body/);
    });

    test('only reads', async () => {
      const methods: string[] = [];
      const watching = (async (_input: unknown, init?: RequestInit) => {
        methods.push(init?.method ?? 'GET');
        return json({ private: false }, { 'x-oauth-scopes': 'repo' })();
      }) as unknown as typeof fetch;
      await make(watching).probe();
      expect(new Set(methods)).toEqual(new Set(['GET']));
    });
  });
});
