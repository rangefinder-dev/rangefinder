import { compareRank } from './rank.js';
import type { Feature } from './slice.js';
import { type Stage, stageIndex } from './stage.js';

/**
 * The upstream board's feature cards. The book (chapters 4 to 7): a request or a feature is a card
 * in Proposed and Selected, and in those two only. When a feature is sliced its card leaves the
 * board, and each of its slices has a card of its own in Sliced, naming its feature; a slice that
 * is committed moves on to Committed. Pure: what is read, and from where, is the server's.
 */

/** The three columns of the board's discovery section that a request or a slice can be in before it is committed. */
export const DISCOVERY_COLUMNS = ['proposed', 'being-sliced', 'sliced'] as const;
export type DiscoveryColumn = (typeof DISCOVERY_COLUMNS)[number];

/** The two columns that hold a feature's card, and requests: nothing sliced is a feature card. */
export const FEATURE_COLUMNS = ['proposed', 'being-sliced'] as const;
export type FeatureColumn = (typeof FEATURE_COLUMNS)[number];

/**
 * The discovery column a stage is drawn in, or null from committed on. Backlog (the tracker says
 * no more than "not ready") is with what has been asked for.
 */
export function discoveryColumnOf(stage: Stage): DiscoveryColumn | null {
  if (stage === 'backlog' || stage === 'proposed') return 'proposed';
  if (stage === 'being-sliced' || stage === 'sliced') return stage;
  return null;
}

/**
 * The column a feature card, or a request, can be in: Proposed or Selected. A stage from Sliced on
 * is null: a feature at it has been sliced and is not a card, and its slices are cards of their own.
 */
export function featureColumnOf(stage: Stage): FeatureColumn | null {
  const column = discoveryColumnOf(stage);
  return column === 'sliced' || column === null ? null : column;
}

/** The most feature cards one answer carries; the rest are counted. The tracker's own list is no longer. */
export const MAX_FEATURE_CARDS = 200;
/** The most requests (slices still in Proposed or Selected) one feature card lists; the rest are counted on it. */
export const MAX_FEATURE_CARD_SLICES = 20;

/** What the placing needs to know of a slice: where it is, whose it is and where it stands in the order. */
export interface PlacedSlice {
  key: string;
  stage: Stage;
  featureKey: string | null;
  rank: string | null;
  /** The owning team, or null when the tracker has none: such a slice is shown, marked, never hidden. */
  team?: string | null;
}

export interface FeatureToPlace {
  feature: Feature;
  /** How many slices the feature has in all, at any stage and for any team. */
  slices: number;
}

export interface PlacedFeature<S extends PlacedSlice> {
  feature: Feature;
  /** The column it is drawn in. */
  stage: FeatureColumn;
  /**
   * What put it there: `feature` is the feature's own stage; `slices` is its slices alone, because
   * the tracker could not say where the feature stands.
   */
  basis: 'feature' | 'slices';
  /** Its slices still in Proposed or Selected, in order, as many as a card lists. */
  slices: S[];
  /** How many such slices there are in all. */
  sliceCount: number;
  /** How many more than are listed. */
  slicesMore: number;
  /** It has slices in this view and none of them has an owning team: the card says so, and says to set one in the tracker. */
  unowned: boolean;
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

const furthest = (columns: FeatureColumn[]): FeatureColumn | null =>
  columns.reduce<FeatureColumn | null>(
    (best, one) =>
      best === null || FEATURE_COLUMNS.indexOf(one) > FEATURE_COLUMNS.indexOf(best) ? one : best,
    null,
  );

/**
 * Which feature cards the board draws, where, and which slices they hold.
 *
 * A feature with no slice sliced is where its own stage says (Proposed or Selected), or, with no
 * stage of its own, where the furthest of its slices says. A feature with any slice in Sliced or
 * later, or whose own stage is Sliced or later, is sliced: it has no card, and each of its slices in
 * Sliced is a card of its own. A feature none of this can place, with no slice, is counted and never
 * guessed. A feature that has slices but none in the view (all out, or all another team's) is no
 * card: the board is the view's. A slice with no owning team at all is not another team's: the
 * view carries it, and a feature whose slices all have none keeps its card, flagged `unowned`.
 *
 * A slice still in Proposed or Selected, under a feature with a card, is listed on that card. One
 * that is on no card (its feature has been sliced, or is not read, or it has none) is a request card
 * of its own: nothing is lost by this.
 */
export function placeFeatureCards<S extends PlacedSlice>(
  listed: readonly FeatureToPlace[],
  slices: readonly S[],
  options: { cap: number; sliceCap?: number },
): PlacedFeatures<S> {
  const sliceCap = options.sliceCap ?? MAX_FEATURE_CARD_SLICES;
  const slicedFrom = stageIndex('sliced');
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
      .filter((slice) => featureColumnOf(slice.stage) !== null)
      .sort((a, b) => compareRank(a.rank, b.rank) || byKey(a.key, b.key));
    // Sliced: a slice of it is sliced or further on, or the feature itself says so.
    const sliced =
      mine.some((slice) => stageIndex(slice.stage) >= slicedFrom) ||
      (feature.stage !== undefined && discoveryColumnOf(feature.stage) === 'sliced');
    const own = feature.stage === undefined ? null : featureColumnOf(feature.stage);
    const fromSlices = furthest(left.flatMap((slice) => featureColumnOf(slice.stage) ?? []));
    let column: FeatureColumn | null;
    let basis: 'feature' | 'slices' = 'slices';
    if (sliced) {
      column = null;
      // Marked sliced and with no slice anywhere: nothing here says where it stands. Counted and said.
      if (mine.length === 0) unplaced += 1;
    } else if (own !== null) {
      // An epic still at Proposed or Backlog with a slice already selected is in Selected: the
      // furthest of the two, so the limit on Selected is held against what is there.
      column = furthest([own, ...(fromSlices === null ? [] : [fromSlices])]);
      basis = column === own ? 'feature' : 'slices';
    } else {
      column = fromSlices;
      // Nor is one with no stage the board can read. Either way it is counted and said, never dropped.
      if (column === null && mine.length === 0) unplaced += 1;
    }
    if (column === null) continue;
    placed.push({
      feature,
      stage: column,
      basis,
      slices: left.slice(0, sliceCap),
      sliceCount: left.length,
      slicesMore: Math.max(0, left.length - sliceCap),
      unowned: mine.length > 0 && mine.every((slice) => slice.team === null),
    });
  }
  const best = (one: PlacedFeature<S>): string | null =>
    one.slices.reduce<string | null>(
      (top, slice) => (compareRank(slice.rank, top) < 0 ? slice.rank : top),
      null,
    );
  const column = (one: PlacedFeature<S>): number => FEATURE_COLUMNS.indexOf(one.stage);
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
