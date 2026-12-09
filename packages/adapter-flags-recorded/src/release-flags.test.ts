import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import type { FlagStepInput } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { FLAG_MARKER, RELEASE_FLAG_MARKER, RecordedFlags, releaseFlagsOver } from './recorded-flags.js';

const actor = { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' };
const at = new Date('2026-12-08T10:00:00.000Z');
const step = (over: Partial<FlagStepInput> = {}): FlagStepInput => ({
  rung: 'everyone',
  audience: null,
  note: 'On for everyone.',
  rehearsed: true,
  rehearsalNote: 'Turned off and on in pre-production.',
  advice: [],
  reason: null,
  ...over,
});
const make = () => {
  const tracker = new InMemoryTracker(sampleData(new Date('2026-12-08T00:00:00.000Z'), { release: true }));
  const writer = new InMemoryTrackerWriter(tracker);
  return { tracker, writer, flags: releaseFlagsOver(tracker, writer) };
};

test('the release flag is its own record on the release issue, under its own marker', async () => {
  const { flags, writer } = make();
  expect(flags).not.toBeNull();
  expect((await flags?.read('REL-1'))?.steps).toEqual([]);
  const kept = await flags?.record?.('REL-1', step(), actor, at);
  expect(kept?.steps).toHaveLength(1);
  expect((await flags?.read('REL-1'))?.steps[0]).toMatchObject({ rung: 'everyone', by: 'Ana Lima' });
  expect(writer.notes('REL-1').map((note) => note.marker)).toEqual([RELEASE_FLAG_MARKER]);
  expect(RELEASE_FLAG_MARKER).toBe('release-flag');
});

test('a release flag step leaves a slice flag alone, and the other way about', async () => {
  const { tracker, writer, flags } = make();
  const slices = new RecordedFlags(tracker, writer);
  const before = (await slices.read('CLAIM-1')).steps.length;
  await slices.record?.('CLAIM-1', step({ rung: 'testers', rehearsed: null, rehearsalNote: '' }), actor, at);
  await flags?.record?.('REL-1', step(), actor, at);
  expect((await slices.read('CLAIM-1')).steps).toHaveLength(before + 1);
  expect((await slices.read('CLAIM-1')).steps.at(-1)?.rung).toBe('testers');
  expect((await flags?.read('REL-1'))?.steps.map((one) => one.rung)).toEqual(['everyone']);
  expect(writer.notes('CLAIM-1').some((note) => note.marker === RELEASE_FLAG_MARKER)).toBe(false);
  expect(writer.notes('CLAIM-1').filter((note) => note.marker === FLAG_MARKER)).toHaveLength(1);
});

test('a release flag note that cannot be read is not nothing, and is never written over', async () => {
  const { writer, flags } = make();
  await writer.upsertItemNote?.('REL-1', { marker: RELEASE_FLAG_MARKER, text: 'typed over by hand', actor });
  const reading = await flags?.read('REL-1');
  expect(reading?.unreadable).toBe(true);
  await expect(flags?.record?.('REL-1', step(), actor, at)).rejects.toThrow();
});

test('a release flag with no writer cannot be recorded, and one on a tracker that keeps no item notes is absent', () => {
  const { tracker } = make();
  expect(releaseFlagsOver(tracker, null)?.record).toBeUndefined();
  expect(releaseFlagsOver({}, null)).toBeNull();
});
