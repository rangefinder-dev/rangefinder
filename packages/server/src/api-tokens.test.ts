import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeLive, RangefinderConfigSchema, settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { hashToken, inAnyCidr, looksLikeToken, parseCidr } from './api-tokens.js';
import { createApp } from './app.js';

/** A parsed reply whose shape the test checks by looking. */
type Loose = { [key: string]: Loose };

const ADA = 'ada.admin@example.com';
const BOB = 'bob@example.com';
const JSON_HEADERS = { 'content-type': 'application/json' };

function build(extra: Record<string, unknown> = {}, appOptions: Parameters<typeof createApp>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-tokens-'));
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true, release: true, reporting: true },
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    admins: [ADA],
    store: { path: join(dir, 'store.db'), keyEnv: 'STORE_KEY' },
    api: { tokens: true },
    ...extra,
  });
  const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const live = composeLive(config, {}, { store, logError: () => {} });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  const app = createApp({ ...live.deps(), identity }, { live, logError: () => {}, ...appOptions });
  return { app, store, live };
}

type App = ReturnType<typeof build>['app'];

const as = (email: string) => ({ 'x-test-email': email });

async function mint(app: App, body: Record<string, unknown> = {}, email = ADA) {
  const res = await app.request('/api/tokens', {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...as(email) },
    body: JSON.stringify({ label: 'ci', scopes: ['read:slices'], expiresInDays: 30, ...body }),
  });
  return { res, json: (await res.json()) as Loose };
}

const withToken = (token: string, extra: Record<string, string> = {}) => ({
  headers: { authorization: `Bearer ${token}`, ...extra },
});

test('an admin makes a token: shown once, kept only as a hash, listed without it', async () => {
  const { app, store } = build();
  const { res, json } = await mint(app);
  expect(res.status).toBe(201);
  expect(res.headers.get('cache-control')).toBe('no-store');
  const secret = json.token as string;
  expect(looksLikeToken(secret)).toBe(true);
  expect(secret.startsWith('rft_')).toBe(true);
  expect(json.view).toMatchObject({
    label: 'ci',
    kind: 'api',
    scopes: ['read:slices'],
    state: 'active',
    ratePerMinute: 60,
  });
  // The store holds the hash and not the secret.
  expect(store.tokens.find(hashToken(secret))?.id).toBe(json.view.id);
  const list = await app.request('/api/tokens', { headers: as(ADA) });
  const text = await list.text();
  expect(text).not.toContain(secret);
  expect(JSON.parse(text).tokens).toHaveLength(1);
  // Nothing in the history holds it either.
  expect(JSON.stringify(store.audit.list(50))).not.toContain(secret);
  expect(JSON.stringify(store.audit.list(50))).not.toContain(secret.slice(17));
  expect(JSON.stringify(store.audit.page({ limit: 100 }))).not.toContain(secret.slice(17));
});

test('only an admin makes, lists or revokes tokens, and a token cannot', async () => {
  const { app } = build();
  const { json } = await mint(app);
  for (const [method, path] of [
    ['GET', '/api/tokens'],
    ['POST', '/api/tokens'],
    ['DELETE', `/api/tokens/${json.view.id}`],
  ] as const) {
    const bob = await app.request(path, {
      method,
      headers: { ...JSON_HEADERS, ...as(BOB) },
      body: method === 'POST' ? '{}' : null,
    });
    expect(bob.status).toBe(403);
    const nobody = await app.request(path, {
      method,
      headers: JSON_HEADERS,
      body: method === 'POST' ? '{}' : null,
    });
    expect(nobody.status).toBe(401);
    const token = await app.request(path, {
      method,
      ...withToken(json.token),
      body: method === 'POST' ? '{}' : null,
    });
    expect(token.status).toBe(403);
    expect(((await token.json()) as Loose).error.code).toBe('route_not_allowed');
  }
});

