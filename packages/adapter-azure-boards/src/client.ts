import { type NoteSigner, PortUnavailableError } from '@rangefinder-dev/ports';
import type { z } from 'zod';
import type { AzureBoardsConfig } from './config.js';
import { describeFailure, failureWords, parseAnswer, readJson } from './http.js';

/** What a request may carry beside its address. */
export interface Send {
  body?: unknown;
  contentType?: string;
}

export interface ClientOptions {
  fetch?: typeof fetch;
  /** With it, notes are written signed and `verifyNotes` reads the signatures. Left out, signing is not on. */
  signer?: NoteSigner;
}

/**
 * One organisation's Azure DevOps, for one project, with one personal access token. Every request goes
 * to the configured address and nowhere else, carries the token as the password of basic
 * authentication, refuses a redirect, and is bounded in time and in size. The shapes asked for were
 * written from memory and have not been checked against a real organisation.
 */
export class AzureClient {
  readonly #config: AzureBoardsConfig;
  readonly #auth: string;
  readonly #fetch: typeof fetch;

  constructor(config: AzureBoardsConfig, credentials: { token: string }, options: ClientOptions = {}) {
    this.#config = config;
    this.#auth = `Basic ${Buffer.from(`:${credentials.token}`).toString('base64')}`;
    this.#fetch = options.fetch ?? fetch;
  }

  get base(): string {
    return this.#config.baseUrl;
  }

  /** `<base>/<project>`: where the project's own resources are. */
  get projectBase(): string {
    return `${this.#config.baseUrl}/${encodeURIComponent(this.#config.project)}`;
  }

  /** Where a work item is shown to a person. */
  webUrl(id: number): string {
    return `${this.projectBase}/_workitems/edit/${id}`;
  }

  version(preview?: string): string {
    return `api-version=${this.#config.apiVersion}${preview ? `-preview.${preview}` : ''}`;
  }

  /**
   * The answer to a request as JSON: null on 404 when `missing` is 'null', and PortUnavailableError for
   * anything else that is not a success. Nothing the host says is quoted.
   */
  async send(
    method: 'GET' | 'POST' | 'PATCH',
    address: string,
    init: Send = {},
    missing: 'null' | 'fail' = 'fail',
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      authorization: this.#auth,
      accept: 'application/json',
      // So that a refused token is answered with 401 and not a redirect to a sign-in page.
      'x-tfs-fedauthredirect': 'Suppress',
    };
    let body: string | undefined;
    if (init.body !== undefined) {
      body = JSON.stringify(init.body);
      headers['content-type'] = init.contentType ?? 'application/json';
    }
    let response: Response;
    try {
      response = await this.#fetch(address, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        redirect: 'error',
        signal: AbortSignal.timeout(this.#config.timeoutMs),
      });
    } catch (error) {
      throw new PortUnavailableError(
        'tracker',
        new Error(`Azure DevOps could not be reached: ${describeFailure(error)}`),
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
    return readJson(response);
  }

  async get<T>(address: string, schema: z.ZodType<T>, missing: 'null' | 'fail' = 'fail'): Promise<T | null> {
    const answer = await this.send('GET', address, {}, missing);
    return answer === null ? null : parseAnswer(schema, answer);
  }

  parse<T>(schema: z.ZodType<T>, answer: unknown): T {
    return parseAnswer(schema, answer);
  }
}
