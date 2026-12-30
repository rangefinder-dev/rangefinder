import {
  AgentFailure,
  type AgentFailureCode,
  type AgentFailureDetail,
  type AgentRequest,
  type AgentResult,
  type AgentRuntime,
  PortUnavailableError,
  shownLine,
  withoutValues,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import {
  type ApiAgentConfig,
  ApiAgentConfigError,
  apiBaseUrl,
  apiTokenLimitField,
  REQUEST_PATHS,
} from './config.js';

/** Far more than the longest answer allowed (32,000 tokens) could come to. */
const MAX_RESPONSE_BYTES = 4_000_000;
/** An error body is a few lines; only its kind and its message are read. */
const MAX_ERROR_BYTES = 100_000;
/** Busy, in the three ways model APIs say it. Only these are worth a second try. */
const BUSY = new Set([429, 503, 529]);
const MAX_WAIT_MS = 20_000;
const DEFAULT_WAIT_MS = 1_000;
/** "Retry at once" is still given a moment: an immediate second try would meet the same busy answer. */
const MIN_WAIT_MS = 250;
/** A kind of error as APIs name them: a short token, never a sentence. */
const KIND = /^[a-z][a-z0-9_]{1,40}$/;
/** How much of an API's own account of its failure is passed on. */
const MAX_SAID = 200;
/** A reason for stopping as APIs name them. Anything else is not repeated. */
const STOP_NAME = /^[a-z_]{1,40}$/;

const unavailable = (code: AgentFailureCode, why: string, detail?: AgentFailureDetail) =>
  new PortUnavailableError('agent', new AgentFailure(code, why, detail));

export interface ApiAgentCredentials {
  apiKey: string;
}

export interface ApiAgentOptions {
  fetch?: typeof fetch;
  /** How the wait before the one retry is spent. Tests pass their own. */
  sleep?: (ms: number) => Promise<void>;
  /** The time in milliseconds, for deciding whether the wait fits in what is left. Tests pass their own. */
  now?: () => number;
}

/** Items of an answer. Kinds other than text (thinking, tool use) are passed over. */
const AnthropicAnswerSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).max(10_000),
  stop_reason: z.string().nullish(),
});

const OpenAiAnswerSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullish() }),
        finish_reason: z.string().nullish(),
      }),
    )
    .min(1)
    .max(1_000),
});

interface Answer {
  text: string;
  /** Why the model stopped, in the API's word for it. Null when it gave none. */
  stop: string | null;
}

/**
 * Reasons for stopping that mean the same in both API shapes. Neither list is the test of a
 * finished answer: that is each provider's own short list, and whatever is on none of the lists is
 * refused, so a reason invented after this was written cannot pass for an answer.
 */
const CUT_AT_LIMIT = new Set(['max_tokens', 'length']);
const CUT_AT_WINDOW = new Set(['model_context_window_exceeded']);
const DECLINED = new Set(['refusal', 'content_filter']);

/**
 * What differs between the APIs: how the key is carried, what the limit is called, where the
 * answer is and what says it is finished. Another API of the same kind (a key in a header, JSON
 * in, JSON out) is one more entry.
 */
const PROVIDERS: Record<
  ApiAgentConfig['provider'],
  {
    headers(apiKey: string): Record<string, string>;
    tokenLimitField(config: ApiAgentConfig): string;
    /** The answer, or null when the body is not the documented shape. */
    answer(body: unknown): Answer | null;
    /** Whether the model stopped because it had finished. An allow-list: nothing else is an answer. */
    finished(stop: string | null): boolean;
  }
> = {
  anthropic: {
    headers: (apiKey) => ({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }),
    tokenLimitField: () => 'max_tokens',
    answer(body) {
      const parsed = AnthropicAnswerSchema.safeParse(body);
      if (!parsed.success) return null;
      const text = parsed.data.content
        .map((item) => (item.type === 'text' ? (item.text ?? '') : ''))
        .join('');
      return { text, stop: parsed.data.stop_reason ?? null };
    },
    finished: (stop) => stop === 'end_turn' || stop === 'stop_sequence',
  },
  'openai-compatible': {
    headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
    tokenLimitField: apiTokenLimitField,
    answer(body) {
      const parsed = OpenAiAnswerSchema.safeParse(body);
      const first = parsed.success ? parsed.data.choices[0] : undefined;
      if (!first) return null;
      return { text: first.message.content ?? '', stop: first.finish_reason ?? null };
    },
    // Servers of this shape often leave the reason out of an answer that simply ended.
    finished: (stop) => stop === 'stop' || stop === null,
  },
};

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
  // Neither success nor a refusal: nothing an API of this kind is documented to send.
  return 'bad_answer';
}

