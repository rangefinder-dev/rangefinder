import type { TrackerSeed } from './sample-data.js';

/** A note as the in-memory tracker holds it. */
export interface MemoryNote {
  sliceKey: string;
  marker: string;
  text: string;
  /** The last line a reader of the ticket would see: who the note was recorded for. */
  attribution: string;
  /**
   * The order it was last written in: higher is later. Set by the writer; a note the seed came
   * with has none, and is older than any the writer wrote.
   */
  written?: number;
}

export interface MemoryStore {
  /** The very object the tracker reads, not a copy. */
  seed: TrackerSeed;
  notes: MemoryNote[];
  /** Which task was created for which plan task id, by slice. */
  refs: Map<string, string>;
  /** How many notes the writer has written: the next one's place in the order. */
  writes: number;
}

/**
 * Not exported from the package: it is how the reader and the writer of one in-memory tracker come to
 * hold the same data without the reader growing a method that hands that data out.
 */
const stores = new WeakMap<object, MemoryStore>();

export function shareStore(tracker: object, seed: TrackerSeed): MemoryStore {
  // The seed's notes become the store's: from here on the writer adds to them and replaces them.
  const store: MemoryStore = { seed, notes: structuredClone(seed.notes ?? []), refs: new Map(), writes: 0 };
  stores.set(tracker, store);
  return store;
}

export function storeOf(tracker: object): MemoryStore | undefined {
  return stores.get(tracker);
}

/**
 * The stories of the slice this key belongs to, the one it is shown under first, when the seed
 * says that slice is shown from several stories; null for any other key. A slice shown from one
 * story is that story and no more.
 */
export function storiesOf(seed: TrackerSeed, key: string): string[] | null {
  const slice = seed.slices.find((one) => one.key === key || one.grouped?.from.includes(key) === true);
  const from = slice?.grouped?.from ?? [];
  if (!slice || from.length < 2) return null;
  return [slice.key, ...from.filter((story) => story !== slice.key)];
}
