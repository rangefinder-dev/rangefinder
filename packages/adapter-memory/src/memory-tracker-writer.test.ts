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

test('a new task keeps the risk tier it was created with, and a task created with none has none', async () => {
  const { tracker, writer } = make();
  await writer.createTasks(
    'CLAIM-1',
    [
      { ref: 'T1', title: 'One', description: '', repo: null, risk: 'high' },
      { ref: 'T2', title: 'Two', description: '', repo: null, risk: 'low' },
      { ref: 'T3', title: 'Three', description: '', repo: null },
    ],
    ACTOR,
  );
  const { tasks } = await tracker.listTasks('CLAIM-1');
  const risk = (key: string) => tasks.find((t) => t.key === key)?.risk;
  expect([risk('CLAIM-21'), risk('CLAIM-22'), risk('CLAIM-23')]).toEqual(['high', 'low', undefined]);
  expect('risk' in (tasks.find((t) => t.key === 'CLAIM-23') ?? {})).toBe(false);
});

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

test("the writer has no method beyond a note (on a slice, on a feature's own ticket, or on an incident's or a toil item's), the tasks of a plan (under a slice, or under its stories) and its test helpers", () => {
  expect(Object.getOwnPropertyNames(InMemoryTrackerWriter.prototype).sort()).toEqual([
    'constructor',
    'createTasks',
    'createTasksUnder',
    'failAfter',
    'failNextCall',
    'notes',
    'upsertFeatureNote',
    'upsertItemNote',
    'upsertNote',
  ]);
});

test("a note on a feature's ticket: written on a feature only, read back as written, replaced in place, and never mixed with a slice's notes", async () => {
  const { tracker, writer } = make();
  const feature = (await tracker.listFeatures()).features[0]?.feature.key ?? '';
  expect(await tracker.getFeatureNote(feature, 'feature-shape')).toBeNull();
  expect(
    await writer.upsertFeatureNote(feature, { actor: ACTOR, marker: 'feature-shape', text: 'one' }),
  ).toEqual({
    created: true,
    url: null,
  });
  expect(await tracker.getFeatureNote(feature, 'feature-shape')).toEqual({ text: 'one', by: ACTOR.name });
  expect(
    (await writer.upsertFeatureNote(feature, { actor: ACTOR, marker: 'feature-shape', text: 'two' }))
      ?.created,
  ).toBe(false);
  expect((await tracker.getFeatureNote(feature, 'feature-shape'))?.text).toBe('two');
  // A slice is not a feature, and a key that is nothing is not one either: nothing is written.
  expect(
    await writer.upsertFeatureNote('CLAIM-1', { actor: ACTOR, marker: 'feature-shape', text: 'x' }),
  ).toBeNull();
  expect(
    await writer.upsertFeatureNote('NOPE-1', { actor: ACTOR, marker: 'feature-shape', text: 'x' }),
  ).toBeNull();
  expect(await tracker.getFeatureNote('CLAIM-1', 'feature-shape')).toBeNull();
  expect(writer.notes('CLAIM-1')).toEqual([]);
});
