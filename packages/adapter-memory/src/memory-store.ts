import type { TrackerSeed } from './sample-data.js';

/** A note as the in-memory tracker holds it. */
export interface MemoryNote {
  sliceKey: string;
  marker: string;
  text: string;
  /** The last line a reader of the ticket would see: who the note was recorded for. */
  attribution: string;
}

export interface MemoryStore {
  /** The very object the tracker reads, not a copy. */
  seed: TrackerSeed;
  notes: MemoryNote[];
  /** Which task was created for which plan task id, by slice. */
  refs: Map<string, string>;
}

/**
 * Not exported from the package: it is how the reader and the writer of one in-memory tracker come to
 * hold the same data without the reader growing a method that hands that data out.
 */
const stores = new WeakMap<object, MemoryStore>();

export function shareStore(tracker: object, seed: TrackerSeed): MemoryStore {
  // The seed's notes become the store's: from here on the writer adds to them and replaces them.
  const store: MemoryStore = { seed, notes: structuredClone(seed.notes ?? []), refs: new Map() };
  stores.set(tracker, store);
  return store;
}

export function storeOf(tracker: object): MemoryStore | undefined {
  return stores.get(tracker);
}
