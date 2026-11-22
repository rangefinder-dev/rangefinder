import { makeExample, type Plan, PlanSchema, type Slice } from '@rangefinder-dev/core';

/** A slice, a plan for it, and guidance, matching GIT_DIFF in ./diffs.ts. */
export const E1 = makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded');
export const E2 = makeExample('CLAIM-1-E2', 'nobody is signed in', 'a claim is submitted', 'it is refused');

export const SLICE: Slice = {
  key: 'CLAIM-1',
  title: 'Claim for one item',
  featureKey: null,
  stage: 'ready',
  intent: 'Let a policy holder claim for one item.',
  examples: [E1, E2],
  owningTeam: 'claims',
  updatedAt: '2026-11-22T00:00:00.000Z',
};

export const PLAN: Plan = PlanSchema.parse({
  version: 1,
  sliceKey: 'CLAIM-1',
  approach: 'Require a user on submit; save withdrawals.',
  examples: [
    { id: E1.id, hash: E1.hash },
    { id: E2.id, hash: E2.hash },
  ],
  tasks: [
    {
      id: 'T1',
      title: 'Require a user on submit',
      repo: 'insurer/claims-service',
      changes: 'submit() takes the user and refuses when there is none.',
      examples: [E1.id, E2.id],
      mergesDark: true,
      touches: ['security'],
    },
    {
      id: 'T2',
      title: 'Audit log entry on submit',
      repo: 'insurer/claims-service',
      changes: 'Write an audit entry for every submitted claim.',
      examples: [E1.id],
      mergesDark: true,
      touches: ['data'],
    },
  ],
  flag: { name: 'claims.submit', description: 'Keeps submit dark.' },
});

export const GUIDANCE = [
  { repo: 'claims-service', name: 'architecture.md', text: 'Handlers never talk to the store directly.' },
];
