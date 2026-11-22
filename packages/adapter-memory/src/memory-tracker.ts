import type { Feature, Slice } from '@rangefinder-dev/core';
import {
  PortUnavailableError,
  type SliceList,
  type SliceQuery,
  type TaskList,
  type Tracker,
} from '@rangefinder-dev/ports';
import { shareStore } from './memory-store.js';
import type { TrackerSeed } from './sample-data.js';

/** A Tracker held in memory, for tests and for the demo. */
export class InMemoryTracker implements Tracker {
  readonly #seed: TrackerSeed;
  #failNext = false;

  constructor(seed: TrackerSeed) {
    this.#seed = structuredClone(seed);
    // So that a writer built from this tracker writes to what this tracker reads.
    shareStore(this, this.#seed);
  }

  /** The next call rejects with PortUnavailableError, as a real tracker would during an outage. */
  failNextCall(): void {
    this.#failNext = true;
  }

  async listSlices(query: SliceQuery): Promise<SliceList> {
    this.#maybeFail();
    const slices = structuredClone(
      this.#seed.slices.filter(
        (s) =>
          s.stage !== 'released' && (query.owningTeam === undefined || s.owningTeam === query.owningTeam),
      ),
    );
    slices.sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }));
    return { slices, problems: [] };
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

  #maybeFail(): void {
    if (this.#failNext) {
      this.#failNext = false;
      throw new PortUnavailableError('tracker');
    }
  }
}
