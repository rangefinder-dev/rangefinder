import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  composeLive,
  type Live,
  type RangefinderConfig,
  RangefinderConfigSchema,
  settingSchemas,
} from '@rangefinder-dev/compose';
import { UpstreamResponseSchema } from '@rangefinder-dev/core';
import { newKey, openMemoryStore, openStore, readKey, type Store } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { createApp } from './app.js';
import { startServer } from './start.js';

const MARKER = 'MARKER-s3cret-7f3a9c';
const JSON_HEADERS = { 'content-type': 'application/json' };

const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const config = (over: Record<string, unknown> = {}): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: proxy,
    admins: ['Ada.Admin@Example.com'],
    ...over,
  });
const local = { kind: 'local', user: { id: 'u', name: 'Local Person', email: 'me@example.com' } };
const memoryStore = (): Store => openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });

// biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived; each test says what it expects of it
type Body = any;

interface Harness {
  live: Live;
  store: Store | null;
  /** Everything the server logged, as text. */
  logged: string[];
  /** Every response body the harness has seen, as text. */
  seen: string[];
  /** `verified`: what the provider said of the address. True unless a test says otherwise. */
  as(
    email: string | null,
    verified?: 'true' | 'false' | 'absent',
  ): {
    get(path: string): Promise<{ status: number; body: Body; headers: Headers }>;
    send(
      method: string,
      path: string,
      body?: unknown,
      headers?: Record<string, string>,
    ): Promise<{ status: number; body: Body }>;
  };
}

/** An app whose signed-in person is whoever the x-test-email header names: what an identity proxy does. */
function harness(
  over: Record<string, unknown> = {},
  store: Store | null = memoryStore(),
  env: Record<string, string> = {},
): Harness {
  const logged: string[] = [];
  const seen: string[] = [];
  const fileConfig = config(over);
  const live = composeLive(fileConfig, env, { store, logError: (line) => logged.push(line) });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      if (fileConfig.identity.kind === 'local') return { ...fileConfig.identity.user };
      const email = headers['x-test-email'];
      if (!email) return null;
      const address = decodeURIComponent(email);
      const verified = headers['x-test-verified'];
      return {
        id: address,
        name: `Name of ${address}`,
        email: address,
        ...(verified === 'absent' ? {} : { emailVerified: verified !== 'false' }),
      };
    },
  };
  const app = createApp(
    { ...live.deps(), identity },
    {
      live,
      logError: (error) =>
        logged.push(
          error instanceof Error ? `${error.name}: ${error.message}\n${error.stack}` : String(error),
        ),
    },
  );
  const call = async (who: [string | null, string], path: string, init: RequestInit = {}) => {
    const [email, verified] = who;
    const headers = new Headers(init.headers);
    if (email !== null) headers.set('x-test-email', encodeURIComponent(email));
    headers.set('x-test-verified', verified);
    const res = await app.request(path, { ...init, headers });
    const raw = await res.text();
    seen.push(`${res.status} ${JSON.stringify([...res.headers])} ${raw}`);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      body = raw;
    }
    return { status: res.status, body: body as Body, headers: res.headers };
  };
  return {
    live,
    store,
    logged,
    seen,
    as: (address, verified = 'true') => ({
      get: (path) => call([address, verified], path),
      send: async (method, path, body, headers = JSON_HEADERS) => {
        const answer = await call([address, verified], path, {
          method,
          headers,
          ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
        });
        return { status: answer.status, body: answer.body };
      },
    }),
  };
}
const ADA = 'ada.admin@example.com';
const BOB = 'bob@example.com';
const LIMITS = { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 };
const settingIn = (body: Body, key: string) => body.settings.find((s: { key: string }) => s.key === key);

// --- reading ---

test('anyone signed in can read the settings: each with its value, where it came from and how to edit it', async () => {
  const h = harness({ board: { releasedWithinDays: 21 } });
  const { status, body, headers } = await h.as(BOB).get('/api/settings');
  expect(status).toBe(200);
  expect(headers.get('cache-control')).toBe('no-store');
  expect(body.admin).toBe(false);
  expect(body.store).toEqual({ configured: true, problem: null });
  expect(body.settings.map((s: { key: string }) => s.key)).toEqual([
    'board.limits',
    'board.releasedWithinDays',
    'board.upstreamLimit',
    'board.selectedLimit',
    'board.shapedLimit',
    'board.reviewLimit',
    'tracker.defects.urgentPriorities',
    'tracker.stageLabels',
    'tracker.statusMap',
    'tracker.owningTeamField',
    'tracker.flaggedField',
    'tracker.sliceOwnerField',
    'tracker.teamIds',
    'tracker.noteSigning.enabled',
    'sourceControl.repos',
    'operate.mainLine',
    'observability.queries',
    // Listed everywhere, and applying only where the config file sets up drafting on the server.
    'plan.serverDraft.model',
    'plan.serverDraft.repos',
    'plan.serverDraft.gitSecret',
    'prActions.merges',
    'prActions.statusCheck',
    'agentJobs.maxConcurrent',
    'agentJobs.retentionDays',
    'agentJobs.paused',
    'agentJobs.documentCheck.postProposals',
    'onboarding.dismissed',
    'members.emails',
    'members.domains',
    'api.tokenMaxDays',
    'api.defaultRatePerMinute',
    'scim.memberGroups',
    'scim.viewerGroups',
    'scim.maxPeople',
    'tenantTelemetry',
    'auditLog.retentionDays',
    'auditLog.stream',
  ]);
  expect(settingIn(body, 'plan.serverDraft.model').applies).toBe(false);
  expect(body.serverDraft).toBeNull();
  expect(settingIn(body, 'board.releasedWithinDays')).toEqual({
    key: 'board.releasedWithinDays',
    label: expect.any(String),
    description: expect.any(String),
    hint: { kind: 'number', min: 1, max: 90, nullable: false },
    value: 21,
    fileValue: 21,
    source: 'file',
    by: null,
    at: null,
    applies: true,
    whyNot: null,
  });
  expect(settingIn(body, 'tracker.stageLabels')).toMatchObject({
    applies: false,
    whyNot: expect.any(String),
  });
  expect((await h.as(ADA).get('/api/settings')).body.admin).toBe(true);
});

