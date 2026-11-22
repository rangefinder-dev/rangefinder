import type { Deps } from '@rangefinder-dev/compose';
import { type SliceSummary, sliceProgress, stageIndex } from '@rangefinder-dev/core';

/** CLAIM-2 comes before CLAIM-10, whatever the machine's locale. */
export function compareSliceKeys(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}

/** The slices in flight for the configured team, nearest to done first: a board is read from the right. */
export async function listSliceSummaries({
  tracker,
  config,
}: Pick<Deps, 'tracker' | 'config'>): Promise<SliceSummary[]> {
  const slices = await tracker.listSlices(config.owningTeam ? { owningTeam: config.owningTeam } : {});
  const summaries: SliceSummary[] = await Promise.all(
    slices.map(async (slice) => {
      const [tasks, feature] = await Promise.all([
        tracker.listTasks(slice.key),
        slice.featureKey ? tracker.getFeature(slice.featureKey) : null,
      ]);
      return { ...slice, progress: sliceProgress(tasks), feature };
    }),
  );
  summaries.sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key));
  return summaries;
}
