import { isClaimed, type Stage } from './stage.js';

/**
 * Claimed on the upstream board: how many slices each team has claimed (specifying to proved).
 * The book puts the limit on each team's own board, because a finished slice waits in Claimed until
 * it is deployed; so this board counts and never compares with a limit. Pure.
 */
export interface UpstreamClaimed {
  /** Every claimed slice counted, or the page's team's. */
  count: number;
  /** One row for each team with something claimed, by name, the slices no team owns last. */
  teams: Array<{ team: string | null; count: number }>;
}

export function claimedCounts(
  slices: readonly { stage: Stage; owningTeam: string | null }[],
  only: string | null,
): UpstreamClaimed {
  const counts = new Map<string | null, number>();
  for (const slice of slices) {
    if (!isClaimed(slice.stage)) continue;
    const team = slice.owningTeam ?? null;
    if (only !== null && team !== only) continue;
    counts.set(team, (counts.get(team) ?? 0) + 1);
  }
  const teams = [...counts]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en', { numeric: true })))
    .map(([team, count]) => ({ team, count }));
  return { count: teams.reduce((sum, row) => sum + row.count, 0), teams };
}
