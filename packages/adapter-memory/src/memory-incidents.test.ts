import { IncidentSchema, ToilItemSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { InMemoryTracker } from './memory-tracker.js';
import { InMemoryTrackerMoves } from './memory-tracker-moves.js';
import { InMemoryTrackerWriter } from './memory-tracker-writer.js';
import { sampleData } from './sample-data.js';

const NOW = Date.parse('2026-11-29T00:00:00.000Z');
const incident = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  title: `Incident ${key}`,
  url: null,
  stage: 'in-build' as const,
  open: true,
  closedAt: null,
  owningTeam: 'claims',
  updatedAt: '2026-11-28T00:00:00.000Z',
  ...over,
});

test('the memory tracker reads the seed’s open incidents and those closed in the last 30 days, a team’s own and those with no team; with none seeded it has no such reading', async () => {
  const tracker = new InMemoryTracker(
    {
      features: [],
      slices: [],
      tasks: [],
      incidents: [
        incident('OPS-2', { open: false, stage: 'closed', closedAt: '2026-11-20T00:00:00.000Z' }),
        incident('OPS-1'),
        incident('OPS-3', { open: false, stage: 'closed', closedAt: '2026-10-01T00:00:00.000Z' }),
        incident('OPS-4', { owningTeam: null }),
        incident('OPS-5', { owningTeam: 'sales' }),
      ],
      toil: [{ key: 'TOIL-1', title: 'Restart the queue worker', url: null, owningTeam: 'claims' }],
    },
    { now: () => NOW },
  );
  const all = await tracker.listIncidents?.({});
  expect(all?.incidents.map((one) => one.key)).toEqual(['OPS-1', 'OPS-2', 'OPS-4', 'OPS-5']);
  expect(all?.notRead).toBe(1);
  const claims = await tracker.listIncidents?.({ owningTeam: 'claims' });
  expect(claims?.incidents.map((one) => one.key)).toEqual(['OPS-1', 'OPS-2', 'OPS-4']);
  expect((await tracker.listToil?.({}))?.items.map((one) => one.key)).toEqual(['TOIL-1']);
  expect((await tracker.listToil?.({ owningTeam: 'sales' }))?.items).toEqual([]);
  const none = new InMemoryTracker({ features: [], slices: [], tasks: [] });
  expect(none.listIncidents).toBeUndefined();
  expect(none.listToil).toBeUndefined();
});

test('the sample has an open incident, two closed lately, and two toil items', async () => {
  const tracker = new InMemoryTracker(sampleData(new Date(NOW)), { now: () => NOW });
  const list = await tracker.listIncidents?.({});
  for (const one of list?.incidents ?? []) IncidentSchema.parse(one);
  expect(list?.incidents.filter((one) => one.open)).toHaveLength(1);
  expect(list?.incidents.filter((one) => !one.open)).toHaveLength(2);
  const toil = await tracker.listToil?.({});
  for (const one of toil?.items ?? []) ToilItemSchema.parse(one);
  expect(toil?.items).toHaveLength(2);
});

test('an item recognised as an incident or a toil item is that and nothing else: it is no slice, no defect and in no history; an incident comes before a toil item', async () => {
  const sample = sampleData(new Date(NOW));
  const slice = sample.slices.find((one) => one.stage === 'in-build');
  const other = sample.slices.find((one) => one.stage === 'planning');
  const defect = sample.defects?.[0];
  if (!slice || !other || !defect) throw new Error('the sample has slices and a defect');
  const tracker = new InMemoryTracker(
    {
      ...sample,
      incidents: [incident(slice.key), incident(defect.key)],
      toil: [
        { key: other.key, title: 'Toil', url: null, owningTeam: null },
        // Named as both: it is an incident, so it is not a toil item as well.
        { key: slice.key, title: 'Both', url: null, owningTeam: null },
      ],
    },
    { now: () => NOW },
  );
  const slices = (await tracker.listSlices({})).slices.map((one) => one.key);
  expect(slices).not.toContain(slice.key);
  expect(slices).not.toContain(other.key);
  expect(await tracker.getSlice(slice.key)).toBeNull();
  expect(await tracker.getSlice(other.key)).toBeNull();
  expect((await tracker.listDefects({})).defects.map((one) => one.key)).not.toContain(defect.key);
  const history = await tracker.stageHistory?.({}, { since: new Date(NOW - 365 * 24 * 3600_000) });
  const inHistory = history?.items.map((item) => item.key) ?? [];
  for (const key of [slice.key, other.key, defect.key]) expect(inHistory).not.toContain(key);
  // Its tasks go with it: they are tasks of no slice that is shown.
  expect((await tracker.listTasks(slice.key)).tasks).toEqual([]);
  expect((await tracker.listIncidents?.({}))?.incidents.map((one) => one.key).sort()).toEqual(
    [slice.key, defect.key].sort(),
  );
  expect((await tracker.listToil?.({}))?.items.map((one) => one.key)).toEqual([other.key]);
});

