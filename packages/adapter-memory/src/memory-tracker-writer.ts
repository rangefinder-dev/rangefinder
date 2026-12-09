import { type User, UserSchema } from '@rangefinder-dev/core';
import {
  alreadyCopied,
  type CreateTasksResult,
  copyBy,
  knownStories,
  lineOfWrite,
  type NewTask,
  NewTasksSchema,
  type NoteInput,
  NoteInputSchema,
  type NoteResult,
  noteAttribution,
  type PlacedRefKey,
  type PlacedTask,
  type PlacedTasksResult,
  PlacedTasksSchema,
  POINTER_MARKER,
  PortUnavailableError,
  plainText,
  pointersWanted,
  pointerText,
  SliceStoriesRefusedError,
  type TaskRefKey,
  type TrackerWriter,
  taskTitle,
  writeTarget,
} from '@rangefinder-dev/ports';
import {
  gatherMemoryNotes,
  type MemoryNote,
  type MemoryStore,
  sliceOfStory,
  storeOf,
  storiesOf,
  storyPlatformsOf,
} from './memory-store.js';
import type { InMemoryTracker } from './memory-tracker.js';

export type { MemoryNote } from './memory-store.js';

/**
 * Writes to the store an InMemoryTracker reads, for tests and for the demo. A sibling of the tracker
 * and not part of it, so a read-only set-up holds no write code, as with the real adapters.
 *
 * It can add a note, replace the body of a note it holds, and add a task in the backlog. Nothing else.
 */
export class InMemoryTrackerWriter implements TrackerWriter {
  readonly #store: MemoryStore;
  #failNext = false;
  #failAfter: number | null = null;

  constructor(tracker: InMemoryTracker) {
    const store = storeOf(tracker);
    if (!store) throw new Error('InMemoryTrackerWriter needs the InMemoryTracker it writes for');
    this.#store = store;
  }

  /** The next call rejects with PortUnavailableError, as a real tracker would during an outage. */
  failNextCall(): void {
    this.#failNext = true;
  }

  /** The next creating of tasks under stories fails once this many have been created, as a tracker that goes away part of the way. */
  failAfter(created: number): void {
    this.#failAfter = created;
  }

  /** The notes on a slice, oldest first. For tests: a copy, so changing it changes nothing. */
  notes(sliceKey: string): MemoryNote[] {
    return structuredClone(this.#store.notes.filter((note) => note.sliceKey === sliceKey));
  }

  /** A note on a feature's own ticket: one per marker, replaced in place. Nothing for a key that is no feature. */
  async upsertFeatureNote(
    featureKey: string,
    input: Pick<NoteInput, 'marker' | 'text' | 'actor'>,
  ): Promise<NoteResult | null> {
    const { marker, text, actor } = NoteInputSchema.parse(input);
    this.#maybeFail();
    if (!this.#store.seed.features.some((feature) => feature.key === featureKey)) return null;
    this.#store.writes += 1;
    const written = this.#store.writes;
    const held = this.#store.notes.find((n) => n.sliceKey === featureKey && n.marker === marker);
    if (held) {
      Object.assign(held, { text: plainText(text), attribution: noteAttribution(actor), written });
      return { created: false, url: null };
    }
    this.#store.notes.push({
      id: `note-${written}`,
      sliceKey: featureKey,
      marker,
      text: plainText(text),
      attribution: noteAttribution(actor),
      written,
    });
    return { created: true, url: null };
  }

