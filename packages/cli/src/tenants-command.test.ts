import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openPlatformStore, openStore, readKey } from '@rangefinder-dev/store';
import { beforeEach, expect, test } from 'vitest';
import { type Io, run } from './main.js';

const PLATFORM_KEY = newKey();
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rf-tenants-cli-'));
});

function io(env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value };
}

const tenantConfig = (extra = '') => `
modules: { plan: false, review: false, boardSummary: true }
tracker: { kind: memory }
identity:
  kind: trusted-proxy
  header: x-proxy-assertion
  jwksUrl: https://proxy.example/keys
  issuer: https://proxy.example
  audience: rangefinder
${extra}`;

function platformFile(extra = ''): string {
  const path = join(dir, 'platform.yaml');
  writeFileSync(path, `store: { path: ${join(dir, 'platform.db')}, keyEnv: PLATFORM_KEY }\n${extra}`);
  return path;
}
function configFile(name: string, extra = ''): string {
  const path = join(dir, name);
  writeFileSync(path, tenantConfig(extra));
  return path;
}

const env = (more: Record<string, string> = {}) => ({ PLATFORM_KEY, ...more });

test('import keeps the store and its key, list shows it, suspend and resume change its status', async () => {
  const oldKey = newKey();
  const storePath = join(dir, 'acme.db');
  openStore({ path: storePath, key: readKey(oldKey, 'K'), schemas: settingSchemas() }).close();
  const platform = platformFile();
  const cfg = configFile('acme.yaml', `store: { path: ${storePath}, keyEnv: OLD_KEY }`);

  const imported = io(env({ OLD_KEY: oldKey }));
  expect(
    await run(
      [
        'tenants',
        'import',
        cfg,
        '--platform',
        platform,
        '--id',
        'acme',
        '--host',
        'acme.rf.example',
        '--host',
        'rf.acme.example',
      ],
      imported.value,
    ),
  ).toBe(0);
  const said = imported.out.join('\n');
  expect(said).toMatch(/Imported the tenant "acme" for acme.rf.example, rf.acme.example/);
  expect(said).toMatch(/OLD_KEY is no longer needed/);
  // Names only, never a key.
  expect(said).not.toContain(oldKey);
  expect(said).not.toContain(PLATFORM_KEY);

  // Listing needs no key at all.
  const listed = io({});
  expect(await run(['tenants', 'list', '--platform', platform], listed.value)).toBe(0);
  expect(listed.out).toEqual([
    'acme  active     acme.rf.example,rf.acme.example  (platform store; own store)',
  ]);

  const suspended = io({});
  expect(await run(['tenants', 'suspend', 'acme', '--platform', platform], suspended.value)).toBe(0);
  expect(suspended.out.join('\n')).toMatch(/suspended: it answers 503/);
  const after = io({});
  await run(['tenants', 'list', '--platform', platform], after.value);
  expect(after.out[0]).toMatch(/^acme\s+suspended/);
  const resumed = io({});
  expect(await run(['tenants', 'resume', 'acme', '--platform', platform], resumed.value)).toBe(0);
  const last = io({});
  await run(['tenants', 'list', '--platform', platform], last.value);
  expect(last.out[0]).toMatch(/^acme\s+active/);
});

test('the platform file is found by RANGEFINDER_PLATFORM too', async () => {
  const platform = platformFile();
  const t = io({ RANGEFINDER_PLATFORM: platform });
  expect(await run(['tenants', 'list'], t.value)).toBe(0);
  expect(t.out).toEqual(['No tenants.']);
});

test('import says what it still reads from the platform environment, and when the earlier sign-in stops being accepted', async () => {
  const platform = platformFile();
  const cfg = join(dir, 'oidc.yaml');
  writeFileSync(
    cfg,
    `modules: { plan: false, review: false, boardSummary: true }
tracker: { kind: memory }
identity:
  kind: oidc
  issuer: https://idp.example
  clientId: c
  clientSecretEnv: CS
  sessionSecretEnv: SS
  redirectUri: https://acme.rf.example/auth/callback
`,
  );
  const t = io(env());
  expect(
    await run(
      ['tenants', 'import', cfg, '--platform', platform, '--id', 'acme', '--host', 'acme.rf.example'],
      t.value,
    ),
  ).toBe(0);
  const said = t.out.join('\n');
  expect(said).toMatch(/still reads these variables from the platform environment \(names only\): CS, SS/);
  expect(said).toMatch(/stay signed in until \d{4}-\d\d-\d\dT/);
});

