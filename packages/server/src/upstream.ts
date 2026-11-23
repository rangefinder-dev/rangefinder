import type { Deps } from '@rangefinder-dev/compose';
import { sliceProgress, stageIndex, type UpstreamCard, type UpstreamResponse } from '@rangefinder-dev/core';
import { blockersOf, featureOf, staleDays } from './board-views.js';
import { compareSliceKeys, readFlightWithReleased } from './slices.js';

/**
 * The upstream board, for one team or for all when `team` is null: every slice in flight, from
 * backlog on, and those released within `board.releasedWithinDays`. Read-only: it shows what has
 * been committed to and moves nothing. As large as the tracker's own limits allow; the tracker
 * bounds both lists and says so in `problems` when it cut one.
 *
 * The cards are in stage order and then key order. The tracker's rank is not read, so nothing here
 * claims an order of priority.
 */
export async function buildUpstream(
  { tracker, config, clock }: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
): Promise<UpstreamResponse> {
  const flight = await readFlightWithReleased({ tracker, config }, team);
  const now = clock.now();
  const { staleAfterDays, releasedWithinDays } = config.board;

  const cards: UpstreamCard[] = flight.slices.map((slice) => {
    const tasks = flight.tasksBySlice.get(slice.key) ?? [];
    return {
      key: slice.key,
      title: slice.title,
      stage: slice.stage,
      url: slice.url,
      featureKey: slice.featureKey,
      feature: featureOf(slice, flight),
      progress: sliceProgress(tasks),
      ...blockersOf(slice, tasks),
      staleDays: staleDays(slice, now.getTime(), staleAfterDays),
    };
  });
  cards.sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage) || compareSliceKeys(a.key, b.key));

  return { asOf: now.toISOString(), staleAfterDays, releasedWithinDays, cards, problems: flight.problems };
}
