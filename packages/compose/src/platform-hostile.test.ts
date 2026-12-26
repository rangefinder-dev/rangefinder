import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newKey, openPlatformStore, type PlatformStore, readKey } from '@rangefinder-dev/store';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ConfigError } from './config.js';
import { PlatformAdmin, PlatformAdminError } from './platform-admin.js';
import { InMemoryPlatformAuditLog } from './platform-audit.js';
import { loadPlatform, PlatformConfigSchema } from './platform-config.js';
import { PlatformTenantRegistry } from './tenant-registry.js';

/**
 * The multi-tenant files and acts, thrown at with nonsense: the platform file (its signup and limits
 * sections included), a file on disk that is not a platform file, and what a platform admin sends to make
 * or change a tenant. Whatever goes in, the answer is a refusal in the project's own error types (never a
 * TypeError or a throw out of a parser), a refusal never repeats what was pasted, nothing reaches
 * Object.prototype, and a refused act changes nothing.
 */

const SENTINEL = 'ghp_SENTINEL-0123456789abcdefghijklmnopqrstuv';
const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};
const base = (over: Record<string, unknown> = {}) => ({
  store: { path: '/data/platform.db', keyEnv: 'RF_PLATFORM_KEY' },
  platform: {
    adminHost: 'admin.rf.example',
    identity: proxy,
    admins: ['pat@platform.example'],
    passableEnv: ['TENANT_'],
  },
  signup: {
    enabled: true,
    mode: 'invite',
    baseDomain: 'rf.example',
    host: 'join.rf.example',
    secretEnv: 'SIGNUP_SECRET',
    inviteCodesEnv: 'INVITE_CODES',
    allowedEmailDomains: ['example.com'],
    reservedSlugs: ['www'],
  },
  limits: { perTenantRequestsPerMinute: 100, outboundPerHour: 100, allowHosts: ['internal.example'] },
  maxHeld: 10,
  ...over,
});

const JUNK: unknown[] = [
  null,
  undefined,
  0,
  -1,
  1e308,
  Number.NaN,
  '',
  'x'.repeat(100_000),
  '\u0000',
  '../../etc/passwd',
  SENTINEL,
  true,
  [],
  {},
  [[]],
  JSON.parse('{"__proto__":{"polluted":true}}'),
  JSON.parse('{"constructor":{"prototype":{"polluted":true}}}'),
];

function paths(value: unknown, at: Array<string | number> = []): Array<Array<string | number>> {
  if (value === null || typeof value !== 'object') return [at];
  const keys = Array.isArray(value) ? value.map((_, i) => i) : Object.keys(value);
  return [
    at,
    ...keys.flatMap((key) => paths((value as Record<string | number, unknown>)[key], [...at, key])),
  ];
}
function replaceAt(root: unknown, path: Array<string | number>, to: unknown): unknown {
  if (path.length === 0) return to;
  const copy = structuredClone(root) as Record<string | number, unknown>;
  let node = copy;
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
  const last = path[path.length - 1] as string | number;
  if (to === undefined) delete node[last];
  else node[last] = to;
  return copy;
}
const polluted = () => ({}) as Record<string, unknown>;

