import { z } from 'zod';
import type { Stage } from './stage.js';

/**
 * Active slices (the book's chapter 6): a team has one or two active slices. An active slice is
 * a slice in build. A team with more than the limit is pointed out on the Team board and in the
 * walk of the board, and a move into In build that would make one more asks for a comment (the
 * gate `two-active-slices`). It never prevents anything.
 *
 * Schemas and pure rules only, so a browser can load this.
 */

/** The book's number. */
export const DEFAULT_ACTIVE_SLICES_LIMIT = 2;
const MAX_NAMED = 20;

export const ActiveSlicesSchema = z.object({
  /** `board.activeSlicesLimit`. */
  limit: z.number().int().min(1),
  /** Only the teams with more slices in build than the limit, by team name, slices with no team last. */
  teams: z
    .array(
      z.object({
        team: z.string().min(1).nullable(),
        count: z.number().int().min(1),
        /** The slices counted, by key: at most 20 are named. */
        keys: z.array(z.string().min(1).max(100)).max(MAX_NAMED),
      }),
    )
    .max(200),
});
export type ActiveSlices = z.infer<typeof ActiveSlicesSchema>;

interface Work {
  key: string;
  owningTeam: string | null;
  stage: Stage;
  kind?: 'spike' | 'enabling' | undefined;
}

/** Whether a piece of work is an active slice: a slice, in build. A spike or enabling work is not a slice. */
export const isActiveSlice = (work: Pick<Work, 'stage' | 'kind'>): boolean =>
  work.stage === 'in-build' && work.kind === undefined;

const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/**
 * The teams with more slices in build than the limit. Null when no team has, and when the limit
 * is null: the advice is then off and nothing is counted.
 */
export function activeSlices(slices: readonly Work[], limit: number | null): ActiveSlices | null {
  if (limit === null) return null;
  const byTeam = new Map<string | null, string[]>();
  for (const slice of slices.filter(isActiveSlice)) {
    byTeam.set(slice.owningTeam, [...(byTeam.get(slice.owningTeam) ?? []), slice.key]);
  }
  const teams = [...byTeam]
    .filter(([, keys]) => keys.length > limit)
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en')))
    .slice(0, 200)
    .map(([team, keys]) => ({ team, count: keys.length, keys: keys.sort(byKey).slice(0, MAX_NAMED) }));
  return teams.length === 0 ? null : { limit, teams };
}

/** What a board says of a team that has more slices in build than the limit. */
export function activeSlicesWords(
  one: { team: string | null; count: number },
  limit: number,
  allTeams: boolean,
): string {
  const who = !allTeams ? '' : one.team === null ? ' with no team' : ` for ${one.team}`;
  return `${one.count} slices${who} are in build. More than ${limit} active ${limit === 1 ? 'slice' : 'slices'} is too many for one team: finish one before starting another.`;
}