test('nobody signed in reads nothing', async () => {
  const h = harness();
  for (const path of ['/api/settings', '/api/secrets', '/api/audit']) {
    expect((await h.as(null).get(path)).status).toBe(401);
  }
  expect((await h.as(null).send('PUT', '/api/settings/board.upstreamLimit', { value: 1 })).status).toBe(401);
});

// --- changing a setting ---

test('an admin changes a setting, and the very next request is served with it', async () => {
  const h = harness();
  const before = UpstreamResponseSchema.parse((await h.as(BOB).get('/api/upstream')).body);
  expect(before.selected?.limit).not.toBe(3);
  const put = await h.as(ADA).send('PUT', '/api/settings/board.selectedLimit', { value: 3 });
  expect(put.status).toBe(200);
  expect(settingIn(put.body, 'board.selectedLimit')).toMatchObject({
    value: 3,
    source: 'app',
    by: { name: `Name of ${ADA}`, email: ADA },
    at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
  });
  const after = UpstreamResponseSchema.parse((await h.as(BOB).get('/api/upstream')).body);
  expect(after.selected).toMatchObject({ limit: 3, suggested: false });
  // Returning to the file's value takes effect as quickly.
  const removed = await h.as(ADA).send('DELETE', '/api/settings/board.selectedLimit');
  expect(removed.status).toBe(200);
  expect(settingIn(removed.body, 'board.selectedLimit')).toMatchObject({ source: 'file' });
  expect(UpstreamResponseSchema.parse((await h.as(BOB).get('/api/upstream')).body).selected?.limit).toBe(
    before.selected?.limit,
  );
  // Removing what is not there is not an error: the setting is already the file's.
  expect((await h.as(ADA).send('DELETE', '/api/settings/board.selectedLimit')).status).toBe(200);
});

test('board.upstreamLimit is still read and still changed from the Settings page, and the Upstream board counts nothing against it', async () => {
  const h = harness();
  const before = UpstreamResponseSchema.parse((await h.as(BOB).get('/api/upstream')).body);
  const put = await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', { value: 2 });
  expect(put.status).toBe(200);
  expect(settingIn(put.body, 'board.upstreamLimit')).toMatchObject({
    value: 2,
    fileValue: null,
    source: 'app',
  });
  expect(h.live.deps().config.board.upstreamLimit).toBe(2);
  const after = UpstreamResponseSchema.parse((await h.as(BOB).get('/api/upstream')).body);
  expect(after.claimed).toEqual(before.claimed);
  expect(JSON.stringify(after)).not.toMatch(/upstreamLimit|inDelivery/);
  const removed = await h.as(ADA).send('DELETE', '/api/settings/board.upstreamLimit');
  expect(settingIn(removed.body, 'board.upstreamLimit')).toMatchObject({ value: null, source: 'file' });
});

test('the limits of the Team board follow the setting', async () => {
  const h = harness();
  await h
    .as(ADA)
    .send('PUT', '/api/settings/board.limits', { value: { ...LIMITS, ready: 1, 'in-build': null } });
  const columns = (await h.as(BOB).get('/api/board/columns')).body;
  expect(JSON.stringify(columns)).toContain('"limit":1');
  expect(h.live.deps().config.board.limits).toEqual({
    ready: 1,
    'in-build': null,
    'in-review': null,
    handover: null,
    'in-testing': 3,
  });
});

test('a person who is not an admin cannot change or remove a setting', async () => {
  const h = harness();
  await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', { value: 2 });
  for (const who of [BOB, 'ada.admin@example.com.evil.example', 'ada.admin@example.co', 'Kate@example.com']) {
    const put = await h.as(who).send('PUT', '/api/settings/board.upstreamLimit', { value: 9 });
    expect(put).toEqual({ status: 403, body: { error: 'not_admin' } });
    expect((await h.as(who).send('DELETE', '/api/settings/board.upstreamLimit')).status).toBe(403);
  }
  expect(h.live.deps().config.board.upstreamLimit).toBe(2);
  expect(h.store?.audit.list()).toHaveLength(1);
});

test('an admin is matched whatever the letter case of the address they signed in with', async () => {
  const h = harness();
  const put = await h
    .as('ADA.ADMIN@EXAMPLE.COM')
    .send('PUT', '/api/settings/board.upstreamLimit', { value: 2 });
  expect(put.status).toBe(200);
});

test('a look-alike of an admin is not one', async () => {
  const h = harness({ admins: ['kate@example.com'] });
  for (const who of ['Kate@example.com', 'kаte@example.com', 'kate@example.com ', 'kate@examp1e.com']) {
    expect((await h.as(who).get('/api/settings')).body.admin).toBe(false);
    expect((await h.as(who).send('PUT', '/api/settings/board.upstreamLimit', { value: 2 })).status).toBe(403);
    expect((await h.as(who).get('/api/secrets')).status).toBe(403);
    expect((await h.as(who).get('/api/audit')).status).toBe(403);
  }
});

