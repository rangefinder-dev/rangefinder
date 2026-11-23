import { expect, test } from 'vitest';
import { ApiAgentConfigError, ApiAgentConfigSchema, apiBaseUrl, apiTokenLimitField } from './config.js';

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

test('the address is kept as its origin and path, with nothing odd let through', () => {
  const kept = (baseUrl: string) => ApiAgentConfigSchema.parse({ ...compatible, baseUrl }).baseUrl;
  expect(kept('https://Gateway.Example:443/v1///')).toBe('https://gateway.example/v1');
  expect(kept('https://gateway.example')).toBe('https://gateway.example');
  expect(kept('https://gateway.example/a/../v1')).toBe('https://gateway.example/v1');
  expect(kept('http://[::1]:8000/v1/')).toBe('http://[::1]:8000/v1');
  for (const baseUrl of [
    ' https://gateway.example/v1',
    'https://gateway.example/v1 ',
    'https://gateway.example/v1\n',
    'https://gateway.example/a b',
    'https://gate\tway.example/v1',
    'https://gateway.example/v1\u0000',
    'https://secret-pass@gateway.example/v1',
    'https://gateway.example/@secret-pass',
    'https://gateway.example\\@evil.example/v1',
    'https:\\\\gateway.example\\v1',
  ]) {
    const said = problems({ ...compatible, baseUrl });
    expect(said, JSON.stringify(baseUrl)).toMatch(/^baseUrl: /);
    expect(said).not.toContain('secret-pass');
  }
});

test('an address that already ends in the request’s own path is refused, naming the setting', () => {
  for (const baseUrl of [
    'https://gateway.example/v1/chat/completions',
    'https://gateway.example/v1/chat/completions/',
    'https://gateway.example/v1/Chat/Completions',
  ]) {
    expect(problems({ ...compatible, baseUrl }), baseUrl).toMatch(
      /^baseUrl: .*agent\.baseUrl.*\/chat\/completions/,
    );
  }
  for (const baseUrl of [
    'https://api.anthropic.com/v1',
    'https://api.anthropic.com/v1/',
    'https://api.anthropic.com/v1/messages',
    'https://proxy.example/anthropic/V1/Messages',
  ]) {
    expect(problems({ ...anthropic, baseUrl }), baseUrl).toMatch(/^baseUrl: .*agent\.baseUrl.*\/v1/);
  }
  // Each ending is only wrong for the API that adds it.
  expect(problems({ ...compatible, baseUrl: 'https://gateway.example/v1' })).toBe('');
  expect(problems({ ...anthropic, baseUrl: 'https://proxy.example/v1/chat/completions' })).toBe('');
  expect(problems({ ...anthropic, baseUrl: 'https://proxy.example/v1beta' })).toBe('');
});

test('the name of the token limit can be chosen for openai-compatible, and only there', () => {
  expect(ApiAgentConfigSchema.parse(compatible).tokenLimitField).toBeUndefined();
  expect(apiTokenLimitField(ApiAgentConfigSchema.parse(compatible))).toBe('max_tokens');
  const newer = ApiAgentConfigSchema.parse({ ...compatible, tokenLimitField: 'max_completion_tokens' });
  expect(apiTokenLimitField(newer)).toBe('max_completion_tokens');
  expect(problems({ ...compatible, tokenLimitField: 'max_output_tokens' })).toMatch(/^tokenLimitField: /);
  expect(problems({ ...anthropic, tokenLimitField: 'max_tokens' })).toMatch(
    /^tokenLimitField: .*openai-compatible/,
  );
  expect(apiTokenLimitField(ApiAgentConfigSchema.parse(anthropic))).toBe('max_tokens');
});

test('a missing or malformed key is named by its variable, in words that fit a sentence once', () => {
  const missing = new ApiAgentConfigError('MODEL_KEY', 'is not set');
  expect(missing.message).toBe('The environment variable MODEL_KEY is not set.');
  expect(missing).toMatchObject({ variable: 'MODEL_KEY', problem: 'is not set' });
});
