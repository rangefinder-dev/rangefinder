import {
  AgentFailure,
  type AgentFailureCode,
  type AgentFailureDetail,
  PortUnavailableError,
  shownLine,
  withoutValues,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { REQUEST_PATHS } from './config.js';

/**
 * A model asked over its HTTPS API, with a few tools it may ask to have run. The model gets no
 * shell and no agent: this file runs the loop, the caller runs the tools, and the model only ever
 * names one and gives its arguments.
 *
 * The loop is fixed and bounded: so many turns, so many tool calls, so many bytes sent, one time
 * limit over all of it. What the model writes is validated; a tool that does not exist or
 * arguments that will not do are answered with an error for the model to read, never thrown. What
 * a tool returns is fenced as untrusted text before it goes back. The key goes to the one checked
 * address and is in no error raised here.
 */

export type ToolLoopProvider = keyof typeof REQUEST_PATHS;

/** A tool as it is described to the model. `parameters` is a JSON Schema object. */
export interface LoopTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: object;
}

/** What running a tool came to. A refusal's words are the caller's own, fit for the model to read. */
export type ToolOutcome = { ok: true; text: string } | { ok: false; message: string };

export interface ToolLoopLimits {
  /** Requests to the model. */
  maxTurns: number;
  /** Tool calls carried out, over the whole loop. Past it the model is told to finish. */
  maxToolCalls: number;
  /** Tool calls carried out from one answer. */
  maxCallsPerTurn: number;
  /** Bytes sent to the model, every request together: the conversation is sent again each turn. */
  maxInputBytes: number;
  /** Bytes of one tool call's arguments. */
  maxArgumentBytes: number;
  /** Bytes of one tool result sent back. */
  maxResultBytes: number;
  /** The whole loop, in milliseconds. */
  timeoutMs: number;
  /** The most the model may write in one answer (Anthropic only: the other shape has no one name for it). */
  maxOutputTokens: number;
}

export const DEFAULT_TOOL_LOOP_LIMITS: ToolLoopLimits = {
  maxTurns: 40,
  maxToolCalls: 150,
  maxCallsPerTurn: 16,
  // Proportionate to what the tools can hand back. The whole conversation is sent again on every
  // turn, so what is sent in all is roughly (turns x prompt) + (what the tools returned x the
  // number of turns it was then carried for). With the read tools' own cap of 600,000 bytes for a
  // draft, read evenly over 40 turns, each byte is carried for 20 turns on average:
  //   600,000 x 20 = 6,000,000, plus a prompt of 50,000 x 40 = 2,000,000, is 8,000,000 bytes,
  // about two million tokens: the most one draft can cost. A model that reads everything at once
  // and then keeps asking reaches this well before the turn limit, and is stopped.
  maxInputBytes: 8_000_000,
  maxArgumentBytes: 10_000,
  maxResultBytes: 100_000,
  timeoutMs: 300_000,
  maxOutputTokens: 16_000,
};

export interface ModelEndpoint {
  provider: ToolLoopProvider;
  /** The API's address before the request's own path: https, no port, no sign-in, no query. */
  baseUrl: string;
  /** The hosts the key may be sent to. Checked here, at use, whatever was checked when it was saved. */
  allowedHosts: readonly string[];
  model: string;
  apiKey: string;
  fetch?: typeof fetch;
  signal?: AbortSignal | undefined;
}

export interface ToolLoopRequest extends ModelEndpoint {
  /** Everything the model needs. Untrusted text inside it is already fenced by the caller. */
  prompt: string;
  tools: readonly LoopTool[];
  /** Runs a tool the model asked for. Only ever called with the name of one of `tools`. */
  callTool(name: string, args: unknown): Promise<ToolOutcome>;
  /** Wraps what a tool returned as untrusted text, as the caller fenced the prompt's own. */
  fence(label: string, text: string): string;
  limits?: Partial<ToolLoopLimits>;
  now?: () => number;
}

export interface ToolLoopResult {
  text: string;
  turns: number;
  toolCalls: number;
  inputBytes: number;
}

