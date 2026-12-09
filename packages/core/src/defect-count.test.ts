import { describe, expect, it } from 'vitest';
import {
  BoardColumnSchema,
  BoardColumnsResponseSchema,
  ReleaseDefectSchema,
  ReleaseResponseSchema,
  TrackerProblemSchema,
} from './contract.js';
import {
  countAgainstLimits,
  defectOnReleaseBoard,
  defectOnTeamBoard,
  defectProblemBoard,
  tallyDefects,
} from './defect-count.js';
import type { Stage } from './stage.js';

const defect = (stage: Stage, urgent = false, owningTeam: string | null = 'claims') => ({
  stage,
  urgent,
  owningTeam,
});

describe('which defects a board holds', () => {
  it('is every stage up to ready for release, backlog included, and nothing past it', () => {
    expect(defectOnTeamBoard('backlog')).toBe(true);
    expect(defectOnTeamBoard('proved')).toBe(true);
    expect(defectOnTeamBoard('deployed')).toBe(false);
    expect(defectOnTeamBoard('released')).toBe(false);
    expect(defectOnTeamBoard('closed')).toBe(false);
    // A defect at one of the stages before ready is in the board's Backlog column.
    expect(defectOnTeamBoard('proposed')).toBe(true);
    expect(defectOnTeamBoard('committed')).toBe(true);
  });

  it('puts a defect on the Release board at ready for release and in release testing, and nowhere else', () => {
    expect(defectOnReleaseBoard('in-testing')).toBe(false);
    // Ready for release is on both boards, as a slice there is.
    expect(defectOnReleaseBoard('proved')).toBe(true);
    expect(defectOnReleaseBoard('deployed')).toBe(true);
    // There is no Released column for defects.
    expect(defectOnReleaseBoard('released')).toBe(false);
    expect(defectOnReleaseBoard('closed')).toBe(false);
  });

  it('tallies them by stage, with how many are urgent and how many have no team, and counts those past the board apart', () => {
    const tally = tallyDefects([
      defect('backlog', true),
      defect('in-build'),
      defect('in-build', true, null),
      defect('deployed'),
      defect('deployed', true),
      // Released work is on no board and with nobody: it is not counted anywhere. Closed is released.
      defect('released'),
      defect('closed'),
    ]);
    expect(tally).toEqual({
      byStage: [
        { stage: 'backlog', count: 1, urgent: 1, noTeam: 0 },
        { stage: 'in-build', count: 2, urgent: 1, noTeam: 1 },
      ],
      pastBoard: 2,
      // Of those past the board, how many are to be fixed first: the Release board says so.
      pastBoardUrgent: 1,
    });
  });

  it('says which board a problem with the defects concerns, so that no board shows another board’s cut', () => {
    const cut = (value?: 'listed' | 'release-listed' | 'scanned' | 'partial') =>
      TrackerProblemSchema.parse({
        code: 'too_many_defects',
        message: 'm',
        ...(value ? { cut: value } : {}),
      });
    expect(defectProblemBoard(cut('listed'))).toBe('team');
    expect(defectProblemBoard(cut('release-listed'))).toBe('release');
    // A list that was not read to its end is short on every board.
    expect(defectProblemBoard(cut('scanned'))).toBe('both');
    expect(defectProblemBoard(cut('partial'))).toBe('both');
    expect(defectProblemBoard(cut())).toBe('both');
    expect(defectProblemBoard({ code: 'defects_unavailable' })).toBe('both');
    expect(defectProblemBoard({ code: 'unmapped_status' })).toBe('both');
  });

  it('carries on a column how many of its defects are urgent: none from a server that does not say', () => {
    const column = BoardColumnSchema.parse({ stage: 'in-build', count: 1, limit: null, state: 'under' });
    expect(column.defectsUrgent).toBe(0);
  });
});

