import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import { compose, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { SliceDetailResponseSchema } from '@rangefinder-dev/core';
import { PortUnavailableError, structuredNoteText } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { storyNotes } from './story-notes.js';

/*
 * What the page of a slice shown from several stories says of where its notes are: on more than
 * one story, or kept when the slice was shown under another key.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const config = loadConfig(DEMO);
const actor = { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' };
const attribution = 'Recorded by Rangefinder on behalf of Ana Lima.';

async function make(notes: Array<{ sliceKey: string; marker: string; text: string }> = []) {
  const seed = sampleData(undefined, { groupedSlice: true });
  seed.notes = notes.map((note) => ({ ...note, attribution }));
  const tracker = new InMemoryTracker(seed);
  const slice = await tracker.getSlice('CLAIM-30');
  if (!slice) throw new Error('no grouped slice in the sample');
  return { tracker, writer: new InMemoryTrackerWriter(tracker), slice, deps: { tracker, config } };
}

test('a slice whose notes are all on the story it is shown under has nothing to say', async () => {
  const { deps, slice, writer } = await make();
  expect(await storyNotes(deps, slice)).toEqual([]);
  await writer.upsertNote('CLAIM-30', { marker: 'plan-approval', text: 'Plan abc approved by Ana.', actor });
  await writer.upsertNote('CLAIM-30', { marker: 'gate-log', text: '2026-11-23 09:05  Ana: x', actor });
  expect(await storyNotes(deps, slice)).toEqual([]);
});

test('a slice that is one story, or none of several, is not looked at', async () => {
  const { deps, tracker } = await make();
  const plain = await tracker.getSlice('CLAIM-1');
  let asked = 0;
  const counting = {
    ...deps,
    tracker: Object.assign(Object.create(tracker), {
      getNotes: async () => {
        asked += 1;
        return {};
      },
    }),
  };
  expect(await storyNotes(counting, plain as NonNullable<typeof plain>)).toEqual([]);
  expect(asked).toBe(0);
});

test('notes of one kind on two stories: the page says which is used and names the other', async () => {
  const { deps, slice, writer } = await make([
    { sliceKey: 'CLAIM-31', marker: 'plan-approval', text: 'Plan abc approved by Ana.' },
    { sliceKey: 'CLAIM-31', marker: 'gate-log', text: '2026-11-20 09:05  Ana: older' },
  ]);
  await writer.upsertNote('CLAIM-30', { marker: 'plan-approval', text: 'Plan def approved by Ana.', actor });
  await writer.upsertNote('CLAIM-30', { marker: 'gate-log', text: '2026-11-23 09:05  Ana: newer', actor });
  expect(await storyNotes(deps, slice)).toEqual([
    'This slice holds notes on more than one of its stories. The approval of its plan is on CLAIM-30, and an older one on CLAIM-31; its gate log is on CLAIM-30, and an older one on CLAIM-31. Of each kind the one written last is used; the older ones are left where they are, and are not used.',
  ]);
});

test('a note kept when the slice was shown under another of its stories: the page says what the slice was then', async () => {
  const { deps, slice } = await make([
    { sliceKey: 'CLAIM-31', marker: 'plan-approval', text: 'Plan abc approved by Ana.' },
    {
      sliceKey: 'CLAIM-31',
      marker: 'flag',
      text: structuredNoteText('Flag for CLAIM-31.', {
        version: 1,
        sliceKey: 'CLAIM-31',
        steps: [],
        dropped: 0,
      }),
    },
  ]);
  expect(await storyNotes(deps, slice)).toEqual([
    'This slice was CLAIM-31 when its plan was approved and when a step of its flag was last recorded. It is shown under CLAIM-30 now. What was kept then is still read, from CLAIM-31, and still counts.',
  ]);
});

test('a note on the story it is shown under that names another of its stories says so too: it keeps the name it was made under', async () => {
  const { deps, slice } = await make([
    {
      sliceKey: 'CLAIM-30',
      marker: 'specification-v1',
      text: `Specification of CLAIM-32.\n${JSON.stringify({ version: 1, sliceKey: 'CLAIM-32' })}`,
    },
  ]);
  expect(await storyNotes(deps, slice)).toEqual([
    'This slice was CLAIM-32 when its specification was first kept. It is shown under CLAIM-30 now. What was kept then is still read, from CLAIM-30, and still counts.',
  ]);
});

test('when the notes cannot be read the page says that it does not know, in one line', async () => {
  const { deps, slice, tracker } = await make();
  tracker.failNextCall();
  expect(await storyNotes(deps, slice)).toEqual([
    'Whether this slice holds notes on more than one of its stories could not be read just now.',
  ]);
  // Anything else that goes wrong is not swallowed.
  const broken = {
    ...deps,
    tracker: Object.assign(Object.create(tracker), {
      getNotes: async () => {
        throw new TypeError('x');
      },
    }),
  };
  await expect(storyNotes(broken, slice)).rejects.toBeInstanceOf(TypeError);
  void PortUnavailableError;
});

test('the slice’s page carries the lines, and a slice of one story carries none', async () => {
  const deps = compose(
    RangefinderConfigSchema.parse({ ...config, tracker: { kind: 'memory', groupedSlice: true } }),
    {},
  );
  const app = createApp(deps, { logError: () => undefined });
  const grouped = SliceDetailResponseSchema.parse(await (await app.request('/api/slices/CLAIM-31')).json());
  expect(grouped.slice.key).toBe('CLAIM-30');
  expect(grouped.storyNotes).toEqual([]);
  const plain = SliceDetailResponseSchema.parse(await (await app.request('/api/slices/CLAIM-1')).json());
  expect(plain.storyNotes).toBeUndefined();
});
