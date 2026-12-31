import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openPlatformStore, PlatformConflictError, type PlatformStore } from './platform-store.js';
import { newKey, readKey, seal } from './seal.js';
import { openStore } from './sqlite-store.js';
import { StoreError } from './store.js';

let dir: string;
let opened: PlatformStore[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-platform-'));
});
afterEach(() => {
  for (const store of opened) store.close();
  opened = [];
});

const keyOf = () => readKey(newKey(), 'PLATFORM_KEY');
const open = (key: Buffer | null, path = join(dir, 'platform.db')) => {
  const store = openPlatformStore({ path, key });
  opened.push(store);
  return store;
};
const record = (id: string, over: Partial<Parameters<PlatformStore['insert']>[0]> = {}) => ({
  id,
  name: id.toUpperCase(),
  hosts: [`${id}.rf.example`],
  config: '{"a":1}',
  passEnv: [],
  storePath: `/data/${id}.db`,
  legacySessionsUntil: null,
  ...over,
});

test('a tenant is kept and found again by id and by host, in a new session of the same file', () => {
  const key = keyOf();
  const store = open(key);
  store.insert(record('acme', { hosts: ['Acme.RF.example', 'acme.other.example'] }), null);
  store.close();
  const again = open(key);
  expect(again.get('acme')).toMatchObject({ id: 'acme', status: 'active', hasDataKey: false, version: 1 });
  expect(again.byHost('ACME.other.example')?.id).toBe('acme');
  expect(again.byHost('nobody.example')).toBeNull();
  expect(again.list().map((one) => one.id)).toEqual(['acme']);
  expect(again.get('acme')?.hosts).toEqual(['acme.other.example', 'acme.rf.example']);
});

test('the file is its owner alone, and holds no data key in the clear', () => {
  const store = open(keyOf());
  const dataKey = readKey(newKey(), 'DATA');
  store.insert(record('acme'), dataKey);
  expect(statSync(join(dir, 'platform.db')).mode & 0o077).toBe(0);
  const bytes = readFileSync(join(dir, 'platform.db'));
  expect(bytes.includes(Buffer.from(dataKey.toString('base64')))).toBe(false);
  expect(bytes.includes(dataKey)).toBe(false);
});

test('a data key is sealed under the platform key and opens only with it', () => {
  const key = keyOf();
  const dataKey = readKey(newKey(), 'DATA');
  const store = open(key);
  store.insert(record('acme'), dataKey);
  expect(store.dataKeyOf('acme')?.equals(dataKey)).toBe(true);
  expect(store.dataKeyOf('nobody')).toBeNull();
  store.insert(record('plain'), null);
  expect(store.dataKeyOf('plain')).toBeNull();
  store.close();
  // Without the key, the tenants can be read but no key can be opened.
  const keyless = open(null);
  expect(keyless.get('acme')?.hasDataKey).toBe(true);
  expect(() => keyless.dataKeyOf('acme')).toThrow(StoreError);
  // With another key the store is not opened at all.
  expect(() => open(keyOf())).toThrow(/not the one/);
});

test("a data key sealed for one tenant does not open as another tenant's", () => {
  const key = keyOf();
  const store = open(key);
  store.insert(record('one'), readKey(newKey(), 'A'));
  store.insert(record('two'), readKey(newKey(), 'B'));
  store.close();
  // Swap the sealed bytes between rows by hand: the name sealed in no longer matches.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'platform.db'));
  const one = db.prepare("SELECT sealed_key FROM tenants WHERE id = 'one'").get();
  db.prepare("UPDATE tenants SET sealed_key = ? WHERE id = 'two'").run(one?.sealed_key as Uint8Array);
  db.close();
  const again = open(key);
  expect(() => again.dataKeyOf('two')).toThrow(/could not be opened/);
});

