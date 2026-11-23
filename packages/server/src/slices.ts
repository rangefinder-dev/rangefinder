import type { Deps } from '@rangefinder-dev/compose';
import {
  type Feature,
  type SliceSummary,
  type SlicesResponse,
  sliceProgress,
  stageIndex,
  type TeamsResponse,
  type TrackerProblem,
} from '@rangefinder-dev/core';

/** CLAIM-2 comes before CLAIM-10, whatever the machine's locale. */
export function compareSliceKeys(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}

const FEATURE_LOOKUPS_AT_ONCE = 5;

/** Runs `work` over the items, at most `size` at a time, keeping their order. */
async function inBatches<T, R>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    results.push(...(await Promise.all(items.slice(i, i + size).map(work))));
  }
  return results;
}

/** The same problem can be reported by several calls; people should read it once. */
export function uniqueProblems(problems: readonly TrackerProblem[]): TrackerProblem[] {
  const seen = new Set<string>();
  return problems.filter((p) => {
    const id = `${p.code}\u0001${p.message}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * The slices in flight for one team, or for every team when `team` is null, nearest to done first: a board is read from the right.
 * Three tracker calls however many slices there are, plus one per distinct feature.
 */
export async function listSliceSummaries(
  { tracker }: Pick<Deps, 'tracker'>,
  team: string | null,
): Promise<SlicesResponse> {
  const list = await tracker.listSlices(team === null ? {} : { owningTeam: team });
  const featureKeys = [...new Set(list.slices.flatMap((s) => (s.featureKey ? [s.featureKey] : [])))];
  const [taskList, features] = await Promise.all([
    tracker.listTasksFor(list.slices.map((s) => s.key)),
    // A feature's title is a courtesy: a failed lookup leaves it blank instead of failing the page.
    inBatches(featureKeys, FEATURE_LOOKUPS_AT_ONCE, (key) => tracker.getFeature(key).catch(() => null)),
  ]);
  const featureByKey = new Map<string, Feature>();
  for (const feature of features) if (feature) featureByKey.set(feature.key, feature);

  const slices: SliceSummary[] = list.slices.map((slice) => ({
    ...slice,
    // A list needs titles and stages. The formatted intent is for the slice's own page, and can be large.
    intentBlocks: [],
    progress: sliceProgress(taskList.tasks.filter((t) => t.sliceKey === slice.key)),
    feature: (slice.featureKey && featureByKey.get(slice.featureKey)) || null,
  }));
  slices.sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key));
  return { slices, problems: uniqueProblems([...list.problems, ...taskList.problems]) };
}

/** The teams that own a slice in flight: what a person can choose between. */
export async function listTeams({
  tracker,
  config,
}: Pick<Deps, 'tracker' | 'config'>): Promise<TeamsResponse> {
  const { slices } = await tracker.listSlices({});
  const teams = [...new Set(slices.flatMap((slice) => (slice.owningTeam ? [slice.owningTeam] : [])))];
  return {
    teams: teams.sort((a, b) => a.localeCompare(b, 'en')).slice(0, 200),
    defaultTeam: config.defaultTeam,
  };
}
