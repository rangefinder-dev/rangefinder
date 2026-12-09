import type { Deps } from '@rangefinder-dev/compose';
import type { Slice } from '@rangefinder-dev/core';
import { type ImprovementWaiting, improvementCandidates, improvementWaiting } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';

const DAY_MS = 86_400_000;

/**
 * The improvement advice for a board or the walk: improvement slices near the top of Committed
 * that have waited past the weeks agreed. Off (undefined, and no history read) while
 * `board.improvementAgeWeeks` is null. The tracker's history is read once, and only when some
 * improvement slice is near the top. A tracker with no history, or one that fails, leaves the
 * candidates counted as not known: an age is never guessed. Advice only, and moves nothing.
 */
export async function improvementOf(
  { tracker, config, clock }: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  slices: readonly Slice[],
  team: string | null,
): Promise<ImprovementWaiting | undefined> {
  const { improvementAgeWeeks: ageWeeks, improvementTopN: topN } = config.board;
  if (ageWeeks === null || ageWeeks === undefined) return undefined;
  const now = clock.now();
  const candidates = improvementCandidates(slices, topN);
  const entered = new Map<string, string>();
  if (candidates.length > 0 && tracker.stageHistory) {
    try {
      const since = new Date(now.getTime() - (ageWeeks + 2) * 7 * DAY_MS);
      const read = await tracker.stageHistory(team === null ? {} : { owningTeam: team }, { since });
      const wanted = new Set(candidates.map((one) => one.key));
      for (const item of read.items) {
        if (!wanted.has(item.key) || item.partial) continue;
        const at = item.transitions
          .map((move, index) => ({ move, index }))
          .filter((one) => one.move.stage === 'committed')
          .at(-1);
        // Not a partial record (skipped above): its first step is where the ticket was created, so a slice created in Committed is dated from then.
        if (at) entered.set(item.key, at.move.at);
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
    }
  }
  return improvementWaiting({ slices, topN, ageWeeks, entered, now: now.toISOString() }) ?? undefined;
}
