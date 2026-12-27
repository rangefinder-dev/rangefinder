import { expect, test } from 'vitest';
import { PlatformConfigSchema } from './platform-config.js';
import {
  BUILT_IN_RESERVED_SLUGS,
  enabledSignup,
  hostOfSlug,
  nameProblem,
  quotaKey,
  reservedSlugsOf,
  SignupConfigSchema,
  slugProblem,
} from './signup-config.js';

const GOOD = ['abc', 'acme', 'acme-claims', 'a1b', 'team42', 'a'.repeat(40)];
const BAD: [string, unknown][] = [
  ['too short', 'ab'],
  ['too long', 'a'.repeat(41)],
  ['empty', ''],
  ['upper case', 'Acme'],
  ['starts with a digit', '1acme'],
  ['starts with a hyphen', '-acme'],
  ['ends with a hyphen', 'acme-'],
  ['two hyphens in a row', 'ac--me'],
  ['an encoded-name prefix', 'xn--acme'],
  ['an underscore', 'ac_me'],
  ['a dot', 'ac.me'],
  ['a space', 'ac me'],
  ['a slash', 'ac/me'],
  ['a Cyrillic look-alike of a', 'аcme'],
  ['a full-width letter', 'ａcme'],
  ['a dotless i', 'ıcme'],
  ['a zero-width joiner', 'ac\u200dme'],
  ['a new line', 'acme\nx'],
  ['a null byte', 'acme\0'],
  ['not a string', 42],
  ['nothing', undefined],
];

test.each(GOOD)('the address "%s" is well formed', (slug) => {
  expect(slugProblem(slug)).toBeNull();
});

test.each(BAD)('an address with %s is not well formed, and the rule is said in plain words', (_why, slug) => {
  const problem = slugProblem(slug);
  expect(problem).toMatch(/3 to 40 lower case letters, digits and hyphens/);
});

test('the name is plain text of 1 to 100 characters', () => {
  expect(nameProblem('Acme Claims Ltd')).toBeNull();
  expect(nameProblem('Société Générale 日本')).toBeNull();
  expect(nameProblem('  padded  ')).toBeNull();
  for (const bad of [
    '',
    '   ',
    'a'.repeat(101),
    'two\nlines',
    'tab\there',
    'bell\u0007',
    'hidden\u200bspace',
    'flip\u202eed',
    42,
    undefined,
  ]) {
    expect(nameProblem(bad), String(bad)).not.toBeNull();
  }
});

const identity = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder-platform',
};
const platformFile = (signup: unknown, extra: Record<string, unknown> = {}) => ({
  store: { path: '/data/platform.db', keyEnv: 'PLATFORM_KEY' },
  platform: { adminHost: 'admin.rf.example', admins: ['pat@platform.example'], identity },
  signup,
  ...extra,
});
const ON = { enabled: true, baseDomain: 'rf.example', host: 'join.rf.example', secretEnv: 'SIGNUP_SECRET' };

test('sign-up is off unless the file turns it on, and says nothing is offered', () => {
  expect(enabledSignup(SignupConfigSchema.parse({}))).toBeNull();
  expect(enabledSignup(undefined)).toBeNull();
  const off = PlatformConfigSchema.parse(platformFile(undefined));
  expect(off.signup).toBeUndefined();
  expect(
    enabledSignup(
      SignupConfigSchema.parse({ baseDomain: 'rf.example', host: 'join.rf.example', secretEnv: 'S' }),
    ),
  ).toBeNull();
});

test('the defaults are the cautious ones', () => {
  const parsed = SignupConfigSchema.parse(ON);
  expect(parsed).toMatchObject({
    mode: 'approval',
    scheme: 'https',
    maxTenants: 100,
    maxTenantsPerPerson: 1,
    inviteSingleUse: false,
    trustedProxyHops: 0,
    reservedSlugs: [],
    template: {},
  });
  expect(enabledSignup(parsed)).toMatchObject({ baseDomain: 'rf.example', host: 'join.rf.example' });
});

