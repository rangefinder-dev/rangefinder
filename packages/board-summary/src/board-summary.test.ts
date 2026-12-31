import { sampleData } from '@rangefinder-dev/adapter-memory';
import type { Slice, Stage, Task } from '@rangefinder-dev/core';
import { describe, expect, it } from 'vitest';
import {
  BoardSummaryConfigSchema,
  BoardSummarySchema,
  renderBoardSummary,
  safeText,
  summariseBoard as summariseBoardOf,
} from './index.js';

/**
 * These tests are about the task view, which is now `board.countBy: task` and no longer the default:
 * it is said here, once, so that each case below reads as it always did.
 */
const summariseBoard = (input: Parameters<typeof summariseBoardOf>[0]) =>
  summariseBoardOf({
    ...input,
    // The limits the book suggested before the slice limit, set by the team: honoured as they were.
    config: { countBy: 'task', limits: { ready: 6, 'in-build': 4, 'in-testing': 3 }, ...input.config },
  });

const NOW = new Date('2026-11-22T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

let serial = 0;
function slice(stage: Stage, over: Partial<Slice> = {}): Slice {
  serial += 1;
  return {
    key: `S-${serial}`,
    title: `Slice ${serial}`,
    featureKey: null,
    stage,
    intent: '',
    examples: [],
    owningTeam: null,
    updatedAt: ago(HOUR),
    ...over,
  };
}
function task(stage: Stage, sliceKey = 'S-0'): Task {
  serial += 1;
  return { key: `T-${serial}`, sliceKey, title: `Task ${serial}`, stage, repo: null };
}
const tasks = (stage: Stage, count: number, sliceKey?: string): Task[] =>
  Array.from({ length: count }, () => task(stage, sliceKey));
const column = (summary: ReturnType<typeof summariseBoard>, stage: string) =>
  summary.columns.find((c) => c.stage === stage);

describe('config', () => {
  it('has the book defaults', () => {
    expect(BoardSummaryConfigSchema.parse({})).toEqual({
      limits: { ready: 2, 'in-build': null, 'in-review': null, handover: null, 'in-testing': 2 },
      staleAfterDays: 3,
      countBy: 'slice',
      releasedWithinDays: 14,
      upstreamLimit: null,
      // Claimed has a limit of one or two for each team named here; none until one is.
      claimedLimit: {},
      // Not set: the book's two features in Selected is a suggestion, and the board says so.
      selectedLimit: null,
      shapedLimit: 1,
      reviewLimit: 3,
      improvementTopN: 3,
      improvementAgeWeeks: null,
      // Right-sizing at the pull: the one question, asked where moves are on.
      askRightSize: true,
      // The book's form for a slice's name, as a template.
      sliceNameForm: '{outcome}',
      // Nobody set these two: they are the book's suggestions, and the config says so.
      suggestedLimits: ['ready', 'in-testing'],
    });
  });

  it('takes a limit of one or two on Claimed for each team, and nothing else', () => {
    expect(BoardSummaryConfigSchema.parse({ claimedLimit: { claims: 1, sales: 2 } }).claimedLimit).toEqual({
      claims: 1,
      sales: 2,
    });
    for (const bad of [{ claims: 0 }, { claims: 3 }, { claims: 1.5 }, { claims: '2' }, { '': 1 }]) {
      expect(BoardSummaryConfigSchema.safeParse({ claimedLimit: bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
    const tooMany = Object.fromEntries(Array.from({ length: 101 }, (_, n) => [`team-${n}`, 1]));
    expect(BoardSummaryConfigSchema.safeParse({ claimedLimit: tooMany }).success).toBe(false);
    expect(BoardSummaryConfigSchema.safeParse({ selectedLimit: 0 }).success).toBe(false);
    expect(BoardSummaryConfigSchema.parse({ selectedLimit: 3 }).selectedLimit).toBe(3);
  });

  it("says which limits are the book's suggestions: those of a column the team gave no limit", () => {
    const suggested = (limits: Record<string, number | null>) =>
      BoardSummaryConfigSchema.parse({ limits }).suggestedLimits;
    expect(suggested({})).toEqual(['ready', 'in-testing']);
    // A limit the team wrote is the team's, even when it is the number the book suggests.
    expect(suggested({ ready: 6 })).toEqual(['in-testing']);
    // A limit lifted is a choice too, and a column the book suggests nothing for is never named.
    expect(suggested({ 'in-build': 4, 'in-review': 2, handover: null })).toEqual(['ready', 'in-testing']);
    expect(suggested({ ready: 2, 'in-build': 9, 'in-testing': 1 })).toEqual([]);
    const config = BoardSummaryConfigSchema.parse({ limits: { ready: 2 } });
    expect(config.limits).toEqual({
      ready: 2,
      'in-build': null,
      'in-review': null,
      handover: null,
      'in-testing': 2,
    });
    // The numbers the book once suggested are read where a team sets them, and are the team's.
    expect(BoardSummaryConfigSchema.parse({ limits: { 'in-build': 4 } }).limits['in-build']).toBe(4);
  });

  it('suggestedLimits in a file must be exactly the columns with a book default and no limit set; anything else is refused in plain words', () => {
    const MESSAGE =
      'must be exactly the columns the book suggests a limit for and board.limits sets none: here that is in-testing. Leave suggestedLimits out: Rangefinder works it out and writes it, and it is not for editing by hand';
    const refused = (given: unknown) => {
      const parsed = BoardSummaryConfigSchema.safeParse(given);
      return parsed.success
        ? null
        : parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
    };
    // Exactly the set: accepted, and nothing changes.
    expect(BoardSummaryConfigSchema.parse({ limits: { ready: 2 }, suggestedLimits: ['in-testing'] })).toEqual(
      BoardSummaryConfigSchema.parse({ limits: { ready: 2 } }),
    );
    expect(
      BoardSummaryConfigSchema.parse({ suggestedLimits: ['in-testing', 'ready'] }).suggestedLimits,
    ).toEqual(['ready', 'in-testing']);
    // Empty, or short, when limits are missing.
    expect(refused({ limits: { ready: 2 }, suggestedLimits: [] })).toEqual([`suggestedLimits ${MESSAGE}`]);
    expect(refused({ limits: { ready: 2 }, suggestedLimits: ['ready'] })).toEqual([
      `suggestedLimits ${MESSAGE}`,
    ]);
    // Naming a column whose limit is set: changed, or even set to the book's own number.
    expect(refused({ limits: { ready: 5 }, suggestedLimits: ['ready', 'in-testing'] })).toEqual([
      `suggestedLimits ${MESSAGE}`,
    ]);
    expect(refused({ limits: { ready: 6 }, suggestedLimits: ['ready', 'in-testing'] })).toEqual([
      `suggestedLimits ${MESSAGE}`,
    ]);
    // A column the book suggests nothing for, a stage that is no column, and a name twice.
    expect(refused({ suggestedLimits: ['ready', 'in-testing', 'in-review'] })).not.toBeNull();
    expect(refused({ suggestedLimits: ['backlog'] })).not.toBeNull();
    expect(refused({ suggestedLimits: ['ready', 'ready', 'in-testing'] })).not.toBeNull();
    // With every limit set there is nothing to suggest, and the message says so.
    expect(
      refused({ limits: { ready: 6, 'in-build': 4, 'in-testing': 3 }, suggestedLimits: ['ready'] })?.[0],
    ).toMatch(/here that is none\./);
  });

  it('a config in use, written down whole, reads back as itself: the one other form suggestedLimits may take', () => {
    // Every column's limit given, as a config in use has them, and each named column at the book's number.
    const inUse = BoardSummaryConfigSchema.parse({ limits: { ready: 6 } });
    expect(BoardSummaryConfigSchema.parse(JSON.parse(JSON.stringify(inUse)))).toEqual(inUse);
    const none = BoardSummaryConfigSchema.parse({});
    expect(BoardSummaryConfigSchema.parse(none)).toEqual(none);
    // Not with a named column at any other number, and not with a column left out.
    expect(
      BoardSummaryConfigSchema.safeParse({ ...none, limits: { ...none.limits, ready: 5 } }).success,
    ).toBe(false);
    const { handover: _left, ...partial } = none.limits;
    expect(BoardSummaryConfigSchema.safeParse({ ...none, limits: { ...partial, ready: 6 } }).success).toBe(
      false,
    );
  });

  it("a column whose limit is the book's suggestion says so in the summary, and no other does", () => {
    const of = (summary: ReturnType<typeof summariseBoard>) =>
      summary.columns.map((c) => [c.stage, c.limit, c.limitSuggested ?? false]);
    const told = summariseBoard({
      slices: [],
      tasks: [],
      now: NOW,
      config: { limits: { ready: 2 } },
      // Whoever holds the config in use says which: here in build, and handover, which has no limit to call suggested.
      suggestedLimits: ['in-testing', 'handover'],
    });
    expect(of(told)).toEqual([
      ['ready', 2, false],
      ['in-build', null, false],
      ['in-review', null, false],
      ['handover', null, false],
      ['in-testing', 2, true],
    ]);
    expect(told.columns[0]).not.toHaveProperty('limitSuggested');
    // Not told, it says nothing: a summary made from settings alone does not guess.
    const untold = summariseBoard({ slices: [], tasks: [], now: NOW });
    expect(untold.columns.every((c) => !('limitSuggested' in c))).toBe(true);
  });

  it('keeps the other defaults when one limit is changed or lifted', () => {
    const config = BoardSummaryConfigSchema.parse({ limits: { 'in-build': null, handover: 2 } });
    expect(config.limits).toEqual({
      ready: 2,
      'in-build': null,
      'in-review': null,
      handover: 2,
      'in-testing': 2,
    });
  });

  it('rejects unknown settings and limits on stages that are not columns', () => {
    expect(() => BoardSummaryConfigSchema.parse({ wipLimit: 3 })).toThrow();
    expect(() => BoardSummaryConfigSchema.parse({ limits: { backlog: 3 } })).toThrow();
    expect(() => BoardSummaryConfigSchema.parse({ limits: { ready: 0 } })).toThrow();
    expect(() =>
      summariseBoard({ slices: [], tasks: [], now: NOW, config: { countBy: 'person' as never } }),
    ).toThrow();
  });
});

describe('how long released work is listed for', () => {
  it('is a whole number of days from 1 to 90', () => {
    expect(BoardSummaryConfigSchema.parse({ releasedWithinDays: 1 }).releasedWithinDays).toBe(1);
    expect(BoardSummaryConfigSchema.parse({ releasedWithinDays: 90 }).releasedWithinDays).toBe(90);
    for (const bad of [0, 91, 1.5, '14', null]) {
      expect(() => BoardSummaryConfigSchema.parse({ releasedWithinDays: bad })).toThrow();
    }
  });
});

describe('a blocked slice at deployed', () => {
  it('is treated as ready for release is: not a column, never stuck, not nearly done', () => {
    const held = slice('deployed', { updatedAt: ago(40 * DAY) });
    const summary = summariseBoard({
      slices: [held],
      tasks: tasks('deployed', 9, held.key),
      now: NOW,
    });
    expect(summary.columns.map((c) => c.stage)).toEqual([
      'ready',
      'in-build',
      'in-review',
      'handover',
      'in-testing',
    ]);
    expect(summary.stuck).toEqual([]);
    expect(summary.nearlyDone).toEqual([]);
    expect(summary.startNothingNew).toBe(false);
    expect(() => BoardSummaryConfigSchema.parse({ limits: { deployed: 3 } })).toThrow();
  });

  it('counts as done for the team in the progress of a slice that is nearly done', () => {
    const near = slice('in-testing');
    const summary = summariseBoard({
      slices: [near],
      tasks: [...tasks('deployed', 2, near.key), ...tasks('in-testing', 1, near.key)],
      now: NOW,
    });
    expect(summary.nearlyDone[0]?.progress).toEqual({ total: 3, teamDone: 2 });
  });

  it('is named in words when a blocked slice is there', () => {
    const held = slice('deployed', { blockers: [{ key: 'OPS-1', title: 'Window', url: null }] });
    const summary = summariseBoard({ slices: [held], tasks: [], now: NOW });
    expect(summary.blocked.map((b) => b.stage)).toEqual(['deployed']);
    expect(renderBoardSummary(summary, { format: 'text' })).toContain('(deployed)');
  });
});

describe('columns', () => {
  it.each([
    [3, 'under'],
    [4, 'at'],
    [5, 'over'],
  ] as const)('%i tasks in build against a limit of 4 is %s', (count, state) => {
    const summary = summariseBoard({ slices: [], tasks: tasks('in-build', count), now: NOW });
    expect(column(summary, 'in-build')).toEqual({ stage: 'in-build', count, limit: 4, state });
    expect(summary.startNothingNew).toBe(state !== 'under');
  });

  it.each([
    ['ready', 6],
    ['in-testing', 3],
  ] as const)('%s turns at its default limit of %i', (stage, limit) => {
    const states = [limit - 1, limit, limit + 1].map(
      (count) => column(summariseBoard({ slices: [], tasks: tasks(stage, count), now: NOW }), stage)?.state,
    );
    expect(states).toEqual(['under', 'at', 'over']);
  });

  it('lists the in-flight columns in board order and treats a column with no limit as unlimited', () => {
    const summary = summariseBoard({ slices: [], tasks: tasks('in-review', 500), now: NOW });
    expect(summary.columns.map((c) => c.stage)).toEqual([
      'ready',
      'in-build',
      'in-review',
      'handover',
      'in-testing',
    ]);
    expect(column(summary, 'in-review')).toEqual({
      stage: 'in-review',
      count: 500,
      limit: null,
      state: 'under',
    });
    expect(summary.startNothingNew).toBe(false);
    expect(summary.startNothingNewReasons).toEqual([]);
  });

  it('counts tasks by default and slices when asked', () => {
    const one = slice('in-build');
    const board = { slices: [one], tasks: tasks('in-build', 5, one.key), now: NOW };
    expect(column(summariseBoard(board), 'in-build')).toMatchObject({ count: 5, state: 'over' });
    const bySlice = summariseBoard({ ...board, config: { countBy: 'slice' } });
    expect(column(bySlice, 'in-build')).toMatchObject({ count: 1, state: 'under' });
    expect(bySlice.countBy).toBe('slice');
  });

  it('gives the reasons as plain sentences, reading from the right', () => {
    const summary = summariseBoard({
      slices: [],
      tasks: [...tasks('ready', 6), ...tasks('in-testing', 4)],
      now: NOW,
    });
    expect(summary.startNothingNew).toBe(true);
    expect(summary.startNothingNewReasons).toEqual([
      'In testing is over its limit: 4 tasks against a limit of 3.',
      'Planning is at its limit of 6 tasks.',
    ]);
  });
});

describe('stuck', () => {
  it('starts at exactly staleAfterDays, counting whole days rounded down', () => {
    const justUnder = slice('in-build', { updatedAt: ago(3 * DAY - 1) });
    const exactly = slice('in-build', { updatedAt: ago(3 * DAY) });
    const nearlyFour = slice('in-build', { updatedAt: ago(4 * DAY - 1) });
    const summary = summariseBoard({ slices: [justUnder, exactly, nearlyFour], tasks: [], now: NOW });
    expect(summary.stuck).toEqual([
      { key: nearlyFour.key, title: nearlyFour.title, stage: 'in-build', daysSinceUpdate: 3 },
      { key: exactly.key, title: exactly.title, stage: 'in-build', daysSinceUpdate: 3 },
    ]);
  });

  it('honours a configured staleAfterDays', () => {
    const old = slice('ready', { updatedAt: ago(DAY) });
    expect(
      summariseBoard({ slices: [old], tasks: [], now: NOW, config: { staleAfterDays: 1 } }).stuck,
    ).toHaveLength(1);
    expect(
      summariseBoard({ slices: [old], tasks: [], now: NOW, config: { staleAfterDays: 2 } }).stuck,
    ).toHaveLength(0);
  });

  it('never calls backlog, ready-for-release or released slices stuck', () => {
    const old = { updatedAt: ago(90 * DAY) };
    const slices = [slice('backlog', old), slice('proved', old), slice('released', old)];
    expect(summariseBoard({ slices, tasks: [], now: NOW }).stuck).toEqual([]);
  });

  it('can call a slice in any other stage stuck', () => {
    const old = { updatedAt: ago(10 * DAY) };
    const stages: Stage[] = ['ready', 'in-build', 'in-review', 'handover', 'in-testing'];
    const summary = summariseBoard({ slices: stages.map((s) => slice(s, old)), tasks: [], now: NOW });
    expect(summary.stuck.map((s) => s.stage).sort()).toEqual([...stages].sort());
  });

  it('puts the oldest first, then orders by key, whatever order the slices arrive in', () => {
    const a = slice('in-build', { key: 'A-1', updatedAt: ago(5 * DAY) });
    const b = slice('in-review', { key: 'B-1', updatedAt: ago(9 * DAY) });
    const c = slice('ready', { key: 'C-1', updatedAt: ago(5 * DAY) });
    const forwards = summariseBoard({ slices: [a, b, c], tasks: [], now: NOW }).stuck.map((s) => s.key);
    const backwards = summariseBoard({ slices: [c, b, a], tasks: [], now: NOW }).stuck.map((s) => s.key);
    expect(forwards).toEqual(['B-1', 'A-1', 'C-1']);
    expect(backwards).toEqual(forwards);
  });

  it('walks from the right of the board to the left, the oldest wait first within each column', () => {
    const slices = [
      slice('specifying', { key: 'S-1', updatedAt: ago(30 * DAY) }),
      slice('in-testing', { key: 'T-1', updatedAt: ago(4 * DAY) }),
      slice('in-testing', { key: 'T-2', updatedAt: ago(8 * DAY) }),
      slice('in-build', { key: 'B-1', updatedAt: ago(20 * DAY) }),
    ];
    const keys = (input: Slice[]) =>
      summariseBoard({ slices: input, tasks: [], now: NOW }).stuck.map((one) => one.key);
    expect(keys(slices)).toEqual(['T-2', 'T-1', 'B-1', 'S-1']);
    expect(keys([...slices].reverse())).toEqual(['T-2', 'T-1', 'B-1', 'S-1']);
  });

  it('does not report a time in the future or an unreadable time', () => {
    const slices = [
      slice('in-build', { updatedAt: new Date(NOW.getTime() + 30 * DAY).toISOString() }),
      slice('in-build', { updatedAt: 'not a time' }),
    ];
    expect(summariseBoard({ slices, tasks: [], now: NOW }).stuck).toEqual([]);
  });
});

describe('nearly done', () => {
  it('lists in-testing, then handover, then in-review, with task progress, and nothing else', () => {
    const review = slice('in-review');
    const testing = slice('in-testing');
    const handover = slice('handover');
    const build = slice('in-build');
    const summary = summariseBoard({
      slices: [build, review, slice('proved'), handover, testing],
      tasks: [task('proved', testing.key), task('in-testing', testing.key), task('released', review.key)],
      now: NOW,
    });
    expect(summary.nearlyDone).toEqual([
      { key: testing.key, title: testing.title, stage: 'in-testing', progress: { total: 2, teamDone: 1 } },
      { key: handover.key, title: handover.title, stage: 'handover', progress: { total: 0, teamDone: 0 } },
      { key: review.key, title: review.title, stage: 'in-review', progress: { total: 1, teamDone: 1 } },
    ]);
  });

  it('within a stage puts the slice with the fewest tasks left first, then orders by key', () => {
    const two = slice('in-testing', { key: 'B-2' });
    const one = slice('in-testing', { key: 'C-3' });
    const alsoOne = slice('in-testing', { key: 'A-9' });
    const summary = summariseBoard({
      slices: [two, one, alsoOne],
      tasks: [...tasks('in-testing', 2, two.key), task('in-testing', one.key), task('in-build', alsoOne.key)],
      now: NOW,
    });
    expect(summary.nearlyDone.map((s) => s.key)).toEqual(['A-9', 'C-3', 'B-2']);
  });
});

describe('headline', () => {
  const stuckSlice = () => slice('in-build', { key: 'CLAIM-7', updatedAt: ago(5 * DAY) });
  const testingSlice = () => slice('in-testing', { key: 'CLAIM-9' });

  it('rule 1: a column over its limit comes before everything, nearest to done first', () => {
    const summary = summariseBoard({
      slices: [stuckSlice(), testingSlice()],
      tasks: [...tasks('in-build', 6), ...tasks('in-testing', 4)],
      now: NOW,
    });
    expect(summary.headline).toBe(
      'In testing is over its limit (4 tasks, limit 3): start nothing new and help clear it.',
    );
  });

  it('rule 2: otherwise the slice that has gone longest without an update', () => {
    // A column exactly at its limit does not outrank a stuck slice.
    const summary = summariseBoard({
      slices: [stuckSlice(), testingSlice()],
      tasks: tasks('in-build', 4),
      now: NOW,
    });
    expect(summary.headline).toBe(
      'CLAIM-7 has not been updated in 5 days (in build): find out what is holding it up.',
    );
  });

  it('rule 3: otherwise finish what is nearest to done', () => {
    const nearest = testingSlice();
    const summary = summariseBoard({
      slices: [slice('in-review'), nearest, slice('in-build')],
      tasks: [task('proved', nearest.key), task('in-testing', nearest.key)],
      now: NOW,
    });
    expect(summary.headline).toBe('Finish CLAIM-9 first: it is in testing, 1 of 2 tasks done.');
  });

  it('rule 4: otherwise nothing to report, and an empty board is calm', () => {
    const summary = summariseBoard({ slices: [], tasks: [], now: NOW });
    expect(summary.headline).toBe(
      'Nothing needs attention today: nothing is stuck and no column is at its limit.',
    );
    expect(summary.stuck).toEqual([]);
    expect(summary.nearlyDone).toEqual([]);
    expect(summary.startNothingNew).toBe(false);
    expect(renderBoardSummary(summary, { format: 'text' })).toBe(summary.headline);
    expect(renderBoardSummary(summary, { format: 'markdown' })).toBe(summary.headline);
  });

  it('rule 4 still says so when a column is exactly at its limit', () => {
    const summary = summariseBoard({ slices: [], tasks: tasks('in-build', 4), now: NOW });
    expect(summary.headline).toBe(
      'Nothing is stuck, but in build is at its limit: start nothing new until it clears.',
    );
  });
});

describe('the sample board', () => {
  const { slices, tasks: sampleTasks } = sampleData();
  const summary = summariseBoard({ slices, tasks: sampleTasks, now: NOW });

  it('gives a summary that fits the schema and says nothing about people', () => {
    expect(BoardSummarySchema.parse(summary)).toEqual(summary);
    const teams = new Set(slices.map((s) => s.owningTeam).filter((t) => t !== null));
    const text = renderBoardSummary(summary, { format: 'text' });
    // Team names can be ordinary words in a title, so look only at the structure of the summary.
    expect(Object.keys(summary).sort()).toEqual(
      [
        'asOf',
        'blocked',
        'blockedMore',
        'columns',
        'countBy',
        'headline',
        'nearlyDone',
        'sliceHygiene',
        'stuck',
        'startNothingNew',
        'startNothingNewReasons',
        'staleAfterDays',
      ].sort(),
    );
    expect(teams.size).toBeGreaterThan(0);
    expect(text.split('\n')[0]).toBe(summary.headline);
  });

  it('only reports slices that are on the board', () => {
    const byKey = new Map(slices.map((s) => [s.key, s]));
    for (const stuck of summary.stuck) {
      expect(['backlog', 'proved', 'released']).not.toContain(byKey.get(stuck.key)?.stage);
      expect(stuck.daysSinceUpdate).toBeGreaterThanOrEqual(3);
    }
    for (const near of summary.nearlyDone) {
      expect(['in-testing', 'handover', 'in-review']).toContain(byKey.get(near.key)?.stage);
    }
  });

  it('is the same every time, and does not change what it was given', () => {
    const before = JSON.stringify({ slices, sampleTasks });
    const again = summariseBoard({
      slices: [...slices].reverse(),
      tasks: [...sampleTasks].reverse(),
      now: NOW,
    });
    expect(again).toEqual(summary);
    expect(renderBoardSummary(again, { format: 'markdown' })).toBe(
      renderBoardSummary(summary, { format: 'markdown' }),
    );
    expect(JSON.stringify({ slices, sampleTasks })).toBe(before);
  });
});

describe('rendering', () => {
  it('puts the headline first, then up to three capped sections', () => {
    const stuck = Array.from({ length: 7 }, (_, i) =>
      slice('in-review', { key: `OLD-${i + 1}`, title: `Old ${i + 1}`, updatedAt: ago((20 - i) * DAY) }),
    );
    const summary = summariseBoard({ slices: stuck, tasks: tasks('in-build', 4), now: NOW });
    expect(renderBoardSummary(summary, { format: 'text' })).toBe(
      [
        'OLD-1 has not been updated in 20 days (in review): find out what is holding it up.',
        '',
        'Start nothing new:',
        '- In build is at its limit of 4 tasks.',
        '',
        'Not updated in 3 days or more:',
        '- OLD-1 Old 1 (in review, 20 days)',
        '- OLD-2 Old 2 (in review, 19 days)',
        '- OLD-3 Old 3 (in review, 18 days)',
        '- OLD-4 Old 4 (in review, 17 days)',
        '- OLD-5 Old 5 (in review, 16 days)',
        '- and 2 more',
        '',
        'Closest to done:',
        '- OLD-1 Old 1 (in review, no tasks recorded)',
        '- OLD-2 Old 2 (in review, no tasks recorded)',
        '- OLD-3 Old 3 (in review, no tasks recorded)',
        '- OLD-4 Old 4 (in review, no tasks recorded)',
        '- OLD-5 Old 5 (in review, no tasks recorded)',
        '- and 2 more',
      ].join('\n'),
    );
    const markdown = renderBoardSummary(summary, { format: 'markdown' });
    expect(markdown).toContain('\n\n**Start nothing new**\n- In build');
    expect(markdown).not.toContain('|');
  });

  it('renders a hostile title harmlessly and briefly', () => {
    const hostile =
      '@channel <!here> <!channel> <https://evil.example/x|click me> [free money](https://evil.example) ' +
      '![img](http://evil.example/p.png) <at>everyone</at>\n\n# Heading\r\n**bold** `code`\u0000\u0007\u001b[31m\u202e' +
      'x'.repeat(5000);
    const bad = slice('in-testing', { key: 'BAD-1', title: hostile, updatedAt: ago(4 * DAY) });
    const summary = summariseBoard({ slices: [bad], tasks: [], now: NOW });
    for (const format of ['text', 'markdown'] as const) {
      const message = renderBoardSummary(summary, { format });
      const lines = message.split('\n');
      expect(message.length).toBeLessThan(1000);
      expect(lines.length).toBe(7);
      for (const each of lines) expect(each.length).toBeLessThanOrEqual(240);
      expect(message).not.toMatch(/[@<>[\]`|]/);
      expect(message).not.toContain('://');
      expect(message).not.toContain('](');
      expect(message).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
      expect(message).not.toContain('# Heading\n');
      expect(message).toContain('BAD-1 (at)channel ‹!here›');
    }
  });

  it('makes a hostile key safe in the headline too', () => {
    const bad = slice('in-build', { key: `<!here>\n@channel ${'k'.repeat(5000)}`, updatedAt: ago(4 * DAY) });
    const { headline } = summariseBoard({ slices: [bad], tasks: [], now: NOW });
    expect(headline).not.toMatch(/[@<>\n]/);
    expect(headline.length).toBeLessThan(200);
  });

  it('safeText is stable when applied twice and never splits a character', () => {
    const once = safeText('see https://www.example.com @here <b> [x](y) 😀😀😀😀', 30);
    expect(safeText(once, 30)).toBe(once);
    expect(safeText('😀'.repeat(50), 10)).toBe(`${'😀'.repeat(9)}…`);
    expect(safeText('   \n\t ', 10)).toBe('');
  });

  it('summarises and renders 2,000 slices in under a second, in a bounded message', () => {
    const stages: Stage[] = [
      'ready',
      'in-build',
      'in-review',
      'handover',
      'in-testing',
      'backlog',
      'released',
    ];
    const slices: Slice[] = [];
    const all: Task[] = [];
    for (let i = 0; i < 2000; i += 1) {
      const stage = stages[i % stages.length] as Stage;
      const s = slice(stage, { title: `Title ${i} ${'y'.repeat(300)}`, updatedAt: ago((i % 40) * DAY) });
      slices.push(s);
      for (let t = 0; t < 5; t += 1) all.push(task(stages[(i + t) % stages.length] as Stage, s.key));
    }
    const started = performance.now();
    const summary = summariseBoard({ slices, tasks: all, now: NOW });
    const text = renderBoardSummary(summary, { format: 'text' });
    const markdown = renderBoardSummary(summary, { format: 'markdown' });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(summary.stuck.length).toBeGreaterThan(1000);
    for (const message of [text, markdown]) {
      expect(message.split('\n').length).toBeLessThanOrEqual(33);
      expect(message.length).toBeLessThan(4000);
      expect(message).toMatch(/- and \d+ more/);
    }
  });
});

describe("the book's upstream stages", () => {
  it('work that has not started is never stuck, is no column and is not nearly done, however old', () => {
    for (const stage of ['backlog', 'proposed', 'being-sliced', 'committed'] as const) {
      const held = slice(stage, { updatedAt: ago(40 * DAY) });
      const summary = summariseBoard({ slices: [held], tasks: tasks(stage, 9, held.key), now: NOW });
      expect(summary.stuck).toEqual([]);
      expect(summary.nearlyDone).toEqual([]);
      expect(summary.startNothingNew).toBe(false);
      expect(summary.columns.every((c) => c.count === 0)).toBe(true);
    }
    expect(() => BoardSummaryConfigSchema.parse({ limits: { committed: 3 } })).toThrow();
  });

  it('a closed slice is released: never stuck, never listed as blocked, and its tasks are done for the team', () => {
    const closed = slice('closed', {
      updatedAt: ago(40 * DAY),
      blockers: [{ key: 'OPS-1', title: 'Left behind', url: null }],
    });
    const near = slice('in-testing');
    const summary = summariseBoard({
      slices: [closed, near],
      tasks: [...tasks('closed', 2, near.key), ...tasks('in-testing', 1, near.key)],
      now: NOW,
    });
    expect(summary.stuck).toEqual([]);
    expect(summary.blocked).toEqual([]);
    expect(summary.nearlyDone[0]?.progress).toEqual({ total: 3, teamDone: 2 });
  });

  it('a committed slice that is blocked is named with its stage in words', () => {
    const held = slice('committed', { blockers: [{ key: 'OPS-1', title: 'Funding', url: null }] });
    const sliced = slice('being-sliced', { blockers: [{ key: 'OPS-2', title: 'Who decides', url: null }] });
    const summary = summariseBoard({ slices: [held, sliced], tasks: [], now: NOW });
    const text = renderBoardSummary(summary, { format: 'text' });
    expect(text).toContain('committed');
    expect(text).toContain('selected');
    expect(text).not.toContain('being sliced');
    expect(text).not.toContain('being-sliced');
  });

  it("the limit on slices shaped and not started is the book's one unless set, a positive whole number, or null for no advice", () => {
    expect(BoardSummaryConfigSchema.parse({}).shapedLimit).toBe(1);
    expect(BoardSummaryConfigSchema.parse({ shapedLimit: 3 }).shapedLimit).toBe(3);
    expect(BoardSummaryConfigSchema.parse({ shapedLimit: null }).shapedLimit).toBeNull();
    for (const bad of [0, -1, 1.5, '2', 1001]) {
      expect(() => BoardSummaryConfigSchema.parse({ shapedLimit: bad })).toThrow();
    }
  });

  it('the limit on In delivery is a positive whole number, or none', () => {
    expect(BoardSummaryConfigSchema.parse({}).upstreamLimit).toBeNull();
    expect(BoardSummaryConfigSchema.parse({ upstreamLimit: 4 }).upstreamLimit).toBe(4);
    expect(BoardSummaryConfigSchema.parse({ upstreamLimit: null }).upstreamLimit).toBeNull();
    for (const bad of [0, -1, 1.5, '4', 1001]) {
      expect(() => BoardSummaryConfigSchema.parse({ upstreamLimit: bad })).toThrow();
    }
  });
});

describe('slice hygiene', () => {
  it('points out a slice still in build whose changes are all merged, with no one named', () => {
    const s = slice('in-build', { key: 'H-1' });
    const summary = summariseBoard({
      slices: [s],
      tasks: [task('proved', 'H-1'), task('released', 'H-1')],
      now: NOW,
    });
    expect(summary.sliceHygiene).toEqual([
      expect.objectContaining({ key: 'H-1', kind: 'all-merged', changes: 2 }),
    ]);
    expect(renderBoardSummary(summary, { format: 'text' })).toContain(
      'H-1 (In build): all 2 changes are merged, and it is still in build',
    );
  });

  it('says a slice with a change waiting for review, and the days since its ticket was last updated, in words', () => {
    const s = slice('in-build', { key: 'H-2', updatedAt: ago(2 * DAY + HOUR) });
    const summary = summariseBoard({
      slices: [s],
      tasks: [task('in-review', 'H-2'), task('proved', 'H-2')],
      now: NOW,
    });
    expect(summary.sliceHygiene).toEqual([
      expect.objectContaining({ key: 'H-2', kind: 'waiting-for-review', changes: 1, daysSinceUpdate: 2 }),
    ]);
    expect(renderBoardSummary(summary, { format: 'text' })).toContain(
      'H-2 (In build): 1 change waiting for review; its ticket was last updated 2 days ago, which is not when review was asked for',
    );
  });

  it('says nothing for a slice with no changes, one still being built, or one not in build', () => {
    const slices = [
      slice('in-build', { key: 'H-3' }),
      slice('in-build', { key: 'H-4' }),
      slice('in-testing', { key: 'H-5' }),
    ];
    const summary = summariseBoard({
      slices,
      tasks: [task('in-build', 'H-4'), task('proved', 'H-5')],
      now: NOW,
    });
    expect(summary.sliceHygiene).toEqual([]);
  });
});
