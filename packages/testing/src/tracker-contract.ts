import { sampleData, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { DefectSchema, FeatureSchema, isReleased, SliceSchema, TaskSchema } from '@rangefinder-dev/core';
import type { SliceQuery, Tracker } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';

const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/**
 * Where a ticket lives, and how its intent was laid out, are each tracker's own to say: one has an
 * address for every ticket and another has none. They are left out of the comparison with the seed,
 * and held to the schemas like everything else.
 */
function asSeeded<T>(value: T): T {
  if (Array.isArray(value)) return value.map(asSeeded) as T;
  if (value === null || typeof value !== 'object') return value;
  const { url: _url, intentBlocks: _blocks, ...rest } = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(rest).map(([name, inner]) => [name, asSeeded(inner)])) as T;
}

/**
 * The behaviour every Tracker must have. Run it against the in-memory fake and against
 * each real adapter, so the fake cannot drift from what adapters actually do.
 *
 * Expectations are worked out from the seed, so an adapter can be given a seed in the shape
 * its system allows (one project, real issue keys). The seed must hold: a released slice with
 * tasks and a time it was last updated, a slice deployed,
 * two teams, a slice with a feature and several tasks, a slice with no feature, a slice in flight
 * with a blocker and a task with a blocker. Blockers in the seed are still open, and name a ticket.
 * For a tracker that reads defects, the seed must also hold an urgent defect, one that is not, one
 * with a team and one with none.
 */
