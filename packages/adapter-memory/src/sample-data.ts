import { type Feature, makeExample, type Slice, type Task } from '@rangefinder-dev/core';

export interface TrackerSeed {
  features: Feature[];
  slices: Slice[];
  tasks: Task[];
}

/**
 * The running example from "More Waste, Less Speed": an insurer launching home contents
 * insurance through a new mobile app. Invented, so a demo carries nothing from a real team.
 */
export function sampleData(): TrackerSeed {
  const features: Feature[] = [
    { key: 'QUOTE', title: 'Get a quote and buy', url: null },
    { key: 'CLAIM', title: 'Make a claim', url: null },
    { key: 'RENEW', title: 'Renew a policy', url: null },
  ];

  const slices: Slice[] = [
    {
      key: 'QUOTE-1',
      title: 'Quote and buy for one address, paid by card',
      featureKey: 'QUOTE',
      stage: 'released',
      intent: 'A customer can get a price for contents cover at one address and buy it by card.',
      // The sample is plain sentences: with no blocks, a page shows the intent text as it is.
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-1-E1',
          'a customer with a valid address and a contents value',
          'they ask for a quote',
          'they see a price and can buy the policy by card',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-02T03:10:00.000Z',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-1',
      title: 'Claim for one item with a photo of the receipt',
      featureKey: 'CLAIM',
      stage: 'in-build',
      intent:
        'A policy holder can claim for a single lost or damaged item by photographing the receipt. ' +
        'The claims team assesses it by hand and pays through the existing process. Needed by pilot start.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-1-E1',
          'a policy holder with an active policy',
          'they submit a claim for one item with a photo of the receipt',
          'the claim is recorded and appears in the claims team queue',
        ),
        makeExample(
          'CLAIM-1-E2',
          'a policy holder submitting a claim',
          'the photo cannot be read',
          'they are asked to take it again and nothing is submitted',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-20T22:45:00.000Z',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-2',
      title: 'See the status of a claim, with automatic approval of small claims',
      featureKey: 'CLAIM',
      stage: 'ready',
      intent: 'A policy holder can see where their claim is. Small claims are approved without a person.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-2-E1',
          'a policy holder with a submitted claim',
          'they open the claim',
          'they see whether it is received, being assessed, approved or paid',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-19T01:20:00.000Z',
      // Automatic approval needs the claims history, and that is still an open question in OPS-7.
      blockers: [{ key: 'OPS-7', title: 'Look into the old claims system export', url: null }],
      url: null,
    },
    {
      key: 'QUOTE-2',
      title: 'Quote and buy with a monthly payment option',
      featureKey: 'QUOTE',
      stage: 'ready',
      intent: 'A customer can choose to pay monthly instead of once a year.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-2-E1',
          'a customer with a quote',
          'they choose to pay monthly',
          'they see the monthly amount and the first payment date before buying',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-18T05:00:00.000Z',
      blockers: [],
      url: null,
    },
    {
      key: 'OPS-7',
      title: 'Look into the old claims system export',
      featureKey: null,
      stage: 'backlog',
      intent: '',
      intentBlocks: [],
      examples: [],
      owningTeam: null,
      updatedAt: '2026-11-10T00:30:00.000Z',
      blockers: [],
      url: null,
    },
  ];

  const tasks: Task[] = [
    {
      key: 'CLAIM-11',
      sliceKey: 'CLAIM-1',
      title: 'Data change: claims table',
      stage: 'ready-for-release',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-12',
      sliceKey: 'CLAIM-1',
      title: 'Backend change: submit claim endpoint',
      stage: 'in-testing',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-13',
      sliceKey: 'CLAIM-1',
      title: 'iOS change: claim form and photo',
      stage: 'in-review',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-14',
      sliceKey: 'CLAIM-1',
      title: 'Android change: claim form and photo',
      stage: 'in-build',
      repo: 'insurer/android-app',
      // Waiting on another team's ticket, in a project this team does not own.
      blockers: [{ key: 'PLAT-88', title: 'Android signing certificate for the pilot build', url: null }],
      url: null,
    },
    {
      key: 'QUOTE-11',
      sliceKey: 'QUOTE-1',
      title: 'Quote and payment',
      stage: 'released',
      repo: 'insurer/quote-service',
      blockers: [],
      url: null,
    },
  ];

  return { features, slices, tasks };
}
