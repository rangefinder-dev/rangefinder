import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type SourceControlSeed, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { GitHubConfigError, GitHubConfigSchema, readGitHubCredentials } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';
import { ELSEWHERE, type FakeApp, fakeGitHub, TOKEN } from './test-support/fake-github.js';

// Made here, each run. No key is ever kept in a file of this repository.
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = pair.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const STRANGER_PEM = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();
/** Something only the key holds: the middle of its text. */
const KEY_BODY = PEM.split('\n')[5] ?? 'missing';

const REPO = 'insurer/claims-service';
const START = new Date('2026-11-23T00:00:00.000Z');
const MINUTE = 60_000;

const fakeApp = (overrides: Partial<FakeApp> = {}): FakeApp => ({
  id: '123456',
  clientId: 'Iv23liAbCdEfGhIjKlMn',
  slug: 'rangefinder-lens',
  publicKey: pair.publicKey,
  installations: { insurer: 77 },
  ...overrides,
});

function make(
  given: {
    app?: Partial<FakeApp>;
    config?: Record<string, unknown>;
    appConfig?: Record<string, unknown>;
    pem?: string;
    seed?: SourceControlSeed;
  } = {},
) {
  const seed = given.seed ?? sampleSourceControl();
  const clock = { at: START.getTime() };
  const now = () => new Date(clock.at);
  const github = fakeGitHub(seed, { pageSize: 100, app: fakeApp(given.app), now });
  const config = GitHubConfigSchema.parse({
    kind: 'github',
    app: { appId: '123456', privateKeyEnv: 'GH_APP_KEY', ...given.appConfig },
    repos: seed.repos.map((r) => r.repo),
    ...given.config,
  });
  const sourceControl = new GitHubSourceControl(
    config,
    { privateKey: given.pem ?? PEM },
    { fetch: github.fetch, now },
  );
  const paths = () => github.calls.map((c) => `${c.method} ${c.path}`);
  return { github, sourceControl, clock, paths, config };
}

async function causeOf(call: Promise<unknown>): Promise<string> {
  const error = await call.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PortUnavailableError);
  expect((error as PortUnavailableError).port).toBe('source-control');
  return ((error as PortUnavailableError).cause as Error).message;
}

const claims = (authorization: string | undefined): Record<string, unknown> =>
  JSON.parse(Buffer.from((authorization ?? '').split('.')[1] ?? '', 'base64url').toString('utf8'));

/** The sample with its second repository moved to another owner. */
function twoOwners(): SourceControlSeed {
  const seed = sampleSourceControl();
  const second = seed.repos[1];
  if (!second) throw new Error('the sample has fewer than two repos');
  second.repo = 'partner/ios-app';
  return seed;
}

