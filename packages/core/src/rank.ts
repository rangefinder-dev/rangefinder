import { z } from 'zod';

/** The longest rank token held. A tracker's own are far shorter (Jira's are a dozen or so characters). */
export const MAX_RANK = 255;

/** Nothing a line of text cannot hold, and nothing invisible: the token is only ever compared. */
const ONE_LINE = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u;

/**
 * Where a slice stands in the tracker's own order of priority: an opaque token, where a smaller
 * token means a higher priority. Nothing reads meaning into it: it is only ever compared with
 * another, by `compareRank`.
 */
export const RankSchema = z.string().min(1).max(MAX_RANK).regex(ONE_LINE, 'must be one line of text');

/** What a tracker gave as a rank, or null when it is not one. Never throws: a bad rank is no rank. */
export function rankOf(value: unknown): string | null {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_RANK && ONE_LINE.test(value)
    ? value
    : null;
}

/**
 * Orders two ranks, the higher priority first: plain string comparison, by code unit, so the answer
 * is the same on every machine and in every locale. No rank sorts after any rank; two with none are
 * equal, and whoever sorts decides between them.
 */
export function compareRank(a: string | null, b: string | null): number {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}
