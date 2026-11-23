import type { UpstreamResponse } from '@rangefinder-dev/core/model';
import { card, quote } from './board-fixtures';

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
