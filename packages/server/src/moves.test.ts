import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JiraMoves, JiraTracker } from '@rangefinder-dev/adapter-jira';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import {
  composeLive,
  type Live,
  type RangefinderConfig,
  RangefinderConfigSchema,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { CONNECTION_REFUSALS, MeResponseSchema, MOVE_PHRASES } from '@rangefinder-dev/core';
import { newKey, openMemoryStore, openStore, readKey, type Store } from '@rangefinder-dev/store';
import { describe, expect, test } from 'vitest';
import {
  type FakeAccount,
  type FakeJira,
  type FakeJiraOptions,
  type FakeTransition,
  fakeJira,
  RANK_FIELD,
  STAGE_TO_STATUS,
  singleProjectSeed,
  TEAM_FIELD,
} from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';
import { buildBoard } from './board.js';
import { buildBoardColumns } from './board-views.js';
import { readGateLog } from './gate-log.js';
import { startSchedule } from './schedule.js';
import { buildUpstream } from './upstream.js';

const ADA_TOKEN = 'MARKER-ada-token-55e1';
const BOB_TOKEN = 'MARKER-bob-token-90aa';
const SHARED_TOKEN = 'MARKER-shared-token-1c1c';
const TOKENS = [ADA_TOKEN, BOB_TOKEN, SHARED_TOKEN];
const JSON_HEADERS = { 'content-type': 'application/json' };
const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const CAT = 'cat@example.com';

const accounts: Record<string, FakeAccount> = {
  [`${ADA}:${ADA_TOKEN}`]: {
    accountId: 'acc-ada',
    displayName: 'Ada Lovelace',
    emailAddress: 'Ada@Example.com',
  },
  [`${BOB}:${BOB_TOKEN}`]: {
    accountId: 'acc-bob',
    displayName: 'Bob Reader',
    emailAddress: BOB,
    readOnly: true,
  },
  [`bot@example.com:${SHARED_TOKEN}`]: {
    accountId: 'acc-bot',
    displayName: 'The Bot',
    emailAddress: 'bot@example.com',
  },
};
const open: FakeTransition[] = Object.values(STAGE_TO_STATUS).map((status, at) => ({
  id: String(100 + at),
  name: `To ${status}`,
  to: status,
}));
const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const local = { kind: 'local', user: { id: 'u', name: 'Local Person', email: 'me@example.com' } };
/** `moves: null` leaves tracker.moves out of the file altogether. */
const jira = (moves: unknown = { enabled: true }, over: Record<string, unknown> = {}) => ({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap,
  owningTeamField: TEAM_FIELD,
  defects: {},
  ...(moves === null ? {} : { moves }),
  ...over,
});
const fileConfig = (over: Record<string, unknown> = {}): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: jira(),
    identity: proxy,
    admins: [ADA],
    store: { path: '/data/rangefinder-store.db', keyEnv: 'RANGEFINDER_STORE_KEY' },
    // No column has a limit here, so no gate guards a move: these tests are of moves themselves.
    // Moves that break a gate are in gates.test.ts, and under "a move that breaks a gate" below.
    board: NO_LIMITS,
    ...over,
  });
// Nor is a team held to a number of active slices here: that gate has its tests in active-slices.test.ts.
/** The gates that guard a slice's move into In build where a limit is set, in the registry's order. */
const IN_BUILD_GATES = [
  ['column-limit', 'Column limit'],
  ['two-active-slices', 'More slices than the slice limit'],
  ['too-big', 'Too big to start'],
] as const;
/** What a move is answered with when nothing could be read for its gates: each asks all the same. */
const NOT_CHECKED = IN_BUILD_GATES.map(([id, name]) => ({
  id,
  name,
  reason: `${name} could not be checked just now.`,
}));
// The right-size question at the pull has tests of its own (gates.test.ts): it is off here, so
// that these stay tests of moves themselves.
const NO_LIMITS = {
  limits: { ready: null, 'in-build': null, 'in-testing': null },
  activeSlicesLimit: null,
  askRightSize: false,
};
const memoryStore = (): Store => openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
const env = { JIRA_EMAIL: 'bot@example.com', JIRA_TOKEN: SHARED_TOKEN };

// biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived; each test says what it expects of it
type Body = any;

interface Harness {
  jira: FakeJira;
  live: Live;
  store: Store | null;
  logged: string[];
  seen: string[];
  now: { at: number };
  as(email: string | null): {
    get(path: string): Promise<{ status: number; body: Body }>;
    send(
      method: string,
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ): Promise<{ status: number; body: Body }>;
  };
  /** The calls to Jira that changed something. */
  writes(): FakeJira['calls'];
  /** Forget what was asked of Jira so far. */
  reset(): void;
  /** Everything asked of Jira, by anyone, since the start. */
  all(): FakeJira['calls'];
}

function harness(
  over: Record<string, unknown> = {},
  options: { store?: Store | null; jira?: FakeJiraOptions } = {},
): Harness {
  const logged: string[] = [];
  const seen: string[] = [];
  const config = fileConfig(over);
  const store = options.store !== undefined ? options.store : config.store ? memoryStore() : null;
  // One fixed day for the fake Jira, the reader and the app: never the real clock.
  const now = { at: Date.parse('2026-11-24T09:00:00.000Z') };
  const fake = fakeJira(singleProjectSeed(sampleData()), {
    now: () => now.at,
    accounts,
    transitions: open,
    priorities: ['Highest', 'High', 'Medium', 'Low'],
    pageSize: 100,
    ...options.jira,
  });
  const composed = composeLive(config, env, { store, logError: (line) => logged.push(line) });
  // The adapters as compose made them, but asking the fake Jira: only `fetch` differs. Made once
  // for each config in use, as compose makes them, so that what a tracker keeps is kept.
  const made = new Map<unknown, Pick<ReturnType<Live['deps']>, 'tracker' | 'trackerMoves'>>();
  const live: Live = {
    ...composed,
    deps: () => {
      const deps = { ...composed.deps(), clock: { now: () => new Date(now.at) } };
      const tracker = deps.config.tracker;
      if (tracker.kind !== 'jira') return deps;
      let held = made.get(tracker);
      if (!held) {
        const reader = new JiraTracker(
          tracker,
          { email: env.JIRA_EMAIL, token: env.JIRA_TOKEN },
          { fetch: fake.fetch, now: () => now.at },
        );
        held = {
          tracker: reader,
          trackerMoves: deps.trackerMoves
            ? new JiraMoves(tracker, {
                fetch: fake.fetch,
                rank: async () => ({ from: RANK_FIELD }),
                names: () => reader.names(),
                groupings: (keys, options) => reader.storyGroupings(keys, options),
              })
            : null,
        };
        made.set(tracker, held);
      }
      return { ...deps, ...held };
    },
  };
  // What was asked of Jira as a person, since the last reset: the configured account's own reads
  // (the boards, and the site's names and ids) are set apart.
  let from = 0;
  const SHARED_AUTH = `Basic ${Buffer.from(`bot@example.com:${SHARED_TOKEN}`).toString('base64')}`;
  const jiraView = Object.create(fake, {
    calls: {
      get: () => fake.calls.slice(from).filter((call) => call.headers.authorization !== SHARED_AUTH),
    },
  }) as FakeJira;
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      if (config.identity.kind === 'local') return { ...config.identity.user };
      const sent = headers['x-test-email'];
      if (!sent) return null;
      const email = decodeURIComponent(sent);
      return { id: `id-of-${email}`, name: `Name of ${email}`, email, emailVerified: true };
    },
  };
  const app = createApp(
    { ...live.deps(), identity, clock: { now: () => new Date(now.at) } },
    {
      live,
      moves: { now: () => now.at },
      logError: (error) =>
        logged.push(
          error instanceof Error
            ? `${error.name}: ${error.message}\n${error.stack}\n${String((error as { cause?: unknown }).cause)}`
            : String(error),
        ),
    },
  );
  const call = async (email: string | null, path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (email !== null) headers.set('x-test-email', encodeURIComponent(email));
    if (config.identity.kind === 'local') headers.set('host', '127.0.0.1:4400');
    const res = await app.request(path, { ...init, headers });
    const raw = await res.text();
    seen.push(`${res.status} ${JSON.stringify([...res.headers])} ${raw}`);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      body = raw;
    }
    return { status: res.status, body: body as Body };
  };
  return {
    jira: jiraView,
    reset: () => {
      from = fake.calls.length;
    },
    all: () => fake.calls,
    live,
    store,
    logged,
    seen,
    now,
    as: (email) => ({
      get: (path) => call(email, path),
      send: (method, path, body, headers = JSON_HEADERS) =>
        call(email, path, {
          method,
          headers,
          ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
        }),
    }),
    writes: () => fake.calls.filter((c) => c.method !== 'GET' && !c.path.startsWith('/rest/api/3/search')),
  };
}

const connect = (h: Harness, email: string, token: string, extra: Record<string, unknown> = {}) =>
  h.as(email).send('PUT', '/api/connection', { token, ...extra });
