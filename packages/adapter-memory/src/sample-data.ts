import { type Defect, type Feature, makeExample, type Slice, type Task } from '@rangefinder-dev/core';
import type { MemoryNote } from './memory-store.js';

export interface TrackerSeed {
  features: Feature[];
  slices: Slice[];
  tasks: Task[];
  /** Absent, the tracker has no defects. */
  defects?: Defect[];
  /**
   * Notes already on tickets when the tracker starts, as the writer would have left them. Absent,
   * there are none: the sample data has none unless whoever composes it adds some.
   */
  notes?: MemoryNote[];
}

/**
 * The day the sample was written as of. Every time in it is so long before this moment: that is
 * what makes one slice stale and another fresh, one release recent and another not.
 */
export const SAMPLE_TODAY = Date.parse('2026-11-23T00:00:00.000Z');

/**
 * The running example from "More Waste, Less Speed": an insurer launching home contents
 * insurance through a new mobile app. Invented, so a demo carries nothing from a real team.
 *
 * Given `today`, every slice's time is moved to be as long before it as it was written before
 * SAMPLE_TODAY, so that a demo shows the same stale and recently released work whatever the real
 * date is. Without it (or with a date that is none) the times are as written, for tests.
 *
 * Each slice carries a rank, written the way Jira writes its own, and the ranks do not follow the
 * keys: the order of commitment on the Upstream board is then plainly not the order of the keys.
 */
export function sampleData(today?: Date, options: { groupedSlice?: boolean } = {}): TrackerSeed {
  const seed = writtenSample();
  if (options.groupedSlice === true) addGroupedSlice(seed);
  const moved = today === undefined ? Number.NaN : today.getTime() - SAMPLE_TODAY;
  if (Number.isNaN(moved) || moved === 0) return seed;
  for (const dated of [...seed.slices, ...(seed.defects ?? [])]) {
    if (dated.updatedAt !== null) {
      dated.updatedAt = new Date(Date.parse(dated.updatedAt) + moved).toISOString();
    }
  }
  return seed;
}

/**
 * One more slice, of the kind a tracker that shows one story per platform as one slice gives: it
 * is shown from three stories, each of them a task of it, and stands where the least advanced
 * stands. Only added when asked for, so that a demo can show such a slice being moved; the
 * sample is otherwise exactly what it was.
 */
function addGroupedSlice(seed: TrackerSeed): void {
  const title = 'See a claim change status as it happens';
  seed.slices.push({
    key: 'CLAIM-30',
    title,
    featureKey: 'CLAIM',
    stage: 'ready',
    intent: 'A policy holder watching a claim sees its status change without reloading, on every platform.',
    intentBlocks: [],
    examples: [
      makeExample(
        'CLAIM-30-E1',
        'a policy holder with a claim open on their screen',
        'the claim is approved',
        'the screen says so within a minute, without being reloaded',
      ),
    ],
    owningTeam: 'claims',
    updatedAt: '2026-11-20T02:00:00.000Z',
    blockers: [],
    url: null,
    rank: '0|i0002f:',
    grouped: { from: ['CLAIM-30', 'CLAIM-31', 'CLAIM-32'] },
  });
  const story = { sliceKey: 'CLAIM-30', blockers: [], url: null };
  seed.tasks.push(
    { ...story, key: 'CLAIM-30', title: `[iOS] ${title}`, stage: 'ready', repo: 'insurer/ios-app' },
    { ...story, key: 'CLAIM-31', title: `[And] ${title}`, stage: 'ready', repo: 'insurer/android-app' },
    // Ahead of the others: a move of the slice forward to a stage it has passed leaves it as it is.
    { ...story, key: 'CLAIM-32', title: `[Web] ${title}`, stage: 'in-review', repo: 'insurer/web-app' },
  );
}

