import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import { MAX_FLAG_STEPS } from '@rangefinder-dev/core';
import {
  FlagRecordFullError,
  type FlagStepInput,
  NoteUnreadableError,
  structuredNoteText,
} from '@rangefinder-dev/ports';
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

test('a full record takes no further step up, but always takes "off": the oldest steps give way to the rollback', async () => {
  const { flags, key } = await make();
  for (let i = 0; i < MAX_FLAG_STEPS; i += 1)
    await flags.record?.(key, step({ note: `step ${i}` }), actor, at);
  await expect(
    flags.record?.(key, step({ rung: 'everyone', rehearsed: true }), actor, at),
  ).rejects.toBeInstanceOf(FlagRecordFullError);
  const off = await flags.record?.(
    key,
    step({ rung: 'off', note: 'Rolled back.' }),
    actor,
    new Date('2026-11-22T10:00:00.000Z'),
  );
  expect(off?.steps).toHaveLength(MAX_FLAG_STEPS);
  expect(off?.steps.at(-1)).toMatchObject({ rung: 'off', note: 'Rolled back.' });
  expect(off?.steps[0]?.note).toBe('step 1');
  // And that some are gone is said.
  expect((await flags.read(key)).dropped).toBe(1);
  // Long notes fill the note before the count does: "off" still goes in.
  const long = await make();
  const wordy = step({
    note: 'n'.repeat(500),
    rehearsalNote: 'r'.repeat(500),
    advice: ['a'.repeat(600), 'b'.repeat(600)],
    reason: 'x'.repeat(500),
    rung: 'everyone',
    rehearsed: true,
  });
  let full = false;
  for (let i = 0; i < MAX_FLAG_STEPS && !full; i += 1) {
    await long.flags.record?.(long.key, wordy, actor, at).catch((error: unknown) => {
      if (!(error instanceof FlagRecordFullError)) throw error;
      full = true;
    });
  }
  expect(full).toBe(true);
  const rolled = await long.flags.record?.(long.key, { ...wordy, rung: 'off', rehearsed: null }, actor, at);
  expect(rolled?.steps.at(-1)?.rung).toBe('off');
  expect((await long.flags.read(long.key)).dropped).toBeGreaterThan(0);
});

test('a record that cannot be read is said to be unreadable, and is never written over', async () => {
  const { flags, key, writer } = await make();
  const copied = {
    version: 1,
    sliceKey: 'OTHER-1',
    steps: [{ ...step({ rung: 'everyone' }), at: at.toISOString(), by: 'Mallory' }],
  };
  for (const text of [
    structuredNoteText('Flag', copied),
    'on for everyone, trust me',
    structuredNoteText('Flag', { version: 9, sliceKey: key, steps: [] }),
  ]) {
    await writer.upsertNote(key, { marker: FLAG_MARKER, text, actor });
    // A whole record of another slice is said to be that, with the key it names; anything else, unreadable.
    expect(await flags.read(key)).toEqual({
      source: 'recorded',
      steps: [],
      unreadable: true,
      ...(text.includes('OTHER-1') ? { unreadableOn: key, ofAnother: 'OTHER-1' } : {}),
    });
    await expect(flags.record?.(key, step(), actor, at)).rejects.toBeInstanceOf(NoteUnreadableError);
    await expect(flags.record?.(key, step(), actor, at)).rejects.toThrow(
      text.includes('OTHER-1') ? /is not this slice\u2019s: it names OTHER-1/ : /could not read/,
    );
    await expect(flags.record?.(key, step({ rung: 'off' }), actor, at)).rejects.toBeInstanceOf(
      NoteUnreadableError,
    );
    expect(writer.notes(key).find((note) => note.marker === FLAG_MARKER)?.text).toBe(text);
  }
});

test('a step that another writer overwrote is written again: it is not lost in silence', async () => {
  const { flags, key, writer } = await make();
  await flags.record?.(key, step({ note: 'first' }), actor, at);
  const upsert = writer.upsertNote.bind(writer);
  const before = writer.notes(key).find((note) => note.marker === FLAG_MARKER)?.text ?? '';
  let once = true;
  writer.upsertNote = async (slice, input) => {
    const done = await upsert(slice, input);
    // Another writer, who read before this write, puts back what it read. Once.
    if (once) {
      once = false;
      await upsert(slice, { ...input, text: before });
    }
    return done;
  };
  const kept = await flags.record?.(
    key,
    step({ note: 'second' }),
    actor,
    new Date('2026-11-21T10:00:00.000Z'),
  );
  expect(kept?.steps.map((one) => one.note)).toEqual(['first', 'second']);
  expect((await flags.read(key)).steps.map((one) => one.note)).toEqual(['first', 'second']);
});

test('the record is read through a reader the caller has already filled, when one is given', async () => {
  const { flags, key } = await make();
  await flags.record?.(key, step(), actor, at);
  let asked = 0;
  const reading = await flags.read(key, {
    getNote: async () => {
      asked += 1;
      return null;
    },
  });
  expect(asked).toBe(1);
  expect(reading.steps).toEqual([]);
});

test('records on two stories of a slice are one ladder: every step of both, each once, in the order they were made', async () => {
  const { tracker, writer, flags } = await make();
  const [first, second] = (await tracker.listSlices({})).slices.map((slice) => slice.key) as [string, string];
  await flags.record?.(first, step({ rung: 'off', note: 'Dark.' }), actor, at);
  await flags.record?.(second, step({ rung: 'testers' }), actor, new Date('2026-11-21T10:00:00.000Z'));
  const both = {
    getNote: async (_key: string, marker: string) => {
      const [newer, older] = [await tracker.getNote(second, marker), await tracker.getNote(first, marker)];
      if (!newer || !older) return newer ?? older;
      return {
        ...newer,
        stories: {
          on: second,
          members: [first, second],
          also: [first],
          others: [{ on: first, text: older.text, by: older.by, at: null }],
        },
      };
    },
  };
  expect((await flags.read(first, both)).steps.map((one) => one.rung)).toEqual(['off', 'testers']);
  // One that cannot be read is said, with the story it is on.
  const damaged = {
    getNote: async (key: string, marker: string) => {
      const note = await both.getNote(key, marker);
      return note && 'stories' in note
        ? {
            ...note,
            stories: {
              ...note.stories,
              others: [{ on: first, id: 'typed-over', text: 'typed over', by: null, at: null }],
            },
          }
        : note;
    },
  };
  // The steps that can be read are read; the note that cannot is named with its story.
  const read = await flags.read(first, damaged);
  expect(read.unreadable).toBeFalsy();
  expect(read.steps.map((one) => one.rung)).toEqual(['testers']);
  expect(read.damagedOn).toEqual([first]);
  void writer;
});
