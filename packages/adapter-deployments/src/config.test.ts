import { describe, expect, test } from 'vitest';
import {
  DeploymentsConfigError,
  GitHubDeploymentsConfigSchema,
  GitLabDeploymentsConfigSchema,
  readDeploymentsToken,
} from './config.js';

describe('GitHub deployments config', () => {
  const ok = { kind: 'github', tokenEnv: 'DEPLOY_TOKEN', repos: ['acme/service'] };

  test('defaults: github.com, production, and a bounded read', () => {
    const config = GitHubDeploymentsConfigSchema.parse(ok);
    expect(config.apiUrl).toBe('https://api.github.com');
    expect(config.productionEnvironments).toEqual(['production']);
    expect(config.maxPerRepo).toBe(100);
  });

  test('a GitHub Enterprise address is an origin, with https and no credentials', () => {
    expect(GitHubDeploymentsConfigSchema.parse({ ...ok, apiUrl: 'https://api.ghe.example' }).apiUrl).toBe(
      'https://api.ghe.example',
    );
    for (const apiUrl of [
      'http://api.ghe.example',
      'https://u:p@api.ghe.example',
      'https://x.example/api/v3',
    ]) {
      expect(GitHubDeploymentsConfigSchema.safeParse({ ...ok, apiUrl }).success, apiUrl).toBe(false);
    }
  });

  test('a token pasted where its name goes is refused, and repositories may not repeat', () => {
    expect(GitHubDeploymentsConfigSchema.safeParse({ ...ok, tokenEnv: 'ghp_abc123/def' }).success).toBe(
      false,
    );
    expect(
      GitHubDeploymentsConfigSchema.safeParse({ ...ok, repos: ['acme/service', 'ACME/Service'] }).success,
    ).toBe(false);
    expect(GitHubDeploymentsConfigSchema.safeParse({ ...ok, repos: [] }).success).toBe(false);
  });

  test('production environments are names, and an unknown setting is refused', () => {
    expect(
      GitHubDeploymentsConfigSchema.parse({ ...ok, productionEnvironments: ['prod', 'live'] })
        .productionEnvironments,
    ).toEqual(['prod', 'live']);
    expect(GitHubDeploymentsConfigSchema.safeParse({ ...ok, productionEnvironments: [''] }).success).toBe(
      false,
    );
    expect(GitHubDeploymentsConfigSchema.safeParse({ ...ok, token: 'x' }).success).toBe(false);
  });
});

describe('GitLab deployments config', () => {
  const ok = { kind: 'gitlab', tokenEnv: 'DEPLOY_TOKEN', repos: ['acme/platform/service'] };

  test('gitlab.com by default, and a self-managed address must end in /api/v4', () => {
    expect(GitLabDeploymentsConfigSchema.parse(ok).baseUrl).toBe('https://gitlab.com/api/v4');
    expect(
      GitLabDeploymentsConfigSchema.parse({ ...ok, baseUrl: 'https://git.example/gitlab/api/v4/' }).baseUrl,
    ).toBe('https://git.example/gitlab/api/v4');
    for (const baseUrl of [
      'https://git.example',
      'http://git.example/api/v4',
      'https://git.example/api/v4?x=1',
    ]) {
      expect(GitLabDeploymentsConfigSchema.safeParse({ ...ok, baseUrl }).success, baseUrl).toBe(false);
    }
  });
});

test('a missing token names the variable and nothing else', () => {
  expect(() => readDeploymentsToken({ tokenEnv: 'DEPLOY_TOKEN' }, {})).toThrow(
    new DeploymentsConfigError('The environment variable DEPLOY_TOKEN is not set.', 'tokenEnv'),
  );
  expect(readDeploymentsToken({ tokenEnv: 'DEPLOY_TOKEN' }, { DEPLOY_TOKEN: 'abc' })).toBe('abc');
});