const authOf = (email: string, token: string) =>
  `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
const statusOf = (h: Harness, key: string) =>
  (h.jira.issue(key)?.fields.status as { name: string } | undefined)?.name;

/** Nothing the server said or logged holds a token. */
function noTokenAnywhere(h: Harness): void {
  const everything = [...h.seen, ...h.logged, JSON.stringify(h.store?.audit.list(500) ?? [])].join('\n');
  for (const token of TOKENS) {
    expect(everything).not.toContain(token);
    expect(everything).not.toContain(Buffer.from(token).toString('base64').slice(0, 16));
    expect(everything).not.toContain(Buffer.from(`${ADA}:${token}`).toString('base64').slice(0, 24));
  }
}

describe('with tracker.moves absent', () => {
  test('nothing can be moved, the routes are not there, and /api/me says nothing new', async () => {
    const h = harness({ tracker: jira(null) });
    const me = await h.as(ADA).get('/api/me');
    // Only `admin` is there, and only because this sign-in is local, where everyone is an admin;
    // and `onboarding`, because an admin with a store is offered the first-run checklist.
    expect(Object.keys(me.body).sort()).toEqual(['admin', 'modules', 'onboarding', 'user']);
    for (const [method, path, body] of [
      ['POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' }],
      ['POST', '/api/slices/CLAIM-2/claim', { team: 'claims' }],
      ['POST', '/api/issues/CLAIM-2/rank', { before: 'CLAIM-1' }],
      ['POST', '/api/issues/CLAIM-71/priority', { priority: 'High' }],
      ['PUT', '/api/connection', { token: ADA_TOKEN }],
      ['POST', '/api/connection/test', {}],
      ['DELETE', '/api/connection', undefined],
    ] as const) {
      const answer = await h.as(ADA).send(method, path, body);
      expect([answer.status, answer.body]).toEqual([404, { error: 'not_found' }]);
    }
    expect((await h.as(ADA).get('/api/issues/CLAIM-71/priorities')).status).toBe(404);
    expect((await h.as(ADA).get('/api/connection')).body).toMatchObject({ enabled: false, connected: false });
    expect(h.jira.calls).toEqual([]);
    expect(h.store?.people.count('person-tracker')).toBe(0);
  });

  test('"enabled: false" is the same as absent', async () => {
    const h = harness({ tracker: jira({ enabled: false }) });
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(
      404,
    );
    expect((await h.as(ADA).get('/api/me')).body.moves).toBeUndefined();
  });
});

describe('connecting', () => {
  test("/api/me says moves are on, and nothing about anyone's connection", async () => {
    const h = harness();
    const me = await h.as(BOB).get('/api/me');
    expect(me.body.moves).toEqual({ enabled: true });
    expect(MeResponseSchema.safeParse(me.body).success).toBe(true);
  });

  test('a person pastes their own token: Jira is asked who it is, and it is saved only when Jira answers', async () => {
    const h = harness();
    expect((await h.as(ADA).get('/api/connection')).body).toMatchObject({ enabled: true, connected: false });
    const answer = await connect(h, ADA, ADA_TOKEN);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      enabled: true,
      connected: true,
      via: 'token',
      displayName: 'Ada Lovelace',
      needsReconnect: false,
    });
    expect(h.jira.calls).toEqual([
      expect.objectContaining({
        method: 'GET',
        path: '/rest/api/3/myself',
        headers: expect.objectContaining({ authorization: authOf(ADA, ADA_TOKEN) }),
      }),
    ]);
    expect((await h.as(ADA).get('/api/connection')).body).toMatchObject({
      connected: true,
      displayName: 'Ada Lovelace',
    });
    // Somebody else is not connected by it.
    expect((await h.as(BOB).get('/api/connection')).body).toMatchObject({
      connected: false,
      displayName: null,
    });
    noTokenAnywhere(h);
  });

  test('a token Jira refuses is not saved', async () => {
    const h = harness();
    const answer = await connect(h, ADA, 'not-the-token-at-all');
    expect([answer.status, answer.body.error]).toEqual([400, 'token_refused']);
    expect(answer.body.message).toBe(CONNECTION_REFUSALS.token_refused);
    expect(h.store?.people.count('person-tracker')).toBe(0);
  });

  test('Jira being down saves nothing', async () => {
    const h = harness();
    h.jira.failNext(503);
    const answer = await connect(h, ADA, ADA_TOKEN);
    expect([answer.status, answer.body.error]).toEqual([502, 'jira_unavailable']);
    expect(h.store?.people.count('person-tracker')).toBe(0);
    expect(JSON.stringify(answer.body)).not.toContain('secret detail');
  });

  test("the account's email must be the signed-in person's, whatever its letter case", async () => {
    const h = harness();
    // Cat signs in as cat@ and pastes Ada's token with Ada's address: an account that is not hers.
    const typed = await connect(h, CAT, ADA_TOKEN, { email: ADA });
    expect([typed.status, typed.body.error]).toEqual([400, 'email_mismatch']);
    // Refused before Jira is asked anything: the token went nowhere.
    expect(h.jira.calls).toEqual([]);
    expect(h.store?.people.count('person-tracker')).toBe(0);
    // Letter case alone is no difference (Jira says Ada@Example.com; she signed in as ada@example.com).
    expect((await connect(h, ADA, ADA_TOKEN)).status).toBe(200);
  });

  test("what Jira says the account's email is decides, not what was typed", async () => {
    const h = harness(
      {},
      {
        jira: {
          accounts: {
            [`${CAT}:${ADA_TOKEN}`]: { accountId: 'acc-ada', displayName: 'Ada', emailAddress: ADA },
          },
        },
      },
    );
    const answer = await connect(h, CAT, ADA_TOKEN);
    expect([answer.status, answer.body.error]).toEqual([400, 'email_mismatch']);
    expect(h.store?.people.count('person-tracker')).toBe(0);
  });

  test("a look-alike address is somebody else's", async () => {
    const h = harness(
      {},
      {
        jira: {
          accounts: {
            [`${ADA}:${ADA_TOKEN}`]: { accountId: 'x', displayName: 'X', emailAddress: 'ada@exampIe.com' },
          },
        },
      },
    );
    expect((await connect(h, ADA, ADA_TOKEN)).body.error).toBe('email_mismatch');
    const kelvin = harness(
      {},
      {
        jira: {
          accounts: {
            'Kate@example.com:tok-tok-tok': {
              accountId: 'k',
              displayName: 'K',
              emailAddress: 'kate@example.com',
            },
          },
        },
      },
    );
    expect((await connect(kelvin, 'Kate@example.com', 'tok-tok-tok')).body.error).toBe('email_mismatch');
  });

  test('an account that hides its address cannot be matched, so it is refused', async () => {
    const h = harness(
      {},
      { jira: { accounts: { [`${ADA}:${ADA_TOKEN}`]: { accountId: 'x', displayName: 'X' } } } },
    );
    expect((await connect(h, ADA, ADA_TOKEN)).body.error).toBe('email_unknown');
  });

  test('tracker.moves.allowOtherAccountEmail lets another address be connected', async () => {
    const h = harness({ tracker: jira({ enabled: true, allowOtherAccountEmail: true }) });
    const answer = await connect(h, CAT, ADA_TOKEN, { email: ADA });
    expect(answer.body).toMatchObject({
      connected: true,
      displayName: 'Ada Lovelace',
      otherEmailAllowed: true,
    });
  });

  test('the body is the token and an email, as JSON, and nothing else', async () => {
    const h = harness();
    for (const body of [
      {},
      { token: 5 },
      { token: ADA_TOKEN, as: 'id-of-bob@example.com' },
      { token: ADA_TOKEN, email: 'not an email' },
      { token: '' },
      { token: `a b ${ADA_TOKEN}` },
      { token: 'x'.repeat(5000) },
      '{ not json',
    ]) {
      const answer = await h.as(ADA).send('PUT', '/api/connection', body);
      expect(answer.status).toBe(400);
      expect(['bad_request', 'bad_token']).toContain(answer.body.error);
    }
    const form = await h.as(ADA).send('PUT', '/api/connection', `token=${ADA_TOKEN}`, {
      'content-type': 'application/x-www-form-urlencoded',
    });
    expect(form.status).toBe(415);
    const plain = await h
      .as(ADA)
      .send('PUT', '/api/connection', JSON.stringify({ token: ADA_TOKEN }), { 'content-type': 'text/plain' });
    expect(plain.status).toBe(415);
    expect(h.jira.calls).toEqual([]);
    noTokenAnywhere(h);
  });

  test("disconnecting removes it, and only one's own", async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    await connect(h, BOB, BOB_TOKEN);
    expect((await h.as(CAT).send('DELETE', '/api/connection')).body.error).toBe('not_connected');
    const gone = await h.as(ADA).send('DELETE', '/api/connection');
    expect(gone.body).toMatchObject({ connected: false, displayName: null });
    expect((await h.as(BOB).get('/api/connection')).body.connected).toBe(true);
    expect(h.store?.people.count('person-tracker')).toBe(1);
    // A DELETE that does not say it is JSON is refused, as every other write is.
    expect((await h.as(BOB).send('DELETE', '/api/connection', undefined, {})).status).toBe(415);
  });

  test('the history records who connected and disconnected, never the token; only admins read it', async () => {
    const h = harness();
    await connect(h, BOB, BOB_TOKEN);
    await connect(h, BOB, BOB_TOKEN);
    await h.as(BOB).send('DELETE', '/api/connection');
    const audit = await h.as(ADA).get('/api/audit');
    expect(
      audit.body.entries.map((e: Body) => [e.kind, e.target, e.action, e.by.email, e.before, e.after]),
    ).toEqual([
      ['connection', 'person-tracker', 'delete', BOB, null, null],
      ['connection', 'person-tracker', 'replace', BOB, null, null],
      ['connection', 'person-tracker', 'set', BOB, null, null],
    ]);
    expect((await h.as(BOB).get('/api/audit')).status).toBe(403);
    noTokenAnywhere(h);
  });

  test('an admin sees how many people are connected and nothing more; nobody else sees even that', async () => {
    const h = harness();
    await connect(h, BOB, BOB_TOKEN);
    expect((await h.as(ADA).get('/api/connection')).body).toMatchObject({
      connected: false,
      connectedPeople: 1,
    });
    expect((await h.as(BOB).get('/api/connection')).body.connectedPeople).toBeNull();
    // The vault's list, the settings and the history hold no trace of the value or of a name to ask for.
    const secrets = await h.as(ADA).get('/api/secrets');
    expect(secrets.body).toEqual({ secrets: [] });
    for (const name of ['person-tracker', 'PERSON_TRACKER', 'id-of-bob@example.com']) {
      const set = await h
        .as(ADA)
        .send('PUT', `/api/secrets/${encodeURIComponent(name)}`, { value: 'x', purpose: 'person-tracker' });
      expect(set.status).toBe(400);
    }
    noTokenAnywhere(h);
  });

  test("a person's connection cannot be named by a setting that takes a secret", async () => {
    const h = harness({
      modules: { plan: true, review: false, boardSummary: true },
      plan: {
        serverDraft: {
          dir: '/clones',
          allowedModelHosts: ['api.model.example'],
          allowedGitHosts: ['git.example.com'],
          allowedRepos: ['acme/*'],
        },
      },
    });
    await connect(h, BOB, BOB_TOKEN);
    for (const name of ['PERSON_TRACKER', 'person-tracker']) {
      const git = await h.as(ADA).send('PUT', '/api/settings/plan.serverDraft.gitSecret', { value: name });
      expect(git.status).toBe(400);
      const model = await h.as(ADA).send('PUT', '/api/settings/plan.serverDraft.model', {
        value: { provider: 'anthropic', baseUrl: 'https://api.model.example', model: 'm', keySecret: name },
      });
      expect(model.status).toBe(400);
    }
    noTokenAnywhere(h);
  });

  test('whether moves are on is not a setting: no admin can switch them on or widen them from the app', async () => {
    const h = harness({ tracker: jira({ enabled: false }) });
    for (const key of [
      'tracker.moves',
      'tracker.moves.enabled',
      'tracker.moves.useConfiguredAccount',
      'tracker.moves.allowOtherAccountEmail',
      'tracker',
    ]) {
      const set = await h.as(ADA).send('PUT', `/api/settings/${key}`, { value: { enabled: true } });
      expect(set.status).toBe(404);
    }
    const listed = await h.as(ADA).get('/api/settings');
    expect(JSON.stringify(listed.body.settings.map((setting: Body) => setting.key))).not.toMatch(/moves/);
    expect((await h.as(ADA).get('/api/me')).body.moves).toBeUndefined();
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(
      404,
    );
  });

  test('with no store nobody can connect, and the page is told why', async () => {
    const h = harness({
      identity: local,
      store: undefined,
      admins: [],
      tracker: jira({ enabled: true, useConfiguredAccount: true }),
    });
    const answer = await h.as(null).send('PUT', '/api/connection', { token: ADA_TOKEN });
    expect([answer.status, answer.body.error]).toEqual([409, 'no_store']);
  });

  test('testing a connection asks Jira again, and one Jira now refuses is marked as needing reconnection', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    expect((await h.as(ADA).send('POST', '/api/connection/test', {})).body).toMatchObject({
      connected: true,
      needsReconnect: false,
    });
    h.jira.failNext(401);
    const refused = await h.as(ADA).send('POST', '/api/connection/test', {});
    expect(refused.body).toMatchObject({ connected: false, needsReconnect: true });
    expect((await h.as(ADA).get('/api/connection')).body).toMatchObject({
      connected: false,
      needsReconnect: true,
    });
    // A move then says so in its fixed phrase, without asking Jira.
    const before = h.jira.calls.length;
    const move = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([move.status, move.body.error, move.body.message]).toEqual([
      409,
      'reconnect_needed',
      MOVE_PHRASES.reconnect_needed,
    ]);
    expect(h.jira.calls.length).toBe(before);
    // Jira taking it again clears the mark.
    expect((await h.as(ADA).send('POST', '/api/connection/test', {})).body).toMatchObject({
      connected: true,
      needsReconnect: false,
    });
    expect((await h.as(CAT).send('POST', '/api/connection/test', {})).body.error).toBe('not_connected');
  });

  test('a move that Jira answers 401 marks the connection as needing reconnection', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    // Jira answers the person's own request with 401: it is their token that is no longer taken.
    // (A gate now guards every move of a slice into In build, and reads with the shared account.)
    h.jira.failWhen(
      (call) => call.path.includes('/issue/CLAIM-2') && call.headers.authorization === authOf(ADA, ADA_TOKEN),
      401,
    );
    const move = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect(move.body.error).toBe('reconnect_needed');
    expect((await h.as(ADA).get('/api/connection')).body).toMatchObject({
      connected: false,
      needsReconnect: true,
    });
  });
});

describe('a move', () => {
  test("is made with the person's own credential, never the shared one, and answers with what Jira now says", async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    const move = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect(move.status).toBe(200);
    expect(move.body).toEqual({
      now: { key: 'CLAIM-2', stage: 'in-build', status: 'In Dev', priority: null, rank: null },
      written: 'The status was changed to "In Dev".',
    });
    expect(statusOf(h, 'CLAIM-2')).toBe('In Dev');
    expect(h.jira.calls.length).toBeGreaterThan(2);
    for (const call of h.jira.calls) expect(call.headers.authorization).toBe(authOf(ADA, ADA_TOKEN));
    noTokenAnywhere(h);
  });

  test('a signed-in person who has not connected cannot move, and nothing is asked of Jira', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    for (const [path, body] of [
      ['/api/issues/CLAIM-2/move', { toStage: 'in-build' }],
      ['/api/issues/CLAIM-2/rank', { before: 'CLAIM-1' }],
      ['/api/issues/CLAIM-71/priority', { priority: 'High' }],
    ] as const) {
      const answer = await h.as(CAT).send('POST', path, body);
      expect([answer.status, answer.body.error, answer.body.message]).toEqual([
        409,
        'not_connected',
        MOVE_PHRASES.not_connected,
      ]);
    }
    expect((await h.as(CAT).get('/api/issues/CLAIM-71/priorities')).body.error).toBe('not_connected');
    expect(h.jira.calls).toEqual([]);
    expect(statusOf(h, 'CLAIM-2')).toBe('Planning');
  });

  test('signed out, never', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    for (const [method, path, body] of [
      ['POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' }],
      ['POST', '/api/slices/CLAIM-2/claim', { team: 'claims' }],
      ['POST', '/api/issues/CLAIM-2/rank', { before: 'CLAIM-1' }],
      ['POST', '/api/issues/CLAIM-71/priority', { priority: 'High' }],
      ['PUT', '/api/connection', { token: ADA_TOKEN }],
      ['DELETE', '/api/connection', undefined],
      ['POST', '/api/connection/test', {}],
    ] as const) {
      expect((await h.as(null).send(method, path, body)).status).toBe(401);
    }
    expect((await h.as(null).get('/api/connection')).status).toBe(401);
    expect(h.jira.calls).toEqual([]);
  });

  test("one person never acts with another's credential: each move carries the mover's own", async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    await connect(h, BOB, BOB_TOKEN);
    h.reset();
    // Bob may only read in Jira. Were Ada's credential used for him, this would succeed.
    const bobs = await h.as(BOB).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([bobs.status, bobs.body.error, bobs.body.message]).toEqual([
      403,
      'not_allowed_by_jira',
      MOVE_PHRASES.not_allowed_by_jira,
    ]);
    expect(h.jira.calls.every((c) => c.headers.authorization === authOf(BOB, BOB_TOKEN))).toBe(true);
    expect(statusOf(h, 'CLAIM-2')).toBe('Planning');
    h.reset();
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(
      200,
    );
    expect(h.jira.calls.every((c) => c.headers.authorization === authOf(ADA, ADA_TOKEN))).toBe(true);
    // Nothing in a request can name whose credential to use.
    const named = await h
      .as(BOB)
      .send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-testing', as: `id-of-${ADA}` });
    expect(named.status).toBe(400);
    const header = await h
      .as(BOB)
      .send(
        'POST',
        '/api/issues/CLAIM-2/move',
        { toStage: 'in-testing' },
        { ...JSON_HEADERS, authorization: authOf(ADA, ADA_TOKEN) },
      );
    expect(header.body.error).toBe('not_allowed_by_jira');
  });

  test('on a shared server the shared credential is never used for a move, whoever asks', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    await h.as(ADA).send('POST', '/api/issues/CLAIM-2/rank', { before: 'CLAIM-1' });
    await h.as(ADA).send('POST', '/api/issues/CLAIM-71/priority', { priority: 'High' });
    await h.as(CAT).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-review' });
    expect(h.writes().length).toBe(3);
    const shared = authOf('bot@example.com', SHARED_TOKEN);
    for (const call of h.all()) {
      // Only reads of the boards are ever made as the shared account.
      if (call.headers.authorization === shared) {
        expect(call.method === 'GET' || call.path.startsWith('/rest/api/3/search')).toBe(true);
      }
    }
    expect(h.writes().every((c) => c.headers.authorization === authOf(ADA, ADA_TOKEN))).toBe(true);
    expect(h.live.deps().configuredAccount ?? null).toBeNull();
  });

  test('an admin cannot move as someone else, nor read or use their connection', async () => {
    const h = harness();
    await connect(h, BOB, BOB_TOKEN);
    h.reset();
    // Ada is an admin and is not connected.
    expect(
      (await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).body.error,
    ).toBe('not_connected');
    expect((await h.as(ADA).send('POST', '/api/connection/test', {})).body.error).toBe('not_connected');
    expect((await h.as(ADA).send('DELETE', '/api/connection')).body.error).toBe('not_connected');
    expect(h.store?.people.count('person-tracker')).toBe(1);
    expect(h.jira.calls).toEqual([]);
    for (const path of ['/api/connection', '/api/secrets', '/api/audit', '/api/settings']) {
      expect(JSON.stringify((await h.as(ADA).get(path)).body)).not.toContain('Bob Reader');
    }
    noTokenAnywhere(h);
  });

  test('several transitions are offered as choices with a 409, and the one chosen is made', async () => {
    const transitions: FakeTransition[] = [
      { id: '11', name: 'Start', to: 'In Dev' },
      { id: '12', name: 'Start pairing', to: 'Pairing' },
    ];
    const h = harness(
      { tracker: jira({ enabled: true }, { statusMap: { ...statusMap, Pairing: 'in-build' } }) },
      { jira: { transitions } },
    );
    await connect(h, ADA, ADA_TOKEN);
    const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({
      error: 'choose_transition',
      message: MOVE_PHRASES.choose_transition,
      choices: [
        { id: '11', name: 'Start', toStatus: 'In Dev' },
        { id: '12', name: 'Start pairing', toStatus: 'Pairing' },
      ],
    });
    const chosen = await h
      .as(ADA)
      .send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build', transitionId: '12' });
    expect(chosen.body.now).toMatchObject({ stage: 'in-build', status: 'Pairing' });
  });

  test("no such move, and a move that needs a screen, are fixed phrases with the issue's link", async () => {
    const h = harness(
      {},
      { jira: { transitions: [{ id: '1', name: 'Start', to: 'In Dev', hasScreen: true }] } },
    );
    await connect(h, ADA, ADA_TOKEN);
    const screen = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([screen.status, screen.body.error, screen.body.message, screen.body.url]).toEqual([
      409,
      'move_in_jira',
      MOVE_PHRASES.move_in_jira,
      'https://example.atlassian.net/browse/CLAIM-2',
    ]);
    const none = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-testing' });
    expect([none.status, none.body.error, none.body.message, none.body.url]).toEqual([
      409,
      'no_such_move',
      MOVE_PHRASES.no_such_move,
      'https://example.atlassian.net/browse/CLAIM-2',
    ]);
    expect(h.writes()).toEqual([]);
  });

  test('a label that fails after the status changed says exactly what was done and what was not', async () => {
    const labelled = Object.fromEntries(
      Object.entries(statusMap).filter(
        ([, stage]) => !['proposed', 'being-sliced', 'sliced', 'committed'].includes(stage),
      ),
    );
    const h = harness({
      tracker: jira({ enabled: true }, { statusMap: labelled, stageLabels: { committed: 'rf-committed' } }),
    });
    await connect(h, ADA, ADA_TOKEN);
    h.jira.failWhen((call) => call.method === 'PUT', 500);
    const move = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', {
      toStage: 'committed',
      confirmLabels: true,
    });
    expect(move.status).toBe(502);
    expect(move.body.error).toBe('move_partial');
    expect(move.body.message).toBe(
      'Only part of the move was made. The status was changed to "Backlog". The label that says Committed was not set, so the boards do not show it there yet. Make the move again, or finish it in Jira.',
    );
    expect(move.body.url).toBe('https://example.atlassian.net/browse/CLAIM-2');
    expect(JSON.stringify(move.body)).not.toContain('secret detail');
  });

  test('an issue key of another project, or of a shape that is not a key, never reaches Jira', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    for (const key of [
      'OPS-7',
      'CLAIMS-1',
      'CLAIM',
      'CLAIM-',
      '-1',
      'CLAIM-1x',
      'CLAIM-1%2F..%2F..%2Fmyself',
      '..%2FCLAIM-1',
      'CLAIM-1%3Fexpand',
      'CLAIM-1%0A',
      '%20CLAIM-1',
      `CLAIM-${'9'.repeat(40)}`,
      '__proto__',
      'CLAIM-1;x',
    ]) {
      for (const [path, body] of [
        [`/api/issues/${key}/move`, { toStage: 'in-build' }],
        [`/api/issues/${key}/rank`, { before: 'CLAIM-1' }],
        [`/api/issues/${key}/priority`, { priority: 'High' }],
      ] as const) {
        const answer = await h.as(ADA).send('POST', path, body);
        expect([400, 404]).toContain(answer.status);
        if (answer.status === 400) expect(answer.body.error).toBe('bad_issue_key');
      }
      expect([400, 404]).toContain((await h.as(ADA).get(`/api/issues/${key}/priorities`)).status);
    }
    for (const other of ['OPS-7', 'x', 'CLAIM-2/../x', '']) {
      expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/rank', { after: other })).status).toBe(400);
    }
    expect(h.jira.calls).toEqual([]);
  });

  test('the body is exactly what a move takes, as JSON', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    const bad: Array<[string, unknown]> = [
      ['/api/issues/CLAIM-2/move', {}],
      ['/api/issues/CLAIM-2/move', { toStage: 'done' }],
      ['/api/issues/CLAIM-2/move', { toStage: 'in-build', transitionId: '../x' }],
      ['/api/issues/CLAIM-2/move', { toStage: 'in-build', status: 'Released' }],
      ['/api/issues/CLAIM-2/move', { toStage: 'in-build', keys: ['CLAIM-3'] }],
      ['/api/issues/CLAIM-2/move', [{ toStage: 'in-build' }]],
      ['/api/issues/CLAIM-2/rank', {}],
      ['/api/issues/CLAIM-2/rank', { before: 'CLAIM-1', after: 'CLAIM-3' }],
      ['/api/issues/CLAIM-2/rank', { before: ['CLAIM-1'] }],
      ['/api/issues/CLAIM-71/priority', {}],
      ['/api/issues/CLAIM-71/priority', { priority: 7 }],
      ['/api/issues/CLAIM-71/priority', { priority: 'High', assignee: 'x' }],
      ['/api/issues/CLAIM-2/move', '{ not json'],
    ];
    for (const [path, body] of bad) {
      const answer = await h.as(ADA).send('POST', path, body);
      expect([answer.status, answer.body.error]).toEqual([400, 'bad_request']);
    }
    expect(h.jira.calls).toEqual([]);
  });

  test('cross-site: a write that is not JSON sent as JSON is refused on every new route', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    const routes: Array<[string, string, string]> = [
      ['POST', '/api/issues/CLAIM-2/move', JSON.stringify({ toStage: 'in-build' })],
      ['POST', '/api/issues/CLAIM-2/rank', JSON.stringify({ before: 'CLAIM-1' })],
      ['POST', '/api/issues/CLAIM-71/priority', JSON.stringify({ priority: 'High' })],
      ['PUT', '/api/connection', JSON.stringify({ token: BOB_TOKEN })],
      ['POST', '/api/connection/test', '{}'],
      ['DELETE', '/api/connection', ''],
    ];
    for (const [method, path, body] of routes) {
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', '']) {
        const answer = await h
          .as(ADA)
          .send(method, path, body === '' ? undefined : body, type ? { 'content-type': type } : {});
        expect([answer.status, answer.body.error]).toEqual([415, 'json_needed']);
      }
    }
    // A move is never made by a GET.
    expect((await h.as(ADA).get('/api/issues/CLAIM-2/move')).status).toBe(404);
    expect(h.jira.calls).toEqual([]);
    expect((await h.as(ADA).get('/api/connection')).body.connected).toBe(true);
  });

  test('with local identity the new routes answer only to loopback host names', async () => {
    const h = harness({
      identity: local,
      store: undefined,
      admins: [],
      tracker: jira({ enabled: true, useConfiguredAccount: true }),
    });
    const app = createApp(h.live.deps(), { live: h.live, logError: () => undefined });
    const answer = await app.request('/api/issues/CLAIM-2/move', {
      method: 'POST',
      headers: { ...JSON_HEADERS, host: 'evil.example' },
      body: JSON.stringify({ toStage: 'in-build' }),
    });
    expect(answer.status).toBe(403);
    expect(h.jira.calls).toEqual([]);
  });

  test('the routes are part of the boards: with that module off they are not there', async () => {
    const h = harness({ modules: { plan: false, review: false, boardSummary: false } });
    await connect(h, ADA, ADA_TOKEN);
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(
      404,
    );
  });

  test("Jira's own words never reach the browser or the log", async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    for (const status of [400, 403, 404, 409, 500] as const) {
      h.jira.failWhen((call) => call.method === 'POST' && call.path.includes('/transitions'), status);
      const answer = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
      expect(answer.body.message).toBe(MOVE_PHRASES[answer.body.error as keyof typeof MOVE_PHRASES]);
      expect(answer.body.cause).toBe(`Jira answered ${status}`);
    }
    h.jira.failWhen((call) => call.method === 'POST' && call.path.includes('/transitions'), 'network');
    const down = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([down.status, down.body.error, down.body.message]).toEqual([
      502,
      'jira_unavailable',
      MOVE_PHRASES.jira_unavailable,
    ]);
    expect([...h.seen, ...h.logged].join('\n')).not.toContain('secret detail');
    noTokenAnywhere(h);
  });

  test('a person is held to a bound on how often, each on their own count', async () => {
    const h = harness({ tracker: jira({ enabled: true, perMinute: 3 }) });
    await connect(h, ADA, ADA_TOKEN);
    await connect(h, BOB, BOB_TOKEN);
    // Connecting counted once for each.
    for (let i = 0; i < 2; i += 1) {
      expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'released' })).status).toBe(
        400,
      );
    }
    const calls = h.jira.calls.length;
    const over = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([over.status, over.body.error, over.body.message]).toEqual([
      429,
      'too_many_requests',
      MOVE_PHRASES.too_many_requests,
    ]);
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/rank', { before: 'CLAIM-1' })).status).toBe(
      429,
    );
    expect((await h.as(ADA).send('POST', '/api/connection/test', {})).status).toBe(429);
    expect(h.jira.calls.length).toBe(calls);
    // Looking up the priorities is a read: it has a bound of its own and does not spend this one.
    expect((await h.as(ADA).get('/api/issues/CLAIM-71/priorities')).status).toBe(200);
    // Bob's count is his own.
    expect((await h.as(BOB).get('/api/issues/CLAIM-71/priorities')).status).toBe(200);
    // A minute on, Ada may again.
    h.now.at += 61_000;
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(
      200,
    );
  });

  test('after a move the tracker is read afresh: what it held is dropped', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    let forgotten = 0;
    const live: Live = {
      ...h.live,
      deps: () => {
        const deps = h.live.deps();
        return { ...deps, tracker: Object.assign(deps.tracker, { forget: () => (forgotten += 1) }) };
      },
    };
    const app = createApp(
      {
        ...live.deps(),
        identity: { identify: async () => ({ id: `id-of-${ADA}`, name: 'Ada', email: ADA }) },
      },
      { live, logError: () => undefined },
    );
    const send = (path: string, body: unknown) =>
      app.request(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
    expect((await send('/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(200);
    expect(forgotten).toBe(1);
    expect((await send('/api/issues/CLAIM-2/rank', { before: 'CLAIM-1' })).status).toBe(200);
    expect((await send('/api/issues/CLAIM-71/priority', { priority: 'High' })).status).toBe(200);
    expect(forgotten).toBe(3);
    // A refused move changed nothing, so nothing is dropped.
    expect((await send('/api/issues/CLAIM-2/move', { toStage: 'released' })).status).toBe(400);
    expect(forgotten).toBe(3);
  });

  test('rank and priority answer with what Jira now says', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    const ranked = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/rank', { before: 'CLAIM-1' });
    expect(ranked.status).toBe(200);
    expect(ranked.body.now).toMatchObject({
      key: 'CLAIM-2',
      rank: h.jira.issue('CLAIM-2')?.fields[RANK_FIELD],
    });
    expect((await h.as(ADA).get('/api/issues/CLAIM-71/priorities')).body).toEqual({
      current: 'Medium',
      allowed: ['Highest', 'High', 'Medium', 'Low'],
    });
    const set = await h.as(ADA).send('POST', '/api/issues/CLAIM-71/priority', { priority: 'Highest' });
    expect(set.body.now).toMatchObject({ key: 'CLAIM-71', priority: 'Highest' });
    const refused = await h.as(ADA).send('POST', '/api/issues/CLAIM-71/priority', { priority: 'Blocker' });
    expect([refused.status, refused.body.error]).toEqual([400, 'priority_not_allowed']);
    const slice = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/priority', { priority: 'High' });
    expect([slice.status, slice.body.error, slice.body.message]).toEqual([
      409,
      'not_a_defect',
      MOVE_PHRASES.not_a_defect,
    ]);
  });
});

describe('a planted or relabelled row', () => {
  test("one person's sealed value put under another person does not open, and no move is made with it", async () => {
    const path = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
    void path;
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const file = join(mkdtempSync(join(tmpdir(), 'rf-moves-')), 'store.db');
    const key = readKey(newKey(), 'K');
    const store = openStore({ path: file, key, schemas: settingSchemas() });
    const h = harness({}, { store });
    await connect(h, ADA, ADA_TOKEN);
    await connect(h, BOB, BOB_TOKEN);
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(file);
    // Bob's row is given Ada's sealed value by someone with the file.
    db.exec('UPDATE people SET sealed = (SELECT sealed FROM people ORDER BY at LIMIT 1)');
    db.close();
    h.reset();
    const move = await h.as(BOB).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([move.status, move.body.error]).toEqual([409, 'reconnect_needed']);
    expect(h.jira.calls).toEqual([]);
    expect((await h.as(BOB).get('/api/connection')).body).toMatchObject({
      connected: false,
      needsReconnect: true,
    });
    noTokenAnywhere(h);
    store.close();
  });
});

describe('one person on their own machine', () => {
  test('tracker.moves.useConfiguredAccount moves with the account the config names, with nothing to connect', async () => {
    const h = harness({
      identity: local,
      store: undefined,
      admins: [],
      tracker: jira({ enabled: true, useConfiguredAccount: true }),
    });
    expect((await h.as(null).get('/api/connection')).body).toMatchObject({
      enabled: true,
      connected: true,
      via: 'configured-account',
    });
    const move = await h.as(null).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect(move.status).toBe(200);
    expect(h.writes().every((c) => c.headers.authorization === authOf('bot@example.com', SHARED_TOKEN))).toBe(
      true,
    );
    noTokenAnywhere(h);
  });

  test('without it the local person pastes a token like anyone else, and that one is used', async () => {
    const h = harness({ identity: local, admins: [] });
    expect(
      (await h.as(null).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).body.error,
    ).toBe('not_connected');
    // The local person's sign-in email is their own machine's: another account's address must be allowed in the file.
    expect((await connect(h, 'x', ADA_TOKEN, { email: ADA })).body.error).toBe('email_mismatch');
    const allowed = harness({
      identity: local,
      admins: [],
      tracker: jira({ enabled: true, allowOtherAccountEmail: true }),
    });
    expect((await connect(allowed, 'x', ADA_TOKEN, { email: ADA })).status).toBe(200);
    expect(
      (await allowed.as(null).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status,
    ).toBe(200);
    expect(allowed.writes().every((c) => c.headers.authorization === authOf(ADA, ADA_TOKEN))).toBe(true);
  });
});

describe('the sample data', () => {
  test('is moved in memory by the one local person, and nothing leaves the process', async () => {
    const config = RangefinderConfigSchema.parse({
      modules: { plan: false, review: false, boardSummary: true },
      tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } },
      identity: local,
      demo: true,
      board: { askRightSize: false },
    });
    const live = composeLive(config, {});
    const app = createApp(live.deps(), { live });
    const connection = await (await app.request('/api/connection')).json();
    expect(connection).toMatchObject({ enabled: true, connected: true, via: 'sample-data' });
    const move = await app.request('/api/issues/CLAIM-2/move', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ toStage: 'in-build' }),
    });
    expect(move.status).toBe(200);
    expect((await live.deps().tracker.getSlice('CLAIM-2'))?.stage).toBe('in-build');
  });
});

describe("nothing but a person's request starts a move", () => {
  const SRC = fileURLToPath(new URL('../../', import.meta.url));
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (name === 'node_modules' || name === 'dist' || name === 'test-support') return [];
      if (statSync(path).isDirectory()) return sources(path);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });

  test("only the server's moves module ever calls a move; no scheduler, model path or summary names one", () => {
    const calling = /\b(?:trackerMoves|moveToStage|setPriority)\b|\.rank\(/;
    const callers = sources(SRC)
      .filter((path) => !path.includes('/packages/web/'))
      .filter((path) => calling.test(readFileSync(path, 'utf8')))
      .map((path) => path.slice(SRC.length))
      .sort();
    expect(callers).toEqual([
      // The adapters that make a move, and the port that names it.
      'adapter-jira/src/jira-moves.ts',
      'adapter-memory/src/memory-tracker-moves.ts',
      // Where the adapter is built and handed on.
      'compose/src/compose.ts',
      'compose/src/live.ts',
      'ports/src/tracker-moves.ts',
      // The routes, and the one caller: inside a request a signed-in person made.
      'server/src/app.ts',
      // Putting a feature's slices in order: a person's request, which asks Moves to rank.
      'server/src/authoring.ts',
      'server/src/moves.ts',
    ]);
    for (const quiet of [
      'server/src/schedule.ts',
      'server/src/board.ts',
      'server/src/plan-server-draft.ts',
      'server/src/plan-draft.ts',
      'server/src/review-run.ts',
      'server/src/audit.ts',
      'server/src/start.ts',
    ]) {
      expect(readFileSync(join(SRC, quiet), 'utf8')).not.toMatch(
        /\bMoves\b|trackerMoves|moves\.js|\/api\/issues/,
      );
    }
    for (const pkg of [
      'board-summary',
      'plan',
      'review',
      'adapter-agent-api',
      'adapter-agent-command',
      'cli',
    ]) {
      for (const path of sources(join(SRC, pkg, 'src'))) {
        expect(readFileSync(path, 'utf8')).not.toMatch(/\b(?:trackerMoves|moveToStage|setPriority)\b/);
      }
    }
  });

  test('reading every board, and the summary, makes no move', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    const deps = h.live.deps();
    await buildBoardColumns(deps, null, { logError: () => undefined });
    await buildUpstream(deps, null);
    await buildBoard(deps, null, { logError: () => undefined });
    for (const path of [
      '/api/board/columns',
      '/api/upstream',
      '/api/release',
      '/api/board',
      '/api/slices',
      '/api/connection',
      '/api/me',
      '/api/settings',
    ]) {
      expect((await h.as(ADA).get(path)).status).toBe(200);
    }
    expect(h.writes()).toEqual([]);
    // And none of those reads was made as Ada: her credential is for her moves alone.
    expect(h.jira.calls.some((c) => c.headers.authorization === authOf(ADA, ADA_TOKEN))).toBe(false);
  });

  test('the scheduled summary is made and sent without a move, though moves are on and a person is connected', async () => {
    const config = RangefinderConfigSchema.parse({
      modules: { plan: false, review: false, boardSummary: true },
      tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } },
      identity: local,
      demo: true,
      notifier: { kind: 'webhook', urlEnv: 'HOOK' },
      schedule: {
        boardSummary: {
          at: '08:45',
          timeZone: 'UTC',
          days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
        },
      },
    });
    const live = composeLive(config, { HOOK: 'https://hooks.example/x' });
    let called = 0;
    const spy = new Proxy(
      {},
      {
        get: () => () => {
          called += 1;
          throw new Error('a move was called');
        },
      },
    );
    let at = Date.parse('2026-11-24T08:44:00Z');
    const sent: unknown[] = [];
    const timers: Array<() => void> = [];
    const deps = {
      ...live.deps(),
      trackerMoves: spy as never,
      clock: { now: () => new Date(at) },
      notifier: { send: async (message: unknown) => void sent.push(message) },
    };
    startSchedule(deps, {
      setTimer: (fn) => {
        timers.push(fn);
        return () => undefined;
      },
    });
    at = Date.parse('2026-11-24T08:45:30Z');
    timers.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent).toHaveLength(1);
    expect(called).toBe(0);
  });
});

describe('after the security review', () => {
  /** An app over the harness's live deps whose tracker counts how often it is told to forget. */
  function counting(h: Harness) {
    let forgotten = 0;
    const live: Live = {
      ...h.live,
      deps: () => {
        const deps = h.live.deps();
        return { ...deps, tracker: Object.assign(deps.tracker, { forget: () => (forgotten += 1) }) };
      },
    };
    const app = createApp(
      {
        ...live.deps(),
        identity: { identify: async () => ({ id: `id-of-${ADA}`, name: 'Ada', email: ADA }) },
      },
      { live, logError: () => undefined },
    );
    const send = async (path: string, body: unknown) => {
      const res = await app.request(path, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Body };
    };
    return { send, forgotten: () => forgotten };
  }
  /** After the first write, every read of an issue as a person fails. */
  const readBackFails = (h: Harness, status: number | 'network' = 503) => {
    let written = false;
    h.jira.failWhen((call) => {
      if (call.method !== 'GET' && !call.path.startsWith('/rest/api/3/search')) written = true;
      return written && call.method === 'GET' && /\/issue\/[A-Z]+-\d+\?/.test(call.path);
    }, status);
  };

  test('a move Jira accepted whose read-back fails is answered as made, never as refused, and the tracker forgets', async () => {
    for (const [path, body, written] of [
      ['/api/issues/CLAIM-2/move', { toStage: 'in-build' }, 'The status was changed to "In Dev".'],
      ['/api/issues/CLAIM-71/priority', { priority: 'High' }, 'The priority was set to "High".'],
      [
        '/api/issues/CLAIM-2/rank',
        { before: 'CLAIM-1' },
        'It was put just before CLAIM-1 in the order of rank.',
      ],
    ] as const) {
      for (const failure of [503, 404, 'network'] as const) {
        const h = harness();
        await connect(h, ADA, ADA_TOKEN);
        const app = counting(h);
        readBackFails(h, failure);
        const answer = await app.send(path, body);
        expect([path, failure, answer.status]).toEqual([path, failure, 200]);
        expect(answer.body).toEqual({ now: null, written });
        expect(app.forgotten()).toBe(1);
        expect(h.writes()).toHaveLength(1);
      }
    }
  });

  test('so is the label step', async () => {
    const labelled = Object.fromEntries(
      Object.entries(statusMap).filter(
        ([, stage]) => !['proposed', 'being-sliced', 'sliced', 'committed'].includes(stage),
      ),
    );
    const h = harness({
      tracker: jira({ enabled: true }, { statusMap: labelled, stageLabels: { committed: 'rf-committed' } }),
    });
    await connect(h, ADA, ADA_TOKEN);
    const app = counting(h);
    let labelled_ = false;
    h.jira.failWhen((call) => {
      if (call.method === 'PUT') labelled_ = true;
      return labelled_ && call.method === 'GET';
    }, 503);
    const answer = await app.send('/api/issues/CLAIM-2/move', { toStage: 'committed', confirmLabels: true });
    expect([answer.status, answer.body]).toEqual([
      200,
      { now: null, written: 'The status was changed to "Backlog". The label rf-committed was added.' },
    ]);
    expect(app.forgotten()).toBe(1);
  });

  test('a refusal says whether anything was written: the tracker forgets when it was, and not when it was not', async () => {
    const labelled = Object.fromEntries(
      Object.entries(statusMap).filter(
        ([, stage]) => !['proposed', 'being-sliced', 'sliced', 'committed'].includes(stage),
      ),
    );
    const h = harness({
      tracker: jira({ enabled: true }, { statusMap: labelled, stageLabels: { committed: 'rf-committed' } }),
    });
    await connect(h, ADA, ADA_TOKEN);
    const app = counting(h);
    const before = await app.send('/api/issues/CLAIM-1/move', { toStage: 'released' });
    expect([before.status, before.body.changed]).toEqual([400, false]);
    const none = await app.send('/api/issues/CLAIM-2/move', { toStage: 'in-review', transitionId: '999' });
    expect([none.body.error, none.body.changed]).toEqual(['no_such_move', false]);
    expect(app.forgotten()).toBe(0);
    h.jira.failWhen((call) => call.method === 'PUT', 500);
    const partial = await app.send('/api/issues/CLAIM-2/move', { toStage: 'committed', confirmLabels: true });
    expect([partial.body.error, partial.body.changed]).toEqual(['move_partial', true]);
    expect(app.forgotten()).toBe(1);
    // Jira not answering a write: whether it was made is not known, so the board is read again.
    h.jira.failWhen((call) => call.method === 'POST' && call.path.includes('/transitions'), 'network');
    const down = await app.send('/api/issues/CLAIM-2/move', { toStage: 'in-testing' });
    expect([down.body.error, down.body.changed]).toEqual(['jira_unavailable', true]);
    expect(app.forgotten()).toBe(2);
  });

  test('a move that changes labels is confirmed first, with exactly the labels', async () => {
    const h = harness({
      tracker: jira(
        { enabled: true },
        {
          stageLabels: { closed: 'rf-closed' },
          statusMap: Object.fromEntries(Object.entries(statusMap).filter(([, stage]) => stage !== 'closed')),
        },
      ),
    });
    await connect(h, ADA, ADA_TOKEN);
    const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-307/move', { toStage: 'closed' });
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({
      error: 'confirm_labels',
      message: MOVE_PHRASES.confirm_labels,
      labels: { add: ['rf-closed'], remove: [] },
      changed: false,
    });
    expect(h.writes()).toEqual([]);
    for (const confirmLabels of [false, 'yes', 1]) {
      const odd = await h
        .as(ADA)
        .send('POST', '/api/issues/CLAIM-307/move', { toStage: 'closed', confirmLabels });
      expect(odd.status).toBe(400);
    }
    const done = await h
      .as(ADA)
      .send('POST', '/api/issues/CLAIM-307/move', { toStage: 'closed', confirmLabels: true });
    expect(done.body.now.stage).toBe('closed');
  });

  test("while moves are on no admin can change which labels a move writes: the setting is the file's", async () => {
    const h = harness({ tracker: jira({ enabled: true }, { stageLabels: { closed: 'rf-closed' } }) });
    const put = await h
      .as(ADA)
      .send('PUT', '/api/settings/tracker.stageLabels', { value: { closed: 'everyone-watches-this' } });
    expect([put.status, put.body.error]).toEqual([409, 'setting_not_applicable']);
    const read = await h.as(ADA).get('/api/settings');
    const setting = read.body.settings.find((one: Body) => one.key === 'tracker.stageLabels');
    expect(setting).toMatchObject({ applies: false });
    expect(setting.whyNot).toMatch(/^It is set in the config file while moves are on \(tracker\.moves\)/);
    expect(setting.whyNot).toContain('closed is rf-closed');
    // A value put in the store some other way (before moves were switched on, say) is not used.
    h.store?.settings.set(
      'tracker.stageLabels',
      { closed: 'everyone-watches-this' },
      { name: 'Ada', email: ADA },
    );
    const after = await h.as(ADA).get('/api/settings');
    expect(after.body.problems).toEqual([
      { key: 'tracker.stageLabels', message: 'is changed in the app but does not apply here' },
    ]);
    const tracker = h.live.deps().config.tracker;
    expect(tracker.kind === 'jira' && tracker.stageLabels).toEqual({ closed: 'rf-closed' });
    // And it can still be cleared.
    expect((await h.as(ADA).send('DELETE', '/api/settings/tracker.stageLabels')).status).toBe(200);
  });

  test('rank is for slices: the route refuses anything else before anything is written', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    for (const [key, other] of [
      ['CLAIM-71', 'CLAIM-2'],
      ['CLAIM-2', 'CLAIM-14'],
      ['CLAIM-101', 'CLAIM-2'],
    ]) {
      const answer = await h.as(ADA).send('POST', `/api/issues/${key}/rank`, { before: other });
      expect([answer.status, answer.body.error, answer.body.message]).toEqual([
        409,
        'not_movable',
        MOVE_PHRASES.not_movable,
      ]);
    }
    expect(h.writes()).toEqual([]);
  });

  test('a card says whether the server would move it, so the page and the server agree', async () => {
    const plain = harness();
    const board = (await plain.as(ADA).get('/api/board/columns')).body;
    expect(board.cards.length).toBeGreaterThan(3);
    // Said only when a card is not movable: one that says nothing is one the server would move.
    const says = (card: Body) => 'movable' in card || 'movableWhy' in card;
    expect(board.cards.some(says)).toBe(false);
    expect(board.cards.flatMap((card: Body) => card.tasks).some(says)).toBe(false);
    expect((await plain.as(ADA).get('/api/upstream')).body.cards.some(says)).toBe(false);
    expect((await plain.as(ADA).get('/api/release')).body.slices.some(says)).toBe(false);

    // With stories shown together switched on, a story no other shares a title with is a slice
    // of one: it says nothing, and is moved as any story is. (Slices of several stories have
    // tests of their own, below.)
    const grouped = harness({
      tracker: jira({ enabled: true }, { platformStories: { platforms: { ios: { prefixes: ['[iOS]'] } } } }),
    });
    await connect(grouped, ADA, ADA_TOKEN);
    for (const [path, list] of [
      ['/api/board/columns', 'cards'],
      ['/api/upstream', 'cards'],
      ['/api/release', 'slices'],
    ] as const) {
      const cards = (await grouped.as(ADA).get(path)).body[list];
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.some(says)).toBe(false);
    }
    const tasks = (await grouped.as(ADA).get('/api/board/columns')).body.cards.flatMap(
      (card: Body) => card.tasks,
    );
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.some((task: Body) => 'movable' in task)).toBe(false);
    // What the flag says is what the server does.
    expect(
      (await grouped.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status,
    ).toBe(200);
    expect(
      (await grouped.as(ADA).send('POST', '/api/issues/CLAIM-14/move', { toStage: 'in-review' })).status,
    ).toBe(200);
  });

  test('looking up priorities has a bound of its own, and it holds', async () => {
    const h = harness({ tracker: jira({ enabled: true, perMinute: 2 }) });
    await connect(h, ADA, ADA_TOKEN);
    // Ten reads for a bound of two moves: five times as many.
    for (let i = 0; i < 10; i += 1) {
      expect((await h.as(ADA).get('/api/issues/CLAIM-71/priorities')).status).toBe(200);
    }
    const over = await h.as(ADA).get('/api/issues/CLAIM-71/priorities');
    expect([over.status, over.body.error]).toEqual([429, 'too_many_requests']);
    // The moves themselves are untouched by all that reading.
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(
      200,
    );
  });

  test('a write that says it comes from another site is refused, on every route that writes as a person', async () => {
    const h = harness({ server: { host: '0.0.0.0', port: 4400, publicUrl: 'https://rangefinder.example' } });
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    const routes: Array<[string, string, unknown]> = [
      ['POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' }],
      ['POST', '/api/slices/CLAIM-2/claim', { team: 'claims' }],
      ['POST', '/api/issues/CLAIM-2/rank', { before: 'CLAIM-1' }],
      ['POST', '/api/issues/CLAIM-71/priority', { priority: 'High' }],
      ['PUT', '/api/connection', { token: BOB_TOKEN }],
      ['POST', '/api/connection/test', {}],
      ['DELETE', '/api/connection', undefined],
    ];
    for (const [method, path, body] of routes) {
      for (const headers of [
        { 'sec-fetch-site': 'cross-site' },
        { origin: 'https://evil.example' },
        { origin: 'null' },
        { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
        { origin: 'http://localhost', 'sec-fetch-site': 'cross-site' },
        { origin: 'https://rangefinder.example.evil.example' },
      ]) {
        const answer = await h.as(ADA).send(method, path, body, { ...JSON_HEADERS, ...headers });
        expect([method, path, headers, answer.status, answer.body]).toEqual([
          method,
          path,
          headers,
          403,
          { error: 'cross_site' },
        ]);
      }
    }
    expect(h.jira.calls).toEqual([]);
    expect((await h.as(ADA).get('/api/connection')).body.connected).toBe(true);
  });

  test('the same site, a browser that says nothing, and the address the deployment is known by all pass', async () => {
    const h = harness({ server: { host: '0.0.0.0', port: 4400, publicUrl: 'https://rangefinder.example' } });
    await connect(h, ADA, ADA_TOKEN);
    for (const headers of [
      {},
      { 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'none' },
      // The app's own request, as the test client addresses it.
      { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' },
      // Behind the proxy: the browser's origin is the public address, whatever the app was reached by.
      { origin: 'https://rangefinder.example', 'sec-fetch-site': 'same-origin' },
    ]) {
      const answer = await h
        .as(ADA)
        .send('POST', '/api/connection/test', {}, { ...JSON_HEADERS, ...headers });
      expect([headers, answer.status]).toEqual([headers, 200]);
    }
    // Reads are not held to it: a link from elsewhere may open a page.
    expect((await h.as(ADA).get('/api/connection')).status).toBe(200);
  });

  test('a connection row that cannot be read says so when tested, and can still be removed', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const file = join(mkdtempSync(join(tmpdir(), 'rf-m-')), 'store.db');
    const store = openStore({ path: file, key: readKey(newKey(), 'K'), schemas: settingSchemas() });
    const h = harness({}, { store });
    await connect(h, ADA, ADA_TOKEN);
    await connect(h, BOB, BOB_TOKEN);
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(file);
    db.exec('UPDATE people SET sealed = (SELECT sealed FROM people ORDER BY at LIMIT 1)');
    db.close();
    h.reset();
    const tested = await h.as(BOB).send('POST', '/api/connection/test', {});
    expect([tested.status, tested.body.error, tested.body.message]).toEqual([
      409,
      'connection_unreadable',
      CONNECTION_REFUSALS.connection_unreadable,
    ]);
    expect(h.jira.calls).toEqual([]);
    const removed = await h.as(BOB).send('DELETE', '/api/connection');
    expect([removed.status, removed.body.connected, removed.body.needsReconnect]).toEqual([
      200,
      false,
      false,
    ]);
    expect(store.people.count('person-tracker')).toBe(1);
    store.close();
  });

  test("a transition Jira answers 400 to is the workflow's refusal, with the issue's link", async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    h.jira.failWhen((call) => call.method === 'POST' && call.path.includes('/transitions'), 400);
    const answer = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([
      answer.status,
      answer.body.error,
      answer.body.message,
      answer.body.url,
      answer.body.changed,
    ]).toEqual([
      409,
      'workflow_refused',
      "Jira's workflow refused this move (a condition or a validator of the transition): make it in Jira.",
      'https://example.atlassian.net/browse/CLAIM-2',
      false,
    ]);
  });
});

describe('a slice shown from several stories moves all of them together', () => {
  const platformStories = {
    platforms: {
      ios: { prefixes: ['[iOS]'] },
      android: { prefixes: ['[And]'] },
      web: { prefixes: ['[Web]'] },
    },
  };
  const story = (key: string, summary: string, status = 'Ready for Dev') => ({
    key,
    fields: {
      summary,
      issuetype: { name: 'Story' },
      status: { name: status },
      updated: '2026-11-20T10:00:00.000+1100',
      labels: [],
      description: null,
      [RANK_FIELD]: `0|r${key.replace(/\D/g, '').padStart(5, '0')}:`,
    },
  });
  const extraIssues = () => [
    story('CLAIM-812', '[And] Status polling'),
    story('CLAIM-813', '[iOS] Status polling'),
    story('CLAIM-814', '[Web] Status polling'),
    {
      key: 'CLAIM-840',
      fields: {
        summary: 'Task CLAIM-840',
        issuetype: { name: 'Sub-task' },
        status: { name: 'In Dev' },
        parent: { key: 'CLAIM-813' },
        labels: [],
      },
    },
    ...Array.from({ length: 13 }, (_, at) =>
      story(`CLAIM-${900 + at}`, `${at % 2 ? '[iOS]' : '[And]'} Wide`),
    ),
    // Exactly as many stories as are changed in one go.
    ...Array.from({ length: 12 }, (_, at) =>
      story(`CLAIM-${950 + at}`, `${at % 2 ? '[iOS]' : '[And]'} Broad`),
    ),
  ];
  const grouped = async (
    moves: Record<string, unknown> = { enabled: true },
    jiraOptions: FakeJiraOptions = {},
  ) => {
    const h = harness(
      { tracker: jira(moves, { platformStories }) },
      { jira: { extraIssues: extraIssues(), ...jiraOptions } },
    );
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    return h;
  };
  const move = (h: Harness, body: Record<string, unknown>, email = ADA) =>
    h.as(email).send('POST', '/api/issues/CLAIM-812/move', { toStage: 'in-build', ...body });
  const confirmedMove = async (h: Harness, email = ADA) => {
    const asked = await move(h, {}, email);
    expect(asked.body.error).toBe('confirm_group');
    return move(
      h,
      { confirmMembers: asked.body.members.map((m: Body) => m.key), confirmPlan: asked.body.plan },
      email,
    );
  };
  const MEMBERS = ['CLAIM-812', 'CLAIM-813', 'CLAIM-814'];

  test('the cards say what the server would do: the slice moves, its stories do not on their own', async () => {
    const h = await grouped();
    const board = (await h.as(ADA).get('/api/board/columns')).body;
    const card = board.cards.find((held: Body) => held.key === 'CLAIM-812');
    expect('movable' in card).toBe(false);
    expect(card.stories).toEqual(MEMBERS);
    const tasks = Object.fromEntries(card.tasks.map((task: Body) => [task.key, task]));
    for (const key of MEMBERS) {
      expect(tasks[key].movable).toBe(false);
      expect(tasks[key].movableWhy).toMatch(/move the slice/);
    }
    // A sub-task of one of the stories is a task as any other, and is moved as one.
    expect('movable' in tasks['CLAIM-840']).toBe(false);
    // A story on its own is a slice of one: it moves as any story does, and says nothing.
    const alone = board.cards.find((held: Body) => held.key === 'CLAIM-2');
    expect('movable' in alone).toBe(false);
    expect('stories' in alone).toBe(false);
    // More stories than are changed in one go: said on the card, as the server would refuse it.
    const wide = board.cards.find((held: Body) => held.key === 'CLAIM-900');
    expect(wide.movable).toBe(false);
    expect(wide.movableWhy).toMatch(/more than 12 stories/);
    for (const path of ['/api/upstream', '/api/release'] as const) {
      const list = (await h.as(ADA).get(path)).body;
      const cards: Body[] = list.cards ?? list.slices;
      expect(cards.filter((held) => held.movable === false).map((held) => held.key)).toEqual(
        cards.some((held) => held.key === 'CLAIM-900') ? ['CLAIM-900'] : [],
      );
    }
    // What the flags say is what the server does.
    expect(
      (await h.as(ADA).send('POST', '/api/issues/CLAIM-813/move', { toStage: 'in-build' })).body.error,
    ).toBe('move_the_slice');
    expect(
      (await h.as(ADA).send('POST', '/api/issues/CLAIM-900/move', { toStage: 'in-build' })).body.error,
    ).toBe('group_too_large');
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(
      200,
    );
    expect(
      (await h.as(ADA).send('POST', '/api/issues/CLAIM-840/move', { toStage: 'in-review' })).status,
    ).toBe(200);
  });

  test('unconfirmed it answers with the list to confirm, and writes nothing', async () => {
    const h = await grouped();
    const asked = await move(h, {});
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({
      error: 'confirm_group',
      message: MOVE_PHRASES.confirm_group,
      changed: false,
    });
    expect(asked.body.plan).toMatch(/^[a-f0-9]{64}$/);
    expect(asked.body.members.map((m: Body) => [m.key, m.platform, m.from, m.to, m.outcome])).toEqual([
      ['CLAIM-812', 'android', 'planning', 'in-build', 'will_move'],
      ['CLAIM-813', 'ios', 'planning', 'in-build', 'will_move'],
      ['CLAIM-814', 'web', 'planning', 'in-build', 'will_move'],
    ]);
    expect(h.writes()).toEqual([]);
  });

  test('confirmed, every story is moved with the credential of the person who asked, and no other', async () => {
    const h = await grouped();
    const done = await confirmedMove(h);
    expect(done.status).toBe(200);
    expect(done.body.members.map((m: Body) => [m.key, m.outcome])).toEqual(
      MEMBERS.map((key) => [key, 'moved']),
    );
    expect(done.body.now).toMatchObject({ key: 'CLAIM-812', stage: 'in-build' });
    expect(MEMBERS.map((key) => statusOf(h, key))).toEqual(['In Dev', 'In Dev', 'In Dev']);
    expect(h.writes()).toHaveLength(3);
    for (const call of h.writes()) expect(call.headers.authorization).toBe(authOf(ADA, ADA_TOKEN));
    // The board, read again, has the slice where its stories now are.
    const board = (await h.as(ADA).get('/api/board/columns')).body;
    expect(board.cards.find((held: Body) => held.key === 'CLAIM-812').stage).toBe('in-build');
    noTokenAnywhere(h);
  });

  test("the tickets are the tracker's, never the request's: a key sent is compared, and a foreign one refused unsent", async () => {
    const h = await grouped();
    const asked = await move(h, {});
    h.reset();
    // A key of another project, or no key at all, is refused before the credential is read.
    for (const body of [
      { confirmMembers: [...MEMBERS, 'OTHER-1'], confirmPlan: asked.body.plan },
      { confirmMembers: [...MEMBERS, 'nonsense'], confirmPlan: asked.body.plan },
      { transitions: { 'OTHER-1': '31' } },
    ]) {
      const refused = await move(h, body);
      expect(refused.status).toBe(400);
      expect(h.jira.calls).toEqual([]);
    }
    // One of the project that is not of the slice is not added to it: the list is shown again.
    const added = await move(h, { confirmMembers: [...MEMBERS, 'CLAIM-2'], confirmPlan: asked.body.plan });
    expect(added.body.error).toBe('confirm_group');
    expect(added.body.members.map((m: Body) => m.key)).toEqual(MEMBERS);
    expect(h.writes()).toEqual([]);
    expect(
      h.jira.calls.some((call) => call.path.includes('CLAIM-2?') || call.path.includes('CLAIM-2/')),
    ).toBe(false);
    expect(statusOf(h, 'CLAIM-2')).not.toBe('In Dev');
  });

  test('a body with more keys than the cap, or anything else it does not take, is refused', async () => {
    const h = await grouped();
    const many = Array.from({ length: 13 }, (_, at) => `CLAIM-${at + 1}`);
    for (const body of [
      { confirmMembers: many },
      { confirmMembers: [] },
      { confirmMembers: 'CLAIM-812' },
      { confirmPlan: 'not a plan' },
      { members: MEMBERS },
      { transitions: Object.fromEntries(many.map((key) => [key, '31'])) },
    ]) {
      expect((await move(h, body)).status).toBe(400);
    }
    expect(h.jira.calls).toEqual([]);
  });

  test('a story that cannot make the move refuses them all: 409, each ticket with its reason, nothing changed', async () => {
    const transitions = open.map((t) =>
      ['In Dev', 'Code Review'].includes(t.to)
        ? { ...t, onlyIssues: ['CLAIM-812', 'CLAIM-814', 'CLAIM-2'] }
        : t,
    );
    const h = await grouped({ enabled: true }, { transitions });
    const refused = await move(h, {});
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'group_refused', changed: false });
    const second = refused.body.members[1];
    expect(second).toMatchObject({
      key: 'CLAIM-813',
      outcome: 'refused',
      reason: 'no_such_move',
      said: MOVE_PHRASES.no_such_move,
      url: 'https://example.atlassian.net/browse/CLAIM-813',
    });
    expect(h.writes()).toEqual([]);
  });

  test('a failure half way: what moved, what did not and what was not tried, said truthfully, and read afresh', async () => {
    const h = await grouped();
    const asked = await move(h, {});
    await h.as(ADA).get('/api/board/columns');
    h.jira.failWhen((call) => call.method === 'POST' && call.path.includes('CLAIM-813/transitions'), 403);
    const partial = await move(h, {
      confirmMembers: asked.body.members.map((m: Body) => m.key),
      confirmPlan: asked.body.plan,
    });
    expect(partial.status).toBe(502);
    expect(partial.body).toMatchObject({ error: 'move_partial', changed: true });
    expect(partial.body.message).toBe(
      'Only part of the move was made. 1 ticket was moved, 1 was not, and 1 was not attempted: each is listed. Nothing was put back, so what moved stays moved. Make the move again to move the rest, or finish it in Jira.',
    );
    expect(partial.body.members.map((m: Body) => [m.key, m.outcome, m.reason])).toEqual([
      ['CLAIM-812', 'moved', null],
      ['CLAIM-813', 'failed', 'not_allowed_by_jira'],
      ['CLAIM-814', 'not_attempted', null],
    ]);
    expect(partial.body.members[0].said).toBe('The status was changed to "In Dev".');
    expect(partial.body.members[1].said).toBe(`${MOVE_PHRASES.not_allowed_by_jira} (Jira answered 403)`);
    expect(JSON.stringify(partial.body)).not.toContain('secret');
    expect(MEMBERS.map((key) => statusOf(h, key))).toEqual(['In Dev', 'Ready for Dev', 'Ready for Dev']);
    // What the tracker held is dropped: the next board is read from Jira, and shows the slice
    // where its least advanced story still is, with the one that moved as a task ahead of it.
    const card = (await h.as(ADA).get('/api/board/columns')).body.cards.find(
      (c: Body) => c.key === 'CLAIM-812',
    );
    expect(card.stage).toBe('planning');
    expect(card.tasks.find((task: Body) => task.key === 'CLAIM-812').stage).toBe('in-build');
    // Making it again moves the two that are left.
    const again = await confirmedMove(h);
    expect(again.body.members.map((m: Body) => m.outcome)).toEqual(['already', 'moved', 'moved']);
  });

  test('a person Jira does not let write moves nothing, and is told so for the ticket it was refused on', async () => {
    const h = await grouped();
    await connect(h, BOB, BOB_TOKEN);
    h.reset();
    const refused = await confirmedMove(h, BOB);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'group_refused', changed: false });
    expect(refused.body.members.map((m: Body) => [m.outcome, m.reason])).toEqual([
      ['failed', 'not_allowed_by_jira'],
      ['not_attempted', null],
      ['not_attempted', null],
    ]);
    for (const call of h.jira.calls) expect(call.headers.authorization).toBe(authOf(BOB, BOB_TOKEN));
    expect(MEMBERS.map((key) => statusOf(h, key))).toEqual([
      'Ready for Dev',
      'Ready for Dev',
      'Ready for Dev',
    ]);
  });

  test('a person who has not connected, or is signed out, moves none of them', async () => {
    const h = await grouped();
    expect((await move(h, { confirmMembers: MEMBERS, confirmPlan: 'a'.repeat(64) }, CAT)).body.error).toBe(
      'not_connected',
    );
    expect(
      (await h.as(null).send('POST', '/api/issues/CLAIM-812/move', { toStage: 'in-build' })).status,
    ).toBe(401);
    expect(h.jira.calls).toEqual([]);
  });

  test('one grouped move is one act against the bound on moves, however many tickets it changes; asking for its list is none', async () => {
    // Two acts a minute, and connecting was one of them.
    const h = await grouped({ enabled: true, perMinute: 2 });
    // The list changes nothing and is not an act: asked for three times, it is answered three times.
    for (let i = 0; i < 3; i += 1) expect((await move(h, {})).body.error).toBe('confirm_group');
    // The move of all three tickets is one act: the second, and the last this minute.
    expect((await confirmedMove(h)).status).toBe(200);
    expect(h.writes()).toHaveLength(3);
    // A request that may write is an act, and is now past the bound: nothing is asked of Jira for it.
    h.reset();
    const over = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([over.status, over.body.error]).toEqual([429, 'too_many_requests']);
    expect(h.jira.calls).toEqual([]);
  });

  test('what is asked of Jira has a bound of its own, which a slice of many stories cannot get past', async () => {
    // Twelve acts a minute, so a hundred and twenty requests. Asking for the list of a slice of
    // twelve stories asks Jira twenty-five things: a page of stories, every ticket, and every
    // ticket's transitions. The list is no act, so only this bound stands in its way.
    const h = await grouped({ enabled: true, perMinute: 12 });
    const broad = () => h.as(ADA).send('POST', '/api/issues/CLAIM-950/move', { toStage: 'in-build' });
    const answers: Array<[number, string]> = [];
    for (let i = 0; i < 6; i += 1) {
      const answer = await broad();
      answers.push([answer.status, answer.body.error]);
    }
    expect(answers).toEqual([
      [409, 'confirm_group'],
      [409, 'confirm_group'],
      [409, 'confirm_group'],
      [409, 'confirm_group'],
      [429, 'too_many_requests'],
      [429, 'too_many_requests'],
    ]);
    // However often it is asked again, no more is asked of Jira as the person than the bound.
    expect(h.jira.calls.length).toBeLessThanOrEqual(120);
    expect(h.writes()).toEqual([]);
    // A minute on, it may be asked again.
    h.now.at += 61_000;
    expect((await move(h, {})).status).toBe(409);
  });

  test('the stories are read afresh only so often for everyone together; past that it says to try again shortly', async () => {
    const h = await grouped({ enabled: true, perMinute: 60 });
    await connect(h, BOB, BOB_TOKEN);
    h.reset();
    for (let i = 0; i < 6; i += 1) {
      expect((await move(h, {}, i % 2 ? BOB : ADA)).body.error).toBe('confirm_group');
    }
    const searches = () =>
      h.all().filter((call) => String(call.body?.jql).endsWith('ORDER BY key DESC')).length;
    const before = searches();
    const busy = await move(h, {});
    expect(busy.status).toBe(429);
    expect(busy.body).toMatchObject({
      error: 'grouping_busy',
      message: MOVE_PHRASES.grouping_busy,
      changed: false,
    });
    expect(searches()).toBe(before);
    // The boards are read as ever, and a story on its own is moved as ever: neither needs a fresh reading.
    expect((await h.as(ADA).get('/api/board/columns')).status).toBe(200);
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(
      200,
    );
    expect(h.writes()).toHaveLength(1);
  });

  test('each ticket is listed with its title and its status in Jira; one beyond the stage is left as it is', async () => {
    const h = await grouped();
    (h.jira.issue('CLAIM-814') as { fields: Record<string, unknown> }).fields.status = { name: 'In QA' };
    const asked = await move(h, {});
    expect(
      asked.body.members.map((m: Body) => [m.key, m.title, m.status, m.from, m.outcome, m.said]),
    ).toEqual([
      ['CLAIM-812', '[And] Status polling', 'Ready for Dev', 'planning', 'will_move', null],
      ['CLAIM-813', '[iOS] Status polling', 'Ready for Dev', 'planning', 'will_move', null],
      ['CLAIM-814', '[Web] Status polling', 'In QA', 'in-testing', 'left', null],
    ]);
    const done = await move(h, {
      confirmMembers: asked.body.members.map((m: Body) => m.key),
      confirmPlan: asked.body.plan,
    });
    expect(done.body.members.map((m: Body) => m.outcome)).toEqual(['moved', 'moved', 'left']);
    expect(statusOf(h, 'CLAIM-814')).toBe('In QA');
    expect(h.writes()).toHaveLength(2);
    // Asked again: every ticket is there or left, and that is what is said, with nothing written.
    const nothing = await move(h, {});
    expect(nothing.status).toBe(409);
    expect(nothing.body).toMatchObject({
      error: 'nothing_to_move',
      message: MOVE_PHRASES.nothing_to_move,
      changed: false,
    });
    expect(nothing.body.members.map((m: Body) => m.outcome)).toEqual(['already', 'already', 'left']);
    expect(h.writes()).toHaveLength(2);
  });

  test('a ticket Jira did not answer for may or may not have moved: counted and said as that, never as not moved', async () => {
    const h = await grouped();
    const asked = await move(h, {});
    h.jira.failWhen(
      (call) => call.method === 'POST' && call.path.includes('CLAIM-813/transitions'),
      'network',
    );
    const partial = await move(h, {
      confirmMembers: asked.body.members.map((m: Body) => m.key),
      confirmPlan: asked.body.plan,
    });
    expect(partial.status).toBe(502);
    expect(partial.body).toMatchObject({ error: 'move_partial', changed: true });
    expect(partial.body.message).toBe(
      'Only part of the move was made. 1 ticket was moved, 0 were not, 1 may or may not have been moved (Jira did not answer), and 1 was not attempted: each is listed. Nothing was put back, so what moved stays moved. Read the board again to see where each one is, then make the move again to move the rest, or finish it in Jira.',
    );
    expect(partial.body.members.map((m: Body) => m.outcome)).toEqual(['moved', 'unknown', 'not_attempted']);
    expect(partial.body.members[1].said).toMatch(/^It may or may not have been moved: Jira did not answer/);
  });

  test('Jira too busy to make a change: that ticket was not changed, and it says to try again shortly', async () => {
    const h = await grouped();
    const asked = await move(h, {});
    h.jira.failWhen((call) => call.method === 'POST' && call.path.includes('CLAIM-813/transitions'), 429);
    const partial = await move(h, {
      confirmMembers: asked.body.members.map((m: Body) => m.key),
      confirmPlan: asked.body.plan,
    });
    expect(partial.body.members.map((m: Body) => [m.outcome, m.reason])).toEqual([
      ['moved', null],
      ['failed', 'jira_busy'],
      ['not_attempted', null],
    ]);
    expect(partial.body.members[1].said).toBe(`${MOVE_PHRASES.jira_busy} (Jira answered 429)`);
    expect(partial.body.message).toMatch(/1 ticket was moved, 1 was not, and 1 was not attempted/);
    expect(statusOf(h, 'CLAIM-813')).toBe('Ready for Dev');
  });

  test('two requests to move one slice at the same moment: one moves it, the other is refused at once', async () => {
    const h = await grouped();
    const asked = await move(h, {});
    const body = {
      confirmMembers: asked.body.members.map((m: Body) => m.key),
      confirmPlan: asked.body.plan,
    };
    const [first, second] = await Promise.all([move(h, body), move(h, body)]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const refused = first.status === 409 ? first : second;
    expect(refused.body).toMatchObject({
      error: 'slice_busy',
      message: MOVE_PHRASES.slice_busy,
      changed: false,
    });
    expect(h.writes()).toHaveLength(3);
  });

  test('rank: the stories go as one block in one call, as the person', async () => {
    const h = await grouped();
    const done = await h.as(ADA).send('POST', '/api/issues/CLAIM-812/rank', { before: 'CLAIM-2' });
    expect(done.status).toBe(200);
    expect(h.writes()).toHaveLength(1);
    expect(h.writes()[0]).toMatchObject({
      path: '/rest/agile/1.0/issue/rank',
      body: { issues: MEMBERS, rankBeforeIssue: 'CLAIM-2' },
    });
    expect(h.writes()[0]?.headers.authorization).toBe(authOf(ADA, ADA_TOKEN));
    expect(
      (await h.as(ADA).send('POST', '/api/issues/CLAIM-813/rank', { before: 'CLAIM-2' })).body.error,
    ).toBe('move_the_slice');
  });

  test('with stories not shown together, the fields of such a move are unknown fields, as they were', async () => {
    const h = harness();
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    for (const body of [
      { confirmMembers: ['CLAIM-2'] },
      { confirmPlan: 'a'.repeat(64) },
      { transitions: { 'CLAIM-2': '31' } },
    ]) {
      const refused = await h
        .as(ADA)
        .send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build', ...body });
      expect([refused.status, refused.body.error]).toEqual([400, 'bad_request']);
    }
    expect(h.jira.calls).toEqual([]);
    expect((await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' })).status).toBe(
      200,
    );
  });

  test('with moves off nothing changes: no route, and the cards say what they said before', async () => {
    const h = harness({ tracker: jira(null, { platformStories }) }, { jira: { extraIssues: extraIssues() } });
    expect((await move(h, { confirmMembers: MEMBERS })).status).toBe(404);
    expect(h.writes()).toEqual([]);
    const board = (await h.as(ADA).get('/api/board/columns')).body;
    const why = 'Stories shown together as one slice are not moved from here: move the story in Jira.';
    expect(board.cards.length).toBeGreaterThan(0);
    expect(board.cards.every((card: Body) => card.movable === false && card.movableWhy === why)).toBe(true);
    expect(board.cards.some((card: Body) => 'stories' in card)).toBe(false);
    const card = board.cards.find((held: Body) => held.key === 'CLAIM-812');
    expect(card.tasks.find((task: Body) => task.key === 'CLAIM-813')).toMatchObject({
      movable: false,
      movableWhy: why,
    });
    expect('movable' in card.tasks.find((task: Body) => task.key === 'CLAIM-840')).toBe(false);
  });
});

describe('a move that breaks a gate', () => {
  // In build is full: one slice is in it, slices are what is counted, and the limit is one.
  const FULL = {
    board: {
      countBy: 'slice',
      askRightSize: false,
      limits: { ready: null, 'in-build': 1, 'in-testing': null },
    },
  };
  const WHY = 'Agreed at the stand-up: the fix cannot wait.';
  const asPerson = (h: Harness) =>
    h.writes().filter((call) => call.headers.authorization !== authOf('bot@example.com', SHARED_TOKEN));

  test('asks for a comment and writes nothing; with it the move is made, then the comment, both as the person', async () => {
    const h = harness(FULL);
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.gates.map((gate: Body) => gate.id)).toEqual(['column-limit']);
    expect(h.writes()).toEqual([]);
    expect(statusOf(h, 'CLAIM-2')).toBe('Planning');

    const done = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', {
      toStage: 'in-build',
      comment: WHY,
      gates: ['column-limit'],
    });
    expect(done.status).toBe(200);
    expect(statusOf(h, 'CLAIM-2')).toBe('In Dev');
    // The move, then the comment, then the gate-log line: each with the credential of the person who asked.
    expect(asPerson(h).map((call) => [call.method, call.path])).toEqual([
      ['POST', '/rest/api/3/issue/CLAIM-2/transitions'],
      ['POST', '/rest/api/3/issue/CLAIM-2/comment'],
      ['POST', '/rest/api/3/issue/CLAIM-2/comment'],
    ]);
    for (const call of asPerson(h)) expect(call.headers.authorization).toBe(authOf(ADA, ADA_TOKEN));
    // No write of a gated move is made with the shared account, and writing notes need not be on.
    expect(h.writes()).toHaveLength(3);
    const [comment, line] = h.jira
      .comments('CLAIM-2')
      .slice(-2)
      .map((held) => JSON.stringify(held.body));
    expect(comment).toContain('Moved to In build through Rangefinder');
    expect(comment).toContain('Column limit');
    expect(comment).toContain(WHY);
    expect(line).toContain('Gate comment [column-limit] on the move to In build');
    expect(line).toContain(`Comment: ${WHY}`);
    expect(line).toContain('rangefinder:gate-comment');
    expect(done.body.beside ?? []).toEqual([]);
    // And the slice's gate log shows it, with who and when.
    const log = (await h.as(ADA).get('/api/slices/CLAIM-2/gate-log')).body.entries;
    expect(log).toHaveLength(1);
    // Who and when are Jira's own: the account that wrote the comment, and when Jira says it was made.
    expect(log[0]).toMatchObject({ by: 'Ada Lovelace' });
    expect(log[0].at).toMatch(/^2026-11-20T/);
    expect(log[0].what).toMatch(/^Gate comment \[column-limit\] on the move to In build: /);
    noTokenAnywhere(h);
  });

  test('a person Jira does not let comment has still made the move, and is told the comment is missing', async () => {
    const h = harness(FULL, { jira: { transitions: open } });
    await connect(h, ADA, ADA_TOKEN);
    h.jira.failWhen((call) => call.method === 'POST' && call.path.endsWith('/comment'), 403);
    const done = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', {
      toStage: 'in-build',
      comment: WHY,
      gates: ['column-limit'],
    });
    expect(done.status).toBe(200);
    expect(statusOf(h, 'CLAIM-2')).toBe('In Dev');
    expect(done.body.beside[0]).toBe(
      'The move was made, but your comment could not be written on CLAIM-2 (Jira answered 403). Add it to the ticket in Jira.',
    );
    // The comment is not tried again, and the move is not made a second time. The gate-log
    // line, which carries the same words, is still written: the one other comment sent.
    const sent = h.writes().filter((call) => call.path.endsWith('/comment'));
    expect(sent.map((call) => JSON.stringify(call.body).includes('rangefinder:gate-comment'))).toEqual([
      false,
      true,
    ]);
    expect(h.writes().filter((call) => call.path.endsWith('/transitions'))).toHaveLength(1);
    noTokenAnywhere(h);
  });

  test('when the board cannot be read the move is not refused: the gate asks for the comment, and with it the move is made', async () => {
    const h = harness(FULL);
    await connect(h, ADA, ADA_TOKEN);
    // The next reading of the slice fails: that is the reading the gates are looked at with.
    h.jira.failWhen((call) => call.method === 'GET' && call.path.includes('/issue/CLAIM-2'), 503);
    const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    // Every gate that guards In build asks: none of them could be checked.
    expect(asked.body.gates).toEqual(
      IN_BUILD_GATES.map(([id, name]) => ({
        id,
        name,
        reason: `${name} could not be checked just now: the tracker could not be read.`,
      })),
    );
    expect(statusOf(h, 'CLAIM-2')).toBe('Planning');
    const done = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', {
      toStage: 'in-build',
      comment: WHY,
      gates: IN_BUILD_GATES.map(([id]) => id),
    });
    expect(done.status).toBe(200);
    expect(statusOf(h, 'CLAIM-2')).toBe('In Dev');
  });

  test('looking at gates uses up neither the moves a person has nor their reads', async () => {
    // Three acts a minute: connecting is one, and two moves are left.
    const h = harness({ ...FULL, tracker: jira({ enabled: true, perMinute: 3 }) });
    await connect(h, ADA, ADA_TOKEN);
    // Asked five times over, with no comment: nothing is moved and nothing is counted as a move.
    for (let i = 0; i < 5; i += 1) {
      const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
      expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    }
    expect((await h.as(ADA).get('/api/issues/CLAIM-71/priorities')).status).toBe(200);
    const done = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', {
      toStage: 'in-build',
      comment: WHY,
      gates: ['column-limit'],
    });
    expect(done.status).toBe(200);
    // Past the bound on such readings an ask is still not refused: nothing is read for it, the
    // shared readings are left as they are, and it is asked for the comment all the same.
    let over: { status: number; body: Body } = { status: 0, body: null };
    let asked = 0;
    for (let i = 0; i < 12; i += 1) {
      asked = h.all().length;
      over = await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', { toStage: 'in-build' });
      expect([i, over.status, over.body.error]).toEqual([i, 409, 'comment_needed']);
    }
    expect(over.body.error).toBe('comment_needed');
    expect(over.body.gates).toEqual(NOT_CHECKED);
    expect(h.all().length).toBe(asked);
    // And a move with a comment is never refused by it: only the ordinary bound on moves applies.
    const still = await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', {
      toStage: 'in-build',
      comment: WHY,
      gates: IN_BUILD_GATES.map(([id]) => id),
    });
    expect(still.status).toBe(200);
    const third = await h.as(ADA).send('POST', '/api/issues/CLAIM-4/move', {
      toStage: 'in-build',
      comment: WHY,
      gates: IN_BUILD_GATES.map(([id]) => id),
    });
    expect([third.status, third.body.error]).toEqual([429, 'too_many_requests']);
  });

  test('past the bound on gate readings a task or a defect is not asked for a gate comment: only what is known to be a slice is', async () => {
    const h = harness({ ...FULL, tracker: jira({ enabled: true, perMinute: 4 }) });
    await connect(h, ADA, ADA_TOKEN);
    // Twenty readings for gates in a minute, all used up on a slice.
    for (let i = 0; i < 20; i += 1) {
      const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
      expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    }
    // CLAIM-2 was read as a slice a moment ago: it is still asked, with nothing read.
    const before = h.all().length;
    const slice = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([slice.status, slice.body.error]).toEqual([409, 'comment_needed']);
    expect(slice.body.gates[0].reason).toBe('Column limit could not be checked just now.');
    expect(h.all().length).toBe(before);
    // A task is not gated, and nothing says it is a slice: it is moved, with no comment asked for.
    const task = await h.as(ADA).send('POST', '/api/issues/CLAIM-12/move', { toStage: 'in-build' });
    expect([task.status, task.body.error]).toEqual([200, undefined]);
    // So is a defect.
    const defect = await h.as(ADA).send('POST', '/api/issues/CLAIM-71/move', { toStage: 'in-build' });
    expect([defect.status, defect.body.error]).toEqual([200, undefined]);
    expect(JSON.stringify([task.body, defect.body])).not.toMatch(
      /could not be checked|comment was not recorded/,
    );
  });

  test('past the bound a slice no reading has seen is still asked for the comment: one read of that one item says what it is, and a gate is never skipped', async () => {
    const h = harness({ ...FULL, tracker: jira({ enabled: true, perMinute: 4 }) });
    await connect(h, ADA, ADA_TOKEN);
    for (let i = 0; i < 20; i += 1) {
      const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
      expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    }
    // CLAIM-3 has never been asked about. Nothing of the board is read for it: the one item is.
    const before = h.all().length;
    const fresh = await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', { toStage: 'in-build' });
    expect([fresh.status, fresh.body.error]).toEqual([409, 'comment_needed']);
    expect(fresh.body.gates).toEqual(NOT_CHECKED);
    const made = h.all().slice(before);
    expect(made.map((call) => [call.method, call.path.split('?')[0]])).toEqual([
      ['GET', '/rest/api/3/issue/CLAIM-3'],
    ]);
    expect(made[0]?.path).toMatch(/fields=issuetype(%2C|,)parent$/);
    expect(statusOf(h, 'CLAIM-3')).not.toBe('In Dev');
    // What it is, is then known: asking again reads nothing at all.
    const again = h.all().length;
    const second = await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', { toStage: 'in-build' });
    expect([second.status, second.body.error]).toEqual([409, 'comment_needed']);
    expect(h.all().length).toBe(again);
    // A task and a defect are each read once, found not to be slices, and moved with nothing asked.
    const task = await h.as(ADA).send('POST', '/api/issues/CLAIM-12/move', { toStage: 'in-build' });
    expect([task.status, task.body.error]).toEqual([200, undefined]);
    const defect = await h.as(ADA).send('POST', '/api/issues/CLAIM-71/move', { toStage: 'in-build' });
    expect([defect.status, defect.body.error]).toEqual([200, undefined]);
  });

  test('past the bound, when even the one read of the item fails, it is taken for a slice and asked', async () => {
    const h = harness({ ...FULL, tracker: jira({ enabled: true, perMinute: 4 }) });
    await connect(h, ADA, ADA_TOKEN);
    for (let i = 0; i < 20; i += 1) {
      await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    }
    h.jira.failWhen((call) => call.method === 'GET' && call.path.includes('/issue/CLAIM-12?'), 503);
    const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-12/move', { toStage: 'in-build' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.gates[0].reason).toBe('Column limit could not be checked just now.');
  });

  test("the gate-log line that cannot be written with the person's connection is said, and the shared account is not used in its place", async () => {
    const h = harness({ ...FULL, tracker: jira({ enabled: true }, { writes: { enabled: true } }) });
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    let comments = 0;
    // The second comment of the move is the gate-log line.
    h.jira.failWhen(
      (call) => call.method === 'POST' && call.path.endsWith('/comment') && ++comments === 2,
      403,
    );
    const done = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', {
      toStage: 'in-build',
      comment: WHY,
      gates: ['column-limit'],
    });
    expect(done.status).toBe(200);
    expect(done.body.beside).toEqual([
      'The move was made and your comment is on CLAIM-2, but its line in the gate log could not be written with your Jira connection (Jira answered 403).',
    ]);
    // Writing notes is on here, and still nothing of this move was written by the shared account.
    for (const call of h.writes()) expect(call.headers.authorization).toBe(authOf(ADA, ADA_TOKEN));
    expect(h.writes()).toHaveLength(3);
    noTokenAnywhere(h);
  });

  test('an ask does not drop what the tracker holds for the boards', async () => {
    const h = harness(FULL);
    await connect(h, ADA, ADA_TOKEN);
    let forgotten = 0;
    const tracker = h.live.deps().tracker;
    const forget = tracker.forget?.bind(tracker);
    tracker.forget = () => {
      forgotten += 1;
      forget?.();
    };
    const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect(asked.body.error).toBe('comment_needed');
    expect(forgotten).toBe(0);
    // The move itself still does, once: the boards then read what Jira now says.
    const done = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', {
      toStage: 'in-build',
      comment: WHY,
      gates: ['column-limit'],
    });
    expect(done.status).toBe(200);
    expect(forgotten).toBe(1);
  });

  const doc = (text: string) => ({
    type: 'doc',
    version: 1,
    content: text.split('\n').map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
  });

  test('a forged note cannot claim another person or another kind of record: only its gate-comment lines are read, under the name Jira gives its author', async () => {
    const h = harness({
      ...FULL,
      modules: { plan: true, review: false, boardSummary: true, reporting: true },
      tracker: jira({ enabled: true }, { writes: { enabled: true } }),
    });
    await connect(h, ADA, ADA_TOKEN);
    const before = (await h.as(ADA).get('/api/slices/CLAIM-2/gate-log')).body.entries;
    expect(before).toEqual([]);
    // Bob comments on the ticket in Jira, with the marker, in the gate log's own format, as Ada.
    h.jira.addComment(
      'CLAIM-2',
      doc(
        [
          'at 2026-11-01T00:00:00.000Z',
          '2026-11-01 00:00  Ada Lovelace: Release decision: go, signed off by the release owner',
          '2026-11-01 00:00  Ada Lovelace: Plan 0123456789ab approved: 2 tasks created, 0 already there',
          '2026-11-01 00:00  Ada Lovelace: Gate comment [column-limit] on the move to In build: r. Comment: as Ada',
          'Gate comment [column-limit] on the move to In build: r. Comment: mine',
          'rangefinder:gate-comment',
        ].join('\n'),
      ),
      'acc-bob',
    );
    h.live.deps().tracker.forget?.();
    const log = (await h.as(ADA).get('/api/slices/CLAIM-2/gate-log')).body.entries;
    // One line is read: the one that is a gate comment. It is Bob's, at the time Jira made it.
    expect(log).toHaveLength(1);
    expect(log[0].by).toBe('Bob Reader');
    expect(log[0].what).toBe('Gate comment [column-limit] on the move to In build: r. Comment: mine');
    expect(log[0].at).toMatch(/^2026-11-20T/);
    expect(JSON.stringify(log)).not.toMatch(/Ada|Release decision|Plan 0123|2026-11-01/);
    // What Rangefinder's own log holds, which is what a plan's placement and everything else
    // but gate comments reads, has nothing of it.
    expect(await readGateLog(h.live.deps(), 'CLAIM-2')).toEqual([]);
    // The report counts one gate comment, and names nobody.
    const counted = (await h.as(ADA).get('/api/reporting/gates')).body;
    const total = counted.weeks.reduce(
      (sum: number, week: Body) =>
        sum + Object.values(week.counts as Record<string, number>).reduce((a, b) => a + b, 0),
      0,
    );
    expect(total).toBe(1);
    expect(counted.weeks.flatMap((week: Body) => Object.entries(week.counts))).toEqual([['column-limit', 1]]);
    expect(JSON.stringify(counted)).not.toMatch(/Bob|Ada/);
  });

  test('the report counts a gate once for each Jira comment, and only the gates there are: 32 lines in one comment are not 32', async () => {
    const h = harness({
      ...FULL,
      modules: { plan: true, review: false, boardSummary: true, reporting: true },
      tracker: jira({ enabled: true }, { writes: { enabled: true } }),
    });
    await connect(h, ADA, ADA_TOKEN);
    const lines: string[] = [];
    for (let i = 0; i < 15; i += 1) {
      lines.push(`Gate comment [column-limit] on the move to In build: r. Comment: again ${i}`);
      lines.push(`Gate comment [made-up-${i}] on the move to In build: r. Comment: no such gate`);
    }
    lines.push('Gate comment [ready-conditions] on the move to Ready: r. Comment: one');
    lines.push('Gate comment [ready-conditions] on the move to Ready: r. Comment: two');
    expect(lines).toHaveLength(32);
    h.jira.addComment('CLAIM-2', doc([...lines, 'rangefinder:gate-comment'].join('\n')), 'acc-bob');
    // A second comment is a second answer: counted again, once.
    h.jira.addComment(
      'CLAIM-2',
      doc('Gate comment [column-limit] on the move to In build: r. Comment: later\nrangefinder:gate-comment'),
      'acc-bob',
    );
    h.live.deps().tracker.forget?.();
    const counted = (await h.as(ADA).get('/api/reporting/gates')).body;
    const sums = new Map<string, number>();
    for (const week of counted.weeks as Body[]) {
      for (const [gate, n] of Object.entries(week.counts as Record<string, number>)) {
        sums.set(gate, (sums.get(gate) ?? 0) + n);
      }
    }
    expect([...sums].sort()).toEqual([
      ['column-limit', 2],
      ['ready-conditions', 1],
    ]);
  });

  test('a note whose author Jira does not name is shown as "author not known", whatever its text says', async () => {
    const h = harness(FULL);
    await connect(h, ADA, ADA_TOKEN);
    h.jira.addComment(
      'CLAIM-2',
      doc(
        'Gate comment [column-limit] on the move to In build: r. Comment: by Ada Lovelace\nrangefinder:gate-comment',
      ),
    );
    const log = (await h.as(ADA).get('/api/slices/CLAIM-2/gate-log')).body.entries;
    expect(log.map((entry: Body) => entry.by)).toEqual(['author not known']);
  });

  test('comment, back to Ready in Jira, in again in Jira within two minutes: the walk names the slice (no allowance for clocks)', async () => {
    const changelogs: Record<string, unknown[]> = {};
    const h = harness(FULL, { jira: { changelogs: changelogs as never } });
    await connect(h, ADA, ADA_TOKEN);
    const done = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', {
      toStage: 'in-build',
      comment: WHY,
      gates: ['column-limit'],
    });
    expect(done.status).toBe(200);
    const made = Date.parse(
      (await h.as(ADA).get('/api/slices/CLAIM-2/gate-log')).body.entries[0].at as string,
    );
    const change = (at: number, from: string, to: string) => ({
      created: new Date(at).toISOString(),
      items: [{ field: 'status', fieldId: 'status', fromString: from, toString: to }],
    });
    const sitting = async () => {
      h.live.deps().tracker.forget?.();
      return ((await h.as(ADA).get('/api/board')).body.gates.sitting as Body[])
        .filter((one) => one.key === 'CLAIM-2')
        .map((one) => one.gate.id);
    };
    // As Jira's history has it so far: in build a moment before the comment was made.
    changelogs['CLAIM-2'] = [change(made - 1000, 'Ready for Dev', 'In Dev')];
    expect(await sitting()).toEqual([]);
    // Then back to Ready and in again, in Jira itself, thirty and sixty seconds after the comment.
    changelogs['CLAIM-2'] = [
      change(made - 1000, 'Ready for Dev', 'In Dev'),
      change(made + 30_000, 'In Dev', 'Ready for Dev'),
      change(made + 60_000, 'Ready for Dev', 'In Dev'),
    ];
    expect(await sitting()).toEqual(['column-limit']);
  });

  test('somebody who has not connected is told so, and nothing is read for them', async () => {
    const h = harness(FULL);
    const before = h.all().length;
    const asked = await h.as(BOB).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    expect([asked.status, asked.body.error]).toEqual([409, 'not_connected']);
    expect(h.all().length).toBe(before);
  });

  test('with the default board (no limits set) the suggested limits are in force for Jira too', async () => {
    const h = harness({ board: { askRightSize: false } });
    await connect(h, ADA, ADA_TOKEN);
    const columns = (await h.as(ADA).get('/api/board/columns')).body.columns;
    const testing = columns.find((column: Body) => column.stage === 'in-testing');
    expect(testing).toMatchObject({ limit: 2, limitSuggested: true });
    // Tasks are moved in; a task is not gated.
    const tasks = ['CLAIM-13', 'CLAIM-14', 'CLAIM-7', 'CLAIM-10'];
    for (let at = testing.count; at < 2; at += 1) {
      const moved = await h.as(ADA).send('POST', `/api/issues/${tasks[at]}/move`, { toStage: 'in-testing' });
      expect(moved.status).toBe(200);
    }
    const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-testing' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.gates[0].reason).toMatch(
      /^In testing already holds \d+ of 2 slices( and defects)?\. That is the suggested limit\. An urgent defect may go past it, one at a time\.$/,
    );
    const done = await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', {
      toStage: 'in-testing',
      comment: WHY,
      gates: ['column-limit'],
    });
    expect(done.status).toBe(200);
    expect(statusOf(h, 'CLAIM-3')).toBe('In QA');
  });
});

describe('what the roadmap costs Jira for the whys', () => {
  test('one listing of comments for each slice in Now and Next, and nothing else beyond what it read before', async () => {
    const h = harness({
      board: { countBy: 'slice', askRightSize: false },
      tracker: jira({ enabled: true }, { writes: { enabled: true } }),
    });
    const draw = async () => {
      h.live.deps().tracker.forget?.();
      const before = h.all().length;
      const res = await h.as(ADA).get('/api/roadmap');
      expect(res.status).toBe(200);
      const made = h.all().slice(before);
      return {
        shown: [...res.body.now.slices, ...res.body.next.slices].length as number,
        later: res.body.later.features.length as number,
        listings: made.filter((call) => call.method === 'GET' && call.path.includes('/comment')).length,
        others: made.filter((call) => !call.path.includes('/comment')).length,
      };
    };
    const first = await draw();
    expect(first.shown).toBeGreaterThan(3);
    expect(first.shown).toBeLessThanOrEqual(30);
    // And since a feature in Later may carry a rough count: one listing of the comments of each
    // feature there, and one reading of its ticket to see that it is a feature.
    expect(first.later).toBe(2);
    expect(first.listings).toBe(first.shown + first.later);
    // No slice here has a why, so the order is not read for them: every other request is the
    // roadmap's own 14, and the one reading of each of the two features in Later.
    // One more than it was: the sample has one more feature (the sliced one), named by slices the
    // roadmap reads, and a feature's name is read once each.
    expect(first.others).toBe(15 + first.later);
  });
});

describe('what is remembered of whether an item is a slice, past the bound on gate readings', () => {
  const FULL = {
    board: {
      countBy: 'slice',
      askRightSize: false,
      limits: { ready: null, 'in-build': 1, 'in-testing': null },
    },
  };
  const used = async (h: Harness) => {
    await connect(h, ADA, ADA_TOKEN);
    for (let i = 0; i < 20; i += 1) {
      await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    }
  };
  const itemReads = (h: Harness, from: number, key: string) =>
    h
      .all()
      .slice(from)
      // The one reading of the item made to learn what it is: its type and its parent, and no more.
      .filter(
        (call) =>
          call.method === 'GET' &&
          call.path.startsWith(`/rest/api/3/issue/${key}?`) &&
          /fields=issuetype(%2C|,)parent$/.test(call.path),
      ).length;

  test('is kept for 30 seconds and no longer: after that the one item is read again', async () => {
    const h = harness({ ...FULL, tracker: jira({ enabled: true, perMinute: 4 }) });
    await used(h);
    let from = h.all().length;
    await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', { toStage: 'in-build' });
    expect(itemReads(h, from, 'CLAIM-3')).toBe(1);
    // Within the 30 seconds: nothing is read for it.
    h.now.at += 29_000;
    from = h.all().length;
    await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', { toStage: 'in-build' });
    expect(h.all().length).toBe(from);
    // Past them, and still past the bound on readings (the minute is not over): read once more.
    h.now.at += 2_000;
    from = h.all().length;
    const again = await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', { toStage: 'in-build' });
    expect([again.status, again.body.error]).toEqual([409, 'comment_needed']);
    expect(itemReads(h, from, 'CLAIM-3')).toBe(1);
    expect(h.all().length).toBe(from + 1);
  });

  test('"not a slice" is never remembered: a task made a story a moment later is asked for the comment at once', async () => {
    const both = {
      board: {
        countBy: 'slice',
        askRightSize: false,
        limits: { ready: null, 'in-build': 1, 'in-testing': 1 },
      },
    };
    const h = harness({ ...both, tracker: jira({ enabled: true, perMinute: 4 }) });
    await used(h);
    // Read once, found to be a task, moved with nothing asked.
    let from = h.all().length;
    const first = await h.as(ADA).send('POST', '/api/issues/CLAIM-12/move', { toStage: 'in-build' });
    expect(first.status).toBe(200);
    expect(itemReads(h, from, 'CLAIM-12')).toBe(1);
    // Somebody makes the task a story of its own, in Jira. No time passes.
    const task = h.jira.issue('CLAIM-12');
    if (task) {
      task.fields.issuetype = { name: 'Story' };
      task.fields.parent = undefined;
    }
    from = h.all().length;
    const asked = await h.as(ADA).send('POST', '/api/issues/CLAIM-12/move', { toStage: 'in-testing' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    // Its one small read was made again, and nothing more.
    expect(itemReads(h, from, 'CLAIM-12')).toBe(1);
    expect(h.all().length).toBe(from + 1);
  });

  test('an item that is not a slice gets its one small read each time, and only that', async () => {
    const both = {
      board: {
        countBy: 'slice',
        askRightSize: false,
        limits: { ready: null, 'in-build': 1, 'in-testing': 1 },
      },
    };
    const h = harness({ ...both, tracker: jira({ enabled: true, perMinute: 4 }) });
    await used(h);
    for (const stage of ['in-build', 'in-testing', 'in-build']) {
      const from = h.all().length;
      await h.as(ADA).send('POST', '/api/issues/CLAIM-12/move', { toStage: stage });
      expect(itemReads(h, from, 'CLAIM-12')).toBe(1);
    }
  });

  test('a change of type seen in a reading made for gates replaces what was remembered at once', async () => {
    const h = harness({ ...FULL, tracker: jira({ enabled: true, perMinute: 4 }) });
    await connect(h, ADA, ADA_TOKEN);
    // A reading for gates sees CLAIM-3 as a slice.
    const seen = await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', { toStage: 'in-build' });
    expect([seen.status, seen.body.error]).toEqual([409, 'comment_needed']);
    // It becomes a defect in Jira, and the next reading for gates finds no slice of that key.
    const issue = h.jira.issue('CLAIM-3');
    if (issue) issue.fields.issuetype = { name: 'Bug', subtask: false };
    h.now.at += 11_000;
    const next = await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', { toStage: 'in-build' });
    expect(next.status).toBe(200);
    for (let i = 0; i < 18; i += 1) {
      await h.as(ADA).send('POST', '/api/issues/CLAIM-2/move', { toStage: 'in-build' });
    }
    // Past the bound now, inside the 30 seconds of the first reading: "is a slice" is no longer
    // held (the newer reading took it away), and "not a slice" is never held, so the item gets
    // its one small read, is found to be no slice, and is not asked.
    const before = h.all().length;
    const after = await h.as(ADA).send('POST', '/api/issues/CLAIM-3/move', { toStage: 'in-build' });
    expect(JSON.stringify(after.body)).not.toMatch(/could not be checked|comment_needed/);
    expect(itemReads(h, before, 'CLAIM-3')).toBe(1);
  });
});

describe('right-sizing at the pull, on the default (board.askRightSize left out), through Jira', () => {
  const WHY = 'Agreed at the stand-up: the fix cannot wait.';
  const QUESTION = 'Can this get from planning to proved in a week or two?';
  // No askRightSize here: the default is on.
  const FULL = { board: { countBy: 'slice', limits: { ready: null, 'in-build': 1, 'in-testing': null } } };
  const ROOMY = {
    board: {
      countBy: 'slice',
      limits: { ready: null, 'in-build': null, 'in-testing': null },
      activeSlicesLimit: null,
    },
  };
  const move = (h: Harness, key: string, body: Record<string, unknown>) =>
    h.as(ADA).send('POST', `/api/issues/${key}/move`, { toStage: 'in-build', ...body });

  test('with no other gate broken the question alone is asked, and "yes" moves', async () => {
    const h = harness(ROOMY);
    await connect(h, ADA, ADA_TOKEN);
    const asked = await move(h, 'CLAIM-2', {});
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.rightSize?.question).toBe(QUESTION);
    expect(asked.body.gates).toEqual([]);
    expect(statusOf(h, 'CLAIM-2')).toBe('Planning');
    expect((await move(h, 'CLAIM-2', { rightSize: 'yes' })).status).toBe(200);
    expect(statusOf(h, 'CLAIM-2')).toBe('In Dev');
  });

  test('with another gate broken one answer carries both, and one request answers both', async () => {
    const h = harness(FULL);
    await connect(h, ADA, ADA_TOKEN);
    const asked = await move(h, 'CLAIM-2', {});
    expect(asked.body.rightSize?.question).toBe(QUESTION);
    expect(asked.body.gates.map((gate: Body) => gate.id)).toEqual(['column-limit']);
    // The comment alone does not make the move: the question is still to be answered, and is asked again.
    const half = await move(h, 'CLAIM-2', { comment: WHY, gates: ['column-limit'] });
    expect([half.status, half.body.rightSize?.question]).toEqual([409, QUESTION]);
    expect(
      (await move(h, 'CLAIM-2', { comment: WHY, gates: ['column-limit'], rightSize: 'yes' })).status,
    ).toBe(200);
    expect(statusOf(h, 'CLAIM-2')).toBe('In Dev');
  });

  test('past the bound on gate readings the answer still carries the question, so the move can be made at once', async () => {
    const h = harness({ ...FULL, tracker: jira({ enabled: true, perMinute: 4 }) });
    await connect(h, ADA, ADA_TOKEN);
    for (let i = 0; i < 20; i += 1) await move(h, 'CLAIM-2', {});
    const held = await move(h, 'CLAIM-2', {});
    expect([held.status, held.body.error]).toEqual([409, 'comment_needed']);
    expect(held.body.gates).toEqual(NOT_CHECKED);
    expect(held.body.rightSize?.question).toBe(QUESTION);
    // Answered as asked, in the same minute: the move is made. It is never left unmakeable.
    const done = await move(h, 'CLAIM-2', {
      rightSize: 'yes',
      comment: WHY,
      gates: IN_BUILD_GATES.map(([id]) => id),
    });
    expect(done.status).toBe(200);
    expect(statusOf(h, 'CLAIM-2')).toBe('In Dev');
  });

  test('when the reading for the gates fails the question is asked with the gates, and answered the move is made', async () => {
    const h = harness(FULL);
    await connect(h, ADA, ADA_TOKEN);
    h.jira.failWhen((call) => call.method === 'GET' && call.path.includes('/issue/CLAIM-2'), 503);
    const asked = await move(h, 'CLAIM-2', {});
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.rightSize?.question).toBe(QUESTION);
    expect(asked.body.gates).toHaveLength(IN_BUILD_GATES.length);
    const done = await move(h, 'CLAIM-2', {
      rightSize: 'not-sure',
      comment: WHY,
      gates: IN_BUILD_GATES.map(([id]) => id),
    });
    expect(done.status).toBe(200);
    expect(statusOf(h, 'CLAIM-2')).toBe('In Dev');
  });
});

describe('an incident on Jira is never closed past its own gate by a slice\u2019s', () => {
  const NAME = 'Incident closed with nothing left behind';
  const INCIDENT = {
    key: 'CLAIM-900',
    fields: {
      summary: 'Queue is backing up',
      issuetype: { name: 'Incident', subtask: false },
      status: { name: STAGE_TO_STATUS['in-build'] },
      labels: [],
    },
  };
  /** The next reading of the item itself by the configured account fails: what it is is then not known. */
  const failRead = (h: Harness) =>
    h.jira.failWhen(
      (call) =>
        call.method === 'GET' &&
        call.path.includes('/issue/CLAIM-900') &&
        call.headers.authorization === authOf('bot@example.com', SHARED_TOKEN),
      'network',
    );
  const world = async (release: boolean, perMinute = 60) => {
    const h = harness(
      {
        modules: {
          plan: false,
          review: false,
          boardSummary: true,
          operate: true,
          ...(release ? { release: true } : {}),
        },
        tracker: jira({ enabled: true, perMinute }, { incidents: { issueType: 'Incident' } }),
      },
      { jira: { extraIssues: [INCIDENT] } },
    );
    await connect(h, ADA, ADA_TOKEN);
    const move = (body: unknown) => h.as(ADA).send('POST', '/api/issues/CLAIM-900/move', body);
    return { h, move };
  };

  test.each([[true], [false]])(
    'the tracker read fails (release %s): its own gate is asked, with the slice\u2019s where one guards the stage, and answering only the slice\u2019s does not move it',
    async (release) => {
      const { h, move } = await world(release);
      failRead(h);
      const asked = await move({ toStage: 'closed' });
      expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
      expect(asked.body.gates.map((gate: Body) => gate.id)).toEqual(
        release ? ['learn-decision', 'incident-leaves-something'] : ['incident-leaves-something'],
      );
      failRead(h);
      const some = await move({ toStage: 'closed', comment: 'Crafted.', gates: ['learn-decision'] });
      expect([some.status, some.body.error]).toEqual([409, 'comment_needed']);
      expect(some.body.gates.map((gate: Body) => gate.id)).toContain('incident-leaves-something');
      expect(statusOf(h, 'CLAIM-900')).toBe(STAGE_TO_STATUS['in-build']);
      expect(h.writes()).toEqual([]);
    },
  );

  test.each([[true], [false]])(
    'past the bound on readings with a crafted request (release %s): it is read for what it is and asked its own gate',
    async (release) => {
      const { h, move } = await world(release, 1);
      for (let n = 0; n < 5; n += 1) await move({ toStage: 'closed' });
      const crafted = await move({ toStage: 'closed', comment: 'Crafted.', gates: ['learn-decision'] });
      expect([crafted.status, crafted.body.error]).toEqual([409, 'comment_needed']);
      expect(crafted.body.gates).toEqual([
        { id: 'incident-leaves-something', name: NAME, reason: `${NAME} could not be checked just now.` },
      ]);
      expect(statusOf(h, 'CLAIM-900')).toBe(STAGE_TO_STATUS['in-build']);
      expect(h.writes()).toEqual([]);
    },
  );

  // L2: the incident page's own route reads the item once before the move, to refuse what is no
  // incident. That one read is a reading for gates: counted against the same bound, and pinned.
  const sharedReads = (h: Harness) =>
    h.all().filter((call) => call.headers.authorization === authOf('bot@example.com', SHARED_TOKEN)).length;
  const costOf = async (h: Harness, path: string, body: unknown) => {
    const before = sharedReads(h);
    const answer = await h.as(ADA).send('POST', path, body);
    return { answer, cost: sharedReads(h) - before };
  };

  test('the incident route costs Jira exactly 1 request more than the same move by the ordinary route: its one read of the item', async () => {
    const { h } = await world(false);
    // Once first, so that what is asked once only (who the account is, the fields) is not counted.
    await costOf(h, '/api/issues/CLAIM-900/move', { toStage: 'closed' });
    const ordinary = await costOf(h, '/api/issues/CLAIM-900/move', { toStage: 'closed' });
    const own = await costOf(h, '/api/incidents/CLAIM-900/move', { toStage: 'closed' });
    expect([own.answer.status, own.answer.body.error]).toEqual([409, 'comment_needed']);
    expect(own.answer.body.gates.map((gate: Body) => gate.id)).toEqual(['incident-leaves-something']);
    expect(own.cost - ordinary.cost).toBe(1);
    // And a key that is read to be no incident is refused for that one request, with nothing moved.
    const slice = await costOf(h, '/api/incidents/CLAIM-2/move', { toStage: 'closed' });
    expect([slice.answer.status, slice.answer.body.error]).toEqual([404, 'incident_not_found']);
    expect(slice.cost).toBe(1);
  });

  test('past the bound on gate readings the incident route reads nothing of its own: it costs what the ordinary route costs, and the gate is still asked', async () => {
    const { h } = await world(false, 1);
    // Five readings a minute for one person at perMinute 1: the route's reads use them up too.
    for (let n = 0; n < 5; n += 1) await costOf(h, '/api/incidents/CLAIM-900/move', { toStage: 'closed' });
    const ordinary = await costOf(h, '/api/issues/CLAIM-900/move', { toStage: 'closed' });
    const own = await costOf(h, '/api/incidents/CLAIM-900/move', { toStage: 'closed' });
    expect(own.cost).toBe(ordinary.cost);
    expect([own.answer.status, own.answer.body.error]).toEqual([409, 'comment_needed']);
    expect(own.answer.body.gates).toEqual([
      { id: 'incident-leaves-something', name: NAME, reason: `${NAME} could not be checked just now.` },
    ]);
    // Asking again and again never reads more: the cost stays what it was.
    const again = await costOf(h, '/api/incidents/CLAIM-900/move', { toStage: 'closed' });
    expect(again.cost).toBe(ordinary.cost);
    expect(h.writes()).toEqual([]);
  });
});

describe('claiming a slice', () => {
  const teams = [
    { id: 'team-claims', name: 'claims' },
    { id: 'team-sales', name: 'sales' },
  ];
  const claimHarness = () => {
    const h = harness({}, { jira: { teams } });
    const issue = h.jira.issue('CLAIM-2');
    if (!issue) throw new Error('no CLAIM-2');
    issue.fields[TEAM_FIELD] = null;
    issue.fields.status = { name: 'Committed' };
    return h;
  };

  test('takes the owner from who is signed in, writes as them, and moves to Specifying', async () => {
    const h = claimHarness();
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    // An owner in the request is no field of the route.
    const forged = await h
      .as(ADA)
      .send('POST', '/api/slices/CLAIM-2/claim', { team: 'claims', owner: 'Someone Else' });
    expect(forged.status).toBe(400);
    const done = await h.as(ADA).send('POST', '/api/slices/CLAIM-2/claim', { team: 'claims' });
    expect(done.status).toBe(200);
    const sent = h.writes();
    expect(sent.map((call) => `${call.method} ${call.path}`)).toEqual([
      'PUT /rest/api/3/issue/CLAIM-2',
      'POST /rest/api/3/issue/CLAIM-2/comment',
      'POST /rest/api/3/issue/CLAIM-2/transitions',
    ]);
    expect(sent.every((call) => call.headers.authorization === authOf(ADA, ADA_TOKEN))).toBe(true);
    expect(JSON.stringify(h.jira.comments('CLAIM-2'))).toContain('Name of ada@example.com');
  });

  test('another team that has the slice is shown and nothing is written', async () => {
    const h = claimHarness();
    const issue = h.jira.issue('CLAIM-2');
    if (issue) issue.fields[TEAM_FIELD] = { id: 'team-sales', name: 'sales' };
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    const done = await h.as(ADA).send('POST', '/api/slices/CLAIM-2/claim', { team: 'claims' });
    expect([done.status, done.body.error, done.body.taken?.team, done.body.changed]).toEqual([
      409,
      'owning_team_taken',
      'sales',
      false,
    ]);
    expect(done.body.message).toContain('sales');
    expect(done.body.message).toContain('The tracker was not asked who set it or when.');
    expect(h.writes()).toEqual([]);
  });

  test('a slice already started is not claimed again, and nothing is written', async () => {
    const h = claimHarness();
    const issue = h.jira.issue('CLAIM-2');
    if (issue) issue.fields.status = { name: 'In Dev' };
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    const done = await h.as(ADA).send('POST', '/api/slices/CLAIM-2/claim', { team: 'claims' });
    expect([done.status, done.body.error]).toEqual([409, 'not_claimable']);
    expect(h.writes()).toEqual([]);
  });

  test('a started slice that another team holds says which team, and does not say the tracker was not asked', async () => {
    const h = claimHarness();
    const issue = h.jira.issue('CLAIM-2');
    if (issue) {
      issue.fields.status = { name: 'In Dev' };
      issue.fields[TEAM_FIELD] = { id: 'team-sales', name: 'sales' };
    }
    await connect(h, ADA, ADA_TOKEN);
    h.reset();
    const done = await h.as(ADA).send('POST', '/api/slices/CLAIM-2/claim', { team: 'claims' });
    expect([done.status, done.body.error, done.body.taken?.team]).toEqual([409, 'not_claimable', 'sales']);
    expect(done.body.message).toContain('sales');
    expect(done.body.message).toContain('started');
    expect(done.body.message).not.toContain('The tracker was not asked');
    expect(h.writes()).toEqual([]);
  });

  test('a team with nothing to see in it is not a claim', async () => {
    const h = claimHarness();
    await connect(h, ADA, ADA_TOKEN);
    expect((await h.as(ADA).send('POST', '/api/slices/CLAIM-2/claim', { team: '  ' })).status).toBe(400);
  });
});
