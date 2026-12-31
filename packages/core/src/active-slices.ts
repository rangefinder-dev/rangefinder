import { z } from 'zod';
import type { Stage } from './stage.js';
import { usesSliceSlot } from './team-board.js';

/**
 * Active slices (the book's chapters 6 and 16): a team has one or two active slices. An active slice is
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
        /** This team's own slice limit, where it differs from the board's `limit`. */
        limit: z.number().int().min(1).optional(),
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

/**
 * Whether a piece of work is an active slice: a slice from Planning to In testing, which is what
 * the slice limit counts. A spike or enabling work is not a slice.
 */
export const isActiveSlice = (work: Pick<Work, 'stage' | 'kind'>): boolean =>
  usesSliceSlot(work.stage) && work.kind === undefined;

const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/**
 * The teams with more slices in build than the limit. Null when no team has, and when the limit
 * is null: the advice is then off and nothing is counted.
 */
export function activeSlices(
  slices: readonly Work[],
  limit: number | null | ((team: string | null) => number | null),
): ActiveSlices | null {
  const limitFor = typeof limit === 'function' ? limit : () => limit;
  const base = typeof limit === 'function' ? null : limit;
  if (typeof limit !== 'function' && limit === null) return null;
  const byTeam = new Map<string | null, string[]>();
  for (const slice of slices.filter(isActiveSlice)) {
    byTeam.set(slice.owningTeam, [...(byTeam.get(slice.owningTeam) ?? []), slice.key]);
  }
  const teams = [...byTeam]
    .filter(([team, keys]) => {
      const own = limitFor(team);
      return own !== null && keys.length > own;
    })
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en')))
    .slice(0, 200)
    .map(([team, keys]) => {
      const own = limitFor(team) ?? 1;
      return {
        team,
        count: keys.length,
        ...(own !== base ? { limit: own } : {}),
        keys: keys.sort(byKey).slice(0, MAX_NAMED),
      };
    });
  const first = teams[0];
  return first === undefined ? null : { limit: base ?? first.limit ?? 1, teams };
}

/** What a board says of a team that has more slices in build than the limit. */
export function activeSlicesWords(
  one: { team: string | null; count: number },
  limit: number,
  allTeams: boolean,
): string {
  const who = !allTeams ? '' : one.team === null ? ' with no team' : ` for ${one.team}`;
  return `${one.count} slices${who} are between Specifying and In testing. More than ${limit} active ${limit === 1 ? 'slice' : 'slices'} is too many for one team: finish one before starting another.`;
}
