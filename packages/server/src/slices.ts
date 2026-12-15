import type { Deps } from '@rangefinder-dev/compose';
import {
  type Feature,
  type Slice,
  type SliceSummary,
  type SlicesResponse,
  sliceProgress,
  stageIndex,
  type Task,
  type TeamsResponse,
  type TrackerProblem,
} from '@rangefinder-dev/core';
import type { SliceQuery } from '@rangefinder-dev/ports';

/** CLAIM-2 comes before CLAIM-10, whatever the machine's locale. */
export function compareSliceKeys(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}

const FEATURE_LOOKUPS_AT_ONCE = 5;

/** Runs `work` over the items, at most `size` at a time, keeping their order. */
export async function inBatches<T, R>(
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
 * What every board and list starts from: the slices in flight, their tasks and their features. From
 * `readFlightWithReleased`, the slices released lately are among them, at the stage `released`.
 */
export interface FlightData {
  /** In key order, as the tracker lists them. */
  slices: Slice[];
  tasksBySlice: Map<string, Task[]>;
  tasks: Task[];
  featureByKey: Map<string, Feature>;
  /** Everything the tracker said about the lists but that it has no rank to give: see `rankProblems`. */
  problems: TrackerProblem[];
  /**
   * The tracker saying it could give no rank. Kept apart, because only a view that claims an order
   * of priority has any use for it: on every other page it would be a warning about nothing shown.
   */
  rankProblems: TrackerProblem[];
}

/** The problems that hide or cut something, and apart from them those that only say there is no rank. */
export function splitRankProblems(problems: readonly TrackerProblem[]): {
  problems: TrackerProblem[];
  rankProblems: TrackerProblem[];
} {
  return {
    problems: problems.filter((problem) => problem.code !== 'rank_unavailable'),
    rankProblems: problems.filter((problem) => problem.code === 'rank_unavailable'),
  };
}

/**
 * The slices in flight for one team, or for every team when `team` is null, with their tasks and features.
 * Three tracker calls however many slices there are, plus one per distinct feature.
 */
export async function readFlight(
  { tracker }: Pick<Deps, 'tracker'>,
  team: string | null,
  /** Which slices to keep should the tracker have to cut its list: see `SliceQuery.keep`. */
  keep?: SliceQuery['keep'],
  /** Also the slices released within so many days: see `SliceQuery.released`. Left out by every view but two. */
  released?: SliceQuery['released'],
  /** With a team: also the slices that have no owning team at all, never another team's. */
  options: { includeUnowned?: boolean } = {},
): Promise<FlightData> {
  const list = await tracker.listSlices({
    ...(team === null ? {} : { owningTeam: team }),
    ...(team !== null && options.includeUnowned ? { includeUnowned: true } : {}),
    ...(keep === undefined ? {} : { keep }),
    ...(released === undefined ? {} : { released }),
  });
  const featureKeys = [...new Set(list.slices.flatMap((s) => (s.featureKey ? [s.featureKey] : [])))];
  const [taskList, features] = await Promise.all([
    tracker.listTasksFor(list.slices.map((s) => s.key)),
    // A feature's title is a courtesy: a failed lookup leaves it blank instead of failing the page.
    inBatches(featureKeys, FEATURE_LOOKUPS_AT_ONCE, (key) => tracker.getFeature(key).catch(() => null)),
  ]);
  const featureByKey = new Map<string, Feature>();
  for (const feature of features) if (feature) featureByKey.set(feature.key, feature);
  const tasksBySlice = new Map<string, Task[]>();
  for (const task of taskList.tasks) {
    const held = tasksBySlice.get(task.sliceKey);
    if (held) held.push(task);
    else tasksBySlice.set(task.sliceKey, [task]);
  }
  return {
    slices: list.slices,
    tasksBySlice,
    tasks: taskList.tasks,
    featureByKey,
    ...splitRankProblems(uniqueProblems([...list.problems, ...taskList.problems])),
  };
}

/**
 * For the upstream and release boards, which show what went out lately: the slices in flight and
 * those released within `board.releasedWithinDays`, for one team or for every team when `team` is
 * null, with their tasks and features. The same number of tracker calls as `readFlight`; what the
 * tracker asks of its own system for the released ones is its business, and bounded there.
 */
export function readFlightWithReleased(
  { tracker, config }: Pick<Deps, 'tracker' | 'config'>,
  team: string | null,
  options: { includeUnowned?: boolean } = {},
): Promise<FlightData> {
  return readFlight({ tracker }, team, undefined, { withinDays: config.board.releasedWithinDays }, options);
}

/**
 * The slices in flight, nearest to done first: a board is read from the right. With `released`,
 * the slices released within so many days come first: only `rangefinder check` asks, so that the
 * query a board would make for them is one a team can try.
 */
export async function listSliceSummaries(
  deps: Pick<Deps, 'tracker'>,
  team: string | null,
  released?: SliceQuery['released'],
): Promise<SlicesResponse> {
  // The list a person works from also shows what no team owns, so that it cannot go missing.
  const flight = await readFlight(deps, team, undefined, released, { includeUnowned: true });
  const slices: SliceSummary[] = flight.slices.map((slice) => ({
    ...slice,
    // A list needs titles and stages. The formatted intent is for the slice's own page, and can be large.
    intentBlocks: [],
    progress: sliceProgress(flight.tasksBySlice.get(slice.key) ?? []),
    feature: (slice.featureKey && flight.featureByKey.get(slice.featureKey)) || null,
  }));
  slices.sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key));
  return { slices, problems: flight.problems };
}

/** The teams that own a slice in flight: what a person can choose between. */
export async function listTeams({
  tracker,
  config,
}: Pick<Deps, 'tracker' | 'config'>): Promise<TeamsResponse> {
  // A tracker that shows several tickets as one slice knows more teams than the slices' owners show.
  const named = tracker.listTeams
    ? await tracker.listTeams()
    : (await tracker.listSlices({})).slices.map((slice) => slice.owningTeam);
  const teams = [...new Set(named.flatMap((team) => (team ? [team] : [])))];
  return {
    teams: teams.sort((a, b) => a.localeCompare(b, 'en')).slice(0, 200),
    defaultTeam: config.defaultTeam,
  };
}
