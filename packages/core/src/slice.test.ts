import { expect, test } from 'vitest';
import { SliceSchema } from './slice.js';
import { StageSchema } from './stage.js';

test('a slice with no examples and no feature is valid', () => {
  const s = SliceSchema.parse({
    key: 'S-1',
    title: 't',
    featureKey: null,
    stage: 'ready',
    intent: '',
    examples: [],
    owningTeam: null,
    updatedAt: '2026-11-22T00:00:00.000Z',
  });
  expect(s.examples).toEqual([]);
});
test('an unknown stage is rejected', () => {
  expect(() => StageSchema.parse('in dev')).toThrow();
});
test('updatedAt must be an ISO date-time', () => {
  expect(() =>
    SliceSchema.parse({
      key: 'S-1',
      title: 't',
      featureKey: null,
      stage: 'ready',
      intent: '',
      examples: [],
      owningTeam: null,
      updatedAt: 'yesterday',
    }),
  ).toThrow();
});
