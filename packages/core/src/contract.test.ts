import { describe, expect, it } from 'vitest';
import { BoardCardSchema, BoardTaskSchema, MAX_CARD_TASKS } from './contract.js';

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
