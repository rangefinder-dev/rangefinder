import { JiraMoves, JiraTracker } from '@rangefinder-dev/adapter-jira';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import {
  composeLive,
  type Live,
  type RangefinderConfig,
  RangefinderConfigSchema,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { CONNECTION_REFUSALS } from '@rangefinder-dev/core';
import {
  type AtlassianOAuth,
  type OAuthGrant,
  OAuthRefusedError,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { newKey, openMemoryStore, readKey, type Store } from '@rangefinder-dev/store';
import { describe, expect, test } from 'vitest';
import {
  type FakeAccount,
  fakeJira,
  RANK_FIELD,
  STAGE_TO_STATUS,
  singleProjectSeed,
  TEAM_FIELD,
} from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

const CLOUD = '11111111-2222-3333-4444-555555555555';
const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const ADA_PASSWORD = 'MARKER-ada-account-7f3a';
const BOB_PASSWORD = 'MARKER-bob-account-1d2e';
const SECRET = 'MARKER-client-secret-9c9c';
const accounts: Record<string, FakeAccount> = {
  [`${ADA}:${ADA_PASSWORD}`]: {
    accountId: 'acc-ada',
    displayName: 'Ada Lovelace',
    emailAddress: 'Ada@Example.com',
  },
  [`${BOB}:${BOB_PASSWORD}`]: { accountId: 'acc-bob', displayName: 'Bob Reader', emailAddress: BOB },
  ['other@example.com:x-other-1']: {
    accountId: 'acc-x',
    displayName: 'Someone Else',
    emailAddress: 'other@example.com',
  },
};
const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);

/** An Atlassian that hands out numbered tokens and knows which account each belongs to. */
class FakeAtlassian implements AtlassianOAuth {
  readonly calls: string[] = [];
  readonly codes = new Map<string, string>();
  readonly accessOwner = new Map<string, string>();
  readonly refreshOwner = new Map<string, string>();
  sitesAnswer: string[] = [CLOUD];
  refreshFails: 'refused' | 'down' | null = null;
  expiresInSeconds = 3600;
  #n = 0;

  authorizeUrl(state: string): string {
    return `https://auth.atlassian.com/authorize?state=${state}`;
  }
  async exchange(code: string): Promise<OAuthGrant> {
    this.calls.push('exchange');
    const account = this.codes.get(code);
    if (!account) throw new OAuthRefusedError();
    this.codes.delete(code);
    return this.#mint(account);
  }
  async refresh(refreshToken: string): Promise<OAuthGrant> {
    this.calls.push('refresh');
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (this.refreshFails === 'down')
      throw new PortUnavailableError('tracker', new Error('Atlassian answered 503'));
    const account = this.refreshOwner.get(refreshToken);
    if (this.refreshFails === 'refused' || !account) throw new OAuthRefusedError();
    // Rotating: the one just used stops working.
    this.refreshOwner.delete(refreshToken);
    return this.#mint(account);
  }
  async sites(): Promise<string[]> {
    return this.sitesAnswer;
  }
  async cloudId(): Promise<string> {
    return CLOUD;
  }
  #mint(account: string): OAuthGrant {
    this.#n += 1;
    const grant = {
      accessToken: `MARKER-access-${this.#n}`,
      refreshToken: `MARKER-refresh-${this.#n}`,
      expiresInSeconds: this.expiresInSeconds,
    };
    this.accessOwner.set(grant.accessToken, account);
    this.refreshOwner.set(grant.refreshToken, account);
    return grant;
  }
}

const fileConfig = (oauth: unknown = oauthConfig): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: {
      kind: 'jira',
      baseUrl: 'https://example.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap,
      owningTeamField: TEAM_FIELD,
      defects: {},
      moves: { enabled: true, ...(oauth === null ? {} : { oauth }) },
    },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    admins: [ADA],
    store: { path: '/data/rangefinder-store.db', keyEnv: 'RANGEFINDER_STORE_KEY' },
  });
const oauthConfig = {
  clientId: 'client-id-1',
  clientSecretEnv: 'ATLASSIAN_SECRET',
  cloudId: CLOUD,
  redirectUri: 'https://rf.example/api/connection/oauth/callback',
};

