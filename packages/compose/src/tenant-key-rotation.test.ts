import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openConfiguredStore } from './live.js';
import { PlatformAdmin, PlatformAdminError } from './platform-admin.js';
import { InMemoryPlatformAuditLog } from './platform-audit.js';
import { ROTATION_STEPS, type RotationStep } from './tenant-key-rotation.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

const ME = { name: 'Pat Platform', email: 'pat@platform.example' };
const identity = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const BOSS = { name: 'Bo Boss', email: 'bo@acme.example' };
const SECRETS = { JIRA_TOKEN: 'jira-token-value-1', GIT_TOKEN: 'git-token-value-2', OTHER: 'other-value-3' };

let dir: string;
let platformKey: Buffer;
let store: PlatformStore;
let audit: InMemoryPlatformAuditLog;
let registry: PlatformTenantRegistry;
let fault: ((step: RotationStep) => void) | undefined;
let admin: PlatformAdmin;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-keyrot-'));
  platformKey = readKey(newKey(), 'K');
  store = openPlatformStore({ path: join(dir, 'platform.db'), key: platformKey });
  audit = new InMemoryPlatformAuditLog();
  fault = undefined;
  registry = new PlatformTenantRegistry({ store, env: {}, reservedHosts: ['platform.rf.example'] });
  admin = new PlatformAdmin({
    store,
    registry,
    audit,
    tenantsDir: join(dir, 'tenants'),
    adminHost: 'platform.rf.example',
    platformKeyEnv: 'RF_PLATFORM_KEY',
    rotationFault: (step) => fault?.(step),
  });
});
afterEach(() => store.close());

async function makeTenant(id: string, withSecrets = true) {
  await admin.create(ME, {
    id,
    hosts: [`${id}.rf.example`],
    admins: [`boss@${id}.example`],
    identity,
    config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'memory' } },
  });
  if (withSecrets) {
    const tenant = await registry.get(id);
    if (!tenant) throw new Error('no tenant');
    const opened = openConfiguredStore(tenant.config, tenant.env);
    if (!opened) throw new Error('no store');
    opened.vault.set('JIRA_TOKEN', SECRETS.JIRA_TOKEN, BOSS, 'other');
    opened.vault.set('GIT_TOKEN', SECRETS.GIT_TOKEN, BOSS, 'git-token');
    opened.vault.set('OTHER', SECRETS.OTHER, BOSS);
    opened.people.set('person-1', 'person-tracker', 'personal-token', BOSS);
    opened.close();
  }
}

/** What the next request of the tenant would do: built from the registry as the server builds it, with the secrets read through the vault. */
async function reads(id: string) {
  const tenant = await registry.get(id);
  if (!tenant) throw new Error('no tenant');
  const opened = openConfiguredStore(tenant.config, tenant.env);
  if (!opened) throw new Error('no store');
  try {
    return {
      jira: opened.vault.reveal('JIRA_TOKEN'),
      git: opened.vault.reveal('GIT_TOKEN'),
      other: opened.vault.reveal('OTHER'),
      person: opened.people.reveal('person-1', 'person-tracker'),
    };
  } finally {
    opened.close();
  }
}
const EXPECTED = {
  jira: SECRETS.JIRA_TOKEN,
  git: SECRETS.GIT_TOKEN,
  other: SECRETS.OTHER,
  person: 'personal-token',
};
const rotate = (id: string, extra: Record<string, unknown> = {}) =>
  admin.rotateDataKey(
    ME,
    id,
    { confirm: id, ...extra },
    { quiesce: async () => ({ release: () => undefined }) },
  );

