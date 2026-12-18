import { describe, expect, test } from 'vitest';
import { STAGES, type Stage } from './stage.js';
import {
  cardChangesWords,
  defectColumnOf,
  resolveSliceLimit,
  SLICE_LIMIT_SUGGESTED,
  sliceChangesOf,
  sliceColumnOf,
  TEAM_BOARD_COLUMNS,
  urgentExceptionWords,
  usesShapingSlot,
  usesSliceSlot,
} from './team-board.js';

const NO_LIMITS = { sliceLimit: undefined, claimedLimit: {}, activeSlicesLimit: undefined } as const;

test('the Team board has seven columns, Committed first; Planning keeps the id it always had', () => {
  expect(TEAM_BOARD_COLUMNS).toEqual([
    'committed',
    'shaping',
    'specifying',
    'ready',
    'in-build',
    'in-testing',
    'proved',
  ]);
});

test('a slice sits in the column of its stage; the stages that are a task’s read as the stage that took their place', () => {
  const where = (stage: Stage) => sliceColumnOf(stage);
  expect(where('committed')).toBe('committed');
  expect(where('specifying')).toBe('specifying');
  expect(where('planning')).toBe('ready');
  expect(where('ready')).toBe('ready');
  expect(where('in-build')).toBe('in-build');
  // Never in review or handover: a slice there is read as in build or in testing.
  expect(where('in-review')).toBe('in-build');
  expect(where('handover')).toBe('in-testing');
  expect(where('in-testing')).toBe('in-testing');
  expect(where('proved')).toBe('proved');
  // Upstream of the team, and past it: not on this board.
  for (const stage of [
    'backlog',
    'proposed',
    'being-sliced',
    'sliced',
    'deployed',
    'released',
    'closed',
  ] as const) {
    expect(where(stage)).toBeNull();
  }
});

test('a defect sits in the column of its status: To do is Specifying, In build and In review are In build, Ready to deploy is Proved', () => {
  const where = (stage: Stage) => defectColumnOf(stage);
  expect(where('specifying')).toBe('specifying');
  expect(where('planning')).toBe('specifying');
  // A defect's To do is the stage `ready`.
  expect(where('ready')).toBe('specifying');
  expect(where('in-build')).toBe('in-build');
  expect(where('in-review')).toBe('in-build');
  expect(where('handover')).toBe('in-testing');
  expect(where('in-testing')).toBe('in-testing');
  expect(where('proved')).toBe('proved');
  // Not started: the first column, where it is shown only when backlog is asked for.
  for (const stage of ['backlog', 'proposed', 'being-sliced', 'sliced', 'committed'] as const) {
    expect(where(stage)).toBe('committed');
  }
  // Deployed and later is the release owner's.
  for (const stage of ['deployed', 'released', 'closed'] as const) expect(where(stage)).toBeNull();
});

test('every stage is placed or left off the board on purpose', () => {
  for (const stage of STAGES) {
    const slice = sliceColumnOf(stage);
    expect(slice === null || (TEAM_BOARD_COLUMNS as readonly string[]).includes(slice)).toBe(true);
    const defect = defectColumnOf(stage);
    expect(defect === null || (TEAM_BOARD_COLUMNS as readonly string[]).includes(defect)).toBe(true);
  }
});

test('a slice has a build slot from Planning to In testing, Proved frees it, and Shaping and Specifying take the shaping slot', () => {
  const used = STAGES.filter(usesSliceSlot);
  expect(used).toEqual(['planning', 'ready', 'in-build', 'in-review', 'handover', 'in-testing']);
  expect(usesSliceSlot('proved')).toBe(false);
  expect(usesSliceSlot('committed')).toBe(false);
  expect(usesSliceSlot('specifying')).toBe(false);
  expect(STAGES.filter(usesShapingSlot)).toEqual(['shaping', 'specifying']);
});

