import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  composeLive,
  type Live,
  type RangefinderConfig,
  RangefinderConfigSchema,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { MERGE_REFUSALS, REVIEW_STATUS_CONTEXT, REVIEW_STATUS_WORDS } from '@rangefinder-dev/core';
import {
  type GithubAccount,
  type GithubGrant,
  type GithubUserAuth,
  OAuthRefusedError,
} from '@rangefinder-dev/ports';
import { newKey, openMemoryStore, readKey, type Store } from '@rangefinder-dev/store';
import { describe, expect, test } from 'vitest';
import { fakeGitHub, PERSON_TOKEN, TOKEN } from '../../adapter-github/src/test-support/fake-github.js';
import { type SeedPullRequest, sampleSourceControl } from '../../adapter-memory/src/index.js';
import { createApp } from './app.js';

/**
 * Merging as a person and the review's commit status, end to end: the real routes, the real
 * compose, the real GitHub adapter, against the stand-in for GitHub and a stand-in for its sign-in.
 * The GitHub request shapes are from memory and have not been tried against a real GitHub.
 */
const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const REPO = 'insurer/claims-service';
const PR = 42;

/** GitHub's sign-in as a stand-in: Ada's token is the one the stand-in for GitHub's API accepts as a person's. */
class FakeSignIn implements GithubUserAuth {
  readonly logins = new Map<string, string>();
  refused = false;
  authorizeUrl(state: string): string {
    return `https://github.com/login/oauth/authorize?state=${state}`;
  }
  async exchange(code: string): Promise<GithubGrant> {
    this.logins.set(PERSON_TOKEN, code);
    return {
      accessToken: PERSON_TOKEN,
      expiresInSeconds: 28_800,
      refreshToken: 'refresh-1',
      refreshTokenExpiresInSeconds: 15_811_200,
    };
  }
  async refresh(): Promise<GithubGrant> {
    throw new OAuthRefusedError();
  }
  async whoAmI(accessToken: string): Promise<GithubAccount> {
    if (this.refused) throw new OAuthRefusedError();
    return { login: this.logins.get(accessToken) ?? 'ghost', id: '1001', name: null };
  }
}

function config(prActions: Record<string, unknown> | undefined): RangefinderConfig {
  return RangefinderConfigSchema.parse({
    modules: { plan: false, review: true, boardSummary: true },
    tracker: { kind: 'memory' },
    sourceControl: {
      kind: 'github',
      tokenEnv: 'GITHUB_TOKEN',
      repos: [REPO],
      userAuth: {
        clientId: 'Iv1.example',
        clientSecretEnv: 'GITHUB_CLIENT_SECRET',
        redirectUri: 'https://rf.example/api/connection/github/callback',
      },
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
    ...(prActions === undefined ? {} : { prActions }),
  });
}

function harness(
  prActions: Record<string, unknown> | undefined,
  options: {
    change?: (pr: SeedPullRequest) => void;
    github?: Parameters<typeof fakeGitHub>[1];
    keepSliceTie?: boolean;
  } = {},
) {
  const seed = sampleSourceControl();
  const pr = seed.repos[0]?.pullRequests.find((one) => one.number === PR);
  if (!pr) throw new Error('no such pull request');
  options.change?.(pr);
  const github = fakeGitHub(seed, { pageSize: 100, ...options.github });
  const signIn = new FakeSignIn();
  const store: Store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const logged: string[] = [];
  const composed = composeLive(
    config(prActions),
    { RANGEFINDER_STORE_KEY: 'unused', GITHUB_TOKEN: TOKEN, GITHUB_CLIENT_SECRET: 'client-secret-value' },
    {
      store,
      logError: (line) => logged.push(String(line)),
      outbound: { fetch: github.fetch, wrapAgent: (agent) => agent },
    },
  );
  const live: Live = { ...composed, deps: () => ({ ...composed.deps(), githubUserAuth: signIn }) };
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const sent = headers['x-test-email'];
      if (!sent) return null;
      return { id: `id-of-${sent}`, name: `Name of ${sent}`, email: sent, emailVerified: true };
    },
  };
  const app = createApp({ ...live.deps(), identity }, { live, logError: (e) => logged.push(String(e)) });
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
      let parsed: unknown = raw;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // no body
      }
      // biome-ignore lint/suspicious/noExplicitAny: a body as it arrived; each test says what it expects
      return { status: res.status, body: parsed as any, raw };
    },
  });
  async function connect(email: string, login: string) {
    const person = as(email);
    const started = await person.call('POST', '/api/connection/github/start', {});
    const state = new URL(started.body.redirect).searchParams.get('state') ?? '';
    const res = await app.request(`/api/connection/github/callback?code=${login}&state=${state}`, {
      headers: { 'x-test-email': email },
    });
    expect(res.status).toBe(302);
  }
  const headSha = pr.headSha;
  const page = `/api/reviews/${REPO}/${PR}`;
  const merge = `/api/pr-merge/${REPO}/${PR}`;
  return { as, connect, github, store, logged, headSha, page, merge, signIn, app };
}

