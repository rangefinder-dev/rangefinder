import { sampleData } from '@rangefinder-dev/adapter-memory';
import { countAgainstLimits, type Defect, type Slice, type Stage, type Task } from '@rangefinder-dev/core';
import { describe, expect, it } from 'vitest';
import { BoardSummarySchema, renderBoardSummary, summariseBoard as summariseBoardOf } from './index.js';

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

const NOW = new Date('2026-11-23T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number): string => new Date(NOW.getTime() - days * DAY).toISOString();

const defect = (key: string, stage: Stage, over: Partial<Defect> = {}): Defect => ({
  key,
  title: `Defect ${key}`,
  stage,
  url: `https://tracker.example/browse/${key}`,
  priority: 'Medium',
  urgent: false,
  owningTeam: 'claims',
  updatedAt: ago(0.1),
  blockers: [],
  featureKey: null,
  ...over,
});
const slice = (key: string, stage: Stage, over: Partial<Slice> = {}): Slice => ({
  key,
  title: `Slice ${key}`,
  featureKey: null,
  stage,
  intent: '',
  intentBlocks: [],
  examples: [],
  owningTeam: 'claims',
  updatedAt: ago(0.1),
  blockers: [],
  url: null,
  ...over,
});
const task = (key: string, stage: Stage): Task => ({
  key,
  sliceKey: 'S-1',
  title: `Task ${key}`,
  stage,
  repo: null,
  blockers: [],
  url: null,
});
const blocker = { key: 'OPS-1', title: 'Test data', url: null };
const column = (summary: ReturnType<typeof summariseBoard>, stage: string) =>
  summary.columns.find((c) => c.stage === stage);

describe('a board with no defects', () => {
  it('is summarised exactly as it was before defects were read, whether none are given or an empty list is', () => {
    const { slices, tasks } = sampleData(NOW);
    const before = summariseBoard({ slices, tasks, now: NOW });
    const none = summariseBoard({ slices, tasks, now: NOW, defects: { listed: [], team: null } });
    const forTeam = summariseBoard({
      slices,
      tasks,
      now: NOW,
      defects: { listed: [], byStage: [], team: 'claims', teamsKnown: false },
    });
    expect(none).toEqual(before);
    expect(forTeam).toEqual(before);
    expect(JSON.stringify(none)).toBe(JSON.stringify(before));
    // Nothing about defects is in it at all: no key a reader from before would not know.
    expect(JSON.stringify(before)).not.toMatch(/defect/i);
    expect(renderBoardSummary(none, { format: 'text' })).toBe(renderBoardSummary(before, { format: 'text' }));
  });
});

describe('defects in the columns', () => {
  const slices = [slice('S-1', 'in-build')];
  const tasks = [task('T-1', 'in-build'), task('T-2', 'in-build'), task('T-3', 'ready')];
  const listed = [
    defect('D-1', 'in-build'),
    defect('D-2', 'in-build', { owningTeam: null }),
    defect('D-3', 'in-testing'),
    defect('D-4', 'backlog', { urgent: true }),
  ];

  it('counts each defect once at its stage, exactly as the shared rule counts them, and says how many are defects', () => {
    for (const countBy of ['task', 'slice'] as const) {
      for (const team of [null, 'claims']) {
        const summary = summariseBoard({
          slices,
          tasks,
          now: NOW,
          config: { countBy },
          defects: { listed, team },
        });
        const byStage = [
          { stage: 'backlog' as const, count: 1, urgent: 1, noTeam: 0 },
          { stage: 'in-build' as const, count: 2, urgent: 0, noTeam: 1 },
          { stage: 'in-testing' as const, count: 1, urgent: 0, noTeam: 0 },
        ];
        const shared = countAgainstLimits({
          countBy,
          tasks,
          slices,
          defects: { byStage, team, teamsKnown: true },
        });
        for (const col of summary.columns) {
          const expected = shared(col.stage);
          expect(col.count).toBe(expected.count);
          expect(col.defects ?? 0).toBe(expected.defects);
          expect(col.defectsNotCounted ?? 0).toBe(expected.defectsNotCounted);
        }
      }
    }
    const all = summariseBoard({ slices, tasks, now: NOW, defects: { listed, team: null } });
    expect(column(all, 'in-build')).toMatchObject({ count: 4, defects: 2, state: 'at' });
    const mine = summariseBoard({ slices, tasks, now: NOW, defects: { listed, team: 'claims' } });
    expect(column(mine, 'in-build')).toMatchObject({ count: 3, defects: 1, defectsNotCounted: 1 });
    BoardSummarySchema.parse(mine);
  });

  it('counts defects the list does not name, when it is told how many there are', () => {
    const summary = summariseBoard({
      slices,
      tasks,
      now: NOW,
      defects: {
        listed,
        byStage: [{ stage: 'in-build', count: 7, urgent: 0, noTeam: 0 }],
        team: null,
      },
    });
    expect(column(summary, 'in-build')).toMatchObject({ count: 9, defects: 7, state: 'over' });
  });

  it('says to start nothing new when the defects fill a column, in words that are true of what was counted', () => {
    const summary = summariseBoard({ slices, tasks, now: NOW, defects: { listed, team: null } });
    expect(summary.startNothingNew).toBe(true);
    expect(summary.startNothingNewReasons).toEqual(['In build is at its limit of 4 tasks and defects.']);
    const without = summariseBoard({ slices, tasks, now: NOW });
    expect(without.startNothingNew).toBe(false);

    const over = summariseBoard({
      slices,
      tasks,
      now: NOW,
      defects: { listed: [...listed, defect('D-5', 'in-build')], team: null },
    });
    expect(over.startNothingNewReasons).toEqual([
      'In build is over its limit: 5 tasks and defects against a limit of 4.',
    ]);
    expect(over.headline).toBe(
      'In build is over its limit (5 tasks and defects, limit 4): start nothing new and help clear it.',
    );
  });
});

describe('defects in the lists', () => {
  it('lists a blocked defect with the blocked slices, urgent defects first, and says it is a defect', () => {
    const summary = summariseBoard({
      slices: [slice('S-1', 'in-testing', { blockers: [blocker] })],
      tasks: [],
      now: NOW,
      defects: {
        listed: [
          defect('D-1', 'in-testing', { blockers: [blocker] }),
          defect('D-2', 'ready', {
            urgent: true,
            blockers: [blocker, { key: null, title: 'Flagged', url: null }],
          }),
          defect('D-3', 'in-build'),
        ],
        team: null,
      },
    });
    expect(summary.blocked.map((b) => [b.key, b.defect])).toEqual([
      ['D-2', { urgent: true, url: 'https://tracker.example/browse/D-2' }],
      ['D-1', { urgent: false, url: 'https://tracker.example/browse/D-1' }],
      ['S-1', undefined],
    ]);
    expect(summary.blocked[0]?.blockers).toEqual([
      { on: 'D-2', key: 'OPS-1', title: 'Test data' },
      { on: 'D-2', key: null, title: 'Flagged' },
    ]);
    expect(summary.headline).toBe(
      'Urgent defect D-2 (planning) is blocked by OPS-1 and 1 more: clear what is in its way before starting anything new.',
    );
    BoardSummarySchema.parse(summary);
    const text = renderBoardSummary(summary, { format: 'text' });
    expect(text).toContain('- Urgent defect D-2 Defect D-2 (planning): blocked by OPS-1 Test data; Flagged');
    expect(text).toContain('- Defect D-1 Defect D-1 (in testing): blocked by OPS-1 Test data');
    expect(text).toContain('- S-1 Slice S-1 (in testing): blocked by OPS-1 Test data');
  });

  it('lists a stale defect by the rule for a slice, urgent defects first, and never one in backlog or done for the team', () => {
    const summary = summariseBoard({
      slices: [slice('S-1', 'in-build', { updatedAt: ago(30) })],
      tasks: [],
      now: NOW,
      defects: {
        listed: [
          defect('D-1', 'in-build', { updatedAt: ago(10) }),
          defect('D-2', 'in-review', { urgent: true, updatedAt: ago(4) }),
          defect('D-3', 'backlog', { urgent: true, updatedAt: ago(90) }),
          defect('D-4', 'proved', { updatedAt: ago(90) }),
          defect('D-5', 'in-build', { updatedAt: ago(2) }),
          defect('D-6', 'in-build', { updatedAt: null }),
        ],
        team: null,
      },
    });
    expect(summary.stuck.map((s) => [s.key, s.daysSinceUpdate, s.defect?.urgent])).toEqual([
      ['D-2', 4, true],
      ['S-1', 30, undefined],
      ['D-1', 10, false],
    ]);
    expect(summary.headline).toBe(
      'Urgent defect D-2 has not been updated in 4 days (in review): find out what is holding it up.',
    );
    expect(renderBoardSummary(summary, { format: 'text' })).toContain(
      '- Urgent defect D-2 Defect D-2 (in review, 4 days)',
    );
  });

  it('names a stale urgent defect before a blocked slice, and a full column before either', () => {
    const input = {
      slices: [slice('S-1', 'in-testing', { blockers: [blocker] })],
      tasks: [],
      now: NOW,
      defects: { listed: [defect('D-2', 'in-review', { urgent: true, updatedAt: ago(4) })], team: null },
    };
    expect(summariseBoard(input).headline).toMatch(/^Urgent defect D-2 has not been updated/);
    const full = summariseBoard({ ...input, config: { countBy: 'slice', limits: { 'in-testing': 1 } } });
    // At a limit, not over it: the defect is still the first thing to do.
    expect(full.headline).toMatch(/^Urgent defect D-2 has not been updated/);
    const over = summariseBoard({
      ...input,
      slices: [...input.slices, slice('S-2', 'in-testing')],
      config: { countBy: 'slice', limits: { 'in-testing': 1 } },
    });
    expect(over.headline).toMatch(/^In testing is over its limit/);
  });

  it('never puts a defect among the slices nearly done: it has no tasks to finish', () => {
    const summary = summariseBoard({
      slices: [],
      tasks: [],
      now: NOW,
      defects: { listed: [defect('D-1', 'in-testing')], team: null },
    });
    expect(summary.nearlyDone).toEqual([]);
  });
});