test('import refuses a duplicate id, host or store file, with exit 1 and one plain line each', async () => {
  const platform = platformFile();
  const a = configFile('a.yaml', `store: { path: ${join(dir, 'a.db')}, keyEnv: A_KEY }`);
  const b = configFile('b.yaml', `store: { path: ${join(dir, 'a.db')}, keyEnv: A_KEY }`);
  const c = configFile('c.yaml');
  const key = newKey();
  const e = env({ A_KEY: key });
  const imp = async (file: string, id: string, host: string) => {
    const t = io(e);
    const code = await run(
      ['tenants', 'import', file, '--platform', platform, '--id', id, '--host', host],
      t.value,
    );
    return { code, err: t.err.join('\n') };
  };
  expect((await imp(a, 'one', 'one.example')).code).toBe(0);
  expect(await imp(c, 'one', 'two.example')).toMatchObject({
    code: 1,
    err: expect.stringMatching(/already a tenant "one"/),
  });
  expect(await imp(c, 'two', 'one.example')).toMatchObject({
    code: 1,
    err: expect.stringMatching(/host one.example already belongs/),
  });
  expect(await imp(b, 'two', 'two.example')).toMatchObject({
    code: 1,
    err: expect.stringMatching(/share one/),
  });
});

test('import needs the platform key, the id and a host, and says so; an unknown tenant is not suspended', async () => {
  const platform = platformFile();
  const cfg = configFile('a.yaml');
  const noKey = io({});
  expect(
    await run(
      ['tenants', 'import', cfg, '--platform', platform, '--id', 'a', '--host', 'a.example'],
      noKey.value,
    ),
  ).toBe(1);
  expect(noKey.err.join('\n')).toMatch(/PLATFORM_KEY is not set/);
  const noId = io(env());
  expect(
    await run(['tenants', 'import', cfg, '--platform', platform, '--host', 'a.example'], noId.value),
  ).toBe(2);
  expect(noId.err.join('\n')).toMatch(/needs --id/);
  const noHost = io(env());
  expect(await run(['tenants', 'import', cfg, '--platform', platform, '--id', 'a'], noHost.value)).toBe(2);
  const none = io(env());
  expect(await run(['tenants', 'list'], none.value)).toBe(1);
  expect(none.err.join('\n')).toMatch(/No platform config given/);
  const unknown = io({});
  await run(['tenants', 'list', '--platform', platform], unknown.value);
  const missing = io(env());
  expect(await run(['tenants', 'suspend', 'nobody', '--platform', platform], missing.value)).toBe(1);
  expect(missing.err.join('\n')).toMatch(/no tenant "nobody"/);
  expect(await run(['tenants', 'frobnicate', '--platform', platform], io().value)).toBe(2);
});

test('tenants listed in the platform file are shown, and are changed in the file, not from here', async () => {
  configFile('listed.yaml');
  const platform = platformFile(
    `tenants:\n  - { id: listed, hosts: [listed.example], config: listed.yaml }\n`,
  );
  const t = io({});
  expect(await run(['tenants', 'list', '--platform', platform], t.value)).toBe(0);
  expect(t.out).toEqual(['listed  active     listed.example  (config file; no store)']);
  const s = io(env());
  expect(await run(['tenants', 'suspend', 'listed', '--platform', platform], s.value)).toBe(1);
  expect(s.err.join('\n')).toMatch(/change it there/);
});

test('serve with a platform file and a config file is ambiguous and refused; with neither tenants nor store it is refused', async () => {
  const platform = platformFile();
  const cfg = configFile('c.yaml');
  const both = io(env());
  expect(await run(['serve', '--platform', platform, '--config', cfg], both.value)).toBe(1);
  expect(both.err.join('\n')).toMatch(/Serve one or the other/);
  const empty = join(dir, 'empty.yaml');
  writeFileSync(empty, 'server: { port: 4500 }\n');
  const none = io({});
  expect(await run(['serve', '--platform', empty], none.value)).toBe(1);
  expect(none.err.join('\n')).toMatch(/lists no tenant/);
});

test('serve with a platform file listens, and a single-tenant serve is as it was', async () => {
  const { createServer } = await import('node:net');
  const probe = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => probe.once('listening', r));
  const port = (probe.address() as { port: number }).port;
  probe.close();
  await new Promise((r) => probe.once('close', r));
  configFile('s.yaml');
  const platform = join(dir, 'serve.yaml');
  writeFileSync(
    platform,
    `server: { host: 127.0.0.1, port: ${port} }\ntenants:\n  - { id: s, hosts: [s.example], config: s.yaml }\n`,
  );
  const t = io({});
  expect(await run(['serve', '--platform', platform], t.value)).toBe(0);
  expect(t.out).toEqual([`Rangefinder is listening on http://127.0.0.1:${port}`]);
  const health = await fetch(`http://127.0.0.1:${port}/healthz`);
  expect(health.status).toBe(200);
});

const PLATFORM_SECTION = `platform:
  adminHost: platform.rf.example
  admins: [pat@platform.example]
  identity:
    kind: trusted-proxy
    header: x-platform-assertion
    jwksUrl: https://platform-proxy.example/keys
    issuer: https://platform-proxy.example
    audience: rangefinder-platform
`;