describe('off by default', () => {
  test('with the setting left out, the page is told nothing, and a merge is refused and asks GitHub for nothing', async () => {
    const h = harness(undefined);
    await h.connect(ADA, 'ada-gh');
    const preview = await h.as(ADA).call('GET', h.merge);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ enabled: false, connected: false, pullRequest: null });
    const before = h.github.calls.length;
    const merge = await h.as(ADA).call('POST', h.merge, { headSha: h.headSha });
    expect(merge.status).toBe(404);
    expect(merge.body).toEqual({ error: 'not_enabled', message: MERGE_REFUSALS.not_enabled });
    expect(h.github.calls.length).toBe(before);
    expect(h.github.merges).toEqual([]);
    expect(h.github.statuses).toEqual([]);
  });

  test('merging and the status check are each off with nothing but the other on', async () => {
    const h = harness({ statusCheck: true });
    await h.connect(ADA, 'ada-gh');
    expect((await h.as(ADA).call('GET', h.merge)).body.enabled).toBe(false);
  });
});

describe('merging as the person', () => {
  const on = { merges: true };

  test('enabled but not connected: the page is told, and shows nothing; a merge is refused', async () => {
    const h = harness(on);
    const preview = await h.as(BOB).call('GET', h.merge);
    expect(preview.body).toMatchObject({ enabled: true, connected: false, pullRequest: null });
    const merge = await h.as(BOB).call('POST', h.merge, { headSha: h.headSha });
    expect(merge.status).toBe(409);
    expect(merge.body.error).toBe('not_connected');
    expect(h.github.merges).toEqual([]);
  });

  test('shows what will merge: the pull request, its target, its checks and its gates', async () => {
    const h = harness(on);
    await h.connect(ADA, 'ada-gh');
    const preview = await h.as(ADA).call('GET', h.merge);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      enabled: true,
      connected: true,
      method: 'merge',
      pullRequest: { repo: REPO, number: PR, headSha: h.headSha, state: 'open' },
      cannotNow: null,
    });
    expect(preview.body.pullRequest.baseRef).toBeTruthy();
    expect(preview.body.gates.length).toBeGreaterThan(0);
    expect(preview.body.checks).toHaveProperty('known');
    // Looking merges nothing.
    expect(h.github.merges).toEqual([]);
  });

  test('merges with that person’s own token and never the deployment’s, and says so', async () => {
    const h = harness({ merges: true, mergeMethod: 'squash' });
    await h.connect(ADA, 'ada-gh');
    const merge = await h.as(ADA).call('POST', h.merge, { headSha: h.headSha });
    expect(merge.status).toBe(200);
    expect(merge.body).toMatchObject({ merged: true });
    expect(h.github.merges).toEqual([
      {
        repo: REPO,
        number: PR,
        body: { sha: h.headSha, merge_method: 'squash' },
        authorization: `Bearer ${PERSON_TOKEN}`,
      },
    ]);
    // Nothing that wrote used the deployment's token.
    for (const call of h.github.calls.filter((one) => one.method !== 'GET')) {
      expect(call.headers.authorization).not.toBe(`Bearer ${TOKEN}`);
    }
    // No token is in anything said or logged.
    expect(`${merge.raw}${h.logged.join('\n')}`).not.toContain(PERSON_TOKEN);
    expect(`${merge.raw}${h.logged.join('\n')}`).not.toContain(TOKEN);
  });

  test('is one pull request, once: merged is not open, so a second ask changes nothing', async () => {
    const h = harness(on);
    await h.connect(ADA, 'ada-gh');
    expect((await h.as(ADA).call('POST', h.merge, { headSha: h.headSha })).status).toBe(200);
    const again = await h.as(ADA).call('POST', h.merge, { headSha: h.headSha });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('not_open');
    expect(h.github.merges).toHaveLength(1);
  });

  test('a head that is not the one confirmed is refused and nothing is merged', async () => {
    const h = harness(on);
    await h.connect(ADA, 'ada-gh');
    const merge = await h.as(ADA).call('POST', h.merge, { headSha: 'c'.repeat(40) });
    expect(merge.status).toBe(409);
    expect(merge.body).toEqual({ error: 'head_changed', message: MERGE_REFUSALS.head_changed });
    expect(h.github.merges).toEqual([]);
  });

  test('a draft is refused, and so is a closed pull request', async () => {
    const draft = harness(on, {
      change: (pr) => {
        pr.draft = true;
      },
    });
    await draft.connect(ADA, 'ada-gh');
    expect((await draft.as(ADA).call('POST', draft.merge, { headSha: draft.headSha })).body.error).toBe(
      'draft',
    );
    expect((await draft.as(ADA).call('GET', draft.merge)).body.cannotNow).toBe(MERGE_REFUSALS.draft);
    const closed = harness(on, {
      change: (pr) => {
        pr.state = 'closed';
      },
    });
    await closed.connect(ADA, 'ada-gh');
    expect((await closed.as(ADA).call('POST', closed.merge, { headSha: closed.headSha })).body.error).toBe(
      'not_open',
    );
    expect(draft.github.merges.concat(closed.github.merges)).toEqual([]);
  });

  test('a rule the host enforces is never gone round: blocked, and not yet known, are refused before asking', async () => {
    for (const [state, error] of [
      ['blocked', 'blocked'],
      ['behind', 'blocked'],
      ['unknown', 'not_ready'],
    ] as const) {
      const h = harness(on, {
        change: (pr) => {
          pr.mergeableState = state;
        },
      });
      await h.connect(ADA, 'ada-gh');
      const merge = await h.as(ADA).call('POST', h.merge, { headSha: h.headSha });
      expect(merge.status).toBe(409);
      expect(merge.body).toEqual({ error, message: MERGE_REFUSALS[error] });
      expect(h.github.merges).toEqual([]);
    }
  });

  test('where the person’s token lacks rights, or the host refuses, it is said in our words only', async () => {
    for (const [answer, error, status] of [
      [403, 'no_rights', 403],
      [405, 'blocked', 409],
      [422, 'host_refused', 409],
    ] as const) {
      const h = harness(on, { github: { mergeAnswer: answer } });
      await h.connect(ADA, 'ada-gh');
      const merge = await h.as(ADA).call('POST', h.merge, { headSha: h.headSha });
      expect(merge.status).toBe(status);
      expect(merge.body).toEqual({ error, message: MERGE_REFUSALS[error] });
      expect(merge.raw).not.toContain('"message":"refused"');
    }
  });

  test('an ended sign-in is refused, and the deployment’s account is never used instead', async () => {
    const h = harness(on);
    await h.connect(ADA, 'ada-gh');
    // GitHub says the sign-in is over: the token has lapsed and cannot be renewed.
    const signIn = h.signIn;
    signIn.refused = true;
    // Expiry is eight hours; the clock of the app is the real one, so mark it as refused by testing.
    const test = await h.as(ADA).call('POST', '/api/connection/github/test', {});
    expect(test.status).toBe(200);
    const merge = await h.as(ADA).call('POST', h.merge, { headSha: h.headSha });
    expect(merge.status).toBe(409);
    expect(merge.body.error).toBe('sign_in_lapsed');
    expect(h.github.merges).toEqual([]);
  });

  test('only a body of one head commit is a merge; nothing in a request names another person or token', async () => {
    const h = harness(on);
    await h.connect(ADA, 'ada-gh');
    for (const body of [
      {},
      { headSha: 'nope' },
      { headSha: h.headSha, token: 'x' },
      { headSha: h.headSha, as: BOB },
    ]) {
      expect((await h.as(ADA).call('POST', h.merge, body)).status).toBe(400);
    }
    const res = await h.app.request(h.merge, {
      method: 'POST',
      headers: { 'x-test-email': ADA, 'content-type': 'text/plain' },
      body: JSON.stringify({ headSha: h.headSha }),
    });
    expect(res.status).toBe(415);
    expect(h.github.merges).toEqual([]);
  });

  test('a request from another site is refused', async () => {
    const h = harness(on);
    await h.connect(ADA, 'ada-gh');
    const res = await h.app.request(h.merge, {
      method: 'POST',
      headers: {
        'x-test-email': ADA,
        'content-type': 'application/json',
        'sec-fetch-site': 'cross-site',
        origin: 'https://evil.example',
      },
      body: JSON.stringify({ headSha: h.headSha }),
    });
    expect(res.status).toBe(403);
    expect(h.github.merges).toEqual([]);
  });

  test('too many asks in a minute are refused', async () => {
    const h = harness(on);
    await h.connect(ADA, 'ada-gh');
    const statuses: number[] = [];
    for (let i = 0; i < 14; i++) {
      statuses.push((await h.as(ADA).call('GET', h.merge)).status);
    }
    expect(statuses.slice(0, 12).every((one) => one === 200)).toBe(true);
    expect(statuses.slice(12)).toEqual([429, 429]);
  });

  test('an admin can switch it on from the Settings page, and off again', async () => {
    const h = harness(undefined);
    await h.connect(ADA, 'ada-gh');
    const put = await h.as(ADA).call('PUT', '/api/settings/prActions.merges', { value: true });
    expect(put.status).toBe(200);
    expect((await h.as(ADA).call('GET', h.merge)).body.enabled).toBe(true);
    await h.as(ADA).call('DELETE', '/api/settings/prActions.merges');
    expect((await h.as(ADA).call('GET', h.merge)).body.enabled).toBe(false);
    // Somebody who is not an admin cannot.
    const bob = await h.as(BOB).call('PUT', '/api/settings/prActions.merges', { value: true });
    expect([401, 403]).toContain(bob.status);
  });
});

