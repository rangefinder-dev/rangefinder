import { useSyncExternalStore } from 'react';

/*
 * Two things every write for a slice shares, whichever section of its page makes it.
 *
 * What the page showed the slice to be: where the tracker keeps a slice's notes by its title,
 * the page is told the slice's title key and its stories, and a write sends them back in a
 * header. The server refuses the write when they are no longer so, since the page is then out
 * of date in the one way that decides whose records a write touches.
 *
 * And what an answer says beside itself: an act can be recorded while its line in the gate log
 * could not be written. The server says so in a header, and the page shows it.
 */

const SHOWN_HEADER = 'x-rangefinder-slice-shown';
const NOTICE_HEADER = 'x-rangefinder-notice';

const shown = new Map<string, string>();

/** Remembers what a slice's page showed the slice to be, or forgets it when the page was told nothing. */
export function setSliceShown(
  sliceKey: string,
  value: { title: string; members: readonly string[] } | undefined,
): void {
  if (value === undefined) shown.delete(sliceKey);
  else
    shown.set(sliceKey, encodeURIComponent(JSON.stringify({ title: value.title, members: value.members })));
}

/** The header a write to this path carries: only a write for a slice whose page was told what it is. */
export function shownHeaders(path: string): Record<string, string> {
  const key = /^\/api\/slices\/([^/]+)\//.exec(path)?.[1];
  const value = key === undefined ? undefined : shown.get(decodeURIComponent(key));
  return value === undefined ? {} : { [SHOWN_HEADER]: value };
}

let notices: string[] = [];
const listeners = new Set<() => void>();

/** Takes the notice an answer carries, if it carries one, for the page to show. */
export function heedNotice(response: Response): void {
  const sent = response.headers.get(NOTICE_HEADER);
  if (sent === null) return;
  let said: string;
  try {
    said = decodeURIComponent(sent).slice(0, 1500);
  } catch {
    return;
  }
  if (said === '' || notices.includes(said)) return;
  notices = [...notices, said].slice(-5);
  for (const listener of listeners) listener();
}

/** Forgets the notices shown: the page has moved on to another slice. */
export function forgetNotices(): void {
  if (notices.length === 0) return;
  notices = [];
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The notices answers have carried since the page was opened. */
export const useNotices = (): string[] => useSyncExternalStore(subscribe, () => notices);

const INSTALLED = Symbol.for('rangefinder.apiFetch');

/**
 * Puts both of the above under every request the app makes, once: a writing request for a slice
 * whose page was told what the slice is carries that back, and a notice an answer carries is
 * heard, whichever part of the app asked and however it calls fetch. The parts that write for a
 * slice add the header themselves as well; this is so that one added later cannot forget to.
 */
export function installApiFetch(): void {
  const under = globalThis.fetch as typeof fetch & { [INSTALLED]?: true };
  if (under[INSTALLED] === true) return;
  const wrapped = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const extra = method === 'GET' || method === 'HEAD' ? {} : shownHeaders(path);
    let sent = init;
    if (Object.keys(extra).length > 0) {
      const headers = new Headers(init?.headers);
      for (const [name, value] of Object.entries(extra)) headers.set(name, value);
      sent = { ...init, headers };
    }
    const response = await under(input, sent);
    heedNotice(response);
    return response;
  }) as typeof fetch & { [INSTALLED]?: true };
  wrapped[INSTALLED] = true;
  globalThis.fetch = wrapped;
}
