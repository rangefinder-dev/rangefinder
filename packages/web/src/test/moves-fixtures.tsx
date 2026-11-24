import type { ConnectionResponse } from '@rangefinder-dev/core/model';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import { MovesEnabledContext } from '../moves';
import { jsonResponse } from './fixtures';

export const connected = (over: Partial<ConnectionResponse> = {}): ConnectionResponse => ({
  enabled: true,
  connected: true,
  via: 'token',
  displayName: 'Ada Lovelace',
  needsReconnect: false,
  unavailable: null,
  otherEmailAllowed: false,
  connectedPeople: null,
  ...over,
});
export const unconnected = (over: Partial<ConnectionResponse> = {}): ConnectionResponse =>
  connected({ connected: false, via: null, displayName: null, ...over });

export interface Sent {
  method: string;
  path: string;
  body: unknown;
  contentType: string | null;
}

type Answer = Response | (() => Response | Promise<Response>);

/**
 * A fetch that answers by address. Reads are answered every time they are asked; `on` gives the
 * answers to writes, each used once, in order. Everything sent that was not a read is kept.
 */
export function routedFetch(reads: Record<string, unknown | (() => unknown)>) {
  const sent: Sent[] = [];
  const writes = new Map<string, Answer[]>();
  const asked: string[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      asked.push(path);
      if (!Object.hasOwn(reads, path)) return jsonResponse(404, { error: 'not_found' });
      const body = reads[path];
      return jsonResponse(200, typeof body === 'function' ? (body as () => unknown)() : body);
    }
    sent.push({
      method,
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      contentType: new Headers(init?.headers).get('content-type'),
    });
    const next = writes.get(`${method} ${path}`)?.shift();
    if (!next) return jsonResponse(500, { error: 'internal' });
    return typeof next === 'function' ? next() : next;
  });
  globalThis.fetch = fetchMock;
  return {
    fetchMock,
    sent,
    asked,
    on(method: string, path: string, ...answers: Answer[]) {
      writes.set(`${method} ${path}`, [...(writes.get(`${method} ${path}`) ?? []), ...answers]);
    },
  };
}

/** A page as the app shows it where the config file has switched moves on. */
export const renderWithMoves = (page: ReactNode, enabled = true) =>
  render(
    <MovesEnabledContext.Provider value={enabled}>
      <MemoryRouter>{page}</MemoryRouter>
    </MovesEnabledContext.Provider>,
  );