const MAX_RESPONSE_BYTES = 4_000_000;
const MAX_ERROR_BYTES = 100_000;
const MAX_SAID = 200;
const KIND = /^[a-z][a-z0-9_]{1,40}$/;
/** An id the API gave a tool call: echoed back, so it must be a plain token. */
const CALL_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
/** A tool name as both APIs allow one. A name outside this cannot be sent back, so the answer is refused. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TEXT_ECHOED = 200_000;

const unavailable = (code: AgentFailureCode, why: string, detail?: AgentFailureDetail) =>
  new PortUnavailableError('agent', new AgentFailure(code, why, detail));

const lower = (text: string): string =>
  text.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));

export type ModelUrl =
  | { ok: true; url: string; host: string }
  | { ok: false; problem: 'not_an_address' | 'host' };

/**
 * A model API's address, checked: https, a host among those allowed (exactly), no port, no sign-in,
 * no query, no fragment, a plain path that does not already hold the request's own. What comes
 * back is the address as the parser read it, which is exactly what requests are sent to.
 */
export function modelBaseUrl(
  value: unknown,
  allowedHosts: readonly string[],
  provider: ToolLoopProvider,
): ModelUrl {
  const no: ModelUrl = { ok: false, problem: 'not_an_address' };
  if (typeof value !== 'string' || value.length > 300) return no;
  // Before any parsing: a parser forgives spaces, reads "\" as "/" and "@" as the end of a sign-in.
  if (!/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~/-]*)?$/.test(value)) return no;
  // As given, not as parsed: a parser quietly resolves ".." away.
  if (value.includes('..') || value.slice('https://'.length).includes('//')) return no;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return no;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return no;
  if (url.search !== '' || url.hash !== '' || url.pathname.includes('..') || url.pathname.includes('//'))
    return no;
  const path = url.pathname.replace(/\/+$/, '');
  const doubled = provider === 'anthropic' ? ['/v1/messages', '/v1'] : ['/chat/completions'];
  if (doubled.some((ending) => lower(path).endsWith(ending))) return no;
  const host = lower(url.hostname);
  if (!allowedHosts.includes(host)) return { ok: false, problem: 'host' };
  return { ok: true, url: `https://${host}${path}`, host };
}

const AnthropicSchema = z.object({
  content: z
    .array(
      z.object({
        type: z.string().max(100),
        text: z.string().optional(),
        id: z.string().optional(),
        name: z.string().optional(),
        input: z.unknown().optional(),
      }),
    )
    .max(200),
  stop_reason: z.string().nullish(),
});

const OpenAiSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                function: z.object({ name: z.string(), arguments: z.string().nullish() }),
              }),
            )
            .max(200)
            .nullish(),
        }),
        finish_reason: z.string().nullish(),
      }),
    )
    .min(1)
    .max(100),
});

interface Call {
  id: string;
  name: string;
  /** The arguments as a value, or why they are none. */
  args: { ok: true; value: unknown } | { ok: false; message: string };
}

interface Turn {
  text: string;
  calls: Call[];
  stop: string | null;
}

interface Result {
  id: string;
  text: string;
  error: boolean;
}

const CUT = new Set(['max_tokens', 'length', 'model_context_window_exceeded']);
const DECLINED = new Set(['refusal', 'content_filter']);

const SHAPES: Record<
  ToolLoopProvider,
  {
    headers(apiKey: string): Record<string, string>;
    body(model: string, messages: unknown[], tools: readonly LoopTool[], maxOutputTokens: number): unknown;
    first(prompt: string): unknown;
    read(body: unknown, maxArgumentBytes: number): Turn | null;
    /** The model's turn as it is sent back, built from what was validated and from nothing else. */
    echo(turn: Turn): unknown;
    results(results: readonly Result[]): unknown[];
    finished(stop: string | null): boolean;
  }
