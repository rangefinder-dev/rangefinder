import {
  type AgentRequest,
  type AgentResult,
  type AgentRuntime,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { type ApiAgentConfig, ApiAgentConfigError, apiBaseUrl } from './config.js';

/** Far more than the longest answer allowed (32,000 tokens) could come to. */
const MAX_RESPONSE_BYTES = 4_000_000;
/** An error body is a few lines; only its kind is read. */
const MAX_ERROR_BYTES = 100_000;
/** Busy, in the three ways model APIs say it. Only these are worth a second try. */
const BUSY = new Set([429, 503, 529]);
const MAX_WAIT_MS = 20_000;
const DEFAULT_WAIT_MS = 1_000;
/** A kind of error as APIs name them: a short token, never a sentence. */
const KIND = /^[A-Za-z0-9_.-]{1,60}$/;

const unavailable = (why: string) => new PortUnavailableError('agent', new Error(why));

export interface ApiAgentCredentials {
  apiKey: string;
}

export interface ApiAgentOptions {
  fetch?: typeof fetch;
  /** How the wait before the one retry is spent. Tests pass their own. */
  sleep?: (ms: number) => Promise<void>;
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
  /** True when the model stopped because it reached the limit, not because it had finished. */
  cut: boolean;
}

/**
 * What differs between the APIs: where the request goes, how the key is carried, and where the
 * answer is. Another API of the same kind (a key in a header, JSON in, JSON out) is one more entry.
 */
const PROVIDERS: Record<
  ApiAgentConfig['provider'],
  {
    path: string;
    headers(apiKey: string): Record<string, string>;
    /** The answer, or null when the body is not the documented shape. */
    answer(body: unknown): Answer | null;
  }
> = {
  anthropic: {
    path: '/v1/messages',
    headers: (apiKey) => ({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }),
    answer(body) {
      const parsed = AnthropicAnswerSchema.safeParse(body);
      if (!parsed.success) return null;
      const text = parsed.data.content
        .map((item) => (item.type === 'text' ? (item.text ?? '') : ''))
        .join('');
      return { text, cut: parsed.data.stop_reason === 'max_tokens' };
    },
  },
  'openai-compatible': {
    path: '/chat/completions',
    headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
    answer(body) {
      const parsed = OpenAiAnswerSchema.safeParse(body);
      const first = parsed.success ? parsed.data.choices[0] : undefined;
      if (!first) return null;
      return { text: first.message.content ?? '', cut: first.finish_reason === 'length' };
    },
  },
};

/**
 * A model asked over its HTTPS API: one request per prompt, no tools, nothing read but the prompt.
 * The key goes to the configured address and nowhere else, and is in no error this class raises.
 */
export class ApiAgent implements AgentRuntime {
  readonly #config: ApiAgentConfig;
  readonly #url: string;
  readonly #headers: Record<string, string>;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(config: ApiAgentConfig, credentials: ApiAgentCredentials, options: ApiAgentOptions = {}) {
    // A secret store often adds a newline; anything else odd would fail later, inside fetch, in words we do not control.
    const apiKey = credentials.apiKey.trim();
    if (!/^[\x21-\x7e]{1,4096}$/.test(apiKey)) {
      throw new ApiAgentConfigError(
        `The environment variable ${config.apiKeyEnv} does not hold an API key: a key is one line of plain characters with no spaces.`,
      );
    }
    const provider = PROVIDERS[config.provider];
    this.#config = config;
    this.#url = `${apiBaseUrl(config)}${provider.path}`;
    this.#headers = { ...provider.headers(apiKey), 'content-type': 'application/json' };
    this.#fetch = options.fetch ?? fetch;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Reads the key from the variable the config names. */
  static fromEnv(
    config: ApiAgentConfig,
    env: Record<string, string | undefined>,
    options: ApiAgentOptions = {},
  ): ApiAgent {
    const apiKey = env[config.apiKeyEnv];
    if (!apiKey) {
      throw new ApiAgentConfigError(
        `The environment variable ${config.apiKeyEnv} (named by apiKeyEnv) is not set.`,
      );
    }
    return new ApiAgent(config, { apiKey }, options);
  }

  async run(request: AgentRequest): Promise<AgentResult> {
    const { model, maxOutputTokens } = this.#config;
    const body = JSON.stringify({
      model,
      max_tokens: maxOutputTokens,
      messages: [{ role: 'user', content: request.prompt }],
    });
    let response = await this.#post(body);
    if (BUSY.has(response.status)) {
      // Once, and only for "busy": any other failure would fail the same way again.
      const wait = retryAfterMs(response.headers.get('retry-after'));
      // Let go of the first answer without waiting on it: nothing in it is wanted.
      void response.body?.cancel().catch(() => undefined);
      await this.#sleep(wait);
      response = await this.#post(body);
    }
    if (!response.ok) {
      const kind = await errorKind(response);
      throw unavailable(`the model API answered ${response.status}${kind ? ` (${kind})` : ''}`);
    }
    const answer = PROVIDERS[this.#config.provider].answer(await readJson(response, MAX_RESPONSE_BYTES));
    if (answer === null)
      throw unavailable('the model API answered in a shape this adapter does not understand');
    if (answer.cut) {
      throw unavailable(
        `the answer was cut off at maxOutputTokens (${maxOutputTokens}): raise agent.maxOutputTokens, or give the check less to read`,
      );
    }
    if (answer.text.trim() === '') throw unavailable('the model API answered with no text');
    return { text: answer.text };
  }

  async #post(body: string): Promise<Response> {
    try {
      return await this.#fetch(this.#url, {
        method: 'POST',
        headers: this.#headers,
        body,
        // Covers the reading of the answer as well as the wait for it.
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The key goes to the configured address and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw unavailable(`the model API could not be reached: ${describeFailure(error)}`);
    }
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
  if (wait < 0) return Number.isNaN(seconds) ? 0 : DEFAULT_WAIT_MS;
  return Math.min(Math.round(wait), MAX_WAIT_MS);
}

/**
 * The kind of error, from `{ error: { type, code } }` as both API shapes write it. Only a short
 * token is passed on: the message beside it is free text from outside, and could repeat anything.
 */
async function errorKind(response: Response): Promise<string> {
  let body: unknown;
  try {
    body = await readJson(response, MAX_ERROR_BYTES);
  } catch {
    return '';
  }
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error !== 'object' || error === null) return '';
  const { code, type } = error as { code?: unknown; type?: unknown };
  for (const kind of [code, type]) if (typeof kind === 'string' && KIND.test(kind)) return kind;
  return '';
}

/** The body as JSON, reading no more than `max` bytes. The message quotes none of what came back. */
async function readJson(response: Response, max: number): Promise<unknown> {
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
          throw unavailable('the model API answered with something too large to read');
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof PortUnavailableError) throw error;
      throw unavailable(`the model API could not be reached: ${describeFailure(error)}`);
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw unavailable('the model API answered with something that is not JSON');
  }
}

/** A short reason with no request detail in it: a timeout, or the network's own error code and nothing else. */
function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'the request failed';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)) return code;
  // How a refused redirect arrives from Node's fetch: the address is wrong, not the network.
  if (error.cause instanceof Error && /redirect/i.test(error.cause.message)) {
    return 'the address answered with a redirect, which is never followed';
  }
  return 'the request failed';
}
