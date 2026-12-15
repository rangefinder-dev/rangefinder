import { describe, expect, test } from 'vitest';
import type { Stage } from './stage.js';
import {
  discoveryColumnOf,
  featureColumnOf,
  MAX_FEATURE_CARD_SLICES,
  type PlacedSlice,
  placeFeatureCards,
} from './upstream-features.js';

const feature = (key: string, stage?: Stage) => ({
  feature: { key, title: `Feature ${key}`, url: null, ...(stage ? { stage } : {}) },
});
const slice = (
  key: string,
  stage: Stage,
  featureKey: string | null,
  rank: string | null = null,
): PlacedSlice => ({
  key,
  stage,
  featureKey,
  rank,
});

describe('the discovery column a stage belongs to', () => {
  test('backlog is with proposed; selected and sliced are their own; nothing from committed on is discovery', () => {
    expect(discoveryColumnOf('backlog')).toBe('proposed');
    expect(discoveryColumnOf('proposed')).toBe('proposed');
    expect(discoveryColumnOf('being-sliced')).toBe('being-sliced');
    expect(discoveryColumnOf('sliced')).toBe('sliced');
    for (const stage of ['committed', 'ready', 'in-build', 'released', 'closed'] as const) {
      expect(discoveryColumnOf(stage)).toBeNull();
    }
  });
});

describe('the column a feature card can be in', () => {
  test('only Proposed and Selected: a feature is sliced when its slices are in Sliced, and its card is gone', () => {
    expect(featureColumnOf('backlog')).toBe('proposed');
    expect(featureColumnOf('proposed')).toBe('proposed');
    expect(featureColumnOf('being-sliced')).toBe('being-sliced');
    for (const stage of ['sliced', 'committed', 'in-build', 'released', 'closed'] as const) {
      expect(featureColumnOf(stage)).toBeNull();
    }
  });
});

