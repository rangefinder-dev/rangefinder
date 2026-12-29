import { PortUnavailableError, retryAfterWords, shapeCause } from '@rangefinder-dev/ports';
import type { z } from 'zod';

/** What every request to Azure DevOps shares. Written from memory of the Azure DevOps REST API: unverified against a real one. */

const MAX_EXPLANATION = 200;
export const JSON_TYPE = 'application/json';

export const unavailable = (cause: string): PortUnavailableError =>
  new PortUnavailableError('source-control', new Error(cause));

/** A redirect was answered and (as always) not followed. For a bad token Azure DevOps sends one to its sign-in page. */
export class RedirectRefusedError extends PortUnavailableError {
  constructor() {
    super('source-control', new Error('Azure DevOps answered with a redirect, which is never followed'));
  }
}

export function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw unavailable(shapeCause('Azure DevOps', result.error.issues));
  return result.data;
}

/** When Azure DevOps says to come back, or null when this is not rate limiting. It limits with 429. */
export function rateLimit(response: Response): string | null {
  if (response.status !== 429) return null;
  return retryAfterWords(response.headers.get('retry-after')) ?? 'retry later';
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
    throw unavailable(`Azure DevOps could not be reached: ${describe(error)}`);
  }
}

/**
 * Azure DevOps' own words for why it refused a write ({ "message": ... }). Should it repeat a secret
 * back, the secret is taken out.
 */
export async function explain(response: Response, secrets: readonly string[]): Promise<string> {
  try {
    const { bytes } = await readBounded(response, 20_000);
    const body = JSON.parse(bytes.toString('utf8')) as { message?: unknown };
    if (typeof body.message !== 'string' || body.message === '') return '';
    let message = body.message;
    for (const secret of secrets) if (secret) message = message.split(secret).join('[removed]');
    return `: ${message.replace(/\s+/g, ' ').slice(0, MAX_EXPLANATION)}`;
  } catch {
    return '';
  }
}

/** How a refused redirect arrives from Node's fetch: not an outage, and worth saying apart. */
export const isRefusedRedirect = (error: unknown): boolean =>
  error instanceof Error &&
  error.cause instanceof Error &&
  /redirect/i.test(error.cause.message) &&
  (error.cause as { code?: unknown }).code === undefined;

/** A short reason with no request detail in it: a timeout, or the network's own error code. Never the message. */
export function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : 'the request failed';
}
