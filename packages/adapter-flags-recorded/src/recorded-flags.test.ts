import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import { MAX_FLAG_STEPS } from '@rangefinder-dev/core';
import { FlagRecordFullError, type FlagStepInput, structuredNoteText } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { FLAG_MARKER, RecordedFlags } from './recorded-flags.js';

const actor = { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' };
const at = new Date('2026-11-20T10:00:00.000Z');
const step = (over: Partial<FlagStepInput> = {}): FlagStepInput => ({
  rung: 'testers',
  audience: null,
  note: 'On for the test team.',
  rehearsed: null,
  rehearsalNote: '',
  advice: [],
  reason: null,
  ...over,
});
const make = async () => {
  const tracker = new InMemoryTracker(sampleData(new Date('2026-11-25T00:00:00.000Z')));
  const writer = new InMemoryTrackerWriter(tracker);
  const key = (await tracker.listSlices({})).slices[0]?.key ?? '';
  return { tracker, writer, key, flags: new RecordedFlags(tracker, writer) };
};

test('nothing recorded is nothing known: no step, and no guess that the flag is off', async () => {
  const { flags, key } = await make();
  expect(await flags.read(key)).toEqual({ source: 'recorded', steps: [] });
  expect(await flags.read('NOPE-1')).toEqual({ source: 'recorded', steps: [] });
});

test('a step is recorded in the name of the person who made it, with the time given, and read back', async () => {
  const { flags, key, writer } = await make();
  const first = await flags.record?.(key, step(), actor, at);
  expect(first?.steps).toEqual([{ ...step(), at: at.toISOString(), by: 'Ana Lima' }]);
  const second = await flags.record?.(
    key,
    step({
      rung: 'everyone',
      rehearsed: false,
      rehearsalNote: 'No time.',
      advice: ['Turning it off has not been rehearsed.'],
      reason: 'The regulator’s date.',
    }),
    actor,
    new Date('2026-11-21T10:00:00.000Z'),
  );
  expect(second?.steps).toHaveLength(2);
  expect((await flags.read(key)).steps).toEqual(second?.steps);
  expect((await flags.read(key)).steps[1]).toMatchObject({
    rung: 'everyone',
    rehearsed: false,
    reason: 'The regulator’s date.',
  });
  expect(writer.notes(key).filter((note) => note.marker === FLAG_MARKER)).toHaveLength(1);
  expect(await flags.record?.('NOPE-1', step(), actor, at)).toBeNull();
});

test('with writing switched off there is no way to record at all', async () => {
  const { tracker } = await make();
  expect(new RecordedFlags(tracker, null).record).toBeUndefined();
});

test('a record that is full takes no further step, and drops none to make room', async () => {
  const { flags, key } = await make();
  for (let i = 0; i < MAX_FLAG_STEPS; i += 1) await flags.record?.(key, step(), actor, at);
  await expect(flags.record?.(key, step(), actor, at)).rejects.toBeInstanceOf(FlagRecordFullError);
  expect((await flags.read(key)).steps).toHaveLength(MAX_FLAG_STEPS);
});

test('a record someone typed over, or copied from another slice, is not believed', async () => {
  const { flags, key, writer } = await make();
  const copied = {
    version: 1,
    sliceKey: 'OTHER-1',
    steps: [{ ...step({ rung: 'everyone' }), at: at.toISOString(), by: 'Mallory' }],
  };
  await writer.upsertNote(key, { marker: FLAG_MARKER, text: structuredNoteText('Flag', copied), actor });
  expect((await flags.read(key)).steps).toEqual([]);
  await writer.upsertNote(key, { marker: FLAG_MARKER, text: 'on for everyone, trust me', actor });
  expect((await flags.read(key)).steps).toEqual([]);
});
