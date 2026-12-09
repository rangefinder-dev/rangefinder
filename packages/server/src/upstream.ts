import type { Deps } from '@rangefinder-dev/compose';
import {
  claimedByTeam,
  heldToNameForm,
  MAX_FEATURE_CARDS,
  MAX_UPSTREAM_CARDS,
  nameIsOff,
  placeFeatureCards,
  type Stage,
  selectedState,
  sliceProgress,
  slicesNamedOff,
  stageIndex,
  type TrackerProblem,
  type UpstreamCard,
  type UpstreamFeatureCard,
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
 * could give no rank, `problems` says so and why. A request or a feature is a card in Proposed and
 * Selected only: once a feature is sliced its card is gone, and each of its slices in Sliced is a
 * card of its own, naming it.
 */
export async function buildUpstream(
  { tracker, config, clock }: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
  options: { logError?: (error: unknown) => void } = {},
): Promise<UpstreamResponse> {
  const flight = await readFlightWithReleased({ tracker, config }, team);
  const now = clock.now();
  const { staleAfterDays, releasedWithinDays, upstreamLimit, claimedLimit, selectedLimit } = config.board;

  // The name form: which slices are named by number (or, with a template of the team's own, do not
  // follow it). Counted from the titles this answer already holds, over every slice read for the team: nothing more is read.
  const names = slicesNamedOff(flight.slices, {
    form: config.board.sliceNameForm,
    platforms: titlePlatforms(config),
  });
  const namedOff = new Set(
    names === null
      ? []
      : flight.slices
          .filter(
            (slice) =>
              heldToNameForm(slice) &&
              nameIsOff(slice.title, config.board.sliceNameForm ?? '', titlePlatforms(config)),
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
      team: slice.owningTeam ?? null,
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

  // The features, read once, apart from the slices: a feature not yet sliced is a card in Proposed
  // or Selected, listing its slices that are still requests. A sliced feature is no card, and its
  // slices are cards of their own. A slice listed on a feature's card is not drawn again.
  const read = await readFeatures(tracker, options.logError ?? ((error: unknown) => console.error(error)));
  const placed = placeFeatureCards(
    read.listed,
    cards.map((card) => ({ ...card, stage: card.stage })),
    { cap: MAX_FEATURE_CARDS },
  );
  const features: UpstreamFeatureCard[] = placed.cards.map((card) => ({
    key: card.feature.key,
    title: card.feature.title,
    url: card.feature.url ?? null,
    stage: card.stage,
    basis: card.basis,
    slices: card.slices,
    sliceCount: card.sliceCount,
    slicesMore: card.slicesMore,
  }));
  const solid = cards.filter((card) => !placed.onCards.has(card.key));

  // A tracker with no limit of its own could hand over any number. What has gone furthest is kept:
  // the backlog gives way first, from its end.
  const cut = Math.max(0, solid.length - MAX_UPSTREAM_CARDS);
  const kept =
    cut === 0
      ? solid
      : solid
          .map((card, index) => ({ card, index }))
          .sort((a, b) => stageIndex(b.card.stage) - stageIndex(a.card.stage) || a.index - b.index)
          .slice(0, MAX_UPSTREAM_CARDS)
          .sort((a, b) => a.index - b.index)
          .map(({ card }) => card);
  const said = [...flight.problems, ...flight.rankProblems, ...read.problems];
  const problems: TrackerProblem[] = [...said];
  if (cut > 0) {
    problems.push({
      code: 'too_many_slices',
      message: `Only ${MAX_UPSTREAM_CARDS.toLocaleString('en')} slices are listed on the upstream board, those furthest along first: ${cut.toLocaleString('en')} more ${cut === 1 ? 'is' : 'are'} not shown.`,
    });
  }
  if (placed.cut > 0) {
    problems.push({
      code: 'too_many_features',
      message: `Only ${MAX_FEATURE_CARDS} feature cards are listed on the upstream board, those furthest along first: ${placed.cut.toLocaleString('en')} more ${placed.cut === 1 ? 'is' : 'are'} not shown.`,
    });
  }
  if (placed.unplaced > 0) {
    problems.push({
      code: 'features_unplaced',
      message: `${placed.unplaced.toLocaleString('en')} open ${placed.unplaced === 1 ? 'feature is' : 'features are'} not drawn here: nothing says where ${placed.unplaced === 1 ? 'it stands, or it is sliced or past Sliced, and it has' : 'they stand, or they are sliced or past Sliced, and they have'} no slice that could. Map the status of ${placed.unplaced === 1 ? 'its epic' : 'their epics'} to a stage in tracker.statusMap (docs/jira-setup.md).`,
    });
  }

  // Counted over every slice read for the team, before the cut above: the limit is on the work,
  // not on what one answer can carry. Claimed is team by team against each team's limit, and the
  // board's total is their sum; the single `board.upstreamLimit` is read where no team has one.
  const ofClaimed = (list: readonly { stage: Stage; owningTeam?: string | null | undefined }[]) =>
    list.map((slice) => ({ stage: slice.stage, owningTeam: slice.owningTeam ?? null }));
  // The one limit of the whole board is the whole board's: on a team's page the slices of every
  // team are read as well (only in this case, in one list) so that its count is the board's.
  let wholeBoard: ReturnType<typeof ofClaimed> | undefined;
  if (team !== null && upstreamLimit != null && Object.keys(claimedLimit).length === 0) {
    try {
      wholeBoard = ofClaimed((await tracker.listSlices({})).slices);
    } catch (error) {
      (options.logError ?? ((e: unknown) => console.error(e)))(error);
    }
  }
  const claimed = claimedByTeam(
    ofClaimed(flight.slices),
    { claimedLimit, upstreamLimit: upstreamLimit ?? null },
    team,
    wholeBoard,
  );
  const count = claimed.total.count;
  const limit = claimed.total.limit;
  const state = claimed.total.state ?? 'under';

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
    features,
    featuresRead: read.state,
    featuresNotShown: { cut: placed.cut, unplaced: placed.unplaced },
    selected: selectedState(placed.selected, selectedLimit),
    inDelivery: { count, limit, state },
    claimed,
    ...(shaped ? { shaped } : {}),
    ...(names !== null && names.count > 0 ? { names } : {}),
    problems,
  };
}

/**
 * The open features, read once. A tracker that lists none says so, and one that fails on them
 * leaves the board standing: the slices of a feature that cannot be listed are cards of their own.
 */
async function readFeatures(
  tracker: Deps['tracker'],
  logError: (error: unknown) => void,
): Promise<{
  listed: Awaited<ReturnType<NonNullable<Deps['tracker']['listFeatures']>>>['features'];
  problems: TrackerProblem[];
  state: 'read' | 'not-listed' | 'unavailable';
}> {
  if (!tracker.listFeatures) return { listed: [], problems: [], state: 'not-listed' };
  try {
    const list = await tracker.listFeatures();
    return { listed: list.features, problems: list.problems, state: 'read' };
  } catch (error) {
    // The rest of the board is still worth drawing. The cause is for the log, never the page.
    logError(error);
    return {
      listed: [],
      problems: [
        {
          code: 'too_many_features',
          message:
            'The features could not be read just now, so no feature card is drawn; the slices are shown as they are.',
        },
      ],
      state: 'unavailable',
    };
  }
}