test('tokens are off unless switched on: they cannot be made or used', async () => {
  const { app } = build({ api: undefined });
  const made = await mint(app);
  expect(made.res.status).toBe(403);
  expect(made.json.error).toBe('tokens_disabled');
  const used = await app.request('/api/v1/slices', withToken(`rft_${'a'.repeat(12)}_${'b'.repeat(43)}`));
  expect(used.status).toBe(403);
  expect(((await used.json()) as Loose).error.code).toBe('tokens_disabled');
  const list = await (await app.request('/api/tokens', { headers: as(ADA) })).json();
  expect((list as Loose).enabled).toBe(false);
});

test('a platform admin decides per tenant: off until a number is given, and it is the most active tokens', async () => {
  let allowed: { apiTokens?: number } = {};
  const { app } = build({ api: undefined }, { access: () => allowed });
  expect((await mint(app)).res.status).toBe(403);
  allowed = { apiTokens: 1 };
  expect((await mint(app)).res.status).toBe(201);
  const second = await mint(app, { label: 'two' });
  expect(second.res.status).toBe(409);
  expect(second.json.error).toBe('too_many_tokens');
  allowed = {};
  const { json } = await (async () => ({
    json: await (await app.request('/api/tokens', { headers: as(ADA) })).json(),
  }))();
  expect((json as Loose).enabled).toBe(false);
});

test('expiry is required, at most 365 days, and the setting can lower it', async () => {
  const { app } = build();
  const none = await app.request('/api/tokens', {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...as(ADA) },
    body: JSON.stringify({ label: 'x', scopes: ['read:slices'] }),
  });
  expect(none.status).toBe(400);
  for (const days of [0, 366, 1.5, -1]) {
    const bad = await mint(app, { expiresInDays: days });
    expect(bad.res.status).toBe(400);
    expect(bad.json.error).toBe('bad_expiry');
  }
  expect((await mint(app, { expiresInDays: 365 })).res.status).toBe(201);
  const short = build({ api: { tokens: true, tokenMaxDays: 30 } });
  expect((await mint(short.app, { expiresInDays: 31 })).json.error).toBe('bad_expiry');
  expect((await mint(short.app, { expiresInDays: 30 })).res.status).toBe(201);
});

test('scopes, labels, rates and source ranges are checked', async () => {
  const { app } = build();
  expect((await mint(app, { scopes: [] })).json.error).toBe('bad_scopes');
  expect((await mint(app, { scopes: ['write:slices'] })).json.error).toBe('bad_scopes');
  expect((await mint(app, { scopes: ['scim:provision'] })).json.error).toBe('bad_scopes');
  expect((await mint(app, { label: '  ' })).json.error).toBe('bad_label');
  expect((await mint(app, { ratePerMinute: 0 })).json.error).toBe('bad_rate');
  expect((await mint(app, { ratePerMinute: 6001 })).json.error).toBe('bad_rate');
  expect((await mint(app, { cidrs: ['not an address'] })).json.error).toBe('bad_cidr');
  expect((await mint(app, { cidrs: ['10.0.0.0/33'] })).json.error).toBe('bad_cidr');
  // SCIM tokens exist now, and are off until SCIM is switched on (scim.test.ts).
  expect((await mint(app, { kind: 'scim' })).json.error).toBe('scim_disabled');
  expect((await mint(app, { extra: 1 })).json.error).toBe('bad_request');
});

test('a token reads the v1 routes its scopes allow, and says its rate', async () => {
  const { app } = build();
  const { json } = await mint(app, { scopes: ['read:slices'], ratePerMinute: 5 });
  const res = await app.request('/api/v1/slices?limit=3', withToken(json.token));
  expect(res.status).toBe(200);
  expect(res.headers.get('ratelimit-limit')).toBe('5');
  expect(res.headers.get('ratelimit-remaining')).toBe('4');
  expect(Number(res.headers.get('ratelimit-reset'))).toBeGreaterThan(0);
  const body = (await res.json()) as Loose;
  expect(body.data).toHaveLength(3);
  expect(body.page.next).toEqual(expect.any(String));
  const me = (await (await app.request('/api/v1/me', withToken(json.token))).json()) as Loose;
  expect(me.data).toMatchObject({ kind: 'token', label: 'ci', scopes: ['read:slices'] });
});

