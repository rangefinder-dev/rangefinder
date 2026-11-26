import { afterEach, describe, expect, it, vi } from 'vitest';
import { forgetNotices, installApiFetch, setSliceShown } from './slice-shown';

/*
 * Every writing request for a slice whose page was told what the slice is carries that back,
 * whichever part of the app makes it and however it calls fetch; and a notice an answer carries
 * is heard whoever asked.
 */

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
  setSliceShown('CLAIM-12', undefined);
  forgetNotices();
});

function installed(answer: () => Response = () => new Response('{}')) {
  const sent = vi.fn<typeof fetch>(async () => answer());
  globalThis.fetch = sent;
  installApiFetch();
  const header = (call: number) =>
    new Headers((sent.mock.calls[call]?.[1] as RequestInit | undefined)?.headers).get(
      'x-rangefinder-slice-shown',
    );
  return { sent, header };
}

describe('the app’s fetch', () => {
  it('adds what the page showed to every writing request for that slice, and to nothing else', async () => {
    const { header } = installed();
    setSliceShown('CLAIM-12', { title: 'status polling', members: ['CLAIM-12', 'CLAIM-13'] });
    const shown = encodeURIComponent(
      JSON.stringify({ title: 'status polling', members: ['CLAIM-12', 'CLAIM-13'] }),
    );
    const writes = [
      '/api/slices/CLAIM-12/plan',
      '/api/slices/CLAIM-12/plan/approve',
      '/api/slices/CLAIM-12/plan/draft',
      '/api/slices/CLAIM-12/specify',
      '/api/slices/CLAIM-12/proof/evidence',
      '/api/slices/CLAIM-12/proof/flag',
      '/api/slices/CLAIM-12/proof/confirm',
      '/api/slices/CLAIM-12/notes/keep',
      '/api/slices/CLAIM-12/notes/take-up',
      '/api/slices/CLAIM-12/anything/added/later',
    ];
    for (const [at, path] of writes.entries()) {
      await fetch(path, {
        method: at % 2 === 0 ? 'POST' : 'PUT',
        headers: { 'content-type': 'application/json' },
      });
      expect(header(at), path).toBe(shown);
    }
    // A request that carries headers as a Headers object keeps them, and gains the one.
    await fetch('/api/slices/CLAIM-12/plan', {
      method: 'POST',
      headers: new Headers({ accept: 'application/json' }),
    });
    expect(header(writes.length)).toBe(shown);
    // Reading, another slice, and anything that is not a slice's: untouched.
    await fetch('/api/slices/CLAIM-12/plan');
    await fetch('/api/slices/CLAIM-13/plan', { method: 'POST' });
    await fetch('/api/releases/rel-1/decision', { method: 'POST' });
    for (const at of [writes.length + 1, writes.length + 2, writes.length + 3]) expect(header(at)).toBeNull();
  });

  it('is installed once however often it is asked for', async () => {
    const { sent } = installed();
    installApiFetch();
    installApiFetch();
    await fetch('/api/slices');
    expect(sent).toHaveBeenCalledTimes(1);
  });
});