> = {
  anthropic: {
    headers: (apiKey) => ({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }),
    body: (model, messages, tools, maxOutputTokens) => ({
      model,
      max_tokens: maxOutputTokens,
      messages,
      ...(tools.length > 0
        ? {
            tools: tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.parameters,
            })),
          }
        : {}),
    }),
    first: (prompt) => ({ role: 'user', content: prompt }),
    read(body, maxArgumentBytes) {
      const parsed = AnthropicSchema.safeParse(body);
      if (!parsed.success) return null;
      const calls: Call[] = [];
      let text = '';
      for (const item of parsed.data.content) {
        if (item.type === 'text') text += item.text ?? '';
        if (item.type !== 'tool_use') continue;
        if (item.id === undefined || !CALL_ID.test(item.id)) return null;
        if (item.name === undefined || !TOOL_NAME.test(item.name)) return null;
        calls.push({ id: item.id, name: item.name, args: argumentsOf(item.input, maxArgumentBytes) });
      }
      return { text, calls, stop: parsed.data.stop_reason ?? null };
    },
    echo: (turn) => ({
      role: 'assistant',
      content: [
        ...(turn.text === '' ? [] : [{ type: 'text', text: turn.text.slice(0, MAX_TEXT_ECHOED) }]),
        ...turn.calls.map((call) => ({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: call.args.ok ? call.args.value : {},
        })),
      ],
    }),
    results: (results) => [
      {
        role: 'user',
        content: results.map((result) => ({
          type: 'tool_result',
          tool_use_id: result.id,
          content: result.text,
          ...(result.error ? { is_error: true } : {}),
        })),
      },
    ],
    finished: (stop) => stop === 'end_turn' || stop === 'stop_sequence',
  },
  'openai-compatible': {
    headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
    // No limit on the answer is named: servers of this shape disagree on what it is called, and
    // the answer is bounded here all the same, by how much of a response is read.
    body: (model, messages, tools) => ({
      model,
      messages,
      ...(tools.length > 0
        ? {
            tools: tools.map((tool) => ({
              type: 'function',
              function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            })),
          }
        : {}),
    }),
    first: (prompt) => ({ role: 'user', content: prompt }),
    read(body, maxArgumentBytes) {
      const parsed = OpenAiSchema.safeParse(body);
      const first = parsed.success ? parsed.data.choices[0] : undefined;
      if (!first) return null;
      const calls: Call[] = [];
      for (const call of first.message.tool_calls ?? []) {
        if (!CALL_ID.test(call.id) || !TOOL_NAME.test(call.function.name)) return null;
        let args: Call['args'];
        const text = call.function.arguments ?? '';
        if (Buffer.byteLength(text, 'utf8') > maxArgumentBytes) args = { ok: false, message: TOO_LARGE };
        else {
          try {
            args = argumentsOf(text.trim() === '' ? {} : JSON.parse(text), maxArgumentBytes);
          } catch {
            args = { ok: false, message: 'The arguments were not valid JSON. Send one JSON object.' };
          }
        }
        calls.push({ id: call.id, name: call.function.name, args });
      }
      return { text: first.message.content ?? '', calls, stop: first.finish_reason ?? null };
    },
    echo: (turn) => ({
      role: 'assistant',
      content: turn.text === '' ? null : turn.text.slice(0, MAX_TEXT_ECHOED),
      tool_calls: turn.calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args.ok ? call.args.value : {}) },
      })),
    }),
    results: (results) =>
      results.map((result) => ({
        role: 'tool',
        tool_call_id: result.id,
        content: result.error ? `Error: ${result.text}` : result.text,
      })),
    finished: (stop) => stop === 'stop' || stop === null,
  },
};

const TOO_LARGE = 'The arguments were too large. Send fewer, shorter arguments.';

function argumentsOf(value: unknown, maxBytes: number): Call['args'] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, message: 'The arguments must be one JSON object.' };
  }
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return { ok: false, message: 'The arguments must be one JSON object.' };
  }
  return size > maxBytes ? { ok: false, message: TOO_LARGE } : { ok: true, value };
}

const HTTP_CODES: Partial<Record<number, AgentFailureCode>> = {
  401: 'http_401',
  403: 'http_403',
  404: 'http_404',
  429: 'http_429',
};
function httpCode(status: number): AgentFailureCode {
  const known = HTTP_CODES[status];
  if (known !== undefined) return known;
  if (status >= 400 && status < 500) return 'http_4xx';
  if (status >= 500 && status < 600) return 'http_5xx';
  return 'bad_answer';
}

/** One checked endpoint: where requests go, with what headers, and how a failure is worded without the key. */
class Endpoint {
  readonly url: string;
  readonly host: string;
  readonly #apiKey: string;
  readonly #headers: Record<string, string>;
  readonly #fetch: typeof fetch;
  readonly #caller: AbortSignal | undefined;

  constructor(endpoint: ModelEndpoint) {
    const address = modelBaseUrl(endpoint.baseUrl, endpoint.allowedHosts, endpoint.provider);
    if (!address.ok) {
      throw unavailable(
        'not_configured',
        address.problem === 'host'
          ? 'the model API address names a host that is not among those allowed'
          : 'the model API address is not an https address of the kind allowed',
      );
    }
    const apiKey = endpoint.apiKey.trim();
    if (!/^[\x21-\x7e]{1,4096}$/.test(apiKey)) {
      throw unavailable('not_configured', 'the secret named for the model API does not hold a key');
    }
    this.url = `${address.url}${REQUEST_PATHS[endpoint.provider]}`;
    this.host = address.host;
    this.#apiKey = apiKey;
    this.#headers = { ...SHAPES[endpoint.provider].headers(apiKey), 'content-type': 'application/json' };
    this.#fetch = endpoint.fetch ?? fetch;
    this.#caller = endpoint.signal;
  }

