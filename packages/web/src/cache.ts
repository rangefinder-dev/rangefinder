import { useSyncExternalStore } from 'react';

/**
 * What the pages have read from the server, kept in memory for this browser tab, so that moving
 * between pages does not ask the tracker for the same thing again. Only successful reads are kept.
 * It is forgotten when it is five minutes old, when the person presses Refresh, and after anything
 * is written, so a page never shows something this tab has itself just changed.
 */
const MAX_AGE_MS = 5 * 60_000;
const MAX_ENTRIES = 200;

interface Entry {
  data: unknown;
  at: number;
}

const entries = new Map<string, Entry>();
const inFlight = new Map<string, Promise<unknown>>();
/** Answers that were already in hand when asked for, so a page can show them with no loading state. */
const settled = new WeakMap<Promise<unknown>, unknown>();
/** What the page now in view has been given, and when each was read. */
const served = new Map<string, number>();
const listeners = new Set<() => void>();

export interface CacheStatus {
  /** Goes up each time everything is asked for again. */
  readonly refreshes: number;
  /** When the oldest thing on the page in view was read, or null when it has read nothing. */
  readonly asOf: number | null;
  readonly busy: boolean;
}

let refreshes = 0;
/** Goes up whenever what is held is thrown away: a read that began before then is not kept. */
let generation = 0;
let fresh = false;
let status: CacheStatus = { refreshes: 0, asOf: null, busy: false };
let told = false;

function tell(): void {
  // Reads can begin while a page is being drawn; whoever is listening hears afterwards, and once.
  if (told) return;
  told = true;
  queueMicrotask(() => {
    told = false;
    const asOf = served.size === 0 ? null : Math.min(...served.values());
    const busy = inFlight.size > 0;
    if (status.refreshes === refreshes && status.asOf === asOf && status.busy === busy) return;
    status = { refreshes, asOf, busy };
    for (const listener of listeners) listener();
  });
}

/** Reads `path` with `read`, or answers from memory when it was read in the last five minutes. */
export function remembered<T>(path: string, read: () => Promise<T>): Promise<T> {
  const held = entries.get(path);
  if (held && !fresh && Date.now() - held.at < MAX_AGE_MS) {
    served.set(path, held.at);
    tell();
    const answer = Promise.resolve(held.data as T);
    settled.set(answer, held.data);
    return answer;
  }
  const already = inFlight.get(path);
  if (already) return already as Promise<T>;
  const began = generation;
  const reading = read().then((data) => {
    // What was held has been thrown away since this was asked: it may already be out of date.
    if (began !== generation) return data;
    const at = Date.now();
    // Insertion order is age order: when full, the oldest goes.
    entries.delete(path);
    entries.set(path, { data, at });
    if (entries.size > MAX_ENTRIES) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }
    served.set(path, at);
    return data;
  });
  inFlight.set(path, reading);
  const done = () => {
    if (inFlight.get(path) === reading) inFlight.delete(path);
    tell();
  };
  reading.then(done, done);
  tell();
  return reading;
}

/** The answer, when `promise` is one that was answered from memory. */
export function inHand<T>(promise: Promise<T>): { data: T } | null {
  return settled.has(promise) ? { data: settled.get(promise) as T } : null;
}

/** Runs `ask` so that anything it reads comes from the server, whatever is held. */
export function askingAfresh<T>(ask: () => T): T {
  const before = fresh;
  fresh = true;
  try {
    return ask();
  } finally {
    fresh = before;
  }
}

/** The person asked for everything again: forget it all, and have every page in view read again. */
export function refreshEverything(): void {
  entries.clear();
  inFlight.clear();
  served.clear();
  generation += 1;
  refreshes += 1;
  tell();
}

/** Something was written: what is held may now be wrong. Pages in view reload what they need themselves. */
export function forgetAfterWrite(): void {
  entries.clear();
  inFlight.clear();
  generation += 1;
}

/** A different page is coming into view: what the last one was given no longer says how old this one is. */
export function newView(): void {
  served.clear();
  tell();
}

/** For tests: as if the tab had just been opened. */
export function forgetEverything(): void {
  entries.clear();
  inFlight.clear();
  served.clear();
  generation += 1;
  refreshes = 0;
  fresh = false;
  status = { refreshes: 0, asOf: null, busy: false };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCacheStatus(): CacheStatus {
  return useSyncExternalStore(
    subscribe,
    () => status,
    () => status,
  );
}