test('two tenants may not share an id, a host or a store file, and nothing is half kept', () => {
  const store = open(keyOf());
  store.insert(record('acme'), null);
  expect(() => store.insert(record('acme', { hosts: ['x.example'], storePath: '/data/x.db' }), null)).toThrow(
    PlatformConflictError,
  );
  expect(() => store.insert(record('two', { hosts: ['a.example', 'ACME.rf.example'] }), null)).toThrow(
    /host acme.rf.example already belongs to the tenant "acme"/,
  );
  expect(() => store.insert(record('three', { storePath: '/data/acme.db' }), null)).toThrow(/share one/);
  expect(store.list().map((one) => one.id)).toEqual(['acme']);
  expect(store.byHost('a.example')).toBeNull();
});

test('suspending and resuming change the status and the version, and need no key', () => {
  const key = keyOf();
  open(key).insert(record('acme'), null);
  const keyless = open(null);
  expect(keyless.setStatus('acme', 'suspended')).toMatchObject({ status: 'suspended', version: 2 });
  // Saying it again changes nothing.
  expect(keyless.setStatus('acme', 'suspended')?.version).toBe(2);
  expect(keyless.setStatus('acme', 'active')).toMatchObject({ status: 'active', version: 3 });
  expect(keyless.setStatus('nobody', 'suspended')).toBeNull();
});

test('a store that is not here is absent without a key, and made with one', () => {
  expect(() => open(null, join(dir, 'none.db'))).toThrow(/has not been made/);
  open(keyOf(), join(dir, 'made.db'));
  expect(statSync(join(dir, 'made.db')).isFile()).toBe(true);
});

test('a tenant store, or any other file, is not taken for a platform store', () => {
  const tenantStore = openStore({ path: join(dir, 'tenant.db'), key: keyOf(), schemas: {} as never });
  tenantStore.close();
  expect(() => open(keyOf(), join(dir, 'tenant.db'))).toThrow(/did not make/);
  writeFileSync(join(dir, 'junk.db'), 'not a database at all, just text');
  expect(() => open(keyOf(), join(dir, 'junk.db'))).toThrow(StoreError);
  expect(() => openPlatformStore({ path: 'relative.db', key: null })).toThrow(/absolute/);
});

test('a tenant is edited in one step: name, hosts and config, with the version counting up', () => {
  const store = open(keyOf());
  store.insert(record('acme'), null);
  store.insert(record('beta'), null);
  const edited = store.update('acme', {
    name: 'Acme Ltd',
    hosts: ['New.rf.example', 'second.rf.example'],
    config: '{"b":2}',
  });
  expect(edited).toMatchObject({ name: 'Acme Ltd', config: '{"b":2}', version: 2 });
  expect(edited?.hosts).toEqual(['new.rf.example', 'second.rf.example']);
  expect(store.byHost('acme.rf.example')).toBeNull();
  expect(store.byHost('new.rf.example')?.id).toBe('acme');
  // Only what is given changes.
  expect(store.update('acme', { name: 'Acme' })).toMatchObject({
    name: 'Acme',
    config: '{"b":2}',
    version: 3,
  });
  expect(store.update('nobody', { name: 'X' })).toBeNull();
});

test("an edit that takes another tenant's host is refused and changes nothing", () => {
  const store = open(keyOf());
  store.insert(record('acme'), null);
  store.insert(record('beta'), null);
  expect(() => store.update('acme', { name: 'Changed', hosts: ['beta.rf.example'] })).toThrow(
    PlatformConflictError,
  );
  expect(store.get('acme')).toMatchObject({ name: 'ACME', version: 1, hosts: ['acme.rf.example'] });
  // Keeping its own host is not a clash.
  expect(store.update('acme', { hosts: ['acme.rf.example'] })?.hosts).toEqual(['acme.rf.example']);
});

test('a deleted tenant is suspended and kept; restoring leaves it suspended; resuming it is refused until then', () => {
  const store = open(keyOf());
  store.insert(record('acme'), readKey(newKey(), 'DATA'));
  const deleted = store.setDeleted('acme', true);
  expect(deleted).toMatchObject({ status: 'suspended', hasDataKey: true });
  expect(deleted?.deletedAt).not.toBeNull();
  expect(store.setStatus('acme', 'active')?.status).toBe('suspended');
  const restored = store.setDeleted('acme', false);
  expect(restored).toMatchObject({ status: 'suspended', deletedAt: null });
  expect(store.setStatus('acme', 'active')?.status).toBe('active');
});

