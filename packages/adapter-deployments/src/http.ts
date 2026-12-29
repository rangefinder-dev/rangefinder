import {
  badBodyCause,
  PortUnavailableError,
  retryAfterWords,
  shapeCause,
  statusNote,
} from '@rangefinder-dev/ports';
import type { z } from 'zod';

/**
 * What every request for deployments shares. Read-only: there is no method here but GET. Written
 * from memory of the GitHub and GitLab REST APIs and unverified against real ones.
 *
 * Every message names the service and what went wrong, and never an address, a header or a token.
 */

const MAX_BODY = 2_000_000;

export type System = 'GitHub' | 'GitLab';

export const unavailable = (cause: string): PortUnavailableError =>
  new PortUnavailableError('deployments', new Error(cause));

/** The service answered, and the answer is that this token may not read it (401, 403) or there is nothing there (404). */
export class NotReadableError extends Error {
  readonly why: 'denied' | 'missing';
  constructor(why: 'denied' | 'missing') {
    super(why === 'denied' ? 'the token may not read it' : 'it was not found');
    this.name = 'NotReadableError';
    this.why = why;
  }
}

/** A short reason with no request detail in it: a timeout, or the network's own error code. Never the message. */
export function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'the request failed';
}

const isRefusedRedirect = (error: unknown): boolean =>
  error instanceof Error &&
  error.cause instanceof Error &&
  /redirect/i.test(error.cause.message) &&
  (error.cause as { code?: unknown }).code === undefined;

function limited(system: System, response: Response): string | null {
  const waited = retryAfterWords(response.headers.get('retry-after'));
  if (response.status === 429) return waited ?? 'retry later';
  if (system === 'GitHub' && response.status === 403) {
    if (waited) return waited;
    const reset = response.headers.get('x-ratelimit-reset') ?? '';
    if (response.headers.get('x-ratelimit-remaining') === '0' && /^\d{9,11}$/.test(reset)) {
      return `retry after ${new Date(Number(reset) * 1000).toISOString()}`;
    }
  }
  return null;
}

async function readBounded(response: Response, system: System): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks);
      total += value.byteLength;
      if (total > MAX_BODY) {
        await reader.cancel().catch(() => undefined);
        throw unavailable(`${system} answered with more than this adapter reads in one answer`);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof PortUnavailableError) throw error;
    throw unavailable(`${system} could not be reached: ${describe(error)}`);
  }
}

export interface Requester {
  /** The parsed body of one GET. Throws NotReadableError for 401, 403 and 404, and PortUnavailableError for anything else. */
  get<T>(path: string, schema: z.ZodType<T>): Promise<T>;
}

export interface RequesterOptions {
  system: System;
  /** Where every path is joined: the one address the token is ever sent to. */
  base: string;
  headers: Record<string, string>;
  fetch: typeof fetch;
  timeoutMs: number;
}

export function requester(options: RequesterOptions): Requester {
  const { system } = options;
  return {
    async get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
      let response: Response;
      try {
        response = await options.fetch(`${options.base}${path}`, {
          method: 'GET',
          headers: { ...options.headers, 'User-Agent': 'rangefinder' },
          signal: AbortSignal.timeout(options.timeoutMs),
          // The token goes to the configured address and nowhere else.
          redirect: 'error',
        });
      } catch (error) {
        if (isRefusedRedirect(error)) {
          throw unavailable(`${system} answered with a redirect, which is never followed`);
        }
        throw unavailable(`${system} could not be reached: ${describe(error)}`);
      }
      // In case the fetch we were given does not honour `redirect: 'error'`: still never followed.
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        throw unavailable(`${system} answered with a redirect, which is never followed`);
      }
      const wait = limited(system, response);
      if (wait) {
        await response.body?.cancel().catch(() => undefined);
        throw unavailable(`${system} is limiting how often this token may ask; ${wait}`);
      }
      if (response.status === 404 || response.status === 401 || response.status === 403) {
        const note = statusNote(response);
        await response.body?.cancel().catch(() => undefined);
        // A web page in front of the service (single sign-on, a proxy) is not "denied": it is something else.
        if (note.includes('web page')) throw unavailable(`${system} answered ${response.status}${note}`);
        throw new NotReadableError(response.status === 404 ? 'missing' : 'denied');
      }
      if (!response.ok) {
        const note = statusNote(response);
        await response.body?.cancel().catch(() => undefined);
        throw unavailable(`${system} answered ${response.status}${note}`);
      }
      const bytes = await readBounded(response, system);
      let body: unknown;
      try {
        body = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw unavailable(badBodyCause(system, bytes, response.headers.get('content-type')));
      }
      const parsed = schema.safeParse(body);
      if (!parsed.success) throw unavailable(shapeCause(system, parsed.error.issues));
      return parsed.data;
    },
  };
}