test('with no admins listed, nobody can change anything', async () => {
  const h = harness({ admins: [] });
  expect((await h.as(ADA).get('/api/settings')).body.admin).toBe(false);
  expect((await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', { value: 2 })).status).toBe(403);
});

test('with local identity the one local person is an admin', async () => {
  const h = harness({ identity: local, admins: [] });
  expect((await h.as(null).get('/api/settings')).body.admin).toBe(true);
  expect((await h.as(null).send('PUT', '/api/settings/board.upstreamLimit', { value: 2 })).status).toBe(200);
});

test('with no store configured, an admin is told so plainly and nothing is written', async () => {
  const h = harness({}, null);
  const read = await h.as(ADA).get('/api/settings');
  expect(read.body).toMatchObject({ admin: true, store: { configured: false, problem: null } });
  expect(settingIn(read.body, 'board.releasedWithinDays')).toMatchObject({ value: 14, source: 'file' });
  for (const [method, path, body] of [
    ['PUT', '/api/settings/board.upstreamLimit', { value: 2 }],
    ['DELETE', '/api/settings/board.upstreamLimit', undefined],
    ['PUT', '/api/secrets/A_SECRET', { value: MARKER }],
    ['DELETE', '/api/secrets/A_SECRET', undefined],
  ] as const) {
    expect(await h.as(ADA).send(method, path, body)).toEqual({ status: 409, body: { error: 'no_store' } });
    // And a person who is not an admin is refused for that, first.
    expect((await h.as(BOB).send(method, path, body)).status).toBe(403);
  }
  expect((await h.as(ADA).get('/api/secrets')).body).toEqual({ secrets: [] });
  expect((await h.as(ADA).get('/api/audit')).body).toEqual({ entries: [] });
  expect(h.seen.join('\n')).not.toContain(MARKER);
});

test('a write must be JSON sent as JSON, as every other write must', async () => {
  const h = harness();
  for (const headers of [
    {},
    { 'content-type': 'text/plain' },
    { 'content-type': 'application/x-www-form-urlencoded' },
  ]) {
    const put = await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', '{"value":2}', headers);
    expect(put).toEqual({ status: 415, body: { error: 'json_needed' } });
    expect(
      (await h.as(ADA).send('DELETE', '/api/settings/board.upstreamLimit', undefined, headers)).status,
    ).toBe(415);
    expect(
      (await h.as(ADA).send('PUT', '/api/secrets/A_SECRET', `{"value":"${MARKER}"}`, headers)).status,
    ).toBe(415);
    expect((await h.as(ADA).send('DELETE', '/api/secrets/A_SECRET', undefined, headers)).status).toBe(415);
  }
  expect((await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', '{not json')).status).toBe(400);
  // Only the methods that exist: nothing is written by a GET or a POST.
  expect((await h.as(ADA).send('POST', '/api/settings/board.upstreamLimit', { value: 2 })).status).toBe(404);
  expect(h.store?.audit.list()).toEqual([]);
});

test('a value the setting refuses is not kept, and the answer says where and why in plain words', async () => {
  const h = harness();
  const bad = await h
    .as(ADA)
    .send('PUT', '/api/settings/board.limits', { value: { ready: 0, 'in-build': 'lots' } });
  expect(bad.status).toBe(400);
  expect(bad.body.error).toBe('invalid_setting');
  expect(bad.body.issues).toEqual(
    expect.arrayContaining([
      { path: 'ready', message: expect.any(String) },
      { path: 'in-build', message: expect.any(String) },
    ]),
  );
  for (const value of [0, 91, 1.5, '14', null, [14], { days: 14 }]) {
    const put = await h.as(ADA).send('PUT', '/api/settings/board.releasedWithinDays', { value });
    expect(put.status).toBe(400);
  }
  // The body is exactly {value}: nothing else may ride along.
  for (const body of [{}, { value: 3, key: 'server.port' }, { value: 3, who: 'x' }, [3], 3, null, 'x']) {
    expect((await h.as(ADA).send('PUT', '/api/settings/board.releasedWithinDays', body)).status).toBe(400);
  }
  expect(h.live.deps().config).toEqual(h.live.file);
  expect(h.store?.audit.list()).toEqual([]);
});

test("nothing but the registry's own settings can be set, whatever the address or the body says", async () => {
  const h = harness({ tracker: { kind: 'memory' } });
  const file = structuredClone(h.live.file);
  const names = [
    'server.port',
    'server.host',
    'demo',
    'admins',
    'store',
    'store.path',
    'store.keyEnv',
    'identity',
    'identity.kind',
    'modules.plan',
    'plan.draft',
    'tracker',
    'tracker.kind',
    'tracker.writes.enabled',
    'tracker.auth.tokenEnv',
    'sourceControl',
    'agent',
    'notifier.urlEnv',
    'board',
    'board.limits.ready',
    'board.staleAfterDays',
    '__proto__',
    'constructor',
    'prototype',
    'toString',
    'hasOwnProperty',
    'board.__proto__',
    'board.limits.__proto__.polluted',
    'BOARD.LIMITS',
    'board.limits ',
    'board..limits',
    'board/limits',
  ];
  for (const name of names) {
    for (const value of [true, 1, {}, { enabled: true }, ['mallory@example.com'], { kind: 'local' }]) {
      const put = await h.as(ADA).send('PUT', `/api/settings/${encodeURIComponent(name)}`, { value });
      expect([name, put.status, put.body]).toEqual([name, 404, { error: 'unknown_setting' }]);
    }
    expect((await h.as(ADA).send('DELETE', `/api/settings/${encodeURIComponent(name)}`)).status).toBe(404);
  }
  // A real key, with a body that tries to reach further than its own value.
  const whole = JSON.stringify(LIMITS).slice(1, -1);
  const bodies = [
    `{"value":{${whole},"__proto__":{"polluted":true}}}`,
    `{"value":{${whole},"constructor":{"prototype":{"polluted":true}}}}`,
    `{"value":{${whole},"server.port":1}}`,
    `{"value":{${whole}},"__proto__":{"admin":true}}`,
    `{"__proto__":{"value":{${whole}}}}`,
    `{"value":{${whole}},"board":{"staleAfterDays":1},"demo":true,"admins":["mallory@example.com"]}`,
  ];
  // The same value with nothing riding along is accepted: it is the extras that are refused.
  expect((await h.as(ADA).send('PUT', '/api/settings/board.limits', `{"value":{${whole}}}`)).status).toBe(
    200,
  );
  expect((await h.as(ADA).send('DELETE', '/api/settings/board.limits')).status).toBe(200);
  const before = h.store?.audit.list().length;
  for (const body of bodies) {
    expect((await h.as(ADA).send('PUT', '/api/settings/board.limits', body)).status).toBe(400);
  }
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  expect(({} as Record<string, unknown>).admin).toBeUndefined();
  expect(h.live.deps().config).toEqual(file);
  expect(h.store?.audit.list()).toHaveLength(before ?? -1);
  expect(h.store?.settings.all().overrides).toEqual([]);
});

test('tracker.stageLabels may be sent with the stage written being-shaped: it is kept as the one setting, and what is wrong is said as written', async () => {
  // A Jira tracker that is built and never asked anything: only the settings are read and written.
  const h = harness(
    {
      tracker: {
        kind: 'jira',
        baseUrl: 'https://example.atlassian.net',
        projectKey: 'CLAIM',
        auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
        statusMap: { 'To Do': 'ready' },
      },
    },
    memoryStore(),
    { JIRA_EMAIL: 'bot@example.com', JIRA_TOKEN: 'not-a-real-token' },
  );
  const put = await h
    .as(ADA)
    .send('PUT', '/api/settings/tracker.stageLabels', { value: { 'being-shaped': 'rf-shaping' } });
  expect(put.status).toBe(200);
  expect(settingIn(put.body, 'tracker.stageLabels')).toMatchObject({
    source: 'app',
    value: { 'being-sliced': 'rf-shaping' },
  });
  expect(h.store?.settings.all().overrides.map((one) => one.value)).toEqual([
    { 'being-sliced': 'rf-shaping' },
  ]);
  // The old spelling is taken as before.
  const old = await h
    .as(ADA)
    .send('PUT', '/api/settings/tracker.stageLabels', { value: { 'being-sliced': 'rf-other' } });
  expect(settingIn(old.body, 'tracker.stageLabels').value).toEqual({ 'being-sliced': 'rf-other' });
  // One label for two stages: the stage is named as it was written. Nothing is kept.
  const twice = await h.as(ADA).send('PUT', '/api/settings/tracker.stageLabels', {
    value: { 'being-shaped': 'same', committed: 'Same' },
  });
  expect(twice.status).toBe(400);
  expect(twice.body).toEqual({
    error: 'invalid_setting',
    issues: [
      {
        path: 'committed',
        message:
          'the same label is also given for being-shaped: a label names one stage (labels ignore letter case)',
      },
    ],
  });
  const both = await h.as(ADA).send('PUT', '/api/settings/tracker.stageLabels', {
    value: { 'being-shaped': 'a', 'being-sliced': 'b' },
  });
  expect(both.status).toBe(400);
  expect(h.store?.settings.all().overrides.map((one) => one.value)).toEqual([{ 'being-sliced': 'rf-other' }]);
});

test('a setting that does not apply to this deployment cannot be set', async () => {
  const h = harness();
  const put = await h.as(ADA).send('PUT', '/api/settings/tracker.stageLabels', { value: { committed: 'x' } });
  expect(put).toEqual({ status: 409, body: { error: 'setting_not_applicable' } });
  expect(h.store?.audit.list()).toEqual([]);
});

test('two changes to one setting sent at once are both in the history', async () => {
  const h = harness();
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, n) =>
      h.as(ADA).send('PUT', '/api/settings/board.releasedWithinDays', { value: n + 1 }),
    ),
  );
  expect(results.every((result) => result.status === 200)).toBe(true);
  const history = (await h.as(ADA).get('/api/audit')).body.entries;
  expect(history).toHaveLength(8);
  expect(history.map((entry: { after: string }) => Number(entry.after)).sort()).toEqual([
    1, 2, 3, 4, 5, 6, 7, 8,
  ]);
  // Each change recorded what it really replaced.
  const oldestFirst = [...history].reverse();
  oldestFirst.forEach((entry: { before: string | null }, at: number) => {
    expect(entry.before).toBe(at === 0 ? null : oldestFirst[at - 1].after);
  });
});

// --- secrets ---

test('an admin sets, replaces, lists and deletes a secret; the value is never sent back', async () => {
  const h = harness();
  const set = await h.as(ADA).send('PUT', '/api/secrets/MODEL_API_KEY', { value: MARKER });
  expect(set.status).toBe(200);
  expect(set.body).toEqual({
    secrets: [
      {
        name: 'MODEL_API_KEY',
        purpose: 'other',
        by: { name: `Name of ${ADA}`, email: ADA },
        at: expect.any(String),
      },
    ],
  });
  expect((await h.as(ADA).send('PUT', '/api/secrets/MODEL_API_KEY', { value: `${MARKER}-2` })).status).toBe(
    200,
  );
  expect((await h.as(ADA).get('/api/secrets')).body.secrets).toHaveLength(1);
  // It is there for the server to use.
  expect(h.live.secretOf('MODEL_API_KEY')).toBe(`${MARKER}-2`);
  const gone = await h.as(ADA).send('DELETE', '/api/secrets/MODEL_API_KEY');
  expect(gone).toEqual({ status: 200, body: { secrets: [] } });
  expect((await h.as(ADA).send('DELETE', '/api/secrets/MODEL_API_KEY')).status).toBe(404);
  expect(h.live.secretOf('MODEL_API_KEY')).toBeUndefined();
});

test("there is no way to read a secret's value back", async () => {
  const h = harness();
  await h.as(ADA).send('PUT', '/api/secrets/A_SECRET', { value: MARKER });
  for (const path of [
    '/api/secrets/A_SECRET',
    '/api/secrets/A_SECRET/value',
    '/api/secrets/A_SECRET?reveal=true',
  ]) {
    expect((await h.as(ADA).get(path)).status).toBe(404);
  }
  expect((await h.as(ADA).send('POST', '/api/secrets/A_SECRET', { reveal: true })).status).toBe(404);
});

test('a person who is not an admin can neither see nor change the vault or the history', async () => {
  const h = harness();
  await h.as(ADA).send('PUT', '/api/secrets/A_SECRET', { value: MARKER });
  expect(await h.as(BOB).get('/api/secrets')).toMatchObject({ status: 403, body: { error: 'not_admin' } });
  expect((await h.as(BOB).get('/api/audit')).status).toBe(403);
  expect((await h.as(BOB).send('PUT', '/api/secrets/A_SECRET', { value: 'theirs' })).status).toBe(403);
  expect((await h.as(BOB).send('DELETE', '/api/secrets/A_SECRET')).status).toBe(403);
  expect(h.live.secretOf('A_SECRET')).toBe(MARKER);
});

test("a secret's name and value are checked, and a refusal repeats neither", async () => {
  const h = harness();
  for (const name of [
    '1ABC',
    'A-B',
    'A.B',
    'has space',
    'A'.repeat(101),
    MARKER,
    'lower_case',
    'Model_Key',
    '_X',
  ]) {
    const put = await h.as(ADA).send('PUT', `/api/secrets/${encodeURIComponent(name)}`, { value: 'v' });
    expect(put).toEqual({ status: 400, body: { error: 'bad_secret_name' } });
  }
  for (const body of [
    { value: '' },
    { value: `${MARKER}${'x'.repeat(9000)}` },
    { value: 7 },
    { value: { nested: MARKER } },
    { value: [MARKER] },
    { value: MARKER, name: 'OTHER' },
    { secret: MARKER },
    {},
    `{"value":"${MARKER}`,
  ]) {
    const put = await h.as(ADA).send('PUT', '/api/secrets/A_SECRET', body);
    expect(put.status).toBe(400);
  }
  expect(h.store?.vault.list()).toEqual([]);
  expect(h.seen.join('\n')).not.toContain(MARKER);
  expect(h.logged.join('\n')).not.toContain(MARKER);
});

test('the marker secret is in no response and no log line, whatever is asked', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-server-')), 'store.db');
  const store = openStore({ path, key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const h = harness({}, store);
  const admin = h.as(ADA);
  await admin.send('PUT', '/api/secrets/A_SECRET', { value: MARKER });
  await admin.send('PUT', '/api/secrets/A_SECRET', { value: `${MARKER}-replaced` });
  await admin.send('PUT', '/api/secrets/SECOND', { value: `second-${MARKER}` });
  await admin.send('PUT', '/api/settings/board.upstreamLimit', { value: 3 });
  await admin.send('DELETE', '/api/secrets/SECOND');
  for (const who of [ADA, BOB, null]) {
    for (const path of [
      '/api/settings',
      '/api/secrets',
      '/api/audit',
      '/api/audit?limit=500',
      '/api/secrets/A_SECRET',
      '/api/me',
      '/api/upstream',
      '/healthz',
      '/api/nope',
    ]) {
      await h.as(who).get(path);
    }
  }
  // Requests that go wrong, with the secret in them.
  await admin.send('PUT', '/api/secrets/A_SECRET', `{"value":"${MARKER}"`);
  await admin.send('PUT', '/api/secrets/A_SECRET', { value: MARKER, extra: true });
  await admin.send('PUT', '/api/secrets/A_SECRET', `value=${MARKER}`, { 'content-type': 'text/plain' });
  await admin.send('PUT', `/api/secrets/${MARKER}`, { value: MARKER });
  await admin.send('PUT', '/api/settings/board.limits', { value: { ready: MARKER } });
  await admin.send('PUT', '/api/settings/tracker.defects.urgentPriorities', { value: [MARKER] });
  await h.as(BOB).send('PUT', '/api/secrets/A_SECRET', { value: MARKER });
  // The store goes away under a write.
  store.close();
  expect((await admin.send('PUT', '/api/secrets/A_SECRET', { value: MARKER })).status).toBe(503);
  expect((await admin.get('/api/secrets')).status).toBe(503);
  expect(h.seen.length).toBeGreaterThan(30);
  expect(h.seen.join('\n')).not.toContain(MARKER);
  expect(h.logged.join('\n')).not.toContain(MARKER);
  expect(readFileSync(path).includes(MARKER)).toBe(false);
});

// --- the history ---

test('the history says who changed what and when, newest first, and holds no secret', async () => {
  const h = harness();
  await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', { value: 3 });
  await h.as(ADA).send('PUT', '/api/secrets/A_SECRET', { value: MARKER });
  await h.as(ADA).send('DELETE', '/api/settings/board.upstreamLimit');
  const { status, body } = await h.as(ADA).get('/api/audit');
  expect(status).toBe(200);
  expect(body.entries).toMatchObject([
    { kind: 'setting', target: 'board.upstreamLimit', action: 'remove', before: '3', after: null },
    { kind: 'secret', target: 'A_SECRET', action: 'set', before: null, after: null },
    { kind: 'setting', target: 'board.upstreamLimit', action: 'set', before: null, after: '3' },
  ]);
  expect(body.entries[0].by).toEqual({ name: `Name of ${ADA}`, email: ADA });
  expect(JSON.stringify(body)).not.toContain(MARKER);
});

test('the history is bounded, and a limit that is not a number is the default', async () => {
  const h = harness();
  for (let n = 1; n <= 6; n += 1)
    await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', { value: n });
  expect((await h.as(ADA).get('/api/audit?limit=2')).body.entries).toHaveLength(2);
  for (const limit of ['0', '-1', 'lots', '1e9', '99999999999999999999', '']) {
    const { status, body } = await h.as(ADA).get(`/api/audit?limit=${limit}`);
    expect(status).toBe(200);
    expect(body.entries.length).toBeGreaterThan(0);
    expect(body.entries.length).toBeLessThanOrEqual(500);
  }
});

// --- when the store is in trouble ---

test("a store that stops answering: reads go on with the file's values and say so, writes are refused", async () => {
  const h = harness();
  await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', { value: 3 });
  h.store?.close();
  const read = await h.as(BOB).get('/api/settings');
  expect(read.status).toBe(200);
  expect(read.body.store.problem).toMatch(/could not be read/);
  expect(settingIn(read.body, 'board.upstreamLimit')).toMatchObject({ value: null, source: 'file' });
  expect((await h.as(BOB).get('/api/upstream')).status).toBe(200);
  const put = await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', { value: 4 });
  expect(put).toEqual({ status: 503, body: { error: 'store_unavailable' } });
});

test("stored values that no longer fit are listed for everyone to see, and the file's are used", async () => {
  const h = harness();
  h.store?.settings.set('tracker.stageLabels', { committed: 'x' }, { name: 'Old', email: 'old@example.com' });
  const { body } = await h.as(BOB).get('/api/settings');
  expect(body.problems).toEqual([{ key: 'tracker.stageLabels', message: expect.any(String) }]);
});

// --- the server as started ---

test('a server with a store starts, serves a change at once, and keeps it across a restart', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-start-')), 'store.db');
  const env = { RF_STORE_KEY: newKey() };
  const fileConfig = {
    ...config({ identity: local, store: { path, keyEnv: 'RF_STORE_KEY' } }),
    server: { host: '127.0.0.1', port: 0 },
  };
  const first = await startServer(fileConfig, { env });
  try {
    const put = await fetch(`${first.url}/api/settings/board.releasedWithinDays`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({ value: 5 }),
    });
    expect(put.status).toBe(200);
    expect((await (await fetch(`${first.url}/api/upstream`)).json()).releasedWithinDays).toBe(5);
  } finally {
    await first.close();
  }
  const second = await startServer(fileConfig, { env });
  try {
    expect((await (await fetch(`${second.url}/api/upstream`)).json()).releasedWithinDays).toBe(5);
  } finally {
    await second.close();
  }
});

test('a server whose store cannot be used does not start, and says why without the key', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-start-')), 'store.db');
  const fileConfig = {
    ...config({ identity: local, store: { path, keyEnv: 'RF_STORE_KEY' } }),
    server: { host: '127.0.0.1', port: 0 },
  };
  await expect(startServer(fileConfig, { env: {} })).rejects.toThrow(/RF_STORE_KEY/);
  const wrong = 'definitely-not-a-key';
  const refused = await startServer(fileConfig, { env: { RF_STORE_KEY: wrong } }).catch(
    (error: Error) => error,
  );
  expect((refused as Error).message).not.toContain(wrong);
  writeFileSync(path, 'garbage '.repeat(1000));
  await expect(startServer(fileConfig, { env: { RF_STORE_KEY: newKey() } })).rejects.toThrow(/damaged/);
});