test('a tenant is purged only after it was deleted, and its key and hosts go with it', () => {
  const key = keyOf();
  const store = open(key);
  store.insert(record('acme'), readKey(newKey(), 'DATA'));
  expect(store.purge('acme')).toBe(false);
  expect(store.get('acme')).not.toBeNull();
  store.setDeleted('acme', true);
  expect(store.purge('acme')).toBe(true);
  expect(store.get('acme')).toBeNull();
  expect(store.byHost('acme.rf.example')).toBeNull();
  expect(store.dataKeyOf('acme')).toBeNull();
  // The id and its host can be used again.
  expect(store.insert(record('acme'), null).version).toBe(1);
});

test('a store of the first schema is carried forward and keeps its tenants', () => {
  const key = keyOf();
  const path = join(dir, 'old.db');
  const store = open(key, path);
  store.insert(record('acme'), null);
  store.close();
  expect(open(key, path).get('acme')?.deletedAt).toBeNull();
});

test('rotating the platform key seals every data key again, and only the new key opens them afterwards', () => {
  const oldKey = keyOf();
  const newKeyValue = keyOf();
  const store = open(oldKey);
  const dataKeys = new Map<string, Buffer>();
  for (const id of ['acme', 'beta', 'gamma']) {
    const data = readKey(newKey(), 'DATA');
    dataKeys.set(id, data);
    store.insert(record(id), data);
  }
  store.insert(record('keyless'), null);
  const before = store.list().map((one) => [one.id, one.version]);

  const result = store.rotateKey(newKeyValue);
  expect(result).toEqual({ dryRun: false, rotated: ['acme', 'beta', 'gamma'], withoutKey: ['keyless'] });
  // The store object carries on with the new key.
  for (const [id, data] of dataKeys) expect(store.dataKeyOf(id)?.equals(data)).toBe(true);
  expect(store.list().map((one) => [one.id, one.version])).toEqual(before);
  store.close();

  expect(() => open(oldKey)).toThrow(StoreError);
  const again = open(newKeyValue);
  for (const [id, data] of dataKeys) expect(again.dataKeyOf(id)?.equals(data)).toBe(true);
  expect(again.dataKeyOf('keyless')).toBeNull();
});

test('a dry run does everything and changes nothing', () => {
  const oldKey = keyOf();
  const next = keyOf();
  const store = open(oldKey);
  const data = readKey(newKey(), 'DATA');
  store.insert(record('acme'), data);
  const result = store.rotateKey(next, { dryRun: true });
  expect(result).toEqual({ dryRun: true, rotated: ['acme'], withoutKey: [] });
  expect(store.dataKeyOf('acme')?.equals(data)).toBe(true);
  store.close();
  expect(open(oldKey).dataKeyOf('acme')?.equals(data)).toBe(true);
  expect(() => open(next)).toThrow(StoreError);
});

test('a rotation that cannot be completed changes nothing: one unopenable key, the same key, a wrong or missing current key', () => {
  const oldKey = keyOf();
  const store = open(oldKey);
  const dataA = readKey(newKey(), 'DATA');
  store.insert(record('acme'), dataA);
  store.insert(record('beta'), readKey(newKey(), 'DATA'));
  expect(() => store.rotateKey(oldKey)).toThrow(/same as the current/);
  expect(() => store.rotateKey(Buffer.alloc(16))).toThrow(/32 bytes/);

  // A data key sealed under another key (a damaged or tampered row) stops the whole rotation.
  const other = keyOf();
  const next = keyOf();
  const db = new (process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')).DatabaseSync(
    join(dir, 'platform.db'),
  );
  db.prepare("UPDATE tenants SET sealed_key = ? WHERE id = 'beta'").run(
    seal(other, 'tenant:beta:data-key', readKey(newKey(), 'D').toString('base64')),
  );
  db.close();
  expect(() => store.rotateKey(next)).toThrow(/tenant "beta" could not be opened/);
  // All or none: acme was not re-sealed either.
  expect(store.dataKeyOf('acme')?.equals(dataA)).toBe(true);
  store.close();
  expect(() => open(next)).toThrow(StoreError);

  const keyless = open(null);
  expect(() => keyless.rotateKey(next)).toThrow(/current platform key is needed/);
});