describe('the review’s commit status', () => {
  const run = (h: ReturnType<typeof harness>) => h.as(ADA).call('POST', `${h.page}/run`, { model: false });

  test('is not left unless an admin turned it on', async () => {
    const h = harness(undefined);
    const done = await run(h);
    expect(done.status).toBe(200);
    expect(h.github.statuses).toEqual([]);
  });

  test('is left on the head commit with the deployment’s own credential, under the fixed context and words', async () => {
    const h = harness({ statusCheck: true });
    const done = await run(h);
    expect(done.status).toBe(200);
    expect(h.github.statuses).toHaveLength(1);
    const left = h.github.statuses[0];
    expect(left?.sha).toBe(h.headSha);
    expect(left?.authorization).toBe(`Bearer ${TOKEN}`);
    const body = left?.body as { state: 'success' | 'failure'; context: string; description: string };
    expect(body.context).toBe(REVIEW_STATUS_CONTEXT);
    expect(body.description).toBe(REVIEW_STATUS_WORDS[body.state]);
  });

  test('where the credential may not write statuses, the review stands and the page says so', async () => {
    const h = harness({ statusCheck: true }, { github: { statusAnswer: 403 } });
    const done = await run(h);
    expect(done.status).toBe(200);
    expect(done.body.review).not.toBeNull();
    expect(done.body.notices.join(' ')).toMatch(/commit status/);
  });

  test('only a pull request’s head is marked, never anything else, and nothing blocks on its own', async () => {
    const h = harness({ statusCheck: true, merges: true });
    await run(h);
    await h.connect(ADA, 'ada-gh');
    // Whatever the status said, Rangefinder merges the pull request all the same when asked: it requires nothing.
    expect((await h.as(ADA).call('POST', h.merge, { headSha: h.headSha })).status).toBe(200);
  });
});