test.each([
  ['a base domain', { ...ON, baseDomain: undefined }, 'baseDomain'],
  ['a host', { ...ON, host: undefined }, 'host'],
  ['a secret variable', { ...ON, secretEnv: undefined }, 'secretEnv'],
  ['codes for invite mode', { ...ON, mode: 'invite' }, 'inviteCodesEnv'],
])('when on, it needs %s', (_what, signup, path) => {
  const parsed = SignupConfigSchema.safeParse(signup);
  expect(parsed.success).toBe(false);
  expect(parsed.error?.issues.map((one) => one.path.join('.'))).toContain(path);
});

test('the secrets are named by variable, never given', () => {
  expect(SignupConfigSchema.safeParse({ ...ON, secretEnv: 'a long secret value with spaces' }).success).toBe(
    false,
  );
  expect(
    SignupConfigSchema.safeParse({ ...ON, mode: 'invite', inviteCodesEnv: 'code one, code two' }).success,
  ).toBe(false);
  expect(SignupConfigSchema.safeParse({ ...ON, mode: 'invite', inviteCodesEnv: 'RF_INVITES' }).success).toBe(
    true,
  );
});

test('an unknown setting is refused', () => {
  expect(SignupConfigSchema.safeParse({ ...ON, surprise: true }).success).toBe(false);
});

test('a template may not decide who signs in or who admins', () => {
  for (const key of ['identity', 'admins', 'store', 'members']) {
    const parsed = SignupConfigSchema.safeParse({ ...ON, template: { [key]: {} } });
    expect(parsed.success, key).toBe(false);
  }
  expect(
    SignupConfigSchema.safeParse({ ...ON, template: { board: { releasedWithinDays: 7 } } }).success,
  ).toBe(true);
});

test('in a platform file, sign-up needs the platform sign-in and the store', () => {
  const noPlatform = PlatformConfigSchema.safeParse({
    store: { path: '/data/platform.db', keyEnv: 'PLATFORM_KEY' },
    signup: ON,
  });
  expect(noPlatform.success).toBe(false);
  expect(noPlatform.error?.issues.map((one) => one.message).join()).toMatch(/needs "platform"/);
  const noStore = PlatformConfigSchema.safeParse({
    tenants: [{ id: 'acme', hosts: ['acme.rf.example'], config: 'acme.yaml' }],
    platform: { adminHost: 'admin.rf.example', admins: ['pat@platform.example'], identity },
    signup: ON,
  });
  expect(noStore.success).toBe(false);
});

test('the sign-up host is not the admin host, and no listed tenant answers to it', () => {
  const same = PlatformConfigSchema.safeParse(platformFile({ ...ON, host: 'admin.rf.example' }));
  expect(same.success).toBe(false);
  expect(same.error?.issues.map((one) => one.message).join()).toMatch(/platform admin host/);
  const taken = PlatformConfigSchema.safeParse(
    platformFile(ON, { tenants: [{ id: 'acme', hosts: ['join.rf.example'], config: 'acme.yaml' }] }),
  );
  expect(taken.success).toBe(false);
});

test('a template that could never make a tenant stops start-up, and one that names a variable does too', () => {
  const bad = PlatformConfigSchema.safeParse(platformFile({ ...ON, template: { modules: { plan: 'yes' } } }));
  expect(bad.success).toBe(false);
  const machine = PlatformConfigSchema.safeParse(
    platformFile({ ...ON, template: { handoff: { enabled: true } } }),
  );
  expect(machine.success).toBe(false);
  const env = PlatformConfigSchema.safeParse(
    platformFile({ ...ON, template: { notifier: { kind: 'webhook', urlEnv: 'SHARED_HOOK' } } }),
  );
  expect(env.success).toBe(false);
  expect(env.error?.issues.map((one) => one.message).join()).toMatch(/environment variables/);
  expect(PlatformConfigSchema.safeParse(platformFile(ON)).success).toBe(true);
});