// --- the page and the server agree ---

test("every answer is the shape the web page checks for: the page's own schemas parse them", async () => {
  // The page's schemas live with the page; importing them here is what keeps the two from drifting.
  const { AuditResponseSchema, SecretsResponseSchema, SettingsErrorSchema, SettingsResponseSchema } =
    await import('../../web/src/settings-contract.js');
  const h = harness();
  await h.as(ADA).send('PUT', '/api/settings/board.limits', { value: { ...LIMITS, ready: 2 } });
  await h.as(ADA).send('PUT', '/api/secrets/A_SECRET', { value: MARKER });
  h.store?.settings.set('tracker.stageLabels', { committed: 'x' }, { name: 'Old', email: 'old@example.com' });
  const strict = <T>(schema: { strict(): { parse(value: unknown): T } }, value: unknown): T =>
    schema.strict().parse(value);
  const read = strict(SettingsResponseSchema, (await h.as(ADA).get('/api/settings')).body);
  expect(read.settings).toHaveLength(37);
  expect(read.problems).toHaveLength(1);
  strict(SettingsResponseSchema, (await h.as(ADA).send('DELETE', '/api/settings/board.limits')).body);
  expect(strict(SecretsResponseSchema, (await h.as(ADA).get('/api/secrets')).body).secrets).toHaveLength(1);
  expect(
    strict(AuditResponseSchema, (await h.as(ADA).get('/api/audit')).body).entries.length,
  ).toBeGreaterThan(2);
  const refused = await h
    .as(ADA)
    .send('PUT', '/api/settings/board.limits', { value: { ...LIMITS, ready: 0 } });
  expect(strict(SettingsErrorSchema, refused.body).issues).toHaveLength(1);
  // Every hint the registry gives is one the page has a form for.
  for (const setting of read.settings) expect(setting.hint.kind).not.toBe('json');
});