describe('what counts against a limit', () => {
  const tasks = [{ stage: 'in-build' as const }, { stage: 'in-build' as const }, { stage: 'ready' as const }];
  const slices = [{ stage: 'in-build' as const }];
  const byStage = [{ stage: 'in-build' as const, count: 3, urgent: 1, noTeam: 2 }];

  it('is the tasks or the slices by their own stage, when there are no defects', () => {
    const byTask = countAgainstLimits({ countBy: 'task', tasks, slices });
    expect(byTask('in-build')).toEqual({ count: 2, defects: 0, defectsNotCounted: 0 });
    expect(byTask('ready')).toEqual({ count: 1, defects: 0, defectsNotCounted: 0 });
    expect(countAgainstLimits({ countBy: 'slice', tasks, slices })('in-build').count).toBe(1);
  });

  it('adds every defect once at its stage when all teams are shown', () => {
    const count = countAgainstLimits({
      countBy: 'task',
      tasks,
      slices,
      defects: { byStage, team: null, teamsKnown: true },
    });
    expect(count('in-build')).toEqual({ count: 5, defects: 3, defectsNotCounted: 0 });
    expect(count('ready')).toEqual({ count: 1, defects: 0, defectsNotCounted: 0 });
  });

  it('leaves the defects with no team out of one team’s count, and says how many', () => {
    const count = countAgainstLimits({
      countBy: 'slice',
      tasks,
      slices,
      defects: { byStage, team: 'claims', teamsKnown: true },
    });
    expect(count('in-build')).toEqual({ count: 2, defects: 1, defectsNotCounted: 2 });
  });

  it('counts them all where the tracker knows no teams: none of them is unrouted', () => {
    const count = countAgainstLimits({
      countBy: 'slice',
      tasks,
      slices,
      defects: { byStage, team: 'claims', teamsKnown: false },
    });
    expect(count('in-build')).toEqual({ count: 4, defects: 3, defectsNotCounted: 0 });
  });
});

describe('what counts against a limit on the slice board', () => {
  it('puts a slice and a defect in the column of their stage, and a defect to do in Specifying', () => {
    const count = countAgainstLimits({
      countBy: 'slice',
      tasks: [],
      slices: [{ stage: 'specifying' }, { stage: 'ready' }, { stage: 'in-review' }, { stage: 'proved' }],
      defects: {
        byStage: [
          { stage: 'specifying', count: 2, urgent: 0, noTeam: 0 },
          { stage: 'in-review', count: 1, urgent: 0, noTeam: 0 },
          { stage: 'proved', count: 1, urgent: 0, noTeam: 0 },
        ],
        team: null,
        teamsKnown: true,
      },
    });
    expect(count('specifying').count).toBe(3);
    expect(count('ready').count).toBe(1);
    expect(count('planning').count).toBe(0);
    expect(count('in-build')).toEqual({ count: 2, defects: 1, defectsNotCounted: 0 });
    expect(count('proved').count).toBe(2);
  });
});

describe('the board answer', () => {
  it('reads an answer from before these fields: no defects uncounted or past the board, and teams known', () => {
    const column = BoardColumnSchema.parse({ stage: 'ready', count: 2, limit: 2, state: 'at' });
    expect(column.defectsNotCounted).toBe(0);
    const board = BoardColumnsResponseSchema.parse({
      asOf: '2026-11-23T00:00:00.000Z',
      countBy: 'task',
      staleAfterDays: 3,
      columns: [],
      cards: [],
      problems: [],
    });
    expect(board.defectsPastBoard).toBe(0);
    expect(board.teamsKnown).toBe(true);
  });

  it('lets a cut list of defects say what cut it', () => {
    for (const cut of ['listed', 'release-listed', 'scanned', 'partial']) {
      expect(TrackerProblemSchema.parse({ code: 'too_many_defects', message: 'x', cut }).cut).toBe(cut);
    }
    expect(
      TrackerProblemSchema.safeParse({ code: 'too_many_defects', message: 'x', cut: 'other' }).success,
    ).toBe(false);
  });

  it('reads a release answer from before it carried defects: none, none uncounted, and teams known', () => {
    const release = ReleaseResponseSchema.parse({
      slices: [],
      released: { withinDays: 14, notListed: 0 },
      comingNext: { inTesting: 0 },
      plans: { read: false, notRead: 0 },
      problems: [],
    });
    expect(release.defects).toEqual([]);
    expect(release.defectCounts).toEqual({
      proved: { count: 0, urgent: 0 },
      deployed: { count: 0, urgent: 0 },
    });
    expect(release.teamsKnown).toBe(true);
  });

  it('holds a defect on the Release board at its two stages only', () => {
    const card = {
      key: 'CLAIM-72',
      title: 'Broken',
      stage: 'deployed',
      url: null,
      priority: 'High',
      urgent: true,
      owningTeam: null,
      featureKey: null,
      blockers: [],
      blockerCount: 0,
      updatedAt: '2026-11-22T00:00:00.000Z',
    };
    expect(ReleaseDefectSchema.parse(card)).toEqual(card);
    expect(ReleaseDefectSchema.safeParse({ ...card, stage: 'released' }).success).toBe(false);
    expect(ReleaseDefectSchema.safeParse({ ...card, stage: 'in-build' }).success).toBe(false);
  });
});