test('serve with a platform admin section answers the platform host and refuses a tenant on that host', async () => {
  const { createServer } = await import('node:net');
  const { request } = await import('node:http');
  const probe = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => probe.once('listening', r));
  const port = (probe.address() as { port: number }).port;
  probe.close();
  await new Promise((r) => probe.once('close', r));
  const asked = (host: string, path: string) =>
    new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.end();
    });
  const platform = platformFile(`server: { host: 127.0.0.1, port: ${port} }\n${PLATFORM_SECTION}`);
  const t = io(env());
  expect(await run(['serve', '--platform', platform], t.value)).toBe(0);
  expect(await asked('platform.rf.example', '/platform-api/tenants')).toBe(401);
  expect(await asked('other.rf.example', '/platform-api/tenants')).toBe(404);
  // A tenant may not be imported onto the platform host.
  const cfg = configFile('c.yaml');
  const refused = io(env());
  expect(
    await run(
      ['tenants', 'import', cfg, '--platform', platform, '--id', 'acme', '--host', 'platform.rf.example'],
      refused.value,
    ),
  ).toBe(1);
  expect(refused.err.join(' ')).toContain('platform admin host');
});

test('a platform admin section naming an OIDC sign-in without its secrets stops the server before it listens', async () => {
  const platform = platformFile(
    `${PLATFORM_SECTION.replace(
      /identity:[\s\S]*$/,
      `identity:
    kind: oidc
    issuer: https://login.example
    clientId: x
    clientSecretEnv: PLATFORM_CLIENT_SECRET
    sessionSecretEnv: PLATFORM_SESSION_SECRET
    redirectUri: https://platform.rf.example/auth/callback
`,
    )}`,
  );
  const t = io(env());
  expect(await run(['serve', '--platform', platform], t.value)).not.toBe(0);
  expect(t.err.join(' ')).toContain('PLATFORM_CLIENT_SECRET');
  expect(t.err.join(' ')).not.toContain(PLATFORM_KEY);
});

async function importWithStore(platform: string, id: string, tenantKey: string, e: Record<string, string>) {
  const storePath = join(dir, `${id}.db`);
  openStore({ path: storePath, key: readKey(tenantKey, 'K'), schemas: settingSchemas() }).close();
  const cfg = configFile(`${id}.yaml`, `store: { path: ${storePath}, keyEnv: ${id.toUpperCase()}_KEY }`);
  const t = io({ ...e, [`${id.toUpperCase()}_KEY`]: tenantKey });
  expect(
    await run(
      ['tenants', 'import', cfg, '--platform', platform, '--id', id, '--host', `${id}.example`],
      t.value,
    ),
  ).toBe(0);
  return storePath;
}

test('rotate-key: a dry run changes nothing, the real run moves every tenant to the new key and checks it', async () => {
  const platform = platformFile();
  const tenantKey = newKey();
  const acmeStore = await importWithStore(platform, 'acme', tenantKey, env());
  await importWithStore(platform, 'beta', newKey(), env());
  const next = newKey();
  const both = env({ PLATFORM_KEY_NEXT: next });

  const dry = io(both);
  expect(
    await run(
      ['tenants', 'rotate-key', '--platform', platform, '--new-key-env', 'PLATFORM_KEY_NEXT', '--dry-run'],
      dry.value,
    ),
  ).toBe(0);
  expect(dry.out.join('\n')).toMatch(/Dry run: 2 tenant data keys would be sealed again/);
  // Still the old key that opens the store.
  const listed = io(env());
  expect(await run(['tenants', 'list', '--platform', platform], listed.value)).toBe(0);

  const real = io(both);
  expect(
    await run(
      ['tenants', 'rotate-key', '--platform', platform, '--new-key-env', 'PLATFORM_KEY_NEXT'],
      real.value,
    ),
  ).toBe(0);
  const said = real.out.join('\n');
  expect(said).toMatch(/Sealed 2 tenant data keys again under the key in PLATFORM_KEY_NEXT/);
  expect(said).toMatch(/PLATFORM_KEY no longer opens the platform store/);
  expect(said).toMatch(/put the new key in PLATFORM_KEY, remove PLATFORM_KEY_NEXT/);
  expect(said + real.err.join('\n')).not.toContain(PLATFORM_KEY);
  expect(said + real.err.join('\n')).not.toContain(next);

  // The old platform key no longer opens it; the new one does, and the tenant's own store opens with its data key.
  const oldNow = io(env({ PLATFORM_KEY_NEXT: next }));
  expect(
    await run(
      ['tenants', 'rotate-key', '--platform', platform, '--new-key-env', 'PLATFORM_KEY_NEXT'],
      oldNow.value,
    ),
  ).toBe(1);
  expect(oldNow.err.join('\n')).toMatch(/not the one this platform store was made with/);
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(next, 'N') });
  const dataKey = store.dataKeyOf('acme');
  store.close();
  expect(dataKey?.equals(readKey(tenantKey, 'K'))).toBe(true);
  if (!dataKey) throw new Error('no key');
  openStore({ path: acmeStore, key: dataKey, schemas: settingSchemas() }).close();
});

