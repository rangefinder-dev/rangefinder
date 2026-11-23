import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { ApiAgent } from './api-agent.js';
import { ApiAgentConfigSchema } from './config.js';

const KEY = 'sk-SECRET-key-VALUE-9876';

interface Call {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}
type Answer = Response | Error | (() => Response);

/** A stand-in for the model API: gives the answers in turn and keeps what it was sent. */
function api(...answers: Answer[]) {
  const calls: Call[] = [];
  const waits: number[] = [];
  const fetch_ = (async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const answer = answers[calls.length - 1] ?? answers.at(-1);
    if (answer instanceof Error) throw answer;
    if (typeof answer === 'function') return answer();
    return (answer as Response).clone();
  }) as typeof fetch;
  const sleep = async (ms: number) => {
    waits.push(ms);
  };
  return { calls, waits, options: { fetch: fetch_, sleep } };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const anthropic = (extra: Record<string, unknown> = {}) =>
  ApiAgentConfigSchema.parse({
    kind: 'api',
    provider: 'anthropic',
    model: 'some-model',
    apiKeyEnv: 'MODEL_KEY',
    ...extra,
  });
const compatible = (extra: Record<string, unknown> = {}) =>
  anthropic({ provider: 'openai-compatible', baseUrl: 'https://gateway.example/v1', ...extra });

const said = (text: string, stop = 'end_turn') => ({
  type: 'message',
  role: 'assistant',
  content: [{ type: 'text', text }],
  stop_reason: stop,
});
const chose = (content: unknown, finish = 'stop') => ({
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }],
});

async function why(run: Promise<unknown>): Promise<string> {
  const error = await run.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PortUnavailableError);
  expect((error as PortUnavailableError).port).toBe('agent');
  const cause = (error as Error).cause;
  // Nothing about the failure may carry the key, however it is looked at.
  expect(
    `${String(error)} ${String(cause)} ${JSON.stringify(error)} ${(cause as Error).stack}`,
  ).not.toContain(KEY);
  return (cause as Error).message;
}

test('anthropic: one request in the documented shape, and the text of the answer', async () => {
  const fake = api(json(said('the answer')));
  const result = await new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'a prompt' });
  expect(result).toEqual({ text: 'the answer' });
  expect(fake.calls).toHaveLength(1);
  const [call] = fake.calls;
  expect(call?.url).toBe('https://api.anthropic.com/v1/messages');
  expect(call?.init.method).toBe('POST');
  expect(call?.init.redirect).toBe('error');
  expect(call?.init.signal).toBeInstanceOf(AbortSignal);
  expect(call?.init.headers).toEqual({
    'x-api-key': KEY,
    'anthropic-version': '2023-06-01',
    'content-type': 'application/json',
  });
  expect(call?.body).toEqual({
    model: 'some-model',
    max_tokens: 4000,
    messages: [{ role: 'user', content: 'a prompt' }],
  });
});