test('a route outside the scopes is refused with a machine-readable code', async () => {
  const { app } = build();
  const { json } = await mint(app, { scopes: ['read:slices'] });
  for (const [path, scope] of [
    ['/api/v1/board', 'read:board'],
    ['/api/v1/reports/flow', 'read:reports'],
    ['/api/v1/release', 'read:releases'],
    ['/api/v1/releases', 'read:releases'],
    ['/api/v1/audit', 'read:audit'],
  ] as const) {
    const res = await app.request(path, withToken(json.token));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: {
        code: 'scope_missing',
        message: `This token does not have the scope ${scope}.`,
        required_scope: scope,
      },
    });
  }
});

test('a token has no way to write, and none to reach anything outside /api/v1', async () => {
  const { app } = build();
  const { json } = await mint(app, {
    scopes: ['read:slices', 'read:board', 'read:reports', 'read:releases', 'read:audit'],
  });
  for (const [method, path] of [
    ['POST', '/api/slices/CLAIM-1/claim'],
    ['PATCH', '/api/slices/CLAIM-1'],
    ['POST', '/api/issues/CLAIM-1/move'],
    ['POST', '/api/pr-merge/o/r/1'],
    ['PUT', '/api/settings/board.selectedLimit'],
    ['GET', '/api/settings'],
    ['GET', '/api/slices'],
    ['GET', '/api/secrets'],
    ['POST', '/api/v1/slices'],
    ['DELETE', '/api/v1/slices/CLAIM-1'],
  ] as const) {
    const res = await app.request(path, {
      method,
      headers: { ...JSON_HEADERS, authorization: `Bearer ${json.token}` },
      body: method === 'GET' || method === 'DELETE' ? null : '{}',
    });
    expect(res.status, `${method} ${path}`).toBe(403);
    expect(((await res.json()) as Loose).error.code).toBe('route_not_allowed');
  }
});

test('an unknown, revoked or expired token is refused in its own words, and the first use is noted once', async () => {
  let now = Date.parse('2027-01-10T00:00:00Z');
  const { app, store } = build({}, { tokenNow: () => now });
  const { json } = await mint(app, { expiresInDays: 1 });
  const unknown = await app.request('/api/v1/slices', withToken(`rft_${'a'.repeat(12)}_${'b'.repeat(43)}`));
  expect(unknown.status).toBe(401);
  expect(unknown.headers.get('www-authenticate')).toContain('Bearer');
  expect(((await unknown.json()) as Loose).error.code).toBe('invalid_token');

  await app.request('/api/v1/slices', withToken(json.token));
  await app.request('/api/v1/slices', withToken(json.token));
  const uses = store.audit.page({ action: 'token.first-used' }).rows;
  expect(uses).toHaveLength(1);
  expect(uses[0]?.target).toBe(json.view.id);
  expect(store.tokens.list()[0]?.lastUsedAt).not.toBeNull();

  now += 2 * 86_400_000;
  const expired = await app.request('/api/v1/slices', withToken(json.token));
  expect(expired.status).toBe(401);
  expect(((await expired.json()) as Loose).error.code).toBe('token_expired');

  const other = await mint(app, { label: 'other', expiresInDays: 30 });
  expect((await app.request('/api/v1/slices', withToken(other.json.token))).status).toBe(200);
  const revoke = await app.request(`/api/tokens/${other.json.view.id}`, {
    method: 'DELETE',
    headers: as(ADA),
  });
  expect(revoke.status).toBe(200);
  const revoked = await app.request('/api/v1/slices', withToken(other.json.token));
  expect(revoked.status).toBe(401);
  expect(((await revoked.json()) as Loose).error.code).toBe('token_revoked');
  const again = await app.request(`/api/tokens/${other.json.view.id}`, {
    method: 'DELETE',
    headers: as(ADA),
  });
  expect(again.status).toBe(404);
  const actions = store.audit.page({ limit: 50 }).rows.map((row) => row.action);
  expect(actions).toContain('token.created');
  expect(actions).toContain('token.revoked');
});

