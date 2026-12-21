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
  expect(await code(moves.moveToStage('CLAIM-11', { stage: 'deployed' }, nobody))).toBe('stage_not_on_board');
  expect(await code(moves.moveToStage('CLAIM-72', { stage: 'released' }, nobody))).toBe('stage_not_on_board');
  expect((await moves.moveToStage('CLAIM-72', { stage: 'proved' }, nobody)).now?.stage).toBe('proved');
  expect(await code(moves.rank('CLAIM-2', { before: 'CLAIM-70' }, nobody))).toBe('issue_not_found');
});

/** The sample data with one slice shown from two stories, each story a task of it. */
function grouped() {
  const seed = sampleData(new Date('2026-11-23T00:00:00.000Z'));
  const like = seed.slices.find((slice) => slice.key === 'CLAIM-2');
  if (!like) throw new Error('the sample has no CLAIM-2');
  seed.slices.push({
    ...like,
    key: 'CLAIM-90',
    title: 'Status polling',
    stage: 'ready',
    grouped: { from: ['CLAIM-90', 'CLAIM-91'] },
  });
  const task = { sliceKey: 'CLAIM-90', stage: 'ready' as const, repo: null, blockers: [], url: null };
  seed.tasks.push(
    { ...task, key: 'CLAIM-90', title: '[iOS] Status polling' },
    { ...task, key: 'CLAIM-91', title: '[And] Status polling', stage: 'in-build' },
    { ...task, key: 'CLAIM-92', title: 'A sub-task of one of them' },
  );
  const tracker = new InMemoryTracker(seed);
  return { tracker, moves: new InMemoryTrackerMoves(tracker) };
}
async function refused(work: Promise<unknown>): Promise<MoveRefusedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof MoveRefusedError) return error;
    throw error;
  }
  throw new Error('was not refused');
}

test('a slice shown from several stories asks for its list to be confirmed, then moves them all', async () => {
  const { tracker, moves } = grouped();
  const asked = await refused(moves.moveToStage('CLAIM-90', { stage: 'in-build' }, nobody));
  expect(asked.code).toBe('confirm_group');
  expect(asked.members.map((m) => [m.key, m.platform, m.from, m.to, m.outcome])).toEqual([
    ['CLAIM-90', 'ios', 'ready', 'in-build', 'will_move'],
    ['CLAIM-91', 'and', 'in-build', 'in-build', 'already'],
  ]);
  expect((await tracker.getSlice('CLAIM-90'))?.stage).toBe('ready');
  // A confirmation of other tickets, or of another list, is not one for these.
  for (const confirmation of [
    { confirmMembers: ['CLAIM-90'], confirmPlan: asked.plan ?? '' },
    { confirmMembers: ['CLAIM-90', 'CLAIM-91', 'CLAIM-2'], confirmPlan: asked.plan ?? '' },
    { confirmMembers: ['CLAIM-90', 'CLAIM-91'], confirmPlan: 'f'.repeat(64) },
  ]) {
    expect(await code(moves.moveToStage('CLAIM-90', { stage: 'in-build', ...confirmation }, nobody))).toBe(
      'confirm_group',
    );
  }
  expect((await tracker.getSlice('CLAIM-2'))?.stage).toBe('planning');
  const done = await moves.moveToStage(
    'CLAIM-90',
    { stage: 'in-build', confirmMembers: ['CLAIM-90', 'CLAIM-91'], confirmPlan: asked.plan ?? '' },
    nobody,
  );
  expect(done.members?.map((m) => [m.key, m.outcome])).toEqual([
    ['CLAIM-90', 'moved'],
    ['CLAIM-91', 'already'],
  ]);
  expect(done.now).toMatchObject({ key: 'CLAIM-90', stage: 'in-build' });
  expect((await tracker.getSlice('CLAIM-90'))?.stage).toBe('in-build');
  const tasks = (await tracker.listTasks('CLAIM-90')).tasks;
  expect(tasks.map((t) => [t.key, t.stage])).toEqual([
    ['CLAIM-90', 'in-build'],
    ['CLAIM-91', 'in-build'],
    // Its sub-task is not one of the stories: it stays where it was.
    ['CLAIM-92', 'ready'],
  ]);
});

test('a story of such a slice is not moved on its own; its sub-task is', async () => {
  const { moves } = grouped();
  expect(await code(moves.moveToStage('CLAIM-91', { stage: 'in-review' }, nobody))).toBe('move_the_slice');
  expect(await code(moves.rank('CLAIM-91', { before: 'CLAIM-2' }, nobody))).toBe('move_the_slice');
  expect((await moves.moveToStage('CLAIM-92', { stage: 'in-build' }, nobody)).now?.stage).toBe('in-build');
});

