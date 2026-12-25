import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { PlatformAdmin } from './platform-admin.js';
import { InMemoryPlatformAuditLog, type PlatformAuditLog } from './platform-audit.js';
import { personTag, SignupError, type SignupPerson, TenantSignup } from './signup.js';
import { enabledSignup, SignupConfigSchema } from './signup-config.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

const ADMIN_HOST = 'admin.rf.example';
const SIGNUP_HOST = 'join.rf.example';
const PAT = { name: 'Pat Platform', email: 'pat@platform.example' };
const ada: SignupPerson = { id: 'ada', name: 'Ada', email: 'Ada@Acme.Example', emailVerified: true };
const bob: SignupPerson = { id: 'bob', name: 'Bob', email: 'bob@globex.example', emailVerified: true };

let dir: string;
let store: PlatformStore;
let audit: InMemoryPlatformAuditLog;
let registry: PlatformTenantRegistry;
let admin: PlatformAdmin;

function build(
  over: Record<string, unknown> = {},
  env: Record<string, string> = {},
  log: PlatformAuditLog = audit,
) {
  const config = enabledSignup(
    SignupConfigSchema.parse({
      enabled: true,
      mode: 'open',
      baseDomain: 'rf.example',
      host: SIGNUP_HOST,
      secretEnv: 'SIGNUP_SECRET',
      ...over,
    }),
  );
  if (!config) throw new Error('not on');
  registry = new PlatformTenantRegistry({ store, env, reservedHosts: [ADMIN_HOST, SIGNUP_HOST] });
  admin = new PlatformAdmin({
    store,
    registry,
    audit: log,
    tenantsDir: join(dir, 'tenants'),
    adminHost: ADMIN_HOST,
    signupHost: SIGNUP_HOST,
    env,
    platformKeyEnv: 'RF_PLATFORM_KEY',
  });
  const logged: string[] = [];
  const signup = new TenantSignup({
    config,
    store,
    registry,
    admin,
    audit: log,
    env,
    platformHosts: [ADMIN_HOST, SIGNUP_HOST],
    logError: (line) => logged.push(line),
  });
  return { signup, logged };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-signup-'));
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  audit = new InMemoryPlatformAuditLog();
});
afterEach(() => store.close());

const refusal = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SignupError) return error.code;
    throw error;
  }
  return 'none';
};

test('open: the tenant is made at once, at its own host, with the person as its first admin and the platform as its sign-in', async () => {
  const { signup } = build();
  const made = await signup.signUp(ada, { name: '  Acme Claims  ', slug: 'acme' });
  expect(made).toEqual({ id: 'acme', name: 'Acme Claims', host: 'acme.rf.example', status: 'active' });
  const record = store.get('acme');
  expect(record).toMatchObject({
    status: 'active',
    hosts: ['acme.rf.example'],
    createdBy: 'ada@acme.example',
  });
  const config = JSON.parse(record?.config ?? '{}');
  expect(config.admins).toEqual(['ada@acme.example']);
  expect(config.identity).toMatchObject({ kind: 'platform' });
  // The starting config is as a platform admin's own empty tenant: nothing connected, every module off.
  expect(config.tracker).toEqual({ kind: 'none' });
  expect(config.modules).toEqual({ plan: false, review: false, boardSummary: false });
  expect(config.store.path).toBe(join(dir, 'tenants', 'acme.db'));
  const tenant = await registry.byHost('acme.rf.example');
  expect(tenant?.status).toBe('active');
  expect(tenant?.env).toHaveProperty('RANGEFINDER_TENANT_STORE_KEY');
});

test('the template is the starting config, and never decides identity, admins or the store', async () => {
  const { signup } = build({
    template: {
      board: { releasedWithinDays: 9 },
      modules: { plan: false, review: false, boardSummary: true },
    },
  });
  await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
  const config = JSON.parse(store.get('acme')?.config ?? '{}');
  expect(config.board.releasedWithinDays).toBe(9);
  expect(config.modules.boardSummary).toBe(true);
  expect(config.identity.kind).toBe('platform');
  expect(config.admins).toEqual(['ada@acme.example']);
});