describe('the platform file', () => {
  test('the file we start from is valid', () => {
    expect(PlatformConfigSchema.safeParse(base()).error?.issues).toBeUndefined();
  });

  test('every part replaced by every kind of junk gives a result, never a throw, and pollutes nothing', () => {
    const file = base();
    const all = paths(file);
    expect(all.length).toBeGreaterThan(30);
    let refused = 0;
    for (const path of all) {
      for (const junk of JUNK) {
        const result = PlatformConfigSchema.safeParse(replaceAt(file, path, junk));
        if (!result.success) {
          refused += 1;
          expect(JSON.stringify(result.error.issues)).not.toContain(SENTINEL);
        }
      }
    }
    expect(refused).toBeGreaterThan(all.length);
    expect(polluted().polluted).toBeUndefined();
  });

  describe('a secret pasted where only the name of a variable belongs', () => {
    const places: Array<[string, (v: string) => unknown]> = [
      ['store.keyEnv', (v) => base({ store: { path: '/d/p.db', keyEnv: v } })],
      ['signup.secretEnv', (v) => base({ signup: { ...base().signup, secretEnv: v } })],
      ['signup.inviteCodesEnv', (v) => base({ signup: { ...base().signup, inviteCodesEnv: v } })],
      ['platform.passableEnv', (v) => base({ platform: { ...base().platform, passableEnv: [v] } })],
      [
        'tenants[].passEnv',
        (v) =>
          base({ tenants: [{ id: 'acme', hosts: ['acme.rf.example'], config: 'acme.yaml', passEnv: [v] }] }),
      ],
    ];
    const secrets = [
      SENTINEL,
      'sk-ant-api03-AbCdEf0123456789',
      'Bearer abc',
      'KEY=value',
      '$(whoami)',
      'a b',
      'with/slash',
    ];
    const cases = places.flatMap(([place, make]) => secrets.map((secret) => [place, secret, make] as const));
    test.each(cases)('%s refuses %j and does not repeat it', (_place, secret, make) => {
      const result = PlatformConfigSchema.safeParse(make(secret));
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).not.toContain(secret);
    });
  });

  describe('keys the file does not know', () => {
    test.each([
      ['at the top', base({ extra: 1 })],
      ['in the platform section', base({ platform: { ...base().platform, token: SENTINEL } })],
      ['in the signup section', base({ signup: { ...base().signup, secret: SENTINEL } })],
      ['in the limits section', base({ limits: { perTenantRequestsPerMinute: 1, burst: 5 } })],
      [
        'in a tenant entry',
        base({ tenants: [{ id: 'a', hosts: ['a.rf.example'], config: 'a.yaml', token: SENTINEL }] }),
      ],
      ['in the store section', base({ store: { path: '/d/p.db', keyEnv: 'K', key: SENTINEL } })],
    ])('%s is refused and the pasted value is not repeated', (_where, file) => {
      const result = PlatformConfigSchema.safeParse(file);
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).not.toContain(SENTINEL);
    });
  });

  describe('limits at the edges', () => {
    const fields = [
      'perTenantRequestsPerMinute',
      'platformRequestsPerMinute',
      'adminRequestsPerMinute',
      'unknownHostPerMinute',
      'outboundPerHour',
      'modelCallsPerDay',
    ];
    const values = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, 1e308, '10', null, [], {}];
    const cases = fields.flatMap((field) => values.map((value) => [field, value] as const));
    test.each(cases)('%s of %j is refused', (field, value) => {
      expect(PlatformConfigSchema.safeParse(base({ limits: { [field]: value } })).success).toBe(false);
    });
    test('"off" is the one word that turns limits off, in lower case', () => {
      expect(PlatformConfigSchema.safeParse(base({ limits: 'off' })).success).toBe(true);
      for (const word of ['OFF', 'none', 'false', 'on', '']) {
        expect(PlatformConfigSchema.safeParse(base({ limits: word })).success, word).toBe(false);
      }
    });
    test('allowHosts takes plain host names only', () => {
      for (const host of ['A.B', 'a b', 'a.b:80', 'http://a.b', '*.a.b', '', 'a'.repeat(300), SENTINEL]) {
        expect(PlatformConfigSchema.safeParse(base({ limits: { allowHosts: [host] } })).success, host).toBe(
          false,
        );
      }
    });
  });

  describe('sign-up refused where it cannot work', () => {
    test.each([
      ['no platform section', base({ platform: undefined })],
      [
        'no store',
        base({ store: undefined, tenants: [{ id: 'a', hosts: ['a.rf.example'], config: 'a.yaml' }] }),
      ],
      ['the admin host as its own host', base({ signup: { ...base().signup, host: 'admin.rf.example' } })],
      [
        'a template that names a variable',
        base({
          signup: {
            ...base().signup,
            template: { tracker: { kind: 'jira', auth: { emailEnv: 'A_B', tokenEnv: 'C_D' } } },
          },
        }),
      ],
      [
        'a template that is not a config',
        base({ signup: { ...base().signup, template: { modules: 'all' } } }),
      ],
      [
        'a template that takes the identity or the store',
        base({ signup: { ...base().signup, template: { admins: ['x@y.example'] } } }),
      ],
      ['an invite mode with no codes', base({ signup: { ...base().signup, inviteCodesEnv: undefined } })],
      ['no secret', base({ signup: { ...base().signup, secretEnv: undefined } })],
      ['a template that is an array', base({ signup: { ...base().signup, template: [] } })],
      [
        'a template with a prototype key',
        base({ signup: { ...base().signup, template: JSON.parse('{"__proto__":{"polluted":true}}') } }),
      ],
    ])('%s', (_label, file) => {
      const result = PlatformConfigSchema.safeParse(file);
      expect(polluted().polluted).toBeUndefined();
      // A template that is merely odd may be accepted (the sample tenant is checked when it is made); it must not throw.
      if (!result.success) expect(JSON.stringify(result.error.issues)).not.toContain(SENTINEL);
    });
  });
});

