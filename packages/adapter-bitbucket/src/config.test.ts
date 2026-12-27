import { expect, test } from 'vitest';
import { BitbucketConfigError, BitbucketConfigSchema, readBitbucketCredentials } from './config.js';

const minimal = { kind: 'bitbucket', tokenEnv: 'BB_TOKEN', repos: ['acme/claims-service'] };

test('a minimal config reads, with Bitbucket Cloud and the defaults', () => {
  const config = BitbucketConfigSchema.parse(minimal);
  expect(config.baseUrl).toBe('https://api.bitbucket.org/2.0');
  expect(config.usernameEnv).toBeNull();
  expect(config.login).toBeNull();
  expect(config.timeoutMs).toBe(15_000);
});

test('a trailing slash is dropped, and an address that could send the secret elsewhere is refused', () => {
  expect(BitbucketConfigSchema.parse({ ...minimal, baseUrl: 'https://bb.example/2.0/' }).baseUrl).toBe(
    'https://bb.example/2.0',
  );
  for (const baseUrl of [
    'http://api.bitbucket.org/2.0',
    'https://user:pass@api.bitbucket.org/2.0',
    'https://api.bitbucket.org/2.0?x=1',
    'https://api.bitbucket.org/2.0#x',
    'https://api.bitbucket.org/',
    'https://api.bitbucket.org/2.0/extra',
    'https://api.bitbucket.org/a b/2.0',
    'not a url',
  ]) {
    expect(BitbucketConfigSchema.safeParse({ ...minimal, baseUrl }).success, baseUrl).toBe(false);
  }
});

test('tokenEnv and usernameEnv are variable NAMES: a secret pasted there is refused unseen', () => {
  for (const field of ['tokenEnv', 'usernameEnv']) {
    const result = BitbucketConfigSchema.safeParse({ ...minimal, [field]: 'ATBB-abc123=xyz 9' });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain('ATBB-abc123');
  }
});

test('repositories are workspace/repo, exactly two parts, at least one, with no repeats whatever the case', () => {
  expect(BitbucketConfigSchema.safeParse({ ...minimal, repos: [] }).success).toBe(false);
  expect(BitbucketConfigSchema.safeParse({ ...minimal, repos: ['just-one'] }).success).toBe(false);
  expect(BitbucketConfigSchema.safeParse({ ...minimal, repos: ['a/b/c'] }).success).toBe(false);
  expect(BitbucketConfigSchema.safeParse({ ...minimal, repos: ['a/../b'] }).success).toBe(false);
  const twice = BitbucketConfigSchema.safeParse({ ...minimal, repos: ['Acme/Svc', 'acme/svc'] });
  expect(twice.success).toBe(false);
  expect(JSON.stringify(twice.error?.issues)).toContain('more than once');
});

test('an unknown setting is refused, so a misspelt one is not ignored', () => {
  expect(BitbucketConfigSchema.safeParse({ ...minimal, tokenEnvv: 'x' }).success).toBe(false);
});

test('the secret is a bearer token, or with usernameEnv an app password; a variable not set is named without a value', () => {
  const config = BitbucketConfigSchema.parse(minimal);
  expect(readBitbucketCredentials(config, { BB_TOKEN: 'abc' })).toEqual({ token: 'abc' });
  expect(() => readBitbucketCredentials(config, {})).toThrow(/BB_TOKEN is not set/);
  const basic = BitbucketConfigSchema.parse({ ...minimal, usernameEnv: 'BB_USER' });
  expect(readBitbucketCredentials(basic, { BB_TOKEN: 'abc', BB_USER: 'ada' })).toEqual({
    token: 'abc',
    username: 'ada',
  });
  try {
    readBitbucketCredentials(basic, { BB_TOKEN: 'abc' });
    throw new Error('it did not throw');
  } catch (error) {
    expect(error).toBeInstanceOf(BitbucketConfigError);
    expect((error as BitbucketConfigError).setting).toBe('usernameEnv');
    expect((error as Error).message).not.toContain('abc');
  }
});