/**
 * A model asked over its HTTPS API: one request per prompt, no tools, nothing read but the prompt.
 * The key goes to the configured address and nowhere else, and is in no error this class raises:
 * anything taken from a response has the key replaced before it is shortened or passed on.
 */
export class ApiAgent implements AgentRuntime {
  readonly #config: ApiAgentConfig;
  readonly #url: string;
  readonly #apiKey: string;
  readonly #headers: Record<string, string>;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #now: () => number;

  constructor(config: ApiAgentConfig, credentials: ApiAgentCredentials, options: ApiAgentOptions = {}) {
    // A secret store often adds a newline; anything else odd would fail later, inside fetch, in words we do not control.
    const apiKey = credentials.apiKey.trim();
    if (!/^[\x21-\x7e]{1,4096}$/.test(apiKey)) {
      throw new ApiAgentConfigError(
        config.apiKeyEnv,
        'does not hold an API key: a key is one line of plain characters with no spaces',
      );
    }
    this.#config = config;
    this.#url = `${apiBaseUrl(config)}${REQUEST_PATHS[config.provider]}`;
    this.#apiKey = apiKey;
    this.#headers = { ...PROVIDERS[config.provider].headers(apiKey), 'content-type': 'application/json' };
    this.#fetch = options.fetch ?? fetch;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#now = options.now ?? Date.now;
  }

  /** Reads the key from the variable the config names. */
  static fromEnv(
    config: ApiAgentConfig,
    env: Record<string, string | undefined>,
    options: ApiAgentOptions = {},
  ): ApiAgent {
    const apiKey = env[config.apiKeyEnv];
    if (!apiKey) throw new ApiAgentConfigError(config.apiKeyEnv, 'is not set');
    return new ApiAgent(config, { apiKey }, options);
  }

  async run(request: AgentRequest): Promise<AgentResult> {
    if (request.signal?.aborted)
      throw unavailable('cancelled', 'the request was withdrawn before the model answered');
    try {
      return await this.#run(request);
    } catch (error) {
      // Whatever the request failed with once it was withdrawn, it was withdrawn.
      if (request.signal?.aborted)
        throw unavailable('cancelled', 'the request was withdrawn before the model answered');
      throw error;
    }
  }

