import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { AUDIT_ACTION_NAMES } from './audit-log.js';
import { ScimStoreError, type ScimUserState } from './scim.js';
import { newKey, readKey } from './seal.js';
import { openMemoryStore, openStore } from './sqlite-store.js';
import { UNDO_AUDIT_LOG_SQL } from './test-support/undo-audit-log.js';

const ada = { name: 'Ada', email: 'ada@example.com' };
const by = { tokenId: 'abcdef123456', label: 'idp' };
const open = () => openMemoryStore({ key: readKey(newKey(), 'K'), schemas: new Map() });
const person = (userName: string, extra: Partial<ScimUserState> = {}): ScimUserState => ({
  userName,
  externalId: null,
  displayName: null,
  givenName: null,
  familyName: null,
  active: true,
  ...extra,
});
const actions = (store: ReturnType<typeof open>) =>
  store.audit
    .page({ limit: 100 })
    .rows.map((row) => row.action)
    .reverse();

test('the catalog has the six SCIM acts', () => {
  for (const action of [
    'scim.user-provisioned',
    'scim.user-deactivated',
    'scim.user-reactivated',
    'scim.group-mapped',
    'scim.token-created',
    'scim.token-revoked',
  ]) {
    expect(AUDIT_ACTION_NAMES, action).toContain(action);
  }
});

test('a person is made by address, with no password anywhere, and the log chain still verifies', () => {
  const store = open();
  const made = store.scim.createUser(person('Ann@Example.com', { externalId: 'ext-1' }), by, 10);
  expect(made).toMatchObject({ userName: 'ann@example.com', externalId: 'ext-1', active: true });
  expect(made.id).toMatch(/^[0-9a-f]{24}$/);
  expect(Object.keys(made).join(' ')).not.toMatch(/pass/i);
  expect(store.scim.listUsers({ userName: 'ANN@example.com', startIndex: 1, count: 10 }).total).toBe(1);
  expect(store.scim.getUser(made.id)?.userName).toBe('ann@example.com');
  expect(store.audit.page({ limit: 5 }).rows[0]).toMatchObject({
    action: 'scim.user-provisioned',
    target: 'ann@example.com',
    detail: { token: 'abcdef123456', active: true },
  });
  expect(store.audit.verify().ok).toBe(true);
  store.close();
});

test('the same address cannot be made twice, and the most people active at once is held', () => {
  const store = open();
  store.scim.createUser(person('a@example.com'), by, 2);
  expect(() => store.scim.createUser(person('A@example.com'), by, 2)).toThrow(ScimStoreError);
  store.scim.createUser(person('b@example.com'), by, 2);
  expect(() => store.scim.createUser(person('c@example.com'), by, 2)).toThrow(/limit/);
  // A person sent as inactive does not take a place.
  const off = store.scim.createUser(person('c@example.com', { active: false }), by, 2);
  expect(off.active).toBe(false);
  expect(() => store.scim.updateUser(off.id, person('c@example.com'), by, 2)).toThrow(/limit/);
  store.close();
});