test('a token over its rate is told how long to wait', async () => {
  let now = Date.parse('2027-01-10T00:00:00Z');
  const { app } = build({}, { tokenNow: () => now });
  const { json } = await mint(app, { ratePerMinute: 2 });
  expect((await app.request('/api/v1/me', withToken(json.token))).status).toBe(200);
  expect((await app.request('/api/v1/me', withToken(json.token))).status).toBe(200);
  const third = await app.request('/api/v1/me', withToken(json.token));
  expect(third.status).toBe(429);
  expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
  expect(third.headers.get('ratelimit-remaining')).toBe('0');
  expect(((await third.json()) as Loose).error.code).toBe('rate_limited');
  now += 61_000;
  expect((await app.request('/api/v1/me', withToken(json.token))).status).toBe(200);
});

test('a token with source ranges works only from them', async () => {
  const { app } = build();
  const { json } = await mint(app, { cidrs: ['203.0.113.0/24', '2001:db8::/32'] });
  const from = (address: string) =>
    app.request('/api/v1/me', withToken(json.token), { incoming: { socket: { remoteAddress: address } } });
  expect((await from('203.0.113.77')).status).toBe(200);
  expect((await from('::ffff:203.0.113.9')).status).toBe(200);
  expect((await from('2001:db8:1::5')).status).toBe(200);
  const outside = await from('198.51.100.1');
  expect(outside.status).toBe(403);
  expect(((await outside.json()) as Loose).error.code).toBe('source_not_allowed');
  expect((await from('')).status).toBe(403);
});

test('behind proxies you run, the address is the Nth from the right of X-Forwarded-For', async () => {
  const { app } = build({ api: { tokens: true, trustedProxyHops: 1 } });
  const { json } = await mint(app, { cidrs: ['203.0.113.0/24'] });
  const res = await app.request(
    '/api/v1/me',
    withToken(json.token, { 'x-forwarded-for': '198.51.100.1, 203.0.113.5' }),
    { incoming: { socket: { remoteAddress: '10.0.0.1' } } },
  );
  expect(res.status).toBe(200);
  // A client cannot choose its own address by writing a header further left.
  const spoof = await app.request(
    '/api/v1/me',
    withToken(json.token, { 'x-forwarded-for': '203.0.113.5, 198.51.100.1' }),
    { incoming: { socket: { remoteAddress: '10.0.0.1' } } },
  );
  expect(spoof.status).toBe(403);
});

test('lists are paged with an opaque cursor and refuse a bad one', async () => {
  const { app } = build();
  const { json } = await mint(app, { scopes: ['read:slices'] });
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 20; i += 1) {
    const res: Response = await app.request(
      `/api/v1/slices?limit=7${cursor ? `&cursor=${cursor}` : ''}`,
      withToken(json.token),
    );
    const body = (await res.json()) as Loose;
    seen.push(...body.data.map((slice: { key: string }) => slice.key));
    cursor = body.page.next;
    if (!cursor) break;
  }
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen.length).toBeGreaterThan(7);
  for (const query of ['limit=0', 'limit=201', 'limit=x', 'cursor=zzz', 'cursor=b2ZmZQ']) {
    const res = await app.request(`/api/v1/slices?${query}`, withToken(json.token));
    expect(res.status, query).toBe(400);
  }
  const notPaged = await app.request('/api/v1/me?limit=3', withToken(json.token));
  expect(notPaged.status).toBe(400);
});

