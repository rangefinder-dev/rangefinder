import { type NoteSigner, PortUnavailableError } from '@rangefinder-dev/ports';
import type { z } from 'zod';
import type { JiraServerConfig } from './config.js';
import { describeFailure, failureWords, parseAnswer, readJson } from './http.js';

export interface ClientOptions {
  fetch?: typeof fetch;
  /** With it, notes are written signed and `verifyNotes` reads the signatures. Left out, signing is not on. */
  signer?: NoteSigner;
}

/**
 * One Jira Server or Data Center site, with one personal access token. Every request goes to the configured
 * address and nowhere else, carries the token as a bearer token, refuses a redirect, and is bounded in time
 * and size. Shapes written from memory of REST API version 2; unverified.
 */
export class JiraServerClient {
  readonly #config: JiraServerConfig;
  readonly #auth: string;
  readonly #fetch: typeof fetch;

  constructor(config: JiraServerConfig, credentials: { token: string }, options: ClientOptions = {}) {
    this.#config = config;
    this.#auth = `Bearer ${credentials.token}`;
    this.#fetch = options.fetch ?? fetch;
  }

  get base(): string {
    return this.#config.baseUrl;
  }

  /** Where an issue is shown to a person. */
  browseUrl(key: string): string {
    return `${this.#config.baseUrl}/browse/${encodeURIComponent(key)}`;
  }

  async send(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    missing: 'null' | 'fail' = 'fail',
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      authorization: this.#auth,
      accept: 'application/json',
      // Jira refuses a request that may be a forgery from a browser unless it says it is not.
      'x-atlassian-token': 'no-check',
    };
    let payload: string | undefined;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: payload }),
        redirect: 'error',
        signal: AbortSignal.timeout(this.#config.timeoutMs),
      });
    } catch (error) {
      throw new PortUnavailableError(
        'tracker',
        new Error(`Jira Server could not be reached: ${describeFailure(error)}`),
      );
    }
    if (response.status === 404 && missing === 'null') {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new PortUnavailableError('tracker', new Error(failureWords(response)));
    }
    if (response.status === 204) return {};
    return readJson(response);
  }

  parse<T>(schema: z.ZodType<T>, answer: unknown): T {
    return parseAnswer(schema, answer);
  }
}