// --- after review ---

test('the limits are saved whole or not at all: a column left out is refused, and what is stored is what was sent', async () => {
  const h = harness();
  const partial = await h.as(ADA).send('PUT', '/api/settings/board.limits', { value: { ready: 2 } });
  expect(partial.status).toBe(400);
  expect(partial.body.issues.map((issue: { path: string }) => issue.path).sort()).toEqual([
    'handover',
    'in-build',
    'in-review',
    'in-testing',
  ]);
  expect(h.store?.settings.all().overrides).toEqual([]);
  const sent = { ready: 2, 'in-build': null, 'in-review': 7, handover: null, 'in-testing': 1 };
  expect((await h.as(ADA).send('PUT', '/api/settings/board.limits', { value: sent })).status).toBe(200);
  expect(h.store?.settings.all().overrides[0]?.value).toEqual(sent);
  expect(JSON.parse(h.store?.audit.list()[0]?.after ?? 'null')).toEqual(sent);
});

test('a field that is not part of a setting is refused without its name being sent back', async () => {
  const h = harness();
  const put = await h
    .as(ADA)
    .send('PUT', '/api/settings/board.limits', { value: { ...LIMITS, [`field_${MARKER}`]: 1 } });
  expect(put.status).toBe(400);
  expect(put.body.issues).toEqual([{ path: '', message: expect.stringMatching(/a field that is not part/) }]);
  expect(h.seen.join('\n')).not.toContain(MARKER);
});

