import { compareRank } from './rank.js';
import type { Feature } from './slice.js';
import { type Stage, stageIndex } from './stage.js';

/**
 * The upstream board's feature cards. The book (chapters 4 to 7): a request or a feature is a card
 * in Proposed, Selected and Sliced; a slice has a card of its own only from Committed on. The
 * feature's card stays in Sliced, listing the slices that are not yet committed, until none is left.
 * Pure: what is read, and from where, is the server's.
 */

/** The three columns of the board's discovery section that hold feature cards, by the stage that stands for each. */
export const DISCOVERY_COLUMNS = ['proposed', 'being-sliced', 'sliced'] as const;
export type DiscoveryColumn = (typeof DISCOVERY_COLUMNS)[number];

/**
 * The discovery column a stage is drawn in, or null from committed on. Backlog (the tracker says
 * no more than "not ready") is with what has been asked for.
 */
export function discoveryColumnOf(stage: Stage): DiscoveryColumn | null {
  if (stage === 'backlog' || stage === 'proposed') return 'proposed';
  if (stage === 'being-sliced' || stage === 'sliced') return stage;
  return null;
}

/** The most feature cards one answer carries; the rest are counted. The tracker's own list is no longer. */
export const MAX_FEATURE_CARDS = 200;
/** The most uncommitted slices one feature card lists; the rest are counted on it. */
export const MAX_FEATURE_CARD_SLICES = 20;

/** What the placing needs to know of a slice: where it is, whose it is and where it stands in the order. */
export interface PlacedSlice {
  key: string;
  stage: Stage;
  featureKey: string | null;
  rank: string | null;
}

export interface FeatureToPlace {
  feature: Feature;
  /** How many slices the feature has in all, at any stage and for any team. */
  slices: number;
}

export interface PlacedFeature<S extends PlacedSlice> {
  feature: Feature;
  /** The column it is drawn in. */
  stage: DiscoveryColumn;
  /**
   * What put it there: `feature` is the feature's own stage (or a slice of it in Sliced agreeing
   * with it); `slices` is its slices alone, because the tracker could not say where the feature stands.
   */
  basis: 'feature' | 'slices';
  /** Its slices that are not yet committed, in order, as many as a card lists. */
  slices: S[];
  /** How many such slices there are in all. */
  sliceCount: number;
  /** How many more than are listed. */
  slicesMore: number;
}

export interface PlacedFeatures<S extends PlacedSlice> {
  /** In column order, then in the order of each feature's best-ranked slice not yet committed, then by key. */
  cards: PlacedFeature<S>[];
  /** The keys of the slices that are on a card: they are not drawn again as cards of their own. */
  onCards: Set<string>;
  /** Features read that could not be placed: nothing says where they stand and they have no slice to say it. */
  unplaced: number;
  /** Cards left out for the cap, never silently. */
  cut: number;
  /** How many features are in Selected, counted before any cut: what the limit on Selected is held against. */
  selected: number;
}

const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

const furthest = (columns: DiscoveryColumn[]): DiscoveryColumn | null =>
  columns.reduce<DiscoveryColumn | null>(
    (best, one) =>
      best === null || DISCOVERY_COLUMNS.indexOf(one) > DISCOVERY_COLUMNS.indexOf(best) ? one : best,
    null,
  );

/**
 * Which feature cards the board draws, where, and which slices they hold.
 *
 * A feature with no slice committed is where its own stage says (Proposed or Selected). A feature
 * with a slice in Sliced is in Sliced: the card stays there for as long as one of its slices is not
 * committed, though others are, and leaves when none is left. With no stage of its own a feature
 * takes the furthest of its slices not yet committed. A feature none of this can place, with no
 * slice, is counted and never guessed. A feature that has slices but none in the view (all out, or
 * all another team's) is no card: the board is the view's.
 *
 * A slice not yet committed that is on no card (its feature has moved on, or is not read, or it has
 * none) is a request card of its own: nothing is lost by this.
 */
export function placeFeatureCards<S extends PlacedSlice>(
  listed: readonly FeatureToPlace[],
  slices: readonly S[],
  options: { cap: number; sliceCap?: number },
): PlacedFeatures<S> {
  const sliceCap = options.sliceCap ?? MAX_FEATURE_CARD_SLICES;
  const committedFrom = stageIndex('committed');
  const byFeature = new Map<string, S[]>();
  for (const slice of slices) {
    if (slice.featureKey === null) continue;
    const held = byFeature.get(slice.featureKey) ?? [];
    held.push(slice);
    byFeature.set(slice.featureKey, held);
  }
  const placed: PlacedFeature<S>[] = [];
  let unplaced = 0;
  for (const { feature, slices: total } of listed) {
    const mine = byFeature.get(feature.key) ?? [];
    // Sliced somewhere else, or out: it is not for this view to draw.
    if (total > 0 && mine.length === 0) continue;
    const left = mine
      .filter((slice) => discoveryColumnOf(slice.stage) !== null)
      .sort((a, b) => compareRank(a.rank, b.rank) || byKey(a.key, b.key));
    const committed = mine.some((slice) => stageIndex(slice.stage) >= committedFrom);
    const own = feature.stage === undefined ? null : discoveryColumnOf(feature.stage);
    const fromSlices = furthest(left.flatMap((slice) => discoveryColumnOf(slice.stage) ?? []));
    let column: DiscoveryColumn | null;
    let basis: 'feature' | 'slices' = 'slices';
    if (left.some((slice) => slice.stage === 'sliced')) {
      column = 'sliced';
      if (own === 'sliced') basis = 'feature';
    } else if (committed) {
      column = null;
    } else if (own !== null) {
      // An epic still at Proposed or Backlog with a slice already selected is in Selected: the
      // furthest of the two, so the limit on Selected is held against what is there.
      column = furthest([own, ...(fromSlices === null ? [] : [fromSlices])]);
      basis = column === own ? 'feature' : 'slices';
    } else {
      column = fromSlices;
      // A feature past discovery by its own stage, with nothing to say otherwise, is not for this board.
      if (column === null && feature.stage === undefined && mine.length === 0) unplaced += 1;
    }
    if (column === null) continue;
    placed.push({
      feature,
      stage: column,
      basis,
      slices: left.slice(0, sliceCap),
      sliceCount: left.length,
      slicesMore: Math.max(0, left.length - sliceCap),
    });
  }
  const best = (one: PlacedFeature<S>): string | null =>
    one.slices.reduce<string | null>(
      (top, slice) => (compareRank(slice.rank, top) < 0 ? slice.rank : top),
      null,
    );
  const column = (one: PlacedFeature<S>): number => DISCOVERY_COLUMNS.indexOf(one.stage);
  const shownOrder = (a: PlacedFeature<S>, b: PlacedFeature<S>): number =>
    column(a) - column(b) || compareRank(best(a), best(b)) || byKey(a.feature.key, b.feature.key);
  const selected = placed.filter((one) => one.stage === 'being-sliced').length;
  const cut = Math.max(0, placed.length - options.cap);
  // Past the cap what has gone furthest is kept, as the board does for slices.
  const kept =
    cut === 0
      ? placed
      : [...placed].sort((a, b) => column(b) - column(a) || shownOrder(a, b)).slice(0, options.cap);
  const cards = [...kept].sort(shownOrder);
  const onCards = new Set(cards.flatMap((card) => card.slices.map((slice) => slice.key)));
  return { cards, onCards, unplaced, cut, selected };
}
