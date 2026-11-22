import { expect, test } from 'vitest';
import { BlockerSchema, SliceSchema, TaskSchema } from './slice.js';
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

const slice = {
  key: 'S-1',
  title: 't',
  featureKey: null,
  stage: 'ready',
  intent: '',
  examples: [],
  owningTeam: null,
  updatedAt: null,
};
const task = { key: 'T-1', sliceKey: 'S-1', title: 't', stage: 'ready', repo: null };

test('a slice or task given without blockers has none', () => {
  expect(SliceSchema.parse(slice).blockers).toEqual([]);
  expect(TaskSchema.parse(task).blockers).toEqual([]);
});
test('a blocker is a ticket and a title, or a title alone', () => {
  const blockers = [
    { key: 'PLAT-88', title: 'Signing certificate' },
    { key: null, title: 'Flagged' },
  ];
  expect(SliceSchema.parse({ ...slice, blockers }).blockers).toEqual(blockers);
  expect(TaskSchema.parse({ ...task, blockers }).blockers).toEqual(blockers);
  expect(() => BlockerSchema.parse({ key: '', title: 't' })).toThrow();
  expect(() => BlockerSchema.parse({ title: 't' })).toThrow();
});
test('blockers are bounded in number and in length', () => {
  const one = { key: 'B-1', title: 't' };
  expect(SliceSchema.parse({ ...slice, blockers: Array(20).fill(one) }).blockers).toHaveLength(20);
  expect(() => SliceSchema.parse({ ...slice, blockers: Array(21).fill(one) })).toThrow();
  expect(() => TaskSchema.parse({ ...task, blockers: Array(21).fill(one) })).toThrow();
  expect(BlockerSchema.parse({ key: null, title: 'x'.repeat(200) }).title).toHaveLength(200);
  expect(() => BlockerSchema.parse({ key: null, title: 'x'.repeat(201) })).toThrow();
});
