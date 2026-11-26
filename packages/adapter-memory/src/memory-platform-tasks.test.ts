import { PlanSchema } from '@rangefinder-dev/core';
import { placeTasks } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { InMemoryTracker } from './memory-tracker.js';
import { InMemoryTrackerWriter } from './memory-tracker-writer.js';
import { sampleData } from './sample-data.js';

/*
 * The sample's slice shown from several stories owns its tasks by repo, as a tracker that shows
 * platform stories as one slice does: each platform has its repos, and a task sits under the
 * story of the platform that has its repo.
 */

const actor = { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' };

function make(options: { groupedNotes?: boolean } = {}) {
  const tracker = new InMemoryTracker(sampleData(undefined, { groupedSlice: true, ...options }));
  return { tracker, writer: new InMemoryTrackerWriter(tracker) };
}
const PLATFORM: Record<string, string> = { 'CLAIM-30': 'ios', 'CLAIM-31': 'android', 'CLAIM-32': 'web' };
const task = (
  ref: string,
  under: string,
  repo: string | null = null,
  platform = PLATFORM[under] ?? 'ios',
) => ({
  ref,
  title: `Task ${ref}`,
  description: '',
  repo,
  under,
  platform,
});

test('the sample slice’s stories are answered with their platforms, read from their titles, and each platform’s repos', async () => {
  const { tracker } = make();
  const expected = {
    stories: [
      { key: 'CLAIM-30', platform: 'ios' },
      { key: 'CLAIM-31', platform: 'android' },
      { key: 'CLAIM-32', platform: 'web' },
    ],
    repos: { ios: ['insurer/ios-app'], android: ['insurer/android-app'], web: ['insurer/web-app'] },
  };
  expect(await tracker.storyPlatforms('CLAIM-30')).toEqual(expected);
  expect(await tracker.storyPlatforms('CLAIM-31')).toEqual(expected);
  // Any other slice is no such slice.
  expect(await tracker.storyPlatforms('CLAIM-1')).toBeNull();
});

test('the sample slice has tasks under the right stories, each with its platform', async () => {
  const { tracker } = make();
  const { tasks } = await tracker.listTasks('CLAIM-30');
  expect(tasks.map((t) => [t.key, t.platform, t.under, t.repo])).toEqual([
    ['CLAIM-30', 'ios', undefined, 'insurer/ios-app'],
    ['CLAIM-31', 'android', undefined, 'insurer/android-app'],
    ['CLAIM-32', 'web', undefined, 'insurer/web-app'],
    ['CLAIM-33', 'ios', 'CLAIM-30', 'insurer/ios-app'],
    ['CLAIM-34', 'android', 'CLAIM-31', 'insurer/android-app'],
  ]);
});

test('a task of any other slice of the sample carries no platform and no story, as before', async () => {
  const { tracker } = make();
  const { tasks } = await tracker.listTasks('CLAIM-1');
  expect(tasks.length).toBeGreaterThan(0);
  for (const one of tasks) {
    expect(one.platform).toBeUndefined();
    expect(one.under).toBeUndefined();
  }
  // And without the slice of stories the sample holds no platform at all.
  expect(sampleData().platforms).toBeUndefined();
});

test('the sample plan shown for the slice has a task for two platforms and one whose repo no platform has', async () => {
  const { tracker } = make({ groupedNotes: true });
  const note = await tracker.getNote('CLAIM-30', 'plan');
  const plan = PlanSchema.parse(JSON.parse(note?.text ?? ''));
  const platforms = await tracker.storyPlatforms('CLAIM-30');
  const placed = placeTasks(
    platforms ?? { stories: [], repos: {} },
    plan.tasks.map((one) => ({ ref: one.id, repo: one.repo })),
  );
  expect(placed.map((one) => [one.ref, one.under, one.why])).toEqual([
    ['T1', 'CLAIM-30', null],
    ['T2', 'CLAIM-31', null],
    ['T3', null, 'no_platform'],
  ]);
});

test('tasks are created under the stories named, are then the slice’s tasks with their platform, and are never made twice', async () => {
  const { tracker, writer } = make();
  const first = await writer.createTasksUnder(
    'CLAIM-30',
    [task('T1', 'CLAIM-30', 'insurer/ios-app'), task('T2', 'CLAIM-32', null)],
    actor,
  );
  expect(first?.created.map((one) => [one.ref, one.under])).toEqual([
    ['T1', 'CLAIM-30'],
    ['T2', 'CLAIM-32'],
  ]);
  expect(first?.failed).toEqual([]);
  const made = (await tracker.listTasks('CLAIM-30')).tasks.filter((t) =>
    first?.created.some((one) => one.key === t.key),
  );
  expect(made.map((t) => [t.title, t.platform, t.under, t.sliceKey])).toEqual([
    ['Task T1', 'ios', 'CLAIM-30', 'CLAIM-30'],
    ['Task T2', 'web', 'CLAIM-32', 'CLAIM-30'],
  ]);
  // Asked again, and under another story: the one already there is left where it is.
  const again = await writer.createTasksUnder('CLAIM-30', [task('T1', 'CLAIM-31')], actor);
  expect(again).toEqual({
    created: [],
    existing: [{ ref: 'T1', key: first?.created[0]?.key, under: 'CLAIM-30', platform: 'ios' }],
    failed: [],
  });
});

test('a story that is not one of the slice’s is refused and nothing is created; any other slice is refused this way', async () => {
  const { tracker, writer } = make();
  const before = (await tracker.listTasks('CLAIM-30')).tasks.length;
  await expect(
    writer.createTasksUnder('CLAIM-30', [task('T1', 'CLAIM-30'), task('T2', 'CLAIM-1')], actor),
  ).rejects.toMatchObject({ code: 'not_a_story', story: 'CLAIM-1' });
  expect((await tracker.listTasks('CLAIM-30')).tasks).toHaveLength(before);
  await expect(writer.createTasksUnder('CLAIM-1', [task('T1', 'CLAIM-1')], actor)).rejects.toMatchObject({
    code: 'grouping_changed',
  });
});

test('a failure part of the way says which tasks were created and which were not', async () => {
  const { writer } = make();
  writer.failAfter(1);
  const result = await writer.createTasksUnder(
    'CLAIM-30',
    [task('T1', 'CLAIM-30'), task('T2', 'CLAIM-31'), task('T3', 'CLAIM-32')],
    actor,
  );
  expect(result?.created.map((one) => one.ref)).toEqual(['T1']);
  expect(result?.failed).toEqual(['T2', 'T3']);
});

test('a story that is not of the platform a task was placed for is refused and nothing is created', async () => {
  const { tracker, writer } = make();
  const before = (await tracker.listTasks('CLAIM-30')).tasks.length;
  await expect(
    writer.createTasksUnder('CLAIM-30', [task('T1', 'CLAIM-31', 'insurer/ios-app', 'ios')], actor),
  ).rejects.toMatchObject({ code: 'story_platform_changed', story: 'CLAIM-31' });
  expect((await tracker.listTasks('CLAIM-30')).tasks).toHaveLength(before);
  const made = await writer.createTasksUnder('CLAIM-30', [task('T1', 'CLAIM-31', null, 'android')], actor);
  expect(made?.created[0]).toMatchObject({ under: 'CLAIM-31', platform: 'android' });
});

test('for tests: a story can leave the slice, taking its tasks with it, and the writer then no longer finds them, as a real tracker would not', async () => {
  const { tracker, writer } = make();
  const first = await writer.createTasksUnder('CLAIM-30', [task('T1', 'CLAIM-31')], actor);
  tracker.storyLeaves('CLAIM-31');
  expect((await tracker.getSlice('CLAIM-30'))?.grouped?.from).toEqual(['CLAIM-30', 'CLAIM-32']);
  expect((await tracker.storyPlatforms('CLAIM-30'))?.stories.map((story) => story.key)).toEqual([
    'CLAIM-30',
    'CLAIM-32',
  ]);
  const keys = (await tracker.listTasks('CLAIM-30')).tasks.map((t) => t.key);
  expect(keys).not.toContain('CLAIM-31');
  expect(keys).not.toContain('CLAIM-34');
  expect(keys).not.toContain(first?.created[0]?.key);
  // The task made under the story that left is still there, under that story.
  expect((await tracker.listTasks('CLAIM-31')).tasks.map((t) => t.key)).toContain(first?.created[0]?.key);
  await expect(writer.createTasksUnder('CLAIM-30', [task('T1', 'CLAIM-31')], actor)).rejects.toMatchObject({
    code: 'not_a_story',
  });
  // Nothing under the slice's stories carries T1 any more: asked for again, it is made again.
  const again = await writer.createTasksUnder('CLAIM-30', [task('T1', 'CLAIM-32')], actor);
  expect(again?.created.map((one) => one.under)).toEqual(['CLAIM-32']);
});
