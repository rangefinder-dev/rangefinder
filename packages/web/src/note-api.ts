import type { z } from 'zod';
import { ApiError } from './api';
import { errorMessage } from './load';
import { heedNotice, shownHeaders } from './slice-shown';

/** A request the server refused, with its own words where it gave some. */
export class Refused extends ApiError {
  constructor(
    status: number,
    code: string,
    readonly reason: string | null,
  ) {
    super(status, code);
  }
}

/** One read, or one write of JSON, answered in the shape given. What the server says of a refusal is kept. */
export async function noteRequest<S extends z.ZodType>(
  path: string,
  schema: S,
  body?: unknown,
  method: 'POST' | 'PATCH' | 'DELETE' = 'POST',
): Promise<z.infer<S>> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json', ...shownHeaders(path) }),
      },
      ...(body === undefined ? {} : { method, body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  heedNotice(response);
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const { error, reason } = (answer ?? {}) as { error?: unknown; reason?: unknown };
    throw new Refused(
      response.status,
      typeof error === 'string' ? error : 'unknown',
      typeof reason === 'string' ? reason.slice(0, 600) : null,
    );
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

/** Why a request failed, in words: the server's own where it gave some. */
export function explainRefusal(error: unknown, said: Record<string, string> = {}): string {
  if (error instanceof Refused && error.reason) return error.reason;
  if (error instanceof ApiError) return said[error.code] ?? errorMessage(error);
  return 'That could not be done just now.';
}

export const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
export const dayOf = (at: string): string => at.slice(0, 10);