test('approval: the tenant is made and held, answers nothing, and shows up as pending with who asked', async () => {
  const { signup } = build({ mode: 'approval' });
  const made = await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
  expect(made.status).toBe('pending');
  expect((await registry.byHost('acme.rf.example'))?.status).toBe('pending');
  const view = await admin.get('acme');
  expect(view).toMatchObject({ status: 'pending', requestedBy: 'ada@acme.example' });
  // A platform admin lists it, and is told who asked: only for a tenant that waits.
  expect((await admin.list()).find((one) => one.id === 'acme')?.requestedBy).toBe('ada@acme.example');
  await admin.approve(PAT, 'acme');
  expect((await admin.get('acme')).requestedBy).toBeNull();
  expect((await registry.byHost('acme.rf.example'))?.status).toBe('active');
});

test('a waiting tenant cannot be resumed or suspended by the ordinary acts, only approved or rejected', async () => {
  const { signup } = build({ mode: 'approval' });
  await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
  await expect(admin.resume(PAT, 'acme')).rejects.toMatchObject({ code: 'pending' });
  await expect(admin.suspend(PAT, 'acme')).rejects.toMatchObject({ code: 'pending' });
  expect(store.get('acme')?.status).toBe('pending');
});

test('approve and reject are audited, and only for a tenant that waits', async () => {
  const { signup } = build({ mode: 'approval', maxTenantsPerPerson: 2 });
  await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
  await signup.signUp(ada, { name: 'Acme two', slug: 'acme-two' });
  await admin.approve(PAT, 'acme');
  await expect(admin.approve(PAT, 'acme')).rejects.toMatchObject({ code: 'not_pending' });
  await expect(admin.reject(PAT, 'acme')).rejects.toMatchObject({ code: 'not_pending' });
  await expect(admin.approve(PAT, 'nobody')).rejects.toMatchObject({ code: 'not_found' });
  expect(await admin.reject(PAT, 'acme-two')).toEqual({ id: 'acme-two', rejected: true });
  expect(store.get('acme-two')).toBeNull();
  const actions = (await audit.list()).map((entry) => `${entry.action}:${entry.tenant}`).reverse();
  expect(actions).toEqual([
    'signup.requested:acme',
    'signup.requested:acme-two',
    'signup.approved:acme',
    'signup.rejected:acme-two',
  ]);
  const approved = (await audit.list({ action: 'signup.approved' }))[0];
  expect(approved?.by).toEqual(PAT);
});

test('a rejected address is free again, and a rejected person may ask again', async () => {
  const { signup } = build({ mode: 'approval' });
  await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
  expect(signup.availability('acme')).toEqual({ available: false, reason: 'unavailable' });
  await admin.reject(PAT, 'acme');
  expect(signup.availability('acme')).toEqual({ available: true });
  await expect(signup.signUp(ada, { name: 'Acme', slug: 'acme' })).resolves.toMatchObject({
    status: 'pending',
  });
});

test('audit: the request and the creation are written with a short tag of the person, never their address', async () => {
  const { signup } = build();
  await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
  const entries = (await audit.list()).reverse();
  expect(entries.map((entry) => entry.action)).toEqual(['signup.requested', 'signup.created']);
  const text = JSON.stringify(entries);
  expect(text).not.toContain('acme.example');
  expect(text).not.toMatch(/ada@/i);
  expect(entries[0]?.detail).toMatchObject({ mode: 'open', person: personTag('ada@acme.example') });
  // The tag is the same however the address is written, and different for another person.
  expect(personTag('ADA@acme.example')).toBe(personTag('ada@acme.example'));
  expect(personTag('bob@globex.example')).not.toBe(personTag('ada@acme.example'));
});

test('audit failing before anything is made means nothing is made', async () => {
  const broken: PlatformAuditLog = {
    record: async () => {
      throw new Error('disk full');
    },
    list: async () => [],
  };
  const { signup } = build({}, {}, broken);
  expect(await refusal(signup.signUp(ada, { name: 'Acme', slug: 'acme' }))).toBe('audit_failed');
  expect(store.get('acme')).toBeNull();
});