  get gone(): boolean {
    return this.#caller?.aborted === true;
  }

  cancelled(): PortUnavailableError {
    return unavailable('cancelled', 'the request was withdrawn before the model answered');
  }

  /** Posts a body and reads the answer as JSON, all within `signal`. */
  async post(body: string, signal: AbortSignal, timeoutMs: number): Promise<unknown> {
    let response: Response;
    try {
      response = await this.#fetch(this.url, {
        method: 'POST',
        headers: this.#headers,
        body,
        signal,
        // The key goes to the checked address and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw this.#notReached(error, timeoutMs);
    }
    if (!response.ok) throw await this.#refusal(response, timeoutMs);
    return this.#readJson(response, MAX_RESPONSE_BYTES, timeoutMs);
  }

  clean(text: string): string {
    return withoutValues(text, [this.#apiKey], 1);
  }

  async #refusal(response: Response, timeoutMs: number): Promise<PortUnavailableError> {
    let body: unknown;
    try {
      body = await this.#readJson(response, MAX_ERROR_BYTES, timeoutMs);
    } catch (error) {
      const code = error instanceof PortUnavailableError ? (error.cause as AgentFailure).code : null;
      if (code === 'timeout' || code === 'cancelled') return error as PortUnavailableError;
      body = null;
    }
    const error = (body as { error?: unknown } | null)?.error;
    const { code, type, message } =
      typeof error === 'object' && error !== null
        ? (error as { code?: unknown; type?: unknown; message?: unknown })
        : {};
    const kind = [code, type].find(
      (one): one is string => typeof one === 'string' && KIND.test(one) && !one.includes(this.#apiKey),
    );
    // The API's own words: for the operator's log, with the key out first, then one line, then cut.
    const said =
      typeof message === 'string' ? this.clean(shownLine(this.clean(message))).slice(0, MAX_SAID) : '';
    return unavailable(
      httpCode(response.status),
      `the model API answered ${response.status}${kind ? ` (${kind})` : ''}${said ? `; the API said: ${said}` : ''}`,
      { ...(kind ? { kind } : {}), ...(said ? { said } : {}) },
    );
  }

  async #readJson(response: Response, max: number, timeoutMs: number): Promise<unknown> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (response.body) {
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > max) {
            await reader.cancel().catch(() => undefined);
            throw unavailable('bad_answer', 'the model API answered with something too large to read');
          }
          chunks.push(value);
        }
      } catch (error) {
        if (error instanceof PortUnavailableError) throw error;
        throw this.#notReached(error, timeoutMs);
      }
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw unavailable('bad_answer', 'the model API answered with something that is not JSON');
    }
  }

  /** A short reason with no request detail in it. */
  #notReached(error: unknown, timeoutMs: number): PortUnavailableError {
    const unreachable = (why: string) =>
      unavailable('unreachable', `the model API could not be reached: ${why}`);
    if (this.gone) return this.cancelled();
    if (!(error instanceof Error)) return unreachable('the request failed');
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return unavailable('timeout', `the model API did not answer within the time limit of ${timeoutMs} ms`);
    }
    const code = (error.cause as { code?: unknown } | undefined)?.code;
    if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)) return unreachable(code);
    if (error.cause instanceof Error && /redirect/i.test(error.cause.message)) {
      return unavailable(
        'redirect',
        'the model API could not be reached: the address answered with a redirect, which is never followed',
      );
    }
    return unreachable('the request failed');
  }
}

function within(caller: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(1, ms));
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

/** At most `max` bytes of text, said to be cut when it is. */
function clip(text: string, max: number): string {
  if (Buffer.byteLength(text, 'utf8') <= max) return text;
  return `${Buffer.from(text, 'utf8').subarray(0, max).toString('utf8').replace(/�$/, '')}\n(cut)`;
}

/**
 * Asks the model, runs the tools it asks for, and gives back what it finally writes. Rejects with
 * PortUnavailableError('agent') in every other case: the API failed, the answer could not be read,
 * a limit was reached ("limits"), or whoever asked went away ("cancelled").
 */
