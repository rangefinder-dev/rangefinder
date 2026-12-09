import { describe, expect, test } from 'vitest';
import { compose } from './compose.js';
import { RangefinderConfigSchema } from './config.js';
import { isReleaseOwner, releaseSettings } from './release.js';

const base = {
  modules: { plan: false, review: false, boardSummary: true },
  tracker: { kind: 'memory' },
  identity: { kind: 'local', user: { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' } },
};
const parse = (over: Record<string, unknown> = {}) => RangefinderConfigSchema.safeParse({ ...base, ...over });
const config = (over: Record<string, unknown> = {}) => RangefinderConfigSchema.parse({ ...base, ...over });
const on = { modules: { ...base.modules, release: true } };

describe('the release settings', () => {
  test('left out, the module is off and nothing new is built', () => {
    const parsed = config();
    expect(parsed.modules).toEqual({ plan: false, review: false, boardSummary: true });
    expect(parsed).not.toHaveProperty('release');
    const deps = compose(parsed, {});
    expect(deps.releases ?? null).toBeNull();
    expect(deps.flags ?? null).toBeNull();
  });

  test("the defaults are the book's: a dark label, an all-or-nothing flag proved in pre-production", () => {
    expect(releaseSettings(config(on))).toEqual({
      darkLabel: 'dark',
      flagLevel: 'all-or-nothing',
      environments: ['test', 'pre-production', 'production'],
      proveIn: 'pre-production',
      owners: [],
      flags: { kind: 'recorded' },
      deploymentMeaning: 'deployment',
      deploymentMarker: 'dark',
    });
    // A flag switched on for testers in production first is proved there.
    expect(releaseSettings(config({ ...on, release: { flagLevel: 'targeted' } })).proveIn).toBe('production');
    expect(
      releaseSettings(config({ ...on, release: { flagLevel: 'gradual', proveIn: 'test' } })).proveIn,
    ).toBe('test');
    expect(releaseSettings(config({ ...on, release: { environments: ['staging'] } })).proveIn).toBe(
      'staging',
    );
  });

  test('a fix version is a deployment unless the file says it still means a release', () => {
    expect(releaseSettings(config(on)).deploymentMeaning).toBe('deployment');
    expect(
      releaseSettings(config({ ...on, release: { deploymentMeaning: 'release' } })).deploymentMeaning,
    ).toBe('release');
    expect(parse({ ...on, release: { deploymentMeaning: 'both' } }).success).toBe(false);
  });

  test('anything it does not know, or that could not be meant, is refused', () => {
    for (const release of [
      { darkLabel: 'two words' },
      { darkLabel: '' },
      { flagLevel: 'sometimes' },
      { environments: [] },
      { environments: ['Pre Production'] },
      { environments: ['test', 'test'] },
      { proveIn: 'nowhere' },
      { owners: ['not an address'] },
      { flags: { kind: 'launchdarkly' } },
      { unknown: true },
    ]) {
      expect(parse({ ...on, release }).success, JSON.stringify(release)).toBe(false);
    }
    expect(parse({ ...base, modules: { ...base.modules, release: 'yes' } }).success).toBe(false);
  });

  test('with the module on, the sample tracker comes with its releases and a recorded flag', async () => {
    const deps = compose(config({ ...on, release: { darkLabel: 'shipped-dark' } }), {});
    expect(deps.releases?.darkLabel).toBe('shipped-dark');
    expect((await deps.releases?.listVersions())?.versions.length).toBeGreaterThan(0);
    expect((await deps.flags?.read('CLAIM-1'))?.source).toBe('recorded');
    // The sample writes, so a step can be recorded; with no tracker there is nothing to read at all.
    expect(deps.flags?.record).toBeDefined();
    const none = compose(config({ ...on, tracker: { kind: 'none' } }), {});
    expect(none.releases ?? null).toBeNull();
  });
});

describe('who may decide a release', () => {
  const ana = { id: 'u-1', name: 'Ana Lima', email: 'Ana@Example.test', emailVerified: true };
  const proxy = { kind: 'trusted-proxy' };
  test('with local identity the one local person is the owner', () => {
    expect(isReleaseOwner(config(on), ana)).toBe(true);
  });
  test('otherwise only a listed address, whatever its letter case, and only when it is verified', () => {
    const listed = {
      ...config({ ...on, release: { owners: ['ANA@example.test'] } }),
      identity: proxy,
    } as never;
    expect(isReleaseOwner(listed, ana)).toBe(true);
    expect(isReleaseOwner(listed, { ...ana, email: 'bo@example.test' })).toBe(false);
    expect(isReleaseOwner(listed, { ...ana, emailVerified: false })).toBe(false);
    const { emailVerified: _left, ...unverified } = ana;
    expect(isReleaseOwner(listed, unverified)).toBe(false);
    const nobody = { ...config(on), identity: proxy } as never;
    expect(isReleaseOwner(nobody, ana)).toBe(false);
  });
});

test('the demo with the module on loads, and so does the example with its release section left commented', async () => {
  const { loadConfig } = await import('./config.js');
  const { fileURLToPath } = await import('node:url');
  const at = (name: string) => fileURLToPath(new URL(`../../../config/${name}`, import.meta.url));
  const demo = loadConfig(at('demo.release.yaml'));
  expect(demo.modules.release).toBe(true);
  expect(releaseSettings(demo)).toMatchObject({ flagLevel: 'gradual', proveIn: 'production' });
  expect(loadConfig(at('example.jira.yaml')).modules.release).toBeUndefined();
});

test('the deployment board marker is the dark label unless a setting of its own says otherwise', () => {
  expect(releaseSettings({ release: { darkLabel: 'hidden' } }).deploymentMarker).toBe('hidden');
  expect(
    releaseSettings({ release: { darkLabel: 'hidden', deploymentMarker: 'unreleased' } }).deploymentMarker,
  ).toBe('unreleased');
});