test('audit failing after the tenant exists is logged and does not undo it', async () => {
  let calls = 0;
  const flaky: PlatformAuditLog = {
    record: async (input) => {
      calls += 1;
      if (calls === 2) throw new Error('disk full');
      return audit.record(input);
    },
    list: async () => [],
  };
  const { signup, logged } = build({}, {}, flaky);
  await expect(signup.signUp(ada, { name: 'Acme', slug: 'acme' })).resolves.toMatchObject({
    status: 'active',
  });
  expect(store.get('acme')).not.toBeNull();
  expect(logged.join()).toMatch(/signup\.created/);
});

test('an unverified address is refused, even from a provider that signed the person in', async () => {
  const { signup } = build();
  expect(await refusal(signup.signUp({ ...ada, emailVerified: false }, { name: 'A', slug: 'acme' }))).toBe(
    'email_not_verified',
  );
  expect(
    await refusal(signup.signUp({ ...ada, emailVerified: undefined }, { name: 'A', slug: 'acme' })),
  ).toBe('email_not_verified');
  expect(store.list()).toHaveLength(0);
});

test('only addresses at the allowed domains may sign up, whatever the letter case', async () => {
  const { signup } = build({ allowedEmailDomains: ['acme.example'] });
  expect(await refusal(signup.signUp(bob, { name: 'B', slug: 'bobs' }))).toBe('email_domain');
  await expect(signup.signUp(ada, { name: 'A', slug: 'acme' })).resolves.toMatchObject({ id: 'acme' });
  // A look-alike domain, or a subdomain, is not the domain.
  expect(
    await refusal(
      signup.signUp({ ...bob, email: 'x@acme.example.evil.example' }, { name: 'B', slug: 'bobs' }),
    ),
  ).toBe('email_domain');
  expect(
    await refusal(signup.signUp({ ...bob, email: 'x@sub.acme.example' }, { name: 'B', slug: 'bobs' })),
  ).toBe('email_domain');
});

test('a bad name or address is refused in plain words', async () => {
  const { signup } = build();
  expect(await refusal(signup.signUp(ada, { name: '', slug: 'acme' }))).toBe('invalid');
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'Acme' }))).toBe('invalid');
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'a' }))).toBe('invalid');
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'xn--acme' }))).toBe('invalid');
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: undefined }))).toBe('invalid');
  expect(store.list()).toHaveLength(0);
});

test('a reserved word, the platform hosts and a taken address all say only "not available"', async () => {
  const { signup } = build({ reservedSlugs: ['billing-team'] });
  await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
  const unavailable = { available: false, reason: 'unavailable' };
  for (const slug of ['www', 'admin', 'default', 'platform', 'signup', 'join', 'billing-team', 'acme']) {
    expect(signup.availability(slug), slug).toEqual(unavailable);
  }
  expect(signup.availability('globex')).toEqual({ available: true });
  expect(signup.availability('Bad Slug')).toMatchObject({ available: false, reason: 'invalid' });
  // Taken, reserved and waiting are the same answer to a person asking, and the same error to one signing up.
  expect(await refusal(signup.signUp(bob, { name: 'B', slug: 'acme' }))).toBe('unavailable');
  expect(await refusal(signup.signUp(bob, { name: 'B', slug: 'www' }))).toBe('unavailable');
  try {
    await signup.signUp(bob, { name: 'B', slug: 'acme' });
  } catch (error) {
    expect((error as Error).message).not.toMatch(/tenant|reserved|waiting|exists|already/i);
  }
});

test('an address a tenant listed in the platform file or deleted from the store still has is not available', async () => {
  const { signup } = build();
  await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
  store.setDeleted('acme', true);
  expect(signup.availability('acme')).toEqual({ available: false, reason: 'unavailable' });
});

test('the total quota stops sign-up, and a rejected or deleted tenant does not count against it', async () => {
  const { signup } = build({ maxTenants: 2, maxTenantsPerPerson: 5, mode: 'approval' });
  await signup.signUp(ada, { name: 'One', slug: 'one' });
  await signup.signUp(bob, { name: 'Two', slug: 'two' });
  expect(
    await refusal(signup.signUp({ ...bob, email: 'c@c.example' }, { name: 'Three', slug: 'three' })),
  ).toBe('quota_total');
  await admin.reject(PAT, 'two');
  await expect(
    signup.signUp({ ...bob, email: 'c@c.example' }, { name: 'Three', slug: 'three' }),
  ).resolves.toBeTruthy();
});