test('the slice limit: a team’s own, then the one for every team, then the retired settings, then the book’s suggestion', () => {
  expect(resolveSliceLimit('claims', NO_LIMITS)).toEqual({
    limit: SLICE_LIMIT_SUGGESTED,
    suggested: true,
    source: 'suggested',
  });
  expect(resolveSliceLimit('claims', { ...NO_LIMITS, sliceLimit: 1 })).toEqual({
    limit: 1,
    suggested: false,
    source: 'sliceLimit',
  });
  // Per team, in the same setting.
  expect(resolveSliceLimit('sales', { ...NO_LIMITS, sliceLimit: { claims: 1, sales: 2 } })).toMatchObject({
    limit: 2,
    source: 'sliceLimit',
  });
  // The setting it was before: a team’s claimedLimit is read as the slice limit.
  expect(resolveSliceLimit('claims', { ...NO_LIMITS, claimedLimit: { claims: 1 } })).toEqual({
    limit: 1,
    suggested: false,
    source: 'claimedLimit',
  });
  // The retired one is still read, and says so.
  expect(resolveSliceLimit('claims', { ...NO_LIMITS, activeSlicesLimit: 3 })).toEqual({
    limit: 3,
    suggested: false,
    source: 'activeSlicesLimit',
  });
  // null still turns it off, whichever name it is given under.
  expect(resolveSliceLimit('claims', { ...NO_LIMITS, activeSlicesLimit: null })).toEqual({
    limit: null,
    suggested: false,
    source: 'activeSlicesLimit',
  });
  expect(resolveSliceLimit('claims', { ...NO_LIMITS, sliceLimit: null })).toMatchObject({ limit: null });
  // Order: a team's own entry beats the one for everybody, which beats the retired one.
  expect(
    resolveSliceLimit('claims', {
      sliceLimit: 2,
      claimedLimit: { claims: 1 },
      activeSlicesLimit: 3,
    }),
  ).toMatchObject({ limit: 1, source: 'claimedLimit' });
  expect(
    resolveSliceLimit('claims', { sliceLimit: 2, claimedLimit: {}, activeSlicesLimit: 3 }),
  ).toMatchObject({ limit: 2, source: 'sliceLimit' });
  // No team (every team shown, or slices with no team) has no limit of its own to be held to.
  expect(resolveSliceLimit(null, { ...NO_LIMITS, sliceLimit: 1 })).toMatchObject({ limit: 1 });
});

const task = (stage: Stage) => ({ stage });

test('changes are read from the child tasks: merged is Ready to deploy or later, waiting is In review, being built is In build', () => {
  const counts = sliceChangesOf([
    task('proved'),
    task('proved'),
    task('deployed'),
    task('in-review'),
    task('in-build'),
    task('in-build'),
    task('ready'),
    task('in-testing'),
  ]);
  expect(counts).toEqual({ total: 8, merged: 3, waiting: 1, building: 2, notStarted: 1, testing: 1 });
});

test('the card says it in plain words, and what is not there is not said', () => {
  expect(
    cardChangesWords(sliceChangesOf([task('proved'), task('proved'), task('in-review'), task('in-build')])),
  ).toBe('4 changes: 2 merged, 1 waiting for review, 1 being built');
  expect(cardChangesWords(sliceChangesOf([task('in-build')]))).toBe('1 change: 1 being built');
  expect(cardChangesWords(sliceChangesOf([task('ready'), task('in-testing')]))).toBe(
    '2 changes: 1 not started, 1 in testing',
  );
  expect(cardChangesWords(sliceChangesOf([]))).toBe('No changes yet');
});

describe('urgentExceptionWords', () => {
  test('says an urgent defect may go past a limit, one at a time', () => {
    for (const n of [0, 1]) {
      expect(urgentExceptionWords(n)).toBe('An urgent defect may go past it, one at a time.');
    }
  });

  test('points out a second urgent item, and counts by item, never by person', () => {
    const words = urgentExceptionWords(2);
    expect(words).toContain('An urgent defect may go past it, one at a time.');
    expect(words).toContain('2 urgent defects are in it');
    expect(words).toMatch(/second/);
    expect(urgentExceptionWords(3)).toContain('3 urgent defects are in it');
  });
});
