import { describe, expect, test } from 'vitest';
import {
  AzureBoardsConfigError,
  AzureBoardsConfigSchema,
  DEFAULT_STATE_MAP,
  readAzureBoardsCredentials,
} from './config.js';

const good = {
  kind: 'azure-boards',
  baseUrl: 'https://dev.azure.com/example-org',
  project: 'Claims',
  tokenEnv: 'AZ_TOKEN',
};

describe('the Azure Boards config', () => {
  test('a minimal config takes the defaults', () => {
    const config = AzureBoardsConfigSchema.parse(good);
    expect(config.apiVersion).toBe('7.1');
    expect(config.keyPrefix).toBe('AB');
    expect(config.statusMap).toEqual(DEFAULT_STATE_MAP);
    expect(config.types).toEqual({ feature: 'Feature', slice: 'User Story', task: 'Task' });
    expect(config.writes.enabled).toBe(false);
  });

  test.each([
    ['http://dev.azure.com/example-org', /https/],
    ['https://user:pass@dev.azure.com/example-org', /credentials/],
    ['https://dev.azure.com/', /organisation/],
    ['https://dev.azure.com/example-org?x=1', /query/],
    ['not a url', /URL/],
  ])('refuses the address %s', (baseUrl, message) => {
    const result = AzureBoardsConfigSchema.safeParse({ ...good, baseUrl });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toMatch(message);
  });

  test('takes a visualstudio.com organisation and a Server collection, and drops a trailing slash', () => {
    expect(
      AzureBoardsConfigSchema.parse({ ...good, baseUrl: 'https://example-org.visualstudio.com' }).baseUrl,
    ).toBe('https://example-org.visualstudio.com');
    expect(
      AzureBoardsConfigSchema.parse({ ...good, baseUrl: 'https://tfs.example/tfs/Collection/' }).baseUrl,
    ).toBe('https://tfs.example/tfs/Collection');
  });

  test('the token is the name of a variable: a secret pasted there is refused', () => {
    expect(AzureBoardsConfigSchema.safeParse({ ...good, tokenEnv: 'abc123-secret.value' }).success).toBe(
      false,
    );
  });

  test.each(["O'Brien", 'a\nb', 'x/y', ''])('refuses the project name %j', (project) => {
    expect(AzureBoardsConfigSchema.safeParse({ ...good, project }).success).toBe(false);
  });

  test('a project name with a space is fine', () => {
    expect(AzureBoardsConfigSchema.parse({ ...good, project: 'Claims Project' }).project).toBe(
      'Claims Project',
    );
  });

  test('a state map must name stages, once each ignoring case', () => {
    expect(AzureBoardsConfigSchema.safeParse({ ...good, statusMap: { New: 'nonsense' } }).success).toBe(
      false,
    );
    expect(
      AzureBoardsConfigSchema.safeParse({ ...good, statusMap: { New: 'proposed', new: 'committed' } })
        .success,
    ).toBe(false);
    expect(AzureBoardsConfigSchema.safeParse({ ...good, statusMap: {} }).success).toBe(false);
    expect(AzureBoardsConfigSchema.parse({ ...good, statusMap: { New: 'selected' } }).statusMap).toEqual({
      New: 'being-sliced',
    });
  });

  test('unknown settings and the Jira-only moves and authoring are refused', () => {
    expect(AzureBoardsConfigSchema.safeParse({ ...good, bogus: 1 }).success).toBe(false);
    expect(AzureBoardsConfigSchema.safeParse({ ...good, moves: { enabled: true } }).success).toBe(false);
    expect(AzureBoardsConfigSchema.safeParse({ ...good, authoring: { enabled: true } }).success).toBe(false);
  });

  test('the token is read from the environment, and a missing one names only the variable', () => {
    expect(readAzureBoardsCredentials({ tokenEnv: 'AZ_TOKEN' }, { AZ_TOKEN: 'abc' })).toEqual({
      token: 'abc',
    });
    expect(() => readAzureBoardsCredentials({ tokenEnv: 'AZ_TOKEN' }, {})).toThrow(AzureBoardsConfigError);
    expect(() => readAzureBoardsCredentials({ tokenEnv: 'AZ_TOKEN' }, {})).toThrow(/AZ_TOKEN/);
  });
});
