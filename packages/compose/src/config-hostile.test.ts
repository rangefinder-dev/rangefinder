import { describe, expect, test } from 'vitest';
import { RangefinderConfigSchema } from './config.js';
import { SETTINGS } from './settings.js';

/**
 * The config file and the settings a person can send are the two places a person's text becomes
 * configuration. These tests throw structured nonsense at both: a secret pasted where only a variable name
 * belongs, values that try to reach Object.prototype, wrong types and huge sizes, and a seeded random
 * mutation of a valid file. Whatever goes in, parsing returns a result and never throws, nothing leaks
 * into the prototype chain, and a refusal never repeats what was pasted.
 */

const proxy = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};

const jiraFile = (over: Record<string, unknown> = {}) => ({
  modules: { plan: false, review: false, boardSummary: true },
  tracker: {
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: { 'To Do': 'ready', 'In Progress': 'in-build', Done: 'released' },
  },
  sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['acme/web'] },
  identity: proxy,
  admins: ['ada@example.com'],
  store: { path: '/data/store.db', keyEnv: 'STORE_KEY' },
  ...over,
});

describe('a secret pasted where only the name of a variable belongs', () => {
  const secrets = [
    'sk-ant-api03-AbCdEf0123456789',
    'ghp_abc-123',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    'Bearer abc',
    'a b',
    'KEY=value',
    '1STARTS_WITH_DIGIT',
    'with/slash',
    'with.dot',
    '$(whoami)',
    '-----BEGIN PRIVATE KEY-----',
    '',
    'ÅNGSTRÖM',
  ];
  const places: Array<[string, (value: string) => unknown]> = [
    [
      'tracker.auth.emailEnv',
      (v) => jiraFile({ tracker: { ...jiraFile().tracker, auth: { emailEnv: v, tokenEnv: 'T' } } }),
    ],
    [
      'tracker.auth.tokenEnv',
      (v) => jiraFile({ tracker: { ...jiraFile().tracker, auth: { emailEnv: 'E', tokenEnv: v } } }),
    ],
    [
      'sourceControl.tokenEnv',
      (v) => jiraFile({ sourceControl: { kind: 'github', tokenEnv: v, repos: ['acme/web'] } }),
    ],
    ['store.keyEnv', (v) => jiraFile({ store: { path: '/data/store.db', keyEnv: v } })],
  ];
  const cases = places.flatMap(([place, make]) => secrets.map((secret) => [place, secret, make] as const));

  test.each(cases)('%s refuses %j and does not repeat it', (_place, secret, make) => {
    const result = RangefinderConfigSchema.safeParse(make(secret));
    expect(result.success).toBe(false);
    if (secret.length >= 4) expect(JSON.stringify(result.error?.issues)).not.toContain(secret);
  });

  test('a plain variable name is what is accepted in each of those places', () => {
    for (const [, make] of places)
      expect(RangefinderConfigSchema.safeParse(make('A_PLAIN_NAME_1')).success).toBe(true);
  });
});

describe('keys the file does not know', () => {
  test.each([
    ['at the top', { ...jiraFile(), extra: 1 }],
    ['in the tracker', jiraFile({ tracker: { ...jiraFile().tracker, token: 'abc123' } })],
    [
      'in the source control',
      jiraFile({ sourceControl: { kind: 'github', token: 'ghp_x', repos: ['acme/web'] } }),
    ],
    ['in the store', jiraFile({ store: { path: '/d/s.db', keyEnv: 'K', key: 'abc' } })],
  ])('%s is refused, so a token typed under a wrong name never sits unread in the file', (_where, file) => {
    expect(RangefinderConfigSchema.safeParse(file).success).toBe(false);
  });
});

/** A small seeded generator, so a failure repeats. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
  true,
  [],
  {},
  [[]],
  { __proto__: null },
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

describe('a valid file with one part replaced by junk', () => {
  const file = jiraFile({
    plan: {
      serverDraft: {
        dir: '/clones/work',
        allowedModelHosts: ['api.model.example'],
        allowedGitHosts: ['git.example.com'],
        allowedRepos: ['acme/*'],
      },
    },
  });
  test('the file we start from is valid', () => {
    expect(RangefinderConfigSchema.safeParse(file).error?.issues).toBeUndefined();
  });

  const all = paths(file);
  test('there are enough places to replace', () => expect(all.length).toBeGreaterThan(30));

  test('every part replaced by every kind of junk gives a result, never a throw, and pollutes nothing', () => {
    let refused = 0;
    for (const path of all) {
      for (const junk of JUNK) {
        const result = RangefinderConfigSchema.safeParse(replaceAt(file, path, junk));
        if (!result.success) refused += 1;
      }
    }
    expect(refused).toBeGreaterThan(all.length);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test('a seeded random mix of replacements and removals never throws', () => {
    const next = random(20260726);
    let accepted = 0;
    for (let round = 0; round < 400; round += 1) {
      let current: unknown = file;
      for (let step = 0; step < 1 + Math.floor(next() * 4); step += 1) {
        const where = paths(current);
        const path = where[Math.floor(next() * where.length)] as Array<string | number>;
        current = replaceAt(current, path, JUNK[Math.floor(next() * JUNK.length)]);
      }
      const result = RangefinderConfigSchema.safeParse(current);
      if (result.success) accepted += 1;
    }
    // Most mixes break something; the point is that every one was answered.
    expect(accepted).toBeLessThan(400);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('the settings a person can send', () => {
  const hostile: unknown[] = [
    ...JUNK,
    { a: { b: { c: { d: { e: { f: { g: { h: { i: { j: 1 } } } } } } } } } },
    Array.from({ length: 10_000 }, (_, i) => i),
    Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`k${i}`, i])),
    '<script>alert(1)</script>',
    { key: 'value' },
    [{}],
  ];
  const cases = SETTINGS.flatMap((setting) =>
    hostile.map((value, i) => [setting.key, i, setting, value] as const),
  );

  test.each(cases)('%s takes hostile value %i without throwing', (_key, _i, setting, value) => {
    const result = setting.schema.safeParse(value);
    if (result.success) {
      // Whatever is accepted is plain data: it survives being written out and read back, unchanged.
      const again = setting.schema.safeParse(JSON.parse(JSON.stringify(result.data)));
      expect(again.success).toBe(true);
      expect(JSON.parse(JSON.stringify(again.data))).toEqual(JSON.parse(JSON.stringify(result.data)));
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test.each(SETTINGS.map((setting) => [setting.key, setting] as const))(
    '%s has a label, a description and a schema that refuses the value that is never right',
    (_key, setting) => {
      expect(setting.label.length).toBeGreaterThan(0);
      expect(setting.description.length).toBeGreaterThan(0);
      for (const never of [Symbol.iterator, () => 1, 10n]) {
        expect(setting.schema.safeParse(never).success).toBe(false);
      }
    },
  );
});