test('rotate-key asks for what it needs and refuses what cannot work, without changing anything', async () => {
  const platform = platformFile();
  await importWithStore(platform, 'acme', newKey(), env());
  const next = newKey();
  const go = async (args: string[], e: Record<string, string | undefined>) => {
    const t = io(e);
    const code = await run(['tenants', 'rotate-key', '--platform', platform, ...args], t.value);
    return { code, err: t.err.join('\n') };
  };
  expect(await go([], env())).toMatchObject({ code: 2, err: expect.stringMatching(/needs --new-key-env/) });
  expect(await go(['--new-key-env', 'PLATFORM_KEY'], env())).toMatchObject({
    code: 2,
    err: expect.stringMatching(/different variables/),
  });
  expect(await go(['--new-key-env', 'NEXT'], env())).toMatchObject({
    code: 1,
    err: expect.stringMatching(/NEXT is not set/),
  });
  expect(await go(['--new-key-env', 'NEXT'], env({ NEXT: 'not a key' }))).toMatchObject({
    code: 1,
    err: expect.stringMatching(/NEXT does not hold a key/),
  });
  expect(await go(['--new-key-env', 'NEXT'], env({ NEXT: PLATFORM_KEY }))).toMatchObject({
    code: 1,
    err: expect.stringMatching(/same key/),
  });
  // The old key may be named by any variable, not only the one the file names.
  const named = io({ OLD: PLATFORM_KEY, NEXT: next });
  expect(
    await run(
      ['tenants', 'rotate-key', '--platform', platform, '--old-key-env', 'OLD', '--new-key-env', 'NEXT'],
      named.value,
    ),
  ).toBe(0);
  // A platform file with no store has nothing to rotate.
  const bare = join(dir, 'bare.yaml');
  configFile('listed.yaml');
  writeFileSync(bare, 'tenants:\n  - { id: listed, hosts: [listed.example], config: listed.yaml }\n');
  const none = io({ NEXT: next });
  expect(await run(['tenants', 'rotate-key', '--platform', bare, '--new-key-env', 'NEXT'], none.value)).toBe(
    1,
  );
  expect(none.err.join('\n')).toMatch(/sets no store/);
});

test('rotate-key notes the rotation in the platform audit log when that log exists, and never a key', async () => {
  const platform = platformFile();
  await importWithStore(platform, 'acme', newKey(), env());
  const auditFile = join(dir, 'platform-audit.jsonl');
  const next = newKey();
  const both = env({ PLATFORM_KEY_NEXT: next, USER: 'ops' });
  const args = ['tenants', 'rotate-key', '--platform', platform, '--new-key-env', 'PLATFORM_KEY_NEXT'];

  // No log yet (no platform admin in use): nothing is made, and nothing is said of one.
  const dry = io(both);
  expect(await run([...args, '--dry-run'], dry.value)).toBe(0);
  expect(existsSync(auditFile)).toBe(false);

  // A dry run changes nothing, so it is not recorded even where the log exists.
  writeFileSync(auditFile, '');
  expect(await run([...args, '--dry-run'], io(both).value)).toBe(0);
  expect(readFileSync(auditFile, 'utf8')).toBe('');

  const real = io(both);
  expect(await run(args, real.value)).toBe(0);
  expect(real.out.join('\n')).toMatch(/platform\.key-rotated/);
  const lines = readFileSync(auditFile, 'utf8').trim().split('\n');
  expect(lines).toHaveLength(1);
  const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
  expect(entry).toMatchObject({
    action: 'platform.key-rotated',
    tenant: null,
    by: { name: 'command line (ops)' },
    detail: { tenantKeys: 1 },
  });
  expect(lines[0]).not.toContain(next);
  expect(lines[0]).not.toContain(PLATFORM_KEY);
});

test('rotate-key with no audit log leaves none behind, and one that cannot be written is said, not hidden', async () => {
  const platform = platformFile();
  await importWithStore(platform, 'acme', newKey(), env());
  const next = newKey();
  const plain = io(env({ PLATFORM_KEY_NEXT: next }));
  const args = ['tenants', 'rotate-key', '--platform', platform, '--new-key-env', 'PLATFORM_KEY_NEXT'];
  expect(await run(args, plain.value)).toBe(0);
  expect(existsSync(join(dir, 'platform-audit.jsonl'))).toBe(false);
  expect(plain.out.join('\n')).not.toMatch(/audit log/);

  // A second rotation (back to another key) where the audit path is a directory: it exists, but cannot be appended to.
  mkdirSync(join(dir, 'platform-audit.jsonl'));
  const third = newKey();
  const failed = io({ PLATFORM_KEY: next, PLATFORM_KEY_NEXT: third });
  expect(await run(args, failed.value)).toBe(0);
  expect(failed.err.join('\n')).toMatch(/audit log could not be written/);
  expect(failed.out.join('\n')).toMatch(/Sealed 1 tenant data key again/);
});

const OIDC_TENANT = `modules: { plan: false, review: false, boardSummary: true }
tracker: { kind: memory }
identity:
  kind: oidc
  issuer: https://idp.example
  clientId: c
  clientSecretEnv: TENANT_CS
  sessionSecretEnv: TENANT_SS
  redirectUri: https://acme.rf.example/auth/callback
`;

