import { PortUnavailableError } from '@rangefinder-dev/ports';
import { CONTRACT_ACTOR as ACTOR, trackerWriterContract } from '@rangefinder-dev/testing';
import { expect, test } from 'vitest';
import { InMemoryTracker } from './memory-tracker.js';
import { InMemoryTrackerWriter } from './memory-tracker-writer.js';
import { sampleData } from './sample-data.js';

trackerWriterContract('InMemoryTrackerWriter', async (seed) => {
  const tracker = new InMemoryTracker(seed);
  const writer = new InMemoryTrackerWriter(tracker);
  return {
    writer,
    tracker,
    notes: async (sliceKey) =>
      writer.notes(sliceKey).map(({ marker, text, attribution }) => ({
        marker,
        text,
        by: attribution.match(/on behalf of (.*)\.$/)?.[1] ?? null,
      })),
    failNext: () => writer.failNextCall(),
    failNextRead: () => tracker.failNextCall(),
  };
});

const make = () => {
  const tracker = new InMemoryTracker(sampleData());
  return { tracker, writer: new InMemoryTrackerWriter(tracker) };
};

test("new tasks start in the backlog, with keys after the highest in the slice's project", async () => {
  const { tracker, writer } = make();
  const result = await writer.createTasks(
    'CLAIM-1',
    [
      { ref: 'T1', title: 'One', description: '', repo: null },
      { ref: 'T2', title: 'Two', description: '', repo: 'insurer/ios-app' },
    ],
    ACTOR,
  );
  expect(result?.created).toEqual([
    { ref: 'T1', key: 'CLAIM-21' },
    { ref: 'T2', key: 'CLAIM-22' },
  ]);
  const { tasks } = await tracker.listTasks('CLAIM-1');
  expect(tasks.filter((t) => t.key === 'CLAIM-21' || t.key === 'CLAIM-22').map((t) => t.stage)).toEqual([
    'backlog',
    'backlog',
  ]);
});

test('two writers over one tracker share what was written; another tracker sees none of it', async () => {
  const { tracker, writer } = make();
  await writer.createTasks('CLAIM-1', [{ ref: 'T1', title: 'One', description: '', repo: null }], ACTOR);
  await writer.upsertNote('CLAIM-1', { actor: ACTOR, marker: 'plan-check', text: 'x' });
  const again = new InMemoryTrackerWriter(tracker);
  expect(
    (await again.createTasks('CLAIM-1', [{ ref: 'T1', title: 'One', description: '', repo: null }], ACTOR))
      ?.existing,
  ).toEqual([{ ref: 'T1', key: 'CLAIM-21' }]);
  expect(
    (await again.upsertNote('CLAIM-1', { actor: ACTOR, marker: 'plan-check', text: 'y' }))?.created,
  ).toBe(false);
  expect(make().writer.notes('CLAIM-1')).toEqual([]);
});

test("notes handed out are copies, and the caller's seed is never changed", async () => {
  const seed = sampleData();
  const tracker = new InMemoryTracker(seed);
  const writer = new InMemoryTrackerWriter(tracker);
  await writer.createTasks('CLAIM-1', [{ ref: 'T1', title: 'One', description: '', repo: null }], ACTOR);
  await writer.upsertNote('CLAIM-1', { actor: ACTOR, marker: 'plan-check', text: 'kept' });
  expect(seed).toEqual(sampleData());
  const [note] = writer.notes('CLAIM-1');
  if (note) note.text = 'changed by caller';
  expect(writer.notes('CLAIM-1')[0]?.text).toBe('kept');
});

test('failNextCall fails one call and writes nothing', async () => {
  const { writer } = make();
  writer.failNextCall();
  await expect(writer.upsertNote('CLAIM-1', { actor: ACTOR, marker: 'm', text: 'x' })).rejects.toBeInstanceOf(
    PortUnavailableError,
  );
  expect(writer.notes('CLAIM-1')).toEqual([]);
  expect((await writer.upsertNote('CLAIM-1', { actor: ACTOR, marker: 'm', text: 'x' }))?.created).toBe(true);
});

test('the writer has no method beyond a note, the tasks of a plan (under a slice, or under its stories) and its test helpers', () => {
  expect(Object.getOwnPropertyNames(InMemoryTrackerWriter.prototype).sort()).toEqual([
    'constructor',
    'createTasks',
    'createTasksUnder',
    'failAfter',
    'failNextCall',
    'notes',
    'upsertNote',
  ]);
});
