import { type AgentFailure, agentFailureOf, PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { ApiAgent, retryAfterMs } from './api-agent.js';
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

async function failure(run: Promise<unknown>): Promise<AgentFailure> {
  const error = await run.catch((e: unknown) => e);
  await why(Promise.reject(error));
  const found = agentFailureOf(error);
  if (found === null) throw new Error('expected an agent failure');
  // Nor any part of the key long enough to be of use to anyone.
  const all = `${found.message} ${found.said} ${found.kind} ${found.stack}`;
  for (let i = 0; i + 6 <= KEY.length; i += 1) expect(all).not.toContain(KEY.slice(i, i + 6));
  return found;
}
const ask = (config: ReturnType<typeof anthropic>, ...answers: Answer[]) =>
  failure(new ApiAgent(config, { apiKey: KEY }, api(...answers).options).run({ prompt: 'p' }));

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

test('a refusal says its status and kind, then the API’s own words as its own, with the key taken out', async () => {
  const body = {
    type: 'error',
    error: { type: 'authentication_error', message: `invalid x-api-key ${KEY}\nsecond\u202E line` },
  };
  const fake = api(json(body, 401));
  const found = await failure(new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p' }));
  expect(found.message).toBe(
    'the model API answered 401 (authentication_error); the API said: invalid x-api-key [removed] second line',
  );
  expect(found).toMatchObject({
    code: 'http_401',
    kind: 'authentication_error',
    said: 'invalid x-api-key [removed] second line',
  });
  expect(fake.calls).toHaveLength(1);
});

test('the key is taken out of the API’s words before they are cut, so no part of one that straddles the cut is left', async () => {
  for (const lead of [0, 170, 180, 190, 195, 199]) {
    const body = { error: { type: 'invalid_request_error', message: `${'m'.repeat(lead)}${KEY} after` } };
    const found = await ask(anthropic(), json(body, 400));
    expect(found.said?.length).toBeLessThanOrEqual(200);
    if (lead < 190) expect(found.said).toContain('[removed]');
  }
});

test('a server that repeats the key as the kind of error, or in a body that is not JSON, gets none of it passed on', async () => {
  // A key that would pass for a kind, were it not the key.
  const plain = 'sk_secret_key_value_9876';
  const kinded = api(json({ error: { type: plain, code: plain, message: 'no' } }, 400));
  const error = await new ApiAgent(anthropic(), { apiKey: plain }, kinded.options)
    .run({ prompt: 'p' })
    .catch((e: unknown) => e);
  const found = agentFailureOf(error);
  expect(found?.message).toBe('the model API answered 400; the API said: no');
  expect(found?.kind).toBeUndefined();
  for (const response of [
    new Response(`<html>your key ${KEY} was refused</html>`, { status: 403 }),
    new Response(`key ${KEY}`, { status: 200 }),
    json({ error: `words ${KEY}` }, 400),
    json({ error: { type: `x ${KEY}`, message: { nested: KEY } } }, 400),
  ]) {
    const quiet = await ask(anthropic(), response);
    expect(quiet.said).toBeUndefined();
  }
});

test('a kind is a short lower-case token or it is not passed on', async () => {
  for (const type of ['Invalid_Request', 'has-dash', 'has.dot', 'x', 'a'.repeat(42), '9lives', 'two words']) {
    const found = await ask(anthropic(), json({ error: { type } }, 400));
    expect(found.message, type).toBe('the model API answered 400');
  }
});

test('every status has a code a program can read', async () => {
  for (const [status, code] of [
    [400, 'http_4xx'],
    [401, 'http_401'],
    [403, 'http_403'],
    [404, 'http_404'],
    [422, 'http_4xx'],
    [429, 'http_429'],
    [500, 'http_5xx'],
    [503, 'http_5xx'],
    [529, 'http_5xx'],
    [304, 'bad_answer'],
  ] as const) {
    // A null-body status cannot carry JSON.
    const response = status === 304 ? new Response(null, { status }) : json({}, status);
    expect((await ask(anthropic(), response)).code, String(status)).toBe(code);
  }
});

test('a stop reason is a finished answer only when it is known to be one', async () => {
  const done = async (config: ReturnType<typeof anthropic>, body: unknown) =>
    (await new ApiAgent(config, { apiKey: KEY }, api(json(body)).options).run({ prompt: 'p' })).text;
  expect(await done(anthropic(), said('a', 'end_turn'))).toBe('a');
  expect(await done(anthropic(), said('a', 'stop_sequence'))).toBe('a');
  expect(await done(compatible(), chose('a', 'stop'))).toBe('a');
  expect(await done(compatible(), { choices: [{ message: { content: 'a' }, finish_reason: null }] })).toBe(
    'a',
  );
  expect(await done(compatible(), { choices: [{ message: { content: 'a' } }] })).toBe('a');

  for (const [config, body, code, words] of [
    [
      anthropic(),
      said('half', 'max_tokens'),
      'cut_off',
      /^the answer was cut off at maxOutputTokens \(4000\)/,
    ],
    [anthropic(), said('half', 'model_context_window_exceeded'), 'cut_off', /^the answer was cut off: /],
    [compatible(), chose('half', 'length'), 'cut_off', /^the answer was cut off at maxOutputTokens \(4000\)/],
    [anthropic(), said('I cannot', 'refusal'), 'declined', /^the model declined to answer/],
    [compatible(), chose('', 'content_filter'), 'declined', /^the model declined to answer/],
    [anthropic(), said('wait', 'pause_turn'), 'bad_answer', /does not know \(pause_turn\)$/],
    [anthropic(), said('use', 'tool_use'), 'bad_answer', /does not know \(tool_use\)$/],
    [compatible(), chose('x', 'tool_calls'), 'bad_answer', /does not know \(tool_calls\)$/],
    // What the anthropic shape calls finished means nothing in the other, and the reverse.
    [compatible(), chose('x', 'end_turn'), 'bad_answer', /does not know \(end_turn\)$/],
    [anthropic(), said('x', 'stop'), 'bad_answer', /does not know \(stop\)$/],
    [anthropic(), { content: [{ type: 'text', text: 'x' }] }, 'bad_answer', /does not know \(none given\)$/],
    [anthropic(), said('x', `PRIVATE ${KEY}`), 'bad_answer', /does not know \(not a name\)$/],
    [anthropic(), said('x', 'End_Turn'), 'bad_answer', /does not know \(not a name\)$/],
  ] as const) {
    const found = await ask(config, json(body));
    expect(found.code, String(words)).toBe(code);
    expect(found.message).toMatch(words);
    expect(found.message).not.toContain('PRIVATE');
  }
});

test('openai-compatible: the limit goes under the name the config gives it', async () => {
  const fake = api(json(chose('ok')));
  const config = compatible({ tokenLimitField: 'max_completion_tokens', maxOutputTokens: 300 });
  await new ApiAgent(config, { apiKey: KEY }, fake.options).run({ prompt: 'p' });
  expect(fake.calls[0]?.body).toEqual({
    model: 'some-model',
    max_completion_tokens: 300,
    messages: [{ role: 'user', content: 'p' }],
  });
  // And a refusal of the name is passed on as the API's kind, with no second request under another.
  const refused = api(
    json({ error: { code: 'unsupported_parameter', type: 'invalid_request_error', message: 'no' } }, 400),
  );
  const found = await failure(
    new ApiAgent(compatible(), { apiKey: KEY }, refused.options).run({ prompt: 'p' }),
  );
  expect(found).toMatchObject({ code: 'http_4xx', kind: 'unsupported_parameter' });
  expect(refused.calls).toHaveLength(1);
});

/** A stand-in API on a clock of its own: each answer takes the time given. */
function timed(...answers: [took: number, answer: Response][]) {
  let at = 0;
  const waits: number[] = [];
  let calls = 0;
  const fetch_ = (async () => {
    const [took, answer] = answers[calls] ?? [0, json({}, 500)];
    calls += 1;
    at += took;
    return answer.clone();
  }) as typeof fetch;
  const sleep = async (ms: number) => {
    waits.push(ms);
    at += ms;
  };
  return { waits, calls: () => calls, elapsed: () => at, options: { fetch: fetch_, sleep, now: () => at } };
}
const busyFor = (seconds: string) =>
  json({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, 429, {
    'retry-after': seconds,
  });

test('one deadline covers the answer, the wait and the second try: a wait that would not fit is not begun', async () => {
  const fits = timed([4000, busyFor('5')], [500, json(said('second time'))]);
  const agent = (fake: ReturnType<typeof timed>) =>
    new ApiAgent(anthropic({ timeoutMs: 10_000 }), { apiKey: KEY }, fake.options);
  expect((await agent(fits).run({ prompt: 'p' })).text).toBe('second time');
  expect(fits.waits).toEqual([5000]);

  const tooLate = timed([6000, busyFor('5')], [500, json(said('never asked'))]);
  const found = await failure(agent(tooLate).run({ prompt: 'p' }));
  expect(found.code).toBe('http_429');
  expect(found.message).toMatch(/^the model API answered 429 \(rate_limit_error\)/);
  expect(tooLate.waits).toEqual([]);
  expect(tooLate.calls()).toBe(1);
  expect(tooLate.elapsed()).toBeLessThanOrEqual(10_000);

  // Exactly the time left is not time enough: nothing would remain for the second answer.
  const exact = timed([5000, busyFor('5')], [0, json(said('never asked'))]);
  await failure(agent(exact).run({ prompt: 'p' }));
  expect(exact.calls()).toBe(1);
});

test('both tries are given the same signal, so the second cannot outlive the first one’s limit', async () => {
  const fake = api(busyFor('1'), json(said('ok')));
  await new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p' });
  expect(fake.calls).toHaveLength(2);
  expect(fake.calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  expect(fake.calls[1]?.init.signal).toBe(fake.calls[0]?.init.signal);
});

test('by the real clock: a busy answer, a wait and a second try that hangs end within the one time limit', async () => {
  let calls = 0;
  const fetch_ = ((_: unknown, init: RequestInit = {}) => {
    calls += 1;
    if (calls === 1) return Promise.resolve(busyFor('0'));
    return new Promise((_resolve, reject) => {
      if (init.signal?.aborted) reject(init.signal.reason);
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    });
  }) as typeof fetch;
  const started = performance.now();
  const found = await failure(
    new ApiAgent(anthropic({ timeoutMs: 600 }), { apiKey: KEY }, { fetch: fetch_ }).run({ prompt: 'p' }),
  );
  const took = performance.now() - started;
  expect(found.code).toBe('timeout');
  expect(calls).toBe(2);
  // Not 2 x 600 and a wait, as it was when each try had a limit of its own.
  expect(took).toBeGreaterThanOrEqual(550);
  expect(took).toBeLessThan(900);
});

test('"retry-after: 0" still waits a moment: an immediate second try would meet the same busy answer', () => {
  expect(retryAfterMs('0')).toBe(250);
  expect(retryAfterMs('0.1')).toBe(250);
  expect(retryAfterMs(new Date(5000).toUTCString(), 60_000)).toBe(250);
  expect(retryAfterMs('0.5')).toBe(500);
  expect(retryAfterMs(null)).toBe(1000);
});

test('the other failures have codes too', async () => {
  const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  expect((await ask(anthropic(), refused)).code).toBe('unreachable');
  const redirect = new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
  expect((await ask(anthropic(), redirect)).code).toBe('redirect');
  const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  expect((await ask(anthropic(), timeout)).code).toBe('timeout');
  expect((await ask(anthropic(), new Response('<html>', { status: 200 }))).code).toBe('bad_answer');
  expect((await ask(anthropic(), json({ nothing: true }))).code).toBe('bad_answer');
  expect((await ask(anthropic(), json(said('  ')))).code).toBe('bad_answer');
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
  ).toBe('the model API answered 404 (model_not_found); the API said: The model `x` does not exist PRIVATE');
  const typed = { error: { message: 'no', type: 'invalid_request_error', code: null } };
  expect(
    await why(
      new ApiAgent(compatible(), { apiKey: KEY }, api(json(typed, 400)).options).run({ prompt: 'p' }),
    ),
  ).toBe('the model API answered 400 (invalid_request_error); the API said: no');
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
    ['0', 250],
    ['0.5', 500],
    [new Date(Date.now() + 3_600_000).toUTCString(), 20_000],
  ] as const) {
    const fake = api(json({}, 429, { 'retry-after': header }), json(said('ok')));
    // A limit long enough for the longest wait to fit.
    await new ApiAgent(anthropic({ timeoutMs: 60_000 }), { apiKey: KEY }, fake.options).run({ prompt: 'p' });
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
  expect(reason).toBe('the model API answered 429 (rate_limit_error); the API said: slow down');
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
  ).toBe('the model API did not answer within the time limit of 120000 ms');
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
    'the model API did not answer within the time limit of 30 ms',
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

test('a request withdrawn while the model is being asked is stopped, and is its own kind of failure', async () => {
  const stopper = new AbortController();
  const fetch_ = (async (_url: string | URL | Request, init: RequestInit = {}) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as typeof fetch;
  const pending = failure(
    new ApiAgent(anthropic(), { apiKey: KEY }, { fetch: fetch_ }).run({
      prompt: 'p',
      signal: stopper.signal,
    }),
  );
  setTimeout(() => stopper.abort(), 20);
  expect((await pending).code).toBe('cancelled');
});

test('a request withdrawn before it starts sends nothing', async () => {
  const stopper = new AbortController();
  stopper.abort();
  const fake = api(json(said('hello')));
  const failed = await failure(
    new ApiAgent(anthropic(), { apiKey: KEY }, fake.options).run({ prompt: 'p', signal: stopper.signal }),
  );
  expect(failed.code).toBe('cancelled');
  expect(fake.calls).toHaveLength(0);
});
