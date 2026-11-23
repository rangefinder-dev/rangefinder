import { describe, expect, it } from 'vitest';
import {
  BoardCardSchema,
  BoardColumnSchema,
  BoardColumnsResponseSchema,
  BoardDefectSchema,
  BoardTaskSchema,
  MAX_BOARD_DEFECTS,
  MAX_CARD_TASKS,
  TrackerProblemSchema,
} from './contract.js';
import { DefectSchema } from './defect.js';

const task = (key: string) => ({
  key,
  title: `Task ${key}`,
  stage: 'in-build',
  repo: null,
  url: null,
  blockers: [],
  blockerCount: 0,
});
const card = (over: Record<string, unknown> = {}) => ({
  key: 'CLAIM-1',
  title: 'Claim with a photo',
  stage: 'in-build',
  url: null,
  featureKey: null,
  feature: null,
  progress: { total: 1, teamDone: 0 },
  blockers: [],
  blockerCount: 0,
  staleDays: null,
  tasks: [task('CLAIM-11')],
  tasksMore: 0,
  ...over,
});

describe('a task on a board card', () => {
  it('carries its key, title, stage, repo, address and what blocks it', () => {
    const parsed = BoardTaskSchema.parse({
      ...task('CLAIM-11'),
      repo: 'insurer/ios-app',
      url: 'https://tracker.example/browse/CLAIM-11',
      blockers: [{ on: 'CLAIM-11', key: 'PLAT-88', title: 'Signing certificate' }],
      blockerCount: 1,
    });
    expect(parsed.repo).toBe('insurer/ios-app');
    expect(parsed.blockers).toHaveLength(1);
  });

  it('refuses an address that is not a web link, and more listed blockers than a card shows', () => {
    expect(BoardTaskSchema.safeParse({ ...task('T-1'), url: 'javascript:alert(1)' }).success).toBe(false);
    const blockers = Array.from({ length: 6 }, (_, i) => ({ on: 'T-1', key: `B-${i}`, title: 'x' }));
    expect(BoardTaskSchema.safeParse({ ...task('T-1'), blockers, blockerCount: 6 }).success).toBe(false);
  });
});

describe('a board card', () => {
  it('holds its tasks and a count of those not listed', () => {
    const parsed = BoardCardSchema.parse(card({ tasksMore: 3 }));
    expect(parsed.tasks.map((t) => t.key)).toEqual(['CLAIM-11']);
    expect(parsed.tasksMore).toBe(3);
  });

  it('is bounded: more tasks than the limit is refused', () => {
    const tasks = Array.from({ length: MAX_CARD_TASKS + 1 }, (_, i) => task(`T-${i}`));
    expect(MAX_CARD_TASKS).toBe(50);
    expect(BoardCardSchema.safeParse(card({ tasks })).success).toBe(false);
  });

  it('is refused without its tasks, so an older server is noticed and not read as "no tasks"', () => {
    const { tasks: _tasks, tasksMore: _more, ...old } = card();
    expect(BoardCardSchema.safeParse(old).success).toBe(false);
  });
});

const defect = (over: Record<string, unknown> = {}) => ({
  key: 'CLAIM-70',
  title: 'Photo upload fails on a slow connection',
  stage: 'in-build',
  url: null,
  priority: 'Highest',
  urgent: true,
  owningTeam: 'claims',
  featureKey: null,
  blockers: [],
  blockerCount: 0,
  staleDays: null,
  ...over,
});
const board = (over: Record<string, unknown> = {}) => ({
  asOf: '2026-11-23T00:00:00.000Z',
  countBy: 'task',
  staleAfterDays: 3,
  columns: [{ stage: 'in-build', count: 1, limit: null, state: 'under' }],
  cards: [],
  problems: [],
  ...over,
});

describe('a defect', () => {
  it('carries its priority, whether it is urgent, its team and its feature; blockers default to none', () => {
    const parsed = DefectSchema.parse({
      key: 'CLAIM-70',
      title: 'Broken',
      stage: 'ready',
      priority: null,
      urgent: false,
      owningTeam: null,
      updatedAt: null,
      featureKey: 'CLAIM',
    });
    expect(parsed).toMatchObject({ url: null, blockers: [], owningTeam: null, featureKey: 'CLAIM' });
  });

  it('on the board is bounded, and refuses an address that is not a web link', () => {
    expect(BoardDefectSchema.parse(defect()).urgent).toBe(true);
    expect(BoardDefectSchema.safeParse(defect({ url: 'javascript:alert(1)' })).success).toBe(false);
    expect(BoardDefectSchema.safeParse(defect({ priority: 'x'.repeat(101) })).success).toBe(false);
    const blockers = Array.from({ length: 6 }, (_, i) => ({ on: 'CLAIM-70', key: `B-${i}`, title: 'x' }));
    expect(BoardDefectSchema.safeParse(defect({ blockers, blockerCount: 6 })).success).toBe(false);
  });

  it('is listed on the board answer, which reads an older server as having none', () => {
    const old = BoardColumnsResponseSchema.parse(board());
    expect(old.defects).toEqual([]);
    expect(old.columns[0]?.defects).toBe(0);
    expect(
      BoardColumnSchema.parse({ stage: 'ready', count: 2, defects: 1, limit: 2, state: 'at' }).defects,
    ).toBe(1);
    const many = Array.from({ length: MAX_BOARD_DEFECTS + 1 }, (_, i) => defect({ key: `CLAIM-${i + 1}` }));
    expect(BoardColumnsResponseSchema.safeParse(board({ defects: many })).success).toBe(false);
    expect(BoardColumnsResponseSchema.parse(board({ defects: many.slice(1) })).defects).toHaveLength(200);
  });

  it('has problems of its own: an unmapped status of defects, a cut list, and a list that could not be read', () => {
    for (const problem of [
      { code: 'unmapped_status', message: 'x', status: 'Triage', count: 2, of: 'defect' },
      { code: 'too_many_defects', message: 'x' },
      { code: 'defects_unavailable', message: 'x' },
    ]) {
      expect(TrackerProblemSchema.safeParse(problem).success).toBe(true);
    }
  });
});
