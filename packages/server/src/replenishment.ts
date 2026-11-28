import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  compareRank,
  countAgainstLimits,
  MAX_REPLENISHMENT_SLICES,
  type Replenishment,
  replenishmentWords,
  type Slice,
  type Stage,
} from '@rangefinder-dev/core';
import { featureOf } from './board-views.js';
import { type ReadDefectsOptions, readBoardDefects } from './defects.js';
import { shapedAhead, shapedOver } from './shaped-ahead.js';
import { compareSliceKeys, readFlight, uniqueProblems } from './slices.js';

/**
 * The replenishment view: Committed in rank order beside Ready with its limit and how many
 * places are free. Read-only. It makes the readings the Team board makes (the slices in flight
 * with their tasks, and the defects, so that the count against Ready's limit is the same number
 * the Team board shows) and the existing count of slices shaped and not started. No note is
 * read for it that those readings do not already read, and nobody is named.
 */
export async function buildReplenishment(
  deps: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
  options: ReadDefectsOptions = {},
): Promise<Replenishment> {
  const { tracker, config, clock } = deps;
  const [flight, read] = await Promise.all([
    readFlight({ tracker }, team),
    readBoardDefects(tracker, team, options),
  ]);
  const { limits, countBy } = config.board;
  const countAt = countAgainstLimits({
    countBy,
    tasks: flight.tasks,
    slices: flight.slices,
    defects: { byStage: read.byStage, team, teamsKnown: read.teamsKnown },
  });
  const limit = (limits as Partial<Record<Stage, number | null>>).ready ?? null;
  const count = countAt('ready').count;

  const everyCommitted = flight.slices.filter((slice) => slice.stage === 'committed');
  const ranked = everyCommitted.every((slice) => (slice.rank ?? null) !== null);
  const committed = [...everyCommitted].sort((a, b) =>
    ranked
      ? compareRank(a.rank ?? null, b.rank ?? null) || compareSliceKeys(a.key, b.key)
      : compareSliceKeys(a.key, b.key),
  );
  const everyReady = flight.slices
    .filter((slice) => slice.stage === 'ready')
    .sort((a, b) => compareSliceKeys(a.key, b.key));
  const line = (slice: Slice, place: number | null) => {
    const feature = featureOf(slice, flight);
    return {
      key: slice.key,
      title: brief(slice.title, 300),
      url: slice.url,
      feature: feature ? { key: feature.key, title: brief(feature.title, 300) } : null,
      place,
      ...(slice.kind ? { kind: slice.kind } : {}),
    };
  };
  const notes: string[] = uniqueProblems(flight.problems)
    .map((problem) => brief(problem.message, 600))
    .slice(0, 8);
  if (!ranked && everyCommitted.length > 0) {
    notes.push(
      'Committed is listed in key order, which is not an order of priority: some committed slices have no rank.',
    );
  }
  // The existing advice: a team with more slices shaped and not started than the limit.
  let over: Replenishment['shapedAhead'];
  try {
    over = shapedOver(await shapedAhead(deps, flight.slices, { specify: config.modules.specify === true }));
  } catch (error) {
    (options.logError ?? ((cause: unknown) => console.error(cause)))(error);
  }
  const view = {
    committed: {
      ranked,
      slices: committed
        .slice(0, MAX_REPLENISHMENT_SLICES)
        .map((slice, at) => line(slice, ranked ? at + 1 : null)),
      notListed: Math.max(0, committed.length - MAX_REPLENISHMENT_SLICES),
    },
    ready: {
      count,
      limit,
      free: limit === null ? null : Math.max(0, limit - count),
      countBy,
      slices: everyReady.slice(0, MAX_REPLENISHMENT_SLICES).map((slice) => line(slice, null)),
      notListed: Math.max(0, everyReady.length - MAX_REPLENISHMENT_SLICES),
    },
  };
  return {
    asOf: clock.now().toISOString(),
    team: team === null ? null : team.slice(0, 200),
    ...view,
    words: replenishmentWords(view),
    ...(over ? { shapedAhead: over } : {}),
    notes: notes.slice(0, 10),
  };
}
