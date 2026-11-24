import { type AgentFailure, agentFailureOf, PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import {
  DEFAULT_TOOL_LOOP_LIMITS,
  exploreWithTools,
  type LoopTool,
  modelBaseUrl,
  pingModel,
  type ToolLoopRequest,
  type ToolOutcome,
} from './tool-loop.js';

const KEY = 'sk-MARKER-model-key-55aa01';
const HOSTS = ['api.model.example'];

interface Sent {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}
type Answer = Response | Error | ((sent: Sent) => Response | Promise<Response>);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A stand-in for the model API: gives the answers in turn (the last one for ever) and keeps what it was sent. */
function api(...answers: Answer[]) {
  const sent: Sent[] = [];
  const fetch_ = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const one = { url: String(url), init, body: JSON.parse(String(init.body)) as Record<string, unknown> };
    sent.push(one);
    const answer = answers[sent.length - 1] ?? answers.at(-1);
    if (answer instanceof Error) throw answer;
    if (typeof answer === 'function') return answer(one);
    return (answer as Response).clone();
  }) as typeof fetch;
  return { sent, fetch: fetch_ };
}

const messagesOf = <T>(sent: Sent | undefined): T[] => (sent?.body.messages ?? []) as T[];
/** Counts up from 1, one more each time it is asked. */
function counter(step = 1) {
  let n = 0;
  return () => {
    n += step;
    return n;
  };
}

const TOOLS: LoopTool[] = [
  {
    name: 'read_file',
    description: 'Reads a file.',
    parameters: { type: 'object', properties: { path: { type: 'string' } } },
  },
  { name: 'search', description: 'Searches.', parameters: { type: 'object', properties: {} } },
];

// Anthropic's shapes.
const use = (...calls: { id: string; name: string; input: unknown }[]) => ({
  role: 'assistant',
  content: [{ type: 'text', text: 'Looking.' }, ...calls.map((call) => ({ type: 'tool_use', ...call }))],
  stop_reason: 'tool_use',
});
const done = (text: string, stop = 'end_turn') => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  stop_reason: stop,
});
// The chat-completions shapes.
const callsOf = (...calls: { id: string; name: string; arguments: string }[]) => ({
  choices: [
    {
      message: {
        role: 'assistant',
        content: null,
        tool_calls: calls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      },
      finish_reason: 'tool_calls',
    },
  ],
});
const chose = (content: string, finish = 'stop') => ({
  choices: [{ message: { role: 'assistant', content }, finish_reason: finish }],
});

function request(
  server: ReturnType<typeof api>,
  over: Partial<ToolLoopRequest> = {},
): ToolLoopRequest & { ran: { name: string; args: unknown }[] } {
  const ran: { name: string; args: unknown }[] = [];
  return {
    provider: 'anthropic',
    baseUrl: 'https://api.model.example',
    allowedHosts: HOSTS,
    model: 'some-model',
    apiKey: KEY,
    prompt: 'Plan it.',
    tools: TOOLS,
    callTool: async (name, args): Promise<ToolOutcome> => {
      ran.push({ name, args });
      return { ok: true, text: `contents for ${JSON.stringify(args)}` };
    },
    fence: (label, text) => `<<FENCE ${label}>>${text}<<END>>`,
    fetch: server.fetch,
    ran,
    ...over,
  };
}

async function failure(work: Promise<unknown>): Promise<AgentFailure> {
  const error = await work.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PortUnavailableError);
  const found = agentFailureOf(error);
  if (found === null) throw new Error('expected an agent failure');
  // Nothing about the failure may carry the key, nor any part of it long enough to be of use.
  const all = `${String(error)} ${JSON.stringify(error)} ${found.message} ${found.said} ${found.kind} ${found.stack}`;
  for (let i = 0; i + 6 <= KEY.length; i += 1) expect(all).not.toContain(KEY.slice(i, i + 6));
  return found;
}

