import { ApiError } from './api';
import { forgetAfterWrite } from './cache';
import { heedNotice, shownHeaders } from './slice-shown';

/** A refusal that explains itself: its reason, and the rest of what the server answered with. */
export class LearnRefused extends ApiError {
  constructor(
    status: number,
    code: string,
    readonly reason: string | null,
    readonly answer: Record<string, unknown>,
  ) {
    super(status, code);
  }
}

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** One request about Learn: a read, or with a body a person's own act. */
export async function learnRequest<T>(path: string, schema: Parser<T>, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json', ...shownHeaders(path) }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  heedNotice(response);
  const answer: unknown = await response.json().catch(() => undefined);
  if (body !== undefined) forgetAfterWrite();
  if (!response.ok) {
    const held = (answer !== null && typeof answer === 'object' ? answer : {}) as Record<string, unknown>;
    throw new LearnRefused(
      response.status,
      typeof held.error === 'string' ? held.error : 'unknown',
      typeof held.reason === 'string' ? held.reason.slice(0, 600) : null,
      held,
    );
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}