test('with a platform admin section, import passes only what platform.passableEnv lists, and says which variable is not', async () => {
  const cfg = join(dir, 'oidc.yaml');
  writeFileSync(cfg, OIDC_TENANT);
  const importAcme = (platform: string) => {
    const t = io(env());
    return run(
      ['tenants', 'import', cfg, '--platform', platform, '--id', 'acme', '--host', 'acme.rf.example'],
      t.value,
    ).then((code) => ({ code, said: [...t.out, ...t.err].join('\n') }));
  };
  // Nothing listed: nothing passes, and the first name is said.
  const none = await importAcme(platformFile(PLATFORM_SECTION));
  expect(none.code).toBe(1);
  expect(none.said).toMatch(/TENANT_CS.*not one a tenant may be passed/);
  expect(none.said).not.toContain(PLATFORM_KEY);
  // One name listed is not enough for two.
  const partly = await importAcme(platformFile(`${PLATFORM_SECTION}  passableEnv: [TENANT_CS]\n`));
  expect(partly.code).toBe(1);
  expect(partly.said).toContain('TENANT_SS');
  // A prefix covers both.
  const all = await importAcme(platformFile(`${PLATFORM_SECTION}  passableEnv: [TENANT_]\n`));
  expect(all.code).toBe(0);
  expect(all.said).toMatch(/names only\): TENANT_CS, TENANT_SS/);
});

test("import refuses the platform's own variables even where the list covers them, and with no platform section", async () => {
  const cfg = join(dir, 'own.yaml');
  writeFileSync(cfg, OIDC_TENANT.replace('TENANT_SS', 'PLATFORM_KEY'));
  const t = io(env());
  const withList = platformFile(`${PLATFORM_SECTION}  passableEnv: [TENANT_]\n`);
  expect(
    await run(
      ['tenants', 'import', cfg, '--platform', withList, '--id', 'acme', '--host', 'acme.rf.example'],
      t.value,
    ),
  ).toBe(1);
  expect(t.err.join(' ')).toMatch(/PLATFORM_KEY.*belongs to the platform/);
  // No platform section: no list, but the platform key is still the platform's.
  const bare = io(env());
  expect(
    await run(
      ['tenants', 'import', cfg, '--platform', platformFile(), '--id', 'acme', '--host', 'acme.rf.example'],
      bare.value,
    ),
  ).toBe(1);
  expect(bare.err.join(' ')).toMatch(/PLATFORM_KEY.*belongs to the platform/);
});

// Sign-up -------------------------------------------------------------------------------------------------------------

const SIGNUP_SECTION = `signup:
  enabled: true
  mode: approval
  baseDomain: rf.example
  host: join.rf.example
  secretEnv: SIGNUP_SECRET
`;
const SIGNUP_SECRET = 'a-long-random-secret-that-is-at-least-32-chars';

/** A tenant held for approval, made as the sign-up page makes one. */
async function waitingTenant(id: string, email: string, since: Date = new Date()) {
  const { FilePlatformAuditLog, PlatformAdmin, PlatformTenantRegistry } = await import(
    '@rangefinder-dev/compose'
  );
  const store = openPlatformStore({
    path: join(dir, 'platform.db'),
    key: readKey(PLATFORM_KEY, 'K'),
    now: () => since,
  });
  try {
    const admin = new PlatformAdmin({
      store,
      registry: new PlatformTenantRegistry({ store, env: {} }),
      audit: new FilePlatformAuditLog(join(dir, 'platform-audit.jsonl')),
      tenantsDir: join(dir, 'tenants'),
      adminHost: 'platform.rf.example',
      signupHost: 'join.rf.example',
      platformKeyEnv: 'PLATFORM_KEY',
    });
    await admin.createForSignup({
      id,
      name: id,
      host: `${id}.rf.example`,
      admin: email,
      config: {},
      pending: true,
    });
  } finally {
    store.close();
  }
}

test('tenants approve and reject act on a tenant that waits, are audited, and say so in plain words', async () => {
  const platform = platformFile(`${PLATFORM_SECTION}${SIGNUP_SECTION}`);
  await waitingTenant('acme', 'ada@acme.example');
  await waitingTenant('globex', 'bob@globex.example');

  const listed = io(env());
  expect(await run(['tenants', 'list', '--platform', platform], listed.value)).toBe(0);
  expect(listed.out.join('\n')).toMatch(/acme\s+pending\s+acme\.rf\.example/);

  const suspended = io(env());
  expect(await run(['tenants', 'suspend', 'acme', '--platform', platform], suspended.value)).toBe(1);
  expect(suspended.err.join(' ')).toMatch(/waits for approval/);

  const approved = io(env());
  expect(await run(['tenants', 'approve', 'acme', '--platform', platform], approved.value)).toBe(0);
  expect(approved.out.join(' ')).toMatch(/"acme" is approved/);
  const rejected = io(env());
  expect(await run(['tenants', 'reject', 'globex', '--platform', platform], rejected.value)).toBe(0);
  expect(rejected.out.join(' ')).toMatch(/"globex" is rejected and removed/);

  const after = io(env());
  await run(['tenants', 'list', '--platform', platform], after.value);
  expect(after.out.join('\n')).toMatch(/acme\s+active/);
  expect(after.out.join('\n')).not.toContain('globex');

  // Written to the platform audit log under the command line's name, with no key and no address of a tenant's admin.
  const log = readFileSync(join(dir, 'platform-audit.jsonl'), 'utf8');
  expect(log).toContain('signup.approved');
  expect(log).toContain('signup.rejected');
  expect(log).not.toContain(PLATFORM_KEY);
  expect(log).not.toContain('ada@acme.example');
});