describe('acting as a GitHub App', () => {
  test('finds the installation, mints a token for it and reads with that token', async () => {
    const { github, sourceControl, paths } = make();
    expect(await sourceControl.getPullRequest(REPO, 42)).toMatchObject({ number: 42 });
    expect(paths()).toEqual([
      'GET /repos/insurer/claims-service/installation',
      'POST /app/installations/77/access_tokens',
      'GET /repos/insurer/claims-service/pulls/42',
    ]);
    expect(github.calls[2]?.headers.authorization).toBe(`Bearer ${github.minted[0]?.token}`);
    // The app's own requests carry the house headers too, and nothing in a body.
    expect(github.calls[1]).toMatchObject({
      body: undefined,
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'rangefinder',
      },
    });
  });

  test('the signed claim names the app, starts a minute ago and lasts nine minutes', async () => {
    const { github, sourceControl } = make();
    await sourceControl.getPullRequest(REPO, 42);
    const seconds = START.getTime() / 1000;
    for (const call of github.calls.slice(0, 2)) {
      expect(claims(call.headers.authorization)).toEqual({
        iss: '123456',
        iat: seconds - 60,
        exp: seconds + 540,
      });
    }
  });

  test('the client id works as the issuer', async () => {
    const { sourceControl } = make({ appConfig: { appId: 'Iv23liAbCdEfGhIjKlMn' } });
    expect(await sourceControl.getPullRequest(REPO, 42)).toMatchObject({ number: 42 });
  });

  test('a configured installation is used without being looked up', async () => {
    const { sourceControl, paths } = make({ appConfig: { installationId: '77' } });
    await sourceControl.getPullRequest(REPO, 42);
    expect(paths()).toEqual([
      'POST /app/installations/77/access_tokens',
      'GET /repos/insurer/claims-service/pulls/42',
    ]);
  });

  test('the token is kept: later calls neither look up nor mint again', async () => {
    const { github, sourceControl, paths } = make();
    await sourceControl.getPullRequest(REPO, 42);
    await sourceControl.listChangedFiles(REPO, 42);
    await sourceControl.getPullRequest('insurer/ios-app', 7);
    expect(github.minted).toHaveLength(1);
    expect(paths().filter((p) => p.endsWith('/installation'))).toHaveLength(1);
  });

  test('callers at the same moment share one lookup and one mint', async () => {
    const { github, sourceControl, paths } = make();
    await Promise.all([
      sourceControl.getPullRequest(REPO, 42),
      sourceControl.getDiff(REPO, 42),
      sourceControl.listChangedFiles(REPO, 42),
      sourceControl.checkRepo('insurer/ios-app'),
      sourceControl.whoAmI(),
    ]);
    expect(github.minted).toHaveLength(1);
    expect(paths().filter((p) => p.endsWith('/installation'))).toHaveLength(1);
  });

  test('the token is renewed once it is within five minutes of expiring, and not before', async () => {
    const { github, sourceControl, clock } = make();
    await sourceControl.getPullRequest(REPO, 42);
    clock.at = START.getTime() + 54 * MINUTE;
    await sourceControl.getPullRequest(REPO, 42);
    expect(github.minted).toHaveLength(1);
    clock.at = START.getTime() + 55 * MINUTE;
    await sourceControl.getPullRequest(REPO, 42);
    expect(github.minted).toHaveLength(2);
    expect(github.calls.at(-1)?.headers.authorization).toBe(`Bearer ${github.minted[1]?.token}`);
    // The installation itself is not looked up again.
    expect(github.calls.filter((c) => c.path.endsWith('/installation'))).toHaveLength(1);
  });

  test.each([
    ['already past', '2020-01-01T00:00:00Z'],
    ['absurdly far off', '9999-12-31T00:00:00Z'],
  ])(
    'an expiry that is %s neither mints on every call nor keeps the token for ever',
    async (_name, expires) => {
      const { github, sourceControl, clock } = make();
      github.expiresAt = expires;
      await sourceControl.getPullRequest(REPO, 42);
      await sourceControl.getPullRequest(REPO, 42);
      await sourceControl.getPullRequest(REPO, 42);
      // Kept for a short while whatever it says, so a wrong clock costs a mint a minute, not one a call.
      expect(github.minted).toHaveLength(1);
      // And never believed past the hour GitHub gives a token.
      clock.at = START.getTime() + 61 * MINUTE;
      await sourceControl.getPullRequest(REPO, 42);
      expect(github.minted).toHaveLength(2);
    },
  );

  test('a kept token that GitHub refuses is replaced once and the call tried again', async () => {
    const { github, sourceControl } = make();
    await sourceControl.getPullRequest(REPO, 42);
    github.revokeTokens();
    expect(await sourceControl.getPullRequest(REPO, 42)).toMatchObject({ number: 42 });
    expect(github.minted).toHaveLength(2);
    // The diff goes the same way as JSON.
    github.revokeTokens();
    expect((await sourceControl.getDiff(REPO, 42))?.text).toContain('diff --git');
    expect(github.minted).toHaveLength(3);
  });

  test('a refusal that a fresh token does not cure is reported after one retry, no more', async () => {
    const { github, sourceControl } = make();
    await sourceControl.getPullRequest(REPO, 42);
    github.refuseInstallationTokens();
    const before = github.calls.length;
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toBe('GitHub answered 401');
    expect(github.calls.slice(before).map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /repos/insurer/claims-service/pulls/42',
      'POST /app/installations/77/access_tokens',
      'GET /repos/insurer/claims-service/pulls/42',
    ]);
  });

  test('each owner has its own installation and its own token', async () => {
    const { github, sourceControl, paths } = make({
      seed: twoOwners(),
      app: { installations: { insurer: 77, partner: 88 } },
    });
    await sourceControl.getPullRequest(REPO, 42);
    await sourceControl.checkRepo('partner/ios-app');
    await sourceControl.checkRepo('insurer/android-app');
    expect(paths().filter((p) => !p.includes('/pulls'))).toEqual([
      'GET /repos/insurer/claims-service/installation',
      'POST /app/installations/77/access_tokens',
      'GET /repos/partner/ios-app/installation',
      'POST /app/installations/88/access_tokens',
    ]);
    expect(github.minted.map((m) => m.installationId)).toEqual([77, 88]);
    expect(await sourceControl.installationFor('Partner/iOS-App')).toEqual({
      owner: 'partner',
      installationId: '88',
    });
    expect(await sourceControl.installationFor('stranger/repo')).toBeNull();
  });

  test('a repository off the allow-list costs no request at all, not even a lookup', async () => {
    const { github, sourceControl } = make();
    expect(await sourceControl.getPullRequest('stranger/repo', 1)).toBeNull();
    expect(github.calls).toHaveLength(0);
  });
});

