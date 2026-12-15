import { expect, test } from 'vitest';
import { compareSliceKeys } from './slices.js';

test('keys sort by their number, not as text', () => {
  expect(['CLAIM-10', 'CLAIM-2', 'CLAIM-1', 'APP-3'].sort(compareSliceKeys)).toEqual([
    'APP-3',
    'CLAIM-1',
    'CLAIM-2',
    'CLAIM-10',
  ]);
});

import type { Deps } from '@rangefinder-dev/compose';
import { isReleased, type Slice } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { listSliceSummaries, listTeams } from './slices.js';

const slice = (n: number): Slice => ({
  key: `S-${n}`,
  title: `t${n}`,
  featureKey: `F-${n}`,
  stage: 'in-build',
  intent: '',
  examples: [],
  owningTeam: null,
  updatedAt: '2026-11-22T00:00:00.000Z',
});

function deps(
  getFeature: (key: string) => Promise<{ key: string; title: string } | null>,
): Pick<Deps, 'tracker' | 'config'> {
  return {
    config: { defaultTeam: null } as Deps['config'],
    tracker: {
      listSlices: async () => ({ slices: Array.from({ length: 40 }, (_, i) => slice(i + 1)), problems: [] }),
      listTasksFor: async () => ({ tasks: [], problems: [] }),
      listTasks: async () => ({ tasks: [], problems: [] }),
      getSlice: async () => null,
      getFeature,
    },
  };
}

test('feature lookups run a few at a time, not all at once', async () => {
  let running = 0;
  let peak = 0;
  const response = await listSliceSummaries(
    deps(async (key) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 2));
      running -= 1;
      return { key, title: `Feature ${key}` };
    }),
  );
  expect(peak).toBeLessThanOrEqual(5);
  expect(response.slices.every((s) => s.feature?.title === `Feature ${s.featureKey}`)).toBe(true);
});

test('one failed feature lookup costs that feature title, not the page', async () => {
  const response = await listSliceSummaries(
    deps(async (key) => {
      if (key === 'F-3') throw new PortUnavailableError('tracker');
      return { key, title: 'ok' };
    }),
  );
  expect(response.slices).toHaveLength(40);
  expect(response.slices.find((s) => s.key === 'S-3')?.feature).toBeNull();
  expect(response.slices.find((s) => s.key === 'S-4')?.feature?.title).toBe('ok');
});

test("the list leaves the formatted intent to the slice's own page", async () => {
  const base = deps(async () => null);
  const big = { ...slice(1), intentBlocks: [{ type: 'paragraph' as const, text: 'x'.repeat(4000) }] };
  const response = await listSliceSummaries({
    ...base,
    tracker: { ...base.tracker, listSlices: async () => ({ slices: [big], problems: [] }) } as never,
  });
  expect(response.slices[0]?.intentBlocks).toEqual([]);
});

test('the teams offered are the tracker’s own list when it has one, and the slices’ owners when it has not', async () => {
  const given = deps(async () => null);
  const owned = { ...slice(1), owningTeam: 'claims' };
  const plain = { ...given.tracker, listSlices: async () => ({ slices: [owned, slice(2)], problems: [] }) };
  expect(await listTeams({ config: given.config, tracker: plain })).toEqual({
    teams: ['claims'],
    defaultTeam: null,
  });
  // A tracker that shows several tickets as one slice knows teams the slices' owners do not show.
  const knowing = { ...plain, listTeams: async () => ['sales', 'claims', 'sales', ''] };
  expect(await listTeams({ config: given.config, tracker: knowing })).toEqual({
    teams: ['claims', 'sales'],
    defaultTeam: null,
  });
});

import { InMemoryTracker, sampleData } from '@rangefinder-dev/adapter-memory';
import type { SliceQuery, Tracker } from '@rangefinder-dev/ports';
import { readFlight, readFlightWithReleased } from './slices.js';

