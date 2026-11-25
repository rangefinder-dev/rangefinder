import { SliceStoriesRefusedError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { InMemoryReleases } from './memory-releases.js';
import { InMemoryTracker } from './memory-tracker.js';
import { InMemoryTrackerWriter } from './memory-tracker-writer.js';
import { sampleData } from './sample-data.js';

/*
 * The sample's slice shown from several stories (CLAIM-30, from CLAIM-30, CLAIM-31 and CLAIM-32)
 * behaves towards notes and releases as a tracker that shows platform stories as one slice does.
 */

const actor = { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' };
const STORIES = ['CLAIM-30', 'CLAIM-31', 'CLAIM-32'];
const attribution = 'Recorded by Rangefinder on behalf of Ana Lima.';

function make(notes: Array<{ sliceKey: string; marker: string; text: string }> = []) {
  const seed = sampleData(undefined, { groupedSlice: true, release: true });
  seed.notes = [...(seed.notes ?? []), ...notes.map((note) => ({ ...note, attribution }))];
  const tracker = new InMemoryTracker(seed);
  return {
    tracker,
    writer: new InMemoryTrackerWriter(tracker),
    releases: new InMemoryReleases(tracker, { darkLabel: 'dark' }),
  };
}

test('any of its stories’ keys opens the slice, under the key it is shown under', async () => {
  const { tracker } = make();
  expect((await tracker.getSlice('CLAIM-31'))?.key).toBe('CLAIM-30');
  expect((await tracker.getSlice('CLAIM-32'))?.grouped?.from).toEqual(STORIES);
  // A real sub-task is not a story of any slice, and opens nothing.
  expect(await tracker.getSlice('CLAIM-11')).toBeNull();
});

test('a note written for the slice is on the story it is shown under, and says so when read', async () => {
  const { tracker, writer } = make();
  await writer.upsertNote('CLAIM-30', { marker: 'plan', text: 'The plan.', actor });
  const expected = {
    text: 'The plan.',
    by: 'Ana Lima',
    stories: { on: 'CLAIM-30', members: STORIES, also: [] },
  };
  expect(await tracker.getNote('CLAIM-30', 'plan')).toEqual(expected);
  expect(await tracker.getNote('CLAIM-31', 'plan')).toEqual(expected);
  expect((await tracker.getNotes('CLAIM-32', ['plan', 'absent'])).plan).toEqual(expected);
});

test('a note on another of its stories is read; of two the one written last wins and the other is named', async () => {
  const { tracker, writer } = make([
    { sliceKey: 'CLAIM-31', marker: 'plan', text: 'Kept when CLAIM-31 led.' },
  ]);
  expect(await tracker.getNote('CLAIM-30', 'plan')).toMatchObject({
    text: 'Kept when CLAIM-31 led.',
    stories: { on: 'CLAIM-31', also: [] },
  });
  await writer.upsertNote('CLAIM-30', { marker: 'plan', text: 'Kept under CLAIM-30.', actor });
  expect(await tracker.getNote('CLAIM-30', 'plan')).toMatchObject({
    text: 'Kept under CLAIM-30.',
    stories: { on: 'CLAIM-30', also: ['CLAIM-31'] },
  });
  // The older note is where and what it was.
  expect(writer.notes('CLAIM-31')).toHaveLength(1);
});

test('a note on a ticket that is no story of the slice is never the slice’s; other slices read as before', async () => {
  const { tracker, writer } = make([{ sliceKey: 'CLAIM-2', marker: 'plan', text: 'Another slice’s.' }]);
  expect(await tracker.getNote('CLAIM-30', 'plan')).toBeNull();
  expect(await tracker.getNote('CLAIM-2', 'plan')).toEqual({ text: 'Another slice’s.', by: 'Ana Lima' });
  await writer.upsertNote('CLAIM-1', { marker: 'plan', text: 'Plain.', actor });
  expect(await tracker.getNote('CLAIM-1', 'plan')).toEqual({ text: 'Plain.', by: 'Ana Lima' });
});

test('tasks are not created for it, and are for any other slice', async () => {
  const { writer } = make();
  const task = { ref: 'T1', title: 'Do it', description: '', repo: null };
  await expect(writer.createTasks('CLAIM-30', [task], actor)).rejects.toBeInstanceOf(
    SliceStoriesRefusedError,
  );
  await expect(writer.createTasks('CLAIM-30', [task], actor)).rejects.toMatchObject({
    code: 'grouped_tasks',
  });
  expect((await writer.createTasks('CLAIM-1', [task], actor))?.created).toHaveLength(1);
});

test('in a release each of its stories is a ticket of its own, as a tracker lists them', async () => {
  const { releases } = make();
  const list = await releases.listTickets('rel-2026-12');
  const stories = list?.tickets.filter((ticket) => STORIES.includes(ticket.key));
  expect(
    stories?.map((ticket) => [ticket.key, ticket.kind, ticket.title, ticket.dark, ticket.parentKey]),
  ).toEqual([
    ['CLAIM-30', 'slice', '[iOS] See a claim change status as it happens', false, null],
    ['CLAIM-31', 'slice', '[And] See a claim change status as it happens', true, null],
  ]);
});

test('without the grouped sample the release is what it was', async () => {
  const tracker = new InMemoryTracker(sampleData(undefined, { release: true }));
  const list = await new InMemoryReleases(tracker, { darkLabel: 'dark' }).listTickets('rel-2026-12');
  expect(list?.tickets.map((ticket) => ticket.key)).toEqual(['QUOTE-5', 'QUOTE-51', 'QUOTE-52']);
});
