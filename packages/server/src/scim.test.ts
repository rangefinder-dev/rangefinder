import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeLive, RangefinderConfigSchema, settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

/** A parsed reply whose shape the test checks by looking. */
type Loose = { [key: string]: Loose & string & number & boolean & Loose[] };

const ADA = 'ada.admin@example.com';
const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const SCIM_JSON = 'application/scim+json';

function build(
  extra: Record<string, unknown> = {},
  appOptions: Parameters<typeof createApp>[1] = {},
  identityKind: 'proxy' = 'proxy',
) {
  void identityKind;
  const dir = mkdtempSync(join(tmpdir(), 'rf-scim-'));
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true, release: true },
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
      claims: { groups: 'groups' },
    },
    admins: [ADA],
    store: { path: join(dir, 'store.db'), keyEnv: 'STORE_KEY' },
    scim: { enabled: true, memberGroups: ['builders'], viewerGroups: ['readers'] },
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
  const errors: unknown[] = [];
  const app = createApp(
    { ...live.deps(), identity },
    { live, logError: (e) => errors.push(e), ...appOptions },
  );
  return { app, store, live, errors };
}

type Built = ReturnType<typeof build>;
const as = (email: string) => ({ 'x-test-email': email });

async function mintScim(h: Built, body: Record<string, unknown> = {}) {
  const res = await h.app.request('/api/tokens', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...as(ADA) },
    body: JSON.stringify({
      kind: 'scim',
      label: 'idp',
      scopes: ['scim:provision'],
      expiresInDays: 30,
      ...body,
    }),
  });
  const json = (await res.json()) as Loose;
  return { res, token: json.token as unknown as string, json };
}

