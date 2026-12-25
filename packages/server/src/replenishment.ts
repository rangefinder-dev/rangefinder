import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  compareRank,
  isActiveSlice,
  MAX_REPLENISHMENT_SLICES,
  type Replenishment,
  replenishmentWords,
  resolveSliceLimit,
  type Slice,
} from '@rangefinder-dev/core';
import { tenantConsole } from '@rangefinder-dev/ports';
import { featureOf } from './board-views.js';
import type { ReadDefectsOptions } from './defects.js';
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
  // Slots are slices, so no defect is read here: they hold none.
  const flight = await readFlight({ tracker }, team);
  // The team's slots: the slice limit less the slices from Planning to In testing. Proved frees one.
  const resolved = resolveSliceLimit(team, config.board);
  const used = flight.slices.filter(
    (slice) => isActiveSlice(slice) && (team === null || slice.owningTeam === team),
  ).length;

  // A slice another team has claimed has left this team's Committed list: it is counted, not listed.
  const everyCommitted = flight.slices.filter(
    (slice) =>
      slice.stage === 'committed' && (team === null || !slice.owningTeam || slice.owningTeam === team),
  );
  const claimedByOthers = flight.slices.filter(
    (slice) => slice.stage === 'committed' && team !== null && slice.owningTeam && slice.owningTeam !== team,
  ).length;
  const ranked = everyCommitted.every((slice) => (slice.rank ?? null) !== null);
  const committed = [...everyCommitted].sort((a, b) =>
    ranked
      ? compareRank(a.rank ?? null, b.rank ?? null) || compareSliceKeys(a.key, b.key)
      : compareSliceKeys(a.key, b.key),
  );
  // The first slice this team could claim: only where the order is known and one team is shown.
  const firstClaimable = ranked && team !== null ? committed[0]?.key : undefined;
  const states = new Map<string, { shaping: 'ready' | 'not-ready' | 'no-specification'; why?: string }>();
  const line = (slice: Slice, place: number | null) => {
    const feature = featureOf(slice, flight);
    const state = states.get(slice.key);
    return {
      key: slice.key,
      title: brief(slice.title, 300),
      url: slice.url,
      feature: feature ? { key: feature.key, title: brief(feature.title, 300) } : null,
      place,
      ...(slice.kind ? { kind: slice.kind } : {}),
      ...(slice.key === firstClaimable ? { claimable: true as const } : {}),
      ...(state
        ? { shaping: state.shaping, ...(state.why ? { notReadyWhy: brief(state.why, 700) } : {}) }
        : {}),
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
  if (team === null && everyCommitted.length > 0) {
    notes.push(
      'Every team is shown, so no slice is marked as the first one a team could claim. Choose a team.',
    );
  }
  // Notes are read only when the person asked, and only where Specify is on at all.
  const shapedRead = options.shaped === true && config.modules.specify === true;
  // The existing advice: a team with more slices shaped and not started than the limit.
  let over: Replenishment['shapedAhead'];
  let shapedNotLookedAt = 0;
  try {
    const all = await shapedAhead(deps, flight.slices, {
      specify: shapedRead,
      onRead: (slice, state) => states.set(slice.key, state),
    });
    over = shapedOver(all);
    // The cut is said also when no team is over: `shapedOver` then says nothing at all.
    shapedNotLookedAt = all.notLookedAt;
  } catch (error) {
    (options.logError ?? ((cause: unknown) => tenantConsole.error(cause)))(error);
  }
  const view = {
    committed: {
      ranked,
      slices: committed
        .slice(0, MAX_REPLENISHMENT_SLICES)
        .map((slice, at) => line(slice, ranked ? at + 1 : null)),
      notListed: Math.max(0, committed.length - MAX_REPLENISHMENT_SLICES),
      claimedByOthers,
    },
    slots: {
      limit: resolved.limit,
      used,
      free: resolved.limit === null ? null : Math.max(0, resolved.limit - used),
      ...(resolved.suggested && resolved.limit !== null ? { limitSuggested: true as const } : {}),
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