test('anthropic: tools are offered, a tool call is run, its result goes back fenced, and the last text is the answer', async () => {
  const server = api(
    json(use({ id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } })),
    json(done('THE PLAN')),
  );
  const req = request(server);
  const result = await exploreWithTools(req);
  expect(result).toMatchObject({ text: 'THE PLAN', turns: 2, toolCalls: 1 });
  expect(req.ran).toEqual([{ name: 'read_file', args: { path: 'a.ts' } }]);
  const [first, second] = server.sent;
  expect(first?.url).toBe('https://api.model.example/v1/messages');
  expect(first?.init.redirect).toBe('error');
  expect(((first?.init.headers ?? {}) as Record<string, string>)['x-api-key']).toBe(KEY);
  expect(first?.body.tools).toEqual([
    { name: 'read_file', description: 'Reads a file.', input_schema: TOOLS[0]?.parameters },
    { name: 'search', description: 'Searches.', input_schema: TOOLS[1]?.parameters },
  ]);
  expect(first?.body.messages).toEqual([{ role: 'user', content: 'Plan it.' }]);
  expect(second?.body.messages).toEqual([
    { role: 'user', content: 'Plan it.' },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Looking.' },
        { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } },
      ],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_1',
          content: '<<FENCE read_file result>>contents for {"path":"a.ts"}<<END>>',
        },
      ],
    },
  ]);
  // The key is in the header and nowhere in a body.
  expect(server.sent.map((one) => String(one.init.body)).join('')).not.toContain(KEY);
});

test('openai-compatible: the same loop in the chat-completions shape', async () => {
  const server = api(
    json(callsOf({ id: 'call_1', name: 'search', arguments: '{"pattern":"x"}' })),
    json(chose('THE PLAN')),
  );
  const req = request(server, { provider: 'openai-compatible', baseUrl: 'https://api.model.example/v1' });
  const result = await exploreWithTools(req);
  expect(result.text).toBe('THE PLAN');
  expect(req.ran).toEqual([{ name: 'search', args: { pattern: 'x' } }]);
  const [first, second] = server.sent;
  expect(first?.url).toBe('https://api.model.example/v1/chat/completions');
  expect(((first?.init.headers ?? {}) as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
  expect(((first?.body.tools ?? []) as unknown[])[0]).toEqual({
    type: 'function',
    function: { name: 'read_file', description: 'Reads a file.', parameters: TOOLS[0]?.parameters },
  });
  expect(second?.body.messages).toEqual([
    { role: 'user', content: 'Plan it.' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'call_1', type: 'function', function: { name: 'search', arguments: '{"pattern":"x"}' } },
      ],
    },
    {
      role: 'tool',
      tool_call_id: 'call_1',
      content: '<<FENCE search result>>contents for {"pattern":"x"}<<END>>',
    },
  ]);
});

test('a tool that does not exist, and arguments that will not do, are answered with an error and never run', async () => {
  const server = api(
    json(
      use(
        { id: 't1', name: 'run_shell', input: { cmd: 'id' } },
        { id: 't2', name: 'read_file', input: ['not', 'an', 'object'] },
        { id: 't3', name: 'read_file', input: { path: 'x'.repeat(20_000) } },
        { id: 't4', name: 'read_file', input: { path: 'ok.ts' } },
      ),
    ),
    json(done('PLAN')),
  );
  const req = request(server);
  expect((await exploreWithTools(req)).text).toBe('PLAN');
  expect(req.ran).toEqual([{ name: 'read_file', args: { path: 'ok.ts' } }]);
  const back =
    messagesOf<{ content: { tool_use_id: string; content: string; is_error?: boolean }[] }>(server.sent[1])[2]
      ?.content ?? [];
  expect(back.map((one) => [one.tool_use_id, one.is_error === true])).toEqual([
    ['t1', true],
    ['t2', true],
    ['t3', true],
    ['t4', false],
  ]);
  expect(back[0]?.content).toBe('There is no such tool. The tools are: read_file, search.');
  expect(back[1]?.content).toContain('one JSON object');
  expect(back[2]?.content).toContain('too large');
  // The giant argument is not sent back to the model either.
  expect(String(server.sent[1]?.init.body).length).toBeLessThan(5000);

  const chat = api(
    json(
      callsOf(
        { id: 'c1', name: 'read_file', arguments: '{not json' },
        { id: 'c2', name: 'nope', arguments: '{}' },
        { id: 'c3', name: 'read_file', arguments: `"${'y'.repeat(20_000)}"` },
      ),
    ),
    json(chose('PLAN')),
  );
  const chatReq = request(chat, { provider: 'openai-compatible', baseUrl: 'https://api.model.example/v1' });
  expect((await exploreWithTools(chatReq)).text).toBe('PLAN');
  expect(chatReq.ran).toEqual([]);
  const tools = messagesOf<{ role: string; content: string }>(chat.sent[1]).filter((m) => m.role === 'tool');
  expect(tools.map((m) => m.content.slice(0, 30))).toEqual([
    'Error: The arguments were not ',
    'Error: There is no such tool. ',
    'Error: The arguments were too ',
  ]);
});

