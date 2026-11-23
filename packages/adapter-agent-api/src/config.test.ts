import { expect, test } from 'vitest';
import { ApiAgentConfigSchema, apiBaseUrl } from './config.js';

const anthropic = { kind: 'api', provider: 'anthropic', model: 'some-model', apiKeyEnv: 'MODEL_KEY' };
const compatible = { ...anthropic, provider: 'openai-compatible', baseUrl: 'https://gateway.example/v1' };
const problems = (value: unknown) =>
  (ApiAgentConfigSchema.safeParse(value).error?.issues ?? [])
    .map((i) => `${i.path.join('.')}: ${i.message}`)
    .join('; ');

test('the least a config can say, with its defaults', () => {
  const parsed = ApiAgentConfigSchema.parse(anthropic);
  expect(parsed).toMatchObject({ maxOutputTokens: 4000, timeoutMs: 120_000 });
  expect(apiBaseUrl(parsed)).toBe('https://api.anthropic.com');
});

test('no model is guessed', () => {
  const { model: _, ...rest } = anthropic;
  expect(problems(rest)).toMatch(/^model: /);
  expect(problems({ ...anthropic, model: '' })).toMatch(/^model: /);
  expect(problems({ ...anthropic, model: 'two\nlines' })).toMatch(/^model: /);
});

test('an openai-compatible API has no usual address, so one must be given', () => {
  const { baseUrl: _, ...rest } = compatible;
  expect(problems(rest)).toMatch(/baseUrl: is required for openai-compatible/);
  expect(apiBaseUrl(ApiAgentConfigSchema.parse(compatible))).toBe('https://gateway.example/v1');
});

test('a trailing slash on the address is of no account', () => {
  const parsed = ApiAgentConfigSchema.parse({ ...compatible, baseUrl: 'https://gateway.example/v1/' });
  expect(apiBaseUrl(parsed)).toBe('https://gateway.example/v1');
});

test('the address must be https, except for a model server on this machine', () => {
  for (const baseUrl of ['http://127.0.0.1:8000/v1', 'http://localhost:11434/v1', 'http://[::1]:8000/v1']) {
    expect(ApiAgentConfigSchema.safeParse({ ...compatible, baseUrl }).success, baseUrl).toBe(true);
  }
  for (const baseUrl of [
    'http://gateway.example/v1',
    'http://localhost.evil.example/v1',
    'http://127.0.0.1.evil.example/v1',
    'ftp://gateway.example',
    'not a url',
    'https://user:secret-pass@gateway.example/v1',
    'https://gateway.example/v1?api-key=secret-pass',
    'https://gateway.example/v1#part',
  ]) {
    const said = problems({ ...compatible, baseUrl });
    expect(said, baseUrl).toMatch(/^baseUrl: /);
    // What was given may hold a credential, so it is never repeated.
    expect(said).not.toContain('secret-pass');
  }
});

test('the key is named by its variable: a pasted key is refused and not repeated', () => {
  const said = problems({ ...anthropic, apiKeyEnv: 'sk-ant-PASTED-KEY-123' });
  expect(said).toMatch(/apiKeyEnv: must be the name of an environment variable/);
  expect(said).not.toContain('PASTED');
});

test('the answer’s length and the time limit are bounded', () => {
  expect(ApiAgentConfigSchema.safeParse({ ...anthropic, maxOutputTokens: 255 }).success).toBe(false);
  expect(ApiAgentConfigSchema.safeParse({ ...anthropic, maxOutputTokens: 32_001 }).success).toBe(false);
  expect(ApiAgentConfigSchema.safeParse({ ...anthropic, maxOutputTokens: 32_000 }).success).toBe(true);
  expect(ApiAgentConfigSchema.safeParse({ ...anthropic, timeoutMs: 0 }).success).toBe(false);
  expect(ApiAgentConfigSchema.safeParse({ ...anthropic, timeoutMs: 900_001 }).success).toBe(false);
});

test('unknown settings and unknown providers are refused', () => {
  expect(problems({ ...anthropic, temperature: 1 })).toMatch(/temperature/);
  expect(ApiAgentConfigSchema.safeParse({ ...anthropic, provider: 'bedrock' }).success).toBe(false);
});