describe('changing a tenant data key', () => {
  test('seals everything again under a new key, makes it current, and the tenant opens and reads every secret', async () => {
    await makeTenant('acme');
    const before = store.dataKeyOf('acme');
    const version = store.get('acme')?.version ?? 0;
    const result = await rotate('acme');
    expect(result).toMatchObject({
      dryRun: false,
      resumed: false,
      noStoreFile: false,
      secrets: 3,
      people: 1,
      peopleDropped: 0,
      vacuumed: true,
    });
    const after = store.dataKeyOf('acme');
    expect(after?.equals(before ?? Buffer.alloc(0))).toBe(false);
    expect(store.pendingDataKeyOf('acme')).toBeNull();
    expect(store.get('acme')?.version).toBe(version + 1);
    expect(await reads('acme')).toEqual(EXPECTED);
  });

  test('is audited as tenant.key-rotated with who and counts, and the entry holds no key and no value', async () => {
    await makeTenant('acme');
    await rotate('acme');
    const entries = await audit.list({ action: 'tenant.key-rotated' });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      tenant: 'acme',
      by: ME,
      detail: { secrets: 3, people: 1, peopleDropped: 0, resumed: false, vacuumed: true },
    });
    const text = JSON.stringify(entries);
    for (const value of Object.values(SECRETS)) expect(text).not.toContain(value);
    expect(text).not.toContain(store.dataKeyOf('acme')?.toString('base64') ?? 'x');
  });

  test('the tenant is built from its new key afterwards: the registry hands out a new tenant object', async () => {
    await makeTenant('acme');
    const first = await registry.get('acme');
    await rotate('acme');
    const second = await registry.get('acme');
    expect(second).not.toBe(first);
    expect(second?.env.RANGEFINDER_TENANT_STORE_KEY).not.toBe(first?.env.RANGEFINDER_TENANT_STORE_KEY);
  });

  test('a tenant that never stored a secret (no settings file yet) gets a new key, and works afterwards', async () => {
    await makeTenant('acme', false);
    const before = store.dataKeyOf('acme');
    const result = await rotate('acme');
    expect(result).toMatchObject({ noStoreFile: true, secrets: 0, people: 0 });
    expect(store.dataKeyOf('acme')?.equals(before ?? Buffer.alloc(0))).toBe(false);
    // The file is made the first time it is opened, and under the new key.
    const tenant = await registry.get('acme');
    if (!tenant) throw new Error('no tenant');
    const opened = openConfiguredStore(tenant.config, tenant.env);
    opened?.vault.set('LATER', 'later-value', BOSS);
    expect(opened?.vault.reveal('LATER')).toBe('later-value');
    opened?.close();
  });

  test('a tenant whose file exists with no secret in it is sealed again with zero counts', async () => {
    await makeTenant('acme', false);
    const tenant = await registry.get('acme');
    if (!tenant) throw new Error('no tenant');
    openConfiguredStore(tenant.config, tenant.env)?.close();
    expect(await rotate('acme')).toMatchObject({ noStoreFile: false, secrets: 0, people: 0 });
    expect(await reads('acme').catch(() => 'unreadable')).toMatchObject({ jira: null, person: null });
  });

  test('a dry run counts and checks, writes nothing in either store, and is not audited', async () => {
    await makeTenant('acme');
    const keyBefore = store.dataKeyOf('acme');
    const versionBefore = store.get('acme')?.version;
    const pathOfStore = join(dir, 'tenants', 'acme.db');
    const fileBefore = createHash('sha256').update(readFileSync(pathOfStore)).digest('hex');
    const platformBefore = createHash('sha256')
      .update(readFileSync(join(dir, 'platform.db')))
      .digest('hex');
    const result = await rotate('acme', { dryRun: true });
    expect(result).toMatchObject({ dryRun: true, secrets: 3, people: 1, peopleDropped: 0 });
    expect(store.dataKeyOf('acme')?.equals(keyBefore ?? Buffer.alloc(0))).toBe(true);
    expect(store.get('acme')).toMatchObject({ version: versionBefore, rotationPending: false });
    expect(createHash('sha256').update(readFileSync(pathOfStore)).digest('hex')).toBe(fileBefore);
    expect(
      createHash('sha256')
        .update(readFileSync(join(dir, 'platform.db')))
        .digest('hex'),
    ).toBe(platformBefore);
    expect(await audit.list({ action: 'tenant.key-rotated' })).toHaveLength(0);
    expect(await reads('acme')).toEqual(EXPECTED);
  });

  test('every refusal says so in words, before anything is changed', async () => {
    await makeTenant('acme');
    store.insert(
      {
        id: 'plain',
        name: 'Plain',
        hosts: ['plain.rf.example'],
        config: '{}',
        passEnv: [],
        storePath: null,
        legacySessionsUntil: null,
      },
      null,
    );
    const refusal = async (promise: Promise<unknown>) => {
      try {
        await promise;
      } catch (error) {
        if (error instanceof PlatformAdminError) return error;
        throw error;
      }
      throw new Error('was not refused');
    };
    expect((await refusal(admin.rotateDataKey(ME, 'acme', { confirm: 'other' }))).code).toBe(
      'confirm_mismatch',
    );
    expect((await refusal(admin.rotateDataKey(ME, 'acme', {}))).code).toBe('invalid');
    expect((await refusal(admin.rotateDataKey(ME, 'acme', { confirm: 'acme', extra: 1 }))).code).toBe(
      'invalid',
    );
    expect((await refusal(admin.rotateDataKey(ME, 'acme', 'acme'))).code).toBe('invalid');
    expect((await refusal(admin.rotateDataKey(ME, 'nobody', { confirm: 'nobody' }))).code).toBe('not_found');
    expect((await refusal(admin.rotateDataKey(ME, 'plain', { confirm: 'plain' }))).code).toBe('invalid');
    expect(store.get('acme')?.rotationPending).toBe(false);
    await admin.remove(ME, 'acme', { confirm: 'acme' });
    expect((await refusal(admin.rotateDataKey(ME, 'acme', { confirm: 'acme' }))).code).toBe('deleted');
  });

  test('without a way to stop the tenant (a command line), an active tenant is refused and a suspended one is changed', async () => {
    await makeTenant('acme');
    await expect(admin.rotateDataKey(ME, 'acme', { confirm: 'acme' })).rejects.toThrow(/is active/);
    await admin.suspend(ME, 'acme');
    await expect(admin.rotateDataKey(ME, 'acme', { confirm: 'acme' })).resolves.toMatchObject({ secrets: 3 });
    expect(store.get('acme')?.status).toBe('suspended');
  });

  test('with a way to stop the tenant, a suspended tenant stays suspended and a waiting one stays waiting', async () => {
    await makeTenant('acme');
    await admin.suspend(ME, 'acme');
    await rotate('acme');
    expect(store.get('acme')?.status).toBe('suspended');
    store.insert(
      {
        id: 'wait',
        name: 'Wait',
        hosts: ['wait.rf.example'],
        config: '{}',
        passEnv: [],
        storePath: join(dir, 'tenants', 'wait.db'),
        legacySessionsUntil: null,
        pending: true,
        createdBy: 'w@wait.example',
      },
      Buffer.alloc(32, 4),
    );
    await rotate('wait');
    expect(store.get('wait')?.status).toBe('pending');
  });

  test('the tenant is held still for the length of the change and let go afterwards, even when it fails', async () => {
    await makeTenant('acme');
    const events: string[] = [];
    const control = {
      quiesce: async (id: string) => {
        events.push(`hold ${id}`);
        return { release: () => events.push(`release ${id}`) };
      },
    };
    fault = (step) => {
      if (step === 'after-pending') events.push('working');
    };
    await admin.rotateDataKey(ME, 'acme', { confirm: 'acme' }, control);
    expect(events).toEqual(['hold acme', 'working', 'release acme']);
    events.length = 0;
    fault = (step) => {
      if (step === 'after-pending') throw new Error('crash');
    };
    await expect(admin.rotateDataKey(ME, 'acme', { confirm: 'acme' }, control)).rejects.toThrow('crash');
    expect(events).toEqual(['hold acme', 'release acme']);
  });

  test('a tenant that cannot be held still is not changed, and the refusal says why', async () => {
    await makeTenant('acme');
    const before = store.dataKeyOf('acme');
    await expect(
      admin.rotateDataKey(
        ME,
        'acme',
        { confirm: 'acme' },
        {
          quiesce: async () => {
            const error = new Error('The tenant "acme" is still answering requests, so nothing was changed.');
            error.name = 'TenantBusyError';
            throw error;
          },
        },
      ),
    ).rejects.toThrow(/still answering requests/);
    expect(store.dataKeyOf('acme')?.equals(before ?? Buffer.alloc(0))).toBe(true);
    expect(store.get('acme')?.rotationPending).toBe(false);
    expect(await reads('acme')).toEqual(EXPECTED);
  });

  test('two at once for one tenant: the second is refused with a conflict, and the first completes', async () => {
    await makeTenant('acme');
    let letGo: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    const slow = admin.rotateDataKey(
      ME,
      'acme',
      { confirm: 'acme' },
      {
        quiesce: async () => {
          await gate;
          return { release: () => undefined };
        },
      },
    );
    const second = admin.rotateDataKey(
      ME,
      'acme',
      { confirm: 'acme' },
      {
        quiesce: async () => ({ release: () => undefined }),
      },
    );
    await expect(second).rejects.toMatchObject({ code: 'conflict' });
    letGo();
    await expect(slow).resolves.toMatchObject({ secrets: 3 });
    expect(await reads('acme')).toEqual(EXPECTED);
    // And once it is over another may be made.
    await expect(rotate('acme')).resolves.toMatchObject({ secrets: 3 });
  });

  test('two tenants at once do not hold each other up', async () => {
    await makeTenant('acme');
    await makeTenant('beta');
    await Promise.all([rotate('acme'), rotate('beta')]);
    expect(await reads('acme')).toEqual(EXPECTED);
    expect(await reads('beta')).toEqual(EXPECTED);
  });

  test('a store that does not open with the tenant key is refused before a pending key is written', async () => {
    await makeTenant('acme');
    // Another key replaces the tenant key in the platform store (a restore of the wrong backup).
    const other = Buffer.alloc(32, 9);
    store.beginDataKeyRotation('acme', other);
    store.promoteDataKey('acme');
    await expect(rotate('acme')).rejects.toThrow(/does not open with its data key/);
    expect(store.get('acme')?.rotationPending).toBe(false);
  });
});

