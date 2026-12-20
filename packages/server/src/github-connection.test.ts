import {
  composeLive,
  type Live,
  type RangefinderConfig,
  RangefinderConfigSchema,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { GITHUB_REFUSALS, type User } from '@rangefinder-dev/core';
import {
  type GithubAccount,
  type GithubGrant,
  type GithubUserAuth,
  OAuthRefusedError,
  PortUnavailableError,
  type SourceControl,
} from '@rangefinder-dev/ports';
import { newKey, openMemoryStore, readKey, type Store } from '@rangefinder-dev/store';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';
import { GithubConnections } from './github-connection.js';

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';

/** A GitHub that hands out numbered tokens, rotating the refresh token, and knows whose each is. */
class FakeGithub implements GithubUserAuth {
  readonly calls: string[] = [];
  readonly codes = new Map<string, string>();
  readonly accessOwner = new Map<string, string>();
  readonly refreshOwner = new Map<string, string>();
  refreshFails: 'refused' | 'down' | null = null;
  userFails: 'refused' | 'down' | null = null;
  expiresInSeconds: number | null = 28_800;
  refreshExpiresInSeconds: number | null = 15_811_200;
  #n = 0;

  authorizeUrl(state: string): string {
    return `https://github.com/login/oauth/authorize?state=${state}`;
  }
  async exchange(code: string): Promise<GithubGrant> {
    this.calls.push('exchange');
    const login = this.codes.get(code);
    if (!login) throw new OAuthRefusedError();
    this.codes.delete(code);
    return this.#mint(login);
  }
  async refresh(refreshToken: string): Promise<GithubGrant> {
    this.calls.push('refresh');
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (this.refreshFails === 'down') throw new PortUnavailableError('source-control', new Error('down'));
    const login = this.refreshOwner.get(refreshToken);
    if (this.refreshFails === 'refused' || !login) throw new OAuthRefusedError();
    this.refreshOwner.delete(refreshToken);
    return this.#mint(login);
  }
  async whoAmI(accessToken: string): Promise<GithubAccount> {
    this.calls.push('whoAmI');
    if (this.userFails === 'down') throw new PortUnavailableError('source-control', new Error('down'));
    const login = this.accessOwner.get(accessToken);
    if (this.userFails === 'refused' || !login) throw new OAuthRefusedError();
    return { login, id: String(login.length + 1000), name: null };
  }
  #mint(login: string): GithubGrant {
    this.#n += 1;
    const grant: GithubGrant = {
      accessToken: `MARKER-gh-access-${this.#n}`,
      expiresInSeconds: this.expiresInSeconds,
      refreshToken: this.expiresInSeconds === null ? null : `MARKER-gh-refresh-${this.#n}`,
      refreshTokenExpiresInSeconds: this.expiresInSeconds === null ? null : this.refreshExpiresInSeconds,
    };
    this.accessOwner.set(grant.accessToken, login);
    if (grant.refreshToken) this.refreshOwner.set(grant.refreshToken, login);
    return grant;
  }
}

const config = (): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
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