test('approve and reject need an id, a platform file and a tenant that waits, and change nothing otherwise', async () => {
  const platform = platformFile(`${PLATFORM_SECTION}${SIGNUP_SECTION}`);
  await waitingTenant('acme', 'ada@acme.example');
  for (const sub of ['approve', 'reject']) {
    const noId = io(env());
    expect(await run(['tenants', sub, '--platform', platform], noId.value)).toBe(2);
    expect(noId.err.join(' ')).toMatch(new RegExp(`tenants ${sub} needs exactly one tenant id`));
    const noPlatform = io(env());
    expect(await run(['tenants', sub, 'acme'], noPlatform.value)).toBe(1);
    expect(noPlatform.err.join(' ')).toMatch(/No platform config given/);
    const missing = io(env());
    expect(await run(['tenants', sub, 'nobody', '--platform', platform], missing.value)).toBe(1);
    expect(missing.err.join(' ')).toMatch(/There is no tenant "nobody"/);
  }
  const noAdmin = join(dir, 'bare.yaml');
  writeFileSync(noAdmin, `store: { path: ${join(dir, 'platform.db')}, keyEnv: PLATFORM_KEY }\n`);
  const bare = io(env());
  expect(await run(['tenants', 'approve', 'acme', '--platform', noAdmin], bare.value)).toBe(1);
  expect(bare.err.join(' ')).toMatch(/no platform admin and store/);
  const once = io(env());
  expect(await run(['tenants', 'approve', 'acme', '--platform', platform], once.value)).toBe(0);
  const twice = io(env());
  expect(await run(['tenants', 'approve', 'acme', '--platform', platform], twice.value)).toBe(1);
  expect(twice.err.join(' ')).toMatch(/not waiting for approval/);
  const late = io(env());
  expect(await run(['tenants', 'reject', 'acme', '--platform', platform], late.value)).toBe(1);
});

test('serve with sign-up on needs its secret and answers the sign-up host; with it off there is no such host', async () => {
  const { createServer } = await import('node:net');
  const { request } = await import('node:http');
  const probe = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => probe.once('listening', r));
  const port = (probe.address() as { port: number }).port;
  probe.close();
  await new Promise((r) => probe.once('close', r));
  const asked = (host: string, path: string) =>
    new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.end();
    });
  const on = platformFile(`server: { host: 127.0.0.1, port: ${port} }\n${PLATFORM_SECTION}${SIGNUP_SECTION}`);
  const missing = io(env());
  expect(await run(['serve', '--platform', on], missing.value)).not.toBe(0);
  expect(missing.err.join(' ')).toContain('SIGNUP_SECRET');
  expect(missing.err.join(' ')).not.toContain(PLATFORM_KEY);
  const short = io(env({ SIGNUP_SECRET: 'too short' }));
  expect(await run(['serve', '--platform', on], short.value)).not.toBe(0);
  expect(short.err.join(' ')).toMatch(/at least 32 characters/);
  expect(short.err.join(' ')).not.toContain('too short');

  const t = io(env({ SIGNUP_SECRET }));
  expect(await run(['serve', '--platform', on], t.value)).toBe(0);
  expect(await asked('join.rf.example', '/signup-api/info')).toBe(200);
  expect(await asked('join.rf.example', '/signup-api/me')).toBe(401);
  expect(await asked('other.rf.example', '/signup-api/info')).toBe(404);
  // A tenant may not be imported onto the sign-up host, nor given its secret.
  const cfg = configFile('c.yaml');
  const refused = io(env());
  expect(
    await run(
      ['tenants', 'import', cfg, '--platform', on, '--id', 'acme', '--host', 'join.rf.example'],
      refused.value,
    ),
  ).toBe(1);
  expect(refused.err.join(' ')).toContain('platform admin host');
});

// rotate-data-key: one tenant's own data key ---------------------------------------------------

const WHO = { name: 'Bo Boss', email: 'bo@acme.example' };

async function tenantWithSecret(platform: string, id: string) {
  const tenantKey = newKey();
  const storePath = await importWithStore(platform, id, tenantKey, env());
  const store = openStore({ path: storePath, key: readKey(tenantKey, 'K'), schemas: settingSchemas() });
  store.vault.set('JIRA_TOKEN', 'jira-token-for-the-test', WHO);
  store.close();
  return { storePath, tenantKey };
}