export function trackerContract(
  name: string,
  make: (seed: TrackerSeed) => Promise<Tracker>,
  seed: TrackerSeed = sampleData(),
): void {
  describe(`Tracker contract: ${name}`, () => {
    // Released and closed alike: closed work is released work that has since been reviewed.
    const inFlight = seed.slices.filter((s) => !isReleased(s.stage));
    const released = seed.slices.find((s) => s.stage === 'released');
    const busy = seed.slices.find(
      (s) => s.featureKey && seed.tasks.filter((t) => t.sliceKey === s.key).length > 1,
    );
    const feature = seed.features.find((f) => f.key === busy?.featureKey);
    const team = inFlight.find((s) => s.owningTeam)?.owningTeam ?? '';
    const tasksOf = (key: string) => seed.tasks.filter((t) => t.sliceKey === key);
    const blockedSlice = inFlight.find((s) => s.blockers.length > 0);
    const blockedTask = seed.tasks.find((t) => t.blockers.length > 0);
    const unknownSlice = `${busy?.key.replace(/\d+$/, '')}99999`;

    test('the seed is rich enough to exercise the contract', () => {
      expect(released && busy && feature && team).toBeTruthy();
      expect(new Set(inFlight.map((s) => s.owningTeam)).size).toBeGreaterThan(1);
      expect(inFlight.some((s) => s.featureKey === null)).toBe(true);
      expect(blockedSlice && blockedTask).toBeTruthy();
      expect(inFlight.some((s) => s.blockers.length === 0)).toBe(true);
      expect(seed.tasks.some((t) => t.blockers.length === 0)).toBe(true);
      expect(inFlight.some((s) => s.stage === 'deployed')).toBe(true);
      for (const stage of ['proposed', 'being-sliced', 'committed'] as const) {
        expect(inFlight.some((s) => s.stage === stage)).toBe(true);
      }
      expect(everReleased.some((s) => s.stage === 'closed')).toBe(true);
      expect(released?.updatedAt).toBeTruthy();
      expect(tasksOf(released?.key ?? '').length).toBeGreaterThan(0);
    });

    test('listSlices returns every seeded slice except released ones', async () => {
      const tracker = await make(seed);
      const keys = (await tracker.listSlices({})).slices.map((s) => s.key);
      expect(keys).toEqual(inFlight.map((s) => s.key).sort(byKey));
    });

    test('listSlices filters by owningTeam, exact match', async () => {
      const tracker = await make(seed);
      const mine = (await tracker.listSlices({ owningTeam: team })).slices;
      expect(mine.map((s) => s.key)).toEqual(
        inFlight
          .filter((s) => s.owningTeam === team)
          .map((s) => s.key)
          .sort(byKey),
      );
      expect((await tracker.listSlices({ owningTeam: team.slice(0, -1) })).slices).toEqual([]);
      expect((await tracker.listSlices({ owningTeam: team.toUpperCase() })).slices).toEqual([]);
    });

    test("includeUnowned adds the slices with no owning team to a team, and never another team's", async () => {
      const tracker = await make(seed);
      const withUnowned = (await tracker.listSlices({ owningTeam: team, includeUnowned: true })).slices;
      expect(withUnowned.map((s) => s.key)).toEqual(
        inFlight
          .filter((s) => s.owningTeam === team || s.owningTeam === null)
          .map((s) => s.key)
          .sort(byKey),
      );
      // Without a team the flag changes nothing, and without the flag nothing changes.
      expect((await tracker.listSlices({ includeUnowned: true })).slices.length).toBe(inFlight.length);
    });

    // A century: every seeded release is inside it, whenever the test is run.
    const EVER = { withinDays: 36_500 };
    const everReleased = seed.slices.filter((s) => isReleased(s.stage) && s.updatedAt !== null);

    test('listSlices also returns recently released slices when asked, in the same key order', async () => {
      const tracker = await make(seed);
      const list = await tracker.listSlices({ released: EVER });
      expect(list.slices.map((s) => s.key)).toEqual(
        [...inFlight, ...everReleased].map((s) => s.key).sort(byKey),
      );
      expect(asSeeded(list.slices.find((s) => s.key === released?.key))).toEqual(asSeeded(released));
      expect(list.problems).toEqual([]);
    });

    test('released slices are filtered by owningTeam like any other', async () => {
      const tracker = await make(seed);
      const mine = (await tracker.listSlices({ owningTeam: team, released: EVER })).slices;
      expect(mine.map((s) => s.key)).toEqual(
        [...inFlight, ...everReleased]
          .filter((s) => s.owningTeam === team)
          .map((s) => s.key)
          .sort(byKey),
      );
    });

    test('a released slice is listed while its last update is inside the days asked for, and left out once it is not', async () => {
      const DAY = 24 * 60 * 60 * 1000;
      // Dated from the real clock, which is the one an adapter made here goes by. Well clear of
      // the edge both ways, so an adapter that allows for clocks differing gives the same answer.
      const dated = (daysAgo: number): TrackerSeed => ({
        ...seed,
        slices: seed.slices.map((s) =>
          s.key === released?.key
            ? { ...s, updatedAt: new Date(Date.now() - daysAgo * DAY).toISOString() }
            : s,
        ),
      });
      const keys = async (daysAgo: number, query: SliceQuery) =>
        (await (await make(dated(daysAgo))).listSlices(query)).slices.map((s) => s.key);
      const key = released?.key ?? '';
      expect(await keys(1, { released: { withinDays: 5 } })).toContain(key);
      expect(await keys(10, { released: { withinDays: 5 } })).not.toContain(key);
      // Outside the days asked for, it is neither work in flight nor recent: only a wider window finds it.
      expect(await keys(10, {})).not.toContain(key);
      expect(await keys(10, { released: { withinDays: 30 } })).toContain(key);
      // Leaving it out is not a problem to report, and costs the work in flight nothing.
      const without = await (await make(dated(10))).listSlices({ released: { withinDays: 5 } });
      expect(without.slices.map((s) => s.key)).toEqual(expect.arrayContaining(inFlight.map((s) => s.key)));
      expect(without.problems).toEqual([]);
    });

    test("the tasks of a released slice are read like any slice's", async () => {
      const tracker = await make(seed);
      const got = await tracker.listTasks(released?.key ?? '');
      expect(got.tasks.map((t) => t.key).sort(byKey)).toEqual(
        tasksOf(released?.key ?? '')
          .map((t) => t.key)
          .sort(byKey),
      );
    });

    test('getSlice returns the slice as seeded, or null for an unknown key', async () => {
      const tracker = await make(seed);
      expect(asSeeded(await tracker.getSlice(busy?.key ?? ''))).toEqual(asSeeded(busy));
      expect(await tracker.getSlice(unknownSlice)).toBeNull();
    });

    test('getSlice can return a released slice', async () => {
      const tracker = await make(seed);
      expect((await tracker.getSlice(released?.key ?? ''))?.stage).toBe('released');
    });

    test('a closed slice is listed with the released, at its own stage, and never as work in flight', async () => {
      const tracker = await make(seed);
      const closed = seed.slices.find((s) => s.stage === 'closed');
      expect((await tracker.listSlices({})).slices.map((s) => s.key)).not.toContain(closed?.key);
      const list = await tracker.listSlices({ released: EVER });
      expect(list.slices.find((s) => s.key === closed?.key)?.stage).toBe('closed');
      expect((await tracker.getSlice(closed?.key ?? ''))?.stage).toBe('closed');
    });

    test('the upstream stages before ready are read like any other stage', async () => {
      const tracker = await make(seed);
      const { slices } = await tracker.listSlices({});
      for (const stage of ['proposed', 'being-sliced', 'committed'] as const) {
        const seeded = seed.slices.filter((s) => s.stage === stage).map((s) => s.key);
        expect(slices.filter((s) => s.stage === stage).map((s) => s.key)).toEqual(seeded.sort(byKey));
      }
    });

    test('getFeature returns the feature, or null for an unknown key', async () => {
      const tracker = await make(seed);
      // The owning team is read where the tracker knows it, so it may be there though the seed has none.
      const { owningTeam: _team, ...read } = (await tracker.getFeature(feature?.key ?? '')) ?? {};
      expect(asSeeded(read)).toEqual(asSeeded(feature));
      expect(await tracker.getFeature(unknownSlice)).toBeNull();
    });

    test('listTasks returns only the tasks of that slice, and [] for an unknown slice', async () => {
      const tracker = await make(seed);
      const { tasks } = await tracker.listTasks(busy?.key ?? '');
      expect(asSeeded([...tasks].sort((a, b) => byKey(a.key, b.key)))).toEqual(
        asSeeded(tasksOf(busy?.key ?? '').sort((a, b) => byKey(a.key, b.key))),
      );
      expect((await tracker.listTasks(unknownSlice)).tasks).toEqual([]);
    });

    test('listTasksFor returns the tasks of every slice asked for, and nothing else', async () => {
      const tracker = await make(seed);
      const asked = [busy?.key ?? '', released?.key ?? '', unknownSlice];
      const { tasks } = await tracker.listTasksFor(asked);
      const expected = seed.tasks.filter((t) => asked.includes(t.sliceKey)).map((t) => t.key);
      expect(tasks.map((t) => t.key).sort(byKey)).toEqual(expected.sort(byKey));
      expect(expected.length).toBeGreaterThan(tasksOf(busy?.key ?? '').length);
      expect((await tracker.listTasksFor([])).tasks).toEqual([]);
    });

    test('a blocked slice says what is in the way, when listed and when fetched', async () => {
      const tracker = await make(seed);
      const listed = (await tracker.listSlices({})).slices;
      expect(asSeeded(listed.find((s) => s.key === blockedSlice?.key)?.blockers)).toEqual(
        asSeeded(blockedSlice?.blockers),
      );
      expect(asSeeded((await tracker.getSlice(blockedSlice?.key ?? ''))?.blockers)).toEqual(
        asSeeded(blockedSlice?.blockers),
      );
    });

    test('a blocked task says what is in the way; its slice is not blocked because of it', async () => {
      const tracker = await make(seed);
      const { tasks } = await tracker.listTasks(blockedTask?.sliceKey ?? '');
      expect(asSeeded(tasks.find((t) => t.key === blockedTask?.key)?.blockers)).toEqual(
        asSeeded(blockedTask?.blockers),
      );
      const parent = seed.slices.find((s) => s.key === blockedTask?.sliceKey);
      expect(asSeeded((await tracker.getSlice(parent?.key ?? ''))?.blockers)).toEqual(
        asSeeded(parent?.blockers),
      );
    });

    test('work with nothing in its way has an empty list of blockers, never a missing one', async () => {
      const tracker = await make(seed);
      const clear = new Set(inFlight.filter((s) => s.blockers.length === 0).map((s) => s.key));
      for (const slice of (await tracker.listSlices({})).slices) {
        if (clear.has(slice.key)) expect(slice.blockers).toEqual([]);
      }
      const all = await tracker.listTasksFor(seed.slices.map((s) => s.key));
      const clearTasks = new Set(seed.tasks.filter((t) => t.blockers.length === 0).map((t) => t.key));
      for (const task of all.tasks) if (clearTasks.has(task.key)) expect(task.blockers).toEqual([]);
    });

    test('everything returned matches the core schemas', async () => {
      const tracker = await make(seed);
      for (const slice of (await tracker.listSlices({})).slices) {
        SliceSchema.parse(slice);
        for (const task of (await tracker.listTasks(slice.key)).tasks) TaskSchema.parse(task);
        if (slice.featureKey) FeatureSchema.parse(await tracker.getFeature(slice.featureKey));
      }
    });

    test('a fully mapped tracker reports no problems', async () => {
      const tracker = await make(seed);
      expect((await tracker.listSlices({})).problems).toEqual([]);
      expect((await tracker.listTasks(busy?.key ?? '')).problems).toEqual([]);
    });

    test('slices come back in key order, numbers compared as numbers', async () => {
      const tracker = await make(seed);
      const keys = (await tracker.listSlices({})).slices.map((s) => s.key);
      expect(keys).toEqual([...keys].sort(byKey));
    });

    const defects = (seed.defects ?? []).filter((d) => d.stage !== 'released');

    test('listDefects, where the tracker reads defects, returns every seeded defect that is not released, in key order', async () => {
      const tracker = await make(seed);
      if (!tracker.listDefects) return;
      expect(defects.some((d) => d.urgent) && defects.some((d) => !d.urgent)).toBe(true);
      expect(defects.some((d) => d.owningTeam === null)).toBe(true);
      const list = await tracker.listDefects({});
      expect(asSeeded(list.defects)).toEqual(asSeeded([...defects].sort((a, b) => byKey(a.key, b.key))));
      expect(list.problems).toEqual([]);
      for (const defect of list.defects) DefectSchema.parse(defect);
    });

    test('listDefects for a team returns that team’s defects and those no team owns, and no other team’s', async () => {
      const tracker = await make(seed);
      if (!tracker.listDefects) return;
      const owner = defects.find((d) => d.owningTeam !== null)?.owningTeam ?? '';
      expect(owner).not.toBe('');
      expect(defects.some((d) => d.owningTeam !== null && d.owningTeam !== owner)).toBe(true);
      const mine = (await tracker.listDefects({ owningTeam: owner })).defects;
      expect(mine.map((d) => d.key)).toEqual(
        defects
          .filter((d) => d.owningTeam === owner || d.owningTeam === null)
          .map((d) => d.key)
          .sort(byKey),
      );
      // A team that owns nothing is still shown what needs routing.
      const other = (await tracker.listDefects({ owningTeam: `${owner}-no-such-team` })).defects;
      expect(other.map((d) => d.key)).toEqual(
        defects
          .filter((d) => d.owningTeam === null)
          .map((d) => d.key)
          .sort(byKey),
      );
    });

    test('callers cannot change tracker state through returned values', async () => {
      const tracker = await make(seed);
      const first = await tracker.getSlice(busy?.key ?? '');
      if (first) first.title = 'changed by caller';
      expect((await tracker.getSlice(busy?.key ?? ''))?.title).not.toBe('changed by caller');
    });
  });
}
