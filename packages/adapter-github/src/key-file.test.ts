import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';

const asked: number[] = [];

// A file that reports itself as empty and then turns out not to be: what a file that grows between
// the measuring and the reading looks like, and what some special files look like all the time.
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    fstatSync: (fd: number) => {
      const stat = real.fstatSync(fd);
      Object.defineProperty(stat, 'size', { value: 0 });
      return stat;
    },
    readSync: (fd: number, buffer: Uint8Array, offset: number, length: number, position: null) => {
      asked.push(length);
      return real.readSync(fd, buffer, offset, length, position);
    },
    readFileSync: () => {
      throw new Error('the key file must not be read whole');
    },
  };
});

const { GitHubConfigSchema, readGitHubCredentials } = await import('./config.js');

const config = GitHubConfigSchema.parse({
  kind: 'github',
  app: { appId: '1', privateKeyFileEnv: 'GH_APP_KEY_FILE' },
  repos: ['insurer/claims-service'],
});
const LIMIT = 16_384;

test('the key file is read up to the limit and one byte more, however large it turns out to be', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rangefinder-keyfile-'));
  const huge = join(dir, 'grew.pem');
  writeFileSync(huge, 'A'.repeat(5_000_000));
  asked.length = 0;
  expect(() => readGitHubCredentials(config, { GH_APP_KEY_FILE: huge })).toThrow(
    'The file named by GH_APP_KEY_FILE is too large to be a private key.',
  );
  expect(asked.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(LIMIT + 1);
});

test('a file of exactly the limit is read whole, and a small one as it is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rangefinder-keyfile-'));
  const full = join(dir, 'full.pem');
  writeFileSync(full, 'B'.repeat(LIMIT));
  expect(readGitHubCredentials(config, { GH_APP_KEY_FILE: full })).toEqual({
    privateKey: 'B'.repeat(LIMIT),
  });
  const small = join(dir, 'small.pem');
  writeFileSync(small, 'not a key\n');
  expect(readGitHubCredentials(config, { GH_APP_KEY_FILE: small })).toEqual({ privateKey: 'not a key\n' });
});