describe('the login comments are written as', () => {
  test('is the app’s slug with [bot], asked once', async () => {
    const { sourceControl, paths } = make();
    expect(await sourceControl.whoAmI()).toBe('rangefinder-lens[bot]');
    expect(await sourceControl.whoAmI()).toBe('rangefinder-lens[bot]');
    expect(paths()).toEqual(['GET /app']);
  });

  test('a login cannot be written beside an app: the app is asked who it is', () => {
    expect(() => make({ config: { login: 'other[bot]' } })).toThrow();
  });

  test('its own comments are recognised by that login', async () => {
    const seed = sampleSourceControl();
    seed.account = 'rangefinder-lens[bot]';
    const { sourceControl } = make({ seed });
    const actor = { id: 'u-1', name: 'Ada Lovelace', email: 'ada@insurer.example' };
    const input = { marker: 'rangefinder:summary', body: 'Summary.', actor };
    expect(await sourceControl.upsertSummaryComment(REPO, 42, input)).toMatchObject({ created: true });
    expect(await sourceControl.upsertSummaryComment(REPO, 42, input)).toMatchObject({ created: false });
    expect((await sourceControl.listIssueComments(REPO, 42))?.at(-1)?.own).toBe(true);
  });

  test('a slug that could not be a login is not trusted', async () => {
    const { sourceControl } = make({ app: { slug: 'not a slug\n[bot]' } });
    expect(await causeOf(sourceControl.whoAmI())).toMatch(/shape/);
  });
});