test('one incident or toil item is read by its key, and a note is kept on those only', async () => {
  const tracker = new InMemoryTracker(sampleData(new Date(NOW)), { now: () => NOW });
  const writer = new InMemoryTrackerWriter(tracker);
  const one = await tracker.getIncident?.('OPS-2');
  expect(IncidentSchema.parse(one)).toMatchObject({ key: 'OPS-2', open: false });
  expect(one?.openedAt).toEqual(expect.any(String));
  expect(await tracker.getIncident?.('TOIL-1')).toBeNull();
  expect(await tracker.getIncident?.('CLAIM-1')).toBeNull();
  expect((await tracker.getToilItem?.('TOIL-1'))?.key).toBe('TOIL-1');
  expect(await tracker.getToilItem?.('OPS-2')).toBeNull();
  const actor = { id: 'u1', name: 'Ana Lima', email: 'ana@example.com' };
  const note = { marker: 'incident-left-behind', text: 'Words.\n{"v":1}', actor };
  expect(await writer.upsertItemNote('CLAIM-1', note)).toBeNull();
  expect(await writer.upsertItemNote('OPS-1', note)).toEqual({ created: true, url: null });
  expect(await writer.upsertItemNote('OPS-1', { ...note, text: 'More.\n{"v":1}' })).toEqual({
    created: false,
    url: null,
  });
  expect(await tracker.getItemNote?.('OPS-1', 'incident-left-behind')).toEqual({
    text: 'More.\n{"v":1}',
    by: 'Ana Lima',
  });
  expect(await tracker.getItemNote?.('OPS-1', 'toil-occurrences')).toBeNull();
  expect(await tracker.getItemNote?.('CLAIM-1', 'incident-left-behind')).toBeNull();
  // A note on an incident is never a slice's note.
  expect(await tracker.getNote('OPS-1', 'incident-left-behind')).toBeNull();
});

test('a sample incident says when it was opened, from the seed: before it last changed and before it closed, moved with the sample\u2019s days, and the same after the incident is moved', async () => {
  const seed = sampleData(new Date(NOW));
  for (const one of seed.incidents ?? []) {
    expect(one.openedAt, one.key).toEqual(expect.any(String));
    expect(Date.parse(one.openedAt ?? '')).toBeLessThan(Date.parse(one.closedAt ?? one.updatedAt ?? ''));
  }
  // Dated with the sample: six days on, each was opened six days later.
  const plain = sampleData(new Date(Date.parse('2026-11-23T00:00:00.000Z')));
  const opened = (from: typeof seed, key: string) =>
    Date.parse(from.incidents?.find((one) => one.key === key)?.openedAt ?? '');
  expect(opened(seed, 'OPS-1') - opened(plain, 'OPS-1')).toBe(6 * 24 * 3600_000);
  const tracker = new InMemoryTracker(seed, { now: () => NOW });
  const before = (await tracker.getIncident?.('OPS-1'))?.openedAt;
  expect(before).toBe(seed.incidents?.find((one) => one.key === 'OPS-1')?.openedAt);
  await new InMemoryTrackerMoves(tracker).moveToStage('OPS-1', { stage: 'closed' }, {
    authorization: async () => 'x',
  } as never);
  const after = await tracker.getIncident?.('OPS-1');
  expect(after?.open).toBe(false);
  expect(after?.openedAt).toBe(before);
  // An incident seeded with no opened time has none: it is never made up.
  const bare = new InMemoryTracker({ features: [], slices: [], tasks: [], incidents: [incident('OPS-9')] });
  expect((await bare.getIncident?.('OPS-9'))?.openedAt ?? null).toBeNull();
});
