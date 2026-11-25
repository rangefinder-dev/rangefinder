import {
  MAX_RELEASE_TICKETS,
  MAX_RELEASE_VERSIONS,
  type ReleaseTicket,
  VERSION_ID,
} from '@rangefinder-dev/core';
import {
  isTicketKey,
  MAX_DARK_KEYS,
  PortUnavailableError,
  RELEASED_VERSION_DAYS,
  type Releases,
  type ReleaseTicketList,
  type ReleaseVersionList,
} from '@rangefinder-dev/ports';
import { type MemoryStore, storeOf, storiesOf } from './memory-store.js';
import type { InMemoryTracker } from './memory-tracker.js';

const DAY_MS = 86_400_000;
const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

export interface InMemoryReleasesOptions {
  darkLabel: string;
  /** The time in milliseconds, for tests of what counts as released lately. Default: the clock. */
  now?: () => number;
}

/**
 * The releases of an InMemoryTracker's seed, for tests and for the demo. A sibling of the tracker,
 * reading the same store. It reads and nothing else.
 */
export class InMemoryReleases implements Releases {
  readonly darkLabel: string;
  readonly #store: MemoryStore;
  readonly #now: () => number;
  #failNext = false;

  constructor(tracker: InMemoryTracker, options: InMemoryReleasesOptions) {
    const store = storeOf(tracker);
    if (!store) throw new Error('InMemoryReleases needs the InMemoryTracker it reads for');
    this.#store = store;
    this.darkLabel = options.darkLabel;
    this.#now = options.now ?? Date.now;
  }

  /** The next call rejects with PortUnavailableError, as a real tracker would during an outage. */
  failNextCall(): void {
    this.#failNext = true;
  }

  async listVersions(): Promise<ReleaseVersionList> {
    this.#maybeFail();
    const since = new Date(this.#now() - RELEASED_VERSION_DAYS * DAY_MS).toISOString().slice(0, 10);
    const all = structuredClone(this.#store.seed.releases?.versions ?? [])
      .filter((v) => !v.released || (v.releaseDate !== null && v.releaseDate >= since))
      .sort((a, b) => Number(a.released) - Number(b.released) || byKey(a.name, b.name));
    const versions = all.slice(0, MAX_RELEASE_VERSIONS);
    return {
      versions,
      notes:
        all.length > versions.length
          ? [
              `Only ${MAX_RELEASE_VERSIONS} releases are listed: ${all.length - versions.length} more are not.`,
            ]
          : [],
    };
  }

  async listTickets(versionId: string): Promise<ReleaseTicketList | null> {
    if (!VERSION_ID.test(versionId)) return null;
    this.#maybeFail();
    const { seed } = this.#store;
    const version = seed.releases?.versions.find((v) => v.id === versionId);
    if (!version) return null;
    const dark = new Set(seed.releases?.dark ?? []);
    const keys = [...new Set(seed.releases?.tickets[versionId] ?? [])].sort(byKey);
    const tickets = keys.slice(0, MAX_RELEASE_TICKETS).map((key): ReleaseTicket => {
      const task = seed.tasks.find((t) => t.key === key);
      // A story of a slice shown from several is a ticket of the slice type in its own right, with
      // its own title and stage, as a tracker lists it: the slice is something Rangefinder shows.
      const story = task && storiesOf(seed, key) ? task : undefined;
      if (story) {
        return {
          key,
          kind: 'slice',
          title: story.title.slice(0, 300),
          stage: story.stage,
          url: null,
          parentKey: null,
          dark: dark.has(key),
          priority: null,
          urgent: false,
        };
      }
      const slice = seed.slices.find((s) => s.key === key);
      const defect = (seed.defects ?? []).find((d) => d.key === key);
      const found = slice ?? task ?? defect;
      return {
        key,
        kind: slice ? 'slice' : task ? 'task' : defect ? 'defect' : 'other',
        title: (found?.title ?? '').slice(0, 300),
        stage: found?.stage ?? null,
        url: null,
        parentKey: task && !slice ? task.sliceKey : null,
        dark: dark.has(key),
        priority: defect?.priority ?? null,
        urgent: defect?.urgent ?? false,
      };
    });
    return { version: structuredClone(version), tickets, cut: keys.length > tickets.length };
  }

  async darkAmong(keys: readonly string[]): Promise<string[]> {
    const asked = keys.filter(isTicketKey).slice(0, MAX_DARK_KEYS);
    if (asked.length === 0) return [];
    this.#maybeFail();
    const dark = new Set(this.#store.seed.releases?.dark ?? []);
    return asked.filter((key) => dark.has(key));
  }

  #maybeFail(): void {
    if (this.#failNext) {
      this.#failNext = false;
      throw new PortUnavailableError('tracker');
    }
  }
}
