import type { Deps } from '@rangefinder-dev/compose';
import {
  isReleased,
  MAX_FLAG_DESCRIPTION,
  MAX_RELEASE_DEFECTS,
  MAX_RELEASE_SLICES,
  MAX_RELEASED_LISTED,
  type ReleaseDefect,
  type ReleasePlan,
  type ReleaseResponse,
  type ReleaseSlice,
  type Slice,
  sliceProgress,
  stageIndex,
  type Task,
  type TrackerProblem,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { blockersOf, featureOf } from './board-views.js';
import { defectCard, type ReadDefectsOptions, readBoardDefects, urgentFirst } from './defects.js';
import { storedPlan } from './plan-page.js';
import { compareSliceKeys, inBatches, readFlightWithReleased, uniqueProblems } from './slices.js';

/** Reading a plan is one tracker read per slice. Past this many the view says the rest were not read. */
export const MAX_PLAN_READS = 30;
const PLAN_READS_AT_ONCE = 4;

/** What the plan kept on one slice says about releasing it. Never rejects: a failed read is an answer. */
async function releasePlan(
  deps: Pick<Deps, 'tracker'>,
  sliceKey: string,
  outage: { seen: boolean },
): Promise<ReleasePlan> {
  // Once the tracker has stopped answering, the rest are not asked: thirty timeouts one after
  // another would keep the page waiting minutes for detail it is not going to get.
  if (outage.seen) return { state: 'unreadable' };
  try {
    const stored = await storedPlan(deps, { key: sliceKey });
    if (!stored) return { state: 'none' };
    const { flag, tasks } = stored.plan;
    return {
      state: 'kept',
      flag: flag ? { name: flag.name, description: cut(flag.description, MAX_FLAG_DESCRIPTION) } : null,
      tasks: tasks.length,
      mergeDark: tasks.filter((task) => task.mergesDark).length,
    };
  } catch (error) {
    // The flag is detail on a card. Whatever went wrong reading it costs that detail, never the page.
    if (error instanceof PortUnavailableError) outage.seen = true;
    return { state: 'unreadable' };
  }
}

/** Cut between characters, never through one made of two halves. */
const cut = (text: string, max: number): string =>
  text.length <= max
    ? text
    : `${Array.from(text.slice(0, max))
        .slice(0, -1)
        .join('')
        .replace(/[\uD800-\uDBFF]$/, '')}…`;

/** A slice's tasks by repo, in repo order, each repo's tasks by key. Tasks that name no repo come last. */
function byRepo(tasks: readonly Task[]): ReleaseSlice['repos'] {
  const groups = new Map<string | null, Task[]>();
  for (const task of tasks) {
    const held = groups.get(task.repo);
    if (held) held.push(task);
    else groups.set(task.repo, [task]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b, 'en')))
    .map(([repo, held]) => ({
      repo,
      tasks: held
        .sort((a, b) => compareSliceKeys(a.key, b.key))
        .map(({ key, title, stage, url }) => ({ key, title, stage, url })),
    }));
}

