import { expect, test } from 'vitest';
import { CloudAgentsConfigSchema, isCloudAgentsUrl, isRepoUrl } from './config.js';

const base = { baseUrl: 'https://agents.example', tokenEnv: 'RF_CLOUD_TOKEN' };
const problems = (value: unknown) =>
  (CloudAgentsConfigSchema.safeParse(value).error?.issues ?? [])
    .map((i) => `${i.path.join('.')}: ${i.message}`)
    .join('; ');

test('the least a config can say, with its defaults', () => {
  expect(CloudAgentsConfigSchema.parse(base)).toMatchObject({
    baseUrl: 'https://agents.example',
    timeoutMs: 30_000,
    startTimeoutMs: 60_000,
    runTimeoutMs: 1_800_000,
  });
});

test('the address must be https, except for cloud-agents on this machine', () => {
  for (const baseUrl of ['http://127.0.0.1:8080', 'http://localhost:8080', 'http://[::1]:8080']) {
    expect(CloudAgentsConfigSchema.safeParse({ ...base, baseUrl }).success, baseUrl).toBe(true);
  }
  for (const baseUrl of [
    'http://agents.example',
    'http://localhost.evil.example',
    'http://127.0.0.1.evil.example',
    'ftp://agents.example',
    'agents.example',
    'https://user:pass@agents.example',
    'https://agents.example?token=x',
    'https://agents.example#x',
    'https://agents.example\\@evil.example',
    'https://agents.example/a b',
  ]) {
    expect(CloudAgentsConfigSchema.safeParse({ ...base, baseUrl }).success, baseUrl).toBe(false);
  }
});

test('a refused address is never repeated back in the problem', () => {
  expect(problems({ ...base, baseUrl: 'https://user:secretvalue@agents.example' })).not.toContain(
    'secretvalue',
  );
});

test('a trailing slash is of no account', () => {
  expect(CloudAgentsConfigSchema.parse({ ...base, baseUrl: 'https://agents.example/' }).baseUrl).toBe(
    'https://agents.example',
  );
});

test('the token is named by variable, so a token pasted in its place is refused unseen', () => {
  const pasted = 'rf_abcdefghijklmnopqrstuvwxyz-0123456789';
  const said = problems({ ...base, tokenEnv: pasted });
  expect(said).toMatch(/tokenEnv: /);
  expect(said).not.toContain(pasted);
  expect(problems({ ...base, token: pasted })).toMatch(/token/);
});

test('harness and model are one word each, and times are bounded', () => {
  expect(problems({ ...base, harness: 'two words' })).toMatch(/harness/);
  expect(problems({ ...base, model: '' })).toMatch(/model/);
  expect(problems({ ...base, timeoutMs: 0 })).toMatch(/timeoutMs/);
  expect(problems({ ...base, runTimeoutMs: 99_999_999 })).toMatch(/runTimeoutMs/);
});

test('repository addresses are https with no sign-in, even on this machine', () => {
  expect(isRepoUrl('https://github.com/acme/web')).toBe(true);
  for (const bad of [
    'http://github.com/acme/web',
    'https://u:p@github.com/acme/web',
    'https://github.com/',
    'https://github.com/acme/web?x=1',
    'git@github.com:acme/web.git',
  ]) {
    expect(isRepoUrl(bad), bad).toBe(false);
  }
  expect(isCloudAgentsUrl('https://agents.example')).toBe(true);
});