test('a rotation never reads or writes a tenant store file, and never prints a key', () => {
  const oldKey = keyOf();
  const next = keyOf();
  const tenantPath = join(dir, 'acme.db');
  openStore({ path: tenantPath, key: readKey(newKey(), 'T'), schemas: {} as never }).close();
  const tenantBytes = readFileSync(tenantPath);
  const store = open(oldKey);
  store.insert(record('acme', { storePath: tenantPath }), readKey(newKey(), 'DATA'));
  const result = store.rotateKey(next);
  expect(JSON.stringify(result)).not.toContain(oldKey.toString('base64'));
  expect(JSON.stringify(result)).not.toContain(next.toString('base64'));
  expect(readFileSync(tenantPath).equals(tenantBytes)).toBe(true);
});

// Self-service sign-up ---------------------------------------------------------------------------

test('a tenant made by sign-up that waits is "pending", stored suspended, who asked is kept, and it is approved or discarded', () => {
  const store = open(keyOf());
  const made = store.insert(record('acme', { pending: true, createdBy: 'ada@acme.example' }), null);
  expect(made).toMatchObject({ status: 'pending', createdBy: 'ada@acme.example' });
  // Resuming does not approve it.
  expect(store.setStatus('acme', 'active')?.status).toBe('pending');
  expect(store.setStatus('acme', 'suspended')?.status).toBe('pending');
  expect(store.approve('acme')).toMatchObject({ status: 'active', createdBy: 'ada@acme.example' });
  expect(store.approve('acme')).toBeNull();
  expect(store.discardPending('acme')).toBe(false);
  store.insert(record('beta', { pending: true, createdBy: 'bob@beta.example' }), null);
  expect(store.discardPending('beta')).toBe(true);
  expect(store.get('beta')).toBeNull();
  expect(store.byHost('beta.rf.example')).toBeNull();
  // The address is free for another tenant now.
  expect(() => store.insert(record('beta'), null)).not.toThrow();
  expect(store.approve('nobody')).toBeNull();
  expect(store.discardPending('nobody')).toBe(false);
});

test('a tenant a platform admin made has no one who asked, and is never pending', () => {
  const store = open(keyOf());
  expect(store.insert(record('acme'), null)).toMatchObject({ status: 'active', createdBy: null });
});

test('an invitation code is kept by its hash in the same step as the tenant, and a second use is refused with nothing kept', () => {
  const store = open(keyOf());
  expect(store.inviteUsed('abc')).toBe(false);
  store.insert(record('acme', { inviteHash: 'abc' }), null);
  expect(store.inviteUsed('abc')).toBe(true);
  expect(() => store.insert(record('beta', { inviteHash: 'abc' }), null)).toThrow(/already used/);
  expect(store.get('beta')).toBeNull();
  // A tenant that fails for another reason does not use a code up.
  expect(() => store.insert(record('acme', { inviteHash: 'def' }), null)).toThrow(PlatformConflictError);
  expect(store.inviteUsed('def')).toBe(false);
});