test("the reserved words are the built-in ones, the operator's, and the platform hosts under the base domain", () => {
  const on = enabledSignup(SignupConfigSchema.parse({ ...ON, reservedSlugs: ['billing-team'] }));
  if (!on) throw new Error('not on');
  const reserved = reservedSlugsOf(on, [
    'admin.rf.example',
    'join.rf.example',
    'elsewhere.example',
    'a.b.rf.example',
  ]);
  for (const word of [
    'www',
    'admin',
    'api',
    'app',
    'default',
    'platform',
    'signup',
    'billing-team',
    'join',
  ]) {
    expect(reserved.has(word), word).toBe(true);
  }
  expect(reserved.has('elsewhere')).toBe(false);
  expect(reserved.has('a')).toBe(false);
  // Every built-in word is itself a well-formed address, so reserving it means something.
  for (const word of BUILT_IN_RESERVED_SLUGS) expect(slugProblem(word), word).toBeNull();
});

test('a tenant is served at <slug>.<base domain>', () => {
  expect(hostOfSlug('acme', 'rf.example')).toBe('acme.rf.example');
});

test('pendingTtlDays defaults to 14 and is a whole number of days from 1 to 365', () => {
  expect(SignupConfigSchema.parse({}).pendingTtlDays).toBe(14);
  expect(SignupConfigSchema.parse({ pendingTtlDays: 30 }).pendingTtlDays).toBe(30);
  for (const bad of [0, -1, 1.5, 366, '7']) {
    expect(SignupConfigSchema.safeParse({ pendingTtlDays: bad }).success, String(bad)).toBe(false);
  }
});

test('quota normalisation defaults to plus-addressing on and dots ignored at the two Gmail domains only', () => {
  const rules = SignupConfigSchema.parse({}).quotaNormalisation;
  expect(rules).toEqual({ plusAddressing: true, ignoreDotsAt: ['gmail.com', 'googlemail.com'] });
  expect(SignupConfigSchema.parse({ quotaNormalisation: {} }).quotaNormalisation).toEqual(rules);
  expect(SignupConfigSchema.safeParse({ quotaNormalisation: { dots: true } }).success).toBe(false);
  expect(
    SignupConfigSchema.safeParse({ quotaNormalisation: { ignoreDotsAt: ['not a domain'] } }).success,
  ).toBe(false);
});

test('quotaKey: case, +tag, and dots at the listed domains', () => {
  const rules = SignupConfigSchema.parse({}).quotaNormalisation;
  expect(quotaKey('Ada@Acme.Example', rules)).toBe('ada@acme.example');
  expect(quotaKey('ada+one@acme.example', rules)).toBe('ada@acme.example');
  expect(quotaKey('ada+one+two@acme.example', rules)).toBe('ada@acme.example');
  // Dots matter at other providers.
  expect(quotaKey('a.da@acme.example', rules)).toBe('a.da@acme.example');
  expect(quotaKey('A.d.a+x@Gmail.com', rules)).toBe('ada@gmail.com');
  expect(quotaKey('a.da@googlemail.com', rules)).toBe('ada@gmail.com');
  // Only a leading "+" is not a tag (the local part would be empty), and what has no "@" is left alone.
  expect(quotaKey('+tag@acme.example', rules)).toBe('+tag@acme.example');
  expect(quotaKey('nobody', rules)).toBe('nobody');
  expect(quotaKey('x@acme.example', { plusAddressing: false, ignoreDotsAt: [] })).toBe('x@acme.example');
  expect(quotaKey('a.b+c@gmail.com', { plusAddressing: false, ignoreDotsAt: [] })).toBe('a.b+c@gmail.com');
  expect(quotaKey('a.b+c@gmail.com', { plusAddressing: false, ignoreDotsAt: ['gmail.com'] })).toBe(
    'ab+c@gmail.com',
  );
});