function harness(oauth: unknown = oauthConfig) {
  const config = fileConfig(oauth);
  const store: Store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const now = { at: Date.parse('2026-12-16T09:00:00.000Z') };
  const seen: string[] = [];
  const logged: string[] = [];
  const atlassian = new FakeAtlassian();
  const fake = fakeJira(singleProjectSeed(sampleData()), {
    now: () => now.at,
    accounts,
    transitions: [],
    priorities: ['High'],
    pageSize: 100,
  });
  // Requests to the gateway are answered by the fake Jira as the account the access token belongs to.
  const gateway: string[] = [];
  const viaGateway: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === 'https://api.atlassian.com') {
      gateway.push(`${url.pathname}`);
      const bearer = new Headers(init?.headers).get('authorization') ?? '';
      const account = atlassian.accessOwner.get(bearer.replace('Bearer ', ''));
      if (!bearer.startsWith('Bearer ') || !account) {
        return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } });
      }
      const rest = url.pathname.replace(`/ex/jira/${CLOUD}`, '');
      return fake.fetch(`https://example.atlassian.net${rest}${url.search}`, {
        ...init,
        headers: {
          ...Object.fromEntries(new Headers(init?.headers)),
          authorization: `Basic ${Buffer.from(account).toString('base64')}`,
        },
      });
    }
    return fake.fetch(input, init);
  };
  const env = {
    JIRA_EMAIL: 'bot@example.com',
    JIRA_TOKEN: 'x',
    ATLASSIAN_SECRET: SECRET,
    RANGEFINDER_STORE_KEY: 'unused',
  };
  const composed = composeLive(config, env, { store, logError: (line) => logged.push(line) });
  const live: Live = {
    ...composed,
    deps: () => {
      const deps = composed.deps();
      const tracker = deps.config.tracker;
      if (tracker.kind !== 'jira') return deps;
      const reader = new JiraTracker(
        tracker,
        { email: env.JIRA_EMAIL, token: env.JIRA_TOKEN },
        { fetch: fake.fetch },
      );
      return {
        ...deps,
        tracker: reader,
        trackerMoves: new JiraMoves(tracker, {
          fetch: viaGateway,
          rank: async () => ({ from: RANK_FIELD }),
          names: () => reader.names(),
          ...(deps.trackerMoves?.oauth ? { oauth: atlassian } : {}),
        }),
      };
    },
  };
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const sent = headers['x-test-email'];
      if (!sent) return null;
      return { id: `id-of-${sent}`, name: `Name of ${sent}`, email: sent, emailVerified: true };
    },
  };
  const app = createApp(
    { ...live.deps(), identity, clock: { now: () => new Date(now.at) } },
    { live, moves: { now: () => now.at }, logError: (e) => logged.push(String(e)) },
  );
  const as = (email: string) => ({
    async call(method: string, path: string, body?: unknown) {
      const res = await app.request(path, {
        method,
        headers: {
          'x-test-email': email,
          ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const raw = await res.text();
      seen.push(`${res.status} ${JSON.stringify([...res.headers])} ${raw}`);
      let parsed: unknown = raw;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // a redirect has no body
      }
      // biome-ignore lint/suspicious/noExplicitAny: a body as it arrived; each test says what it expects
      return { status: res.status, location: res.headers.get('location'), body: parsed as any };
    },
  });
  /** The whole sign-in: begun by this person, Atlassian sending the browser back with a code. */
  async function signIn(email: string, account: string, code = `code-${Math.random()}`) {
    const person = as(email);
    const started = await person.call('POST', '/api/connection/oauth/start', {});
    const state = new URL(started.body.redirect).searchParams.get('state') ?? '';
    atlassian.codes.set(code, account);
    return {
      state,
      code,
      done: await person.call('GET', `/api/connection/oauth/callback?code=${code}&state=${state}`),
    };
  }
  const everything = () => [...seen, ...logged, JSON.stringify(store.audit.list(500))].join('\n');
  return { as, signIn, atlassian, store, now, gateway, everything, logged, live };
}

const ADA_ACCOUNT = `${ADA}:${ADA_PASSWORD}`;

describe('connecting with Atlassian', () => {
  test('a sign-in keeps the grant, and what is done with it goes to the gateway as that person', async () => {
    const h = harness();
    const { done } = await h.signIn(ADA, ADA_ACCOUNT);
    expect(done.status).toBe(302);
    expect(done.location).toBe('/connections#connection');
    const seen = await h.as(ADA).call('GET', '/api/connection');
    expect(seen.body).toMatchObject({
      connected: true,
      via: 'oauth',
      displayName: 'Ada Lovelace',
      oauthAvailable: true,
    });
    const checked = await h.as(ADA).call('POST', '/api/connection/test', {});
    expect(checked.body).toMatchObject({ connected: true, via: 'oauth' });
    expect(h.gateway.length).toBeGreaterThan(0);
    expect(h.gateway.every((path) => path.startsWith(`/ex/jira/${CLOUD}/`))).toBe(true);
  });

  test('is not offered, and not possible, without an OAuth app in the config file', async () => {
    const h = harness(null);
    expect((await h.as(ADA).call('GET', '/api/connection')).body.oauthAvailable).toBe(false);
    const started = await h.as(ADA).call('POST', '/api/connection/oauth/start', {});
    expect(started.status).toBe(404);
    expect(started.body.error).toBe('oauth_not_set_up');
  });

  test('keeps nothing for a state issued to another person, used twice, or older than ten minutes', async () => {
    const h = harness();
    const first = await h.as(ADA).call('POST', '/api/connection/oauth/start', {});
    const state = new URL(first.body.redirect).searchParams.get('state') ?? '';
    h.atlassian.codes.set('c1', ADA_ACCOUNT);
    // Bob completes Ada's sign-in.
    const stolen = await h.as(BOB).call('GET', `/api/connection/oauth/callback?code=c1&state=${state}`);
    expect(stolen.location).toBe('/connections?oauth_error=oauth_state#connection');
    expect((await h.as(BOB).call('GET', '/api/connection')).body.connected).toBe(false);
    // The state was used up by that attempt: Ada cannot use it either.
    const late = await h.as(ADA).call('GET', `/api/connection/oauth/callback?code=c1&state=${state}`);
    expect(late.location).toContain('oauth_error=oauth_state');
    // Twice.
    const run = await h.signIn(ADA, ADA_ACCOUNT, 'c2');
    expect(run.done.status).toBe(302);
    const again = await h.as(ADA).call('GET', `/api/connection/oauth/callback?code=c2&state=${run.state}`);
    expect(again.location).toContain('oauth_error=oauth_state');
    // Older than ten minutes.
    await h.as(ADA).call('DELETE', '/api/connection');
    const slow = await h.as(ADA).call('POST', '/api/connection/oauth/start', {});
    const slowState = new URL(slow.body.redirect).searchParams.get('state') ?? '';
    h.atlassian.codes.set('c3', ADA_ACCOUNT);
    h.now.at += 11 * 60_000;
    const old = await h.as(ADA).call('GET', `/api/connection/oauth/callback?code=c3&state=${slowState}`);
    expect(old.location).toContain('oauth_error=oauth_state');
    expect((await h.as(ADA).call('GET', '/api/connection')).body.connected).toBe(false);
  });

  test('keeps nothing when no state, no code or a refused code comes back', async () => {
    const h = harness();
    expect((await h.as(ADA).call('GET', '/api/connection/oauth/callback')).location).toContain('oauth_state');
    const started = await h.as(ADA).call('POST', '/api/connection/oauth/start', {});
    const state = new URL(started.body.redirect).searchParams.get('state') ?? '';
    const noCode = await h.as(ADA).call('GET', `/api/connection/oauth/callback?state=${state}`);
    expect(noCode.location).toContain('oauth_error=oauth_refused');
    const second = await h.as(ADA).call('POST', '/api/connection/oauth/start', {});
    const state2 = new URL(second.body.redirect).searchParams.get('state') ?? '';
    const bad = await h.as(ADA).call('GET', `/api/connection/oauth/callback?code=unknown&state=${state2}`);
    expect(bad.location).toContain('oauth_error=oauth_refused');
    expect((await h.as(ADA).call('GET', '/api/connection')).body.connected).toBe(false);
  });

  test('throws away a grant for a site other than the configured one', async () => {
    const h = harness();
    h.atlassian.sitesAnswer = ['99999999-0000-0000-0000-000000000000'];
    const { done } = await h.signIn(ADA, ADA_ACCOUNT);
    expect(done.location).toContain('oauth_error=oauth_wrong_site');
    expect((await h.as(ADA).call('GET', '/api/connection')).body.connected).toBe(false);
  });

  test('keeps nothing for an account whose email is not the signed-in person’s', async () => {
    const h = harness();
    const { done } = await h.signIn(ADA, 'other@example.com:x-other-1');
    expect(done.location).toContain('oauth_error=email_mismatch');
    expect((await h.as(ADA).call('GET', '/api/connection')).body.connected).toBe(false);
  });

  test('refreshes an access token that has run out, once for two requests, and writes the rotated token first', async () => {
    const h = harness();
    await h.signIn(ADA, ADA_ACCOUNT);
    h.now.at += 2 * 3600_000;
    const [a, b] = await Promise.all([
      h.as(ADA).call('POST', '/api/connection/test', {}),
      h.as(ADA).call('POST', '/api/connection/test', {}),
    ]);
    expect(a.body.connected).toBe(true);
    expect(b.body.connected).toBe(true);
    expect(h.atlassian.calls.filter((c) => c === 'refresh')).toHaveLength(1);
    // The row now holds the rotated refresh token: the next refresh works, the old one never would.
    h.now.at += 2 * 3600_000;
    const next = await h.as(ADA).call('POST', '/api/connection/test', {});
    expect(next.body.connected).toBe(true);
    expect(h.atlassian.calls.filter((c) => c === 'refresh')).toHaveLength(2);
  });

  test('says reconnect when Atlassian refuses the refresh, and nothing is thrown away when it is only down', async () => {
    const h = harness();
    await h.signIn(ADA, ADA_ACCOUNT);
    h.now.at += 2 * 3600_000;
    h.atlassian.refreshFails = 'down';
    const down = await h.as(ADA).call('POST', '/api/connection/test', {});
    expect(down.status).toBe(502);
    expect(down.body.error).toBe('jira_unavailable');
    expect((await h.as(ADA).call('GET', '/api/connection')).body).toMatchObject({
      connected: true,
      needsReconnect: false,
    });
    h.atlassian.refreshFails = 'refused';
    const refused = await h.as(ADA).call('POST', '/api/connection/test', {});
    expect(refused.body).toMatchObject({ connected: false, needsReconnect: true, via: 'oauth' });
  });

  test('says when a sign-in lapses, warns inside two weeks, and using it renews it', async () => {
    const h = harness();
    await h.signIn(ADA, ADA_ACCOUNT);
    const day = 86_400_000;
    const fresh = (await h.as(ADA).call('GET', '/api/connection')).body;
    expect(fresh.lapsesSoon).toBe(false);
    expect(Date.parse(fresh.lapsesAt) - h.now.at).toBe(90 * day);
    h.now.at += 80 * day;
    const soon = (await h.as(ADA).call('GET', '/api/connection')).body;
    expect(soon).toMatchObject({ connected: true, lapsesSoon: true });
    // Using it refreshes the grant, which gives a new refresh token and a new ninety days.
    await h.as(ADA).call('POST', '/api/connection/test', {});
    const renewed = (await h.as(ADA).call('GET', '/api/connection')).body;
    expect(renewed.lapsesSoon).toBe(false);
    expect(Date.parse(renewed.lapsesAt) - h.now.at).toBe(90 * day);
  });

  test('has no end to show once refused, or for a person who has no sign-in', async () => {
    const h = harness();
    expect((await h.as(BOB).call('GET', '/api/connection')).body).toMatchObject({
      lapsesAt: null,
      lapsesSoon: false,
    });
    await h.signIn(ADA, ADA_ACCOUNT);
    h.now.at += 2 * 3600_000;
    h.atlassian.refreshFails = 'refused';
    await h.as(ADA).call('POST', '/api/connection/test', {});
    expect((await h.as(ADA).call('GET', '/api/connection')).body).toMatchObject({
      needsReconnect: true,
      lapsesAt: null,
      lapsesSoon: false,
    });
  });

  test('disconnecting deletes the grant', async () => {
    const h = harness();
    await h.signIn(ADA, ADA_ACCOUNT);
    const gone = await h.as(ADA).call('DELETE', '/api/connection');
    expect(gone.body.connected).toBe(false);
    expect(h.store.people.reveal(`id-of-${ADA}`, 'person-tracker')).toBeNull();
  });

  test('no code, token or secret is in a response, a log line or the history', async () => {
    const h = harness();
    await h.signIn(ADA, ADA_ACCOUNT);
    h.now.at += 2 * 3600_000;
    await h.as(ADA).call('POST', '/api/connection/test', {});
    h.atlassian.refreshFails = 'refused';
    h.now.at += 2 * 3600_000;
    await h.as(ADA).call('POST', '/api/connection/test', {});
    const all = h.everything();
    for (const secret of [SECRET, 'MARKER-access-', 'MARKER-refresh-', ADA_PASSWORD]) {
      expect(all).not.toContain(secret);
    }
    expect(Object.keys(CONNECTION_REFUSALS)).toContain('oauth_state');
  });
});
