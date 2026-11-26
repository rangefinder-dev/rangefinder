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

/** The sample slice's title key: its title in small letters. */
const T = 'see a claim change status as it happens';
const line = (under: string, members = STORIES, title = T) => ({ title, under, members });

function make(
  notes: Array<{ sliceKey: string; marker: string; text: string; stories?: ReturnType<typeof line> }> = [],
) {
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

test('a note written for the slice is on the story it is shown under, says which stories the slice had, and is read from any of them', async () => {
  const { tracker, writer } = make();
  await writer.upsertNote('CLAIM-30', { marker: 'plan', text: 'The plan.', actor });
  const expected = {
    text: 'The plan.',
    by: 'Ana Lima',
    stories: {
      on: 'CLAIM-30',
      id: expect.any(String),
      title: T,
      members: STORIES,
      also: [],
      recorded: line('CLAIM-30'),
    },
  };
  expect(await tracker.getNote('CLAIM-30', 'plan')).toEqual(expected);
  expect(await tracker.getNote('CLAIM-31', 'plan')).toEqual(expected);
  expect((await tracker.getNotes('CLAIM-32', ['plan', 'absent'])).plan).toEqual(expected);
});

test('one thing at a time: the newest counted note is the slice\u2019s and is the one replaced, where it is', async () => {
  const { tracker, writer } = make([
    { sliceKey: 'CLAIM-31', marker: 'plan', text: 'Kept when CLAIM-31 led.', stories: line('CLAIM-31') },
  ]);
  expect(await tracker.getNote('CLAIM-30', 'plan')).toMatchObject({
    text: 'Kept when CLAIM-31 led.',
    stories: { on: 'CLAIM-31', also: [] },
  });
  await writer.upsertNote('CLAIM-30', { marker: 'plan', text: 'Changed under CLAIM-30.', actor });
  // Nothing but a pointer is on the story it is shown under: the plan is replaced where it was.
  expect(writer.notes('CLAIM-30').map((note) => note.marker)).toEqual(['slice-pointer']);
  expect(await tracker.getNote('CLAIM-30', 'plan')).toMatchObject({
    text: 'Changed under CLAIM-30.',
    stories: { on: 'CLAIM-31', recorded: { under: 'CLAIM-30' } },
  });
});

test('a union goes on the story the slice is shown under, and the other story\u2019s note is given with it and left as it was', async () => {
  const { tracker, writer } = make([
    { sliceKey: 'CLAIM-31', marker: 'gate-log', text: 'older', stories: line('CLAIM-31') },
  ]);
  await writer.upsertNote('CLAIM-30', { marker: 'gate-log', text: 'older\nnewer', actor, union: true });
  expect(await tracker.getNote('CLAIM-30', 'gate-log')).toMatchObject({
    text: 'older\nnewer',
    stories: { on: 'CLAIM-30', also: ['CLAIM-31'], others: [{ on: 'CLAIM-31', text: 'older' }] },
  });
  expect(writer.notes('CLAIM-31')[0]?.text).toBe('older');
});

test('a note made under another title is not the slice\u2019s, is said to be there, and the slice\u2019s own goes beside it', async () => {
  const { tracker, writer } = make([
    {
      sliceKey: 'CLAIM-30',
      marker: 'flag',
      text: 'its own',
      stories: line('CLAIM-30', ['CLAIM-30'], 'export claims'),
    },
  ]);
  expect(await tracker.getNote('CLAIM-30', 'flag')).toBeNull();
  expect(
    (await tracker.notesApart('CLAIM-31'))?.notCounted.map((note) => [note.on, note.marker, note.title]),
  ).toEqual([['CLAIM-30', 'flag', 'export claims']]);
  await writer.upsertNote('CLAIM-30', { marker: 'flag', text: 'the slice\u2019s', actor });
  expect(
    writer
      .notes('CLAIM-30')
      .filter((note) => note.marker === 'flag')
      .map((note) => note.text),
  ).toEqual(['its own', 'the slice\u2019s']);
  expect((await tracker.getNote('CLAIM-32', 'flag'))?.text).toBe('the slice\u2019s');
});

test('a write leaves one pointer on each other story, and a second write leaves them as they are', async () => {
  const { writer } = make();
  await writer.upsertNote('CLAIM-30', { marker: 'plan', text: 'The plan.', actor });
  await writer.upsertNote('CLAIM-30', { marker: 'plan', text: 'Changed.', actor });
  for (const story of ['CLAIM-31', 'CLAIM-32']) {
    expect(writer.notes(story).map((note) => note.marker)).toEqual(['slice-pointer']);
  }
});

test('a ticket a counted note names, that is no longer one of the slice\u2019s stories, is still read and said to have left', async () => {
  const was = ['CLAIM-29', ...STORIES];
  const { tracker } = make([
    { sliceKey: 'CLAIM-30', marker: 'flag', text: 'x', stories: line('CLAIM-29', was) },
    { sliceKey: 'CLAIM-29', marker: 'plan', text: 'Kept under CLAIM-29.', stories: line('CLAIM-29', was) },
  ]);
  expect(await tracker.getNote('CLAIM-31', 'plan')).toMatchObject({
    text: 'Kept under CLAIM-29.',
    stories: { on: 'CLAIM-29', left: ['CLAIM-29'] },
  });
});

test('a note on a ticket that is no story of the slice and that nothing names is never the slice\u2019s; other slices read as before', async () => {
  const { tracker, writer } = make([{ sliceKey: 'CLAIM-2', marker: 'plan', text: 'Another slice\u2019s.' }]);
  expect(await tracker.getNote('CLAIM-30', 'plan')).toBeNull();
  expect(await tracker.getNote('CLAIM-2', 'plan')).toEqual({ text: 'Another slice\u2019s.', by: 'Ana Lima' });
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