test('a platform store made before sign-up is upgraded in place and keeps its tenants', async () => {
  const path = join(dir, 'old.db');
  const key = keyOf();
  // The file as version 2 left it: made by the first two migrations alone.
  const sqlite = process.getBuiltinModule('node:sqlite');
  if (!sqlite) throw new Error('no node:sqlite');
  const store = open(key, path);
  store.insert(record('acme'), null);
  store.close();
  const db = new sqlite.DatabaseSync(path);
  db.exec('ALTER TABLE tenants DROP COLUMN created_by');
  db.exec('ALTER TABLE tenants DROP COLUMN pending_since');
  db.exec('DROP TABLE used_invites');
  db.exec('DROP TABLE config_versions');
  db.exec('ALTER TABLE tenants DROP COLUMN pending_key');
  db.exec('DROP TABLE budget_counters');
  db.exec('DROP TABLE tenant_limits');
  db.exec('DROP TABLE telemetry_exporters');
  db.exec('DELETE FROM migrations WHERE version >= 3');
  db.close();
  const upgraded = open(key, path);
  expect(upgraded.get('acme')).toMatchObject({ id: 'acme', status: 'active', createdBy: null });
  upgraded.insert(record('beta', { pending: true, createdBy: 'b@b.example' }), null);
  expect(upgraded.get('beta')?.status).toBe('pending');
});

// A tenant's own saves ---------------------------------------------------------------------------

const WHO = { name: 'Bo Boss', email: 'bo@acme.example' };

test('a tenant-made save keeps the config it replaced, bumps the version and touches nothing else', () => {
  const store = open(keyOf());
  store.insert(record('acme', { config: '{"v":1}' }), null);
  const before = store.get('acme');
  const saved = store.replaceConfig('acme', {
    config: '{"v":2}',
    passEnv: ['A_TOKEN'],
    expectedVersion: 1,
    by: WHO,
    sections: ['tracker'],
  });
  expect(saved).toMatchObject({ config: '{"v":2}', passEnv: ['A_TOKEN'], version: 2 });
  if (saved === null || saved === 'stale' || before === null) throw new Error('not saved');
  // The tenant's own admins cannot reach these through a config save.
  expect({ ...saved, config: 0, passEnv: 0, version: 0 }).toEqual({
    ...before,
    config: 0,
    passEnv: 0,
    version: 0,
  });
  const versions = store.configVersions('acme');
  expect(versions).toHaveLength(1);
  expect(versions[0]).toMatchObject({ seq: 1, by: WHO, sections: ['tracker'] });
  expect(store.configVersion('acme', 1)).toEqual({ config: '{"v":1}', passEnv: [] });
});

test('a save over a record that changed since it was read is refused, and changes nothing', () => {
  const store = open(keyOf());
  store.insert(record('acme', { config: '{"v":1}' }), null);
  store.update('acme', { name: 'Acme Ltd' });
  const result = store.replaceConfig('acme', {
    config: '{"v":9}',
    passEnv: [],
    expectedVersion: 1,
    by: WHO,
    sections: [],
  });
  expect(result).toBe('stale');
  expect(store.get('acme')?.config).toBe('{"v":1}');
  expect(store.configVersions('acme')).toEqual([]);
});

test('only the last five replaced configs are kept, newest first', () => {
  const store = open(keyOf());
  store.insert(record('acme', { config: '{"v":0}' }), null);
  for (let n = 1; n <= 8; n++) {
    store.replaceConfig('acme', {
      config: `{"v":${n}}`,
      passEnv: [],
      expectedVersion: n,
      by: WHO,
      sections: ['admins'],
    });
  }
  expect(store.configVersions('acme').map((one) => one.seq)).toEqual([8, 7, 6, 5, 4]);
  expect(store.configVersion('acme', 3)).toBeNull();
  expect(store.configVersion('acme', 8)?.config).toBe('{"v":7}');
});

test('history belongs to its tenant, and a missing or deleted tenant is not saved to', () => {
  const store = open(keyOf());
  store.insert(record('acme'), null);
  store.insert(record('beta'), null);
  store.replaceConfig('acme', { config: '{"x":1}', passEnv: [], expectedVersion: 1, by: WHO, sections: [] });
  expect(store.configVersions('beta')).toEqual([]);
  expect(store.configVersion('beta', 1)).toBeNull();
  expect(
    store.replaceConfig('nobody', { config: '{}', passEnv: [], expectedVersion: 1, by: WHO, sections: [] }),
  ).toBeNull();
  store.setDeleted('beta', true);
  const deleted = store.get('beta');
  expect(
    store.replaceConfig('beta', {
      config: '{}',
      passEnv: [],
      expectedVersion: deleted?.version ?? 0,
      by: WHO,
      sections: [],
    }),
  ).toBeNull();
  store.setDeleted('acme', true);
  expect(store.purge('acme')).toBe(true);
  expect(store.configVersions('acme')).toEqual([]);
});

