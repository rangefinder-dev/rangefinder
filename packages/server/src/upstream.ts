import type { Deps } from '@rangefinder-dev/compose';
import {
  heldToNameForm,
  isInDelivery,
  MAX_UPSTREAM_CARDS,
  sliceNameFollows,
  sliceProgress,
  slicesNamedOff,
  stageIndex,
  type TrackerProblem,
  type UpstreamCard,
  type UpstreamResponse,
} from '@rangefinder-dev/core';
import { blockersOf, featureOf, staleDays } from './board-views.js';
import { sliceMovable, withoutStories } from './movable.js';
import { shapedAhead, shapedOver } from './shaped-ahead.js';
import { compareSliceKeys, readFlightWithReleased } from './slices.js';
import { titlePlatforms } from './slicing.js';

/**
 * The upstream board, for one team or for all when `team` is null: every slice in flight, from
 * backlog on, and those released or closed within `board.releasedWithinDays`, with the count of
 * slices in delivery against `board.upstreamLimit`. Read-only: it shows what has
 * been committed to and moves nothing. As large as the tracker's own limits allow; the tracker
 * bounds both lists and says so in `problems` when it cut one.
 *
 * The cards are in stage order and then key order, each with the rank the tracker gave its slice:
 * the page puts them in the order of commitment, and says which order it is in. When the tracker
 * could give no rank, `problems` says so and why.
 */
export async function buildUpstream(
  { tracker, config, clock }: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
): Promise<UpstreamResponse> {
  const flight = await readFlightWithReleased({ tracker, config }, team);
  const now = clock.now();
  const { staleAfterDays, releasedWithinDays, upstreamLimit } = config.board;

  // The name form: which slices are not named "Feature, slice N: outcome". Counted from the
  // titles this answer already holds, over every slice read for the team: nothing more is read.
  const names = slicesNamedOff(flight.slices, {
    pattern: config.board.sliceNamePattern,
    platforms: titlePlatforms(config),
  });
  const namedOff = new Set(
    names === null
      ? []
      : flight.slices
          .filter(
            (slice) =>
              heldToNameForm(slice) &&
              !sliceNameFollows(slice.title, config.board.sliceNamePattern ?? '', titlePlatforms(config)),
          )
          .map((slice) => slice.key),
  );

  const cards: UpstreamCard[] = flight.slices.map((slice) => {
    const tasks = flight.tasksBySlice.get(slice.key) ?? [];
    return {
      key: slice.key,
      title: slice.title,
      stage: slice.stage,
      url: slice.url,
      featureKey: slice.featureKey,
      feature: featureOf(slice, flight),
      // A seed or a tracker written before rank was read may leave it out altogether.
      rank: slice.rank ?? null,
      progress: sliceProgress(tasks),
      ...blockersOf(slice, tasks),
      staleDays: staleDays(slice, now.getTime(), staleAfterDays),
      ...withoutStories(sliceMovable({ config }, slice)),
      // A spike or enabling work says so; a slice says nothing.
      ...(slice.kind ? { kind: slice.kind } : {}),
      ...(namedOff.has(slice.key) ? { nameOff: true as const } : {}),
    };
  });
  cards.sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage) || compareSliceKeys(a.key, b.key));

  // A tracker with no limit of its own could hand over any number. What has gone furthest is kept:
  // the backlog gives way first, from its end.
  const cut = Math.max(0, cards.length - MAX_UPSTREAM_CARDS);
  const kept =
    cut === 0
      ? cards
      : cards
          .map((card, index) => ({ card, index }))
          .sort((a, b) => stageIndex(b.card.stage) - stageIndex(a.card.stage) || a.index - b.index)
          .slice(0, MAX_UPSTREAM_CARDS)
          .sort((a, b) => a.index - b.index)
          .map(({ card }) => card);
  const said = [...flight.problems, ...flight.rankProblems];
  const problems: TrackerProblem[] =
    cut === 0
      ? said
      : [
          ...said,
          {
            code: 'too_many_slices',
            message: `Only ${MAX_UPSTREAM_CARDS.toLocaleString('en')} slices are listed on the upstream board, those furthest along first: ${cut.toLocaleString('en')} more ${cut === 1 ? 'is' : 'are'} not shown.`,
          },
        ];

  // Counted over every slice read for the team, before the cut above: the limit is on the work,
  // not on what one answer can carry.
  const count = flight.slices.filter((slice) => isInDelivery(slice.stage)).length;
  const limit = upstreamLimit ?? null;
  const state = limit === null || count < limit ? 'under' : count === limit ? 'at' : 'over';

  // Slices shaped and not started, said here only where it costs no reading: with the Specify
  // module off they are the slices sitting in Ready, which this answer already holds. With it on,
  // the notes of slices before Ready would have to be read, and this board reads none: the page
  // asks beside it (`GET /api/shaped-ahead`).
  const shaped =
    config.modules.specify === true
      ? undefined
      : shapedOver(await shapedAhead({ tracker, config }, flight.slices, { specify: false }));

  return {
    asOf: now.toISOString(),
    staleAfterDays,
    releasedWithinDays,
    cards: kept,
    inDelivery: { count, limit, state },
    ...(shaped ? { shaped } : {}),
    ...(names !== null && names.count > 0 ? { names } : {}),
    problems,
  };
}
