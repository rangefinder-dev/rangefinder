import { z } from 'zod';
import { compareRank } from './rank.js';
import type { Stage } from './stage.js';

/**
 * Improvement work (the book's chapter 5): work that makes the next slices cheaper (a dependency
 * upgrade, a tidy-up, paying down a risk) is made into slices with a reason in the business's
 * terms, and it loses against features unless a rule is agreed up front: after an agreed number of
 * weeks near the top it goes to the top. The priority owner still orders the list.
 *
 * This only points out. The agreed number of weeks is `board.improvementAgeWeeks` (null: off) and
 * "near the top" is the first `board.improvementTopN` of Committed. Rangefinder never moves a
 * slice and never gates on it. Pure, so that a browser can load it.
 */

export interface ImprovementSlice {
  key: string;
  title: string;
  stage: Stage;
  rank: string | null;
  /** Set where the tracker recognises the slice as improvement work (`tracker.workKinds.improvement`). */
  improvement?: true | undefined;
}

export interface ImprovementCandidate {
  key: string;
  title: string;
  /** From 1: where it stands in the Committed list, in rank order. */
  position: number;
}

/** The improvement slices among the first `topN` of Committed, in rank order. */
export function improvementCandidates(
  slices: readonly ImprovementSlice[],
  topN: number,
): ImprovementCandidate[] {
  const committed = slices
    .filter((slice) => slice.stage === 'committed')
    .sort((a, b) => compareRank(a.rank, b.rank) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return committed
    .slice(0, Math.max(0, topN))
    .flatMap((slice, index) =>
      slice.improvement ? [{ key: slice.key, title: slice.title, position: index + 1 }] : [],
    );
}

export interface ImprovementWaitingLine extends ImprovementCandidate {
  /** Whole weeks since it entered Committed, from the tracker's own history. */
  weeks: number;
}

export interface ImprovementWaiting {
  topN: number;
  ageWeeks: number;
  /** Past the agreed weeks, longest first. */
  waiting: ImprovementWaitingLine[];
  /** Candidates whose entry into Committed the tracker's history does not give: counted, never guessed. */
  ageUnknown: number;
}

const WEEK_MS = 7 * 86_400_000;

/**
 * Which improvement slices near the top have waited longer than the agreed weeks. Null where no
 * age is agreed: the advice is off. `entered` is when each slice last entered Committed.
 */
export function improvementWaiting(input: {
  slices: readonly ImprovementSlice[];
  topN: number;
  ageWeeks: number | null;
  entered: ReadonlyMap<string, string>;
  now: string;
}): ImprovementWaiting | null {
  if (input.ageWeeks === null) return null;
  const ageWeeks = input.ageWeeks;
  const nowMs = Date.parse(input.now);
  const waiting: ImprovementWaitingLine[] = [];
  let ageUnknown = 0;
  for (const candidate of improvementCandidates(input.slices, input.topN)) {
    const at = Date.parse(input.entered.get(candidate.key) ?? '');
    if (!Number.isFinite(at) || !Number.isFinite(nowMs) || at > nowMs) {
      ageUnknown += 1;
      continue;
    }
    const weeks = Math.floor((nowMs - at) / WEEK_MS);
    if (weeks > ageWeeks) waiting.push({ ...candidate, weeks });
  }
  waiting.sort((a, b) => b.weeks - a.weeks || (a.key < b.key ? -1 : 1));
  return { topN: input.topN, ageWeeks, waiting, ageUnknown };
}

/** One line for a board or the walk. Words only: a title is the tracker's own. */
export function improvementWords(
  line: Pick<ImprovementWaitingLine, 'title' | 'weeks'> & { position?: number; key?: string },
  rule: { topN: number; ageWeeks: number },
): string {
  const weeks = (n: number) => `${n} ${n === 1 ? 'week' : 'weeks'}`;
  return `${line.title} is improvement work and has waited near the top (in the first ${rule.topN} of Committed) for ${weeks(line.weeks)}, longer than the ${weeks(rule.ageWeeks)} your team agreed. The rule agreed says it goes to the top. Rangefinder moves nothing: the priority owner orders the list.`;
}

/** What a board or the walk is told: advice only, and bounded. */
export const ImprovementWaitingSchema = z.strictObject({
  topN: z.number().int().min(1),
  ageWeeks: z.number().int().min(1),
  waiting: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(100),
        title: z.string().max(500),
        position: z.number().int().min(1),
        weeks: z.number().int().min(0),
      }),
    )
    .max(100),
  ageUnknown: z.number().int().min(0),
});