test('a stored value for something that is no longer a setting can be cleared by an admin, and only that', async () => {
  // As a store looks after an upgrade that dropped a setting: the row is still there.
  const store = openMemoryStore({
    key: readKey(newKey(), 'K'),
    schemas: new Map([...settingSchemas(), ['board.oldSetting', z.number()]]),
  });
  store.settings.set('board.oldSetting', 7, { name: 'Old', email: 'old@example.com' });
  const h = harness({}, store);
  expect((await h.as(BOB).get('/api/settings')).body.problems).toMatchObject([{ key: 'board.oldSetting' }]);
  // It cannot be set, by anyone.
  expect((await h.as(ADA).send('PUT', '/api/settings/board.oldSetting', { value: 8 })).status).toBe(404);
  expect((await h.as(BOB).send('DELETE', '/api/settings/board.oldSetting')).status).toBe(403);
  const cleared = await h.as(ADA).send('DELETE', '/api/settings/board.oldSetting');
  expect(cleared.status).toBe(200);
  expect(cleared.body.problems).toEqual([]);
  expect(store.audit.list()[0]).toMatchObject({
    target: 'board.oldSetting',
    action: 'remove',
    before: '7',
    by: { email: ADA },
  });
  // Gone now: neither a setting nor a stored row, so there is nothing by that name.
  expect((await h.as(ADA).send('DELETE', '/api/settings/board.oldSetting')).status).toBe(404);
  expect((await h.as(ADA).send('DELETE', `/api/settings/${'x'.repeat(500)}`)).status).toBe(404);
});

