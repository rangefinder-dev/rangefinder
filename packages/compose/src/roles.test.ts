import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { groupsOfInterest, roleOf } from './admins.js';
import { loadConfig, RangefinderConfigSchema } from './config.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const base = loadConfig(DEMO);
const proxy = {
  kind: 'trusted-proxy',
  header: 'x-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rf',
  claims: { groups: 'groups' },
};
const make = (extra: Record<string, unknown> = {}, identity: Record<string, unknown> = proxy) =>
  RangefinderConfigSchema.parse({ ...base, demo: false, identity, ...extra });

const ann = { email: 'Ann@Example.com', emailVerified: true };

describe('who is what', () => {
  test('with local identity the one person is an admin', () => {
    expect(
      roleOf(make({}, { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } }), ann),
    ).toBe('admin');
  });

  test('with no roles everyone is a member, and the admins list still makes admins', () => {
    const config = make({ admins: ['ann@example.com'] });
    expect(roleOf(config, ann)).toBe('admin');
    expect(roleOf(config, { email: 'bo@example.com', emailVerified: true })).toBe('member');
  });

  test('an admin address needs a verified address, as before', () => {
    const config = make({ admins: ['ann@example.com'] });
    expect(roleOf(config, { email: 'ann@example.com' })).toBe('member');
    expect(
      roleOf(make({ admins: ['ann@example.com'] }, { ...proxy, adminsNeedVerifiedEmail: false }), {
        email: 'ann@example.com',
      }),
    ).toBe('admin');
  });

  test('viewers by address, by group, and the default for the rest', () => {
    const config = make({ roles: { viewers: ['Vic@example.com'], viewerGroups: ['readers'] } });
    expect(roleOf(config, { email: 'vic@example.com', emailVerified: true })).toBe('viewer');
    expect(roleOf(config, { email: 'x@example.com', groups: ['readers'] })).toBe('viewer');
    expect(roleOf(config, { email: 'x@example.com', groups: ['others'] })).toBe('member');
  });

  test('a viewer listed by address stays a viewer when the address is not vouched for', () => {
    const config = make({ roles: { viewers: ['vic@example.com'] } });
    expect(roleOf(config, { email: 'vic@example.com' })).toBe('viewer');
  });

  test('with a viewer default only listed members and admins can change anything, and they need a vouched address', () => {
    const config = make({
      admins: ['ann@example.com'],
      roles: { defaultRole: 'viewer', members: ['mo@example.com'], memberGroups: ['builders'] },
    });
    expect(roleOf(config, { email: 'zed@example.com', emailVerified: true })).toBe('viewer');
    expect(roleOf(config, { email: 'mo@example.com', emailVerified: true })).toBe('member');
    expect(roleOf(config, { email: 'mo@example.com' })).toBe('viewer');
    expect(roleOf(config, { email: 'zed@example.com', groups: ['builders'] })).toBe('member');
    expect(roleOf(config, { email: 'ann@example.com', emailVerified: true })).toBe('admin');
  });

  test('admin groups make admins; viewer beats member when a person is both', () => {
    const config = make({ roles: { adminGroups: ['owners'], viewerGroups: ['v'], memberGroups: ['m'] } });
    expect(roleOf(config, { email: 'a@example.com', groups: ['owners'] })).toBe('admin');
    expect(roleOf(config, { email: 'a@example.com', groups: ['v', 'm'] })).toBe('viewer');
  });

  test('no address means no address-based role', () => {
    const config = make({ admins: ['ann@example.com'], roles: { defaultRole: 'viewer' } });
    expect(roleOf(config, { email: '', emailVerified: true })).toBe('viewer');
  });

  test('only the groups roles mention are of interest', () => {
    expect(
      [
        ...groupsOfInterest(
          make({ roles: { adminGroups: ['a'], viewerGroups: ['v'], memberGroups: ['m'] } }),
        ),
      ].sort(),
    ).toEqual(['a', 'm', 'v']);
    expect(groupsOfInterest(make({})).size).toBe(0);
  });
});

describe('the roles config', () => {
  test('is refused with local identity, where it would mean nothing', () => {
    expect(() =>
      make(
        { roles: { viewers: ['v@example.com'] } },
        { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      ),
    ).toThrow(/local/);
  });
  test('naming groups needs the claim that lists them', () => {
    const { claims: _claims, ...noClaim } = proxy;
    expect(() => make({ roles: { viewerGroups: ['g'] } }, noClaim)).toThrow(/roles names groups/);
    expect(make({ roles: { viewerGroups: ['g'] } }).roles?.viewerGroups).toEqual(['g']);
  });
  test('knows no other settings, and takes addresses only', () => {
    expect(() => make({ roles: { owners: [] } })).toThrow();
    expect(() => make({ roles: { viewers: ['not an address'] } })).toThrow();
    expect(() => make({ roles: { defaultRole: 'admin' } })).toThrow();
  });
});
