import { TokenBucketLimiter } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { as, ask, csrfOf, harness, SIGNUP_HOST } from './signup-test-support.js';

const ADA = as('ada@acme.example');
const BOB = as('bob@globex.example');

const signUp = async (
  h: ReturnType<typeof harness>,
  who: Record<string, string>,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) =>
  ask(h, 'POST', '/signup-api/signup', {
    who,
    body,
    headers: { 'x-csrf-token': await csrfOf(h, who), ...headers },
  });

test('the page can ask how sign-up works before anyone is signed in, and learns nothing of any tenant', async () => {
  const h = harness();
  await signUp(h, ADA, { name: 'Acme', slug: 'acme' });
  const res = await ask(h, 'GET', '/signup-api/info');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    mode: 'open',
    baseDomain: 'rf.example',
    inviteNeeded: false,
    signIn: true,
  });
  expect((await ask(h, 'GET', '/signup-api/info')).headers.get('cache-control')).toBe('no-store');
});

test.each([
  ['GET', '/signup-api/me'],
  ['GET', '/signup-api/slug?slug=acme'],
  ['POST', '/signup-api/signup'],
])('%s %s needs a person signed in', async (method, path) => {
  const h = harness();
  const res = await ask(h, method, path);
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: 'unauthenticated', signIn: true });
});

test('the address check says yes or no, and no is the same word for taken, reserved and waiting', async () => {
  const h = harness({ mode: 'approval' });
  await signUp(h, ADA, { name: 'Acme', slug: 'acme' });
  const check = async (slug: string) =>
    (await ask(h, 'GET', `/signup-api/slug?slug=${slug}`, { who: BOB })).json();
  expect(await check('globex')).toEqual({ available: true });
  const taken = await check('acme');
  const reserved = await check('www');
  expect(taken).toEqual({ available: false, reason: 'unavailable' });
  expect(reserved).toEqual(taken);
  expect(await check('Bad_Slug')).toMatchObject({
    available: false,
    reason: 'invalid',
    message: expect.stringMatching(/lower case letters/),
  });
  expect(JSON.stringify([taken, reserved])).not.toMatch(/acme|www|pending|waiting|reserved|tenant/i);
});