function writtenSample(): TrackerSeed {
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
      rank: '0|hzzzzb:',
      grouped: null,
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
      rank: '0|i0001j:',
      grouped: null,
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
      rank: '0|i00027:',
      grouped: null,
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
      rank: '0|i0001r:',
      grouped: null,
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
      rank: '0|i0002f:',
      grouped: null,
    },
    {
      key: 'CLAIM-3',
      title: 'Add more photos to a claim after submitting it',
      featureKey: 'CLAIM',
      stage: 'in-review',
      intent: 'A policy holder can add photos to a claim they have already submitted, until it is assessed.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-3-E1',
          'a policy holder with a submitted claim that is not yet assessed',
          'they add a photo',
          'the photo appears on the claim in the claims team queue',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-21T04:15:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0001b:',
      grouped: null,
    },
    {
      key: 'CLAIM-4',
      title: 'Confirm a submitted claim by email',
      featureKey: 'CLAIM',
      stage: 'in-testing',
      intent: 'A policy holder gets an email with their claim reference as soon as the claim is recorded.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-4-E1',
          'a policy holder who has just submitted a claim',
          'the claim is recorded',
          'they receive an email with the claim reference',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-22T01:05:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0000v:',
      grouped: null,
    },
    {
      key: 'CLAIM-5',
      title: 'Withdraw a claim before it is assessed',
      featureKey: 'CLAIM',
      stage: 'handover',
      intent:
        'A policy holder can withdraw a claim they made by mistake, as long as nobody has started assessing it.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-5-E1',
          'a policy holder with a submitted claim that is not yet assessed',
          'they withdraw it',
          'the claim leaves the claims team queue and is marked withdrawn',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-21T23:40:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i00013:',
      grouped: null,
    },
    {
      key: 'QUOTE-3',
      title: 'See what the price is made up of before buying',
      featureKey: 'QUOTE',
      stage: 'ready-for-release',
      intent: 'A customer can see how the price of their quote breaks down before they decide to buy.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-3-E1',
          'a customer with a quote',
          'they open the price',
          'they see the cover, the excess and the tax that make it up',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-22T06:30:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0000n:',
      grouped: null,
    },
    {
      key: 'QUOTE-4',
      title: 'Apply a discount code when buying',
      featureKey: 'QUOTE',
      stage: 'ready-for-release',
      intent: 'A customer can enter a discount code before paying and see the lower price.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-4-E1',
          'a customer with a quote and a valid discount code',
          'they enter the code',
          'they see the reduced price before buying',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-21T02:20:00.000Z',
      // Built and tested, but the terms a customer agrees to are not yet signed off.
      blockers: [{ key: 'LEGAL-4', title: 'Agree the wording of the discount terms', url: null }],
      url: null,
      rank: '0|i0000f:',
      grouped: null,
    },
    {
      key: 'QUOTE-5',
      title: 'Save a quote and come back to it',
      featureKey: 'QUOTE',
      // Handed to the release owner, and being tested with the rest of the next release.
      stage: 'in-release-testing',
      intent: 'A customer can save a quote and return to it within thirty days at the same price.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-5-E1',
          'a customer with a saved quote less than thirty days old',
          'they open it again',
          'they see the same price and can buy the policy',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-21T05:10:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i00007:',
      grouped: null,
    },
    {
      key: 'QUOTE-6',
      title: 'Email a copy of the policy after buying',
      featureKey: 'QUOTE',
      // Released six days before SAMPLE_TODAY: still recent, where QUOTE-1 is three weeks out and
      // past the default fourteen days.
      stage: 'released',
      intent: 'A customer who buys a policy is sent a copy of it by email straight away.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-6-E1',
          'a customer who has just bought a policy',
          'the payment is taken',
          'they are sent the policy document by email',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-17T04:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|hzzzzj:',
      grouped: null,
    },
    {
      key: 'RENEW-1',
      title: 'Remind a customer by email thirty days before renewal',
      featureKey: 'RENEW',
      stage: 'ready',
      intent:
        'A customer is told by email, thirty days ahead, that their policy is about to renew and at what price.',
      intentBlocks: [],
      examples: [
        makeExample(
          'RENEW-1-E1',
          'a customer whose policy renews in thirty days',
          'the daily reminder run happens',
          'they receive an email with the renewal date and price',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-20T03:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0001z:',
      grouped: null,
    },
    {
      key: 'RENEW-2',
      title: 'Renew at the same price with one tap',
      featureKey: 'RENEW',
      stage: 'backlog',
      intent:
        'A customer whose price has not changed can renew from the reminder without filling anything in.',
      intentBlocks: [],
      examples: [
        makeExample(
          'RENEW-2-E1',
          'a customer with a renewal reminder and an unchanged price',
          'they choose to renew',
          'the policy is renewed and they see the new end date',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-09T05:45:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002n:',
      grouped: null,
    },
    // The book's upstream stages, one slice at each, so the Upstream board shows all six columns.
    {
      key: 'CLAIM-20',
      title: 'Upload photos of the damage with a claim',
      featureKey: 'CLAIM',
      // Sliced, sized and funded, and not yet ready for the team to start.
      stage: 'committed',
      intent: 'A policy holder can add photos of what was damaged when they make a claim.',
      intentBlocks: [],
      examples: [
        makeExample(
          'CLAIM-20-E1',
          'a policy holder making a claim',
          'they add two photos',
          'the photos are kept with the claim and the assessor can see them',
        ),
      ],
      owningTeam: 'claims',
      updatedAt: '2026-11-16T02:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002b:',
      grouped: null,
    },
    {
      key: 'RENEW-3',
      title: 'Tell a customer why their renewal price changed',
      featureKey: 'RENEW',
      // The slicing conversation is under way: no examples and no estimate yet.
      stage: 'being-sliced',
      intent: 'A customer whose price has gone up or down is told the main reason in plain words.',
      intentBlocks: [],
      examples: [],
      owningTeam: 'sales',
      updatedAt: '2026-11-12T04:30:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002r:',
      grouped: null,
    },
    {
      key: 'RENEW-4',
      title: 'Renew two policies at once',
      featureKey: 'RENEW',
      // Asked for, and nothing has been promised.
      stage: 'proposed',
      intent: '',
      intentBlocks: [],
      examples: [],
      owningTeam: 'sales',
      updatedAt: '2026-11-05T01:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|i0002v:',
      grouped: null,
    },
    {
      key: 'QUOTE-7',
      title: 'Show the price before asking for an email address',
      featureKey: 'QUOTE',
      // Released, and since reviewed against what was expected, ten days before SAMPLE_TODAY.
      stage: 'closed',
      intent: 'A customer sees their price without first giving an email address.',
      intentBlocks: [],
      examples: [
        makeExample(
          'QUOTE-7-E1',
          'a customer who has answered the questions',
          'they ask for the price',
          'they see it without being asked for an email address',
        ),
      ],
      owningTeam: 'sales',
      updatedAt: '2026-11-13T03:00:00.000Z',
      blockers: [],
      url: null,
      rank: '0|hzzzzf:',
      grouped: null,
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
    {
      key: 'CLAIM-6',
      sliceKey: 'CLAIM-3',
      title: 'Backend change: attach a photo to a claim',
      stage: 'ready-for-release',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-7',
      sliceKey: 'CLAIM-3',
      title: 'iOS change: add a photo from the claim screen',
      stage: 'in-review',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-8',
      sliceKey: 'CLAIM-4',
      title: 'Backend change: send the confirmation email',
      stage: 'in-testing',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-9',
      sliceKey: 'CLAIM-4',
      title: 'Email wording and layout for the confirmation',
      stage: 'ready-for-release',
      repo: 'insurer/claims-service',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-10',
      sliceKey: 'CLAIM-5',
      title: 'iOS change: withdraw button on the claim screen',
      stage: 'handover',
      repo: 'insurer/ios-app',
      // Handed over, but there is nothing to test it on yet.
      blockers: [{ key: 'TEST-12', title: 'Test devices for the pilot', url: null }],
      url: null,
    },
    {
      key: 'QUOTE-31',
      sliceKey: 'QUOTE-3',
      title: 'iOS change: price breakdown screen',
      stage: 'ready-for-release',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-32',
      sliceKey: 'QUOTE-3',
      title: 'Android change: price breakdown screen',
      stage: 'ready-for-release',
      repo: 'insurer/android-app',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-41',
      sliceKey: 'QUOTE-4',
      title: 'iOS change: discount code field at checkout',
      stage: 'ready-for-release',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-51',
      sliceKey: 'QUOTE-5',
      title: 'Backend change: keep a quote for thirty days',
      stage: 'in-release-testing',
      repo: 'insurer/quote-service',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-52',
      sliceKey: 'QUOTE-5',
      title: 'iOS change: saved quotes screen',
      stage: 'in-release-testing',
      repo: 'insurer/ios-app',
      blockers: [],
      url: null,
    },
    {
      key: 'QUOTE-61',
      sliceKey: 'QUOTE-6',
      title: 'Backend change: send the policy email',
      stage: 'released',
      repo: 'insurer/quote-service',
      blockers: [],
      url: null,
    },
  ];

  // The Team board's rows by kind of work: one to fix first, one that can wait its turn, and one
  // raised in release testing with no team, which is the defect that must not vanish. The last two
  // are the Release board's: one found in release testing and fixed, back with the release owner,
  // and one that waits to go out.
  const defects: Defect[] = [
    {
      key: 'CLAIM-70',
      title: 'Receipt photo upload fails on a slow connection',
      stage: 'in-build',
      url: null,
      priority: 'Highest',
      urgent: true,
      owningTeam: 'claims',
      updatedAt: '2026-11-22T04:20:00.000Z',
      blockers: [],
      featureKey: 'CLAIM',
    },
    {
      key: 'CLAIM-71',
      title: 'Claim status shows the wrong date after midnight',
      stage: 'ready',
      url: null,
      priority: 'Medium',
      urgent: false,
      owningTeam: null,
      updatedAt: '2026-11-21T01:00:00.000Z',
      blockers: [],
      featureKey: null,
    },
    {
      key: 'QUOTE-70',
      title: 'Quote total is rounded down, not to the nearest cent',
      stage: 'ready',
      url: null,
      priority: 'Low',
      urgent: false,
      owningTeam: 'sales',
      updatedAt: '2026-11-17T23:30:00.000Z',
      blockers: [{ key: 'LEGAL-4', title: 'Agree the wording of the discount terms', url: null }],
      featureKey: 'QUOTE',
    },
    {
      key: 'CLAIM-72',
      title: 'Claim confirmation email is sent twice',
      stage: 'in-release-testing',
      url: null,
      priority: 'High',
      urgent: true,
      owningTeam: 'claims',
      updatedAt: '2026-11-22T09:10:00.000Z',
      blockers: [],
      featureKey: 'CLAIM',
    },
    {
      key: 'QUOTE-71',
      title: 'Postcode with a trailing space is refused',
      stage: 'ready-for-release',
      url: null,
      priority: 'Medium',
      urgent: false,
      owningTeam: 'sales',
      updatedAt: '2026-11-20T02:45:00.000Z',
      blockers: [],
      featureKey: 'QUOTE',
    },
  ];

  return { features, slices, tasks, defects };
}
