import { sampleData, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { ReleaseTicketSchema, ReleaseVersionSchema } from '@rangefinder-dev/core';
import { PortUnavailableError, type Releases } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';

const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

export interface ReleasesUnderTest {
  releases: Releases;
  /** Makes the next request fail as an outage would. */
  failNext(): void;
  /** How many requests have gone to the outside system so far. An adapter with none answers 0. */
  requests(): number;
}

/**
 * The behaviour every Releases adapter must have, worked out from the seed. The seed must hold a
 * release not yet released that carries a slice, a task and a defect, with a dark ticket among
 * them; a release released lately; and one released long ago. `now` is the moment the adapter is
 * to take as the present.
 */
export function releasesContract(
  name: string,
  make: (seed: TrackerSeed, options: { darkLabel: string; now: () => number }) => Promise<ReleasesUnderTest>,
  seed: TrackerSeed = sampleData(undefined, { release: true }),
  now: () => number = () => Date.parse('2026-11-23T00:00:00.000Z'),
): void {
  describe(`Releases contract: ${name}`, () => {
    const held = seed.releases ?? { versions: [], tickets: {}, dark: [] };
    const open = held.versions.find((version) => !version.released);
    const keysOf = (id: string) => [...(held.tickets[id] ?? [])].sort(byKey);
    const up = () => make(seed, { darkLabel: 'dark', now });

    test('the seed is rich enough to exercise the contract', () => {
      expect(open).toBeTruthy();
      const keys = keysOf(open?.id ?? '');
      expect(keys.some((key) => seed.slices.some((slice) => slice.key === key))).toBe(true);
      expect(keys.some((key) => seed.tasks.some((task) => task.key === key))).toBe(true);
      expect(keys.some((key) => (seed.defects ?? []).some((defect) => defect.key === key))).toBe(true);
      expect(keys.some((key) => held.dark.includes(key))).toBe(true);
      expect(keys.some((key) => !held.dark.includes(key))).toBe(true);
      expect(held.versions.some((version) => version.released && version.releaseDate !== null)).toBe(true);
    });

    test('lists the releases not yet released, then those released lately, and none released long ago', async () => {
      const { releases } = await up();
      const { versions } = await releases.listVersions();
      for (const version of versions) expect(ReleaseVersionSchema.safeParse(version).success).toBe(true);
      const ninetyDaysAgo = new Date(now() - 90 * 86_400_000).toISOString().slice(0, 10);
      const expected = held.versions.filter(
        (version) =>
          !version.released || (version.releaseDate !== null && version.releaseDate >= ninetyDaysAgo),
      );
      expect(versions.map((version) => version.id).sort()).toEqual(
        expected.map((version) => version.id).sort(),
      );
      expect(versions.some((version) => version.released)).toBe(true);
      expect(versions.length).toBeLessThan(held.versions.length);
      // Not yet released first.
      const firstReleased = versions.findIndex((version) => version.released);
      expect(versions.slice(firstReleased).every((version) => version.released)).toBe(true);
      expect(versions.find((version) => version.id === open?.id)?.name).toBe(open?.name);
    });

    test('lists the tickets carrying a release: what each is, where it stands, its slice, and whether it is dark', async () => {
      const { releases } = await up();
      const list = await releases.listTickets(open?.id ?? '');
      expect(list?.version.id).toBe(open?.id);
      expect(list?.cut).toBe(false);
      const tickets = list?.tickets ?? [];
      for (const ticket of tickets) expect(ReleaseTicketSchema.safeParse(ticket).success).toBe(true);
      expect(tickets.map((ticket) => ticket.key)).toEqual(keysOf(open?.id ?? ''));
      for (const ticket of tickets) {
        const slice = seed.slices.find((one) => one.key === ticket.key);
        const task = seed.tasks.find((one) => one.key === ticket.key);
        const defect = (seed.defects ?? []).find((one) => one.key === ticket.key);
        expect(ticket.kind).toBe(slice ? 'slice' : task ? 'task' : defect ? 'defect' : 'other');
        expect(ticket.title).toBe((slice ?? task ?? defect)?.title);
        expect(ticket.stage).toBe((slice ?? task ?? defect)?.stage);
        expect(ticket.parentKey).toBe(task ? task.sliceKey : null);
        expect(ticket.dark).toBe(held.dark.includes(ticket.key));
        if (defect) expect([ticket.priority, ticket.urgent]).toEqual([defect.priority, defect.urgent]);
      }
    });

    test('a release that is not there, or an id that could never be one, is null', async () => {
      const { releases, requests } = await up();
      expect(await releases.listTickets('no-such-release-9')).toBeNull();
      const before = requests();
      for (const id of ['', '../x', 'a b', 'x'.repeat(41), '1 OR 1=1', '"']) {
        expect(await releases.listTickets(id)).toBeNull();
      }
      expect(requests()).toBe(before);
    });

    test('says which of the tickets asked about carry the dark label, and passes over the rest', async () => {
      const { releases, requests } = await up();
      const some = [
        ...held.dark.slice(0, 2),
        seed.slices.find((slice) => !held.dark.includes(slice.key))?.key ?? '',
      ];
      const dark = await releases.darkAmong([...some, 'not a key', 'NOPE-99999']);
      expect([...dark].sort()).toEqual(held.dark.slice(0, 2).sort());
      const before = requests();
      expect(await releases.darkAmong([])).toEqual([]);
      expect(await releases.darkAmong(['not a key', '"; DROP'])).toEqual([]);
      expect(requests()).toBe(before);
      expect(releases.darkLabel).toBe('dark');
    });

    test('an outage is PortUnavailableError for the tracker, on every method', async () => {
      const { releases, failNext } = await up();
      for (const call of [
        () => releases.listVersions(),
        () => releases.listTickets(open?.id ?? ''),
        () => releases.darkAmong(held.dark.slice(0, 1)),
      ]) {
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
