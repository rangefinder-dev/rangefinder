import { type Feature, isReleased, type Slice } from '@rangefinder-dev/core';
import {
  type DefectList,
  type DefectQuery,
  MAX_NOTE_CHARS,
  MAX_NOTE_NAME_CHARS,
  NoteMarkerSchema,
  PortUnavailableError,
  type RankSource,
  releasedWindowDays,
  type SliceList,
  type SliceQuery,
  type TaskList,
  type Tracker,
  type TrackerNote,
} from '@rangefinder-dev/ports';
import { type MemoryStore, shareStore } from './memory-store.js';
import type { TrackerSeed } from './sample-data.js';

/** The line `noteAttribution` writes, with the name it carries. */
const ATTRIBUTION = /^Recorded by Rangefinder on behalf of (.+)\.$/;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface InMemoryTrackerOptions {
  /** The time in milliseconds, for tests of what counts as recently released. Default: the clock. */
  now?: () => number;
}

/** A Tracker held in memory, for tests and for the demo. */
export class InMemoryTracker implements Tracker {
  readonly #seed: TrackerSeed;
  readonly #store: MemoryStore;
  readonly #now: () => number;
  #failNext = false;

  constructor(seed: TrackerSeed, options: InMemoryTrackerOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#seed = structuredClone(seed);
    // So that a writer built from this tracker writes to what this tracker reads.
    this.#store = shareStore(this, this.#seed);
  }

  /** The next call rejects with PortUnavailableError, as a real tracker would during an outage. */
  failNextCall(): void {
    this.#failNext = true;
  }

  async listSlices(query: SliceQuery): Promise<SliceList> {
    this.#maybeFail();
    const days = releasedWindowDays(query.released);
    // Like a real tracker, the seed says when a slice last changed, not when it was released.
    const since = days === null ? null : this.#now() - days * DAY_MS;
    const recent = (s: Slice): boolean => {
      if (since === null || s.updatedAt === null) return false;
      const updated = Date.parse(s.updatedAt);
      return !Number.isNaN(updated) && updated >= since;
    };
    const slices = structuredClone(
      this.#seed.slices.filter(
        (s) =>
          (!isReleased(s.stage) || recent(s)) &&
          (query.owningTeam === undefined || s.owningTeam === query.owningTeam),
      ),
    );
    slices.sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }));
    return { slices, problems: [] };
  }

  /** The ranks are whatever the seed's slices carry: there is no field to find and nothing to fail. */
  async rankSource(): Promise<RankSource> {
    return { from: 'the sample data' };
  }

  async getSlice(key: string): Promise<Slice | null> {
    this.#maybeFail();
    return structuredClone(this.#seed.slices.find((s) => s.key === key) ?? null);
  }

  async getFeature(key: string): Promise<Feature | null> {
    this.#maybeFail();
    return structuredClone(this.#seed.features.find((f) => f.key === key) ?? null);
  }

  async listTasks(sliceKey: string): Promise<TaskList> {
    return this.listTasksFor([sliceKey]);
  }

  async listTasksFor(sliceKeys: readonly string[]): Promise<TaskList> {
    this.#maybeFail();
    const wanted = new Set(sliceKeys);
    return { tasks: structuredClone(this.#seed.tasks.filter((t) => wanted.has(t.sliceKey))), problems: [] };
  }

  /** The seed's defects that are not released: a team's own, and with them those no team owns. */
  async listDefects(query: DefectQuery): Promise<DefectList> {
    this.#maybeFail();
    const defects = structuredClone(
      (this.#seed.defects ?? []).filter(
        (d) =>
          d.stage !== 'released' &&
          (query.owningTeam === undefined || d.owningTeam === null || d.owningTeam === query.owningTeam),
      ),
    );
    defects.sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }));
    return { defects, problems: [] };
  }

  async getNote(sliceKey: string, marker: string): Promise<TrackerNote | null> {
    const wanted = NoteMarkerSchema.parse(marker);
    this.#maybeFail();
    if (!this.#seed.slices.some((slice) => slice.key === sliceKey)) return null;
    // The writer keeps one note per marker and replaces it in place, so the first is the only one.
    const note = this.#store.notes.find((n) => n.sliceKey === sliceKey && n.marker === wanted);
    if (!note) return null;
    const by = note.attribution.match(ATTRIBUTION)?.[1] ?? null;
    return {
      text: note.text.slice(0, MAX_NOTE_CHARS),
      by: by !== null && by.length <= MAX_NOTE_NAME_CHARS ? by : null,
    };
  }

  /** Each marker's note as `getNote` gives it: there is no ticket to read, so nothing to read once. */
  async getNotes(sliceKey: string, markers: readonly string[]): Promise<Record<string, TrackerNote | null>> {
    const wanted = markers.map((marker) => NoteMarkerSchema.parse(marker));
    this.#maybeFail();
    const found: Record<string, TrackerNote | null> = {};
    for (const marker of wanted) found[marker] = await this.getNote(sliceKey, marker);
    return found;
  }

  #maybeFail(): void {
    if (this.#failNext) {
      this.#failNext = false;
      throw new PortUnavailableError('tracker');
    }
  }
}
