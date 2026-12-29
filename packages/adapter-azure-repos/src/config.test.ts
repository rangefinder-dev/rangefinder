import { expect, test } from 'vitest';
import { AzureReposConfigError, AzureReposConfigSchema, readAzureReposCredentials } from './config.js';

const minimal = {
  kind: 'azure-repos',
  baseUrl: 'https://dev.azure.com/your-organisation',
  tokenEnv: 'AZ_TOKEN',
  repos: ['claims/claims-service'],
};

test('a minimal config reads, with the defaults', () => {
  const config = AzureReposConfigSchema.parse(minimal);
  expect(config.baseUrl).toBe('https://dev.azure.com/your-organisation');
  expect(config.apiVersion).toBe('7.1');
  expect(config.login).toBeNull();
  expect(config.timeoutMs).toBe(15_000);
});

test('the organisation is required: there is no address to default to', () => {
  expect(AzureReposConfigSchema.safeParse({ ...minimal, baseUrl: undefined }).success).toBe(false);
});

test('a trailing slash is dropped; a server collection and the old form are accepted; an address that could send the secret elsewhere is refused', () => {
  expect(
    AzureReposConfigSchema.parse({ ...minimal, baseUrl: 'https://dev.azure.com/your-organisation/' }).baseUrl,
  ).toBe('https://dev.azure.com/your-organisation');
  expect(
    AzureReposConfigSchema.parse({ ...minimal, baseUrl: 'https://devops.example/tfs/DefaultCollection' })
      .baseUrl,
  ).toBe('https://devops.example/tfs/DefaultCollection');
  expect(
    AzureReposConfigSchema.parse({ ...minimal, baseUrl: 'https://your-organisation.visualstudio.com' })
      .baseUrl,
  ).toBe('https://your-organisation.visualstudio.com');
  for (const baseUrl of [
    'http://dev.azure.com/your-organisation',
    'https://user:pass@dev.azure.com/your-organisation',
    'https://dev.azure.com/your-organisation?x=1',
    'https://dev.azure.com/your-organisation#x',
    'https://dev.azure.com/',
    'https://dev.azure.com/a b',
    'not a url',
  ]) {
    expect(AzureReposConfigSchema.safeParse({ ...minimal, baseUrl }).success, baseUrl).toBe(false);
  }
});

test('tokenEnv is a variable NAME: a secret pasted there is refused unseen', () => {
  const result = AzureReposConfigSchema.safeParse({ ...minimal, tokenEnv: 'abc123def456ghi789=xyz 9' });
  expect(result.success).toBe(false);
  expect(JSON.stringify(result.error?.issues)).not.toContain('abc123def456');
});

test('the API version must look like one', () => {
  expect(AzureReposConfigSchema.parse({ ...minimal, apiVersion: '7.0' }).apiVersion).toBe('7.0');
  expect(AzureReposConfigSchema.parse({ ...minimal, apiVersion: '7.1-preview.1' }).apiVersion).toBe(
    '7.1-preview.1',
  );
  expect(AzureReposConfigSchema.safeParse({ ...minimal, apiVersion: 'latest' }).success).toBe(false);
  expect(AzureReposConfigSchema.safeParse({ ...minimal, apiVersion: '7.1&x=1' }).success).toBe(false);
});

test('repositories are project/repository, exactly two parts, at least one, with no repeats whatever the case', () => {
  expect(AzureReposConfigSchema.safeParse({ ...minimal, repos: [] }).success).toBe(false);
  expect(AzureReposConfigSchema.safeParse({ ...minimal, repos: ['just-one'] }).success).toBe(false);
  expect(AzureReposConfigSchema.safeParse({ ...minimal, repos: ['a/b/c'] }).success).toBe(false);
  expect(AzureReposConfigSchema.safeParse({ ...minimal, repos: ['a/../b'] }).success).toBe(false);
  const twice = AzureReposConfigSchema.safeParse({ ...minimal, repos: ['Acme/Svc', 'acme/svc'] });
  expect(twice.success).toBe(false);
  expect(JSON.stringify(twice.error?.issues)).toContain('more than once');
});

test('an unknown setting is refused, so a misspelt one is not ignored', () => {
  expect(AzureReposConfigSchema.safeParse({ ...minimal, tokenEnvv: 'x' }).success).toBe(false);
  // There is no user name: a personal access token is sent with none.
  expect(AzureReposConfigSchema.safeParse({ ...minimal, usernameEnv: 'U' }).success).toBe(false);
});

test('the secret is a personal access token; a variable not set is named without a value', () => {
  const config = AzureReposConfigSchema.parse(minimal);
  expect(readAzureReposCredentials(config, { AZ_TOKEN: 'abc' })).toEqual({ token: 'abc' });
  try {
    readAzureReposCredentials(config, {});
    throw new Error('it did not throw');
  } catch (error) {
    expect(error).toBeInstanceOf(AzureReposConfigError);
    expect((error as AzureReposConfigError).setting).toBe('tokenEnv');
    expect((error as Error).message).toMatch(/AZ_TOKEN is not set/);
  }
});