test('audit is read with its own scope, and a person who is not an admin may not read it', async () => {
  const { app } = build();
  const { json } = await mint(app, { scopes: ['read:audit'] });
  const res = await app.request('/api/v1/audit', withToken(json.token));
  expect(res.status).toBe(200);
  expect(Array.isArray(((await res.json()) as Loose).data)).toBe(true);
  expect((await app.request('/api/v1/audit', { headers: as(BOB) })).status).toBe(403);
  expect((await app.request('/api/v1/audit', { headers: as(ADA) })).status).toBe(200);
  expect((await app.request('/api/v1/audit')).status).toBe(401);
});

test('a signed-in person may read v1 too, held to their role', async () => {
  const { app } = build();
  expect((await app.request('/api/v1/slices', { headers: as(BOB) })).status).toBe(200);
  const me = (await (await app.request('/api/v1/me', { headers: as(BOB) })).json()) as Loose;
  expect(me.data.kind).toBe('person');
  expect((await app.request('/api/v1/slices')).status).toBe(401);
  expect((await app.request('/api/v1/nothing-here', { headers: as(BOB) })).status).toBe(404);
});

test('a bad key is a 404 and a feature or slice that is not there is said so in the v1 shape', async () => {
  const { app } = build();
  const get = async (path: string) => {
    const res = await app.request(path, { headers: as(BOB) });
    return { status: res.status, body: (await res.json()) as Loose };
  };
  expect((await get('/api/v1/slices/not-a-key')).status).toBe(404);
  const missing = await get('/api/v1/slices/NOPE-999');
  expect(missing.status).toBe(404);
  expect(missing.body.error.code).toBe('slice_not_found');
  expect((await get('/api/v1/features/NOPE-999')).body.error.code).toBe('feature_not_found');
});

test('the secret is never in a refusal, a log line or a listing', async () => {
  const logged: string[] = [];
  const { app } = build({}, { logError: (error) => logged.push(String(error)) });
  const { json } = await mint(app);
  const secret = json.token as string;
  const bodies: string[] = [];
  for (const path of ['/api/v1/board', '/api/slices', '/api/v1/slices/NOPE-1']) {
    bodies.push(await (await app.request(path, withToken(secret))).text());
  }
  bodies.push(await (await app.request('/api/tokens', { headers: as(ADA) })).text());
  const wrong = `${secret.slice(0, -1)}${secret.endsWith('A') ? 'B' : 'A'}`;
  bodies.push(await (await app.request('/api/v1/slices', withToken(wrong))).text());
  for (const text of [...bodies, ...logged]) {
    expect(text).not.toContain(secret);
    expect(text).not.toContain(wrong);
  }
});

test('source ranges: addresses and CIDR, IPv4 and IPv6, and nothing else', () => {
  expect(parseCidr('10.0.0.0/8')).not.toBeNull();
  expect(parseCidr('10.0.0.1')).not.toBeNull();
  expect(parseCidr('2001:db8::/32')).not.toBeNull();
  expect(parseCidr('::1')).not.toBeNull();
  for (const bad of [
    '',
    '10.0.0/8',
    '10.0.0.256',
    '10.0.0.0/33',
    '::1/129',
    '1.2.3.4/x',
    '1.2.3.4/8/8',
    'a'.repeat(80),
    '2001:::1',
  ]) {
    expect(parseCidr(bad), bad).toBeNull();
  }
  expect(inAnyCidr('10.1.2.3', ['10.0.0.0/8'])).toBe(true);
  expect(inAnyCidr('11.1.2.3', ['10.0.0.0/8'])).toBe(false);
  expect(inAnyCidr('10.1.2.3', ['2001:db8::/32'])).toBe(false);
  expect(inAnyCidr('2001:db8:ffff::1', ['2001:db8::/32'])).toBe(true);
  expect(inAnyCidr('2001:db9::1', ['2001:db8::/32'])).toBe(false);
  expect(inAnyCidr('::ffff:10.1.2.3', ['10.0.0.0/8'])).toBe(true);
  expect(inAnyCidr('not an address', ['0.0.0.0/0'])).toBe(false);
  expect(inAnyCidr('192.0.2.1', ['192.0.2.1'])).toBe(true);
});