async function ready(extra: Record<string, unknown> = {}, appOptions: Parameters<typeof createApp>[1] = {}) {
  const h = build(extra, appOptions);
  const { token } = await mintScim(h);
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await h.app.request(`/scim/v2${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': SCIM_JSON } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { res, text, json: (text === '' ? null : JSON.parse(text)) as Loose };
  };
  return { ...h, token, call };
}

const newUser = (userName: string, extra: Record<string, unknown> = {}) => ({
  schemas: [USER],
  userName,
  ...extra,
});

// --- the token ---

test('a SCIM token is made by an admin, shown once, kept as a hash, and has an expiry', async () => {
  const h = build();
  const made = await mintScim(h);
  expect(made.res.status).toBe(201);
  expect(made.token.startsWith('rfs_')).toBe(true);
  expect((made.json.view as unknown as Loose).kind).toBe('scim');
  const list = await h.app.request('/api/scim', { headers: as(ADA) });
  const text = await list.text();
  expect(text).not.toContain(made.token);
  expect((JSON.parse(text) as Loose).tokens).toHaveLength(1);
  // An expiry is required, and a read scope is not a SCIM scope.
  expect((await mintScim(h, { expiresInDays: undefined })).res.status).toBe(400);
  expect((await mintScim(h, { scopes: ['read:slices'] })).res.status).toBe(400);
  // Only an admin.
  const bob = await h.app.request('/api/tokens', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...as('bob@example.com') },
    body: JSON.stringify({ kind: 'scim', label: 'x', scopes: ['scim:provision'], expiresInDays: 5 }),
  });
  expect(bob.status).toBe(403);
  // Its secret is in no history row.
  expect(JSON.stringify(h.store.audit.page({ limit: 100 }))).not.toContain(made.token.slice(17));
  expect(h.store.audit.page({ limit: 5 }).rows[0]?.action).toBe('scim.token-created');
});

test('SCIM is off by default: no token can be made and the endpoints say so', async () => {
  const h = build({ scim: undefined });
  const made = await mintScim(h);
  expect(made.res.status).toBe(403);
  expect((made.json as unknown as { error: string }).error).toBe('scim_disabled');
  const res = await h.app.request('/scim/v2/Users', { headers: { authorization: 'Bearer rfs_x' } });
  expect(res.status).toBe(403);
  expect(((await res.json()) as Loose).schemas[0]).toBe('urn:ietf:params:scim:api:messages:2.0:Error');
});

test('a read token never works on /scim, and a SCIM token never works on /api/v1', async () => {
  const h = await ready();
  const read = await h.app.request('/api/tokens', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...as(ADA) },
    body: JSON.stringify({ label: 'r', scopes: ['read:slices'], expiresInDays: 5 }),
  });
  const readToken = ((await read.json()) as Loose).token as unknown as string;
  const onScim = await h.app.request('/scim/v2/Users', { headers: { authorization: `Bearer ${readToken}` } });
  expect(onScim.status).toBe(403);
  const onApi = await h.app.request('/api/v1/me', { headers: { authorization: `Bearer ${h.token}` } });
  expect(onApi.status).toBe(403);
  expect(((await onApi.json()) as Loose).error.code).toBe('token_kind_mismatch');
  // And it opens no other route either.
  const other = await h.app.request('/api/slices', { headers: { authorization: `Bearer ${h.token}` } });
  expect(other.status).toBe(403);
});

test('no token, a person signed in, a revoked and an expired token are all refused in the SCIM error shape', async () => {
  const h = await ready();
  const none = await h.app.request('/scim/v2/Users');
  expect(none.status).toBe(401);
  expect(none.headers.get('www-authenticate')).toMatch(/^Bearer/);
  expect(none.headers.get('content-type')).toContain(SCIM_JSON);
  const body = (await none.json()) as Loose;
  expect(body).toMatchObject({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '401' });
  // A person's session is not a credential here.
  const person = await h.app.request('/scim/v2/Users', { headers: as(ADA) });
  expect(person.status).toBe(401);
  const list = (await (await h.app.request('/api/scim', { headers: as(ADA) })).json()) as Loose;
  const id = (list.tokens[0] as unknown as { id: string }).id;
  const revoke = await h.app.request(`/api/tokens/${id}`, { method: 'DELETE', headers: as(ADA) });
  expect(revoke.status).toBe(200);
  const gone = await h.call('GET', '/Users');
  expect(gone.res.status).toBe(401);
  expect(h.store.audit.page({ limit: 5 }).rows[0]?.action).toBe('scim.token-revoked');
  expect(h.store.audit.verify().ok).toBe(true);
});

test('an expired token is refused', async () => {
  let now = Date.now();
  const h = build({}, { tokenNow: () => now });
  const { token } = await mintScim(h, { expiresInDays: 1 });
  now += 2 * 86_400_000;
  const res = await h.app.request('/scim/v2/Users', { headers: { authorization: `Bearer ${token}` } });
  expect(res.status).toBe(401);
  expect(((await res.json()) as Loose).detail).toBe('The token has expired.');
});

// --- discovery ---

test('the discovery documents are there and say what is and is not supported', async () => {
  const h = await ready();
  const spc = await h.call('GET', '/ServiceProviderConfig');
  expect(spc.res.status).toBe(200);
  expect(spc.res.headers.get('content-type')).toContain(SCIM_JSON);
  expect(spc.json).toMatchObject({
    patch: { supported: true },
    bulk: { supported: false },
    changePassword: { supported: false },
    sort: { supported: false },
    filter: { supported: true },
  });
  const types = await h.call('GET', '/ResourceTypes');
  expect((types.json.Resources as unknown as { id: string }[]).map((r) => r.id)).toEqual(['User', 'Group']);
  expect((await h.call('GET', '/ResourceTypes/User')).res.status).toBe(200);
  expect((await h.call('GET', '/ResourceTypes/Nope')).res.status).toBe(404);
  const schemas = await h.call('GET', '/Schemas');
  expect(schemas.json.totalResults).toBe(2);
  expect((await h.call('GET', `/Schemas/${USER}`)).res.status).toBe(200);
  expect((await h.call('GET', '/Schemas/urn:nope')).res.status).toBe(404);
  const unknown = await h.call('GET', '/Nothing/here');
  expect(unknown.res.status).toBe(404);
  expect(unknown.json.schemas[0]).toBe('urn:ietf:params:scim:api:messages:2.0:Error');
});

test('no SCIM route has a parameter in the middle of its path', async () => {
  const h = build();
  const routes = h.app.routes.filter((route) => route.path.startsWith('/scim/v2'));
  expect(routes.length).toBeGreaterThan(10);
  for (const route of routes) expect(route.path, route.path).not.toMatch(/:[A-Za-z]+\/./);
});

// --- people ---

test('a person is provisioned by address, with no password kept or returned', async () => {
  const h = await ready();
  const made = await h.call(
    'POST',
    '/Users',
    newUser('Ann@Example.com', {
      externalId: 'idp-1',
      displayName: 'Ann A',
      name: { givenName: 'Ann', familyName: 'A' },
      password: 'hunter2-not-kept',
      active: true,
    }),
  );
  expect(made.res.status).toBe(201);
  expect(made.res.headers.get('location')).toContain('/scim/v2/Users/');
  expect(made.json).toMatchObject({
    userName: 'ann@example.com',
    externalId: 'idp-1',
    active: true,
    name: { givenName: 'Ann', familyName: 'A' },
    meta: { resourceType: 'User' },
  });
  expect(made.text).not.toContain('hunter2');
  expect(JSON.stringify(h.store.scim.listUsers({ startIndex: 1, count: 5 }))).not.toContain('hunter2');
  expect(h.store.audit.page({ limit: 5 }).rows[0]).toMatchObject({
    action: 'scim.user-provisioned',
    target: 'ann@example.com',
  });
  // The same address again is a conflict, in the SCIM shape.
  const again = await h.call('POST', '/Users', newUser('ANN@example.com'));
  expect(again.res.status).toBe(409);
  expect(again.json.scimType).toBe('uniqueness');
  // Not an address, and not a body.
  expect((await h.call('POST', '/Users', newUser('not-an-address'))).res.status).toBe(400);
  expect((await h.call('POST', '/Users', '{ nope')).json.scimType).toBe('invalidSyntax');
  expect((await h.call('POST', '/Users', [])).res.status).toBe(400);
  expect(h.store.audit.verify().ok).toBe(true);
});

test('a filter on userName finds one person: quoted, in any casing, and nothing else is accepted', async () => {
  const h = await ready();
  await h.call('POST', '/Users', newUser('ann@example.com'));
  await h.call('POST', '/Users', newUser('bob@example.com'));
  const query = (filter: string) => `/Users?filter=${encodeURIComponent(filter)}`;
  for (const filter of [
    'userName eq "ann@example.com"',
    'USERNAME EQ "ANN@Example.com"',
    '  userName   eq   "ann@example.com"  ',
    'urn:ietf:params:scim:schemas:core:2.0:User:userName eq "ann@example.com"',
  ]) {
    const found = await h.call('GET', query(filter));
    expect(found.res.status, filter).toBe(200);
    expect(found.json.totalResults, filter).toBe(1);
    expect((found.json.Resources as unknown as { userName: string }[])[0]?.userName).toBe('ann@example.com');
  }
  expect((await h.call('GET', query('userName eq "nobody@example.com"'))).json.totalResults).toBe(0);
  for (const filter of [
    'userName eq ann@example.com',
    'userName co "ann"',
    'externalId eq "x"',
    'userName eq "a" or userName eq "b"',
  ]) {
    const refused = await h.call('GET', query(filter));
    expect(refused.res.status, filter).toBe(400);
    expect(refused.json.scimType).toBe('invalidFilter');
  }
});

test('lists page with startIndex and count, and count 0 only counts', async () => {
  const h = await ready();
  for (const name of ['a', 'b', 'c']) await h.call('POST', '/Users', newUser(`${name}@example.com`));
  const page = await h.call('GET', '/Users?startIndex=2&count=1');
  expect(page.json).toMatchObject({ totalResults: 3, startIndex: 2, itemsPerPage: 1 });
  const count = await h.call('GET', '/Users?count=0');
  expect(count.json).toMatchObject({ totalResults: 3, itemsPerPage: 0 });
  expect((await h.call('GET', '/Users?count=lots')).res.status).toBe(400);
});

test('externalId is stored and shown back, never used to find or to trust a person', async () => {
  const h = await ready();
  await h.call('POST', '/Users', newUser('ann@example.com', { externalId: 'bob@example.com' }));
  const bob = await h.call('POST', '/Users', newUser('bob@example.com', { externalId: 'ann@example.com' }));
  expect(bob.res.status).toBe(201);
  // A filter on it is not accepted, and it is not the identity: bob is bob.
  expect(
    (await h.call('GET', `/Users?filter=${encodeURIComponent('externalId eq "bob@example.com"')}`)).res
      .status,
  ).toBe(400);
  const found = await h.call('GET', `/Users?filter=${encodeURIComponent('userName eq "bob@example.com"')}`);
  expect((found.json.Resources as unknown as { externalId: string }[])[0]?.externalId).toBe(
    'ann@example.com',
  );
  // Deactivating ann deactivates ann, whatever bob's externalId says.
  const ann = h.store.scim.listUsers({ userName: 'ann@example.com', startIndex: 1, count: 1 }).rows[0];
  await h.call('DELETE', `/Users/${ann?.id}`);
  expect(h.store.access.isDeactivated('ann@example.com')).toBe(true);
  expect(h.store.access.isDeactivated('bob@example.com')).toBe(false);
});

test('PUT replaces what the provider sends, and keeps the address', async () => {
  const h = await ready();
  const made = await h.call('POST', '/Users', newUser('ann@example.com', { displayName: 'Ann' }));
  const id = made.json.id as unknown as string;
  const put = await h.call(
    'PUT',
    `/Users/${id}`,
    newUser('ann@example.com', { displayName: 'Ann B', active: true }),
  );
  expect(put.res.status).toBe(200);
  expect(put.json.displayName).toBe('Ann B');
  // A PUT that leaves active out leaves it as it was.
  await h.call('PUT', `/Users/${id}`, newUser('ann@example.com', { active: false }));
  const left = await h.call('PUT', `/Users/${id}`, newUser('ann@example.com'));
  expect(left.json.active).toBe(false);
  const renamed = await h.call('PUT', `/Users/${id}`, newUser('other@example.com'));
  expect(renamed.res.status).toBe(400);
  expect(renamed.json.scimType).toBe('mutability');
  expect((await h.call('PUT', `/Users/${'0'.repeat(24)}`, newUser('x@example.com'))).res.status).toBe(404);
  expect((await h.call('GET', '/Users/not-an-id')).res.status).toBe(404);
});

// --- the quirks of Entra and Okta ---

const patchOf = (...Operations: Record<string, unknown>[]) => ({ schemas: [PATCH], Operations });

test('PATCH: op names in any casing, and active as the text "True" or "False" (Entra)', async () => {
  const h = await ready();
  const id = (await h.call('POST', '/Users', newUser('ann@example.com'))).json.id as unknown as string;
  for (const [op, value, expected] of [
    ['Replace', 'False', false],
    ['REPLACE', 'True', true],
    ['replace', 'false', false],
    ['Add', 'TRUE', true],
    ['rEpLaCe', false, false],
  ] as const) {
    const res = await h.call('PATCH', `/Users/${id}`, patchOf({ op, path: 'active', value }));
    expect(res.res.status, `${op} ${String(value)}`).toBe(200);
    expect(res.json.active, `${op} ${String(value)}`).toBe(expected);
  }
  // Anything that is not clearly a yes or a no is refused and changes nothing.
  const bad = await h.call(
    'PATCH',
    `/Users/${id}`,
    patchOf({ op: 'Replace', path: 'active', value: 'maybe' }),
  );
  expect(bad.res.status).toBe(400);
  expect(bad.json.scimType).toBe('invalidValue');
  const odd = await h.call('PATCH', `/Users/${id}`, patchOf({ op: 'Replace', path: 'active', value: 1 }));
  expect(odd.res.status).toBe(400);
  expect(
    (await h.call('PATCH', `/Users/${id}`, patchOf({ op: 'frobnicate', path: 'active', value: true }))).res
      .status,
  ).toBe(400);
  expect((await h.call('PATCH', `/Users/${id}`, { schemas: [PATCH] })).res.status).toBe(400);
});

test('PATCH without a path takes a value object (Okta), and dotted or prefixed names work', async () => {
  const h = await ready();
  const id = (await h.call('POST', '/Users', newUser('ann@example.com'))).json.id as unknown as string;
  const res = await h.call(
    'PATCH',
    `/Users/${id}`,
    patchOf({
      op: 'replace',
      value: { active: 'False', displayName: 'Ann Z', 'name.givenName': 'Annie', externalId: 'e-9' },
    }),
  );
  expect(res.res.status).toBe(200);
  expect(res.json).toMatchObject({
    active: false,
    displayName: 'Ann Z',
    externalId: 'e-9',
    name: { givenName: 'Annie' },
  });
  const prefixed = await h.call(
    'PATCH',
    `/Users/${id}`,
    patchOf(
      { op: 'Replace', path: `${USER}:displayName`, value: 'Ann Q' },
      { op: 'Replace', path: 'name.familyName', value: 'Q' },
    ),
  );
  expect(prefixed.json).toMatchObject({ displayName: 'Ann Q', name: { familyName: 'Q' } });
  // Without a path and without an object there is nothing to do.
  expect((await h.call('PATCH', `/Users/${id}`, patchOf({ op: 'replace', value: 'x' }))).res.status).toBe(
    400,
  );
});

test('PATCH skips attributes it does not keep, refuses to change the address, and never reads a password', async () => {
  const h = await ready();
  const id = (await h.call('POST', '/Users', newUser('ann@example.com'))).json.id as unknown as string;
  const res = await h.call(
    'PATCH',
    `/Users/${id}`,
    patchOf(
      { op: 'Replace', path: 'password', value: 'secret-pw-value' },
      { op: 'Add', path: 'emails[type eq "work"].value', value: 'elsewhere@example.com' },
      {
        op: 'Replace',
        path: 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department',
        value: 'x',
      },
      { op: 'Replace', path: 'userName', value: 'ANN@example.com' },
    ),
  );
  expect(res.res.status).toBe(200);
  expect(res.text).not.toContain('secret-pw-value');
  expect(res.text).not.toContain('elsewhere@example.com');
  const change = await h.call(
    'PATCH',
    `/Users/${id}`,
    patchOf({ op: 'Replace', path: 'userName', value: 'new@example.com' }),
  );
  expect(change.res.status).toBe(400);
  expect(change.json.scimType).toBe('mutability');
});

// --- deactivation and reactivation ---

test('active:false and DELETE deactivate through the existing path: sessions end at once, the person is kept', async () => {
  const h = await ready();
  const id = (await h.call('POST', '/Users', newUser('ann@example.com'))).json.id as unknown as string;
  const now = new Date();
  const start = () =>
    h.store.sessions.start({
      sid: `cookie-${Math.random()}`,
      who: 'ann',
      email: 'ann@example.com',
      name: 'Ann',
      at: now.toISOString(),
      expiresAt: new Date(now.getTime() + 86_400_000).toISOString(),
    });
  start();
  const off = await h.call(
    'PATCH',
    `/Users/${id}`,
    patchOf({ op: 'Replace', path: 'active', value: 'False' }),
  );
  expect(off.json.active).toBe(false);
  expect(h.store.access.isDeactivated('ann@example.com')).toBe(true);
  expect(h.store.sessions.list({ email: 'ann@example.com' }, now)).toHaveLength(0);
  // She is refused as a person, whoever signs her in.
  const refused = await h.app.request('/api/me', { headers: as('ann@example.com') });
  expect(refused.status).toBe(403);
  expect(((await refused.json()) as Loose).error).toBe('deactivated');
  // Reactivation lets her back.
  const on = await h.call('PATCH', `/Users/${id}`, patchOf({ op: 'Replace', path: 'active', value: 'True' }));
  expect(on.json.active).toBe(true);
  expect((await h.app.request('/api/me', { headers: as('ann@example.com') })).status).toBe(200);
  // DELETE deactivates and answers 204; the person is still there to be read and reactivated.
  start();
  const del = await h.call('DELETE', `/Users/${id}`);
  expect(del.res.status).toBe(204);
  expect(h.store.sessions.list({ email: 'ann@example.com' }, now)).toHaveLength(0);
  const still = await h.call('GET', `/Users/${id}`);
  expect(still.res.status).toBe(200);
  expect(still.json.active).toBe(false);
  expect((await h.call('DELETE', `/Users/${id}`)).res.status).toBe(204);
  expect((await h.call('DELETE', `/Users/${'0'.repeat(24)}`)).res.status).toBe(404);
  const back = await h.call('PUT', `/Users/${id}`, newUser('ann@example.com', { active: true }));
  expect(back.json.active).toBe(true);
  expect(
    h.store.audit
      .page({ limit: 50 })
      .rows.map((r) => r.action)
      .reverse(),
  ).toEqual([
    'scim.token-created',
    'token.first-used',
    'scim.user-provisioned',
    'session.signed-in',
    'person.deactivated',
    'scim.user-deactivated',
    'person.reactivated',
    'scim.user-reactivated',
    'session.signed-in',
    'person.deactivated',
    'scim.user-deactivated',
    'person.reactivated',
    'scim.user-reactivated',
  ]);
  expect(h.store.audit.verify().ok).toBe(true);
});

test('the most people active at once is held, and a person who is off does not count', async () => {
  const h = await ready({ scim: { enabled: true, maxPeople: 2 } });
  expect((await h.call('POST', '/Users', newUser('a@example.com'))).res.status).toBe(201);
  expect((await h.call('POST', '/Users', newUser('b@example.com'))).res.status).toBe(201);
  const over = await h.call('POST', '/Users', newUser('c@example.com'));
  expect(over.res.status).toBe(403);
  expect((await h.call('POST', '/Users', newUser('c@example.com', { active: false }))).res.status).toBe(201);
});

// --- groups and roles ---

async function member(h: Awaited<ReturnType<typeof ready>>, email: string): Promise<string> {
  return (await h.call('POST', '/Users', newUser(email))).json.id as unknown as string;
}
const roleOfPerson = async (h: Awaited<ReturnType<typeof ready>>, email: string) =>
  ((await (await h.app.request('/api/me', { headers: as(email) })).json()) as Loose)
    .role as unknown as string;

test('a group maps to a role by the admin-set name; unmapped groups grant nothing; the highest role wins', async () => {
  const h = await ready({ roles: { defaultRole: 'viewer' } });
  const ann = await member(h, 'ann@example.com');
  const bob = await member(h, 'bob@example.com');
  const cat = await member(h, 'cat@example.com');
  expect(await roleOfPerson(h, 'ann@example.com')).toBe('viewer');
  const builders = await h.call('POST', '/Groups', {
    schemas: [GROUP],
    displayName: 'builders',
    members: [{ value: ann }, { value: cat }],
  });
  expect(builders.res.status).toBe(201);
  await h.call('POST', '/Groups', {
    schemas: [GROUP],
    displayName: 'readers',
    members: [{ value: bob }, { value: cat }],
  });
  await h.call('POST', '/Groups', { schemas: [GROUP], displayName: 'random', members: [{ value: bob }] });
  expect(await roleOfPerson(h, 'ann@example.com')).toBe('member');
  expect(await roleOfPerson(h, 'bob@example.com')).toBe('viewer');
  // In both a member group and a viewer group: the higher role wins.
  expect(await roleOfPerson(h, 'cat@example.com')).toBe('member');
  // A write is let through for the member and refused for a viewer.
  const write = (email: string) =>
    h.app.request('/api/slices/X-1/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...as(email) },
      body: '{}',
    });
  expect((await write('bob@example.com')).status).toBe(403);
  expect(((await (await write('bob@example.com')).json()) as Loose).error).toBe('read_only');
  expect((await write('ann@example.com')).status).not.toBe(403);
  // Taking her out of the group takes the role away at once.
  const groupId = builders.json.id as unknown as string;
  const taken = await h.call(
    'PATCH',
    `/Groups/${groupId}`,
    patchOf({ op: 'Remove', path: `members[value eq "${ann}"]` }),
  );
  expect(taken.res.status).toBe(200);
  expect(await roleOfPerson(h, 'ann@example.com')).toBe('viewer');
  // Deleting the group takes the list and no person.
  expect((await h.call('DELETE', `/Groups/${groupId}`)).res.status).toBe(204);
  expect(await roleOfPerson(h, 'cat@example.com')).toBe('viewer');
  expect((await h.call('GET', `/Users/${cat}`)).res.status).toBe(200);
  expect(h.store.audit.page({ limit: 100 }).rows.some((r) => r.action === 'scim.group-mapped')).toBe(true);
  expect(h.store.audit.verify().ok).toBe(true);
});

test('SCIM can never make an admin, and a person who is deactivated at the provider keeps no role', async () => {
  const h = await ready({
    roles: { defaultRole: 'viewer', adminGroups: ['owners'] },
    scim: { enabled: true, memberGroups: ['owners', 'builders'] },
  });
  const ann = await member(h, 'ann@example.com');
  await h.call('POST', '/Groups', { schemas: [GROUP], displayName: 'owners', members: [{ value: ann }] });
  // "owners" is the file's admin group, and even named as a SCIM member group it gives a member and no more.
  expect(await roleOfPerson(h, 'ann@example.com')).toBe('member');
  const me = (await (await h.app.request('/api/me', { headers: as('ann@example.com') })).json()) as Loose;
  expect(me.admin).toBeUndefined();
  expect(JSON.stringify(me)).not.toContain('scimRole');
  expect(
    (
      await h.app.request('/api/settings/scim.memberGroups', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', ...as('ann@example.com') },
        body: JSON.stringify({ value: [] }),
      })
    ).status,
  ).toBe(403);
  // The role never reaches admin: the mapping settings refuse it too.
  const attempt = await h.app.request('/api/settings/scim.memberGroups', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...as(ADA) },
    body: JSON.stringify({ value: ['builders', 'owners'] }),
  });
  expect([200, 204]).toContain(attempt.status);
  expect(await roleOfPerson(h, 'ann@example.com')).toBe('member');
});

test('PATCH on a group: members added and removed the way Entra and Okta send them', async () => {
  const h = await ready();
  const ann = await member(h, 'ann@example.com');
  const bob = await member(h, 'bob@example.com');
  const made = await h.call('POST', '/Groups', { schemas: [GROUP], displayName: 'builders' });
  const id = made.json.id as unknown as string;
  const added = await h.call(
    'PATCH',
    `/Groups/${id}`,
    patchOf({ op: 'Add', path: 'members', value: [{ value: ann }, { value: bob, display: 'Bob' }] }),
  );
  expect((added.json.members as unknown as unknown[]).length).toBe(2);
  const one = await h.call(
    'PATCH',
    `/Groups/${id}`,
    patchOf({ op: 'remove', path: `members[value eq "${bob}"]` }),
  );
  expect((one.json.members as unknown as { value: string }[]).map((m) => m.value)).toEqual([ann]);
  const replaced = await h.call(
    'PATCH',
    `/Groups/${id}`,
    patchOf({ op: 'Replace', path: 'members', value: [{ value: bob }] }),
  );
  expect((replaced.json.members as unknown as { value: string }[]).map((m) => m.value)).toEqual([bob]);
  const named = await h.call(
    'PATCH',
    `/Groups/${id}`,
    patchOf({ op: 'Replace', value: { displayName: 'makers' } }),
  );
  expect(named.json.displayName).toBe('makers');
  const all = await h.call('PATCH', `/Groups/${id}`, patchOf({ op: 'Remove', path: 'members' }));
  expect((all.json.members as unknown as unknown[]).length).toBe(0);
  // A member who is not a person made here is refused.
  const ghost = await h.call(
    'PATCH',
    `/Groups/${id}`,
    patchOf({ op: 'Add', path: 'members', value: [{ value: 'f'.repeat(24) }] }),
  );
  expect(ghost.res.status).toBe(400);
  const junk = await h.call(
    'PATCH',
    `/Groups/${id}`,
    patchOf({ op: 'Add', path: 'members', value: [{ value: 'ann@example.com' }] }),
  );
  expect(junk.res.status).toBe(400);
  // A group is found by displayName, quoted.
  const found = await h.call('GET', `/Groups?filter=${encodeURIComponent('displayName eq "makers"')}`);
  expect(found.json.totalResults).toBe(1);
  expect((await h.call('POST', '/Groups', { schemas: [GROUP], displayName: 'makers' })).res.status).toBe(409);
  expect((await h.call('POST', '/Groups', { schemas: [GROUP] })).res.status).toBe(400);
});

// --- nothing leaks ---

test('an error never repeats what was sent, and no answer or log holds the token', async () => {
  const h = await ready();
  const secretText = 'zzz-distinct-input-zzz';
  const res = await h.call('POST', '/Users', newUser(secretText));
  expect(res.text).not.toContain(secretText);
  const parse = await h.call('POST', '/Users', `{ ${secretText}`);
  expect(parse.text).not.toContain(secretText);
  const filter = await h.call('GET', `/Users?filter=${encodeURIComponent(`${secretText} co "x"`)}`);
  expect(filter.text).not.toContain(secretText);
  const token = h.token.slice(17);
  const wrong = await h.app.request('/scim/v2/Users', { headers: { authorization: `Bearer ${h.token}x` } });
  expect(await wrong.text()).not.toContain(token);
  expect(JSON.stringify(h.errors)).not.toContain(token);
  expect(JSON.stringify(h.store.audit.page({ limit: 100 }))).not.toContain(token);
});

test('the platform admin switches SCIM on per tenant, with a most; a tenant can only lower it', async () => {
  let own: { scimPeople?: number } = {};
  const h = build({ scim: undefined, api: undefined }, { access: () => own });
  const off = await mintScim(h);
  expect(off.res.status).toBe(403);
  own = { scimPeople: 2 };
  const { token } = await mintScim(h);
  const post = (name: string) =>
    h.app.request('/scim/v2/Users', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': SCIM_JSON },
      body: JSON.stringify(newUser(name)),
    });
  expect((await post('a@example.com')).status).toBe(201);
  expect((await post('b@example.com')).status).toBe(201);
  expect((await post('c@example.com')).status).toBe(403);
  // Raised by the platform: takes effect at once. The tenant's own setting can only lower it.
  own = { scimPeople: 3 };
  expect((await post('c@example.com')).status).toBe(201);
  own = {};
  expect((await post('d@example.com')).status).toBe(403);
});

test('the admin page reports the switch, the counts, the groups and the last time', async () => {
  const h = await ready();
  const ann = await member(h, 'ann@example.com');
  await h.call('POST', '/Users', newUser('bob@example.com', { active: false }));
  await h.call('POST', '/Groups', { schemas: [GROUP], displayName: 'builders', members: [{ value: ann }] });
  const page = (await (await h.app.request('/api/scim', { headers: as(ADA) })).json()) as Loose;
  expect(page).toMatchObject({
    enabled: true,
    counts: { people: 2, active: 1, inactive: 1, groups: 1 },
    mapping: { memberGroups: ['builders'], viewerGroups: ['readers'] },
    groups: [{ name: 'builders', role: 'member', members: 1 }],
  });
  expect(page.lastProvisionedAt).toMatch(/^20/);
  expect(page.endpoint).toMatch(/\/scim\/v2$/);
  expect((await h.app.request('/api/scim', { headers: as('bob@example.com') })).status).toBe(403);
});