test('active:false uses the existing deactivation, ends sessions at once and reactivation lets them back', () => {
  const store = open();
  const made = store.scim.createUser(person('ann@example.com'), by, 10);
  const now = new Date('2027-01-01T00:00:00.000Z');
  const sid = store.sessions.start({
    sid: 'cookie-value',
    who: 'ann',
    email: 'ann@example.com',
    name: 'Ann',
    at: now.toISOString(),
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
  const limits = { absoluteMs: 0, idleMs: 0 };
  expect(store.sessions.check('cookie-value', limits, now)).toBe('ok');
  expect(sid).toBeTruthy();

  const off = store.scim.updateUser(made.id, person('ann@example.com', { active: false }), by, 10);
  expect(off.active).toBe(false);
  expect(store.access.isDeactivated('ann@example.com')).toBe(true);
  expect(store.sessions.check('cookie-value', limits, now)).toBe('revoked');
  expect(store.scim.groupNamesOf('ann@example.com')).toBeNull();

  const on = store.scim.updateUser(made.id, person('ann@example.com'), by, 10);
  expect(on.active).toBe(true);
  expect(store.access.isDeactivated('ann@example.com')).toBe(false);
  expect(actions(store)).toEqual([
    'scim.user-provisioned',
    'session.signed-in',
    'person.deactivated',
    'scim.user-deactivated',
    'person.reactivated',
    'scim.user-reactivated',
  ]);
  expect(store.audit.page({ limit: 10 }).rows.find((r) => r.action === 'person.deactivated')?.detail).toEqual(
    {
      sessionsEnded: 1,
    },
  );
  // Doing it again changes nothing and writes nothing more.
  store.scim.updateUser(made.id, person('ann@example.com'), by, 10);
  expect(actions(store)).toHaveLength(6);
  expect(store.audit.verify().ok).toBe(true);
  store.close();
});

test('a person sent as inactive is refused from the start, and the address cannot change', () => {
  const store = open();
  const off = store.scim.createUser(person('ann@example.com', { active: false }), by, 10);
  expect(store.access.isDeactivated('ann@example.com')).toBe(true);
  expect(() => store.scim.updateUser(off.id, person('other@example.com'), by, 10)).toThrow(/immutable/);
  expect(() => store.scim.updateUser('0'.repeat(24), person('ann@example.com'), by, 10)).toThrow(/not-found/);
  store.close();
});

test('an admin who deactivated someone is not undone by an unchanged SCIM update', () => {
  const store = open();
  const made = store.scim.createUser(person('ann@example.com'), by, 10);
  store.access.deactivate('ann@example.com', ada, new Date());
  store.scim.updateUser(made.id, person('ann@example.com', { displayName: 'Ann' }), by, 10);
  expect(store.access.isDeactivated('ann@example.com')).toBe(true);
  store.close();
});

test('groups hold people; names of the groups of an active person are what a role is worked out from', () => {
  const store = open();
  const ann = store.scim.createUser(person('ann@example.com'), by, 10);
  const bob = store.scim.createUser(person('bob@example.com'), by, 10);
  const group = store.scim.createGroup(
    { displayName: 'builders', externalId: 'g1', memberIds: [ann.id, ann.id] },
    by,
    'member',
  );
  expect(group.members.map((m) => m.userName)).toEqual(['ann@example.com']);
  expect(store.scim.groupNamesOf('ann@example.com')).toEqual(['builders']);
  expect(store.scim.groupNamesOf('bob@example.com')).toEqual([]);
  expect(store.scim.groupNamesOf('nobody@example.com')).toBeNull();
  expect(store.scim.getUser(ann.id)?.groups).toEqual([{ id: group.id, displayName: 'builders' }]);
  const more = store.scim.updateGroup(
    group.id,
    { displayName: 'builders', externalId: 'g1', memberIds: [ann.id, bob.id] },
    by,
    'member',
  );
  expect(more.members).toHaveLength(2);
  expect(() =>
    store.scim.createGroup({ displayName: 'builders', externalId: null, memberIds: [] }, by, 'none'),
  ).toThrow(/uniqueness/);
  expect(() =>
    store.scim.updateGroup(
      group.id,
      { displayName: 'builders', externalId: null, memberIds: ['f'.repeat(24)] },
      by,
      'none',
    ),
  ).toThrow(/unknown-member/);
  // Removing the group removes who is in it and never a person.
  expect(store.scim.deleteGroup(group.id, by, 'none')).toBe(true);
  expect(store.scim.deleteGroup(group.id, by, 'none')).toBe(false);
  expect(store.scim.getUser(ann.id)).not.toBeNull();
  expect(store.scim.groupNamesOf('ann@example.com')).toEqual([]);
  const mapped = store.audit.page({ limit: 20 }).rows.filter((r) => r.action === 'scim.group-mapped');
  expect(mapped.map((r) => r.detail)).toEqual([
    { token: 'abcdef123456', role: 'none', members: 0 },
    { token: 'abcdef123456', role: 'member', members: 2 },
    { token: 'abcdef123456', role: 'member', members: 1 },
  ]);
  expect(store.audit.verify().ok).toBe(true);
  store.close();
});

test('the summary counts people and groups and says when the provider last changed anything', () => {
  const store = open();
  expect(store.scim.summary()).toEqual({ people: 0, active: 0, groups: 0, lastProvisionedAt: null });
  const ann = store.scim.createUser(person('ann@example.com'), by, 10);
  store.scim.createUser(person('bob@example.com', { active: false }), by, 10);
  store.scim.createGroup({ displayName: 'g', externalId: null, memberIds: [ann.id] }, by, 'none');
  const summary = store.scim.summary();
  expect(summary).toMatchObject({ people: 2, active: 1, groups: 1 });
  expect(summary.lastProvisionedAt).toMatch(/^20\d\d-/);
  store.close();
});

test('a SCIM token is written to the history as its own act, and never holds its secret', () => {
  const store = open();
  const hash = 'a'.repeat(64);
  store.tokens.create(
    {
      id: 'abcdef123456',
      kind: 'scim',
      label: 'idp',
      scopes: ['scim:provision'],
      hash,
      expiresAt: '2030-01-01T00:00:00.000Z',
      ratePerMinute: 60,
      cidrs: [],
    },
    ada,
  );
  store.tokens.revoke('abcdef123456', ada);
  expect(actions(store)).toEqual(['scim.token-created', 'scim.token-revoked']);
  expect(JSON.stringify(store.audit.page({ limit: 10 }))).not.toContain(hash);
  expect(store.audit.verify().ok).toBe(true);
  store.close();
});

test('a store from before SCIM is brought up to date when opened', () => {
  const path = `${process.env.TMPDIR ?? '/tmp'}/rf-scim-old-${Date.now()}-${Math.random().toString(16).slice(2)}.db`;
  const k = readKey(newKey(), 'K');
  const first = openStore({ path, key: k, schemas: new Map() });
  first.close();
  const raw = new DatabaseSync(path);
  raw.exec(`
    DROP TABLE scim_group_members;
    DROP TABLE scim_groups;
    DROP TABLE scim_users;
    DELETE FROM migrations WHERE version >= 10;
  `);
  raw.close();
  const store = openStore({ path, key: k, schemas: new Map() });
  expect(store.scim.summary().people).toBe(0);
  store.scim.createUser(person('ann@example.com'), by, 5);
  expect(store.scim.summary().people).toBe(1);
  store.close();
  expect(UNDO_AUDIT_LOG_SQL).toContain('audit_meta');
});