describe('a crash at every step', () => {
  test.each(ROTATION_STEPS)(
    'a failure at "%s": the tenant still opens and reads every secret, and a re-run completes',
    async (step) => {
      await makeTenant('acme');
      const keyBefore = store.dataKeyOf('acme');
      fault = (at) => {
        if (at === step) throw new Error(`crash at ${at}`);
      };
      await expect(rotate('acme')).rejects.toThrow();
      // The server (or the next start) reads the tenant as it is now, with no help from the failed run.
      expect(await reads('acme')).toEqual(EXPECTED);
      const promoted = step === 'after-promote';
      expect(store.get('acme')?.rotationPending).toBe(!promoted && step !== 'before-pending');
      expect(store.dataKeyOf('acme')?.equals(keyBefore ?? Buffer.alloc(0))).toBe(!promoted);
      // A fresh platform store object over the same file (a restart) agrees.
      const reopened = openPlatformStore({ path: join(dir, 'platform.db'), key: platformKey });
      const fresh = new PlatformTenantRegistry({ store: reopened, env: {} });
      const tenant = await fresh.get('acme');
      if (!tenant) throw new Error('no tenant');
      const opened = openConfiguredStore(tenant.config, tenant.env);
      expect(opened?.vault.reveal('JIRA_TOKEN')).toBe(SECRETS.JIRA_TOKEN);
      expect(opened?.people.reveal('person-1', 'person-tracker')).toBe('personal-token');
      opened?.close();
      reopened.close();
      // Re-run: it completes, whatever step it stopped at.
      fault = undefined;
      const again = await rotate('acme');
      expect(again.resumed).toBe(step !== 'before-pending' && !promoted);
      expect(store.get('acme')?.rotationPending).toBe(false);
      expect(store.dataKeyOf('acme')?.equals(keyBefore ?? Buffer.alloc(0))).toBe(false);
      expect(await reads('acme')).toEqual(EXPECTED);
      // And it is the same new key all the way: nothing is left under the old one.
      expect(store.pendingDataKeyOf('acme')).toBeNull();
    },
  );

  test('a crash after the store was sealed and before the key was made current: the tenant opens with the pending key, and the re-run only makes it current', async () => {
    await makeTenant('acme');
    fault = (at) => {
      if (at === 'after-reseal') throw new Error('crash');
    };
    await expect(rotate('acme')).rejects.toThrow();
    const pending = store.pendingDataKeyOf('acme');
    const tenant = await registry.get('acme');
    expect(tenant?.env.RANGEFINDER_TENANT_STORE_KEY).toBe(pending?.toString('base64'));
    fault = undefined;
    const again = await rotate('acme');
    expect(again).toMatchObject({ alreadySealed: true, resumed: true });
    expect(store.dataKeyOf('acme')?.equals(pending ?? Buffer.alloc(0))).toBe(true);
  });

  test('a failure leaves no stale tenant in the registry: the next use reads the key from what is on disk', async () => {
    await makeTenant('acme');
    const first = await registry.get('acme');
    fault = (at) => {
      if (at === 'after-reseal') throw new Error('crash');
    };
    await expect(rotate('acme')).rejects.toThrow();
    const second = await registry.get('acme');
    expect(second).not.toBe(first);
    expect(second?.env.RANGEFINDER_TENANT_STORE_KEY).not.toBe(first?.env.RANGEFINDER_TENANT_STORE_KEY);
  });

  test('three failures in a row at different steps, then a clean run: the tenant reads at every point', async () => {
    await makeTenant('acme');
    for (const step of ['after-pending', 'after-reseal-commit', 'after-reseal'] as const) {
      fault = (at) => {
        if (at === step) throw new Error('crash');
      };
      await expect(rotate('acme')).rejects.toThrow();
      expect(await reads('acme')).toEqual(EXPECTED);
    }
    fault = undefined;
    await rotate('acme');
    expect(await reads('acme')).toEqual(EXPECTED);
  });

  test('every step is one a test crashes at: the list in the code is the list here', () => {
    expect([...ROTATION_STEPS]).toEqual([
      'before-pending',
      'after-pending',
      'before-reseal-commit',
      'after-reseal-commit',
      'after-reseal',
      'after-promote',
    ]);
  });
});

describe('what a rotation never says', () => {
  test('no refusal, result or audit entry holds a key or a secret value', async () => {
    await makeTenant('acme');
    const current = store.dataKeyOf('acme')?.toString('base64') ?? '';
    const said: string[] = [];
    for (const step of ROTATION_STEPS) {
      fault = (at) => {
        if (at === step) throw new Error('crash');
      };
      await rotate('acme').catch((error: Error) => said.push(error.message));
      fault = undefined;
    }
    said.push(JSON.stringify(await rotate('acme')));
    said.push(JSON.stringify(await audit.list({})));
    const all = said.join('\n');
    expect(all).not.toContain(current);
    for (const value of Object.values(SECRETS)) expect(all).not.toContain(value);
  });
});
