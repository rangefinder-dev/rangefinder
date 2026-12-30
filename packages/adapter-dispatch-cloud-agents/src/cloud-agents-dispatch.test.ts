import { CLOUD_SESSION_ID, type CloudSummary } from '@rangefinder-dev/core';
import { dispatchFailureOf, PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { CloudAgentsDispatch, classifyRefusal } from './cloud-agents-dispatch.js';
import { CloudAgentsConfigError, CloudAgentsConfigSchema } from './config.js';

const ACTOR = { id: 'person-1', name: 'A Person', email: 'person@example.com' };
const TOKEN = 'rf_SECRETtokenVALUE0123456789abcdef';
const BASE = 'https://agents.example';
const config = (over: Record<string, unknown> = {}) =>
  CloudAgentsConfigSchema.parse({ baseUrl: BASE, tokenEnv: 'RF_CLOUD_TOKEN', ...over });

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
  redirect: string | undefined;
  signal: AbortSignal | undefined;
}

function fake(answer: (seen: Seen) => Response | Promise<Response>): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const stand = (async (input: string | URL | Request, init?: RequestInit) => {
    const one: Seen = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === 'string' ? init.body : undefined,
      redirect: init?.redirect,
      signal: init?.signal ?? undefined,
    };
    seen.push(one);
    return answer(one);
  }) as typeof fetch;
  return { fetch: stand, seen };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const summary = (over: Record<string, unknown> = {}) => ({
  sessionId: 'sess_1',
  repoUrl: 'https://github.com/acme/web',
  proof: { status: 'captured_by_runner', label: 'x', verified: true, countsTowardReady: true, note: 'x' },
  run: { status: 'IDLE', running: false },
  branch: { name: 'rf/CLAIM-12-x', pushed: true, commitsAhead: 2, sha: 'a'.repeat(40) },
  pullRequest: { number: 3, url: 'https://github.com/acme/web/pull/3', draft: true },
  push: { recorded: true, runSeq: 1, status: 'draft_opened', code: 'ok', message: '', recordedAt: 't' },
  ledger: { total: '2', done: '2', blocked: '0', needsHuman: '0', pendingReview: '1', blockingCount: '0' },
  capture: { chain: 'verified', eventsChecked: 4, truncated: false, maxEvents: 5000 },
  ...over,
});

const thrown = async (run: () => Promise<unknown>): Promise<PortUnavailableError> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(PortUnavailableError);
    return error as PortUnavailableError;
  }
  throw new Error('did not throw');
};

const everythingSaid = (error: PortUnavailableError): string =>
  JSON.stringify([
    error.message,
    String(error.cause instanceof Error ? error.cause.message : ''),
    error.stack,
    error.cause,
  ]);

test('a token that is not one is refused at construction, and the message names the variable and not the value', () => {
  for (const token of ['', 'abc', 'rf_', 'rf_has space', 'Bearer rf_x', 'rf_line\nbreak']) {
    let said = '';
    try {
      new CloudAgentsDispatch(config(), { token });
    } catch (error) {
      expect(error).toBeInstanceOf(CloudAgentsConfigError);
      said = (error as Error).message;
    }
    expect(said, token).toContain('RF_CLOUD_TOKEN');
    if (token.length > 3) expect(said).not.toContain(token);
  }
});

test('fromEnv reads the variable the config names, and says it is not set when it is not', () => {
  expect(() => CloudAgentsDispatch.fromEnv(config(), {})).toThrow(/RF_CLOUD_TOKEN is not set/);
  expect(() => CloudAgentsDispatch.fromEnv(config(), { RF_CLOUD_TOKEN: TOKEN })).not.toThrow();
  expect(() => CloudAgentsDispatch.fromEnv(config(), { OTHER: TOKEN })).toThrow(/not set/);
});

