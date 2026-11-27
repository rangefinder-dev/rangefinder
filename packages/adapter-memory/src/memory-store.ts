import { platformTitle } from '@rangefinder-dev/core';
import {
  type FoundNote,
  gatherSliceNotes,
  type SliceNotes,
  type StoriesLine,
  type StoryPlatforms,
} from '@rangefinder-dev/ports';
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
  /** What the store knows the note by. Given by the store to a note that comes without one. */
  id?: string;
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
  /** The gate notes people wrote themselves, oldest first: apart from the notes above. */
  personGateNotes: Array<{ key: string; text: string; author: string | null; at: string }>;
  /** The tracker's own clock, for whatever else changes its data to say when. */
  now: () => number;
}

/**
 * Not exported from the package: it is how the reader and the writer of one in-memory tracker come to
 * hold the same data without the reader growing a method that hands that data out.
 */
const stores = new WeakMap<object, MemoryStore>();

export function shareStore(tracker: object, seed: TrackerSeed): MemoryStore {
  // The seed's notes become the store's: from here on the writer adds to them and replaces them.
  const notes = structuredClone(seed.notes ?? []);
  notes.forEach((note, at) => {
    note.id ??= `seed-${at + 1}`;
  });
  // The writer's next note is written after every note the seed came with.
  const writes = Math.max(0, ...notes.map((note) => note.written ?? 0));
  // Tasks the seed says were already created from a plan: found again, never created twice.
  const refs = new Map((seed.taskRefs ?? []).map((one) => [`${one.sliceKey}\n${one.ref}`, one.key]));
  const store: MemoryStore = { seed, notes, refs, writes, personGateNotes: [], now: Date.now };
  stores.set(tracker, store);
  return store;
}

export function storeOf(tracker: object): MemoryStore | undefined {
  return stores.get(tracker);
}

/** A title as titles are compared here: lower case, every run of white space one space. */
const titleKey = (title: string): string => title.toLowerCase().split(/\s+/).filter(Boolean).join(' ');

/**
 * The slice this key is a story of, when the seed says that slice is shown from several stories:
 * its title key and its stories, the one it is shown under first. Null for any other key. A
 * slice shown from one story is that story and no more.
 */
export function sliceOfStory(seed: TrackerSeed, key: string): { title: string; stories: string[] } | null {
  const slice = seed.slices.find((one) => one.key === key || one.grouped?.from.includes(key) === true);
  const from = slice?.grouped?.from ?? [];
  if (!slice || from.length < 2) return null;
  return {
    title: titleKey(slice.title),
    stories: [slice.key, ...from.filter((story) => story !== slice.key)],
  };
}

/** The stories of the slice this key belongs to, or null: see `sliceOfStory`. */
export function storiesOf(seed: TrackerSeed, key: string): string[] | null {
  return sliceOfStory(seed, key)?.stories ?? null;
}

/**
 * The stories of the slice this key belongs to, each with the platform its title names, and the
 * repos each platform has. Null for a key of no slice shown from several stories. A platform is
 * read from a story's title by the same reading every tracker uses; a story whose title names
 * none is left out, as it could be no platform's story.
 */
export function storyPlatformsOf(seed: TrackerSeed, key: string): StoryPlatforms | null {
  const stories = storiesOf(seed, key);
  if (!stories) return null;
  const platforms = Object.entries(seed.platforms ?? {});
  const prefixes = platforms.map(([platform, { prefixes }]) => ({ platform, prefixes }));
  return {
    stories: stories.flatMap((story) => {
      const title = seed.tasks.find((task) => task.key === story)?.title ?? '';
      const platform = platformTitle(title, prefixes)?.platform;
      return platform === undefined ? [] : [{ key: story, platform }];
    }),
    repos: Object.fromEntries(platforms.map(([platform, { repos }]) => [platform, [...repos]])),
  };
}

const ATTRIBUTION = /^Recorded by Rangefinder on behalf of (.+)\.$/;

/**
 * Every note found for a slice shown from several stories, by the rules every tracker shares:
 * on its stories, and on the tickets the notes there name that are no longer among them.
 */
export function gatherMemoryNotes(
  store: MemoryStore,
  slice: { title: string; stories: readonly string[] },
): Promise<SliceNotes> {
  return gatherSliceNotes(slice.title, slice.stories, async (story) =>
    store.notes
      .filter((note) => note.sliceKey === story)
      .map((note): FoundNote => {
        const by = note.attribution.match(ATTRIBUTION)?.[1] ?? null;
        return {
          on: story,
          marker: note.marker,
          id: note.id ?? '',
          text: note.text.slice(0, 30_000),
          by: by !== null && by.length <= 80 ? by : null,
          // The order of writing stands for the time: there is no clock here.
          at: note.written ?? 0,
          recorded: note.stories ?? null,
        };
      }),
  );
}