test('a tool that refuses, or throws, is an error result in words the tool or the loop chose', async () => {
  const server = api(
    json(use({ id: 't1', name: 'read_file', input: {} }, { id: 't2', name: 'search', input: {} })),
    json(done('PLAN')),
  );
  const req = request(server, {
    callTool: async (name) => {
      if (name === 'search') throw new Error(`ENOENT: /srv/secret/path ${KEY}`);
      return { ok: false, message: 'That path leads outside the repo.' };
    },
  });
  await exploreWithTools(req);
  const body = String(server.sent[1]?.init.body);
  expect(body).toContain('That path leads outside the repo.');
  expect(body).toContain('The tool failed.');
  expect(body).not.toContain('/srv/secret');
  expect(body).not.toContain(KEY);
});

test('a model that never stops asking is stopped at the turn limit', async () => {
  const next = counter();
  const server = api(() => json(use({ id: `t${next()}`, name: 'read_file', input: {} })));
  const req = request(server, { limits: { maxTurns: 5 } });
  expect((await failure(exploreWithTools(req))).code).toBe('limits');
  expect(server.sent).toHaveLength(5);
  expect(req.ran).toHaveLength(4);
});

test('past the tool-call limit the model is told to finish, and no more are run', async () => {
  let n = 0;
  const server = api(() => {
    n += 1;
    return n <= 4
      ? json(
          use({ id: `a${n}`, name: 'read_file', input: {} }, { id: `b${n}`, name: 'read_file', input: {} }),
        )
      : json(done('PLAN'));
  });
  const req = request(server, { limits: { maxToolCalls: 3 } });
  const result = await exploreWithTools(req);
  expect(result.toolCalls).toBe(3);
  expect(req.ran).toHaveLength(3);
  expect(String(server.sent.at(-1)?.init.body)).toContain('No more tool calls may be made');
});

test('at most so many calls are carried out from one answer', async () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, name: 'read_file', input: {} }));
  const server = api(json(use(...many)), json(done('PLAN')));
  const req = request(server, { limits: { maxCallsPerTurn: 4 } });
  await exploreWithTools(req);
  expect(req.ran).toHaveLength(4);
  expect(String(server.sent[1]?.init.body)).toContain('Too many tool calls at once');
});

test('no more is sent to the model than the limit on bytes sent', async () => {
  const next = counter();
  const server = api(() => json(use({ id: `t${next()}`, name: 'read_file', input: {} })));
  const req = request(server, {
    limits: { maxInputBytes: 30_000 },
    callTool: async () => ({ ok: true, text: 'z'.repeat(5000) }),
  });
  expect((await failure(exploreWithTools(req))).code).toBe('limits');
  const total = server.sent.reduce((sum, one) => sum + String(one.init.body).length, 0);
  expect(total).toBeLessThanOrEqual(30_000);
});

test('one tool result is cut to its limit before it goes back', async () => {
  const server = api(json(use({ id: 't1', name: 'read_file', input: {} })), json(done('PLAN')));
  await exploreWithTools(
    request(server, {
      limits: { maxResultBytes: 100 },
      callTool: async () => ({ ok: true, text: 'q'.repeat(10_000) }),
    }),
  );
  expect(String(server.sent[1]?.init.body).length).toBeLessThan(2000);
});

