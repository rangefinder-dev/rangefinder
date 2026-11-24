import { compareRank } from '@rangefinder-dev/core';
import { MoveRefusedError, type PersonCredential } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { InMemoryTracker } from './memory-tracker.js';
import { InMemoryTrackerMoves } from './memory-tracker-moves.js';
import { sampleData } from './sample-data.js';

const nobody: PersonCredential = { authorization: async () => 'Basic c2FtcGxl' };

function make() {
  const tracker = new InMemoryTracker(sampleData(new Date('2026-11-23T00:00:00.000Z')));
  return { tracker, moves: new InMemoryTrackerMoves(tracker) };
}
async function code(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof MoveRefusedError) return error.code;
    throw error;
  }
  return 'not refused';
}

test('a slice, a task and a defect of the sample data are moved, and the tracker then reads them so', async () => {
  const { tracker, moves } = make();
  expect(await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, nobody)).toMatchObject({
    now: { key: 'CLAIM-2', stage: 'in-build' },
    written: 'The sample data now has it at in-build.',
  });
  expect((await tracker.getSlice('CLAIM-2'))?.stage).toBe('in-build');
  await moves.moveToStage('CLAIM-14', { stage: 'in-review' }, nobody);
  expect((await tracker.listTasks('CLAIM-1')).tasks.find((t) => t.key === 'CLAIM-14')?.stage).toBe(
    'in-review',
  );
  await moves.moveToStage('CLAIM-71', { stage: 'in-build' }, nobody);
  expect((await tracker.listDefects({})).defects.find((d) => d.key === 'CLAIM-71')?.stage).toBe('in-build');
});

test('only between two columns of one board, and only what is there', async () => {
  const { tracker, moves } = make();
  expect(await code(moves.moveToStage('CLAIM-1', { stage: 'released' }, nobody))).toBe('stage_not_on_board');
  expect(await code(moves.moveToStage('CLAIM-1', { stage: 'in-build' }, nobody))).toBe('stage_not_on_board');
  expect(await code(moves.moveToStage('NOPE-1', { stage: 'ready' }, nobody))).toBe('issue_not_found');
  expect((await tracker.getSlice('CLAIM-1'))?.stage).toBe('in-build');
});

test('a slice is put before or after another in the order of rank', async () => {
  const { tracker, moves } = make();
  const order = async () =>
    (await tracker.listSlices({})).slices
      .sort((a, b) => compareRank(a.rank, b.rank))
      .map((slice) => slice.key);
  const before = await order();
  const last = before.at(-1) as string;
  const first = before[0] as string;
  await moves.rank(last, { before: first }, nobody);
  expect((await order())[0]).toBe(last);
  expect((await order())[1]).toBe(first);
  await moves.rank(last, { after: first }, nobody);
  expect((await order()).slice(0, 2)).toEqual([first, last]);
  expect(await code(moves.rank(first, { before: first }, nobody))).toBe('bad_issue_key');
  expect(await code(moves.rank('CLAIM-14', { before: first }, nobody))).toBe('issue_not_found');
});

test("a defect's priority is one of a fixed few, and says whether it is urgent", async () => {
  const { tracker, moves } = make();
  expect(await moves.priorities('CLAIM-71', nobody)).toEqual({
    current: 'Medium',
    allowed: ['Highest', 'High', 'Medium', 'Low'],
  });
  expect(await moves.setPriority('CLAIM-71', 'Highest', nobody)).toMatchObject({
    now: { priority: 'Highest' },
  });
  expect((await tracker.listDefects({})).defects.find((d) => d.key === 'CLAIM-71')).toMatchObject({
    priority: 'Highest',
    urgent: true,
  });
  expect(await code(moves.setPriority('CLAIM-71', 'Blocker', nobody))).toBe('priority_not_allowed');
  expect(await code(moves.setPriority('CLAIM-2', 'High', nobody))).toBe('not_a_defect');
});

test('the one who acts is the sample data itself', async () => {
  const { moves } = make();
  expect(await moves.whoAmI(nobody)).toEqual({
    accountId: 'sample',
    displayName: 'the sample data',
    email: null,
  });
});

test('a task and a defect move only where a board shows them, and only a slice is ranked', async () => {
  const { moves } = make();
  expect(await code(moves.moveToStage('CLAIM-11', { stage: 'in-release-testing' }, nobody))).toBe(
    'stage_not_on_board',
  );
  expect(await code(moves.moveToStage('CLAIM-72', { stage: 'released' }, nobody))).toBe('stage_not_on_board');
  expect((await moves.moveToStage('CLAIM-72', { stage: 'ready-for-release' }, nobody)).now?.stage).toBe(
    'ready-for-release',
  );
  expect(await code(moves.rank('CLAIM-2', { before: 'CLAIM-70' }, nobody))).toBe('issue_not_found');
});