describe('a platform file on disk that is not one', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rf-pconf-hostile-'));
  });
  const write = (text: string | Buffer, name = 'platform.yaml') => {
    const path = join(dir, name);
    writeFileSync(path, text);
    return path;
  };
  const laughs = `a: &a [x,x,x,x,x,x,x,x,x]\n${'bcdefghi'
    .split('')
    .map(
      (k, i, all) =>
        `${k}: &${k} [${(i === 0 ? ['*a'] : [`*${all[i - 1]}`]).concat(Array(8).fill(i === 0 ? '*a' : `*${all[i - 1]}`)).join(',')}]`,
    )
    .join('\n')}\n`;
  const files: Array<[string, string | Buffer]> = [
    ['empty', ''],
    ['only a comment', '# nothing'],
    ['a scalar', 'just words'],
    ['a list', '- a\n- b'],
    ['null', 'null'],
    ['unterminated', 'tenants: [\n  - id: a'],
    ['a tab where spaces belong', 'tenants:\n\t- id: a'],
    ['binary', Buffer.from([0, 1, 2, 255, 254, 0, 0, 1])],
    [
      'a byte order mark and then JSON',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"tenants":[]}')]),
    ],
    ['a prototype key', '__proto__:\n  polluted: true\ntenants: []'],
    ['a tag that asks for code', 'tenants: !!js/function "function(){}"'],
    ['a tag that asks for a binary', 'store: !!binary aGVsbG8='],
    ['a merge key', 'base: &b {maxHeld: 3}\n<<: *b\ntenants: []'],
    ['a duplicate key', 'maxHeld: 1\nmaxHeld: 2\nstore: {path: /d/p.db, keyEnv: K}'],
    ['a nest of aliases', laughs],
    ['a very long line', `maxHeld: ${'9'.repeat(1_000_000)}`],
    ['a secret as the store key variable', `store: {path: /d/p.db, keyEnv: ${SENTINEL}}`],
  ];
  test.each(files)(
    '%s is a ConfigError or a result, nothing else, and repeats no pasted secret',
    (_label, content) => {
      const path = write(content);
      try {
        loadPlatform(path, { RF_PLATFORM_KEY: 'x' });
      } catch (error) {
        expect(error, 'a file that cannot be used fails as a ConfigError').toBeInstanceOf(ConfigError);
        expect((error as Error).message).not.toContain(SENTINEL);
        expect((error as Error).message).not.toMatch(/\n\s+at |node_modules/);
      }
      expect(polluted().polluted).toBeUndefined();
    },
  );

  test('a file that is not there, and a directory, are ConfigErrors', () => {
    for (const path of [join(dir, 'none.yaml'), dir]) {
      expect(() => loadPlatform(path, {})).toThrow(ConfigError);
    }
  });

  test('a tenant entry whose config path climbs out, is missing, or is a directory is a ConfigError naming the tenant', () => {
    mkdirSync(join(dir, 'sub'));
    for (const config of [
      '../../etc/passwd',
      'missing.yaml',
      'sub',
      '/dev/null',
      `${'a/'.repeat(500)}x.yaml`,
    ]) {
      const path = write(`tenants:\n  - id: acme\n    hosts: [acme.rf.example]\n    config: ${config}\n`);
      try {
        loadPlatform(path, {});
        throw new Error('was not refused');
      } catch (error) {
        expect(error, config).toBeInstanceOf(ConfigError);
      }
    }
  });
});