const SAMPLE_NOW = Date.parse('2026-11-23T00:00:00.000Z');
/** The sample tracker at the sample's today, noting what each list was asked for. */
function sample(releasedWithinDays = 14) {
  const real = new InMemoryTracker(sampleData(), { now: () => SAMPLE_NOW });
  const asked: SliceQuery[] = [];
  const tracker: Tracker = {
    listSlices: (query) => {
      asked.push(query);
      return real.listSlices(query);
    },
    getSlice: (key) => real.getSlice(key),
    getFeature: (key) => real.getFeature(key),
    listTasks: (key) => real.listTasks(key),
    listTasksFor: (keys) => real.listTasksFor(keys),
    getNote: (key, marker) => real.getNote(key, marker),
  };
  const config = { defaultTeam: null, board: { releasedWithinDays } } as Deps['config'];
  return { tracker, config, asked };
}

test('the views that show released work get the work in flight and what was released within the configured days', async () => {
  const { tracker, config, asked } = sample();
  const flight = await readFlightWithReleased({ tracker, config }, null);
  expect(asked).toEqual([{ released: { withinDays: 14 } }]);
  const inFlight = (await readFlight({ tracker }, null)).slices.map((s) => s.key);
  expect(flight.slices.filter((s) => !isReleased(s.stage)).map((s) => s.key)).toEqual(inFlight);
  expect(flight.slices.filter((s) => s.stage === 'released').map((s) => s.key)).toEqual(['QUOTE-6']);
  // Closed work is released work: it comes with the same window.
  expect(flight.slices.filter((s) => s.stage === 'closed').map((s) => s.key)).toEqual(['QUOTE-7']);
  // A released slice's tasks and feature are read like any other's.
  expect(flight.tasksBySlice.get('QUOTE-6')?.map((t) => [t.key, t.stage])).toEqual([
    ['QUOTE-61', 'released'],
  ]);
  expect(flight.featureByKey.get('QUOTE')?.title).toBe('Get a quote and buy');
  expect(flight.slices.map((s) => s.key)).toEqual(
    [...flight.slices.map((s) => s.key)].sort(compareSliceKeys),
  );
});

test('the number of days is the board setting, and the team is asked for as in any other view', async () => {
  const wide = sample(90);
  const flight = await readFlightWithReleased(wide, 'sales');
  expect(wide.asked).toEqual([{ owningTeam: 'sales', released: { withinDays: 90 } }]);
  expect(flight.slices.filter((s) => s.stage === 'released').map((s) => s.key)).toEqual([
    'QUOTE-1',
    'QUOTE-6',
  ]);
  expect(flight.slices.every((s) => s.owningTeam === 'sales')).toBe(true);
  const other = sample(90);
  expect((await readFlightWithReleased(other, 'claims')).slices.some((s) => isReleased(s.stage))).toBe(false);
});

test('every other view asks for work in flight only, exactly as before', async () => {
  const { tracker, config, asked } = sample();
  await readFlight({ tracker }, null);
  await readFlight({ tracker }, 'sales', 'oldest');
  await listSliceSummaries({ tracker }, null);
  expect(asked).toEqual([{}, { owningTeam: 'sales', keep: 'oldest' }, {}]);
  expect(
    (await listSliceSummaries({ tracker, config } as never, null)).slices.some((s) => isReleased(s.stage)),
  ).toBe(false);
});

test('the list of summaries includes released slices only for a caller that asks, nearest to done first', async () => {
  const { tracker, asked } = sample();
  const listed = await listSliceSummaries({ tracker }, 'sales', { withinDays: 14 });
  expect(asked).toEqual([{ owningTeam: 'sales', includeUnowned: true, released: { withinDays: 14 } }]);
  // Furthest along first: the closed slice, then the released one.
  expect(listed.slices[0]).toMatchObject({ key: 'QUOTE-7', stage: 'closed' });
  expect(listed.slices[1]).toMatchObject({ key: 'QUOTE-6', stage: 'released', progress: { total: 1 } });
  expect(listed.slices.filter((s) => isReleased(s.stage))).toHaveLength(2);
});

test('a problem with the released list is carried with the rest, once', async () => {
  const { tracker, config } = sample();
  const cut = { code: 'too_many_released' as const, message: 'Only some released slices are shown.' };
  const noisy: Tracker = {
    ...tracker,
    listSlices: async (query) => {
      const list = await tracker.listSlices(query);
      return { ...list, problems: query.released ? [cut, cut] : [] };
    },
  };
  expect((await readFlightWithReleased({ tracker: noisy, config }, null)).problems).toEqual([cut]);
  expect((await readFlight({ tracker: noisy }, null)).problems).toEqual([]);
});