describe('when the app cannot authenticate', () => {
  test('a key GitHub does not know is said in words, and not retried', async () => {
    const { github, sourceControl } = make({ pem: STRANGER_PEM });
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toBe(
      'GitHub refused the app’s key (401): check the app id and private key',
    );
    expect(github.calls).toHaveLength(1);
    expect(await causeOf(sourceControl.whoAmI())).toMatch(/refused the app’s key \(401\)/);
  });

  test('a wrong app id is refused the same way', async () => {
    const { sourceControl } = make({ appConfig: { appId: '999', installationId: '77' } });
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toMatch(/refused the app’s key \(401\)/);
  });

  test('an owner the app is not installed for is named', async () => {
    const { sourceControl } = make({ app: { installations: {} } });
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toBe(
      'the app is not installed where it can see insurer',
    );
  });

  test('a configured installation GitHub does not have is named', async () => {
    const { sourceControl } = make({ appConfig: { installationId: '5' } });
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toBe(
      'GitHub has no installation 5 of this app: check app.installationId',
    );
  });

  test('a failure is not remembered: the next call tries again', async () => {
    const { github, sourceControl } = make();
    github.failNext(500);
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toBe('GitHub answered 500');
    github.failNext(500);
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toBe('GitHub answered 500');
    expect(await sourceControl.getPullRequest(REPO, 42)).toMatchObject({ number: 42 });
  });

  test.each([
    [{ token: '', expires_at: '2026-11-23T01:00:00Z' }],
    [{ token: 'ghs_x', expires_at: 'soon' }],
    [{ token: 'ghs_x\r\nX-Injected: 1', expires_at: '2026-11-23T01:00:00Z' }],
    [{ token: 'x'.repeat(9000), expires_at: '2026-11-23T01:00:00Z' }],
    [[]],
  ])('a minted token in a shape that makes no sense is refused (%#)', async (body) => {
    const { github, sourceControl } = make({ appConfig: { installationId: '77' } });
    github.failNext({ status: 201, body });
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toMatch(/shape/);
  });

  test('rate limiting on the app’s own requests says when to come back', async () => {
    const { github, sourceControl } = make();
    github.failNext({ status: 429, headers: { 'retry-after': '30' } });
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toMatch(/limiting.*retry in 30 seconds/);
  });

  test('the app’s requests are never redirected and never wait for ever', async () => {
    const { github, sourceControl } = make({ config: { timeoutMs: 20 } });
    github.failNext('redirect');
    await causeOf(sourceControl.getPullRequest(REPO, 42));
    expect(github.calls.every((c) => c.origin !== ELSEWHERE)).toBe(true);
    github.failNext('hang');
    expect(await causeOf(sourceControl.getPullRequest(REPO, 42))).toMatch(/timed out/);
  });

  test('no error ever holds the key, the signed claim or a token', async () => {
    const { github, sourceControl } = make();
    const seen: string[] = [];
    const note = async (call: Promise<unknown>) => {
      const error = await call.then(
        () => null,
        (e: unknown) => e as Error,
      );
      seen.push(`${error?.message} ${(error?.cause as Error | undefined)?.message} ${error?.stack}`);
    };
    // Each of these fails the request with the address and the Authorization header in its message.
    github.failNext('network');
    await note(sourceControl.getPullRequest(REPO, 42));
    github.failNext(500);
    await note(sourceControl.whoAmI());
    await sourceControl.getPullRequest(REPO, 42);
    github.failNext({ status: 422, body: { message: `no: ${github.minted[0]?.token}` } });
    await note(sourceControl.getPullRequest(REPO, 42));
    expect(seen).toHaveLength(3);
    const all = seen.join('\n');
    expect(all).not.toContain(KEY_BODY);
    expect(all).not.toContain('ghs_');
    expect(all).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
    expect(all).toContain('[removed]');
  });
});

describe('the stand-in judges the claim as GitHub does', () => {
  const tryWith = async (skewMs: number) => {
    const seed = sampleSourceControl();
    const github = fakeGitHub(seed, { app: fakeApp(), now: () => START });
    const config = GitHubConfigSchema.parse({
      kind: 'github',
      app: { appId: '123456', privateKeyEnv: 'GH_APP_KEY' },
      repos: [REPO],
    });
    const sourceControl = new GitHubSourceControl(
      config,
      { privateKey: PEM },
      { fetch: github.fetch, now: () => new Date(START.getTime() + skewMs) },
    );
    return sourceControl.getPullRequest(REPO, 42);
  };

  test('a claim that expires more than ten minutes ahead, or has expired, is refused', async () => {
    expect(await tryWith(30_000)).toMatchObject({ number: 42 });
    expect(await causeOf(tryWith(2 * MINUTE))).toMatch(/refused the app’s key \(401\)/);
    expect(await causeOf(tryWith(-10 * MINUTE))).toMatch(/refused the app’s key \(401\)/);
  });
});