test('createSession: one POST, the bearer, the body cloud-agents takes, and no redirect followed', async () => {
  const f = fake(() => json(200, { sessionId: 'sess_1' }));
  const d = new CloudAgentsDispatch(
    config({ harness: 'claude', model: 'm-1' }),
    { token: `${TOKEN}\n` },
    { fetch: f.fetch },
  );
  const created = await d.createSession(
    { repoUrl: 'https://github.com/acme/web', branch: 'rf/CLAIM-12-x' },
    ACTOR,
  );
  expect(created).toEqual({ sessionId: 'sess_1' });
  const one = f.seen[0];
  expect(one?.url).toBe(`${BASE}/api/sessions`);
  expect(one?.method).toBe('POST');
  expect(one?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  expect(one?.redirect).toBe('error');
  expect(one?.signal).toBeDefined();
  expect(JSON.parse(one?.body ?? '')).toEqual({
    repoUrl: 'https://github.com/acme/web',
    branch: 'rf/CLAIM-12-x',
    harness: 'claude',
    model: 'm-1',
  });
  expect(one?.url).not.toContain(TOKEN);
});

test('createSession: an answer without a usable id is a bad answer', async () => {
  for (const body of [{}, { sessionId: '../x' }, { sessionId: 5 }, { sessionId: 'a b' }]) {
    const d = new CloudAgentsDispatch(
      config(),
      { token: TOKEN },
      { fetch: fake(() => json(200, body)).fetch },
    );
    const error = await thrown(() =>
      d.createSession({ repoUrl: 'https://github.com/a/b', branch: 'rf/A-1-x' }, ACTOR),
    );
    expect(dispatchFailureOf(error)?.code).toBe('bad_answer');
  }
});

test('sendMessage: the pack is the text, no attachment, answered 200 and the stream is drained', async () => {
  let drained = false;
  const f = fake(
    () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: hello\n\n'));
          },
          pull(c) {
            drained = true;
            c.close();
          },
        }),
        { status: 200 },
      ),
  );
  const d = new CloudAgentsDispatch(config(), { token: TOKEN }, { fetch: f.fetch });
  expect(await d.sendMessage('sess_1', 'the pack', ACTOR)).toEqual({ confirmed: true });
  await d.settled();
  expect(drained).toBe(true);
  expect(f.seen[0]?.url).toBe(`${BASE}/api/sessions/sess_1/messages`);
  expect(JSON.parse(f.seen[0]?.body ?? '')).toEqual({ text: 'the pack', attachments: [] });
  expect(f.seen[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  expect(f.seen[0]?.redirect).toBe('error');
});

test('sendMessage: no answer in time is unconfirmed, not a failure, and the late answer is still read', async () => {
  let release: (r: Response) => void = () => undefined;
  const f = fake(() => new Promise<Response>((resolve) => (release = resolve)));
  const d = new CloudAgentsDispatch(config({ startTimeoutMs: 5 }), { token: TOKEN }, { fetch: f.fetch });
  expect(await d.sendMessage('sess_1', 'p', ACTOR)).toEqual({ confirmed: false });
  release(new Response('x', { status: 200 }));
  await d.settled();
});

test('sendMessage: a refusal before the run is thrown with its words, and a dropped connection is unreachable', async () => {
  const busy = new CloudAgentsDispatch(
    config(),
    { token: TOKEN },
    { fetch: fake(() => json(409, { error: 'A run is already in progress' })).fetch },
  );
  expect(dispatchFailureOf(await thrown(() => busy.sendMessage('sess_1', 'p', ACTOR)))?.code).toBe('busy');
  const down = new CloudAgentsDispatch(
    config(),
    { token: TOKEN },
    { fetch: fake(() => Promise.reject(new TypeError(`connect failed for ${TOKEN}`))).fetch },
  );
  const error = await thrown(() => down.sendMessage('sess_1', 'p', ACTOR));
  expect(dispatchFailureOf(error)?.code).toBe('unreachable');
  expect(everythingSaid(error)).not.toContain(TOKEN);
});

test('readSummary: parsed, the server’s own proof block is ignored, and decimal counts are read', async () => {
  const d = new CloudAgentsDispatch(
    config(),
    { token: TOKEN },
    { fetch: fake(() => json(200, summary())).fetch },
  );
  const read: CloudSummary = await d.readSummary('sess_1');
  expect(read.branch.pushed).toBe(true);
  expect(read.ledger.total).toBe(2);
  // A server that claimed it verified proof is not believed: nothing of the answer reaches the shown proof.
  expect(JSON.stringify(read)).not.toMatch(/"verified":true|"countsTowardReady":true/);
});

test('readSummary: another session, or a shape not understood, is a bad answer', async () => {
  for (const body of [
    summary({ sessionId: 'sess_2' }),
    { nonsense: true },
    summary({ push: { recorded: 'maybe' } }),
  ]) {
    const d = new CloudAgentsDispatch(
      config(),
      { token: TOKEN },
      { fetch: fake(() => json(200, body)).fetch },
    );
    expect(dispatchFailureOf(await thrown(() => d.readSummary('sess_1')))?.code).toBe('bad_answer');
  }
  const html = new CloudAgentsDispatch(
    config(),
    { token: TOKEN },
    { fetch: fake(() => new Response('<html>', { status: 200 })).fetch },
  );
  expect(dispatchFailureOf(await thrown(() => html.readSummary('sess_1')))?.code).toBe('bad_answer');
});

test('a session id is checked before it is put in an address', async () => {
  const f = fake(() => json(200, summary()));
  const d = new CloudAgentsDispatch(config(), { token: TOKEN }, { fetch: f.fetch });
  for (const id of ['../admin', 'a/b', 'a?b', '', 'x'.repeat(65), 'a b']) {
    expect(CLOUD_SESSION_ID.test(id), id).toBe(false);
    await thrown(() => d.readSummary(id));
    await thrown(() => d.sendMessage(id, 'p', ACTOR));
  }
  expect(f.seen).toEqual([]);
});

