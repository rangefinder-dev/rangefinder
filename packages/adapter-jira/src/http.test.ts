import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { describeFailure, MAX_RESPONSE_BYTES, readJson } from './http.js';

/** A body that never ends, to prove reading stops instead of filling memory. */
function endless(): { response: Response; pulled: () => number } {
  let pulled = 0;
  const chunk = new Uint8Array(1_000_000).fill(0x20);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(chunk);
    },
  });
  return { response: new Response(body), pulled: () => pulled };
}

/** The reason an outage carries, which is what ends up in the log. */
const why = (attempt: Promise<unknown>): Promise<string> =>
  attempt.then(
    () => 'no failure',
    (error) =>
      error instanceof PortUnavailableError ? String((error.cause as Error).message) : 'another error',
  );

test('a body is read as JSON', async () => {
  expect(await readJson(new Response('{"a":1}'))).toEqual({ a: 1 });
});

test('a body past the limit is an outage, and reading stops there', async () => {
  const { response, pulled } = endless();
  await expect(readJson(response)).rejects.toThrow(PortUnavailableError);
  expect(pulled()).toBeLessThan(MAX_RESPONSE_BYTES / 1_000_000 + 5);
  expect(await why(readJson(new Response('x'.repeat(50)), 10))).toMatch(/too large/);
});

test('a body that is not JSON is an outage that quotes none of it', async () => {
  const reason = await why(readJson(new Response('<html>secret-token</html>')));
  expect(reason).toMatch(/web page instead of data/);
  expect(reason).not.toMatch(/secret/);
});

test('only a plain error code is ever passed on from a failed request', () => {
  const coded = (code: unknown) => Object.assign(new Error('fetch failed'), { cause: { code } });
  expect(describeFailure(coded('ECONNREFUSED'))).toBe('ECONNREFUSED');
  expect(describeFailure(coded('https://user:secret@host/path'))).toBe('the request failed');
  expect(describeFailure(Object.assign(new Error('x'), { name: 'Authorization: Basic c2VjcmV0' }))).toBe(
    'the request failed',
  );
  expect(describeFailure(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe(
    'the request timed out',
  );
  expect(describeFailure('nope')).toBe('the request failed');
});
