import { expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';

const base = { kind: 'github', tokenEnv: 'GITHUB_TOKEN', repos: ['insurer/claims-service'] };
const messages = (input: unknown) =>
  GitHubConfigSchema.safeParse(input).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];

test('the least that must be said, and the defaults it gets', () => {
  expect(GitHubConfigSchema.parse(base)).toEqual({
    kind: 'github',
    apiUrl: 'https://api.github.com',
    tokenEnv: 'GITHUB_TOKEN',
    login: null,
    repos: ['insurer/claims-service'],
    apiVersion: '2022-11-28',
    timeoutMs: 15_000,
    maxDiffBytes: 400_000,
    maxFileBytes: 256_000,
    maxChangedFiles: 1000,
    maxPullRequestsScanned: 300,
  });
});

test('unknown settings are rejected', () => {
  expect(messages({ ...base, token: 'x' }).join()).toMatch(/Unrecognized key/);
});

test('a pasted token is refused without being echoed', () => {
  const secret = 'ghp_abc123-DEF.456';
  const result = messages({ ...base, tokenEnv: secret });
  expect(result).toEqual(['tokenEnv: must be the name of an environment variable, not the secret itself']);
  expect(JSON.stringify(GitHubConfigSchema.safeParse({ ...base, tokenEnv: secret }).error)).not.toContain(
    secret,
  );
});

test('the API address must be https and an origin only', () => {
  expect(messages({ ...base, apiUrl: 'http://api.github.com' })).toEqual(['apiUrl: must use https']);
  expect(messages({ ...base, apiUrl: 'https://example.com/api/v3' })).toEqual([
    'apiUrl: must be the API address only, with no path',
  ]);
  expect(messages({ ...base, apiUrl: 'https://user:pw@api.github.com' })).toEqual([
    'apiUrl: must not contain credentials',
  ]);
  expect(messages({ ...base, apiUrl: 'nonsense' })).toEqual([
    'apiUrl: must be a URL such as https://api.github.com',
  ]);
  expect(GitHubConfigSchema.parse({ ...base, apiUrl: 'https://API.github.com/' }).apiUrl).toBe(
    'https://api.github.com',
  );
});

test('repos must be owner/name, at least one, each once', () => {
  expect(messages({ ...base, repos: [] })).toEqual(['repos: must list at least one repository']);
  for (const repo of [
    'claims-service',
    'insurer/claims/service',
    'insurer/..',
    'insurer/.',
    '../x',
    'ins urer/x',
    'insurer/x?y',
    '-x/y',
    'insurer/a%2Fb',
  ]) {
    expect(messages({ ...base, repos: [repo] })).toEqual([
      'repos.0: must be a repository such as owner/name',
    ]);
  }
  expect(messages({ ...base, repos: ['insurer/app', 'Insurer/App'] })).toEqual([
    'repos: Insurer/App is listed more than once (names ignore letter case)',
  ]);
  expect(GitHubConfigSchema.parse({ ...base, repos: ['a/b', 'my-org/my.repo_1'] }).repos).toHaveLength(2);
});

test('limits are bounded', () => {
  expect(messages({ ...base, timeoutMs: 0 })).toHaveLength(1);
  expect(messages({ ...base, maxDiffBytes: 10 })).toHaveLength(1);
  expect(messages({ ...base, maxDiffBytes: 50_000_000 })).toHaveLength(1);
  expect(messages({ ...base, maxFileBytes: 2_000_000 })).toHaveLength(1);
  expect(messages({ ...base, maxChangedFiles: 3001 })).toHaveLength(1);
  expect(messages({ ...base, apiVersion: 'latest' })).toHaveLength(1);
  expect(messages({ ...base, login: 'not a login' })).toEqual(['login: must be a GitHub login']);
  expect(GitHubConfigSchema.parse({ ...base, login: 'rangefinder[bot]' }).login).toBe('rangefinder[bot]');
});
