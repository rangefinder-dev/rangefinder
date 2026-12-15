import type { Feature, Slice } from '@rangefinder-dev/core';
import {
  AuthoringRefusedError,
  checkOutcome,
  checkTitle,
  type PersonCredential,
  type TrackerAuthoring,
} from '@rangefinder-dev/ports';
import { type MemoryStore, storeOf } from './memory-store.js';
import type { InMemoryTracker } from './memory-tracker.js';
import type { TrackerSeed } from './sample-data.js';

const KEY = /^([A-Za-z][A-Za-z0-9_]{0,49})-(\d{1,12})$/;

/**
 * Features and slices made, edited and deleted on the sample data an InMemoryTracker reads: for
 * tests and for the demo. It keeps to the rules of the Jira adapter: a title is trimmed and
 * checked before anything is written, a slice is made under a feature and carries its owning
 * team, a delete needs the key typed again and only ever deletes a slice with no tasks. There is
 * no account behind it, so the credential is never looked at. Nothing leaves this process.
 */
export class InMemoryTrackerAuthoring implements TrackerAuthoring {
  readonly #seed: TrackerSeed;
  readonly #store: MemoryStore;

  constructor(tracker: InMemoryTracker) {
    const store = storeOf(tracker);
    if (!store) throw new Error('InMemoryTrackerAuthoring needs the InMemoryTracker it writes the data of');
    this.#seed = store.seed;
    this.#store = store;
  }

  async createFeature(i: { as?: PersonCredential; title: string }): Promise<{ key: string }> {
    const title = checkTitle(i.title);
    const feature: Feature = { key: this.#nextKey(), title, url: null };
    this.#seed.features.push(feature);
    return { key: feature.key };
  }

  async createSlice(i: {
    as?: PersonCredential;
    featureKey: string;
    title: string;
    outcome: string;
  }): Promise<{ key: string }> {
    const title = checkTitle(i.title);
    const outcome = checkOutcome(i.outcome);
    const featureKey = this.#key(i.featureKey);
    const feature = this.#seed.features.find((held) => held.key === featureKey);
    if (!feature) {
      throw new AuthoringRefusedError(this.#find(featureKey) ? 'not_a_feature' : 'feature_not_found');
    }
    // The owning team of the feature, as a sibling slice shows it: the sample's features hold none themselves.
    const team =
      feature.owningTeam ??
      this.#seed.slices.find((held) => held.featureKey === featureKey && held.owningTeam !== null)
        ?.owningTeam ??
      null;
    // After every slice that has a place in the order, so that it can be moved at once.
    const last = this.#seed.slices.reduce<string | null>(
      (top, held) => (held.rank !== null && (top === null || held.rank > top) ? held.rank : top),
      null,
    );
    const slice: Slice = {
      key: this.#nextKey(),
      title,
      featureKey,
      stage: 'backlog',
      intent: outcome,
      intentBlocks: [],
      examples: [],
      owningTeam: team,
      updatedAt: new Date(this.#store.now()).toISOString(),
      blockers: [],
      url: null,
      rank: last === null ? null : `${last}i`,
      grouped: null,
    };
    this.#seed.slices.push(slice);
    return { key: slice.key };
  }

  async updateSlice(i: {
    as?: PersonCredential;
    key: string;
    title?: string;
    outcome?: string;
  }): Promise<void> {
    const title = i.title === undefined ? undefined : checkTitle(i.title);
    const outcome = i.outcome === undefined ? undefined : checkOutcome(i.outcome);
    if (title === undefined && outcome === undefined) throw new AuthoringRefusedError('nothing_to_change');
    const slice = this.#slice(this.#key(i.key));
    if (title !== undefined) slice.title = title;
    if (outcome !== undefined) {
      slice.intent = outcome;
      slice.intentBlocks = [];
    }
    slice.updatedAt = new Date(this.#store.now()).toISOString();
  }

  async deleteSlice(i: { as?: PersonCredential; key: string; confirmKey: string }): Promise<void> {
    if (typeof i.key !== 'string' || typeof i.confirmKey !== 'string' || i.confirmKey !== i.key) {
      throw new AuthoringRefusedError('confirm_mismatch');
    }
    const key = this.#key(i.key);
    const slice = this.#slice(key);
    if (this.#seed.tasks.some((task) => task.sliceKey === key))
      throw new AuthoringRefusedError('has_sub_tasks');
    this.#seed.slices.splice(this.#seed.slices.indexOf(slice), 1);
  }

  #key(value: unknown): string {
    // The sample's features have bare words for keys, so a key here is any short line; it is found or it is not.
    if (typeof value !== 'string' || !/^[^\s\p{Cc}]{1,100}$/u.test(value)) {
      throw new AuthoringRefusedError('bad_key');
    }
    return value;
  }

  #find(key: string): boolean {
    return [
      ...this.#seed.features,
      ...this.#seed.slices,
      ...this.#seed.tasks,
      ...(this.#seed.defects ?? []),
    ].some((held) => held.key === key);
  }

  #slice(key: string): Slice {
    const slice = this.#seed.slices.find((held) => held.key === key);
    if (slice) return slice;
    throw new AuthoringRefusedError(this.#find(key) ? 'not_a_slice' : 'not_found');
  }

  /** The next free key: the prefix of the sample's tickets, and a number past every key it holds. */
  #nextKey(): string {
    const all = [
      ...this.#seed.features,
      ...this.#seed.slices,
      ...this.#seed.tasks,
      ...(this.#seed.defects ?? []),
    ].map((held) => KEY.exec(held.key));
    const prefix = all[0]?.[1] ?? 'DEMO';
    const highest = Math.max(0, ...all.map((m) => Number(m?.[2] ?? 0)));
    return `${prefix}-${highest + 1}`;
  }
}
