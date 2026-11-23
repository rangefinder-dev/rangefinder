import { PortUnavailableError } from '@rangefinder-dev/ports';
import type { z } from 'zod';

/** No answer this adapter asks for comes near this size; anything larger is not read. */
export const MAX_RESPONSE_BYTES = 16_000_000;

const unavailable = (why: string) => new PortUnavailableError('tracker', new Error(why));

/**
 * The body as JSON, reading no more than `max` bytes. A body that is too large, cut short or not
 * JSON is an outage, and the message quotes none of it.
 */
export async function readJson(response: Response, max = MAX_RESPONSE_BYTES): Promise<unknown> {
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
          throw unavailable('Jira answered with something too large to read');
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof PortUnavailableError) throw error;
      throw unavailable(`Jira could not be reached: ${describeFailure(error)}`);
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw unavailable('Jira answered with something that is not JSON');
  }
}

/** A short reason with no request detail in it: a timeout, or the network's own error code and nothing else. */
export function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'the request failed';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code)) return code;
  // How a refused redirect arrives from Node's fetch. A site address that sends you elsewhere
  // (to a login page, or a renamed site) is a wrong address, not a network fault.
  if (error.cause instanceof Error && /redirect/i.test(error.cause.message)) {
    return 'the address answered with a redirect, which is never followed';
  }
  return 'the request failed';
}

/** Jira's answer in the shape we expect, or an outage: the message quotes none of what came back. */
export function parseAnswer<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw unavailable('Jira answered in a shape this adapter does not understand');
  return result.data;
}