const table: Array<[number, string, string]> = [
  [401, 'This hand-off token has expired', 'token_expired'],
  [401, 'This hand-off token was revoked', 'token_revoked'],
  [401, 'The person who minted this token is no longer an owner', 'minter_inactive'],
  [401, 'Unknown hand-off token', 'token_invalid'],
  [401, 'Unauthorized', 'token_rejected'],
  [403, 'Frozen: an operator has frozen this organisation', 'frozen'],
  [403, 'The kill switch is on', 'frozen'],
  [403, 'A hand-off token can only call the session routes', 'route_not_allowed'],
  [403, 'Forbidden', 'forbidden'],
  [429, 'This token has made 100 sessions in the last 24 hours', 'session_cap'],
  [429, 'Too many failed attempts', 'throttled'],
  [404, 'No such session', 'not_found'],
  [409, 'busy', 'busy'],
  [400, 'Branch is not accepted', 'refused'],
  [422, 'x', 'refused'],
  [500, 'boom', 'unavailable'],
  [503, 'boom', 'unavailable'],
  [302, 'x', 'bad_answer'],
];

test.each(table)('a %i saying "%s" is %s', async (status, said, code) => {
  expect(classifyRefusal(status, said)).toBe(code);
  const d = new CloudAgentsDispatch(
    config(),
    { token: TOKEN },
    { fetch: fake(() => json(status, { error: said }, status === 429 ? { 'retry-after': '30' } : {})).fetch },
  );
  const error = await thrown(() => d.readSummary('sess_1'));
  const failure = dispatchFailureOf(error);
  expect(failure?.code).toBe(code);
  if (status === 429) expect(failure?.retryAfterSeconds).toBe(30);
});

test('a refusal that echoes the token has it removed everywhere it could be shown', async () => {
  const echoes = [
    `bad token ${TOKEN}`,
    `bad token ${TOKEN.slice(0, 10)}${TOKEN.slice(10)}`,
    `${TOKEN.slice(0, 10)}\n${TOKEN.slice(10)}`,
  ];
  for (const said of echoes) {
    const d = new CloudAgentsDispatch(
      config(),
      { token: TOKEN },
      { fetch: fake(() => json(401, { error: said })).fetch },
    );
    const error = await thrown(() =>
      d.createSession({ repoUrl: 'https://github.com/a/b', branch: 'rf/A-1-x' }, ACTOR),
    );
    expect(everythingSaid(error)).not.toContain(TOKEN);
    expect(everythingSaid(error)).not.toContain('SECRETtokenVALUE');
  }
});

test('Retry-After is read only as digits, and not past a day', async () => {
  for (const [header, expected] of [
    ['45', 45],
    ['soon', undefined],
    ['999999', undefined],
    ['-5', undefined],
  ] as const) {
    const d = new CloudAgentsDispatch(
      config(),
      { token: TOKEN },
      { fetch: fake(() => json(429, { error: 'Too many' }, { 'retry-after': header })).fetch },
    );
    expect(dispatchFailureOf(await thrown(() => d.readSummary('sess_1')))?.retryAfterSeconds).toBe(expected);
  }
});

test('a body that is not JSON, or is huge, says nothing and does not break the classification', async () => {
  const plain = new CloudAgentsDispatch(
    config(),
    { token: TOKEN },
    { fetch: fake(() => new Response('oops', { status: 502 })).fetch },
  );
  expect(dispatchFailureOf(await thrown(() => plain.readSummary('sess_1')))?.code).toBe('unavailable');
  const huge = new CloudAgentsDispatch(
    config(),
    { token: TOKEN },
    { fetch: fake(() => new Response('x'.repeat(2_000_000), { status: 200 })).fetch },
  );
  expect(dispatchFailureOf(await thrown(() => huge.readSummary('sess_1')))?.code).toBe('bad_answer');
});

test('a timeout and a refused redirect each have their own plain words, with no address or token in them', async () => {
  const slow = new CloudAgentsDispatch(
    config(),
    { token: TOKEN },
    { fetch: fake(() => Promise.reject(Object.assign(new Error('x'), { name: 'TimeoutError' }))).fetch },
  );
  expect(dispatchFailureOf(await thrown(() => slow.readSummary('sess_1')))?.code).toBe('timeout');
  const redirect = new CloudAgentsDispatch(
    config(),
    { token: TOKEN },
    {
      fetch: fake(() =>
        Promise.reject(
          new TypeError('fetch failed', {
            cause: new Error(`unexpected redirect to https://evil.example/?t=${TOKEN}`),
          }),
        ),
      ).fetch,
    },
  );
  const error = await thrown(() => redirect.readSummary('sess_1'));
  expect(dispatchFailureOf(error)?.code).toBe('bad_answer');
  expect(everythingSaid(error)).not.toContain('evil.example');
  expect(everythingSaid(error)).not.toContain(TOKEN);
});