test('one person may have the number of tenants the file says, by address whatever its case', async () => {
  const { signup } = build({ maxTenantsPerPerson: 1 });
  await signup.signUp(ada, { name: 'One', slug: 'one' });
  expect(
    await refusal(signup.signUp({ ...ada, email: 'ADA@ACME.EXAMPLE' }, { name: 'Two', slug: 'two' })),
  ).toBe('quota_person');
  await expect(signup.signUp(bob, { name: 'Bob', slug: 'bobs' })).resolves.toBeTruthy();
  const { signup: more } = build({ maxTenantsPerPerson: 2 });
  await expect(more.signUp(ada, { name: 'Two', slug: 'two' })).resolves.toBeTruthy();
  expect(await refusal(more.signUp(ada, { name: 'Three', slug: 'three' }))).toBe('quota_person');
});

test('two people asking for one address at once: one gets it, the other is told it is not available', async () => {
  const { signup } = build({ maxTenantsPerPerson: 5 });
  const results = await Promise.allSettled([
    signup.signUp(ada, { name: 'A', slug: 'race' }),
    signup.signUp(bob, { name: 'B', slug: 'race' }),
  ]);
  expect(results.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
  expect(store.list().map((one) => one.id)).toEqual(['race']);
});

test('one person asking twice at once cannot get past a quota of one', async () => {
  const { signup } = build({ maxTenantsPerPerson: 1 });
  const results = await Promise.allSettled([
    signup.signUp(ada, { name: 'A', slug: 'first' }),
    signup.signUp(ada, { name: 'B', slug: 'second' }),
  ]);
  expect(results.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
  expect(store.list()).toHaveLength(1);
});

test('mine lists only the tenants the person asked for, with where each stands', async () => {
  const { signup } = build({ mode: 'approval', maxTenantsPerPerson: 2 });
  await signup.signUp(ada, { name: 'Acme', slug: 'acme' });
  await signup.signUp(bob, { name: 'Globex', slug: 'globex' });
  await admin.approve(PAT, 'acme');
  expect(signup.mine(ada)).toEqual([{ id: 'acme', name: 'Acme', host: 'acme.rf.example', status: 'active' }]);
  expect(signup.mine(bob)).toEqual([
    { id: 'globex', name: 'Globex', host: 'globex.rf.example', status: 'pending' },
  ]);
  expect(signup.mine({ ...ada, email: 'someone@else.example' })).toEqual([]);
});

test("a tenant a platform admin made is not any sign-up person's", async () => {
  const { signup } = build();
  await admin.create(PAT, {
    id: 'made',
    hosts: ['made.rf.example'],
    admins: ['ada@acme.example'],
    identity: {
      kind: 'trusted-proxy',
      header: 'x',
      jwksUrl: 'https://p.example/k',
      issuer: 'i',
      audience: 'a',
    },
  });
  expect(signup.mine(ada)).toEqual([]);
  // And it counts toward no person's quota.
  await expect(signup.signUp(ada, { name: 'Acme', slug: 'acme' })).resolves.toBeTruthy();
});

test('a platform admin may not give a tenant the platform sign-in unless sign-up is on', async () => {
  const off = new PlatformAdmin({
    store,
    registry: new PlatformTenantRegistry({ store, env: {} }),
    audit,
    tenantsDir: join(dir, 'tenants'),
    adminHost: ADMIN_HOST,
    platformKeyEnv: 'RF_PLATFORM_KEY',
  });
  await expect(
    off.create(PAT, {
      id: 'x1',
      hosts: ['x1.rf.example'],
      admins: ['a@a.example'],
      identity: { kind: 'platform' },
    }),
  ).rejects.toMatchObject({ code: 'invalid_config' });
});

test('"signup" and the platform words cannot be a platform-made tenant\'s id either', async () => {
  build();
  for (const id of ['signup', 'platform', 'default']) {
    await expect(
      admin.create(PAT, {
        id,
        hosts: [`${id}.rf.example`],
        admins: ['a@a.example'],
        identity: { kind: 'platform' },
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
  }
});

test("the sign-up host cannot be a tenant's host", async () => {
  build();
  await expect(
    admin.create(PAT, {
      id: 'x1',
      hosts: [SIGNUP_HOST],
      admins: ['a@a.example'],
      identity: { kind: 'platform' },
    }),
  ).rejects.toMatchObject({ code: 'conflict' });
});

// Invitation codes ------------------------------------------------------------------------------

const CODES = { RF_INVITES: 'alpha-code-1234, beta-code-5678\ngamma-code-9012' };

test('invite: no code, a wrong code and a near miss are refused; a right one makes the tenant, whichever of the codes it is', async () => {
  const { signup } = build({ mode: 'invite', inviteCodesEnv: 'RF_INVITES', maxTenantsPerPerson: 9 }, CODES);
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'one' }))).toBe('invite_needed');
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: '   ' }))).toBe(
    'invite_needed',
  );
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: 'alpha-code-123' }))).toBe(
    'invite_wrong',
  );
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: 'ALPHA-CODE-1234' }))).toBe(
    'invite_wrong',
  );
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: 42 }))).toBe('invite_needed');
  expect(store.list()).toHaveLength(0);
  await expect(
    signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: 'alpha-code-1234' }),
  ).resolves.toMatchObject({ status: 'active' });
  await expect(
    signup.signUp(ada, { name: 'B', slug: 'two', inviteCode: ' gamma-code-9012 ' }),
  ).resolves.toMatchObject({ status: 'active' });
});

