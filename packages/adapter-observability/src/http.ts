import {
  badBodyCause,
  PortUnavailableError,
  retryAfterWords,
  shapeCause,
  shownLine,
  statusNote,
  withoutValues,
} from '@rangefinder-dev/ports';
import type { z } from 'zod';

/*
 * What every read of Prometheus and Grafana shares. The request and answer shapes are written from
 * memory of their HTTP APIs and have been tried only against stand-ins.
 *
 * A request is a GET to the one configured address, through the fetch the caller gave (the
 * tenant's guarded one on a shared server), with no redirect followed, a timeout of its own and a
 * bound on how much of the answer is read. An error says what kind of answer it was and never
 * quotes the address, the token or anything the service said.
 */

export const MAX_BODY_BYTES = 1_000_000;

export const unavailable = (cause: string): PortUnavailableError =>
  new PortUnavailableError('observability', new Error(cause));

/** The service refused this one query: its text is wrong or too heavy. The other queries may still be asked. */
export class QueryRefusedError extends PortUnavailableError {
  constructor(system: string, status: number) {
    super('observability', new Error(`${system} refused the query (${status})`));
    this.name = 'QueryRefusedError';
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

async function readBounded(response: Response, max: number, system: string) {
  if (!response.body) return { bytes: Buffer.alloc(0), cut: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { bytes: Buffer.concat(chunks), cut: false };
      if (total + value.byteLength > max) {
        chunks.push(value.subarray(0, max - total));
        await reader.cancel().catch(() => undefined);
        return { bytes: Buffer.concat(chunks), cut: true };
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch (error) {
    throw unavailable(`${system} could not be reached: ${describe(error)}`);
  }
}

export interface Reader {
  /** `path` and `query` are fixed by the adapter; only a configured query's text goes in `query`, as a parameter. */
  get<T>(
    path: string,
    query: Record<string, string>,
    schema: z.ZodType<T>,
    options?: { isQuery?: boolean },
  ): Promise<T>;
}

export function reader(args: {
  system: string;
  baseUrl: string;
  token: string | null;
  timeoutMs: number;
  fetch: typeof fetch;
}): Reader {
  const { system, baseUrl, token, timeoutMs } = args;
  return {
    async get(path, query, schema, options = {}) {
      const url = new URL(`${baseUrl}${path}`);
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
      let response: Response;
      try {
        response = await args.fetch(url.href, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
          },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        });
      } catch (error) {
        if (isRefusedRedirect(error)) {
          throw unavailable(`${system} answered with a redirect, which is never followed`);
        }
        throw unavailable(`${system} could not be reached: ${describe(error)}`);
      }
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => undefined);
        throw unavailable(`${system} answered with a redirect, which is never followed`);
      }
      const { bytes, cut } = await readBounded(response, MAX_BODY_BYTES, system);
      if (!response.ok) {
        if (options.isQuery === true && (response.status === 400 || response.status === 422)) {
          throw new QueryRefusedError(system, response.status);
        }
        if (response.status === 429) {
          const when = retryAfterWords(response.headers.get('retry-after')) ?? 'retry later';
          throw unavailable(`${system} is limiting how often this credential may ask; ${when}`);
        }
        throw unavailable(`${system} answered ${response.status}${statusNote(response)}`);
      }
      if (cut)
        throw unavailable(`${system} answered with more than ${MAX_BODY_BYTES} bytes, which is not read`);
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

/**
 * Text from a service, made safe to show: control and format characters become spaces (so nothing
 * can reorder or hide what is read), the token is taken out before the text is cut, and it is
 * cut. Always shown as text, never as markup and never as an instruction.
 */
export function clean(text: unknown, max: number, secrets: readonly string[] = []): string | null {
  if (typeof text !== 'string') return null;
  const line = shownLine(withoutValues(text, secrets));
  if (line === '') return null;
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

/** An ISO time from a service's own, or null where it is not one (or is the zero time some services send for "never"). */
export function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  if (!Number.isFinite(at) || at < Date.parse('2000-01-01T00:00:00Z')) return null;
  return new Date(at).toISOString();
}
