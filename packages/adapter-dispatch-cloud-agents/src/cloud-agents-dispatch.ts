import type { CloudProblemCode, CloudSummary } from '@rangefinder-dev/core';
import { CLOUD_SESSION_ID, CloudSummarySchema } from '@rangefinder-dev/core';
import {
  type AgentDispatch,
  type DispatchSent,
  type DispatchSessionRequest,
  dispatchUnavailable,
  PortUnavailableError,
  shownLine,
  withoutValues,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { type CloudAgentsConfig, CloudAgentsConfigError, isCloudAgentsUrl, TOKEN_SHAPE } from './config.js';

export interface CloudAgentsOptions {
  /** The HTTP client. Left out, the platform's. Tests pass a stand-in: no test reaches a network. */
  fetch?: typeof fetch;
}

export interface CloudAgentsCredentials {
  token: string;
}

const MAX_JSON_BYTES = 256 * 1024;
const MAX_ERROR_BYTES = 8 * 1024;
const MAX_SAID = 200;

const CreatedSchema = z.object({ sessionId: z.string().regex(CLOUD_SESSION_ID) });

/** Seconds from a Retry-After header: digits only, and no more than a day. */
function retryAfterSeconds(header: string | null): number | undefined {
  if (header === null || !/^\d{1,6}$/.test(header)) return undefined;
  const seconds = Number(header);
  return seconds <= 86_400 ? seconds : undefined;
}

/**
 * What a refusal comes to: a code chosen from its status and, where one status covers several
 * reasons, from the sentence cloud-agents gave. cloud-agents sends no machine-readable reason with
 * these refusals (its token reasons are in its audit trail, not in its answers), so the sentence is
 * the only thing that tells an expired token from a revoked one. A sentence this code does not
 * recognise gives the plain code of the status, and the sentence only ever picks between words
 * fixed here: it is never shown as it came.
 */
export function classifyRefusal(status: number, said: string): CloudProblemCode {
  const text = said.toLowerCase();
  if (status === 401) {
    if (text.includes('expired')) return 'token_expired';
    if (text.includes('revoked')) return 'token_revoked';
    if (text.includes('minted') || text.includes('no longer an owner')) return 'minter_inactive';
    if (text.includes('unknown hand-off token')) return 'token_invalid';
    return 'token_rejected';
  }
  if (status === 403) {
    if (text.startsWith('frozen') || text.includes('kill switch')) return 'frozen';
    if (text.includes('can only call the session routes')) return 'route_not_allowed';
    return 'forbidden';
  }
  if (status === 429) {
    return text.includes('sessions in the last 24 hours') ? 'session_cap' : 'throttled';
  }
  if (status === 404) return 'not_found';
  if (status === 409) return 'busy';
  if (status >= 400 && status < 500) return 'refused';
  if (status >= 500 && status < 600) return 'unavailable';
  return 'bad_answer';
}

/**
 * cloud-agents behind the AgentDispatch port: three calls, each with the `rf_` token as a bearer,
 * to the one configured address and nowhere else (no redirect is followed). The token is held
 * here and goes in no message, no error and no address: anything taken from a response has it
 * removed before it is shortened or passed on.
 */
export class CloudAgentsDispatch implements AgentDispatch {
  readonly #config: CloudAgentsConfig;
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #background = new Set<Promise<void>>();

  constructor(
    config: CloudAgentsConfig,
    credentials: CloudAgentsCredentials,
    options: CloudAgentsOptions = {},
  ) {
    // A secret store often adds a newline; anything else odd would fail later, inside fetch, in words we do not control.
    const token = credentials.token.trim();
    if (!TOKEN_SHAPE.test(token)) {
      throw new CloudAgentsConfigError(
        config.tokenEnv,
        'does not hold a hand-off token: it is one line of plain characters with no spaces, starting rf_',
      );
    }
    if (!isCloudAgentsUrl(config.baseUrl)) {
      throw new CloudAgentsConfigError(
        config.tokenEnv,
        'is only sent to an https address (or one on this machine)',
      );
    }
    this.#config = config;
    this.#token = token;
    this.#fetch = options.fetch ?? fetch;
  }

  /** Reads the token from the variable the config names. */
  static fromEnv(
    config: CloudAgentsConfig,
    env: Record<string, string | undefined>,
    options: CloudAgentsOptions = {},
  ): CloudAgentsDispatch {
    const token = env[config.tokenEnv];
    if (!token) throw new CloudAgentsConfigError(config.tokenEnv, 'is not set');
    return new CloudAgentsDispatch(config, { token }, options);
  }

  /** Resolves when every request still held open for a run has ended. For tests and for shutdown. */
  async settled(): Promise<void> {
    while (this.#background.size > 0) await Promise.allSettled([...this.#background]);
  }

  async createSession(request: DispatchSessionRequest): Promise<{ sessionId: string }> {
    const response = await this.#send('POST', '/api/sessions', {
      body: {
        repoUrl: request.repoUrl,
        branch: request.branch,
        harness: request.harness ?? this.#config.harness ?? '',
        model: request.model ?? this.#config.model ?? '',
      },
      timeoutMs: this.#config.timeoutMs,
    });
    const created = CreatedSchema.safeParse(await this.#readJson(response, MAX_JSON_BYTES));
    if (!created.success) {
      throw dispatchUnavailable('bad_answer', 'cloud-agents did not answer a new session with its id');
    }
    return { sessionId: created.data.sessionId };
  }

  async sendMessage(sessionId: string, text: string): Promise<DispatchSent> {
    const path = this.#sessionPath(sessionId, '/messages');
    // The request that starts a run is answered for as long as the run lasts (a stream). It is held
    // open, and read and thrown away, so that the run is not dropped with its connection.
    const signal = AbortSignal.timeout(this.#config.runTimeoutMs);
    const sending = this.#fetch(this.#url(path), {
      method: 'POST',
      headers: this.#headers(true),
      body: JSON.stringify({ text, attachments: [] }),
      signal,
      redirect: 'error',
    });
    const outcome = await this.#firstOf(sending, this.#config.startTimeoutMs);
    if (outcome === 'late') {
      // No answer yet. The request stays open and is read when it comes; the run is read, not assumed.
      const task = sending.then(
        (response) => this.#drain(response),
        () => undefined,
      );
      this.#hold(task);
      return { confirmed: false };
    }
    if (outcome instanceof Error) throw this.#notReached(outcome);
    if (!outcome.ok) throw await this.#refusal(outcome);
    this.#hold(this.#drain(outcome));
    return { confirmed: true };
  }

  async readSummary(sessionId: string): Promise<CloudSummary> {
    const path = this.#sessionPath(sessionId, '/handoff-summary');
    const response = await this.#send('GET', path, { timeoutMs: this.#config.timeoutMs });
    const read = CloudSummarySchema.safeParse(await this.#readJson(response, MAX_JSON_BYTES));
    if (!read.success || read.data.sessionId !== sessionId) {
      throw dispatchUnavailable(
        'bad_answer',
        'cloud-agents answered a summary in a shape this adapter does not understand',
      );
    }
    return read.data;
  }

  // ── Requests ────────────────────────────────────────────────────────────────────────────

  #url(path: string): string {
    return `${this.#config.baseUrl}${path}`;
  }

  #sessionPath(sessionId: string, tail: string): string {
    // Whatever is put in an address is checked first: an id is letters, digits, hyphen and underscore, as cloud-agents' routes take it.
    if (!CLOUD_SESSION_ID.test(sessionId)) {
      throw dispatchUnavailable('refused', 'the session id is not one cloud-agents would have given');
    }
    return `/api/sessions/${sessionId}${tail}`;
  }

  #headers(json: boolean): Record<string, string> {
    return {
      authorization: `Bearer ${this.#token}`,
      accept: 'application/json',
      ...(json ? { 'content-type': 'application/json' } : {}),
    };
  }

  /** One request with its own time limit. A success is returned; anything else is thrown as a dispatch failure. */
  async #send(
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; timeoutMs: number },
  ): Promise<Response> {
    let response: Response;
    try {
      response = await this.#fetch(this.#url(path), {
        method,
        headers: this.#headers(options.body !== undefined),
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: AbortSignal.timeout(options.timeoutMs),
        // The token goes to the configured address and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw this.#notReached(error);
    }
    if (!response.ok) throw await this.#refusal(response);
    return response;
  }

  /** The answer, or `late` when none came in time, or the error that stopped it. */
  async #firstOf(sending: Promise<Response>, ms: number): Promise<Response | Error | 'late'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), ms);
    });
    try {
      return await Promise.race([sending, late]);
    } catch (error) {
      return error instanceof Error ? error : new Error('failed');
    } finally {
      clearTimeout(timer);
    }
  }

  #hold(task: Promise<void>): void {
    const tracked = task.then(
      () => undefined,
      () => undefined,
    );
    this.#background.add(tracked);
    void tracked.then(() => this.#background.delete(tracked));
  }

  /** Reads a response to its end and keeps none of it: the run is read through the summary, never through this. */
  async #drain(response: Response): Promise<void> {
    if (!response.body) return;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) return;
      }
    } catch {
      // The run's own record is the summary. A stream that ended badly says nothing the summary does not.
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }

  // ── Failures ────────────────────────────────────────────────────────────────────────────

  /** What a response that is not a success comes to. The token is taken out of anything quoted. */
  async #refusal(response: Response): Promise<PortUnavailableError> {
    let said = '';
    try {
      const body = await this.#readJson(response, MAX_ERROR_BYTES, true);
      const fields =
        typeof body === 'object' && body !== null ? (body as { error?: unknown; message?: unknown }) : {};
      const text =
        typeof fields.error === 'string'
          ? fields.error
          : typeof fields.message === 'string'
            ? fields.message
            : '';
      said = this.#shown(text);
    } catch {
      said = '';
    }
    const code = classifyRefusal(response.status, said);
    const wait = retryAfterSeconds(response.headers.get('retry-after'));
    return dispatchUnavailable(code, `cloud-agents answered ${response.status}`, {
      status: response.status,
      ...(wait === undefined ? {} : { retryAfterSeconds: wait }),
      ...(said === '' ? {} : { said }),
    });
  }

  /** Text from a response, fit to pass on: the token out first, then one line, then the cut. */
  #shown(text: string): string {
    const clean = (value: string) => withoutValues(value, [this.#token], 1);
    // Again after the line is made: taking characters out could bring the two halves of the token together.
    return clean(shownLine(clean(text))).slice(0, MAX_SAID);
  }

  /** A short reason with no request detail in it: a timeout, a refused redirect, or nothing more. */
  #notReached(error: unknown): PortUnavailableError {
    if (error instanceof PortUnavailableError) return error;
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return dispatchUnavailable('timeout', 'cloud-agents did not answer in time');
    }
    const cause = error instanceof Error ? error.cause : undefined;
    if (cause instanceof Error && /redirect/i.test(cause.message)) {
      return dispatchUnavailable(
        'bad_answer',
        'cloud-agents answered with a redirect, which is never followed',
      );
    }
    return dispatchUnavailable('unreachable', 'cloud-agents could not be reached');
  }

  /** The body as JSON, reading no more than `max` bytes. A message quotes none of what came back. */
  async #readJson(response: Response, max: number, quiet = false): Promise<unknown> {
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
            if (quiet) break;
            throw dispatchUnavailable('bad_answer', 'cloud-agents answered with something too large to read');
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
      if (quiet) return null;
      throw dispatchUnavailable('bad_answer', 'cloud-agents answered with something that is not JSON');
    }
  }
}
