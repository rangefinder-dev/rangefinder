import type {
  BoardCard,
  Stage,
  UpstreamCard,
  UpstreamFeatureCard,
  UpstreamResponse,
} from '@rangefinder-dev/core/model';
import { card as boardCard, quote } from './board-fixtures';

/** A card as the upstream board has it: with a rank, which is none unless one is given. */
export const card = (
  key: string,
  stage: Stage,
  over: Partial<BoardCard> & { rank?: string | null; team?: string | null } = {},
): UpstreamCard => ({
  ...boardCard(key, stage, over),
  rank: over.rank ?? null,
  // The claims team's, unless said: the QUOTE slices below are the sales team's.
  team: over.team === undefined ? (over.featureKey === 'QUOTE' ? 'sales' : 'claims') : over.team,
});

/** A feature as a card in Proposed, Selected or Sliced, listing the slices not yet committed. */
export const featureCard = (
  key: string,
  title: string,
  stage: UpstreamFeatureCard['stage'],
  slices: UpstreamCard[] = [],
  over: Partial<UpstreamFeatureCard> = {},
): UpstreamFeatureCard => ({
  key,
  title,
  url: null,
  stage,
  basis: 'feature',
  slices,
  sliceCount: slices.length,
  slicesMore: 0,
  ...over,
});

export const done = { key: 'DONE', title: 'All out', url: null };

/** An upstream board with a feature whose every slice is released, and nothing yet at the upstream stages before ready. */
export const upstream = (): UpstreamResponse => ({
  asOf: '2026-11-23T00:00:00.000Z',
  staleAfterDays: 3,
  releasedWithinDays: 14,
  inDelivery: { count: 7, limit: null, state: 'under' },
  features: [],
  featuresRead: 'read',
  featuresNotShown: { cut: 0, unplaced: 0 },
  cards: [
    card('OPS-7', 'backlog', { featureKey: null, feature: null, title: 'Look into the old export' }),
    card('QUOTE-2', 'ready', { featureKey: 'QUOTE', feature: quote, title: 'Pay monthly' }),
    card('CLAIM-1', 'in-build', {
      title: 'Claim with a photo',
      blockers: [{ on: 'CLAIM-14', key: 'PLAT-88', title: 'Android signing certificate' }],
      blockerCount: 1,
    }),
    card('CLAIM-5', 'in-build', { title: 'Save a claim for later', staleDays: 5 }),
    card('CLAIM-10', 'in-review', { title: 'Claim by phone' }),
    card('QUOTE-4', 'handover', { featureKey: 'QUOTE', feature: quote, title: 'Quote for a second address' }),
    card('CLAIM-3', 'in-testing', { title: 'Claim status' }),
    card('CLAIM-4', 'ready-for-release', { title: 'Claim receipt' }),
    card('CLAIM-6', 'in-release-testing', { title: 'Claim history' }),
    card('CLAIM-2', 'released', { title: 'Claim for one item' }),
    card('DONE-1', 'released', { featureKey: 'DONE', feature: done, title: 'Sign in' }),
  ],
  problems: [],
});

/**
 * The same board with ranks on most of its slices, in an order that is not the order of the keys:
 * QUOTE's best slice in flight outranks CLAIM's, DONE has nothing left in flight, and the highest
 * rank of all is on a slice with no feature.
 */
export const rankedUpstream = (): UpstreamResponse => {
  const ranks: Record<string, string> = {
    'OPS-7': '0|a:',
    'QUOTE-2': '0|c:',
    'CLAIM-1': '0|m:',
    'CLAIM-5': '0|f:',
    'QUOTE-4': '0|z:',
    'CLAIM-3': '0|k:',
    'CLAIM-2': '0|b:',
    'DONE-1': '0|0:',
  };
  const board = upstream();
  return { ...board, cards: board.cards.map((c) => ({ ...c, rank: ranks[c.key] ?? null })) };
};

/** The same board with a slice at each of the book's upstream stages: something in all seven columns. */
export const sixColumns = (): UpstreamResponse => {
  const board = upstream();
  return {
    ...board,
    cards: [
      ...board.cards,
      card('RENEW-4', 'proposed', { featureKey: 'QUOTE', feature: quote, title: 'Renew two at once' }),
      card('RENEW-3', 'being-sliced', {
        featureKey: 'QUOTE',
        feature: quote,
        title: 'Say why the price changed',
      }),
      card('CLAIM-20', 'committed', { title: 'Photos of the damage' }),
      card('QUOTE-7', 'closed', { featureKey: 'QUOTE', feature: quote, title: 'Price before email' }),
    ],
  };
};

/**
 * The book's board whole: a feature card in Proposed, in Selected and in Sliced (this one listing
 * two slices not yet committed), a request, committed slices ranked, two teams claiming, and what
 * went out. Claimed is counted team by team against a limit of one or two each.
 */
export const wholeBoard = (): UpstreamResponse => {
  const board = rankedUpstream();
  const sliceOne = card('END-1', 'sliced', {
    featureKey: 'END',
    feature: { key: 'END', title: 'Cancel a policy', url: null },
    title: 'Cancel within the cooling-off period',
    rank: '0|n:',
  });
  const sliceTwo = card('END-2', 'sliced', {
    featureKey: 'END',
    feature: { key: 'END', title: 'Cancel a policy', url: null },
    title: 'Cancel with a refund',
    rank: '0|o:',
  });
  return {
    ...board,
    features: [
      featureCard('RENEW', 'Renew a policy', 'proposed'),
      featureCard('MONTHLY', 'Pay monthly', 'being-sliced'),
      featureCard('END', 'Cancel a policy', 'sliced', [sliceOne, sliceTwo]),
    ],
    selected: { count: 1, limit: 2, suggested: true, state: 'under' },
    inDelivery: { count: 7, limit: 3, state: 'over' },
    claimed: {
      teams: [
        { team: 'claims', count: 6, limit: 2, state: 'over' },
        { team: 'sales', count: 1, limit: 1, state: 'at' },
      ],
      total: { count: 7, limit: 3, state: 'over', source: 'teams', teamsWithoutLimit: 0 },
    },
    cards: [
      ...board.cards,
      card('CLAIM-20', 'committed', { title: 'Photos of the damage', rank: '0|d:' }),
      card('CLAIM-21', 'committed', { title: 'Claim by post', rank: '0|e:' }),
    ],
  };
};