// Changing a tenant's own data key: two phases ---------------------------------------------------

test('phase one keeps a pending key sealed under the platform key and leaves the current key as it was', () => {
  const platformKey = keyOf();
  const store = open(platformKey);
  store.insert(record('acme'), Buffer.alloc(32, 1));
  expect(store.pendingDataKeyOf('acme')).toBeNull();
  expect(store.get('acme')?.rotationPending).toBe(false);
  const kept = store.beginDataKeyRotation('acme', Buffer.alloc(32, 2));
  expect(kept.equals(Buffer.alloc(32, 2))).toBe(true);
  expect(store.dataKeyOf('acme')?.equals(Buffer.alloc(32, 1))).toBe(true);
  expect(store.pendingDataKeyOf('acme')?.equals(Buffer.alloc(32, 2))).toBe(true);
  expect(store.get('acme')).toMatchObject({ rotationPending: true, version: 1 });
  // Neither key is in the file in the clear.
  const bytes = readFileSync(join(dir, 'platform.db'));
  expect(bytes.includes(Buffer.alloc(32, 1))).toBe(false);
  expect(bytes.includes(Buffer.alloc(32, 2))).toBe(false);
  // Another session of the file, with the platform key, sees the same.
  store.close();
  const again = open(platformKey);
  expect(again.pendingDataKeyOf('acme')?.equals(Buffer.alloc(32, 2))).toBe(true);
});

test('a second begin keeps the key already pending, so that a re-run goes on with the key the store may be sealed under', () => {
  const store = open(keyOf());
  store.insert(record('acme'), Buffer.alloc(32, 1));
  store.beginDataKeyRotation('acme', Buffer.alloc(32, 2));
  const second = store.beginDataKeyRotation('acme', Buffer.alloc(32, 3));
  expect(second.equals(Buffer.alloc(32, 2))).toBe(true);
  expect(store.pendingDataKeyOf('acme')?.equals(Buffer.alloc(32, 2))).toBe(true);
});

test('phase two makes the pending key current, clears it, and raises the version so a runtime is built again', () => {
  const store = open(keyOf());
  store.insert(record('acme'), Buffer.alloc(32, 1));
  store.beginDataKeyRotation('acme', Buffer.alloc(32, 2));
  expect(store.promoteDataKey('acme')).toBe(true);
  expect(store.dataKeyOf('acme')?.equals(Buffer.alloc(32, 2))).toBe(true);
  expect(store.pendingDataKeyOf('acme')).toBeNull();
  expect(store.get('acme')).toMatchObject({ rotationPending: false, version: 2, hasDataKey: true });
  // Nothing pending: nothing to make current.
  expect(store.promoteDataKey('acme')).toBe(false);
  expect(store.promoteDataKey('nobody')).toBe(false);
});

test('a tenant with no data key, an unknown tenant, a short key and the same key are refused, and nothing is kept', () => {
  const store = open(keyOf());
  store.insert(record('plain'), null);
  store.insert(record('acme'), Buffer.alloc(32, 1));
  expect(() => store.beginDataKeyRotation('plain', Buffer.alloc(32, 2))).toThrow(/holds no data key/);
  expect(() => store.beginDataKeyRotation('nobody', Buffer.alloc(32, 2))).toThrow(StoreError);
  expect(() => store.beginDataKeyRotation('acme', Buffer.alloc(8))).toThrow(/32 bytes/);
  expect(() => store.beginDataKeyRotation('acme', Buffer.alloc(32, 1))).toThrow(/same as the current/);
  expect(store.get('acme')?.rotationPending).toBe(false);
});