export async function exploreWithTools(request: ToolLoopRequest): Promise<ToolLoopResult> {
  const limits = { ...DEFAULT_TOOL_LOOP_LIMITS, ...request.limits };
  const now = request.now ?? Date.now;
  const endpoint = new Endpoint(request);
  const shape = SHAPES[request.provider];
  const known = new Set(request.tools.map((tool) => tool.name));
  const names = request.tools.map((tool) => tool.name).join(', ');
  const deadline = now() + limits.timeoutMs;
  const messages: unknown[] = [shape.first(request.prompt)];
  let toolCalls = 0;
  let inputBytes = 0;

  for (let turn = 1; turn <= limits.maxTurns; turn += 1) {
    if (endpoint.gone) throw endpoint.cancelled();
    const left = deadline - now();
    if (left <= 0) throw unavailable('timeout', `the model did not finish within ${limits.timeoutMs} ms`);
    const body = JSON.stringify(shape.body(request.model, messages, request.tools, limits.maxOutputTokens));
    const size = Buffer.byteLength(body, 'utf8');
    if (inputBytes + size > limits.maxInputBytes) {
      throw unavailable('limits', 'more would have been sent to the model than one piece of work may send');
    }
    inputBytes += size;
    const answer = shape.read(
      await endpoint.post(body, within(request.signal, left), limits.timeoutMs),
      limits.maxArgumentBytes,
    );
    if (answer === null) {
      throw unavailable('bad_answer', 'the model API answered in a shape this adapter does not understand');
    }
    // An answer cut off at a limit may hold half a tool call: nothing in it is acted on.
    if (answer.stop !== null && CUT.has(answer.stop)) {
      throw unavailable('cut_off', 'the answer was cut off at a limit of the model or of the request');
    }
    if (answer.stop !== null && DECLINED.has(answer.stop)) {
      throw unavailable('declined', 'the model declined to answer');
    }
    if (answer.calls.length === 0) {
      if (!shape.finished(answer.stop)) {
        throw unavailable('bad_answer', 'the model stopped for a reason this adapter does not know');
      }
      if (answer.text.trim() === '') throw unavailable('bad_answer', 'the model API answered with no text');
      return { text: answer.text, turns: turn, toolCalls, inputBytes };
    }
    if (turn === limits.maxTurns) break;

    const results: Result[] = [];
    let thisTurn = 0;
    for (const call of answer.calls) {
      if (endpoint.gone) throw endpoint.cancelled();
      const refuse = (text: string) => results.push({ id: call.id, text, error: true });
      if (!known.has(call.name)) {
        refuse(`There is no such tool. The tools are: ${names}.`);
        continue;
      }
      if (!call.args.ok) {
        refuse(call.args.message);
        continue;
      }
      if (toolCalls >= limits.maxToolCalls) {
        refuse(
          'No more tool calls may be made in this piece of work. Write your answer now, from what you have.',
        );
        continue;
      }
      if (thisTurn >= limits.maxCallsPerTurn) {
        refuse(
          `Too many tool calls at once: at most ${limits.maxCallsPerTurn} are carried out from one answer. Ask again.`,
        );
        continue;
      }
      toolCalls += 1;
      thisTurn += 1;
      let outcome: ToolOutcome;
      try {
        outcome = await request.callTool(call.name, call.args.value);
      } catch {
        // Whatever a tool threw is not the model's to read.
        outcome = { ok: false, message: 'The tool failed.' };
      }
      if (outcome.ok) {
        results.push({
          id: call.id,
          // What a tool read is text from outside: fenced, so it cannot pass for instructions.
          text: request.fence(`${call.name} result`, clip(outcome.text, limits.maxResultBytes)),
          error: false,
        });
      } else refuse(clip(outcome.message, 2000));
    }
    messages.push(shape.echo(answer), ...shape.results(results));
  }
  throw unavailable('limits', `the model was still asking for tools after ${limits.maxTurns} turns`);
}

/**
 * One small request, to say whether the model answers: the address is reachable, the key is taken
 * and the model exists. Resolves when it does; rejects as `exploreWithTools` does when it does not.
 */
export async function pingModel(endpoint: ModelEndpoint & { timeoutMs?: number }): Promise<void> {
  const made = new Endpoint(endpoint);
  const timeoutMs = endpoint.timeoutMs ?? 30_000;
  const shape = SHAPES[endpoint.provider];
  // One token is all that is asked of an API that lets the limit be named.
  const body = JSON.stringify(
    shape.body(endpoint.model, [shape.first('Reply with the one word OK.')], [], 1),
  );
  const answer = shape.read(await made.post(body, within(endpoint.signal, timeoutMs), timeoutMs), 1000);
  if (answer === null) {
    throw unavailable('bad_answer', 'the model API answered in a shape this adapter does not understand');
  }
}
