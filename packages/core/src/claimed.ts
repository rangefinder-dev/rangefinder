import type { Claimed, ClaimedTeam } from './contract.js';
import { isClaimed, type Stage } from './stage.js';

/** The book's number of features in Selected at once: a suggestion, in use until `board.selectedLimit` is set. */
export const SELECTED_SUGGESTED = 2;

type State = 'under' | 'at' | 'over';
const stateOf = (count: number, limit: number): State =>
  count < limit ? 'under' : count === limit ? 'at' : 'over';

/** The features in Selected against the limit on Selected: the one set, or the book's until one is. */
export function selectedState(
  count: number,
  limit: number | null,
): { count: number; limit: number; suggested: boolean; state: State } {
  const used = limit ?? SELECTED_SUGGESTED;
  return { count, limit: used, suggested: limit === null, state: stateOf(count, used) };
}

/**
 * Claimed, team by team: what each team has in build until out, against its limit of one or two,
 * and the board's total. The board's limit is the sum of the teams' limits (those named in
 * `claimedLimit`, a team with nothing claimed included). Where no team has a limit and
 * `upstreamLimit` is set, that is the board's total and no team has one of its own. A sum is given
 * only where every team with claimed work has a limit: one without would make it a figure the board
 * cannot stand behind.
 *
 * `only` is the team a page is for: its row alone, and its own limit as the total.
 */
export function claimedByTeam(
  slices: readonly { stage: Stage; owningTeam: string | null }[],
  config: { claimedLimit: Readonly<Record<string, 1 | 2>>; upstreamLimit: number | null },
  only: string | null,
  /**
   * Every team's slices, for a team's page where only the board's one limit is set: that limit is
   * the whole board's, so the total is counted over the whole board and the team's own count is
   * said beside it.
   */
  board?: readonly { stage: Stage; owningTeam: string | null }[],
): Claimed {
  const counts = new Map<string | null, number>();
  for (const slice of slices) {
    if (!isClaimed(slice.stage)) continue;
    const team = slice.owningTeam ?? null;
    if (only !== null && team !== only) continue;
    counts.set(team, (counts.get(team) ?? 0) + 1);
  }
  const limits = new Map(Object.entries(config.claimedLimit));
  const perTeam = limits.size > 0;
  const named = only !== null ? [only] : [...new Set([...counts.keys(), ...limits.keys()])];
  const teams: ClaimedTeam[] = named
    .filter((team): team is string => team !== null)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((team) => ({ team, ...rowOf(counts.get(team) ?? 0, limits.get(team) ?? null) }));
  if (only === null && counts.has(null)) teams.push({ team: null, ...rowOf(counts.get(null) ?? 0, null) });
  const count = [...counts.values()].reduce((sum, n) => sum + n, 0);
  if (!perTeam) {
    const limit = config.upstreamLimit;
    const wholeBoard = only !== null && limit !== null && board !== undefined;
    const boardCount = wholeBoard ? board.filter((slice) => isClaimed(slice.stage)).length : count;
    return {
      teams,
      total: {
        count: boardCount,
        ...(wholeBoard ? { thisTeam: count } : {}),
        limit,
        state: limit === null ? null : stateOf(boardCount, limit),
        source: limit === null ? 'none' : 'upstreamLimit',
        // No team has a limit of its own here, and none is expected to: it is the board's one limit.
        teamsWithoutLimit: 0,
      },
    };
  }
  const without = teams.filter((row) => row.count > 0 && row.limit === null).length;
  const sum =
    only !== null ? (limits.get(only) ?? null) : [...limits.values()].reduce((total, n) => total + n, 0);
  const limit = without > 0 ? null : sum;
  return {
    teams,
    total: {
      count,
      limit,
      state: limit === null ? null : stateOf(count, limit),
      source: 'teams',
      teamsWithoutLimit: without,
    },
  };
}

function rowOf(count: number, limit: 1 | 2 | null): Omit<ClaimedTeam, 'team'> {
  return { count, limit, state: limit === null ? null : stateOf(count, limit) };
}

const slicesOf = (n: number): string => `${n} ${n === 1 ? 'slice' : 'slices'}`;

/** The total in words, and where its limit comes from: a sum, or one limit for the board. */
export function claimedWords(claimed: Claimed): string {
  const { total, teams } = claimed;
  if (total.limit === null) {
    return total.teamsWithoutLimit > 0
      ? `${slicesOf(total.count)} claimed. ${total.teamsWithoutLimit === 1 ? 'A team has' : `${total.teamsWithoutLimit} teams have`} no limit, so the board has no total limit.`
      : `${slicesOf(total.count)} claimed. No limit is set.`;
  }
  const head = `${total.count} of ${slicesOf(total.limit)} claimed.`;
  if (total.source === 'upstreamLimit' && total.thisTeam !== undefined) {
    return `${total.count} of ${slicesOf(total.limit)} claimed across the whole board, ${total.thisTeam} of them by this team. The ${total.limit} is one limit for the whole board (board.upstreamLimit), not for this team.`;
  }
  if (total.source === 'upstreamLimit') {
    return `${head} The ${total.limit} is one limit for the whole board (board.upstreamLimit): no team has a limit of its own.`;
  }
  const parts = teams
    .filter((row) => row.limit !== null && row.team !== null)
    .map((row) => `${row.team} ${row.limit}`);
  return teams.length === 1
    ? `${head} The ${total.limit} is this team’s limit.`
    : `${head} The ${total.limit} is the sum of the teams’ limits (${parts.join(', ')}).`;
}