/** When the tracker last recorded a change, as a number to sort by. An unknown time sorts as the oldest. */
function updatedMs(slice: Slice): number {
  const ms = slice.updatedAt === null ? Number.NaN : Date.parse(slice.updatedAt);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/**
 * The release board, for one team or for all when `team` is null: the slices ready for release, in
 * release testing and released lately, with what each would deploy and what keeps it dark, and the
 * defects at the first two of those stages. Work still in testing is the team board's, and is only
 * counted here. It releases nothing.
 */
export async function buildReleaseView(
  { tracker, config }: Pick<Deps, 'tracker' | 'config'>,
  team: string | null,
  options: ReadDefectsOptions = {},
): Promise<ReleaseResponse> {
  // Side by side: the defects are one more search, and need not wait for the slices and their tasks.
  const [flight, read] = await Promise.all([
    readFlightWithReleased({ tracker, config }, team),
    readBoardDefects(tracker, team, options),
  ]);
  // Nearest to release first: the order the board's detail is read in, and so the order of plans.
  const everyWaiting = flight.slices
    .filter((slice) => slice.stage === 'in-release-testing' || slice.stage === 'ready-for-release')
    .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key));
  const everyReleased = flight.slices
    // Closed is released and since reviewed: it stays in Released, and its card says so.
    .filter((slice) => isReleased(slice.stage))
    .sort((a, b) => updatedMs(b) - updatedMs(a) || compareSliceKeys(a.key, b.key));
  const released = everyReleased.slice(0, MAX_RELEASED_LISTED);
  // A tracker with no limit of its own could hand over any number: those furthest from release give way.
  const waiting = everyWaiting.slice(0, MAX_RELEASE_SLICES - released.length);
  const cut = everyWaiting.length - waiting.length;
  // What the tracker said about its defects is carried with the rest, and anything said twice is said once.
  const problems: TrackerProblem[] = uniqueProblems([...flight.problems, ...read.problems]);
  if (cut > 0) {
    problems.push({
      code: 'too_many_slices',
      message: `Only ${MAX_RELEASE_SLICES.toLocaleString('en')} slices are listed on the release board, those nearest to release first: ${cut.toLocaleString('en')} more that ${cut === 1 ? 'is' : 'are'} ready for release or in release testing ${cut === 1 ? 'is' : 'are'} not shown.`,
    });
  }

  const orderedDefects = urgentFirst(read.forRelease);
  const defects: ReleaseDefect[] = orderedDefects.slice(0, MAX_RELEASE_DEFECTS).map((defect) => ({
    ...defectCard(defect),
    // Only the two stages of `forRelease` reach here.
    stage: defect.stage as ReleaseDefect['stage'],
    updatedAt: defect.updatedAt,
  }));
  if (orderedDefects.length > defects.length) {
    const more = orderedDefects.length - defects.length;
    problems.push({
      code: 'too_many_defects',
      cut: 'listed',
      count: more,
      message: `Only ${MAX_RELEASE_DEFECTS} of the ${orderedDefects.length.toLocaleString('en')} defects are listed on the release board, urgent ones first and then the most recently updated: the other ${more.toLocaleString('en')} ${more === 1 ? 'is' : 'are'} counted but not listed.`,
    });
  }
  // Of every defect at the stage, listed or not: a tracker that cut its list says how many there were.
  const defectCounts = {
    readyForRelease: read.byStage.find((at) => at.stage === 'ready-for-release')?.count ?? 0,
    inReleaseTesting: read.pastBoard,
  };

  // What has gone out is not asked about: its flag is history, and each plan costs a tracker read.
  const readPlans = config.modules.plan;
  const toRead = readPlans ? waiting.slice(0, MAX_PLAN_READS) : [];
  const outage = { seen: false };
  const plans = await inBatches(toRead, PLAN_READS_AT_ONCE, (slice) =>
    releasePlan({ tracker }, slice.key, outage),
  );

  const shown = (slice: Slice, plan: ReleasePlan | null): ReleaseSlice => {
    const tasks = flight.tasksBySlice.get(slice.key) ?? [];
    return {
      key: slice.key,
      title: slice.title,
      // Only the release board's stages reach here: the two waiting, released and closed.
      stage: slice.stage as ReleaseSlice['stage'],
      url: slice.url,
      featureKey: slice.featureKey,
      feature: featureOf(slice, flight),
      progress: sliceProgress(tasks),
      updatedAt: slice.updatedAt,
      repos: byRepo(tasks),
      ...blockersOf(slice, tasks),
      plan,
    };
  };

  return {
    slices: [
      ...waiting.map((slice, index) =>
        shown(slice, readPlans ? (plans[index] ?? { state: 'not-read' }) : null),
      ),
      ...released.map((slice) => shown(slice, null)),
    ],
    defects,
    defectCounts,
    teamsKnown: read.teamsKnown,
    released: {
      withinDays: config.board.releasedWithinDays,
      notListed: everyReleased.length - released.length,
    },
    comingNext: { inTesting: flight.slices.filter((slice) => slice.stage === 'in-testing').length },
    plans: { read: readPlans, notRead: readPlans ? waiting.length - toRead.length : 0 },
    problems,
  };
}