test('the whole loop has one time limit, and a request in flight is stopped at it', async () => {
  const hang = (sent: Sent) =>
    new Promise<Response>((_, reject) => {
      sent.init.signal?.addEventListener('abort', () =>
        reject(sent.init.signal?.reason ?? new Error('aborted')),
      );
    });
  const started = Date.now();
  expect((await failure(exploreWithTools(request(api(hang), { limits: { timeoutMs: 80 } })))).code).toBe(
    'timeout',
  );
  expect(Date.now() - started).toBeLessThan(3000);

  // Between requests too: the clock has run out by the second turn.
  const server = api(json(use({ id: 't1', name: 'read_file', input: {} })));
  const req = request(server, { limits: { timeoutMs: 1000 }, now: counter(600) });
  expect((await failure(exploreWithTools(req))).code).toBe('timeout');
  expect(server.sent).toHaveLength(1);
});

test('an abort is honoured during a request and between requests', async () => {
  const abort = new AbortController();
  const hang = (sent: Sent) =>
    new Promise<Response>((_, reject) => {
      sent.init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  const during = failure(exploreWithTools(request(api(hang), { signal: abort.signal })));
  setTimeout(() => abort.abort(), 20);
  expect((await during).code).toBe('cancelled');

  const between = new AbortController();
  const server = api(json(use({ id: 't1', name: 'read_file', input: {} })), json(done('PLAN')));
  const req = request(server, {
    signal: between.signal,
    callTool: async () => {
      between.abort();
      return { ok: true, text: 'x' };
    },
  });
  expect((await failure(exploreWithTools(req))).code).toBe('cancelled');
  expect(server.sent).toHaveLength(1);

  const already = new AbortController();
  already.abort();
  const none = api(json(done('PLAN')));
  expect((await failure(exploreWithTools(request(none, { signal: already.signal })))).code).toBe('cancelled');
  expect(none.sent).toHaveLength(0);
});

test('only an allowed https host is ever contacted, checked at use', async () => {
  for (const baseUrl of [
    'https://evil.example',
    'https://api.model.example.evil.example',
    'http://api.model.example',
    'https://api.model.example:8443',
    'https://user:pw@api.model.example',
    'https://api.model.example@evil.example',
    'https://api.model.example/v1?key=1',
    'https://api.model.example/v1#x',
    'https://api.model.example\\@evil.example',
    'https://api.model.example/../x',
    'https://api.model.example/v1/messages',
    'https://127.0.0.1',
    'https://API.model.example ',
    '',
  ]) {
    const server = api(json(done('PLAN')));
    const found = await failure(exploreWithTools(request(server, { baseUrl })));
    expect(found.code, baseUrl).toBe('not_configured');
    expect(server.sent, baseUrl).toHaveLength(0);
    await failure(
      pingModel({
        provider: 'anthropic',
        baseUrl,
        allowedHosts: HOSTS,
        model: 'm',
        apiKey: KEY,
        fetch: server.fetch,
      }),
    );
    expect(server.sent, baseUrl).toHaveLength(0);
  }
  expect(modelBaseUrl('https://API.Model.Example/v1/', HOSTS, 'openai-compatible')).toEqual({
    ok: true,
    url: 'https://api.model.example/v1',
    host: 'api.model.example',
  });
  expect(modelBaseUrl('https://other.example/v1', HOSTS, 'openai-compatible')).toEqual({
    ok: false,
    problem: 'host',
  });
  expect(modelBaseUrl('https://api.model.example/v1/chat/completions', HOSTS, 'openai-compatible').ok).toBe(
    false,
  );
});

test('a redirect is refused, not followed', async () => {
  const refused = new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
  expect((await failure(exploreWithTools(request(api(refused))))).code).toBe('redirect');
});

test('the key is in no failure, whatever the API says back', async () => {
  const echoing = json({ error: { type: 'authentication_error', message: `bad key ${KEY} given` } }, 401);
  const found = await failure(exploreWithTools(request(api(echoing))));
  expect(found.code).toBe('http_401');
  expect(found.said).toContain('[removed]');
  expect((await failure(exploreWithTools(request(api(json({ error: { type: KEY } }, 500)))))).code).toBe(
    'http_5xx',
  );
  expect((await failure(exploreWithTools(request(api(new TypeError(`connect failed ${KEY}`)))))).code).toBe(
    'unreachable',
  );
  expect((await failure(exploreWithTools(request(api(json({}, 200)), { apiKey: 'two\nlines' })))).code).toBe(
    'not_configured',
  );
});

test('answers that cannot be acted on are refused: odd shapes, odd ids, odd names, cut off, declined, empty', async () => {
  const bad = async (body: unknown, over: Partial<ToolLoopRequest> = {}) =>
    (await failure(exploreWithTools(request(api(json(body)), over)))).code;
  expect(await bad({ nothing: true })).toBe('bad_answer');
  expect(await bad(use({ id: 'bad id with spaces', name: 'read_file', input: {} }))).toBe('bad_answer');
  expect(await bad(use({ id: 't1', name: 'a name; rm -rf', input: {} }))).toBe('bad_answer');
  expect(await bad(use({ id: 't1', name: 'x'.repeat(65), input: {} }))).toBe('bad_answer');
  expect(await bad({ ...use({ id: 't1', name: 'read_file', input: {} }), stop_reason: 'max_tokens' })).toBe(
    'cut_off',
  );
  expect(await bad(done('half a plan', 'max_tokens'))).toBe('cut_off');
  expect(await bad(done('no', 'refusal'))).toBe('declined');
  expect(await bad(done('text', 'pause_turn'))).toBe('bad_answer');
  expect(await bad(done('   '))).toBe('bad_answer');
  expect(
    await bad({
      content: Array.from({ length: 300 }, () => ({ type: 'text', text: 'x' })),
      stop_reason: 'end_turn',
    }),
  ).toBe('bad_answer');
  const chat = { provider: 'openai-compatible' as const, baseUrl: 'https://api.model.example/v1' };
  expect(await bad(chose('half', 'length'), chat)).toBe('cut_off');
  expect(await bad(chose('no', 'content_filter'), chat)).toBe('declined');
  expect(await bad(callsOf({ id: 'bad id', name: 'search', arguments: '{}' }), chat)).toBe('bad_answer');
  expect(await bad({ choices: [] }, chat)).toBe('bad_answer');
  const huge = () => new Response('x'.repeat(5_000_000), { status: 200 });
  expect((await failure(exploreWithTools(request(api(huge))))).code).toBe('bad_answer');
});

test('a ping asks for one token and says only whether the model answered', async () => {
  const server = api(json(done('OK', 'max_tokens')));
  await pingModel({
    provider: 'anthropic',
    baseUrl: 'https://api.model.example',
    allowedHosts: HOSTS,
    model: 'm',
    apiKey: KEY,
    fetch: server.fetch,
  });
  expect(server.sent[0]?.body).toEqual({
    model: 'm',
    max_tokens: 1,
    messages: [{ role: 'user', content: 'Reply with the one word OK.' }],
  });
  expect(server.sent[0]?.init.redirect).toBe('error');
  const refused = api(json({ error: { type: 'not_found_error', message: 'no such model' } }, 404));
  const found = await failure(
    pingModel({
      provider: 'anthropic',
      baseUrl: 'https://api.model.example',
      allowedHosts: HOSTS,
      model: 'm',
      apiKey: KEY,
      fetch: refused.fetch,
    }),
  );
  expect(found.code).toBe('http_404');
});

test('with the limits as they come, a model that reads all it can and keeps asking is stopped by the bytes sent', async () => {
  // What the read tools allow one draft in all, handed over in ten answers and then carried.
  const next = counter();
  const server = api(() => json(use({ id: `t${next()}`, name: 'read_file', input: {} })));
  let given = 0;
  const req = request(server, {
    callTool: async () => {
      if (given >= 600_000)
        return { ok: false, message: 'The limit on how much may be read has been reached.' };
      given += 60_000;
      return { ok: true, text: 'r'.repeat(60_000) };
    },
  });
  expect((await failure(exploreWithTools(req))).code).toBe('limits');
  const total = server.sent.reduce((sum, one) => sum + String(one.init.body).length, 0);
  expect(DEFAULT_TOOL_LOOP_LIMITS.maxInputBytes).toBe(8_000_000);
  expect(total).toBeLessThanOrEqual(8_000_000);
  // Well short of the forty turns it would otherwise have had.
  expect(server.sent.length).toBeLessThan(25);
});
