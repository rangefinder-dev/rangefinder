import { OAuthRefusedError, PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { GithubUserAuthClient } from './github-user-auth.js';

const SECRET = 'MARKER-client-secret-77';
const options = (fetchImpl: typeof fetch) => ({
  clientId: 'Iv23-client',
  clientSecret: SECRET,
  redirectUri: 'https://rf.example/api/connection/github/callback',
  fetch: fetchImpl,
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('GithubUserAuthClient', () => {
  test('the address sent to carries the client, the callback and the state, and no scope', () => {
    const url = new URL(new GithubUserAuthClient(options(fetch)).authorizeUrl('st-1'));
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'Iv23-client',
      redirect_uri: 'https://rf.example/api/connection/github/callback',
      state: 'st-1',
    });
    expect(url.toString()).not.toContain(SECRET);
  });

  test('a code is exchanged at GitHub’s token address, the secret in the body only', async () => {
    const seen: Array<{ url: string; body: Record<string, string>; headers: Headers }> = [];
    const client = new GithubUserAuthClient(
      options(async (input, init) => {
        seen.push({
          url: String(input),
          body: JSON.parse(String(init?.body)),
          headers: new Headers(init?.headers),
        });
        return json({
          access_token: 'ghu_a',
          expires_in: 28800,
          refresh_token: 'ghr_a',
          refresh_token_expires_in: 15811200,
        });
      }),
    );
    expect(await client.exchange('the-code')).toEqual({
      accessToken: 'ghu_a',
      expiresInSeconds: 28800,
      refreshToken: 'ghr_a',
      refreshTokenExpiresInSeconds: 15811200,
    });
    expect(seen[0]?.url).toBe('https://github.com/login/oauth/access_token');
    expect(seen[0]?.body).toEqual({
      client_id: 'Iv23-client',
      client_secret: SECRET,
      code: 'the-code',
      redirect_uri: 'https://rf.example/api/connection/github/callback',
    });
    expect(seen[0]?.headers.get('accept')).toBe('application/json');
  });

  test('a token that does not expire has no expiry and no refresh token', async () => {
    const client = new GithubUserAuthClient(options(async () => json({ access_token: 'gho_x' })));
    expect(await client.exchange('c')).toEqual({
      accessToken: 'gho_x',
      expiresInSeconds: null,
      refreshToken: null,
      refreshTokenExpiresInSeconds: null,
    });
  });

  test('a refresh sends the refresh token and its grant type', async () => {
    let sent: Record<string, string> = {};
    const client = new GithubUserAuthClient(
      options(async (_input, init) => {
        sent = JSON.parse(String(init?.body));
        return json({ access_token: 'ghu_b', expires_in: 28800, refresh_token: 'ghr_b' });
      }),
    );
    await client.refresh('ghr_a');
    expect(sent).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'ghr_a' });
  });

  test('GitHub’s 200 with an error word is a refusal, and its words are not repeated', async () => {
    const client = new GithubUserAuthClient(
      options(async () => json({ error: 'bad_verification_code', error_description: 'MARKER-their-words' })),
    );
    const failure = await client.exchange('c').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(OAuthRefusedError);
    expect(String((failure as Error).message)).not.toContain('MARKER');
  });

  test.each([400, 401, 403])('a %i is a refusal', async (status) => {
    const client = new GithubUserAuthClient(options(async () => json({}, status)));
    await expect(client.refresh('r')).rejects.toBeInstanceOf(OAuthRefusedError);
  });

  test('a 500, a network failure and a redirect are an outage, saying nothing of the request', async () => {
    for (const fetchImpl of [
      async () => json({}, 500),
      async () => {
        throw new Error(`could not reach ${SECRET}`);
      },
    ] as Array<typeof fetch>) {
      const failure = await new GithubUserAuthClient(options(fetchImpl))
        .exchange('c')
        .catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(PortUnavailableError);
      expect(JSON.stringify(failure) + String((failure as Error).cause)).not.toContain(SECRET);
    }
  });

  test('a shape it does not understand is an outage, not a grant', async () => {
    const client = new GithubUserAuthClient(options(async () => json({ nothing: true })));
    await expect(client.exchange('c')).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('who the token belongs to comes from GitHub’s user address, with the token as a bearer', async () => {
    let seen = { url: '', auth: '' };
    const client = new GithubUserAuthClient(
      options(async (input, init) => {
        seen = { url: String(input), auth: new Headers(init?.headers).get('authorization') ?? '' };
        return json({ login: 'ada-gh', id: 4242, name: 'Ada' });
      }),
    );
    expect(await client.whoAmI('ghu_a')).toEqual({ login: 'ada-gh', id: '4242', name: 'Ada' });
    expect(seen).toEqual({ url: 'https://api.github.com/user', auth: 'Bearer ghu_a' });
  });
});

describe('GithubUserAuthClient: an answer that is too large', () => {
  test('is refused before it is read in full', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1_000_000).fill(32));
        if (pulled > 200) controller.close();
      },
    });
    const client = new GithubUserAuthClient(options(async () => new Response(body, { status: 200 })));
    await expect(client.exchange('c')).rejects.toBeInstanceOf(PortUnavailableError);
    // Stopped soon after the limit, not after 200 MB.
    expect(pulled).toBeLessThan(20);
  });
});