describe('placing the feature cards', () => {
  const place = (
    features: ReturnType<typeof feature>[],
    slices: PlacedSlice[],
    more: Partial<Parameters<typeof placeFeatureCards>[2]> = {},
  ) =>
    placeFeatureCards(
      features.map((one) => ({
        ...one,
        slices: slices.filter((s) => s.featureKey === one.feature.key).length,
      })),
      slices,
      { cap: 200, ...more },
    );

  test('a feature goes where its own stage says, with no slice committed', () => {
    const { cards } = place(
      [feature('F-1', 'proposed'), feature('F-2', 'being-sliced')],
      [slice('S-1', 'proposed', 'F-1')],
    );
    expect(cards.map((c) => [c.feature.key, c.stage, c.basis])).toEqual([
      ['F-1', 'proposed', 'feature'],
      ['F-2', 'being-sliced', 'feature'],
    ]);
  });

  test('an epic whose status says Proposed or Backlog, with a slice already in Selected, is in Selected and counted there', () => {
    const { cards, selected } = place(
      [feature('F-1', 'proposed'), feature('F-2', 'backlog'), feature('F-3', 'being-sliced')],
      [
        slice('S-1', 'being-sliced', 'F-1'),
        slice('S-2', 'being-sliced', 'F-2'),
        slice('S-3', 'proposed', 'F-3'),
      ],
    );
    expect(cards.map((c) => [c.feature.key, c.stage])).toEqual([
      ['F-1', 'being-sliced'],
      ['F-2', 'being-sliced'],
      ['F-3', 'being-sliced'],
    ]);
    expect(selected).toBe(3);
  });

  test('a feature whose own stage is past discovery and that has no slice is counted as not placed, never dropped silently', () => {
    const { cards, unplaced } = place([feature('F-1', 'in-build'), feature('F-2', 'closed')], []);
    expect(cards).toEqual([]);
    expect(unplaced).toBe(2);
  });

  test('a feature with a slice in Sliced has no card: each of its slices in Sliced is a card of its own, and one still selected stays on no card', () => {
    const { cards, onCards, unplaced } = place(
      [feature('F-1', 'being-sliced')],
      [
        slice('S-3', 'sliced', 'F-1', 'c'),
        slice('S-1', 'sliced', 'F-1', 'a'),
        slice('S-2', 'being-sliced', 'F-1', 'b'),
        slice('S-9', 'committed', 'F-1', 'a'),
      ],
    );
    expect(cards).toEqual([]);
    expect(onCards.size).toBe(0);
    expect(unplaced).toBe(0);
  });

  test('a feature whose own status says Sliced has no card either, even when its slices are not read as sliced', () => {
    const { cards, unplaced } = place([feature('F-1', 'sliced')], [slice('S-1', 'proposed', 'F-1')]);
    expect(cards).toEqual([]);
    expect(unplaced).toBe(0);
  });

  test('a feature marked Sliced that has no slice at all is counted as not placed, never dropped silently', () => {
    const { cards, unplaced } = place([feature('F-1', 'sliced')], []);
    expect(cards).toEqual([]);
    expect(unplaced).toBe(1);
  });

  test('only the slices still in Proposed or Selected are listed on a feature card', () => {
    const { cards, onCards } = place(
      [feature('F-1', 'being-sliced')],
      [slice('S-1', 'proposed', 'F-1', 'a'), slice('S-2', 'being-sliced', 'F-1', 'b')],
    );
    expect(cards.map((c) => [c.stage, c.slices.map((s) => s.key)])).toEqual([
      ['being-sliced', ['S-1', 'S-2']],
    ]);
    expect([...onCards].sort()).toEqual(['S-1', 'S-2']);
  });

  test('a feature with a committed slice and a slice still selected leaves Selected; that slice is then its own dashed card, never lost', () => {
    const { cards, onCards } = place(
      [feature('F-1', 'being-sliced')],
      [slice('S-1', 'committed', 'F-1'), slice('S-2', 'being-sliced', 'F-1')],
    );
    expect(cards).toEqual([]);
    expect(onCards.has('S-2')).toBe(false);
  });

  test('with no stage of its own a feature takes the furthest of its slices; with none of either it is counted as not placed', () => {
    const { cards, unplaced } = place(
      [feature('F-1'), feature('F-2'), feature('F-3')],
      [slice('S-1', 'proposed', 'F-1'), slice('S-2', 'being-sliced', 'F-1')],
    );
    expect(cards.map((c) => [c.feature.key, c.stage, c.basis])).toEqual([['F-1', 'being-sliced', 'slices']]);
    // F-2 and F-3 have no slice and no stage the board can read.
    expect(unplaced).toBe(2);
  });

  test('a feature whose slices are all out is not a card and is not counted as unplaced (one past discovery with no slice at all is: see below)', () => {
    const { cards, unplaced } = place(
      [feature('F-2', 'proposed'), feature('F-3')],
      [slice('S-2', 'released', 'F-2'), slice('S-3', 'released', 'F-3')],
    );
    expect(cards).toEqual([]);
    expect(unplaced).toBe(0);
  });

  test('a feature a team has no slice of is not on that team’s board, but one nobody has sliced is on every board', () => {
    const features = [
      { ...feature('F-1', 'proposed'), slices: 3 },
      { ...feature('F-2', 'proposed'), slices: 0 },
    ];
    const { cards } = placeFeatureCards(features, [], { cap: 200 });
    expect(cards.map((c) => c.feature.key)).toEqual(['F-2']);
  });

  test('features are in the order of their best-ranked uncommitted slice, then by key; no rank comes last', () => {
    const { cards } = place(
      [feature('F-1', 'proposed'), feature('F-2', 'proposed'), feature('F-3', 'proposed')],
      [slice('S-1', 'proposed', 'F-1', 'b'), slice('S-2', 'proposed', 'F-2', 'a')],
    );
    expect(cards.map((c) => c.feature.key)).toEqual(['F-2', 'F-1', 'F-3']);
  });

  test('a card lists at most so many slices and says how many more', () => {
    const many = Array.from({ length: MAX_FEATURE_CARD_SLICES + 3 }, (_, n) =>
      slice(`S-${String(n).padStart(3, '0')}`, 'proposed', 'F-1'),
    );
    const { cards, onCards } = place([feature('F-1', 'proposed')], many);
    expect(cards[0]?.slices).toHaveLength(MAX_FEATURE_CARD_SLICES);
    expect(cards[0]?.sliceCount).toBe(MAX_FEATURE_CARD_SLICES + 3);
    expect(cards[0]?.slicesMore).toBe(3);
    // Those left off the card are not on it: they are not lost, they are dashed cards of their own.
    expect(onCards.size).toBe(MAX_FEATURE_CARD_SLICES);
  });

  test('past the cap, the cards furthest along are kept and the rest are counted, never dropped silently', () => {
    const { cards, cut, selected } = place(
      [feature('F-1', 'proposed'), feature('F-2', 'being-sliced'), feature('F-3', 'being-sliced')],
      [],
      { cap: 2 },
    );
    expect(cards.map((c) => c.feature.key)).toEqual(['F-2', 'F-3']);
    expect(cut).toBe(1);
    // The Selected count is of every feature there, before the cut.
    expect(selected).toBe(2);
  });
});

describe('slices with no owning team', () => {
  const owned = (key: string, stage: Stage, featureKey: string | null, team: string | null): PlacedSlice => ({
    key,
    stage,
    featureKey,
    rank: null,
    team,
  });
  const place = (features: ReturnType<typeof feature>[], all: PlacedSlice[], inView: PlacedSlice[]) =>
    placeFeatureCards(
      features.map((one) => ({
        ...one,
        slices: all.filter((s) => s.featureKey === one.feature.key).length,
      })),
      inView,
      { cap: 200 },
    );

  test('a feature whose slices are all unowned keeps its card, flagged', () => {
    const slices = [owned('S-1', 'proposed', 'F-1', null), owned('S-2', 'proposed', 'F-1', null)];
    const { cards } = place([feature('F-1', 'proposed')], slices, slices);
    expect(cards.map((c) => [c.feature.key, c.unowned])).toEqual([['F-1', true]]);
    expect(cards[0]?.slices.map((s) => s.key)).toEqual(['S-1', 'S-2']);
  });

  test('a feature with some owned slices is not flagged', () => {
    const slices = [owned('S-1', 'proposed', 'F-1', 'claims'), owned('S-2', 'proposed', 'F-1', null)];
    const { cards } = place([feature('F-1', 'proposed')], slices, slices);
    expect(cards.map((c) => c.unowned)).toEqual([false]);
  });

  test('a feature whose slices all belong to another team is still skipped', () => {
    const other = [owned('S-1', 'proposed', 'F-1', 'sales')];
    const { cards } = place([feature('F-1', 'proposed')], other, []);
    expect(cards).toEqual([]);
  });

  test('a feature with no slices is never flagged', () => {
    const { cards } = place([feature('F-1', 'proposed')], [], []);
    expect(cards.map((c) => c.unowned)).toEqual([false]);
  });
});
