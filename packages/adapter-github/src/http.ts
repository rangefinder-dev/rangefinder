import { PortUnavailableError } from '@rangefinder-dev/ports';
import type { z } from 'zod';

/** What every request to GitHub shares, whether it carries a token or the app's signed claim. */

const MAX_EXPLANATION = 200;
export const JSON_TYPE = 'application/vnd.github+json';

export const unavailable = (cause: string): PortUnavailableError =>
  new PortUnavailableError('source-control', new Error(cause));

export function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw unavailable('GitHub answered in a shape this adapter does not understand');
  return result.data;
}

/**
 * When GitHub says to come back, or null when this is not rate limiting. Both the primary limit
 * (remaining 0, with a reset time) and the secondary one (retry-after) arrive as 403 or 429.
 */
export function rateLimit(response: Response): string | null {
  if (response.status !== 403 && response.status !== 429) return null;
  const retryAfter = response.headers.get('retry-after') ?? '';
  if (/^\d{1,6}$/.test(retryAfter)) return `retry in ${Number(retryAfter)} seconds`;
  const reset = response.headers.get('x-ratelimit-reset') ?? '';
  if (response.headers.get('x-ratelimit-remaining') === '0' && /^\d{9,11}$/.test(reset)) {
    return `retry after ${new Date(Number(reset) * 1000).toISOString()}`;
  }
  return response.status === 429 ? 'retry later' : null;
}

/** As much of the body as allowed, and whether there was more. Stops reading as soon as the limit is passed. */
export async function readBounded(response: Response, max: number): Promise<{ bytes: Buffer; cut: boolean }> {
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
    throw unavailable(`GitHub could not be reached: ${describe(error)}`);
  }
}

/** GitHub's own words for why it refused. Should it ever repeat the token back, the token is taken out. */
export async function explain(response: Response, token: string): Promise<string> {
  try {
    const { bytes } = await readBounded(response, 20_000);
    const body = JSON.parse(bytes.toString('utf8')) as { message?: unknown };
    if (typeof body.message !== 'string' || body.message === '') return '';
    const message = token ? body.message.split(token).join('[removed]') : body.message;
    return `: ${message.replace(/\s+/g, ' ').slice(0, MAX_EXPLANATION)}`;
  } catch {
    return '';
  }
}

/** A short reason with no request detail in it: a timeout, or the network's own error code. Never the message. */
/** How a refused redirect arrives from Node's fetch: not an outage, and worth saying apart. */
export const isRefusedRedirect = (error: unknown): boolean =>
  error instanceof Error &&
  error.cause instanceof Error &&
  /redirect/i.test(error.cause.message) &&
  (error.cause as { code?: unknown }).code === undefined;

export const REDIRECTED = 'GitHub answered with a redirect, which is never followed';

export function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'the request failed';
}
