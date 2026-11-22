import type { Feature, Slice, Task } from '@rangefinder-dev/core';
import { PortUnavailableError, type SliceQuery, type Tracker } from '@rangefinder-dev/ports';
import type { TrackerSeed } from './sample-data.js';

/** A Tracker held in memory, for tests and for the demo. */
export class InMemoryTracker implements Tracker {
  readonly #seed: TrackerSeed;
  #failNext = false;

  constructor(seed: TrackerSeed) {
    this.#seed = structuredClone(seed);
  }

  /** The next call rejects with PortUnavailableError, as a real tracker would during an outage. */
  failNextCall(): void {
    this.#failNext = true;
  }

  async listSlices(query: SliceQuery): Promise<Slice[]> {
    this.#maybeFail();
    return structuredClone(
      this.#seed.slices.filter(
        (s) =>
          s.stage !== 'released' && (query.owningTeam === undefined || s.owningTeam === query.owningTeam),
      ),
    );
  }

  async getSlice(key: string): Promise<Slice | null> {
    this.#maybeFail();
    return structuredClone(this.#seed.slices.find((s) => s.key === key) ?? null);
  }

  async getFeature(key: string): Promise<Feature | null> {
    this.#maybeFail();
    return structuredClone(this.#seed.features.find((f) => f.key === key) ?? null);
  }

  async listTasks(sliceKey: string): Promise<Task[]> {
    this.#maybeFail();
    return structuredClone(this.#seed.tasks.filter((t) => t.sliceKey === sliceKey));
  }

  #maybeFail(): void {
    if (this.#failNext) {
      this.#failNext = false;
      throw new PortUnavailableError('tracker');
    }
  }
}