function platformKeyStore() {
  return openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(PLATFORM_KEY, 'K') });
}

test('rotate-data-key refuses an active tenant, says to suspend it, and changes nothing', async () => {
  const platform = platformFile(PLATFORM_SECTION);
  await tenantWithSecret(platform, 'acme');
  const t = io(env());
  expect(await run(['tenants', 'rotate-data-key', 'acme', '--platform', platform], t.value)).toBe(1);
  expect(t.err.join(' ')).toMatch(/is active/);
  expect(t.err.join(' ')).toMatch(/Suspend it first/);
  const store = platformKeyStore();
  expect(store.get('acme')?.rotationPending).toBe(false);
  store.close();
});

test('rotate-data-key --dry-run counts what would be sealed again, opens every one with the current key, and changes nothing', async () => {
  const platform = platformFile(PLATFORM_SECTION);
  const { storePath, tenantKey } = await tenantWithSecret(platform, 'acme');
  const before = readFileSync(storePath);
  const platformBefore = readFileSync(join(dir, 'platform.db'));
  const t = io(env());
  // A dry run needs the tenant to be neither suspended nor stopped: it only reads.
  expect(
    await run(['tenants', 'rotate-data-key', 'acme', '--dry-run', '--platform', platform], t.value),
  ).toBe(0);
  expect(t.out.join('\n')).toMatch(/Dry run: 1 secret and 0 personal tokens would be sealed again/);
  expect(t.out.join('\n')).toMatch(/Nothing was changed/);
  expect(readFileSync(storePath).equals(before)).toBe(true);
  expect(readFileSync(join(dir, 'platform.db')).equals(platformBefore)).toBe(true);
  expect(existsSync(join(dir, 'platform-audit.jsonl'))).toBe(false);
  openStore({ path: storePath, key: readKey(tenantKey, 'K'), schemas: settingSchemas() }).close();
});

test('rotate-data-key on a suspended tenant seals its store under a new key, keeps it suspended, audits it, and prints no key', async () => {
  const platform = platformFile(PLATFORM_SECTION);
  const { storePath, tenantKey } = await tenantWithSecret(platform, 'acme');
  expect(await run(['tenants', 'suspend', 'acme', '--platform', platform], io(env()).value)).toBe(0);
  const t = io(env({ USER: 'olive' }));
  expect(await run(['tenants', 'rotate-data-key', 'acme', '--platform', platform], t.value)).toBe(0);
  const said = `${t.out.join('\n')}\n${t.err.join('\n')}`;
  expect(said).toMatch(/The data key of "acme" is changed: 1 secret and 0 personal tokens sealed again/);
  expect(said).toMatch(/rewritten/);
  expect(said).toContain('tenant.key-rotated');
  expect(said).not.toContain(tenantKey);
  expect(said).not.toContain(PLATFORM_KEY);
  expect(said).not.toContain('jira-token-for-the-test');

  const store = platformKeyStore();
  expect(store.get('acme')).toMatchObject({ status: 'suspended', rotationPending: false });
  const next = store.dataKeyOf('acme');
  expect(next?.toString('base64')).not.toBe(tenantKey);
  const opened = openStore({ path: storePath, key: next ?? null, schemas: settingSchemas() });
  expect(opened.vault.reveal('JIRA_TOKEN')).toBe('jira-token-for-the-test');
  opened.close();
  store.close();
  // The old key opens nothing now.
  expect(() =>
    openStore({ path: storePath, key: readKey(tenantKey, 'K'), schemas: settingSchemas() }),
  ).toThrow();

  const log = readFileSync(join(dir, 'platform-audit.jsonl'), 'utf8');
  expect(log).toContain('tenant.key-rotated');
  expect(log).toContain('command line (olive)');
  expect(log).not.toContain(tenantKey);
  expect(log).not.toContain('jira-token-for-the-test');
});

test('rotate-data-key goes on with a change that stopped part way, and says so', async () => {
  const platform = platformFile(PLATFORM_SECTION);
  const { storePath } = await tenantWithSecret(platform, 'acme');
  await run(['tenants', 'suspend', 'acme', '--platform', platform], io(env()).value);
  // An earlier run got as far as the pending key and the sealed store, and stopped before making it current.
  const store = platformKeyStore();
  const current = store.dataKeyOf('acme');
  const pending = store.beginDataKeyRotation('acme', Buffer.alloc(32, 7));
  const { rotateStoreKey } = await import('@rangefinder-dev/store');
  rotateStoreKey({ path: storePath, oldKey: current as Buffer, newKey: pending });
  store.close();

  const dry = io(env());
  expect(
    await run(['tenants', 'rotate-data-key', 'acme', '--dry-run', '--platform', platform], dry.value),
  ).toBe(0);
  expect(dry.out.join('\n')).toMatch(/already sealed under the new key/);
  const t = io(env());
  expect(await run(['tenants', 'rotate-data-key', 'acme', '--platform', platform], t.value)).toBe(0);
  expect(t.out.join('\n')).toMatch(/finished it/);
  const after = platformKeyStore();
  expect(after.dataKeyOf('acme')?.equals(Buffer.alloc(32, 7))).toBe(true);
  expect(after.get('acme')?.rotationPending).toBe(false);
  after.close();
});

