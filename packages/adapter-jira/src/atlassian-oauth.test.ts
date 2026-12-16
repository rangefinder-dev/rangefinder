import { OAuthRefusedError, PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { AtlassianOAuthClient, atlassianGateway, BASE_SCOPES } from './atlassian-oauth.js';

const SECRET = 'MARKER-client-secret-77aa';
const options = {
  clientId: 'client-1',
  clientSecret: SECRET,
  redirectUri: 'https://rf.example/api/connection/oauth/callback',
  extraScopes: ['write:issue:jira-software'],
  siteUrl: 'https://rf.atlassian.net',
};

function client(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const oauth = new AtlassianOAuthClient({
    ...options,
    fetch: async (input, init) => {
      requests.push({ url: String(input), init: init ?? {} });
      return answer(String(input), init ?? {});
    },
  });
  return { oauth, requests };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Atlassian OAuth (3LO)', () => {
  test('sends the browser to Atlassian with the audience, scopes, callback and state', () => {
    const url = new URL(client(() => json(200, {})).oauth.authorizeUrl('st-1'));
    expect(url.origin + url.pathname).toBe('https://auth.atlassian.com/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      audience: 'api.atlassian.com',
      client_id: 'client-1',
      scope: `${BASE_SCOPES.join(' ')} write:issue:jira-software`,
      redirect_uri: options.redirectUri,
      state: 'st-1',
      response_type: 'code',
      prompt: 'consent',
    });
    expect(url.toString()).not.toContain(SECRET);
  });

  test('exchanges a code and refreshes a token at the token address, the secret in the body only', async () => {
    const { oauth, requests } = client(() =>
      json(200, { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 }),
    );
    expect(await oauth.exchange('the-code')).toEqual({
      accessToken: 'AT',
      refreshToken: 'RT',
      expiresInSeconds: 3600,
    });
    expect(await oauth.refresh('old-RT')).toEqual({
      accessToken: 'AT',
      refreshToken: 'RT',
      expiresInSeconds: 3600,
    });
    expect(requests.map((r) => r.url)).toEqual(Array(2).fill('https://auth.atlassian.com/oauth/token'));
    expect(JSON.parse(String(requests[0]?.init.body))).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: options.redirectUri,
      client_id: 'client-1',
      client_secret: SECRET,
    });
    expect(JSON.parse(String(requests[1]?.init.body))).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'old-RT',
    });
    expect(requests.every((r) => r.init.redirect === 'error')).toBe(true);
    expect(JSON.stringify(requests.map((r) => r.init.headers))).not.toContain(SECRET);
  });

  test('a grant Atlassian will not take is a refusal; an outage or an odd answer is not', async () => {
    for (const status of [400, 401, 403]) {
      await expect(
        client(() => json(status, { error: 'invalid_grant' })).oauth.refresh('x'),
      ).rejects.toBeInstanceOf(OAuthRefusedError);
    }
    for (const answer of [json(503, {}), json(200, { access_token: 'AT' })]) {
      const failure = await client(() => answer)
        .oauth.refresh('x')
        .catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(PortUnavailableError);
      expect(String((failure as Error).cause)).not.toContain(SECRET);
    }
    const down = await new AtlassianOAuthClient({
      ...options,
      fetch: async () => {
        throw new TypeError(`fetch failed for client_secret=${SECRET}`);
      },
    })
      .refresh('x')
      .catch((e: unknown) => e);
    expect(down).toBeInstanceOf(PortUnavailableError);
    expect(`${(down as Error).message} ${String((down as Error).cause)}`).not.toContain(SECRET);
  });

  test('lists the ids of the sites a token covers, sending the token to Atlassian only', async () => {
    const { oauth, requests } = client(() =>
      json(200, [{ id: 'cloud-1', name: 'A', url: 'https://a.example' }]),
    );
    expect(await oauth.sites('AT')).toEqual(['cloud-1']);
    expect(requests[0]?.url).toBe('https://api.atlassian.com/oauth/token/accessible-resources');
    expect(new Headers(requests[0]?.init.headers).get('authorization')).toBe('Bearer AT');
  });

  test('requests made with a grant go to the gateway for the one site', () => {
    expect(atlassianGateway('abc')).toBe('https://api.atlassian.com/ex/jira/abc');
  });
});

describe('the site id', () => {
  const ID = '11111111-2222-3333-4444-555555555555';

  test('a configured id is used as it is, and the site is not asked', async () => {
    const { oauth, requests } = client(() => new Response('{}'));
    const configured = new AtlassianOAuthClient({ ...options, cloudId: ID });
    expect(await configured.cloudId()).toBe(ID);
    expect(requests).toEqual([]);
    void oauth;
  });

  test('otherwise it is read from the configured site, once, with no credential and no redirect', async () => {
    const { oauth, requests } = client(() => Response.json({ cloudId: ID }));
    expect(await oauth.cloudId()).toBe(ID);
    expect(await oauth.cloudId()).toBe(ID);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://rf.atlassian.net/_edge/tenant_info');
    expect(new Headers(requests[0]?.init.headers).get('authorization')).toBeNull();
    expect(requests[0]?.init.redirect).toBe('error');
  });

  test('an answer that is not an id, or no answer, is an outage that is tried again next time', async () => {
    let answer: () => Response = () => Response.json({ cloudId: 'not an id!' });
    const { oauth } = client(() => answer());
    await expect(oauth.cloudId()).rejects.toBeInstanceOf(PortUnavailableError);
    answer = () => new Response('nope', { status: 404 });
    await expect(oauth.cloudId()).rejects.toBeInstanceOf(PortUnavailableError);
    answer = () => Response.json({ cloudId: ID });
    expect(await oauth.cloudId()).toBe(ID);
  });
});
