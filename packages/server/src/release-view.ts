import type { Deps } from '@rangefinder-dev/compose';
import {
  isReleased,
  MAX_FLAG_DESCRIPTION,
  MAX_RELEASE_SLICES,
  MAX_RELEASE_STAGE_DEFECTS,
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
import {
  defectCard,
  defectsUnreadable,
  openReleaseDefects,
  type ReadDefectsOptions,
  readBoardDefects,
  urgentFirst,
} from './defects.js';
import { sliceMovable, withoutStories } from './movable.js';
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

/** The two stages of the Release board that hold defects, in board order, and where each is counted. */
const RELEASE_DEFECT_STAGES = [
  { stage: 'ready-for-release', words: 'ready for release', counted: 'readyForRelease' },
  { stage: 'in-release-testing', words: 'in release testing', counted: 'inReleaseTesting' },
] as const;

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
  // What the tracker said about its defects is carried with the rest, and anything said twice is
  // said once. Only what concerns this board: a cut of the Team board's list is not said here. Nor
  // is the tracker's own cut of this board's list, which is said below in the numbers of this page.
  const problems: TrackerProblem[] = uniqueProblems([
    ...flight.problems,
    ...read.problems.release.filter(
      (problem) => !(problem.code === 'too_many_defects' && problem.cut === 'release-listed'),
    ),
  ]);
  if (cut > 0) {
    problems.push({
      code: 'too_many_slices',
      message: `Only ${MAX_RELEASE_SLICES.toLocaleString('en')} slices are listed on the release board, those nearest to release first: ${cut.toLocaleString('en')} more that ${cut === 1 ? 'is' : 'are'} ready for release or in release testing ${cut === 1 ? 'is' : 'are'} not shown.`,
    });
  }

  // Each stage has its own room: any number ready for release squeezes out none in release testing.
  const orderedDefects = urgentFirst(read.forRelease);
  const defects: ReleaseDefect[] = RELEASE_DEFECT_STAGES.flatMap(({ stage }) =>
    orderedDefects
      .filter((defect) => defect.stage === stage)
      .slice(0, MAX_RELEASE_STAGE_DEFECTS)
      .map((defect) => ({ ...defectCard(defect), stage, updatedAt: defect.updatedAt })),
  );
  // Back into one order for the page: urgent first across both stages, as the contract says.
  const place = new Map(orderedDefects.map((defect, index) => [defect.key, index]));
  defects.sort((a, b) => (place.get(a.key) ?? 0) - (place.get(b.key) ?? 0));
  // Of every defect at the stage, listed or not: a tracker that cut its list says how many there were.
  const defectCounts = read.release;
  // What is counted and not listed, whoever cut it, said from the counts this answer carries: the
  // sentence is then true of this page, whatever the tracker's own cut was.
  for (const { stage, words, counted } of RELEASE_DEFECT_STAGES) {
    const count = defectCounts[counted].count;
    const listed = defects.filter((defect) => defect.stage === stage).length;
    const more = count - listed;
    if (more <= 0) continue;
    const n = (value: number) => value.toLocaleString('en');
    problems.push({
      code: 'too_many_defects',
      cut: 'release-listed',
      count: more,
      message:
        listed === 0
          ? `None of the ${n(count)} defects ${words} is listed on the Release board: they are counted but not listed.`
          : `Only ${n(listed)} of the ${n(count)} defects ${words} ${listed === 1 ? 'is' : 'are'} listed on the Release board, urgent ones first and then the most recently updated: the other ${n(more)} ${more === 1 ? 'is' : 'are'} counted but not listed.`,
    });
  }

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
      ...withoutStories(sliceMovable({ config }, slice)),
      // A spike or enabling work says so; a slice says nothing.
      ...(slice.kind ? { kind: slice.kind } : {}),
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
    // Raised against a release and still open: from the defects this board already read.
    ...(read.read
      ? { openDefects: { ...openReleaseDefects(read.listed), unreadable: defectsUnreadable(read) } }
      : {}),
    released: {
      withinDays: config.board.releasedWithinDays,
      notListed: everyReleased.length - released.length,
    },
    comingNext: { inTesting: flight.slices.filter((slice) => slice.stage === 'in-testing').length },
    plans: { read: readPlans, notRead: readPlans ? waiting.length - toRead.length : 0 },
    problems,
  };
}