describe('reading the credentials', () => {
  const tokenConfig = GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'GH_TOKEN', repos: [REPO] });
  const appConfig = (app: Record<string, unknown>) =>
    GitHubConfigSchema.parse({ kind: 'github', app: { appId: '1', ...app }, repos: [REPO] });
  const refused = (work: () => unknown): GitHubConfigError => {
    try {
      work();
    } catch (error) {
      expect(error).toBeInstanceOf(GitHubConfigError);
      return error as GitHubConfigError;
    }
    throw new Error('nothing was refused');
  };

  test('a token comes from the variable named', () => {
    expect(readGitHubCredentials(tokenConfig, { GH_TOKEN: TOKEN })).toEqual({ token: TOKEN });
    const error = refused(() => readGitHubCredentials(tokenConfig, {}));
    expect(error.message).toBe('The environment variable GH_TOKEN is not set.');
    expect(error.setting).toBe('tokenEnv');
  });

  test('the key comes from the variable named, with \\n written out accepted as line breaks', () => {
    const config = appConfig({ privateKeyEnv: 'GH_APP_KEY' });
    expect(readGitHubCredentials(config, { GH_APP_KEY: PEM })).toEqual({ privateKey: PEM.trim() });
    // As it tends to arrive: in the quotes it was copied in, or with Windows line ends written out.
    for (const pasted of [`"${PEM.trim().split('\n').join('\\n')}"`, PEM.trim().split('\n').join('\\r\\n')]) {
      const key = readGitHubCredentials(config, { GH_APP_KEY: pasted });
      expect(() => new GitHubSourceControl(config, key)).not.toThrow();
    }
    const oneLine = PEM.trim().split('\n').join('\\n');
    expect(oneLine).not.toContain('\n');
    const read = readGitHubCredentials(config, { GH_APP_KEY: oneLine });
    expect(() => new GitHubSourceControl(config, read)).not.toThrow();
    const error = refused(() => readGitHubCredentials(config, {}));
    expect(error.message).toBe('The environment variable GH_APP_KEY is not set.');
    expect(error.setting).toBe('app.privateKeyEnv');
  });

  test('the key can come from a file whose path a variable holds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rangefinder-ghapp-'));
    const file = join(dir, 'app.pem');
    writeFileSync(file, PEM);
    const config = appConfig({ privateKeyFileEnv: 'GH_APP_KEY_FILE' });
    expect(readGitHubCredentials(config, { GH_APP_KEY_FILE: file })).toEqual({ privateKey: PEM });

    expect(refused(() => readGitHubCredentials(config, {})).message).toBe(
      'The environment variable GH_APP_KEY_FILE is not set.',
    );
    expect(
      refused(() => readGitHubCredentials(config, { GH_APP_KEY_FILE: join(dir, 'gone.pem') })).message,
    ).toBe('The file named by GH_APP_KEY_FILE could not be read (ENOENT).');
    expect(refused(() => readGitHubCredentials(config, { GH_APP_KEY_FILE: dir })).message).toBe(
      'The file named by GH_APP_KEY_FILE is not a regular file.',
    );
    const huge = join(dir, 'huge.pem');
    writeFileSync(huge, 'A'.repeat(100_000));
    expect(refused(() => readGitHubCredentials(config, { GH_APP_KEY_FILE: huge })).message).toBe(
      'The file named by GH_APP_KEY_FILE is too large to be a private key.',
    );
    // The key was pasted where the path belongs: refused, and not repeated.
    const pasted = refused(() => readGitHubCredentials(config, { GH_APP_KEY_FILE: PEM }));
    expect(pasted.message).not.toContain(KEY_BODY);
    expect(pasted.setting).toBe('app.privateKeyFileEnv');
  });

  test('something that is not a private key is refused when the adapter is built, unseen', () => {
    const config = appConfig({ privateKeyEnv: 'GH_APP_KEY' });
    const clientSecret = '0123456789abcdef0123456789abcdef01234567';
    const error = refused(() => new GitHubSourceControl(config, { privateKey: clientSecret }));
    expect(error.message).toBe(
      'GH_APP_KEY does not hold an RSA private key in PEM form. It is the .pem file GitHub gives you under "Private keys" on the app’s page; the client secret is not a key.',
    );
    expect(error.setting).toBe('app.privateKeyEnv');
    expect(`${error.message}${error.stack}`).not.toContain(clientSecret);
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    expect(refused(() => new GitHubSourceControl(config, { privateKey: ec })).message).toMatch(
      /RSA private key/,
    );
  });

  test('a key that is recognisably the wrong thing is named for what it is, from its first line alone', () => {
    const config = appConfig({ privateKeyFileEnv: 'GH_APP_KEY_FILE' });
    const BODY = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAABlwAAAAdzc2gtcn';
    const said = (label: string) => {
      const pem = `-----BEGIN ${label}-----\n${BODY}\n-----END ${label}-----\n`;
      const error = refused(() => new GitHubSourceControl(config, { privateKey: pem }));
      expect(error.setting).toBe('app.privateKeyFileEnv');
      expect(`${error.message}${error.stack}`).not.toContain(BODY);
      expect(error.message).toMatch(/^GH_APP_KEY_FILE does not hold an RSA private key in PEM form/);
      return error.message;
    };
    expect(said('OPENSSH PRIVATE KEY')).toBe(
      'GH_APP_KEY_FILE does not hold an RSA private key in PEM form: it is an OpenSSH key, the kind used for git over SSH, not the app’s key. ' +
        'The app’s key is the .pem file GitHub gives you under "Private keys" on the app’s page; the client secret is not a key.',
    );
    expect(said('PUBLIC KEY')).toContain(': it is a public key. ');
    expect(said('RSA PUBLIC KEY')).toContain(': it is a public key. ');
    expect(said('CERTIFICATE')).toContain(': it is a certificate. ');
    expect(said('ENCRYPTED PRIVATE KEY')).toContain(
      ': it is protected by a passphrase, which is not supported. ',
    );
    expect(said('EC PRIVATE KEY')).toContain(': it is not an RSA key. ');
    // A label that is not on the list is not repeated: it is whatever the file's author wrote.
    const unknown = said('SECRET sauce 42');
    expect(unknown).not.toContain('SECRET');
    expect(unknown).toBe(
      'GH_APP_KEY_FILE does not hold an RSA private key in PEM form. It is the .pem file GitHub gives you under "Private keys" on the app’s page; the client secret is not a key.',
    );
    // Blank lines and Windows line ends before the header change nothing.
    const padded = `\r\n\r\n-----BEGIN OPENSSH PRIVATE KEY-----\r\n${BODY}\r\n`;
    expect(refused(() => new GitHubSourceControl(config, { privateKey: padded })).message).toContain(
      'it is an OpenSSH key',
    );
    // Only the first line is read: a header further down is not looked for.
    const buried = `${BODY}\n-----BEGIN OPENSSH PRIVATE KEY-----\n`;
    expect(refused(() => new GitHubSourceControl(config, { privateKey: buried })).message).not.toContain(
      'OpenSSH',
    );
  });

  test('the credentials must be the kind the config asks for', () => {
    expect(() => new GitHubSourceControl(tokenConfig, { privateKey: PEM })).toThrow(GitHubConfigError);
    expect(() => new GitHubSourceControl(appConfig({ privateKeyEnv: 'K' }), { token: TOKEN })).toThrow(
      GitHubConfigError,
    );
  });
});
