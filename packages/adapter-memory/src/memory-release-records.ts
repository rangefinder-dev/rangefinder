import { MAX_RELEASE_RECORDS, type ReleaseRecord } from '@rangefinder-dev/core';
import { PortUnavailableError, type ReleaseRecordList, type ReleaseRecords } from '@rangefinder-dev/ports';
import { type MemoryStore, storeOf } from './memory-store.js';
import type { InMemoryTracker } from './memory-tracker.js';

const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/** The release issues of an InMemoryTracker's seed, for tests and for the demo. It reads and nothing else. */
export class InMemoryReleaseRecords implements ReleaseRecords {
  readonly #store: MemoryStore;
  #failNext = false;
  /** How many readings have been made: for a test that pins what a page costs. */
  reads = 0;

  constructor(tracker: InMemoryTracker) {
    const store = storeOf(tracker);
    if (!store) throw new Error('InMemoryReleaseRecords needs the InMemoryTracker it reads for');
    this.#store = store;
  }

  /** The next call rejects with PortUnavailableError, as a real tracker would during an outage. */
  failNextCall(): void {
    this.#failNext = true;
  }

  async list(): Promise<ReleaseRecordList> {
    const held = this.#store.seed.releaseRecords;
    if (held === undefined) {
      return {
        releases: [],
        notes: ['No release issue type is set (tracker.releases.issueType), so no release can be read.'],
      };
    }
    this.#maybeFail();
    this.reads += 1;
    const all = structuredClone(held).sort((a, b) => byKey(a.key, b.key));
    const releases = all.slice(0, MAX_RELEASE_RECORDS);
    return {
      releases,
      notes:
        all.length > releases.length
          ? [`Only ${MAX_RELEASE_RECORDS} releases are listed: ${all.length - releases.length} more are not.`]
          : [],
    };
  }

  async get(key: string): Promise<ReleaseRecord | null> {
    if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key)) return null;
    const held = this.#store.seed.releaseRecords;
    if (held === undefined) return null;
    this.#maybeFail();
    this.reads += 1;
    const found = held.find((one) => one.key === key);
    return found ? structuredClone(found) : null;
  }

  #maybeFail(): void {
    if (this.#failNext) {
      this.#failNext = false;
      throw new PortUnavailableError('tracker');
    }
  }
}
