import { expect, test } from 'vitest';
import { PlanSchema } from './plan.js';
import { planHash } from './plan-hash.js';

export const validPlan = () => ({
  version: 1 as const,
  sliceKey: 'CLAIM-1',
  approach: 'Add a submit-claim endpoint and a claim form in each app.',
  examples: [
    { id: 'CLAIM-1-E1', hash: '0123456789ab' },
    { id: 'CLAIM-1-E2', hash: 'ba9876543210' },
  ],
  tasks: [
    {
      id: 'T1',
      title: 'Claims table',
      repo: 'insurer/claims-service',
      changes: 'New table',
      examples: ['CLAIM-1-E1'],
      mergesDark: true,
      touches: ['data' as const],
    },
    {
      id: 'T2',
      title: 'Claim form',
      repo: 'insurer/ios-app',
      changes: 'New screen',
      examples: ['CLAIM-1-E1', 'CLAIM-1-E2'],
      mergesDark: true,
      touches: [],
    },
  ],
  interfaces: [{ name: 'POST /claims', between: ['T1', 'T2'], description: 'Submit a claim' }],
  reuses: ['existing photo picker'],
  introduces: [],
  flag: { name: 'claims.submit', description: 'Hides the claim form' },
  openQuestions: [],
});

test('a complete plan is valid', () => {
  expect(PlanSchema.parse(validPlan()).tasks).toHaveLength(2);
});
test('lists the agent leaves out default to empty, so a short plan still parses', () => {
  const { interfaces: _i, reuses: _r, introduces: _n, openQuestions: _q, ...short } = validPlan();
  const plan = PlanSchema.parse({ ...short, flag: null });
  expect(plan).toMatchObject({ interfaces: [], reuses: [], introduces: [], openQuestions: [], flag: null });
});
test('unknown versions, unknown touches and unknown keys are refused', () => {
  expect(() => PlanSchema.parse({ ...validPlan(), version: 2 })).toThrow();
  expect(() =>
    PlanSchema.parse({ ...validPlan(), tasks: [{ ...validPlan().tasks[0], touches: ['vibes'] }] }),
  ).toThrow();
  expect(() => PlanSchema.parse({ ...validPlan(), autoApprove: true })).toThrow();
});
test('size is bounded: a plan is not a place to hide a novel', () => {
  expect(() => PlanSchema.parse({ ...validPlan(), approach: 'x'.repeat(20_001) })).toThrow();
  expect(() =>
    PlanSchema.parse({
      ...validPlan(),
      tasks: Array.from({ length: 101 }, (_, i) => ({ ...validPlan().tasks[0], id: `T${i}` })),
    }),
  ).toThrow();
});
test('the hash is stable under key order and changes with content', () => {
  const a = PlanSchema.parse(validPlan());
  const reordered = PlanSchema.parse(Object.fromEntries(Object.entries(validPlan()).reverse()));
  const b = PlanSchema.parse({ ...validPlan(), approach: 'Something else.' });
  expect(planHash(a)).toMatch(/^[0-9a-f]{16}$/);
  expect(planHash(reordered)).toBe(planHash(a));
  expect(planHash(b)).not.toBe(planHash(a));
});
