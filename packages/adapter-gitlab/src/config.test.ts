import { expect, test } from 'vitest';
import { GitLabConfigError, GitLabConfigSchema, readGitLabToken } from './config.js';

const base = { kind: 'gitlab', tokenEnv: 'GITLAB_TOKEN', repos: ['group/project'] };
const parse = (extra: Record<string, unknown> = {}) => GitLabConfigSchema.safeParse({ ...base, ...extra });

test('a minimal config reads, with gitlab.com and the defaults', () => {
  const config = GitLabConfigSchema.parse(base);
  expect(config.baseUrl).toBe('https://gitlab.com/api/v4');
  expect(config.login).toBeNull();
  expect(config.timeoutMs).toBe(15_000);
});

test('a self-managed address is kept, with its own path, and a trailing slash is dropped', () => {
  expect(parse({ baseUrl: 'https://git.example/api/v4/' }).data?.baseUrl).toBe('https://git.example/api/v4');
  expect(parse({ baseUrl: 'https://git.example/gitlab/api/v4' }).data?.baseUrl).toBe(
    'https://git.example/gitlab/api/v4',
  );
});

test('an address that could send the token somewhere it should not go is refused', () => {
  for (const baseUrl of [
    'http://git.example/api/v4',
    'https://user:pass@git.example/api/v4',
    'https://git.example/api/v4?x=1',
    'https://git.example/api/v4#x',
    'https://git.example/',
    'https://git.example/api/v3',
    'https://git.example/x/../api/v4/..',
    'not a url',
  ]) {
    expect(parse({ baseUrl }).success, baseUrl).toBe(false);
  }
});

test('tokenEnv is a variable NAME: a token pasted there is refused unseen', () => {
  const pasted = 'glpat-abcdefghij1234567890';
  const result = parse({ tokenEnv: pasted });
  expect(result.success).toBe(false);
  expect(JSON.stringify(result.error?.issues)).not.toContain(pasted);
  expect(parse({ tokenEnv: undefined }).success).toBe(false);
});

test('projects are group/project or group/subgroup/project, at least one, with no repeats whatever the case', () => {
  expect(parse({ repos: ['group/sub/deeper/project'] }).success).toBe(true);
  expect(parse({ repos: [] }).success).toBe(false);
  expect(parse({ repos: ['project'] }).success).toBe(false);
  expect(parse({ repos: ['a/b', 'A/B'] }).success).toBe(false);
  for (const repo of ['a/../b', 'a/./b', '/a/b', 'a/b/', 'a//b', 'a/b c', 'a/b%2Fc', 'a/b?x', 'a\\b/c']) {
    expect(parse({ repos: [repo] }).success, repo).toBe(false);
  }
});

test('an unknown setting is refused, so a misspelt one is not ignored', () => {
  expect(parse({ apiUrl: 'https://gitlab.com' }).success).toBe(false);
});

test('the token is read from the environment, and a variable not set is named without a value', () => {
  const config = GitLabConfigSchema.parse(base);
  expect(readGitLabToken(config, { GITLAB_TOKEN: 'abc' })).toBe('abc');
  expect(() => readGitLabToken(config, {})).toThrow(GitLabConfigError);
  expect(() => readGitLabToken(config, { GITLAB_TOKEN: '' })).toThrow(/GITLAB_TOKEN is not set/);
});
