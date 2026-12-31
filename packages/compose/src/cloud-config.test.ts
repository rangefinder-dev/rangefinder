import { fileURLToPath } from 'node:url';
import { TrustedProxyIdentityConfigSchema } from '@rangefinder-dev/adapter-identity-proxy';
import { dispatchFailureOf } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { assertSafeToServe, compose } from './compose.js';
import { loadConfig, RangefinderConfigSchema } from './config.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const cloud = {
  enabled: true,
  baseUrl: 'https://agents.example',
  tokenEnv: 'RF_CLOUD_TOKEN',
  repos: { 'insurer/claims': 'https://github.com/insurer/claims' },
};
const valid = (handoff: unknown) => ({
  modules: { plan: true, review: false, boardSummary: false },
  tracker: { kind: 'memory' },
  identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  defaultTeam: null,
  handoff,
});
const said = (handoff: unknown) =>
  (RangefinderConfigSchema.safeParse(valid(handoff)).error?.issues ?? [])
    .map((i) => `${i.path.join('.')}: ${i.message}`)
    .join('; ');

test('cloud hand-off is off unless enabled, and the local settings are untouched by it', () => {
  expect(RangefinderConfigSchema.parse(valid({})).handoff?.cloud).toBeUndefined();
  const parsed = RangefinderConfigSchema.parse(valid({ cloud }));
  expect(parsed.handoff?.enabled).toBe(false);
  expect(parsed.handoff?.cloud?.enabled).toBe(true);
});

test('enabled, it needs a listed repository, an https address and a variable NAME', () => {
  expect(said({ cloud: { ...cloud, repos: {} } })).toMatch(/repos/);
  expect(said({ cloud: { ...cloud, baseUrl: 'http://agents.example' } })).toMatch(/baseUrl/);
  expect(said({ cloud: { ...cloud, tokenEnv: 'rf_abcdefghijklmnop-qrstuv' } })).toMatch(/tokenEnv/);
  expect(said({ cloud: { ...cloud, repos: { a: 'http://github.com/a/b' } } })).toMatch(/repos/);
  expect(said({ cloud: { ...cloud, token: 'rf_x' } })).toMatch(/token/);
});

test('the dispatch is wired only when enabled, and without the variable it says so in words, without a value', async () => {
  const base = loadConfig(DEMO);
  expect(compose(base).cloudDispatch ?? null).toBeNull();
  const config = RangefinderConfigSchema.parse({ ...valid({ cloud }), demo: false });
  const deps = compose(config, {});
  const error = await deps.cloudDispatch
    ?.createSession(
      { repoUrl: cloud.repos['insurer/claims'], branch: 'rf/A-1-x' },
      { id: 'u', name: 'U', email: 'u@example.com' },
    )
    .catch((e: unknown) => e);
  expect(dispatchFailureOf(error)?.code).toBe('token_not_set');
  expect(dispatchFailureOf(error)?.message).toContain('RF_CLOUD_TOKEN');
});

test('the loopback lock for local hand-off is as it was, and cloud has its own rule', () => {
  const open = { host: '0.0.0.0', port: 4400 };
  const proxy = TrustedProxyIdentityConfigSchema.parse({
    kind: 'trusted-proxy',
    header: 'x-proxy-assertion',
    jwksUrl: 'https://proxy.example/keys',
    issuer: 'https://proxy.example',
    audience: 'rangefinder',
  });
  const shared = RangefinderConfigSchema.parse({
    ...valid({ cloud }),
    identity: proxy,
    demo: false,
    server: open,
  });
  // A shared server with a signed-in person and the token: allowed.
  expect(() => assertSafeToServe(shared)).not.toThrow();
  // Demo answers to anyone: refused for cloud.
  expect(() => assertSafeToServe({ ...shared, demo: true })).toThrow(/handoff\.cloud\.enabled/);
  // Local hand-off on the same shared server is still refused, as before.
  const local = RangefinderConfigSchema.safeParse({
    ...valid({ enabled: true, repos: {} }),
    identity: proxy,
    demo: false,
    server: open,
  });
  if (local.success) expect(() => assertSafeToServe(local.data)).toThrow(/handoff\.enabled/);
});

test('cloud spaces are off unless asked for, and the planner draft needs them', () => {
  const parsed = RangefinderConfigSchema.parse(valid({ cloud }));
  expect(parsed.handoff?.cloud?.spaces).toBeUndefined();
  const on = RangefinderConfigSchema.parse(valid({ cloud: { ...cloud, spaces: { enabled: true } } }));
  expect(on.handoff?.cloud?.spaces).toEqual({ enabled: true, planDraft: false });
  expect(said({ cloud: { ...cloud, spaces: { planDraft: true } } })).toMatch(
    /spaces\.planDraft: needs handoff\.cloud\.spaces\.enabled/,
  );
  expect(said({ cloud: { ...cloud, spaces: { enabled: true, planDraft: true } } })).toBe('');
  expect(said({ cloud: { ...cloud, enabled: false, spaces: { enabled: true } } })).toMatch(
    /spaces\.enabled: needs handoff\.cloud\.enabled/,
  );
  expect(said({ cloud: { ...cloud, spaces: { enabled: true, approve: true } } })).toMatch(/approve/);
});

test('cloud spaces are the file’s alone (tier 1): no setting of the store reaches them', async () => {
  const { SETTING_KEYS } = await import('./settings.js');
  expect(SETTING_KEYS.filter((key) => key.startsWith('handoff'))).toEqual([]);
});