  async #run(request: AgentRequest): Promise<AgentResult> {
    const { model, maxOutputTokens, timeoutMs } = this.#config;
    const provider = PROVIDERS[this.#config.provider];
    const body = JSON.stringify({
      model,
      [provider.tokenLimitField(this.#config)]: maxOutputTokens,
      messages: [{ role: 'user', content: request.prompt }],
    });
    // One limit for the whole answer: the first try, the wait and the second try share it, and it
    // covers the reading of each response as well as the wait for it.
    const deadline = this.#now() + timeoutMs;
    const limit = AbortSignal.timeout(timeoutMs);
    const signal = request.signal ? AbortSignal.any([limit, request.signal]) : limit;
    let response = await this.#post(body, signal);
    if (BUSY.has(response.status)) {
      // Once, and only for "busy": any other failure would fail the same way again.
      const wait = retryAfterMs(response.headers.get('retry-after'));
      // Only when the wait leaves time for an answer after it. Otherwise the busy answer is the answer.
      if (wait < deadline - this.#now()) {
        // Let go of the first answer without waiting on it: nothing in it is wanted.
        void response.body?.cancel().catch(() => undefined);
        await this.#sleep(wait);
        response = await this.#post(body, signal);
      }
    }
    if (!response.ok) throw await this.#refusal(response);
    const answer = provider.answer(await this.#readJson(response, MAX_RESPONSE_BYTES));
    if (answer === null) {
      throw unavailable('bad_answer', 'the model API answered in a shape this adapter does not understand');
    }
    // Before the text is looked at: text that came with any other reason for stopping is not an answer.
    if (!provider.finished(answer.stop)) throw this.#stopped(answer.stop);
    if (answer.text.trim() === '') throw unavailable('bad_answer', 'the model API answered with no text');
    return { text: answer.text };
  }

  /** Why an answer that did not finish is refused, in words. */
  #stopped(stop: string | null): PortUnavailableError {
    if (stop !== null && CUT_AT_LIMIT.has(stop)) {
      return unavailable(
        'cut_off',
        `the answer was cut off at maxOutputTokens (${this.#config.maxOutputTokens}): raise agent.maxOutputTokens, or give the check less to read`,
      );
    }
    if (stop !== null && CUT_AT_WINDOW.has(stop)) {
      return unavailable(
        'cut_off',
        'the answer was cut off: the prompt and the answer together are more than the model can hold. Give the check less to read, or use a model that holds more',
      );
    }
    if (stop !== null && DECLINED.has(stop)) return unavailable('declined', 'the model declined to answer');
    // Only a name is repeated: the reason is the API's text, and could otherwise say anything.
    const name = stop === null ? 'none given' : STOP_NAME.test(stop) ? stop : 'not a name';
    return unavailable(
      'bad_answer',
      `the model stopped for a reason this adapter does not know (${withoutValues(name, [this.#apiKey], 1)})`,
    );
  }

  /**
   * What an answer that is not a success comes to: its status, the API's own name for the kind of
   * error, and the API's own words, marked as the API's. The words are free text from outside, so
   * they are for reading only: the key is replaced, they are made one line, and only then cut.
   */
  async #refusal(response: Response): Promise<PortUnavailableError> {
    let body: unknown;
    try {
      body = await this.#readJson(response, MAX_ERROR_BYTES);
    } catch (error) {
      // The time ran out while the refusal was being read: that is the failure to report.
      if (error instanceof PortUnavailableError && (error.cause as AgentFailure).code === 'timeout') {
        return error;
      }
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
    const said = typeof message === 'string' ? this.#shown(message) : '';
    return unavailable(
      httpCode(response.status),
      `the model API answered ${response.status}${kind ? ` (${kind})` : ''}${said ? `; the API said: ${said}` : ''}`,
      { ...(kind ? { kind } : {}), ...(said ? { said } : {}) },
    );
  }

  /** Text from a response, fit to pass on: the key out first, then one line, then the cut. */
  #shown(text: string): string {
    const clean = (value: string) => withoutValues(value, [this.#apiKey], 1);
    // Again after the line is made: taking characters out could bring the two halves of the key together.
    return clean(shownLine(clean(text))).slice(0, MAX_SAID);
  }

  async #post(body: string, signal: AbortSignal): Promise<Response> {
    try {
      return await this.#fetch(this.#url, {
        method: 'POST',
        headers: this.#headers,
        body,
        signal,
        // The key goes to the configured address and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw this.#notReached(error);
    }
  }

  /** The body as JSON, reading no more than `max` bytes. The message quotes none of what came back. */
  async #readJson(response: Response, max: number): Promise<unknown> {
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
        throw this.#notReached(error);
      }
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw unavailable('bad_answer', 'the model API answered with something that is not JSON');
    }
  }

  /** A short reason with no request detail in it: a timeout, or the network's own error code and nothing else. */
  #notReached(error: unknown): PortUnavailableError {
    const unreachable = (why: string) =>
      unavailable('unreachable', `the model API could not be reached: ${why}`);
    if (!(error instanceof Error)) return unreachable('the request failed');
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return unavailable(
        'timeout',
        `the model API did not answer within the time limit of ${this.#config.timeoutMs} ms`,
      );
    }
    const code = (error.cause as { code?: unknown } | undefined)?.code;
    if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)) return unreachable(code);
    // How a refused redirect arrives from Node's fetch: the address is wrong, not the network.
    if (error.cause instanceof Error && /redirect/i.test(error.cause.message)) {
      return unavailable(
        'redirect',
        'the model API could not be reached: the address answered with a redirect, which is never followed',
      );
    }
    return unreachable('the request failed');
  }
}

/** How long to wait before the one retry: what the API asks for, within bounds. */
export function retryAfterMs(header: string | null, now: number = Date.now()): number {
  if (header === null) return DEFAULT_WAIT_MS;
  const text = header.trim();
  const seconds = /^[0-9.eE+-]+$/.test(text) ? Number(text) : Number.NaN;
  let wait: number;
  if (!Number.isNaN(seconds)) wait = seconds * 1000;
  else {
    // The other form the header may take: a date.
    const at = text.length <= 64 ? Date.parse(text) : Number.NaN;
    if (Number.isNaN(at)) return DEFAULT_WAIT_MS;
    wait = at - now;
  }
  // A date already past means "now"; a negative number means nothing, so the usual wait is kept.
  if (wait < 0) return Number.isNaN(seconds) ? MIN_WAIT_MS : DEFAULT_WAIT_MS;
  return Math.max(MIN_WAIT_MS, Math.min(Math.round(wait), MAX_WAIT_MS));
}
