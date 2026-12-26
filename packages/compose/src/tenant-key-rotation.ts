import { randomBytes } from 'node:crypto';
import {
  type PlatformStore,
  rotateStoreKey,
  StoreError,
  type StoreKeyRotation,
  storeOpensWith,
} from '@rangefinder-dev/store';

/**
 * Changing one tenant's data key: the key that seals its own settings store (vault secrets, people's
 * tokens, the key check) and is itself kept in the platform store, sealed under the platform key.
 *
 * Crash safety, step by step. At every line below the process may stop, and what is left on disk
 * is one of three states, each of which opens and each of which a re-run finishes:
 *
 *   A. Pending key written (platform store), tenant store still sealed under the current key.
 *      The tenant opens with the current key. A re-run keeps the same pending key and goes on.
 *   B. Tenant store sealed under the pending key (it committed in one transaction), platform
 *      store not yet promoted. The tenant's store key check opens with the pending key and not the
 *      current one, and `chooseOpeningKey` hands the tenant the pending key. A re-run sees the store
 *      is already sealed and only promotes.
 *   C. Promoted: the pending key is the current one and nothing is pending.
 *
 * The tenant's store is sealed again in ONE SQLite transaction, so it is never part way between A and B.
 */

/** The places a rotation can be made to fail in a test: each is between two steps that change the disk. */
export const ROTATION_STEPS = [
  'before-pending',
  'after-pending',
  'before-reseal-commit',
  'after-reseal-commit',
  'after-reseal',
  'after-promote',
] as const;
export type RotationStep = (typeof ROTATION_STEPS)[number];

export interface DataKeyRotation {
  dryRun: boolean;
  /** An earlier rotation was begun and did not finish: this one went on with its key. */
  resumed: boolean;
  /** The tenant has no store file yet, so there was nothing to seal again. */
  noStoreFile: boolean;
  /** The tenant's store was already sealed under the new key (an earlier run did that and stopped): only the key was made current. */
  alreadySealed: boolean;
  secrets: number;
  people: number;
  peopleDropped: number;
  vacuumed: boolean;
}

export interface RotateTenantKeyOptions {
  dryRun?: boolean;
  /** For tests: called between the steps. A throw there is a crash at that point. */
  fault?: (step: RotationStep) => void;
}

/**
 * The key a tenant's own store opens with: its current data key, or, when a rotation stopped after
 * the store was sealed under the new key and before it was made current, that new key. The decision
 * is the store's own key check, read from the file; nothing is written.
 */
export function chooseOpeningKey(
  platform: PlatformStore,
  id: string,
  storePath: string | null,
): Buffer | null {
  const current = platform.dataKeyOf(id);
  if (current === null || storePath === null) return current;
  const pending = platform.pendingDataKeyOf(id);
  if (pending === null) return current;
  try {
    if (storeOpensWith(storePath, current) === 'no' && storeOpensWith(storePath, pending) === 'yes') {
      current.fill(0);
      return pending;
    }
  } catch {
    // The file cannot be read now: the tenant is built with the current key and fails in its own words.
  }
  pending.fill(0);
  return current;
}

const noFault = (): void => undefined;

/**
 * Seals the tenant's own store under a new data key and makes that key current. Synchronous on
 * purpose (SQLite is): the caller has stopped the tenant's requests first. Throws a `StoreError`
 * whose words are safe to show. With `dryRun` nothing is written, anywhere: it opens the store for
 * reading, checks that every sealed value opens with the current key and that sealing and opening
 * again works, and says how many there are.
 */
export function rotateTenantDataKey(
  platform: PlatformStore,
  id: string,
  options: RotateTenantKeyOptions = {},
): DataKeyRotation {
  const fault = options.fault ?? noFault;
  const record = platform.get(id);
  if (!record?.hasDataKey || record.storePath === null) {
    throw new StoreError('unreadable', `The tenant "${id}" has no data key and settings store of its own.`);
  }
  const path = record.storePath;
  const dryRun = options.dryRun === true;
  const current = platform.dataKeyOf(id);
  if (current === null) {
    throw new StoreError('unreadable', `The tenant "${id}" has no data key.`);
  }
  let pending: Buffer | null = null;
  let fresh: Buffer | null = null;
  let kept: Buffer | null = null;
  try {
    pending = platform.pendingDataKeyOf(id);
    const state = storeOpensWith(path, current);
    const noStoreFile = state === 'absent';
    const base: DataKeyRotation = {
      dryRun,
      resumed: pending !== null,
      noStoreFile,
      alreadySealed: false,
      secrets: 0,
      people: 0,
      peopleDropped: 0,
      vacuumed: false,
    };
    const from = (done: StoreKeyRotation): DataKeyRotation => ({
      ...base,
      alreadySealed: done.alreadySealed,
      secrets: done.secrets,
      people: done.people,
      peopleDropped: done.peopleDropped,
      vacuumed: done.vacuumed,
    });
    if (state === 'no') {
      // Not the current key: only a store an earlier run sealed under the pending key may be here.
      if (pending === null || storeOpensWith(path, pending) !== 'yes') {
        throw new StoreError(
          'wrong-key',
          "The tenant's settings store does not open with its data key, so its data key cannot be changed. Nothing was changed.",
        );
      }
    }
    if (dryRun) {
      fresh = randomBytes(32);
      if (noStoreFile) return base;
      return from(rotateStoreKey({ path, oldKey: current, newKey: pending ?? fresh, dryRun: true }));
    }
    fault('before-pending');
    // Phase one: the new key, sealed under the platform key, is kept. An earlier pending key is kept and used.
    kept = platform.beginDataKeyRotation(id, randomBytes(32));
    fault('after-pending');
    let done: DataKeyRotation = base;
    if (!noStoreFile) {
      done = from(
        rotateStoreKey({
          path,
          oldKey: current,
          newKey: kept,
          beforeCommit: () => fault('before-reseal-commit'),
          afterCommit: () => fault('after-reseal-commit'),
        }),
      );
    }
    fault('after-reseal');
    // Phase two: the pending key becomes the current one.
    if (!platform.promoteDataKey(id)) {
      throw new StoreError('unreadable', 'The new data key was not found to make current. Run it again.');
    }
    fault('after-promote');
    // The file as the next start will open it.
    const now = platform.dataKeyOf(id);
    try {
      if (now === null || (!noStoreFile && storeOpensWith(path, now) === 'no')) {
        throw new StoreError(
          'wrong-key',
          "The tenant's settings store did not open with its new data key afterwards. Run the rotation again.",
        );
      }
    } finally {
      now?.fill(0);
    }
    return done;
  } finally {
    current.fill(0);
    pending?.fill(0);
    fresh?.fill(0);
    kept?.fill(0);
  }
}