function harness(options: { withAuth?: boolean } = {}) {
  const withAuth = options.withAuth ?? true;
  const store: Store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const now = { at: Date.parse('2026-12-17T09:00:00.000Z') };
  const seen: string[] = [];
  const logged: string[] = [];
  const github = new FakeGithub();
  const composed = composeLive(
    config(),
    { RANGEFINDER_STORE_KEY: 'unused' },
    { store, logError: (l) => logged.push(l) },
  );
  const live: Live = {
    ...composed,
    deps: () => ({ ...composed.deps(), ...(withAuth ? { githubUserAuth: github } : {}) }),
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
  async function signIn(email: string, login: string, code = `code-${Math.random()}`) {
    const person = as(email);
    const started = await person.call('POST', '/api/connection/github/start', {});
    const state = new URL(started.body.redirect).searchParams.get('state') ?? '';
    github.codes.set(code, login);
    return {
      state,
      code,
      done: await person.call('GET', `/api/connection/github/callback?code=${code}&state=${state}`),
    };
  }
  const everything = () => [...seen, ...logged, JSON.stringify(store.audit.list(500))].join('\n');
  const connections = new GithubConnections(live, { now: () => now.at });
  const deps = () => live.deps();
  return { as, signIn, github, store, now, everything, connections, deps };
}

describe('connecting with GitHub', () => {
  test('a sign-in keeps the login, and the page sees no token', async () => {
    const h = harness();
    const { done } = await h.signIn(ADA, 'ada-gh');
    expect(done.status).toBe(302);
    expect(done.location).toBe('/connections#github');
    const seen = await h.as(ADA).call('GET', '/api/connection/github');
    expect(seen.body).toMatchObject({
      available: true,
      connected: true,
      login: 'ada-gh',
      needsReconnect: false,
    });
    expect(seen.body.lapsesAt).toBe(new Date(h.now.at + 15_811_200 * 1000).toISOString());
    expect(seen.body.lapsesSoon).toBe(false);
    expect(h.everything()).not.toContain('MARKER-gh-');
  });

  test('a person who has not connected is told so, and someone else is not told who has', async () => {
    const h = harness();
    await h.signIn(ADA, 'ada-gh');
    const bob = await h.as(BOB).call('GET', '/api/connection/github');
    expect(bob.body).toMatchObject({ available: true, connected: false, login: null, connectedPeople: null });
    const ada = await h.as(ADA).call('GET', '/api/connection/github');
    expect(ada.body.connectedPeople).toBe(1);
  });

  test('without a GitHub App in the config there is nothing to connect', async () => {
    const h = harness({ withAuth: false });
    const seen = await h.as(ADA).call('GET', '/api/connection/github');
    expect(seen.body).toMatchObject({ available: false, connected: false });
    const started = await h.as(ADA).call('POST', '/api/connection/github/start', {});
    expect(started.status).toBe(404);
    expect(started.body.error).toBe('not_set_up');
  });

  test('/api/me says sign-in is there only where it is set up', async () => {
    expect((await harness().as(ADA).call('GET', '/api/me')).body.githubSignIn).toBe(true);
    expect(
      (await harness({ withAuth: false }).as(ADA).call('GET', '/api/me')).body.githubSignIn,
    ).toBeUndefined();
  });

  test('a state is good once, for the person it was issued to', async () => {
    const h = harness();
    const first = await h.signIn(ADA, 'ada-gh', 'code-one');
    expect(first.done.status).toBe(302);
    h.github.codes.set('code-two', 'ada-gh');
    const again = await h
      .as(ADA)
      .call('GET', `/api/connection/github/callback?code=code-two&state=${first.state}`);
    expect(again.location).toBe('/connections?github_error=oauth_state#github');
    // A state issued to Ada, used by Bob.
    const started = await h.as(ADA).call('POST', '/api/connection/github/start', {});
    const state = new URL(started.body.redirect).searchParams.get('state') ?? '';
    h.github.codes.set('code-three', 'bob-gh');
    const stolen = await h
      .as(BOB)
      .call('GET', `/api/connection/github/callback?code=code-three&state=${state}`);
    expect(stolen.location).toBe('/connections?github_error=oauth_state#github');
    expect((await h.as(BOB).call('GET', '/api/connection/github')).body.connected).toBe(false);
  });

  test('a state that took too long is refused', async () => {
    const h = harness();
    const started = await h.as(ADA).call('POST', '/api/connection/github/start', {});
    const state = new URL(started.body.redirect).searchParams.get('state') ?? '';
    h.now.at += 11 * 60_000;
    h.github.codes.set('late', 'ada-gh');
    const late = await h.as(ADA).call('GET', `/api/connection/github/callback?code=late&state=${state}`);
    expect(late.location).toBe('/connections?github_error=oauth_state#github');
  });

  test('a code GitHub refuses, or none at all, keeps nothing and says so in our words', async () => {
    const h = harness();
    const started = await h.as(ADA).call('POST', '/api/connection/github/start', {});
    const state = new URL(started.body.redirect).searchParams.get('state') ?? '';
    const refused = await h.as(ADA).call('GET', `/api/connection/github/callback?code=nope&state=${state}`);
    expect(refused.location).toBe('/connections?github_error=oauth_refused#github');
    const second = await h.as(ADA).call('POST', '/api/connection/github/start', {});
    const state2 = new URL(second.body.redirect).searchParams.get('state') ?? '';
    const denied = await h.as(ADA).call('GET', `/api/connection/github/callback?state=${state2}`);
    expect(denied.location).toBe('/connections?github_error=oauth_refused#github');
    expect((await h.as(ADA).call('GET', '/api/connection/github')).body.connected).toBe(false);
  });

  test('GitHub being down keeps nothing, and its own words are never repeated', async () => {
    const h = harness();
    h.github.userFails = 'down';
    const { done } = await h.signIn(ADA, 'ada-gh');
    expect(done.location).toBe('/connections?github_error=github_unavailable#github');
    expect((await h.as(ADA).call('GET', '/api/connection/github')).body.connected).toBe(false);
  });

  test('a token that expires is renewed before it is used, once, even when asked together', async () => {
    const h = harness();
    await h.signIn(ADA, 'ada-gh');
    h.now.at += 8 * 3600_000;
    const [a, b] = await Promise.all([
      h.as(ADA).call('POST', '/api/connection/github/test', {}),
      h.as(ADA).call('POST', '/api/connection/github/test', {}),
    ]);
    expect(a.body).toMatchObject({ connected: true, login: 'ada-gh' });
    expect(b.body).toMatchObject({ connected: true });
    expect(h.github.calls.filter((c) => c === 'refresh')).toHaveLength(1);
    // The new refresh token is the one kept: renewing again works.
    h.now.at += 8 * 3600_000;
    const next = await h.as(ADA).call('POST', '/api/connection/github/test', {});
    expect(next.body.connected).toBe(true);
    expect(h.github.calls.filter((c) => c === 'refresh')).toHaveLength(2);
  });

  test('a refused renewal is remembered: connect again, with one click', async () => {
    const h = harness();
    await h.signIn(ADA, 'ada-gh');
    h.now.at += 8 * 3600_000;
    h.github.refreshFails = 'refused';
    const tested = await h.as(ADA).call('POST', '/api/connection/github/test', {});
    expect(tested.body).toMatchObject({ connected: false, needsReconnect: true, login: 'ada-gh' });
    h.github.refreshFails = null;
    const { done } = await h.signIn(ADA, 'ada-gh');
    expect(done.location).toBe('/connections#github');
    expect((await h.as(ADA).call('GET', '/api/connection/github')).body).toMatchObject({
      connected: true,
      needsReconnect: false,
    });
  });

  test('GitHub being down while renewing marks nothing', async () => {
    const h = harness();
    await h.signIn(ADA, 'ada-gh');
    h.now.at += 8 * 3600_000;
    h.github.refreshFails = 'down';
    const tested = await h.as(ADA).call('POST', '/api/connection/github/test', {});
    expect(tested.status).toBe(502);
    expect(tested.body.error).toBe('github_unavailable');
    expect((await h.as(ADA).call('GET', '/api/connection/github')).body.needsReconnect).toBe(false);
  });

  test('a token GitHub refuses at the check is remembered as ended', async () => {
    const h = harness();
    await h.signIn(ADA, 'ada-gh');
    h.github.userFails = 'refused';
    const tested = await h.as(ADA).call('POST', '/api/connection/github/test', {});
    expect(tested.body).toMatchObject({ connected: false, needsReconnect: true });
  });

  test('a sign-in with no expiry says nothing of lapsing and is never renewed', async () => {
    const h = harness();
    h.github.expiresInSeconds = null;
    await h.signIn(ADA, 'ada-gh');
    h.now.at += 400 * 86_400_000;
    const tested = await h.as(ADA).call('POST', '/api/connection/github/test', {});
    expect(tested.body).toMatchObject({ connected: true, lapsesAt: null, lapsesSoon: false });
    expect(h.github.calls).not.toContain('refresh');
  });

  test('the page warns in the last two weeks before the sign-in lapses', async () => {
    const h = harness();
    h.github.refreshExpiresInSeconds = 10 * 86_400;
    await h.signIn(ADA, 'ada-gh');
    const seen = await h.as(ADA).call('GET', '/api/connection/github');
    expect(seen.body.lapsesSoon).toBe(true);
  });

  test('removing it removes only the signed-in person’s own', async () => {
    const h = harness();
    await h.signIn(ADA, 'ada-gh');
    await h.signIn(BOB, 'bob-gh');
    const gone = await h.as(ADA).call('DELETE', '/api/connection/github');
    expect(gone.body.connected).toBe(false);
    expect((await h.as(BOB).call('GET', '/api/connection/github')).body.login).toBe('bob-gh');
    const again = await h.as(ADA).call('DELETE', '/api/connection/github');
    expect(again.status).toBe(409);
    expect(again.body.message).toBe(GITHUB_REFUSALS.not_connected);
  });

  test('too many attempts in a minute are refused', async () => {
    const h = harness();
    const results: number[] = [];
    for (let i = 0; i < 8; i++) {
      results.push((await h.as(ADA).call('POST', '/api/connection/github/start', {})).status);
    }
    expect(results.slice(0, 6).every((s) => s === 200)).toBe(true);
    expect(results.slice(6)).toEqual([429, 429]);
  });

  test('a body with anything in it is not a start', async () => {
    const h = harness();
    const started = await h.as(ADA).call('POST', '/api/connection/github/start', { who: 'bob' });
    expect(started.status).toBe(400);
  });
});

describe('acting as the signed-in person', () => {
  const seen: Array<{ token: string; login: string }> = [];
  const shared = (): SourceControl => {
    const base = { name: 'shared' } as unknown as SourceControl;
    return {
      ...base,
      actingAs: (person: { token: string; login: string }) => {
        seen.push(person);
        return { name: 'person' } as unknown as SourceControl;
      },
    } as SourceControl;
  };
  const user = (email: string): User => ({ id: `id-of-${email}`, name: `Name of ${email}`, email });

  test('a connected person gets a source control with their own token and login; someone else gets none', async () => {
    const h = harness();
    await h.signIn(ADA, 'ada-gh');
    const deps = { ...h.deps(), sourceControl: shared() };
    const got = await h.connections.sourceControlFor(deps, user(ADA));
    expect(got).not.toBeNull();
    expect(seen.at(-1)).toMatchObject({ login: 'ada-gh' });
    expect(seen.at(-1)?.token).toMatch(/^MARKER-gh-access-/);
    expect(await h.connections.sourceControlFor(deps, user(BOB))).toBeNull();
  });

  test('a source control with nobody to be, or no GitHub sign-in set up, leaves the deployment’s account', async () => {
    const h = harness();
    await h.signIn(ADA, 'ada-gh');
    const plain = { ...h.deps(), sourceControl: { name: 'plain' } as unknown as SourceControl };
    expect(await h.connections.sourceControlFor(plain, user(ADA))).toBeNull();
    const without = { ...h.deps(), githubUserAuth: null, sourceControl: shared() };
    expect(await h.connections.sourceControlFor(without, user(ADA))).toBeNull();
  });

  test('an ended sign-in refuses, in our words, and never falls back to the shared account', async () => {
    const h = harness();
    await h.signIn(ADA, 'ada-gh');
    h.now.at += 8 * 3600_000;
    h.github.refreshFails = 'refused';
    const deps = { ...h.deps(), sourceControl: shared() };
    await expect(h.connections.sourceControlFor(deps, user(ADA))).rejects.toMatchObject({
      status: 409,
      body: { error: 'sign_in_lapsed' },
    });
  });
});
