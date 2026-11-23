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
import type { Slice } from '@rangefinder-dev/core';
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