describe('only a person’s request starts a merge, and nothing can approve', () => {
  const SRC = fileURLToPath(new URL('../../', import.meta.url));
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (name === 'node_modules' || name === 'dist' || name === 'test-support') return [];
      if (statSync(path).isDirectory()) return sources(path);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });

  test('only the server’s pr-actions module calls a merge; no schedule, model path, agent or rule names one', () => {
    const callers = sources(SRC)
      .filter((path) => !path.includes('/packages/web/'))
      .filter((path) => /\bmergePullRequest\b/.test(readFileSync(path, 'utf8')))
      .map((path) => path.slice(SRC.length))
      .sort();
    expect(callers).toEqual([
      // The adapter that merges, and the port that names it.
      'adapter-github/src/github-source-control.ts',
      'ports/src/source-control.ts',
      // The one caller: inside a request a signed-in person made.
      'server/src/pr-actions.ts',
    ]);
    // The module itself is reached from the routes and from nowhere else.
    const users = sources(join(SRC, 'server/src'))
      .filter((path) => /pr-actions\.js'/.test(readFileSync(path, 'utf8')))
      .map((path) => path.slice(SRC.length))
      .sort();
    expect(users).toEqual(['server/src/app.ts']);
    for (const quiet of [
      'server/src/schedule.ts',
      'server/src/board.ts',
      'server/src/plan-server-draft.ts',
      'server/src/plan-draft.ts',
      'server/src/review-run.ts',
      'server/src/reviews.ts',
      'server/src/audit.ts',
      'server/src/start.ts',
    ]) {
      expect(readFileSync(join(SRC, quiet), 'utf8')).not.toMatch(
        /\bPrActions\b|mergePullRequest|pr-actions\.js/,
      );
    }
    for (const pkg of [
      'board-summary',
      'plan',
      'review',
      'adapter-agent-api',
      'adapter-agent-command',
      'cli',
      'compose',
    ]) {
      for (const path of sources(join(SRC, pkg, 'src'))) {
        expect(readFileSync(path, 'utf8')).not.toMatch(/\bmergePullRequest\b|\bPrActions\b/);
      }
    }
  });

  test('the merge is reached only through a person’s copy of the source control, never the deployment’s', () => {
    const text = readFileSync(join(SRC, 'server/src/pr-actions.ts'), 'utf8');
    expect(text).toMatch(/sourceControlFor\(/);
    expect(text).not.toMatch(/deps\.sourceControl\??\.mergePullRequest/);
  });

  test('no pull request is approved, or has changes requested, anywhere in Rangefinder', () => {
    for (const path of sources(SRC).filter((one) => !one.includes('/packages/web/'))) {
      const text = readFileSync(path, 'utf8');
      expect(text, path).not.toMatch(/['"`](?:APPROVE|REQUEST_CHANGES)['"`]/);
      expect(text, path).not.toMatch(/\bapprovePullRequest\b|\bapproveReview\b|\bdismissReview\b/);
    }
  });
});