test('anthropic: the text items are joined and the others passed over', async () => {
  const body = {
    content: [
      { type: 'thinking', thinking: 'hm' },
      { type: 'text', text: 'one ' },
      { type: 'tool_use', id: 'x', name: 'y', input: {} },
      { type: 'text', text: 'two' },
    ],
    stop_reason: 'end_turn',
  };
  const fake = api(json(body));
  expect((await new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p' })).text).toBe(
    'one two',
  );
});

test('anthropic: a base address of your own is used, with its path', async () => {
  const fake = api(json(said('ok')));
  const config = anthropic({ baseUrl: 'https://proxy.example/anthropic/', maxOutputTokens: 512 });
  await new ApiAgent(config, { apiKey: KEY }, fake.options).run({ prompt: 'p' });
  expect(fake.calls[0]?.url).toBe('https://proxy.example/anthropic/v1/messages');
  expect(fake.calls[0]?.body.max_tokens).toBe(512);
});

test('openai-compatible: one request in the documented shape, and the first choice', async () => {
  const fake = api(json(chose('the answer')));
  const result = await new ApiAgent(compatible(), { apiKey: KEY }, fake.options).run({ prompt: 'a prompt' });
  expect(result).toEqual({ text: 'the answer' });
  const [call] = fake.calls;
  expect(call?.url).toBe('https://gateway.example/v1/chat/completions');
  expect(call?.init.redirect).toBe('error');
  expect(call?.init.headers).toEqual({ Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' });
  expect(call?.body).toEqual({
    model: 'some-model',
    max_tokens: 4000,
    messages: [{ role: 'user', content: 'a prompt' }],
  });
});

test('an answer cut off at the limit is an outage: a cut answer cannot be validated', async () => {
  const cut = /^the answer was cut off at maxOutputTokens \(4000\)/;
  expect(
    await why(
      new ApiAgent(anthropic(), { apiKey: KEY }, api(json(said('half an ans', 'max_tokens'))).options).run({
        prompt: 'p',
      }),
    ),
  ).toMatch(cut);
  expect(
    await why(
      new ApiAgent(compatible(), { apiKey: KEY }, api(json(chose('half an ans', 'length'))).options).run({
        prompt: 'p',
      }),
    ),
  ).toMatch(cut);
});

test('an answer with no text in it is an outage', async () => {
  for (const [config, body] of [
    [anthropic(), { content: [], stop_reason: 'end_turn' }],
    [anthropic(), said('   ')],
    [compatible(), chose(null)],
    [compatible(), chose('')],
    [compatible(), { choices: [] }],
  ] as const) {
    expect(
      await why(new ApiAgent(config, { apiKey: KEY }, api(json(body)).options).run({ prompt: 'p' })),
    ).toMatch(/no text|shape/);
  }
});

test('a refusal says its status and kind, and none of the message', async () => {
  const body = {
    type: 'error',
    error: { type: 'authentication_error', message: `invalid x-api-key ${KEY} PRIVATE` },
  };
  const fake = api(json(body, 401));
  const reason = await why(new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p' }));
  expect(reason).toBe('the model API answered 401 (authentication_error)');
  expect(fake.calls).toHaveLength(1);
});

test('openai-compatible: the error’s code or type is named', async () => {
  const notFound = {
    error: {
      message: 'The model `x` does not exist PRIVATE',
      type: 'invalid_request_error',
      code: 'model_not_found',
    },
  };
  expect(
    await why(
      new ApiAgent(compatible(), { apiKey: KEY }, api(json(notFound, 404)).options).run({ prompt: 'p' }),
    ),
  ).toBe('the model API answered 404 (model_not_found)');
  const typed = { error: { message: 'no', type: 'invalid_request_error', code: null } };
  expect(
    await why(
      new ApiAgent(compatible(), { apiKey: KEY }, api(json(typed, 400)).options).run({ prompt: 'p' }),
    ),
  ).toBe('the model API answered 400 (invalid_request_error)');
});

test('an error body that is not the documented shape gives the status alone', async () => {
  for (const response of [
    new Response('<html>Bad gateway PRIVATE</html>', { status: 502 }),
    json({ error: { type: `a long sentence, not a kind ${KEY}` } }, 400),
    json({ error: 'PRIVATE words' }, 400),
    json(['PRIVATE'], 400),
  ]) {
    const reason = await why(
      new ApiAgent(anthropic(), { apiKey: KEY }, api(response).options).run({ prompt: 'p' }),
    );
    expect(reason).toMatch(/^the model API answered (502|400)$/);
  }
});

test.each([429, 529, 503])('%i is tried once more, after the wait it asks for', async (status) => {
  const busy = json({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }, status, {
    'retry-after': '3',
  });
  const fake = api(busy, json(said('second time')));
  const result = await new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p' });
  expect(result.text).toBe('second time');
  expect(fake.calls).toHaveLength(2);
  expect(fake.waits).toEqual([3000]);
});

test('the wait is bounded, whatever is asked for', async () => {
  for (const [header, waited] of [
    ['86400', 20_000],
    ['-5', 1000],
    ['soon', 1000],
    ['1e99', 20_000],
    ['0', 0],
    ['0.5', 500],
    [new Date(Date.now() + 3_600_000).toUTCString(), 20_000],
  ] as const) {
    const fake = api(json({}, 429, { 'retry-after': header }), json(said('ok')));
    await new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p' });
    expect(fake.waits, header).toEqual([waited]);
  }
  const none = api(json({}, 429), json(said('ok')));
  await new ApiAgent(anthropic(), { apiKey: KEY }, none.options).run({ prompt: 'p' });
  expect(none.waits).toEqual([1000]);
});

test('there is one retry and no more', async () => {
  const busy = json({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, 429);
  const fake = api(busy);
  const reason = await why(new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p' }));
  expect(reason).toBe('the model API answered 429 (rate_limit_error)');
  expect(fake.calls).toHaveLength(2);
});

test('other failures are not retried', async () => {
  for (const status of [400, 401, 403, 404, 500]) {
    const fake = api(json({}, status));
    await why(new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p' }));
    expect(fake.calls, String(status)).toHaveLength(1);
  }
});

test('a network failure is an outage in a few words, and is not retried', async () => {
  const refused = Object.assign(new TypeError(`fetch failed for ${KEY}`), {
    cause: { code: 'ECONNREFUSED' },
  });
  const fake = api(refused);
  expect(await why(new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p' }))).toBe(
    'the model API could not be reached: ECONNREFUSED',
  );
  expect(fake.calls).toHaveLength(1);
  const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  expect(
    await why(new ApiAgent(anthropic(), { apiKey: KEY }, api(timeout).options).run({ prompt: 'p' })),
  ).toBe('the model API could not be reached: the request timed out');
  const redirect = new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
  expect(
    await why(new ApiAgent(anthropic(), { apiKey: KEY }, api(redirect).options).run({ prompt: 'p' })),
  ).toMatch(/redirect, which is never followed/);
});

test('the time limit is real: an API that never answers is given up on', async () => {
  const hang = ((_: unknown, init: RequestInit = {}) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    })) as typeof fetch;
  const agent = new ApiAgent(anthropic({ timeoutMs: 30 }), { apiKey: KEY }, { fetch: hang });
  expect(await why(agent.run({ prompt: 'p' }))).toBe(
    'the model API could not be reached: the request timed out',
  );
});

test('an answer that is not JSON, or not the documented shape, is an outage that quotes none of it', async () => {
  for (const response of [
    new Response('<html>PRIVATE sign-in page</html>', { status: 200 }),
    json({ PRIVATE: true }),
    json({ content: 'PRIVATE', stop_reason: 'end_turn' }),
    json(null),
  ]) {
    const reason = await why(
      new ApiAgent(anthropic(), { apiKey: KEY }, api(response).options).run({ prompt: 'p' }),
    );
    expect(reason).toMatch(/not JSON|shape/);
    expect(reason).not.toContain('PRIVATE');
  }
});

test('an answer too large to be real is not read to the end', async () => {
  let sent = 0;
  const endless = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += 1;
          if (sent > 10_000) controller.error(new Error('read far too much'));
          else controller.enqueue(new Uint8Array(64_000).fill(0x20));
        },
      }),
      { status: 200 },
    );
  const reason = await why(
    new ApiAgent(anthropic(), { apiKey: KEY }, api(endless).options).run({ prompt: 'p' }),
  );
  expect(reason).toBe('the model API answered with something too large to read');
  expect(sent).toBeLessThan(200);
});

test('a key that could not be a header is refused before anything is sent, and not repeated', async () => {
  const fake = api(json(said('ok')));
  const bad = `sk-two\nlines-${KEY}`;
  expect(() => new ApiAgent(anthropic(), { apiKey: bad }, fake.options)).toThrow(/MODEL_KEY/);
  try {
    new ApiAgent(anthropic(), { apiKey: bad }, fake.options);
  } catch (error) {
    expect(String(error)).not.toContain('sk-two');
    expect(String(error)).not.toContain(KEY);
  }
  expect(fake.calls).toHaveLength(0);
});

test('surrounding space on the key, as a secret store may add, is of no account', async () => {
  const fake = api(json(said('ok')));
  await new ApiAgent(anthropic(), { apiKey: `${KEY}\n` }, fake.options).run({ prompt: 'p' });
  expect(fake.calls[0]?.init.headers).toMatchObject({ 'x-api-key': KEY });
});
