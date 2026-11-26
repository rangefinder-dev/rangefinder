import { type FoundNote, gatherSliceNotes, type SliceNotes, type StoriesLine } from '@rangefinder-dev/ports';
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
  /** The order it was first made in. Never changed by a later write. */
  made?: number;
  /**
   * For a slice shown from several stories: what the note says of the slice it was written for,
   * as a real tracker's note says it in a line of its own.
   */
  stories?: StoriesLine;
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
  const notes = structuredClone(seed.notes ?? []);
  // The writer's next note is written after every note the seed came with.
  const writes = Math.max(0, ...notes.map((note) => note.written ?? 0));
  const store: MemoryStore = { seed, notes, refs: new Map(), writes };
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

const ATTRIBUTION = /^Recorded by Rangefinder on behalf of (.+)\.$/;

/**
 * Every note found for a slice shown from several stories, by the rules every tracker shares:
 * on its stories, and on the tickets the notes there name that are no longer among them.
 */
export function gatherMemoryNotes(store: MemoryStore, stories: readonly string[]): Promise<SliceNotes> {
  return gatherSliceNotes(stories, async (story) =>
    store.notes
      .filter((note) => note.sliceKey === story)
      // One note to a marker on a ticket: the first is the one the writer replaces.
      .filter((note, at, all) => all.findIndex((one) => one.marker === note.marker) === at)
      .map((note): FoundNote => {
        const by = note.attribution.match(ATTRIBUTION)?.[1] ?? null;
        return {
          on: story,
          marker: note.marker,
          id: `${story}\u0001${note.marker}`,
          text: note.text.slice(0, 30_000),
          by: by !== null && by.length <= 80 ? by : null,
          // The order of writing stands for the time: there is no clock here.
          at: note.written ?? 0,
          made: note.made ?? note.written ?? 0,
          recorded: note.stories ?? null,
        };
      }),
  );
}