test('rotate-data-key asks for what it needs and refuses what cannot work, without changing anything', async () => {
  const platform = platformFile(PLATFORM_SECTION);
  await tenantWithSecret(platform, 'acme');
  const none = io(env());
  expect(await run(['tenants', 'rotate-data-key', '--platform', platform], none.value)).toBe(2);
  expect(none.err.join(' ')).toMatch(/needs exactly one tenant id/);
  const many = io(env());
  expect(await run(['tenants', 'rotate-data-key', 'a', 'b', '--platform', platform], many.value)).toBe(2);
  const nobody = io(env());
  expect(await run(['tenants', 'rotate-data-key', 'nobody', '--platform', platform], nobody.value)).toBe(1);
  expect(nobody.err.join(' ')).toMatch(/There is no tenant "nobody"/);
  const noPlatformKey = io({});
  expect(await run(['tenants', 'rotate-data-key', 'acme', '--platform', platform], noPlatformKey.value)).toBe(
    1,
  );
  const withoutAdmin = platformFile();
  const noAdmin = io(env());
  expect(await run(['tenants', 'rotate-data-key', 'acme', '--platform', withoutAdmin], noAdmin.value)).toBe(
    1,
  );
  expect(noAdmin.err.join(' ')).toMatch(/sets no platform admin/);
  const store = platformKeyStore();
  expect(store.get('acme')?.rotationPending).toBe(false);
  store.close();
});

test('tenants expire removes sign-ups that waited longer than signup.pendingTtlDays and says which', async () => {
  const platform = platformFile(`${PLATFORM_SECTION}${SIGNUP_SECTION}  pendingTtlDays: 3\n`);
  await waitingTenant('acme', 'ada@acme.example', new Date(Date.now() - 4 * 86_400_000));
  await waitingTenant('globex', 'bob@globex.example', new Date(Date.now() - 1 * 86_400_000));

  const expired = io(env());
  expect(await run(['tenants', 'expire', '--platform', platform], expired.value)).toBe(0);
  expect(expired.out.join(' ')).toMatch(/1 expired sign-up removed: acme/);
  const again = io(env());
  expect(await run(['tenants', 'expire', '--platform', platform], again.value)).toBe(0);
  expect(again.out.join(' ')).toMatch(/No waiting sign-up has expired/);

  const after = io(env());
  await run(['tenants', 'list', '--platform', platform], after.value);
  expect(after.out.join('\n')).toMatch(/globex\s+pending/);
  expect(after.out.join('\n')).not.toContain('acme');
  const log = readFileSync(join(dir, 'platform-audit.jsonl'), 'utf8');
  expect(log).toContain('signup.expired');
  expect(log).not.toContain('ada@acme.example');
});

test('tenants expire takes no argument, needs a platform file, and says when sign-up is not on', async () => {
  const platform = platformFile(`${PLATFORM_SECTION}${SIGNUP_SECTION}`);
  const extra = io(env());
  expect(await run(['tenants', 'expire', 'acme', '--platform', platform], extra.value)).toBe(2);
  const none = io(env());
  expect(await run(['tenants', 'expire'], none.value)).toBe(1);
  expect(none.err.join(' ')).toMatch(/No platform config given/);
  const off = io(env());
  expect(await run(['tenants', 'expire', '--platform', platformFile(PLATFORM_SECTION)], off.value)).toBe(1);
  expect(off.err.join(' ')).toMatch(/Sign-up is not switched on/);
});

test("tenants usage lists each tenant's budgets as used of the limit, with the limits set for it, and no secret", async () => {
  const platform = platformFile(`${PLATFORM_SECTION}${SIGNUP_SECTION}`);
  await waitingTenant('acme', 'ada@acme.example');
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(PLATFORM_KEY, 'K') });
  store.setTenantLimits('acme', '{"modelCallsPerDay":7}');
  store.saveBudgetCounters('models', [{ key: 'acme', windowStart: Date.now() - 1000, used: 3 }]);
  store.close();

  const shown = io(env());
  expect(await run(['tenants', 'usage', '--platform', platform], shown.value)).toBe(0);
  const text = shown.out.join('\n');
  expect(text).toMatch(
    /acme\s+pending\s+outbound 0 of 20,000\s+models 3 of 7\s+set for this tenant: modelCallsPerDay=7/,
  );
  expect(text).toMatch(/Requests are counted only in the running server/);
  expect(text).not.toContain('ada@acme.example');

  const extra = io(env());
  expect(await run(['tenants', 'usage', 'acme', '--platform', platform], extra.value)).toBe(2);
  const none = io(env());
  expect(await run(['tenants', 'usage'], none.value)).toBe(1);
});