  /** A note on an incident's or a toil item's own ticket: one per marker, replaced in place. Nothing for any other key. */
  async upsertItemNote(
    key: string,
    input: Pick<NoteInput, 'marker' | 'text' | 'actor'>,
  ): Promise<NoteResult | null> {
    const { marker, text, actor } = NoteInputSchema.parse(input);
    this.#maybeFail();
    const { seed } = this.#store;
    const item =
      (seed.incidents ?? []).some((one) => one.key === key) ||
      (seed.toil ?? []).some((one) => one.key === key) ||
      (seed.releaseRecords ?? []).some((one) => one.key === key);
    if (!item) return null;
    this.#store.writes += 1;
    const written = this.#store.writes;
    // The ticket changed: a toil item that happened again is the one most lately changed.
    const toil = (seed.toil ?? []).find((one) => one.key === key);
    if (toil) toil.updatedAt = new Date(this.#store.now()).toISOString();
    const held = this.#store.notes.find((n) => n.sliceKey === key && n.marker === marker);
    if (held) {
      Object.assign(held, { text: plainText(text), attribution: noteAttribution(actor), written });
      return { created: false, url: null };
    }
    this.#store.notes.push({
      id: `note-${written}`,
      sliceKey: key,
      marker,
      text: plainText(text),
      attribution: noteAttribution(actor),
      written,
    });
    return { created: true, url: null };
  }

  async upsertNote(sliceKey: string, input: NoteInput): Promise<NoteResult | null> {
    const { marker, text, actor, ...how } = NoteInputSchema.parse(input);
    this.#maybeFail();
    if (!this.#hasSlice(sliceKey)) return null;
    const body = plainText(text);
    const stamp = () => {
      this.#store.writes += 1;
      return this.#store.writes;
    };
    const slice = sliceOfStory(this.#store.seed, sliceKey);
    if (slice) {
      // As a tracker that shows platform stories as one slice: the note goes where the shared
      // rule says, in place of the note it names and no other; it records the slice's title; and
      // every other story is left a pointer to where the slice's notes are.
      const found = await gatherMemoryNotes(this.#store, slice);
      if (how.copy && how.replace === undefined && alreadyCopied(found, how.copy.of)) {
        return { created: false, url: null };
      }
      const target = writeTarget(found, marker, how);
      const members = knownStories(found);
      const put = (
        on: string,
        replace: string | null,
        kind: string,
        words: string,
        pointer = false,
      ): boolean => {
        const written = stamp();
        const stories = pointer
          ? { title: slice.title, under: sliceKey, members }
          : lineOfWrite(
              found,
              replace,
              { ...how, marker: kind, under: sliceKey },
              {
                name: actor.name,
                today: new Date().toISOString().slice(0, 10),
              },
            );
        const by = pointer ? undefined : copyBy(how);
        const attribution = noteAttribution(by == null ? actor : { ...actor, name: by });
        const held = replace === null ? undefined : this.#store.notes.find((n) => n.id === replace);
        if (held) {
          Object.assign(held, { text: words, attribution, written, stories });
          return false;
        }
        this.#store.notes.push({
          id: `note-${written}`,
          sliceKey: on,
          marker: kind,
          text: words,
          attribution,
          written,
          stories,
        });
        return true;
      };
      const created = put(target.on, target.replace, marker, body);
      for (const pointer of pointersWanted(found, target.on)) {
        put(pointer.on, pointer.replace, POINTER_MARKER, pointerText(pointer.members), true);
      }
      return { created, url: null };
    }
    const written = stamp();
    const note = this.#store.notes.find((n) => n.sliceKey === sliceKey && n.marker === marker);
    if (note) {
      note.text = body;
      note.attribution = noteAttribution(actor);
      note.written = written;
      return { created: false, url: null };
    }
    this.#store.notes.push({
      id: `note-${written}`,
      sliceKey,
      marker,
      text: body,
      attribution: noteAttribution(actor),
      written,
    });
    return { created: true, url: null };
  }

  async createTasks(
    sliceKey: string,
    tasks: readonly NewTask[],
    actor: User,
  ): Promise<CreateTasksResult | null> {
    const wanted = NewTasksSchema.parse(tasks);
    UserSchema.parse(actor);
    this.#maybeFail();
    if (!this.#hasSlice(sliceKey)) return null;
    // As a tracker that shows platform stories as one slice: which story should own a task is not
    // the writer's to decide. It is told, task by task, through `createTasksUnder`.
    if (storiesOf(this.#store.seed, sliceKey)) throw new SliceStoriesRefusedError('grouped_tasks');
    const created: TaskRefKey[] = [];
    const existing: TaskRefKey[] = [];
    for (const task of wanted) {
      const remembered = `${sliceKey}\n${task.ref}`;
      const known = this.#store.refs.get(remembered);
      if (known !== undefined) {
        existing.push({ ref: task.ref, key: known });
        continue;
      }
      const key = this.#nextKey(sliceKey);
      // A new task starts where this tracker starts every task. The description is not part of a
      // Task as Rangefinder reads it, so it is not kept.
      this.#store.seed.tasks.push({
        key,
        sliceKey,
        title: taskTitle(task.title, task.ref),
        stage: 'backlog',
        repo: task.repo,
        ...(task.risk !== undefined ? { risk: task.risk } : {}),
        blockers: [],
        // Nothing held in memory has anywhere to be opened.
        url: null,
      });
      this.#store.refs.set(remembered, key);
      created.push({ ref: task.ref, key });
    }
    return { created, existing };
  }

  async createTasksUnder(
    sliceKey: string,
    tasks: readonly PlacedTask[],
    actor: User,
  ): Promise<PlacedTasksResult | null> {
    const wanted = PlacedTasksSchema.parse(tasks);
    UserSchema.parse(actor);
    this.#maybeFail();
    if (!this.#hasSlice(sliceKey)) return null;
    // As a tracker that shows platform stories as one slice: only for such a slice, asked for
    // by the key it is shown under, and only under stories that are its own.
    const stories = storiesOf(this.#store.seed, sliceKey);
    if (!stories || stories[0] !== sliceKey) throw new SliceStoriesRefusedError('grouping_changed');
    const platforms = storyPlatformsOf(this.#store.seed, sliceKey)?.stories ?? [];
    const platformOf = (story: string) => platforms.find((one) => one.key === story)?.platform;
    const of = (story: string) => {
      const platform = platformOf(story);
      return platform === undefined ? {} : { platform };
    };
    for (const task of wanted) {
      if (!stories.includes(task.under))
        throw new SliceStoriesRefusedError('not_a_story', { story: task.under });
      // The story must be of the platform the task was placed for, as the stories are now.
      if (platformOf(task.under) !== task.platform) {
        throw new SliceStoriesRefusedError('story_platform_changed', { story: task.under });
      }
    }
    const failAfter = this.#failAfter;
    this.#failAfter = null;
    const created: PlacedRefKey[] = [];
    const existing: PlacedRefKey[] = [];
    for (const [at, task] of wanted.entries()) {
      // Remembered by the slice, whichever story it went under: the same task is never made again.
      const remembered = `${sliceKey}\n${task.ref}`;
      const known = this.#store.refs.get(remembered);
      const held = this.#store.seed.tasks.find((one) => one.key === known);
      // Only a task still among the slice's: one under a story that has left is not found, as a
      // real tracker, which looks under the slice's stories, would not find it.
      if (known !== undefined && held?.sliceKey === sliceKey) {
        const under = held?.under ?? sliceKey;
        existing.push({ ref: task.ref, key: known, under, ...of(under) });
        continue;
      }
      if (failAfter !== null && created.length >= failAfter) {
        if (created.length === 0) throw new PortUnavailableError('tracker');
        const failed = wanted
          .slice(at)
          .filter((later) => {
            const made = this.#store.refs.get(`${sliceKey}\n${later.ref}`);
            return this.#store.seed.tasks.find((one) => one.key === made)?.sliceKey !== sliceKey;
          })
          .map((later) => later.ref);
        return { created, existing, failed };
      }
      const key = this.#nextKey(sliceKey);
      const platform = platforms.find((story) => story.key === task.under)?.platform;
      this.#store.seed.tasks.push({
        key,
        sliceKey,
        title: taskTitle(task.title, task.ref),
        stage: 'backlog',
        repo: task.repo,
        ...(task.risk !== undefined ? { risk: task.risk } : {}),
        blockers: [],
        url: null,
        ...(platform !== undefined ? { platform } : {}),
        under: task.under,
      });
      this.#store.refs.set(remembered, key);
      created.push({ ref: task.ref, key, under: task.under, ...of(task.under) });
    }
    return { created, existing, failed: [] };
  }

  #hasSlice(key: string): boolean {
    return this.#store.seed.slices.some((slice) => slice.key === key);
  }

  /** The slice's own prefix and the next number nothing in the store has used. */
  #nextKey(sliceKey: string): string {
    const prefix = sliceKey.replace(/-?\d*$/, '');
    const { features, slices, tasks } = this.#store.seed;
    let highest = 0;
    for (const { key } of [...features, ...slices, ...tasks]) {
      const match = key.match(/^(.*?)-?(\d+)$/);
      if (match && match[1] === prefix) highest = Math.max(highest, Number(match[2]));
    }
    return `${prefix}-${highest + 1}`;
  }

  #maybeFail(): void {
    if (this.#failNext) {
      this.#failNext = false;
      throw new PortUnavailableError('tracker');
    }
  }
}
