import { expect, test } from 'vitest';
import { activeSlices, activeSlicesWords } from './active-slices.js';

const slice = (key: string, team: string | null, stage = 'in-build', kind?: 'spike' | 'enabling') => ({
  key,
  owningTeam: team,
  stage: stage as 'in-build',
  ...(kind ? { kind } : {}),
});

test('active slices are the slices from Specifying to In testing, counted for each team; only a team with more than the limit is pointed out', () => {
  const found = activeSlices(
    [
      slice('A-1', 'claims'),
      slice('A-2', 'claims'),
      slice('A-3', 'claims'),
      slice('B-1', 'sales'),
      slice('B-2', 'sales'),
      // Committed has not started and Proved has given its slot back: neither counts.
      slice('C-1', 'claims', 'committed'),
      slice('C-2', 'claims', 'proved'),
      // A spike or enabling work is not a slice, so it is not an active slice.
      slice('S-1', 'sales', 'in-build', 'spike'),
      slice('E-1', 'sales', 'in-build', 'enabling'),
    ],
    2,
  );
  expect(found).toEqual({ limit: 2, teams: [{ team: 'claims', count: 3, keys: ['A-1', 'A-2', 'A-3'] }] });
});

test('a team’s own limit is asked for by team, and said on the team where it differs from the board’s', () => {
  const slices = [
    slice('A-1', 'claims'),
    slice('A-2', 'claims'),
    slice('B-1', 'sales'),
    slice('B-2', 'sales'),
  ];
  const found = activeSlices(slices, (team) => (team === 'sales' ? 1 : 2));
  expect(found?.teams).toEqual([{ team: 'sales', count: 2, limit: 1, keys: ['B-1', 'B-2'] }]);
});

test('with nobody over there is nothing to say; null turns the advice off; slices with no team are counted together', () => {
  expect(activeSlices([slice('A-1', 'claims'), slice('A-2', 'claims')], 2)).toBeNull();
  expect(
    activeSlices([slice('A-1', 'claims'), slice('A-2', 'claims'), slice('A-3', 'claims')], null),
  ).toBeNull();
  expect(activeSlices([slice('A-1', null), slice('A-2', null)], 1)?.teams).toEqual([
    { team: null, count: 2, keys: ['A-1', 'A-2'] },
  ]);
});

test('it is said in plain words, naming the team only where several are shown', () => {
  expect(activeSlicesWords({ team: 'claims', count: 3 }, 2, true)).toBe(
    '3 slices for claims are between Specifying and In testing. More than 2 active slices is too many for one team: finish one before starting another.',
  );
  expect(activeSlicesWords({ team: 'claims', count: 3 }, 2, false)).toBe(
    '3 slices are between Specifying and In testing. More than 2 active slices is too many for one team: finish one before starting another.',
  );
  expect(activeSlicesWords({ team: null, count: 2 }, 1, true)).toBe(
    '2 slices with no team are between Specifying and In testing. More than 1 active slice is too many for one team: finish one before starting another.',
  );
});
