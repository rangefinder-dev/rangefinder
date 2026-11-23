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

const { tokenEnv: _token, ...noToken } = base;
const app = { appId: '123456', privateKeyEnv: 'GH_APP_KEY' };

test('a GitHub App can be named instead of a token', () => {
  const parsed = GitHubConfigSchema.parse({ ...noToken, app: { ...app, installationId: '7890123' } });
  expect(parsed.tokenEnv).toBeUndefined();
  expect(parsed.app).toEqual({ appId: '123456', installationId: '7890123', privateKeyEnv: 'GH_APP_KEY' });
  expect(GitHubConfigSchema.parse({ ...noToken, app }).app?.installationId).toBeNull();
});

test('the app id may be the number or the client id, and YAML may have read either id as a number', () => {
  expect(
    GitHubConfigSchema.parse({ ...noToken, app: { ...app, appId: 'Iv23liAbCdEfGhIjKlMn' } }).app,
  ).toMatchObject({ appId: 'Iv23liAbCdEfGhIjKlMn' });
  expect(
    GitHubConfigSchema.parse({ ...noToken, app: { ...app, appId: 123456, installationId: 7890123 } }).app,
  ).toMatchObject({ appId: '123456', installationId: '7890123' });
});

test('exactly one of tokenEnv and app must be given', () => {
  expect(messages(noToken)).toEqual([
    'tokenEnv: give either tokenEnv (a ready-made token) or app (a GitHub App); neither is set',
  ]);
  expect(messages({ ...base, app })).toEqual([
    'app: give either tokenEnv (a ready-made token) or app (a GitHub App), not both',
  ]);
});

test('the app key is named by exactly one variable: the key itself, or the path of its file', () => {
  expect(messages({ ...noToken, app: { appId: '1' } })).toEqual([
    'app.privateKeyEnv: give either privateKeyEnv (the key) or privateKeyFileEnv (the path of the .pem file); neither is set',
  ]);
  expect(messages({ ...noToken, app: { ...app, privateKeyFileEnv: 'GH_APP_KEY_FILE' } })).toEqual([
    'app.privateKeyFileEnv: give either privateKeyEnv (the key) or privateKeyFileEnv (the path of the .pem file), not both',
  ]);
  expect(
    GitHubConfigSchema.parse({ ...noToken, app: { appId: '1', privateKeyFileEnv: 'GH_APP_KEY_FILE' } }).app,
  ).toEqual({ appId: '1', installationId: null, privateKeyFileEnv: 'GH_APP_KEY_FILE' });
});

test('a secret pasted into the app settings is refused without being echoed', () => {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEsecretsecret\n-----END RSA PRIVATE KEY-----';
  const clientSecret = '0123456789abcdef0123456789abcdef01234567';
  for (const [input, expected] of [
    [
      { ...app, privateKeyEnv: pem },
      'app.privateKeyEnv: must be the name of an environment variable, not the secret itself',
    ],
    [{ ...app, appId: clientSecret }, 'app.appId: must be the app id (a number) or its client id (Iv...)'],
    [{ ...app, installationId: 'abc' }, 'app.installationId: must be the installation id, a number'],
  ] as const) {
    expect(messages({ ...noToken, app: input })).toEqual([expected]);
    const error = JSON.stringify(GitHubConfigSchema.safeParse({ ...noToken, app: input }).error);
    expect(error).not.toContain('MIIEsecretsecret');
    expect(error).not.toContain(clientSecret);
  }
  expect(messages({ ...noToken, app: { ...app, clientSecret: 'x' } }).join()).toMatch(/Unrecognized key/);
});

test('with an app, the login is always the app’s own: one written in the config is refused', () => {
  const result = GitHubConfigSchema.safeParse({ ...noToken, app, login: 'some-human' });
  expect(result.success).toBe(false);
  expect(JSON.stringify(result.error?.issues)).toMatch(/"path":\["login"\]/);
  // With a token it is still allowed: an installation token cannot say who it is.
  expect(GitHubConfigSchema.safeParse({ ...base, login: 'my-app[bot]' }).success).toBe(true);
});

test('one installation id cannot serve repos under several owners', () => {
  const result = GitHubConfigSchema.safeParse({
    ...noToken,
    app: { ...app, installationId: '77' },
    repos: ['insurer/claims-service', 'Partner/ios-app'],
  });
  expect(result.success).toBe(false);
  expect(JSON.stringify(result.error?.issues)).toMatch(/"path":\["app","installationId"\]/);
  // The same owner in another letter case is one owner.
  expect(
    GitHubConfigSchema.safeParse({
      ...noToken,
      app: { ...app, installationId: '77' },
      repos: ['insurer/claims-service', 'Insurer/ios-app'],
    }).success,
  ).toBe(true);
});
