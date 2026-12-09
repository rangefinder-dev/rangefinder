import { sampleData, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { ReleaseRecordSchema } from '@rangefinder-dev/core';
import { PortUnavailableError, type ReleaseRecords } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';

export interface ReleaseRecordsUnderTest {
  records: ReleaseRecords;
  /** Makes the next request fail as an outage would. */
  failNext(): void;
  /** How many requests have gone to the outside system so far. An adapter with none answers 0. */
  requests(): number;
}

const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/**
 * The behaviour every ReleaseRecords adapter must have, worked out from the seed. The seed must
 * hold at least one release with slices. `without` makes the same world with no release issue
 * type set at all.
 */
export function releaseRecordsContract(
  name: string,
  make: (seed: TrackerSeed, options: { typeSet: boolean }) => Promise<ReleaseRecordsUnderTest>,
  seed: TrackerSeed = sampleData(undefined, { release: true }),
): void {
  describe(`ReleaseRecords contract: ${name}`, () => {
    const held = [...(seed.releaseRecords ?? [])].sort((a, b) => byKey(a.key, b.key));

    test('the seed is rich enough to exercise the contract', () => {
      expect(held.length).toBeGreaterThan(0);
      expect(held.some((one) => one.sliceKeys.length >= 2)).toBe(true);
    });

    test('lists every release, in key order, each a whole record', async () => {
      const { records } = await make(seed, { typeSet: true });
      const list = await records.list();
      for (const release of list.releases) expect(ReleaseRecordSchema.safeParse(release).success).toBe(true);
      expect(list.releases.map((one) => one.key)).toEqual(held.map((one) => one.key));
      expect(list.releases.map((one) => one.sliceKeys)).toEqual(held.map((one) => one.sliceKeys));
      expect(list.notes).toEqual([]);
    });

    test('reads one release by its key, and answers null for none and for a key that could never be one, asking nothing', async () => {
      const { records, requests } = await make(seed, { typeSet: true });
      const first = held[0];
      expect((await records.get(first?.key ?? ''))?.name).toBe(first?.name);
      expect(await records.get('NOPE-99999')).toBeNull();
      const before = requests();
      for (const key of ['', '../x', 'a b', 'x'.repeat(200), '"; DROP'])
        expect(await records.get(key)).toBeNull();
      expect(requests()).toBe(before);
    });

    test('with no release issue type set it lists none, says so, and asks the tracker nothing', async () => {
      const { records, requests } = await make({ ...seed, releaseRecords: undefined }, { typeSet: false });
      const list = await records.list();
      expect(list.releases).toEqual([]);
      expect(list.notes.join(' ')).toMatch(/issueType/);
      expect(await records.get('REL-1')).toBeNull();
      expect(requests()).toBe(0);
    });

    test('an outage is PortUnavailableError for the tracker, on every method', async () => {
      const { records, failNext } = await make(seed, { typeSet: true });
      for (const call of [() => records.list(), () => records.get(held[0]?.key ?? '')]) {
        failNext();
        const error = await call().then(
          () => null,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(PortUnavailableError);
        expect((error as PortUnavailableError).port).toBe('tracker');
      }
    });
  });
}
