import type { BoardCard, Stage, UpstreamCard, UpstreamResponse } from '@rangefinder-dev/core/model';
import { card as boardCard, quote } from './board-fixtures';

/** A card as the upstream board has it: with a rank, which is none unless one is given. */
export const card = (
  key: string,
  stage: Stage,
  over: Partial<BoardCard> & { rank?: string | null } = {},
): UpstreamCard => ({
  ...boardCard(key, stage, over),
  rank: over.rank ?? null,
});

export const done = { key: 'DONE', title: 'All out', url: null };

/** An upstream board with something in every column, and a feature whose every slice is released. */
export const upstream = (): UpstreamResponse => ({
  asOf: '2026-11-23T00:00:00.000Z',
  staleAfterDays: 3,
  releasedWithinDays: 14,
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
