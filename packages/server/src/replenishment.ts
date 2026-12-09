import { SUGGESTED_LIMITS } from '@rangefinder-dev/board-summary';
import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  compareRank,
  countAgainstLimits,
  limitColumn,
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
 * the Team board shows) and counts the slices in Ready as shaped and not started, as the
 * Upstream page does. No note is read for it unless the person asks for the slices before
 * Ready to be looked at too. Nobody is named.
 */
export async function buildReplenishment(
  deps: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
  options: ReadDefectsOptions & {
    /**
     * Also look at the slices before Ready for being shaped and not started: asked for by the
     * person (a box on the page), since it reads their specifications, at most MAX_SHAPED_READ
     * of them. Left out, only the slices in Ready are counted and no note is read, as on the
     * Upstream page.
     */
    shaped?: boolean;
  } = {},
): Promise<Replenishment> {
  const { tracker, config, clock } = deps;
  const [flight, read] = await Promise.all([
    readFlight({ tracker }, team),
    readBoardDefects(tracker, team, options),
  ]);
  const { limits, countBy, suggestedLimits } = config.board;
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
    // Planning is the column Ready was: a slice there is where a slice in Ready was.
    .filter((slice) => limitColumn(slice.stage) === 'ready')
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
  // Notes are read only when the person asked, and only where Specify is on at all.
  const shapedRead = options.shaped === true && config.modules.specify === true;
  // The existing advice: a team with more slices shaped and not started than the limit.
  let over: Replenishment['shapedAhead'];
  let shapedNotLookedAt = 0;
  try {
    const all = await shapedAhead(deps, flight.slices, { specify: shapedRead });
    over = shapedOver(all);
    // The cut is said also when no team is over: `shapedOver` then says nothing at all.
    shapedNotLookedAt = all.notLookedAt;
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
      // Checked against the number too, as the Team board does: only the book's own is its suggestion.
      ...((suggestedLimits as readonly Stage[]).includes('ready') &&
      limit !== null &&
      limit === (SUGGESTED_LIMITS as Partial<Record<Stage, number | null>>).ready
        ? { limitSuggested: true as const }
        : {}),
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
    shapedRead,
    shapedNotLookedAt,
    ...(over ? { shapedAhead: over } : {}),
    notes: notes.slice(0, 10),
  };
}