test('a slice shown from several stories is reordered as the one slice it is', async () => {
  const { tracker, moves } = grouped();
  await moves.rank('CLAIM-90', { before: 'CLAIM-1' }, nobody);
  const ranked = (await tracker.listSlices({})).slices
    .filter((slice) => slice.rank !== null)
    .sort((a, b) => compareRank(a.rank, b.rank))
    .map((slice) => slice.key);
  expect(ranked.indexOf('CLAIM-90')).toBe(ranked.indexOf('CLAIM-1') - 1);
});

test('the sample data carries a slice shown from several stories only when asked for', async () => {
  const plain = sampleData(new Date('2026-11-23T00:00:00.000Z'));
  expect(plain.slices.some((slice) => slice.grouped !== null)).toBe(false);
  const seed = sampleData(new Date('2026-11-23T00:00:00.000Z'), { groupedSlice: true });
  expect(seed.slices.length).toBe(plain.slices.length + 1);
  const slice = seed.slices.find((held) => held.grouped !== null);
  expect(slice?.grouped?.from).toEqual(['CLAIM-30', 'CLAIM-31', 'CLAIM-32']);
  // Every story of it is a task of it, and it stands where the least advanced of them does.
  const stories = seed.tasks.filter((task) => slice?.grouped?.from.includes(task.key));
  expect(stories.map((task) => [task.sliceKey, task.stage])).toEqual([
    ['CLAIM-30', 'ready'],
    ['CLAIM-30', 'ready'],
    ['CLAIM-30', 'in-review'],
  ]);
  expect(slice?.stage).toBe('planning');
  // And it moves as one.
  const tracker = new InMemoryTracker(seed);
  const moves = new InMemoryTrackerMoves(tracker);
  const asked = await refused(moves.moveToStage('CLAIM-30', { stage: 'in-build' }, nobody));
  // The web story is already beyond In build: a move forward leaves it as it is.
  expect(asked.members.map((m) => [m.platform, m.from, m.outcome])).toEqual([
    ['ios', 'ready', 'will_move'],
    ['android', 'ready', 'will_move'],
    ['web', 'in-review', 'left'],
  ]);
  expect(asked.members[0]?.title).toBe('[iOS] See a claim change status as it happens');
  const done = await moves.moveToStage(
    'CLAIM-30',
    { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
    nobody,
  );
  expect(done.members?.map((m) => m.outcome)).toEqual(['moved', 'moved', 'left']);
  // Its stories moved; the real sub-tasks under them are not stories and stay where they were.
  const after = (await tracker.listTasks('CLAIM-30')).tasks;
  expect(after.filter((t) => t.under === undefined).map((t) => t.stage)).toEqual([
    'in-build',
    'in-build',
    'in-review',
  ]);
  expect(after.filter((t) => t.under !== undefined).map((t) => t.stage)).toEqual(['ready', 'backlog']);
  // The slice stands where the least advanced of its stories now does.
  expect((await tracker.getSlice('CLAIM-30'))?.stage).toBe('in-build');
  // Asked again, every ticket is there or left: nothing to move, and it is said so.
  const nothing = await refused(moves.moveToStage('CLAIM-30', { stage: 'in-build' }, nobody));
  expect(nothing.code).toBe('nothing_to_move');
  expect(nothing.members.map((m) => m.outcome)).toEqual(['already', 'already', 'left']);
});

test('held, one issue is not moved: a comment is needed', async () => {
  const { tracker, moves } = make();
  expect(await code(moves.moveToStage('CLAIM-2', { stage: 'in-build', hold: true }, nobody))).toBe(
    'comment_needed',
  );
  expect((await tracker.getSlice('CLAIM-2'))?.stage).toBe('planning');
  // What would be refused without the hold is refused the same way with it.
  expect(await code(moves.moveToStage('CLAIM-2', { stage: 'released', hold: true }, nobody))).toBe(
    'stage_not_on_board',
  );
});

test('held, a slice of several stories lists them first, and once confirmed still moves none', async () => {
  const tracker = new InMemoryTracker(
    sampleData(new Date('2026-11-23T00:00:00.000Z'), { groupedSlice: true }),
  );
  const moves = new InMemoryTrackerMoves(tracker);
  let asked: MoveRefusedError | null = null;
  try {
    await moves.moveToStage('CLAIM-30', { stage: 'in-build', hold: true }, nobody);
  } catch (error) {
    asked = error as MoveRefusedError;
  }
  expect(asked?.code).toBe('confirm_group');
  const confirmed = {
    stage: 'in-build' as const,
    hold: true,
    confirmMembers: asked?.members.map((member) => member.key) ?? [],
    confirmPlan: asked?.plan ?? '',
  };
  expect(await code(moves.moveToStage('CLAIM-30', confirmed, nobody))).toBe('comment_needed');
  expect((await tracker.getSlice('CLAIM-30'))?.stage).toBe('planning');
});

test('a comment is kept with the sample data, and only for a ticket there is', async () => {
  const { moves } = make();
  await moves.addComment('CLAIM-2', 'Moved to In build. Why: because.', nobody);
  expect(moves.comments('CLAIM-2')).toEqual(['Moved to In build. Why: because.']);
  expect(await code(moves.addComment('CLAIM-999', 'x', nobody))).toBe('issue_not_found');
});

test("a gate note is kept as the person's own, and the tracker reads it back, apart from the shared gate log", async () => {
  const { tracker, moves } = make();
  await moves.addGateNote('CLAIM-2', 'line one', nobody);
  await moves.addGateNote('CLAIM-2', 'line two', nobody);
  expect(await tracker.personGateNotes('CLAIM-2')).toEqual([
    { text: 'line one', author: 'the sample data', at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
    { text: 'line two', author: 'the sample data', at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
  ]);
  expect(await tracker.personGateNotes('CLAIM-1')).toEqual([]);
  expect(await tracker.getNote('CLAIM-2', 'gate-log')).toBeNull();
  expect(await code(moves.addGateNote('CLAIM-999', 'x', nobody))).toBe('issue_not_found');
});

test('a move is recorded in the history with when it was made, so a later entry into a stage can be told from an earlier one', async () => {
  let now = Date.parse('2026-11-24T09:00:00.000Z');
  const tracker = new InMemoryTracker(sampleData(new Date(now)), { now: () => now });
  const moves = new InMemoryTrackerMoves(tracker);
  const entries = async () =>
    (await tracker.stageHistory({}, { since: new Date(now - 7 * 86_400_000) })).items
      .find((item) => item.key === 'CLAIM-2')
      ?.transitions.slice(-3)
      .map((step) => [step.stage, step.at]);
  now += 60_000;
  await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, nobody);
  now += 60_000;
  await moves.moveToStage('CLAIM-2', { stage: 'planning' }, nobody);
  now += 60_000;
  await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, nobody);
  expect(await entries()).toEqual([
    ['in-build', '2026-11-24T09:01:00.000Z'],
    ['planning', '2026-11-24T09:02:00.000Z'],
    ['in-build', '2026-11-24T09:03:00.000Z'],
  ]);
});

test('a move of a slice to Ready, In review or Handover is a move to Planning, In build or In testing; a task keeps its own', async () => {
  const { tracker, moves } = make();
  // CLAIM-2 is a slice at Planning: asked for Ready it is where it was asked to be.
  expect(await code(moves.moveToStage('CLAIM-2', { stage: 'ready' }, nobody))).toBe('stage_not_on_board');
  await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, nobody);
  expect((await tracker.getSlice('CLAIM-2'))?.stage).toBe('in-build');
  await moves.moveToStage('CLAIM-2', { stage: 'handover' }, nobody);
  expect((await tracker.getSlice('CLAIM-2'))?.stage).toBe('in-testing');
  await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, nobody);
  await moves.moveToStage('CLAIM-2', { stage: 'ready' }, nobody);
  expect((await tracker.getSlice('CLAIM-2'))?.stage).toBe('planning');
  // A task is not a slice: its Ready, In review and Handover are its own.
  await moves.moveToStage('CLAIM-14', { stage: 'handover' }, nobody);
  expect((await tracker.listTasks('CLAIM-1')).tasks.find((task) => task.key === 'CLAIM-14')?.stage).toBe(
    'handover',
  );
});

test('a feature that says where it stands is moved between Proposed and Selected, and read back so', async () => {
  const { tracker, moves } = make();
  const stageOf = async (key: string) =>
    (await tracker.listFeatures()).features.find((one) => one.feature.key === key)?.feature.stage;
  expect(await stageOf('END')).toBe('proposed');
  expect(await moves.moveToStage('END', { stage: 'being-sliced' }, nobody)).toMatchObject({
    now: { key: 'END', stage: 'being-sliced' },
  });
  expect(await stageOf('END')).toBe('being-sliced');
  await moves.moveToStage('END', { stage: 'proposed' }, nobody);
  expect(await stageOf('END')).toBe('proposed');
});

test('a feature is not moved past Selected, and one that says nothing of where it stands is not moved', async () => {
  const { moves } = make();
  expect(await code(moves.moveToStage('END', { stage: 'sliced' }, nobody))).toBe('stage_not_on_board');
  expect(await code(moves.moveToStage('END', { stage: 'in-build' }, nobody))).toBe('stage_not_on_board');
  // QUOTE is a feature with no stage of its own: there is nothing to move.
  expect(await code(moves.moveToStage('QUOTE', { stage: 'being-sliced' }, nobody))).toBe('issue_not_found');
});
