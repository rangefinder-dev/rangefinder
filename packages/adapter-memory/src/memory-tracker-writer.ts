import { type User, UserSchema } from '@rangefinder-dev/core';
import {
  type CreateTasksResult,
  type NewTask,
  NewTasksSchema,
  type NoteInput,
  NoteInputSchema,
  type NoteResult,
  noteAttribution,
  PortUnavailableError,
  plainText,
  SliceStoriesRefusedError,
  type TaskRefKey,
  type TrackerWriter,
  taskTitle,
} from '@rangefinder-dev/ports';
import { type MemoryNote, type MemoryStore, storeOf, storiesOf } from './memory-store.js';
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

  constructor(tracker: InMemoryTracker) {
    const store = storeOf(tracker);
    if (!store) throw new Error('InMemoryTrackerWriter needs the InMemoryTracker it writes for');
    this.#store = store;
  }

  /** The next call rejects with PortUnavailableError, as a real tracker would during an outage. */
  failNextCall(): void {
    this.#failNext = true;
  }

  /** The notes on a slice, oldest first. For tests: a copy, so changing it changes nothing. */
  notes(sliceKey: string): MemoryNote[] {
    return structuredClone(this.#store.notes.filter((note) => note.sliceKey === sliceKey));
  }

  async upsertNote(sliceKey: string, input: NoteInput): Promise<NoteResult | null> {
    const { marker, text, actor } = NoteInputSchema.parse(input);
    this.#maybeFail();
    if (!this.#hasSlice(sliceKey)) return null;
    const body = plainText(text);
    const note = this.#store.notes.find((n) => n.sliceKey === sliceKey && n.marker === marker);
    this.#store.writes += 1;
    const written = this.#store.writes;
    if (note) {
      note.text = body;
      note.attribution = noteAttribution(actor);
      note.written = written;
      return { created: false, url: null };
    }
    this.#store.notes.push({ sliceKey, marker, text: body, attribution: noteAttribution(actor), written });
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
    // the writer's to decide.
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
        blockers: [],
        // Nothing held in memory has anywhere to be opened.
        url: null,
      });
      this.#store.refs.set(remembered, key);
      created.push({ ref: task.ref, key });
    }
    return { created, existing };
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