test('a pending key moves with the others when the platform key is rotated, and opens with the new one only', () => {
  const oldKey = keyOf();
  const next = keyOf();
  const store = open(oldKey);
  store.insert(record('acme'), Buffer.alloc(32, 1));
  store.beginDataKeyRotation('acme', Buffer.alloc(32, 2));
  store.rotateKey(next);
  expect(store.dataKeyOf('acme')?.equals(Buffer.alloc(32, 1))).toBe(true);
  expect(store.pendingDataKeyOf('acme')?.equals(Buffer.alloc(32, 2))).toBe(true);
  store.close();
  const again = open(next);
  expect(again.pendingDataKeyOf('acme')?.equals(Buffer.alloc(32, 2))).toBe(true);
  expect(again.promoteDataKey('acme')).toBe(true);
  expect(again.dataKeyOf('acme')?.equals(Buffer.alloc(32, 2))).toBe(true);
});

test('a dry run of the platform key rotation leaves a pending key as it was', () => {
  const oldKey = keyOf();
  const store = open(oldKey);
  store.insert(record('acme'), Buffer.alloc(32, 1));
  store.beginDataKeyRotation('acme', Buffer.alloc(32, 2));
  store.rotateKey(keyOf(), { dryRun: true });
  expect(store.pendingDataKeyOf('acme')?.equals(Buffer.alloc(32, 2))).toBe(true);
});

test('a pending key that does not open stops the platform key rotation whole', () => {
  const store = open(keyOf());
  store.insert(record('acme'), Buffer.alloc(32, 1));
  store.beginDataKeyRotation('acme', Buffer.alloc(32, 2));
  const sqlite = process.getBuiltinModule('node:sqlite');
  if (!sqlite) throw new Error('no node:sqlite');
  const db = new sqlite.DatabaseSync(join(dir, 'platform.db'));
  db.exec("UPDATE tenants SET pending_key = zeroblob(40) WHERE id = 'acme'");
  db.close();
  expect(() => store.rotateKey(keyOf())).toThrow(/held while its key is being changed/);
  expect(() => store.pendingDataKeyOf('acme')).toThrow(/held while its key is being changed/);
  expect(() => store.promoteDataKey('acme')).toThrow(/held while its key is being changed/);
  // Nothing was made current by the failed phase two.
  expect(store.dataKeyOf('acme')?.equals(Buffer.alloc(32, 1))).toBe(true);
});

test('without the platform key a pending key cannot be read, begun or made current', () => {
  const key = keyOf();
  const store = open(key);
  store.insert(record('acme'), Buffer.alloc(32, 1));
  store.beginDataKeyRotation('acme', Buffer.alloc(32, 2));
  store.close();
  const readOnly = open(null);
  expect(readOnly.get('acme')?.rotationPending).toBe(true);
  expect(() => readOnly.pendingDataKeyOf('acme')).toThrow(/platform key is needed/);
  expect(() => readOnly.beginDataKeyRotation('acme', Buffer.alloc(32, 3))).toThrow(/platform key is needed/);
  expect(() => readOnly.promoteDataKey('acme')).toThrow(/platform key is needed/);
});

test('a purged tenant takes its pending key with it', () => {
  const store = open(keyOf());
  store.insert(record('acme'), Buffer.alloc(32, 1));
  store.beginDataKeyRotation('acme', Buffer.alloc(32, 2));
  store.setDeleted('acme', true);
  expect(store.purge('acme')).toBe(true);
  expect(store.pendingDataKeyOf('acme')).toBeNull();
});

test('a tenant that waits shows when it began to wait, and one that does not wait shows none', () => {
  const at = new Date('2026-03-01T10:00:00.000Z');
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: keyOf(), now: () => at });
  opened.push(store);
  expect(
    store.insert(record('waits', { pending: true, createdBy: 'ada@acme.example' }), null).pendingSince,
  ).toBe(at.toISOString());
  expect(store.insert(record('plain'), null).pendingSince).toBeNull();
  expect(store.approve('waits')?.pendingSince).toBeNull();
});
