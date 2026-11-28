import { IncidentSchema, ToilItemSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { InMemoryTracker } from './memory-tracker.js';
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
