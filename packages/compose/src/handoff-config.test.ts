import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TrustedProxyIdentityConfigSchema } from '@rangefinder-dev/adapter-identity-proxy';
import { expect, test } from 'vitest';
import { assertSafeToServe } from './compose.js';
import { loadConfig, RangefinderConfigSchema } from './config.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const valid = () => ({
  modules: { plan: true, review: false, boardSummary: false },
  tracker: { kind: 'memory' },
  identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  defaultTeam: null,
  plan: { draft: { checkouts: { 'insurer/claims': '/repos/claims', 'insurer/ios': '/repos/ios' } } },
});
const check = (handoff: unknown, more: Record<string, unknown> = {}) =>
  RangefinderConfigSchema.safeParse({ ...valid(), ...more, handoff });
const said = (handoff: unknown, more: Record<string, unknown> = {}) =>
  (check(handoff, more).error?.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');

test('hand-off is off when absent and when not enabled, and a config without it is what it was', () => {
  expect(RangefinderConfigSchema.parse(valid()).handoff).toBeUndefined();
  expect(check({}).success).toBe(true);
  expect(check({}).data?.handoff?.enabled).toBe(false);
  expect(check({}).data?.handoff?.mode).toBe('paste');
});

test('enabled, it names the repos that may be handed off, each a checkout in plan.draft.checkouts', () => {
  const ok = check({
    enabled: true,
    mode: 'run',
    repos: ['insurer/claims'],
    timeoutMs: 120_000,
    worktreeDir: '/var/tmp/rf-wt',
  });
  expect(ok.success).toBe(true);
  expect(said({ enabled: true, repos: [] })).toContain('needs at least one repo');
  expect(said({ enabled: true, repos: ['insurer/other'] })).toContain(
    'has no checkout in plan.draft.checkouts',
  );
  expect(said({ enabled: true, repos: ['insurer/claims'] }, { plan: {} })).toContain('plan.draft.checkouts');
  // Not enabled: nothing else is asked.
  expect(check({ enabled: false, repos: ['insurer/other'] }).success).toBe(true);
});

test('the time limit is bounded, the mode is one of two, and the worktree directory is an absolute path outside every checkout', () => {
  expect(said({ enabled: true, repos: ['insurer/claims'], timeoutMs: 5 })).toContain('timeoutMs');
  expect(said({ enabled: true, repos: ['insurer/claims'], timeoutMs: 1_800_001 })).toContain('timeoutMs');
  expect(said({ enabled: true, repos: ['insurer/claims'], mode: 'push' })).toContain('mode');
  expect(said({ enabled: true, repos: ['insurer/claims'], worktreeDir: 'relative' })).toContain('absolute');
  expect(said({ enabled: true, repos: ['insurer/claims'], worktreeDir: '/repos/claims' })).toContain(
    'outside every checkout',
  );
  expect(said({ enabled: true, repos: ['insurer/claims'], worktreeDir: '/repos/claims/inside' })).toContain(
    'outside every checkout',
  );
  expect(said({ enabled: true, repos: ['insurer/claims'], worktreeDir: '/repos' })).toContain(
    'outside every checkout',
  );
  expect(said({ enabled: true, repos: ['insurer/claims'], extra: 1 })).not.toBe('');
});

test('hand-off is refused wherever anyone but the person at the keyboard could start the agent', () => {
  const base = { ...loadConfig(DEMO), demo: false };
  const handoff = { enabled: true, mode: 'paste' as const, repos: ['insurer/ios-app'], timeoutMs: 600_000 };
  const draft = { draft: { checkouts: { 'insurer/ios-app': '/repos/ios-app' }, timeoutSeconds: 300 } };
  const proxy = TrustedProxyIdentityConfigSchema.parse({
    kind: 'trusted-proxy',
    header: 'x-proxy-assertion',
    jwksUrl: 'https://proxy.example/keys',
    issuer: 'https://proxy.example',
    audience: 'rangefinder',
  });
  expect(() => assertSafeToServe({ ...base, plan: draft, handoff })).not.toThrow();
  expect(() => assertSafeToServe({ ...base, plan: draft, handoff, demo: true })).toThrow(
    /handoff\.enabled.*demo is on.*Set demo to false/is,
  );
  expect(() => assertSafeToServe({ ...base, plan: draft, handoff, identity: proxy })).toThrow(
    /handoff\.enabled.*identity is not local/is,
  );
  expect(() =>
    assertSafeToServe({
      ...base,
      plan: draft,
      handoff,
      identity: proxy,
      server: { host: '10.0.0.5', port: 4400 },
    }),
  ).toThrow(/handoff\.enabled.*10\.0\.0\.5/is);
  // Not enabled: none of it applies.
  expect(() =>
    assertSafeToServe({ ...base, plan: {}, handoff: { ...handoff, enabled: false }, identity: proxy }),
  ).not.toThrow();
});

test('the example hand-off config in the repo is valid, off the shared path, and holds no client value', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.handoff.yaml', import.meta.url)));
  expect(c.handoff?.enabled).toBe(true);
  expect(c.handoff?.repos.length).toBeGreaterThanOrEqual(1);
  expect(c.identity.kind).toBe('local');
  expect(() => assertSafeToServe(c)).not.toThrow();
});

test('a worktree directory that is a link into a checkout is refused, by where it really is', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rf-wtlink-')));
  try {
    const checkout = join(root, 'claims');
    mkdirSync(join(checkout, 'inside'), { recursive: true });
    const link = join(root, 'elsewhere');
    symlinkSync(join(checkout, 'inside'), link);
    const more = { plan: { draft: { checkouts: { 'insurer/claims': checkout } } } };
    expect(said({ enabled: true, repos: ['insurer/claims'], worktreeDir: link }, more)).toContain(
      'outside every checkout',
    );
    // A directory that is not there yet under that link is refused as well.
    expect(
      said({ enabled: true, repos: ['insurer/claims'], worktreeDir: join(link, 'new') }, more),
    ).toContain('outside every checkout');
    // And a checkout that is itself a link is looked through.
    const checkoutLink = join(root, 'claims-link');
    symlinkSync(checkout, checkoutLink);
    const viaLink = { plan: { draft: { checkouts: { 'insurer/claims': checkoutLink } } } };
    expect(
      said({ enabled: true, repos: ['insurer/claims'], worktreeDir: join(checkout, 'x') }, viaLink),
    ).toContain('outside every checkout');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
