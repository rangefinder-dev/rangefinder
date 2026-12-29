import { NoteSigner } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { makeNoteSigner, makeTracker } from './compose.js';
import { ConfigError, type RangefinderConfig, RangefinderConfigSchema } from './config.js';
import { effectiveConfig } from './settings.js';

const KEY = 'a-first-signing-key-of-more-than-32-chars';
const OLD_KEY = 'an-older-signing-key-of-more-than-32-chars';
const tracker = (extra: Record<string, unknown> = {}) =>
  ({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: { 'To Do': 'ready' },
    writes: { enabled: true },
    ...extra,
  }) as const;
const config = (extra: Record<string, unknown> = {}): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: tracker(extra),
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  });
const env = { JIRA_EMAIL: 'bot@example.com', JIRA_TOKEN: 'tok', NOTE_KEY: KEY, OLD_NOTE_KEY: OLD_KEY };
const on = { noteSigning: { enabled: true, keyEnv: 'NOTE_KEY' } };
const stored = (value: boolean) => ({
  overrides: [
    {
      key: 'tracker.noteSigning.enabled',
      value,
      by: { name: 'Ada', email: 'ada@example.com' },
      at: '2026-11-24T09:00:00.000Z',
    },
  ],
  problems: [],
});

test('signing is off unless the file names a key and it is turned on', () => {
  expect(makeNoteSigner(undefined, env)).toBeNull();
  expect(makeNoteSigner({ enabled: false, keyId: 'k1', keyEnv: 'NOTE_KEY', previous: [] }, env)).toBeNull();
  expect(makeTracker(config(), env).tracker.verifyNotes).toBeUndefined();
  expect(
    makeTracker(config({ noteSigning: { keyEnv: 'NOTE_KEY' } }), env).tracker.verifyNotes,
  ).toBeUndefined();
});

test('turned on, the tracker and its writer are given the signer', () => {
  const made = makeTracker(config(on), env);
  expect(made.tracker.verifyNotes).toBeTypeOf('function');
  expect(made.trackerWriter).not.toBeNull();
});

test('the keys are read from the variables the file names, the current one and each previous one', () => {
  const signer = makeNoteSigner(
    { enabled: true, keyId: 'k2', keyEnv: 'NOTE_KEY', previous: [{ id: 'k1', keyEnv: 'OLD_NOTE_KEY' }] },
    env,
  );
  expect(signer).toBeInstanceOf(NoteSigner);
  expect(signer?.heldIds).toEqual(['k2', 'k1']);
});

test('a key that is not there or is too short stops the build, naming the variable and never what it holds', () => {
  const signing = { enabled: true, keyId: 'k1', keyEnv: 'NOTE_KEY', previous: [] };
  expect(() => makeNoteSigner(signing, { ...env, NOTE_KEY: undefined })).toThrow(ConfigError);
  expect(() => makeNoteSigner(signing, { ...env, NOTE_KEY: undefined })).toThrow(/NOTE_KEY/);
  let said = '';
  try {
    makeNoteSigner(signing, { ...env, NOTE_KEY: 'short-secret-value' });
  } catch (error) {
    said = (error as Error).message;
  }
  expect(said).toContain('at least 32');
  expect(said).toContain('tracker.noteSigning');
  expect(said).not.toContain('short-secret-value');
  expect(() => makeNoteSigner({ ...signing, previous: [{ id: 'k0', keyEnv: 'GONE_KEY' }] }, env)).toThrow(
    /tracker\.noteSigning\.previous\.0\.keyEnv/,
  );
});

test('on a shared server the key is the tenant\u2019s own secret, from its vault, named the same way', () => {
  // The tenant's environment: the vault first, then what the platform passed. Here, a stand-in vault.
  const held = new Map([['TENANT_NOTE_KEY', KEY]]);
  const vault = new Proxy({} as Record<string, string | undefined>, {
    get: (_t, name) => held.get(String(name)),
  });
  expect(
    makeNoteSigner({ enabled: true, keyId: 'k1', keyEnv: 'TENANT_NOTE_KEY', previous: [] }, vault)?.keyId,
  ).toBe('k1');
});

test('the switch is a tier 2 setting that applies only where the file names a key', () => {
  const find = (file: RangefinderConfig, stored_: Parameters<typeof effectiveConfig>[1]) =>
    effectiveConfig(file, stored_).settings.find((setting) => setting.key === 'tracker.noteSigning.enabled');
  expect(find(config(), { overrides: [], problems: [] })).toMatchObject({ applies: false });
  expect(find(config(), { overrides: [], problems: [] })?.whyNot).toContain('tracker.noteSigning');
  const named = config({ noteSigning: { keyEnv: 'NOTE_KEY' } });
  expect(find(named, { overrides: [], problems: [] })).toMatchObject({
    applies: true,
    value: false,
    source: 'file',
  });
  const turnedOn = effectiveConfig(named, stored(true));
  expect(turnedOn.settings.find((s) => s.key === 'tracker.noteSigning.enabled')).toMatchObject({
    value: true,
    source: 'app',
  });
  expect(turnedOn.config.tracker).toMatchObject({ noteSigning: { enabled: true, keyEnv: 'NOTE_KEY' } });
  // An override where no key is named changes nothing.
  expect(effectiveConfig(config(), stored(true)).config.tracker).not.toHaveProperty('noteSigning');
});

test('the sample tracker has no signing to switch', () => {
  const memory = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  });
  const setting = effectiveConfig(memory, { overrides: [], problems: [] }).settings.find(
    (one) => one.key === 'tracker.noteSigning.enabled',
  );
  expect(setting).toMatchObject({ applies: false });
});
