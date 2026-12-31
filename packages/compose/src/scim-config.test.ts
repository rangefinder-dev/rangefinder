import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { roleOf } from './admins.js';
import { loadConfig, RangefinderConfigSchema } from './config.js';
import { parseTenantLimits } from './limits.js';
import { DEFAULT_SCIM_PEOPLE, scimGroupRoleWord, scimOf, scimRoleOf } from './scim-config.js';

const base = loadConfig(fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url)));
const proxy = {
  kind: 'trusted-proxy',
  header: 'x-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rf',
  claims: { groups: 'groups' },
};
const make = (extra: Record<string, unknown> = {}) =>
  RangefinderConfigSchema.parse({ ...base, demo: false, identity: proxy, ...extra });

test('SCIM is off by default and the section has sensible defaults', () => {
  expect(scimOf(make())).toEqual({ enabled: false, memberGroups: [], viewerGroups: [] });
  expect(DEFAULT_SCIM_PEOPLE).toBe(5000);
  expect(() => RangefinderConfigSchema.parse({ ...make(), scim: { enabled: true, unknown: 1 } })).toThrow();
  expect(() => RangefinderConfigSchema.parse({ ...make(), scim: { maxPeople: 0 } })).toThrow();
});

test('a group gives a role only where a list names it, the highest wins and admin is never given', () => {
  const config = make({
    scim: { enabled: true, memberGroups: ['builders'], viewerGroups: ['readers'] },
    roles: { memberGroups: ['file-members'], viewerGroups: ['file-readers'], adminGroups: ['owners'] },
  });
  expect(scimRoleOf(config, null)).toBeNull();
  expect(scimRoleOf(config, [])).toBeNull();
  expect(scimRoleOf(config, ['nobody-maps-this'])).toBeNull();
  expect(scimRoleOf(config, ['readers'])).toBe('viewer');
  expect(scimRoleOf(config, ['file-readers'])).toBe('viewer');
  expect(scimRoleOf(config, ['builders'])).toBe('member');
  expect(scimRoleOf(config, ['file-members'])).toBe('member');
  expect(scimRoleOf(config, ['readers', 'builders'])).toBe('member');
  // The file's admin group is never read: SCIM cannot make an admin.
  expect(scimRoleOf(config, ['owners'])).toBeNull();
  // Names are compared exactly.
  expect(scimRoleOf(config, ['Builders'])).toBeNull();
  expect(scimGroupRoleWord(config, 'builders')).toBe('member');
  expect(scimGroupRoleWord(config, 'x')).toBe('none');
});

test('the role SCIM gives takes the place of the default and never beats a list, and is never admin', () => {
  const config = make({
    admins: ['ann@example.com'],
    roles: { defaultRole: 'viewer', viewers: ['vic@example.com'] },
  });
  const person = (email: string, scimRole?: 'member' | 'viewer') => ({
    email,
    emailVerified: true,
    ...(scimRole ? { scimRole } : {}),
  });
  expect(roleOf(config, person('zed@example.com'))).toBe('viewer');
  expect(roleOf(config, person('zed@example.com', 'member'))).toBe('member');
  // A list the file holds comes first.
  expect(roleOf(config, person('vic@example.com', 'member'))).toBe('viewer');
  expect(roleOf(config, person('ann@example.com', 'viewer'))).toBe('admin');
  // Without roles the default is member, and SCIM can hold one back.
  expect(roleOf(make(), person('zed@example.com', 'viewer'))).toBe('viewer');
  expect(roleOf(make(), person('zed@example.com'))).toBe('member');
});

test('a platform admin may set the most people SCIM may keep active, and nothing else is trusted from the store', () => {
  expect(parseTenantLimits('{"scimPeople": 40, "apiTokens": 3}')).toEqual({ scimPeople: 40, apiTokens: 3 });
  expect(parseTenantLimits('{"scimPeople": 0}')).toEqual({});
  expect(parseTenantLimits('{"scimPeople": "many"}')).toEqual({});
});