test('the address check is limited by client address and by person, and the limit says when to try again', async () => {
  const h = harness({}, { trustedProxyHops: 1 });
  // One client address, many people: the address runs out first.
  let limited: Response | null = null;
  for (let i = 0; i < 40 && !limited; i += 1) {
    const res = await ask(h, 'GET', '/signup-api/slug?slug=abc', {
      who: as(`p${i}@x.example`),
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    if (res.status === 429) limited = res;
  }
  expect(limited?.status).toBe(429);
  expect(await limited?.json()).toEqual({ error: 'rate_limited' });
  expect(Number(limited?.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  // Another address is not held up by it.
  expect(
    (
      await ask(h, 'GET', '/signup-api/slug?slug=abc', {
        who: BOB,
        headers: { 'x-forwarded-for': '203.0.113.10' },
      })
    ).status,
  ).toBe(200);
  // One person from many addresses: the person runs out.
  let person: Response | null = null;
  for (let i = 0; i < 40 && !person; i += 1) {
    const res = await ask(h, 'GET', '/signup-api/slug?slug=abc', {
      who: ADA,
      headers: { 'x-forwarded-for': `198.51.100.${i}` },
    });
    if (res.status === 429) person = res;
  }
  expect(person?.status).toBe(429);
});

test('the limiters use the clock they are given: waiting gives the allowance back', async () => {
  const clock = { now: 1_000 };
  const slugByPerson = new TokenBucketLimiter({ perMinute: 6, burst: 2, now: () => clock.now });
  const h = harness({}, { limiters: { slugByPerson } });
  expect((await ask(h, 'GET', '/signup-api/slug?slug=abc', { who: ADA })).status).toBe(200);
  expect((await ask(h, 'GET', '/signup-api/slug?slug=abc', { who: ADA })).status).toBe(200);
  expect((await ask(h, 'GET', '/signup-api/slug?slug=abc', { who: ADA })).status).toBe(429);
  clock.now += 11_000;
  expect((await ask(h, 'GET', '/signup-api/slug?slug=abc', { who: ADA })).status).toBe(200);
});

test('without trusted proxies the forwarded header is never read, so it cannot be used to dodge the limit', async () => {
  const h = harness();
  let blocked = 0;
  for (let i = 0; i < 30; i += 1) {
    const res = await ask(h, 'GET', '/signup-api/slug?slug=abc', {
      who: as(`p${i}@x.example`),
      headers: { 'x-forwarded-for': `203.0.113.${i}` },
    });
    if (res.status === 429) blocked += 1;
  }
  expect(blocked).toBeGreaterThan(0);
});

test('with one trusted proxy the client is the last address in the header, not one the client wrote first', async () => {
  const h = harness({}, { trustedProxyHops: 1 });
  let blocked = 0;
  for (let i = 0; i < 30; i += 1) {
    const res = await ask(h, 'GET', '/signup-api/slug?slug=abc', {
      who: as(`p${i}@x.example`),
      // The client wrote a different first address each time; the proxy added the same real one last.
      headers: { 'x-forwarded-for': `10.0.0.${i}, 203.0.113.9` },
    });
    if (res.status === 429) blocked += 1;
  }
  expect(blocked).toBeGreaterThan(0);
});

test('signing up makes the tenant, tells the person where it is, and lists it for them', async () => {
  const h = harness();
  const res = await signUp(h, ADA, { name: 'Acme Claims', slug: 'acme' });
  expect(res.status).toBe(201);
  expect(await res.json()).toEqual({
    tenant: { id: 'acme', name: 'Acme Claims', host: 'acme.rf.example', status: 'active' },
    url: 'https://acme.rf.example/first-run',
  });
  const me = (await (await ask(h, 'GET', '/signup-api/me', { who: ADA })).json()) as {
    tenants: unknown[];
    user: unknown;
  };
  expect(me.tenants).toEqual([
    {
      id: 'acme',
      name: 'Acme Claims',
      host: 'acme.rf.example',
      status: 'active',
      url: 'https://acme.rf.example/first-run',
    },
  ]);
  // Another person sees none of it.
  const other = (await (await ask(h, 'GET', '/signup-api/me', { who: BOB })).json()) as {
    tenants: unknown[];
  };
  expect(other.tenants).toEqual([]);
});

test('in approval mode the person is told it waits', async () => {
  const h = harness({ mode: 'approval' });
  const res = await signUp(h, ADA, { name: 'Acme', slug: 'acme' });
  expect(res.status).toBe(201);
  expect(((await res.json()) as { tenant: { status: string } }).tenant.status).toBe('pending');
  expect(h.store.get('acme')?.status).toBe('pending');
});

test("the form needs its token: none, a wrong one, another person's, an expired one and a mended one are all refused, and nothing is made", async () => {
  const h = harness();
  const adaToken = await csrfOf(h, ADA);
  const bobToken = await csrfOf(h, BOB);
  const post = (token: string | undefined) =>
    ask(h, 'POST', '/signup-api/signup', {
      who: ADA,
      body: { name: 'Acme', slug: 'acme' },
      headers: token ? { 'x-csrf-token': token } : {},
    });
  for (const token of [
    undefined,
    '',
    'nonsense',
    bobToken,
    `${adaToken}x`,
    adaToken.replace(/^\d+/, '9999999999999'),
  ]) {
    const res = await post(token);
    expect(res.status, String(token)).toBe(403);
    expect(await res.json()).toMatchObject({ error: 'csrf' });
  }
  expect(h.store.list()).toHaveLength(0);
  h.clock.now += 3 * 3_600_000;
  expect((await post(adaToken)).status).toBe(403);
  expect((await post(await csrfOf(h, ADA))).status).toBe(201);
});

test("the token is the person's, whatever the address they write it for", async () => {
  const h = harness();
  const token = await csrfOf(h, as('ada@acme.example', { id: 'one' }));
  const res = await ask(h, 'POST', '/signup-api/signup', {
    who: as('ada@acme.example', { id: 'two' }),
    body: { name: 'Acme', slug: 'acme' },
    headers: { 'x-csrf-token': token },
  });
  expect(res.status).toBe(403);
});

test('a write from another site is refused before anything is read', async () => {
  const h = harness();
  const token = await csrfOf(h, ADA);
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://elsewhere.example' }]) {
    const res = await ask(h, 'POST', '/signup-api/signup', {
      who: ADA,
      body: { name: 'Acme', slug: 'acme' },
      headers: { 'x-csrf-token': token, ...headers },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'cross_site' });
  }
  // The same origin is fine.
  const ok = await ask(h, 'POST', '/signup-api/signup', {
    who: ADA,
    body: { name: 'Acme', slug: 'acme' },
    headers: { 'x-csrf-token': token, origin: `https://${SIGNUP_HOST}`, 'sec-fetch-site': 'same-origin' },
  });
  expect(ok.status).toBe(201);
});

test('the form is JSON, small, and well formed', async () => {
  const h = harness();
  const token = await csrfOf(h, ADA);
  const plain = await h.app.request('/signup-api/signup', {
    method: 'POST',
    headers: { host: SIGNUP_HOST, 'content-type': 'text/plain', 'x-csrf-token': token, ...ADA },
    body: 'name=Acme',
  });
  expect(plain.status).toBe(415);
  const broken = await h.app.request('/signup-api/signup', {
    method: 'POST',
    headers: { host: SIGNUP_HOST, 'content-type': 'application/json', 'x-csrf-token': token, ...ADA },
    body: '{not json',
  });
  expect(broken.status).toBe(400);
  const big = await ask(h, 'POST', '/signup-api/signup', {
    who: ADA,
    body: { name: 'x'.repeat(20_000) },
    headers: { 'x-csrf-token': token },
  });
  expect(big.status).toBe(413);
  expect(h.store.list()).toHaveLength(0);
});

test.each([
  [{ name: '', slug: 'acme' }, 400, 'invalid'],
  [{ name: 'A', slug: 'AB' }, 400, 'invalid'],
  [{ name: 'A', slug: 'www' }, 409, 'unavailable'],
  [{ name: 'A' }, 400, 'invalid'],
  [{}, 400, 'invalid'],
])('a form of %j is refused with %i and "%s"', async (body, status, error) => {
  const h = harness();
  const res = await signUp(h, ADA, body);
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject({ error });
  expect(h.store.list()).toHaveLength(0);
});

test('an address the provider has not confirmed cannot sign up', async () => {
  const h = harness();
  const who = as('ada@acme.example', { verified: false });
  const res = await signUp(h, who, { name: 'Acme', slug: 'acme' });
  expect(res.status).toBe(403);
  expect(await res.json()).toMatchObject({ error: 'email_not_verified' });
  expect(h.store.list()).toHaveLength(0);
});

test('quota, invitation and domain refusals are plain, and carry no secret', async () => {
  const h = harness(
    { mode: 'invite', inviteCodesEnv: 'RF_INVITES', allowedEmailDomains: ['acme.example'] },
    {},
    { RF_INVITES: 'open-sesame-1234' },
  );
  expect(
    await (await signUp(h, BOB, { name: 'B', slug: 'bobs', inviteCode: 'open-sesame-1234' })).json(),
  ).toMatchObject({ error: 'email_domain' });
  expect(await (await signUp(h, ADA, { name: 'A', slug: 'one' })).json()).toMatchObject({
    error: 'invite_needed',
  });
  const wrong = await signUp(h, ADA, { name: 'A', slug: 'one', inviteCode: 'guess-guess-guess' });
  expect(wrong.status).toBe(403);
  expect(JSON.stringify(await wrong.json())).not.toContain('open-sesame-1234');
  h.clock.now += 60_000;
  expect((await signUp(h, ADA, { name: 'A', slug: 'one', inviteCode: 'open-sesame-1234' })).status).toBe(201);
  h.clock.now += 60_000;
  const again = await signUp(h, ADA, { name: 'A', slug: 'two', inviteCode: 'open-sesame-1234' });
  expect(again.status).toBe(403);
  expect(await again.json()).toMatchObject({ error: 'quota_person' });
});

test('asking too often is limited by address, by person and for everyone together', async () => {
  const h = harness({ maxTenantsPerPerson: 100, maxTenants: 1000 }, { trustedProxyHops: 1 });
  const from = (ip: string, email: string, slug: string) =>
    signUp(h, as(email), { name: 'N', slug }, { 'x-forwarded-for': ip });
  // One address: a few, then no more, however many people.
  const statuses: number[] = [];
  for (let i = 0; i < 6; i += 1)
    statuses.push((await from('203.0.113.1', `p${i}@x.example`, `abc${String.fromCharCode(97 + i)}`)).status);
  expect(statuses.slice(0, 3)).toEqual([201, 201, 201]);
  expect(statuses).toContain(429);
  // Another address is let through, but one person is held to their own few.
  const person: number[] = [];
  for (let i = 0; i < 6; i += 1)
    person.push(
      (await from(`203.0.113.${20 + i}`, 'solo@x.example', `solo${String.fromCharCode(97 + i)}`)).status,
    );
  expect(person.filter((status) => status === 201).length).toBeLessThanOrEqual(3);
  expect(person).toContain(429);
  // Everyone together: many people at many addresses are still a flood.
  let all = 0;
  for (let i = 0; i < 80; i += 1) {
    const res = await from(`198.51.100.${i}`, `q${i}@y.example`, `flood${i}x`);
    if (res.status === 429) all += 1;
  }
  expect(all).toBeGreaterThan(0);
  // And a refused request made nothing.
  expect(h.store.list().every((one) => one.createdBy !== null)).toBe(true);
});

test("a limit hit by the form does not spend a person's allowance for looking at addresses", async () => {
  const h = harness();
  for (let i = 0; i < 5; i += 1) await signUp(h, ADA, { name: 'A', slug: 'www' });
  expect((await ask(h, 'GET', '/signup-api/slug?slug=abc', { who: ADA })).status).toBe(200);
});

test('there is no tenant API, platform API or unknown route on this host', async () => {
  const h = harness();
  for (const path of ['/api/slices', '/api/me', '/platform-api/tenants', '/signup-api/nothing']) {
    const res = await ask(h, 'GET', path, { who: ADA });
    expect(res.status, path).toBe(404);
  }
  expect((await ask(h, 'POST', '/platform-api/tenants/acme/approve', { who: ADA })).status).toBe(404);
});

test('what this host answers carries the headers that keep it out of frames and caches', async () => {
  const h = harness();
  const res = await ask(h, 'GET', '/signup-api/me', { who: ADA });
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-frame-options')).toBe('DENY');
  expect(res.headers.get('content-security-policy')).toMatch(/frame-ancestors 'none'/);
});

// The hand-off to a tenant ------------------------------------------------------------------------------------------

const STATE = 'abcdefghijklmnopqrstuvwxyz0123456789ABCD';

async function made(h: ReturnType<typeof harness>) {
  const res = await signUp(h, ADA, { name: 'Acme', slug: 'acme' });
  expect(res.status).toBe(201);
}

test("a person who is signed in is sent back to their tenant with a token that the tenant accepts, and only the tenant's own host is ever used", async () => {
  const h = harness();
  await made(h);
  const flow = h.tenantSignIn('acme');
  const started = await flow.begin('/first-run');
  const state = new URL(started.redirectTo).searchParams.get('state') as string;
  const cookies = started.setCookies.map((line) => line.split(';')[0]).join('; ');
  const res = await ask(h, 'GET', `/tenant-signin?tenant=acme&state=${state}`, { who: ADA });
  expect(res.status).toBe(302);
  const back = new URL(res.headers.get('location') as string);
  expect(back.origin).toBe('https://acme.rf.example');
  expect(back.pathname).toBe('/auth/callback');
  const done = await flow.finish(
    { code: back.searchParams.get('code') ?? '', state: back.searchParams.get('state') ?? '' },
    cookies,
  );
  expect(done).toMatchObject({ redirectTo: '/first-run' });
  expect(res.headers.get('cache-control')).toBe('no-store');
});

test('a person who is not signed in is sent to sign in, and brought back to the same hand-off', async () => {
  const h = harness();
  await made(h);
  const res = await ask(h, 'GET', `/tenant-signin?tenant=acme&state=${STATE}`);
  expect(res.status).toBe(302);
  const to = new URL(res.headers.get('location') as string, `https://${SIGNUP_HOST}`);
  expect(to.pathname).toBe('/auth/login');
  expect(to.searchParams.get('returnTo')).toBe(`/tenant-signin?tenant=acme&state=${STATE}`);
});

test('where the platform signs people in by a proxy, a person with no assertion is simply told so', async () => {
  const h = harness({}, { signIn: null });
  await made(h);
  const res = await ask(h, 'GET', `/tenant-signin?tenant=acme&state=${STATE}`);
  expect(res.status).toBe(401);
});

test('a hand-off to a tenant that is missing, waiting, suspended or signs in another way all look the same, and send nobody anywhere', async () => {
  const h = harness({ mode: 'approval', maxTenantsPerPerson: 5 });
  await made(h);
  await h.admin.create(
    { name: 'P', email: 'p@p.example' },
    {
      id: 'other',
      hosts: ['other.rf.example'],
      admins: ['a@a.example'],
      identity: {
        kind: 'trusted-proxy',
        header: 'x',
        jwksUrl: 'https://p.example/k',
        issuer: 'i',
        audience: 'a',
      },
    },
  );
  const bodies = new Set<string>();
  for (const tenant of ['nobody', 'acme', 'other']) {
    const res = await ask(h, 'GET', `/tenant-signin?tenant=${tenant}&state=${STATE}`, { who: ADA });
    expect(res.status, tenant).toBe(404);
    expect(res.headers.get('location')).toBeNull();
    bodies.add(await res.text());
  }
  expect(bodies.size).toBe(1);
  await h.admin.approve({ name: 'P', email: 'p@p.example' }, 'acme');
  expect((await ask(h, 'GET', `/tenant-signin?tenant=acme&state=${STATE}`, { who: ADA })).status).toBe(302);
  await h.admin.suspend({ name: 'P', email: 'p@p.example' }, 'acme');
  expect((await ask(h, 'GET', `/tenant-signin?tenant=acme&state=${STATE}`, { who: ADA })).status).toBe(404);
});

test.each([
  ['a missing tenant', `/tenant-signin?state=${STATE}`],
  ['a tenant name with a dot', `/tenant-signin?tenant=evil.example&state=${STATE}`],
  ['a tenant name in capitals', `/tenant-signin?tenant=ACME&state=${STATE}`],
  ['a missing state', '/tenant-signin?tenant=acme'],
  ['a short state', '/tenant-signin?tenant=acme&state=abc'],
  [
    'a state with markup',
    `/tenant-signin?tenant=acme&state=${encodeURIComponent('<script>alert(1)</script>aaaaaaaaaaaaaa')}`,
  ],
])('a hand-off with %s is refused before anyone is looked up', async (_what, path) => {
  const h = harness();
  await made(h);
  const res = await ask(h, 'GET', path, { who: ADA });
  expect(res.status).toBe(400);
  expect(res.headers.get('location')).toBeNull();
  expect(await res.text()).not.toContain('<script>');
});

test('a hand-off for an address the provider has not confirmed is refused', async () => {
  const h = harness();
  await made(h);
  const res = await ask(h, 'GET', `/tenant-signin?tenant=acme&state=${STATE}`, {
    who: as('ada@acme.example', { verified: false }),
  });
  expect(res.status).toBe(400);
  expect(res.headers.get('location')).toBeNull();
});

test('the hand-off is limited by client address', async () => {
  const h = harness({}, { trustedProxyHops: 1 });
  await made(h);
  let blocked = 0;
  for (let i = 0; i < 40; i += 1) {
    const res = await ask(h, 'GET', `/tenant-signin?tenant=acme&state=${STATE}`, {
      who: ADA,
      headers: { 'x-forwarded-for': '203.0.113.7' },
    });
    if (res.status === 429) blocked += 1;
  }
  expect(blocked).toBeGreaterThan(0);
});

test('a token for one tenant does not sign a person in to another, though both were made through this host', async () => {
  const h = harness({ maxTenantsPerPerson: 5 });
  await made(h);
  await signUp(h, BOB, { name: 'Globex', slug: 'globex' });
  const acme = h.tenantSignIn('acme');
  const globex = h.tenantSignIn('globex');
  const started = await globex.begin(undefined);
  const state = new URL(started.redirectTo).searchParams.get('state') as string;
  const res = await ask(h, 'GET', `/tenant-signin?tenant=acme&state=${state}`, { who: ADA });
  const code = new URL(res.headers.get('location') as string).searchParams.get('code') ?? '';
  const cookies = started.setCookies.map((line) => line.split(';')[0]).join('; ');
  // Ada's token is for acme: globex refuses it, though she is signed in here and the state matches.
  expect(await globex.finish({ code, state }, cookies)).toMatchObject({ failed: expect.any(String) });
  expect(acme).toBeDefined();
});

test('nothing but the name, the address and the code comes from the person: no config, identity, admins, store or variable names', async () => {
  const h = harness();
  const res = await signUp(h, ADA, {
    name: 'Acme',
    slug: 'acme',
    config: { tracker: { kind: 'jira', tokenEnv: 'PLATFORM_SECRET' } },
    identity: { kind: 'local' },
    admins: ['mallory@evil.example'],
    store: { path: '/etc/passwd', keyEnv: 'RANGEFINDER_PLATFORM_KEY' },
    passEnv: ['RANGEFINDER_PLATFORM_KEY', 'SIGNUP_SECRET'],
    hosts: ['www.victim.example'],
  });
  expect(res.status).toBe(201);
  const tenant = await h.registry.get('acme');
  expect(tenant?.config.identity.kind).toBe('platform');
  expect(tenant?.config.admins).toEqual(['ada@acme.example']);
  expect(tenant?.hosts).toEqual(['acme.rf.example']);
  expect(JSON.stringify(tenant?.config)).not.toMatch(
    /PLATFORM_SECRET|RANGEFINDER_PLATFORM_KEY|SIGNUP_SECRET|passwd|mallory/,
  );
  // The one variable name it has is the tenant's own data key, which the platform hands over.
  expect(JSON.stringify(tenant?.config).match(/"\w*Env":"[^"]+"/g)).toEqual([
    '"keyEnv":"RANGEFINDER_TENANT_STORE_KEY"',
  ]);
  // The tenant is passed no platform variable: only its own data key, if it has a store.
  const passed = Object.keys(tenant?.env ?? {}).filter((name) => /PLATFORM|SIGNUP/.test(name));
  expect(passed).toEqual([]);
});

test('two tenants made by sign-up read nothing of each other: each has its own member list', async () => {
  const h = harness();
  await signUp(h, ADA, { name: 'Acme', slug: 'acme' });
  await signUp(h, BOB, { name: 'Globex', slug: 'globex' });
  const acme = (await h.registry.get('acme'))?.config;
  const globex = (await h.registry.get('globex'))?.config;
  expect(acme?.admins).toEqual(['ada@acme.example']);
  expect(globex?.admins).toEqual(['bob@globex.example']);
  expect(acme?.members).toBeUndefined();
  expect(globex?.members).toBeUndefined();
});