test('invite: with no codes set on the server, nothing is accepted, and the empty string is not a code', async () => {
  const { signup } = build({ mode: 'invite', inviteCodesEnv: 'RF_INVITES' }, {});
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: '' }))).toBe('invite_needed');
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: 'anything' }))).toBe(
    'invite_wrong',
  );
});

test('invite: the code is not recorded anywhere, in the audit or the store, and a wrong code is not echoed', async () => {
  const { signup } = build({ mode: 'invite', inviteCodesEnv: 'RF_INVITES', inviteSingleUse: true }, CODES);
  await signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: 'beta-code-5678' });
  const text = JSON.stringify(await audit.list()) + JSON.stringify(store.list());
  expect(text).not.toContain('beta-code-5678');
  try {
    await signup.signUp(bob, { name: 'B', slug: 'two', inviteCode: 'secret-guess-0000' });
  } catch (error) {
    expect((error as Error).message).not.toContain('secret-guess-0000');
  }
});

test('invite, single use: a code works once, another code still works, and a failed sign-up does not use one up', async () => {
  const { signup } = build(
    { mode: 'invite', inviteCodesEnv: 'RF_INVITES', inviteSingleUse: true, maxTenantsPerPerson: 9 },
    CODES,
  );
  // A sign-up that fails (the address is reserved) leaves the code unused.
  expect(await refusal(signup.signUp(ada, { name: 'A', slug: 'www', inviteCode: 'alpha-code-1234' }))).toBe(
    'unavailable',
  );
  await signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: 'alpha-code-1234' });
  expect(await refusal(signup.signUp(bob, { name: 'B', slug: 'two', inviteCode: 'alpha-code-1234' }))).toBe(
    'invite_wrong',
  );
  await expect(
    signup.signUp(bob, { name: 'B', slug: 'two', inviteCode: 'beta-code-5678' }),
  ).resolves.toBeTruthy();
});

test('invite, single use: the same code used twice at once makes one tenant', async () => {
  const { signup } = build(
    { mode: 'invite', inviteCodesEnv: 'RF_INVITES', inviteSingleUse: true, maxTenantsPerPerson: 9 },
    CODES,
  );
  const results = await Promise.allSettled([
    signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: 'gamma-code-9012' }),
    signup.signUp(bob, { name: 'B', slug: 'two', inviteCode: 'gamma-code-9012' }),
  ]);
  expect(results.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
  expect(store.list()).toHaveLength(1);
});

function createHashHex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

test('modes other than invite never look at a code', async () => {
  const { signup } = build({ mode: 'open' }, CODES);
  await expect(signup.signUp(ada, { name: 'A', slug: 'one', inviteCode: 'whatever' })).resolves.toBeTruthy();
  expect(store.inviteUsed(createHashHex('whatever'))).toBe(false);
});
