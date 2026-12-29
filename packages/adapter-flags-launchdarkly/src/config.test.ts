import { describe, expect, it } from 'vitest';
import { LaunchDarklyConfigError, LaunchDarklyConfigSchema, readLaunchDarklyToken } from './config.js';

const ok = { kind: 'launchdarkly', tokenEnv: 'EXAMPLE_LD_TOKEN', projectKey: 'example-project' } as const;

describe('the LaunchDarkly settings', () => {
  it('fills in the address, the environment and the timeout', () => {
    expect(LaunchDarklyConfigSchema.parse(ok)).toMatchObject({
      baseUrl: 'https://app.launchdarkly.com',
      environment: 'production',
      timeoutMs: 15_000,
    });
  });

  it('keeps only the origin of an address, and refuses anything that is not plain https', () => {
    expect(
      LaunchDarklyConfigSchema.parse({ ...ok, baseUrl: 'https://app.eu.launchdarkly.com' }).baseUrl,
    ).toBe('https://app.eu.launchdarkly.com');
    for (const baseUrl of [
      'http://app.launchdarkly.com',
      'https://user:pass@app.launchdarkly.com',
      'https://app.launchdarkly.com/api',
      'https://app.launchdarkly.com/?x=1',
      'not a url',
    ]) {
      expect(LaunchDarklyConfigSchema.safeParse({ ...ok, baseUrl }).success).toBe(false);
    }
  });

  it('refuses a token written where its name belongs, and a key that is not a key', () => {
    expect(LaunchDarklyConfigSchema.safeParse({ ...ok, tokenEnv: 'api-1234-abcd-5678' }).success).toBe(false);
    expect(LaunchDarklyConfigSchema.safeParse({ ...ok, projectKey: 'has space' }).success).toBe(false);
    expect(LaunchDarklyConfigSchema.safeParse({ ...ok, environment: '../x' }).success).toBe(false);
    expect(LaunchDarklyConfigSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('names the variable, never a value, when the secret is not set', () => {
    expect(() => readLaunchDarklyToken(ok, {})).toThrow(LaunchDarklyConfigError);
    expect(() => readLaunchDarklyToken(ok, { EXAMPLE_LD_TOKEN: '  ' })).toThrow(
      /EXAMPLE_LD_TOKEN is not set/,
    );
    expect(readLaunchDarklyToken(ok, { EXAMPLE_LD_TOKEN: ' tok ' })).toBe('tok');
  });
});