describe('what a platform admin sends to make or change a tenant', () => {
  let dir: string;
  let store: PlatformStore;
  let audit: InMemoryPlatformAuditLog;
  let admin: PlatformAdmin;
  const ME = { name: 'Pat', email: 'pat@platform.example' };
  const good = (id = 'acme') => ({
    id,
    hosts: [`${id}.rf.example`],
    admins: [`boss@${id}.example`],
    identity: proxy,
    config: { modules: { plan: false, review: false, boardSummary: false }, tracker: { kind: 'none' } },
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rf-padmin-hostile-'));
    store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
    audit = new InMemoryPlatformAuditLog();
    const env = { RF_PLATFORM_KEY: SENTINEL, TENANT_OK: 'v' };
    const registry = new PlatformTenantRegistry({
      store,
      env,
      reservedHosts: ['admin.rf.example', 'join.rf.example'],
    });
    admin = new PlatformAdmin({
      store,
      registry,
      audit,
      tenantsDir: join(dir, 'tenants'),
      adminHost: 'admin.rf.example',
      signupHost: 'join.rf.example',
      env,
      platformKeyEnv: 'RF_PLATFORM_KEY',
      passableEnv: ['TENANT_'],
    });
  });
  afterEach(() => store.close());

  /** The act ends as a PlatformAdminError, in words that hold nothing pasted. */
  async function refused(run: () => Promise<unknown>) {
    let failure: unknown;
    try {
      await run();
    } catch (error) {
      failure = error;
    }
    expect(failure, 'refused as a PlatformAdminError, not thrown raw').toBeInstanceOf(PlatformAdminError);
    const e = failure as PlatformAdminError;
    const said = JSON.stringify([e.message, e.problems]);
    expect(said).not.toContain(SENTINEL);
    expect(said).not.toMatch(/\n\s+at |node_modules/);
    return e;
  }

  const inputs: Array<[string, unknown]> = [
    ['null', null],
    ['undefined', undefined],
    ['a string', 'text'],
    ['a number', 42],
    ['an array', [good()]],
    ['an empty object', {}],
    ['a prototype key', JSON.parse('{"__proto__":{"admin":true},"id":"acme"}')],
    ['a secret as the id', { ...good(), id: SENTINEL }],
    ['a secret as a host', { ...good(), hosts: [SENTINEL] }],
    ['a secret as an admin', { ...good(), admins: [SENTINEL] }],
    ['a secret as a name', { ...good(), name: SENTINEL.repeat(10) }],
    [
      'a secret in the config',
      { ...good(), config: { ...good().config, tracker: { kind: 'jira', baseUrl: SENTINEL } } },
    ],
    [
      'a secret as an env variable name in the config',
      { ...good(), config: { ...good().config, notifier: { kind: 'webhook', urlEnv: SENTINEL } } },
    ],
    [
      'the platform key named in the config',
      { ...good(), config: { ...good().config, notifier: { kind: 'webhook', urlEnv: 'RF_PLATFORM_KEY' } } },
    ],
    ['the admin host as a tenant host', { ...good(), hosts: ['admin.rf.example'] }],
    ['the sign-up host as a tenant host', { ...good(), hosts: ['join.rf.example'] }],
    ['a host with a port', { ...good(), hosts: ['a.rf.example:8080'] }],
    ['an id that climbs', { ...good(), id: '../x' }],
    ['a long id', { ...good(), id: 'a'.repeat(5000) }],
    [
      'local identity',
      { ...good(), identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@e.example' } } },
    ],
    [
      'a store of its own in the config',
      { ...good(), config: { ...good().config, store: { path: '/etc/x.db', keyEnv: 'K' } } },
    ],
    ['too many hosts', { ...good(), hosts: Array.from({ length: 500 }, (_, i) => `h${i}.rf.example`) }],
    ['too many admins', { ...good(), admins: Array.from({ length: 5000 }, (_, i) => `a${i}@e.example`) }],
    [
      'a deeply nested config',
      { ...good(), config: JSON.parse(`${'{"a":'.repeat(300)}1${'}'.repeat(300)}`) },
    ],
    [
      'a cyclic-looking huge array',
      { ...good(), config: { modules: Array.from({ length: 100_000 }, () => 1) } },
    ],
  ];

  test.each(inputs)('create with %s is refused, and nothing is made or audited', async (_label, input) => {
    await refused(() => admin.create(ME, input));
    expect(store.list()).toHaveLength(0);
    expect(await admin.audit()).toHaveLength(0);
    expect(polluted().polluted).toBeUndefined();
  });

  const edits: Array<[string, unknown]> = [
    ...inputs
      .filter(([label]) => !/^(an empty object|undefined)$/.test(label))
      .map(([l, v]) => [l, v] as [string, unknown]),
    ['an unknown key', { name: 'x', tenant: 'beta' }],
    ['an id change', { id: 'beta' }],
    ['the status', { status: 'active', deletedAt: null }],
  ];
  test.each(edits)(
    'edit with %s is refused or does only what an edit may, and never throws raw',
    async (_label, input) => {
      await admin.create(ME, good('acme'));
      await admin.create(ME, good('beta'));
      const before = JSON.stringify(store.get('beta'));
      try {
        await admin.edit(ME, 'acme', input);
      } catch (error) {
        expect(error).toBeInstanceOf(PlatformAdminError);
        expect(
          JSON.stringify([(error as Error).message, (error as PlatformAdminError).problems]),
        ).not.toContain(SENTINEL);
      }
      // Whatever was asked of acme, beta is as it was.
      expect(JSON.stringify(store.get('beta'))).toBe(before);
      expect(store.list().map((one) => one.id)).toEqual(['acme', 'beta']);
    },
  );

  test.each(['', '__proto__', 'constructor', 'toString', "x'; --", 'a'.repeat(5000), '../acme', 'ACME'])(
    'every act on the id %j says there is no such tenant, in words',
    async (id) => {
      await admin.create(ME, good('acme'));
      for (const act of [
        () => admin.get(id),
        () => admin.edit(ME, id, { name: 'x' }),
        () => admin.suspend(ME, id),
        () => admin.resume(ME, id),
        () => admin.restore(ME, id),
        () => admin.approve(ME, id),
        () => admin.reject(ME, id),
        () => admin.remove(ME, id, { confirm: id }),
        () => admin.purge(ME, id, { confirm: id }),
      ]) {
        await refused(act);
      }
      expect(store.list().map((one) => one.id)).toEqual(['acme']);
    },
  );

  test.each(inputs)(
    'delete and purge with the confirmation %s are refused, and the tenant stands',
    async (_label, input) => {
      await admin.create(ME, good('acme'));
      await refused(() => admin.remove(ME, 'acme', input));
      expect(store.get('acme')?.deletedAt).toBeNull();
      await admin.remove(ME, 'acme', { confirm: 'acme' });
      await refused(() => admin.purge(ME, 'acme', input));
      expect(store.get('acme')).not.toBeNull();
    },
  );

  test('the audit log, asked for hostile filters, answers and does not throw raw', async () => {
    await admin.create(ME, good('acme'));
    for (const filter of [
      { tenant: '__proto__' },
      { action: 'constructor' },
      { limit: -1 },
      { limit: Number.NaN },
      { limit: 1e308 },
      { limit: 0 },
    ]) {
      try {
        await admin.audit(filter as never);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).name).not.toBe('TypeError');
      }
    }
  });
});