test('an admin whose address the provider has not said is verified is not an admin', async () => {
  const h = harness();
  for (const verified of ['false', 'absent'] as const) {
    expect((await h.as(ADA, verified).get('/api/settings')).body.admin).toBe(false);
    expect(
      (await h.as(ADA, verified).send('PUT', '/api/settings/board.upstreamLimit', { value: 2 })).status,
    ).toBe(403);
    expect((await h.as(ADA, verified).send('PUT', '/api/secrets/A_SECRET', { value: 'v' })).status).toBe(403);
    expect((await h.as(ADA, verified).get('/api/secrets')).status).toBe(403);
    expect((await h.as(ADA, verified).get('/api/audit')).status).toBe(403);
    // Signed in all the same.
    expect((await h.as(ADA, verified).get('/api/me')).status).toBe(200);
  }
  expect(
    (await h.as(ADA, 'true').send('PUT', '/api/settings/board.upstreamLimit', { value: 2 })).status,
  ).toBe(200);
  expect(h.store?.audit.list()).toHaveLength(1);
});

test('where the file says the provider does not send the claim, a listed address is enough', async () => {
  const h = harness({ identity: { ...proxy, adminsNeedVerifiedEmail: false } });
  expect(
    (await h.as(ADA, 'absent').send('PUT', '/api/settings/board.upstreamLimit', { value: 2 })).status,
  ).toBe(200);
  expect(
    (await h.as(BOB, 'true').send('PUT', '/api/settings/board.upstreamLimit', { value: 3 })).status,
  ).toBe(403);
});

test('a demo says that it is one, so the page can say a demo has no store', async () => {
  const demo = harness({ identity: local, admins: [], demo: true }, null);
  expect((await demo.as(null).get('/api/settings')).body).toMatchObject({
    demo: true,
    store: { configured: false },
  });
  expect((await harness().as(BOB).get('/api/settings')).body.demo).toBe(false);
});

test('the status map suggestion is for an admin on a Jira tracker, and changes nothing', async () => {
  const h = harness();
  const bob = await h.as(BOB).get('/api/settings/suggest/status-map');
  expect(bob.status).toBe(403);
  const ada = await h.as(ADA).get('/api/settings/suggest/status-map');
  expect(ada.status).toBe(409);
  expect(ada.body).toMatchObject({ error: 'setting_not_applicable' });
  expect(settingIn((await h.as(ADA).get('/api/settings')).body, 'tracker.statusMap')).toMatchObject({
    applies: false,
  });
});

test('the field suggestion is for an admin on a Jira tracker, and changes nothing', async () => {
  const h = harness();
  expect((await h.as(BOB).get('/api/settings/suggest/fields')).status).toBe(403);
  const ada = await h.as(ADA).get('/api/settings/suggest/fields');
  expect(ada.status).toBe(409);
  expect(ada.body).toMatchObject({ error: 'setting_not_applicable' });
});

test('the slices with no repo link are read for an admin only, and say so when the tracker has no development information', async () => {
  const h = harness();
  expect((await h.as('someone.else@example.com').get('/api/settings/unlinked-slices')).status).toBe(403);
  const got = await h.as('ada.admin@example.com').get('/api/settings/unlinked-slices');
  expect(got.status).toBe(200);
  expect(got.body.notes).toContain(
    'This tracker has no development information, so only the repos on tasks were looked at.',
  );
  expect(got.body.checked).toBeGreaterThan(0);
  expect(Array.isArray(got.body.unlinked)).toBe(true);
});

test('the board-limit suggestion is for admins and a Jira tracker, and the board must be a number', async () => {
  const h = harness();
  expect((await h.as('someone.else@example.com').get('/api/settings/suggest/board-limits')).status).toBe(403);
  expect((await h.as('ada.admin@example.com').get('/api/settings/suggest/board-limits?board=x')).status).toBe(
    400,
  );
  const memory = await h.as('ada.admin@example.com').get('/api/settings/suggest/board-limits?board=7');
  expect(memory).toMatchObject({ status: 409, body: { error: 'setting_not_applicable' } });
});

test('who could be an admin is read for an admin only, says what could not be read, and changes nothing', async () => {
  const h = harness();
  expect((await h.as('someone.else@example.com').get('/api/settings/suggest/admins')).status).toBe(403);
  const got = await h.as('ada.admin@example.com').get('/api/settings/suggest/admins');
  expect(got.status).toBe(200);
  expect(got.body.emails).toEqual([]);
  expect(got.body.notes.join(' ')).toContain('not Jira');
  expect(got.body.notes.join(' ')).toContain('not GitHub');
  // The list that decides who is an admin is still the file's.
  expect(h.live.file.admins).toEqual(['ada.admin@example.com']);
});

test('platform story prefixes are read for an admin only, and a tracker that is not Jira is refused', async () => {
  const h = harness();
  expect((await h.as('someone.else@example.com').get('/api/settings/suggest/platform-stories')).status).toBe(
    403,
  );
  expect((await h.as('ada.admin@example.com').get('/api/settings/suggest/platform-stories')).status).toBe(
    409,
  );
});

test('sign-in details are looked up for an admin only, and a refused address comes back as a reason', async () => {
  const h = harness();
  expect(
    (await h.as('someone.else@example.com').get('/api/settings/suggest/identity?team=acme')).status,
  ).toBe(403);
  const cf = await h.as('ada.admin@example.com').get('/api/settings/suggest/identity?team=acme');
  expect(cf.body.found.jwksUrl).toBe('https://acme.cloudflareaccess.com/cdn-cgi/access/certs');
  const bad = await h
    .as('ada.admin@example.com')
    .get('/api/settings/suggest/identity?issuer=https://127.0.0.1');
  expect(bad.body.refused).toContain('public name');
  expect((await h.as('ada.admin@example.com').get('/api/settings/suggest/identity')).body.refused).toContain(
    'Give a',
  );
});

test('the settings in use can be downloaded as YAML for the config file, and never hold a secret', async () => {
  const h = harness({}, memoryStore(), { SECRET_ENV: 'do-not-leak-this' });
  await h.as(ADA).send('PUT', '/api/settings/board.upstreamLimit', { value: 2 });
  const { status, body, headers } = await h.as(BOB).get('/api/settings/export');
  expect(status).toBe(200);
  expect(headers.get('content-type')).toMatch(/^text\/yaml/);
  expect(headers.get('content-disposition')).toMatch(/^attachment; filename="rangefinder-settings\.yaml"$/);
  expect(body).toMatch(/^# The settings that can be changed in the app/);
  expect(body).toMatch(/# board\.upstreamLimit: changed in the app by Name of ada\.admin@example\.com on /);
  expect(body).toMatch(/upstreamLimit: 2/);
  expect(body).not.toContain('do-not-leak-this');
  expect((await h.as(null).get('/api/settings/export')).status).toBe(401);
});

test('the check against Jira and GitHub is for an admin only and says when nothing could be compared', async () => {
  const h = harness();
  expect((await h.as('someone.else@example.com').get('/api/settings/drift')).status).toBe(403);
  const got = await h.as('ada.admin@example.com').get('/api/settings/drift');
  expect(got.status).toBe(200);
  expect(got.body.items).toEqual([]);
  expect(got.body.notes.join(' ')).toContain('Nothing could be compared');
});
