import {
  BoardSummarySchema,
  boardSettings,
  findStatusMismatches,
  SUGGESTED_LIMITS,
  summariseBoard,
} from '@rangefinder-dev/board-summary';
import type { Deps } from '@rangefinder-dev/compose';
import {
  ActiveSlicesSchema,
  activeSlices,
  type BoardGates,
  BoardGatesSchema,
  type BoardIncidents,
  BoardIncidentsSchema,
  type BoardLearn,
  BoardLearnSchema,
  type BoardLinkChecks,
  BoardLinkChecksSchema,
  type BoardSpecify,
  BoardSpecifySchema,
  flagState,
  ImprovementWaitingSchema,
  isReleased,
  resolveSliceLimit,
  type ShapedAhead,
  ShapedAheadSchema,
  type Slice,
  SliceNamesSchema,
  SYMPTOMS_NOTE,
  type SymptomsInput,
  SymptomsSchema,
  sliceStage,
  slicesNamedOff,
  stageIndex,
  symptomsSeen,
  type Task,
  type TrackerProblem,
  TrackerProblemSchema,
} from '@rangefinder-dev/core';
import { isRepo, PortUnavailableError, type SourceControl } from '@rangefinder-dev/ports';
import { z } from 'zod';
import { type ReadDefectsOptions, readBoardDefects } from './defects.js';
import { improvementOf } from './improvement.js';
import { readFlagView, stageAgainstFlag } from './release-flags.js';
import { inBatches, splitRankProblems, uniqueProblems } from './slices.js';
import { titlePlatforms } from './slicing.js';

export const BoardResponseSchema = z.object({
  summary: BoardSummarySchema,
  /** What the tracker hid or cut short: a summary of an incomplete board must say so. */
  problems: z.array(TrackerProblemSchema),
  /**
   * Present only where the Specify module is on: the slices in Ready or later whose specification
   * does not meet the ready conditions. Advice, like the rest of the walk.
   */
  specify: BoardSpecifySchema.optional(),
  /**
   * Present only when a team has more slices shaped and not started than `board.shapedLimit`:
   * those teams, each with the slices counted. Advice, and no gate.
   */
  shaped: ShapedAheadSchema.optional(),
  /**
   * Present only where Specify is on and `specify.linksCheckedWithinDays` is a number: the
   * linked documents never checked against the code or the system, or not checked lately. Advice.
   */
  links: BoardLinkChecksSchema.optional(),
  /**
   * Present only where moves are switched on: the slices sitting past a gate with no comment
   * recorded for it. A move made in Jira itself is pointed out here, afterwards. Advice.
   */
  gates: BoardGatesSchema.optional(),
  /**
   * Present only with the release module on: the slices released and past their review date with
   * no Learn decision, oldest first, and the counts for the team shown. Advice.
   */
  learn: BoardLearnSchema.optional(),
  /**
   * Present only with Operate on where the tracker recognises incidents: those closed in the
   * last 30 days that left nothing recorded, oldest first. Advice.
   */
  incidents: BoardIncidentsSchema.optional(),
  /**
   * Present only when a team has more slices in build than `board.activeSlicesLimit`: those
   * teams, each with the slices counted. Advice.
   */
  activeSlices: ActiveSlicesSchema.optional(),
  /**
   * Present only when some slice in flight is not named in the form (`board.sliceNameForm`):
   * how many, and the first few. Advice.
   */
  names: SliceNamesSchema.optional(),
  /**
   * Present only when `board.improvementAgeWeeks` is set: improvement slices near the top of
   * Committed that have waited longer than that. Advice, and nothing is moved.
   */
  improvement: ImprovementWaitingSchema.optional(),
  /**
   * Present only where the caller asks (the walk does): what the data shows of the book's
   * symptoms, each with its chapter, and n/a where it cannot tell. Read-only, advice, no names.
   */
  symptoms: SymptomsSchema.optional(),
});
export type BoardResponse = z.infer<typeof BoardResponseSchema>;

/** A board whose tasks sit in more repos than this is searched in part, and says so. */
const MAX_REPOS = 10;
const AT_A_TIME = 3;
const MAX_KEYS_PER_REPO = 200;

type Merged = Map<string, Array<{ repo: string; number: number }>>;

/**
 * For each task that is not yet at handover: its pull requests, when it has some and every one is
 * merged. Those are the tasks whose status may be behind the work. Returns null when source control
 * could not be asked, so the caller can say the evidence was not looked at.
 */
async function mergedWork(
  sourceControl: SourceControl,
  tasks: readonly Task[],
  notes: TrackerProblem[],
): Promise<Merged | null> {
  const handover = stageIndex('handover');
  const open = tasks.filter(
    (task) => stageIndex(task.stage) < handover && task.repo !== null && isRepo(task.repo),
  );
  const repos = [...new Set(open.map((task) => task.repo as string))].sort();
  if (repos.length > MAX_REPOS) {
    notes.push({
      code: 'evidence_unavailable',
      message: `Tasks in progress name ${repos.length} repos; only ${MAX_REPOS} were checked against their pull requests.`,
    });
    repos.length = MAX_REPOS;
  }
  const note = (message: string) => notes.push({ code: 'evidence_unavailable', message });
  const keysIn = (repo: string): string[] => {
    const keys = open.filter((task) => task.repo === repo).map((task) => task.key);
    if (keys.length > MAX_KEYS_PER_REPO) {
      note(
        `${repo} has ${keys.length} tasks in progress; only ${MAX_KEYS_PER_REPO} were checked against pull requests.`,
      );
    }
    return keys.slice(0, MAX_KEYS_PER_REPO);
  };
  const all = new Map<string, Array<{ repo: string; number: number; merged: boolean }>>();
  try {
    for (let i = 0; i < repos.length; i += AT_A_TIME) {
      const batch = repos.slice(i, i + AT_A_TIME);
      const found = await Promise.all(
        batch.map((repo) => sourceControl.findPullRequests(repo, { mentions: keysIn(repo) })),
      );
      found.forEach((list, index) => {
        const repo = batch[index] as string;
        if (list === null) {
          note(
            `${repo} is not a repo Rangefinder is set up to read, so its tasks were not checked against pull requests.`,
          );
          return;
        }
        if (list.truncated) {
          // An older pull request that is still open could be out of sight, and "all merged" would be wrong.
          note(
            `${repo} has more pull requests than were searched, so its tasks were not checked against them.`,
          );
          return;
        }
        for (const { pullRequest, mentions } of list.matches) {
          // A pull request closed without merging is not evidence either way: it is left out.
          if (pullRequest.state === 'closed') continue;
          for (const key of mentions) {
            const held = all.get(key) ?? [];
            held.push({
              repo: pullRequest.repo,
              number: pullRequest.number,
              merged: pullRequest.state === 'merged',
            });
            all.set(key, held);
          }
        }
      });
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push({
      code: 'evidence_unavailable',
      message: 'Source control could not be reached, so statuses were not checked against pull requests.',
    });
    return null;
  }
  const merged: Merged = new Map();
  for (const [key, pulls] of all) {
    if (pulls.every((pull) => pull.merged))
      merged.set(
        key,
        pulls.map(({ repo, number }) => ({ repo, number })),
      );
  }
  return merged;
}

/** How many slices near release have their flag read for the summary. */
const MAX_FLAG_READS = 30;

/**
 * The slices from in testing onward whose stage and flag disagree: on for everyone while the
 * ticket is not Released, or Released (or Closed) while the flag is recorded as less. Only those
 * near release or past it are asked about: a flag is not switched on before that, and each one
 * asked is a read of the tracker. A tracker that cannot answer costs this one
 * reading, never the board.
 */
async function flagMismatches(
  flags: NonNullable<Deps['flags']>,
  slices: readonly Slice[],
  notes: TrackerProblem[],
  deps: Pick<Deps, 'config'> & Pick<Partial<Deps>, 'releaseRecords' | 'releaseFlags'>,
): Promise<Array<{ key: string; title: string; stage: Slice['stage']; message: string }> | null> {
  const near = slices
    .filter((slice) => stageIndex(slice.stage) >= stageIndex('in-testing'))
    .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage))
    .slice(0, MAX_FLAG_READS);
  try {
    const readings = await inBatches(near, 4, (slice) => flags.read(slice.key));
    // A slice held by a release is held against that release's flag, not its own.
    const view = await readFlagView(
      deps,
      near.map((slice) => slice.key),
    );
    return near.flatMap((slice, index) => {
      const { mismatch: message } = stageAgainstFlag(
        view,
        slice.key,
        slice.stage,
        flagState(readings[index]?.steps ?? []),
      );
      return message ? [{ key: slice.key, title: slice.title, stage: slice.stage, message }] : [];
    });
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push({
      code: 'evidence_unavailable',
      message:
        'The flags of the slices near release could not be read, so status was not checked against them.',
    });
    return null;
  }
}

/** The board as it stands now for one team (by default the configured one), or for all when `team` is null: what to walk through at the stand-up. */
export async function buildBoard(
  {
    tracker,
    config,
    clock,
    sourceControl,
    flags,
    releaseRecords,
    releaseFlags,
  }: Pick<Deps, 'tracker' | 'config' | 'clock' | 'sourceControl'> &
    Pick<Partial<Deps>, 'flags' | 'releaseRecords' | 'releaseFlags'>,
  team: string | null = config.defaultTeam,
  options: ReadDefectsOptions & {
    /** What the Specify module says of the slices listed. Left out, the walk says nothing of it. */
    specify?: (slices: readonly Slice[]) => Promise<BoardSpecify>;
    /** The slices shaped and not started, by team, when a team has more than the limit. Left out, the walk says nothing of it. */
    shaped?: (slices: readonly Slice[]) => Promise<ShapedAhead | undefined>;
    /** Linked documents never checked, or not lately. Left out, the walk says nothing of them. */
    links?: (slices: readonly Slice[]) => Promise<BoardLinkChecks | undefined>;
    /** What the gates say of the slices listed, for the team shown. Left out, the walk says nothing of them. */
    gates?: (slices: readonly Slice[], team: string | null) => Promise<BoardGates>;
    /** Released and not decided, for the team shown. Left out, the walk says nothing of it. */
    learn?: (team: string | null) => Promise<BoardLearn | undefined>;
    /** Incidents closed lately with nothing recorded, for the team shown. Left out, the walk says nothing of them. */
    incidents?: (team: string | null) => Promise<BoardIncidents | undefined>;
    /**
     * Asks for the symptoms the data shows. `unplanned` says how defects raised are trending, where
     * the history is read; left out, that row is n/a. Left out, the walk says nothing of symptoms.
     */
    symptoms?: SymptomsAsk;
  } = {},
): Promise<BoardResponse> {
  const flight = async () => {
    const list = await tracker.listSlices(team === null ? {} : { owningTeam: team });
    return { list, taskList: await tracker.listTasksFor(list.slices.map((s) => s.key)) };
  };
  // The defects are read as the Team board reads them, and beside the slices, not after them.
  const [{ list, taskList }, defects] = await Promise.all([
    flight(),
    readBoardDefects(tracker, team, options),
  ]);
  const notes: TrackerProblem[] = [];
  // Source control being down costs this one reading, never the board.
  const merged = sourceControl ? await mergedWork(sourceControl, taskList.tasks, notes) : null;
  // Only with the release module on: without it no flag is known, and the summary is as it was.
  let flagged: Awaited<ReturnType<typeof flagMismatches>> = null;
  // Released lately: read once, for the flags and for the gates that guard Released and Closed.
  let released: Slice[] = [];
  if (config.modules.release === true && (flags || options.gates)) {
    // Both directions: on for everyone and not yet Released (work in flight), and Released while
    // the flag is recorded as less (work released lately, which the walk does not otherwise read).
    const lately = await tracker
      .listSlices({
        ...(team === null ? {} : { owningTeam: team }),
        released: { withinDays: config.board.releasedWithinDays },
      })
      .then((found) => {
        const flight = new Set(list.slices.map((slice) => slice.key));
        return found.slices.filter((slice) => isReleased(slice.stage) && !flight.has(slice.key));
      })
      .catch((error: unknown) => {
        if (!(error instanceof PortUnavailableError)) throw error;
        notes.push({
          code: 'evidence_unavailable',
          message: 'The slices released lately could not be read, so their flags were not checked.',
        });
        return [];
      });
    released = lately;
    if (flags)
      flagged = await flagMismatches(flags, [...list.slices, ...lately], notes, {
        config,
        releaseRecords,
        releaseFlags,
      });
  }
  const specify = options.specify ? await options.specify(list.slices) : undefined;
  const gates = options.gates ? await options.gates([...list.slices, ...released], team) : undefined;
  const shaped = options.shaped ? await options.shaped(list.slices) : undefined;
  const links = options.links ? await options.links(list.slices) : undefined;
  const learn = options.learn ? await options.learn(team) : undefined;
  const incidents = options.incidents ? await options.incidents(team) : undefined;
  // The name form, from the titles already read: nothing more is asked of the tracker.
  const names = slicesNamedOff(list.slices, {
    form: config.board.sliceNameForm,
    platforms: titlePlatforms(config),
  });
  // Active slices: counted from the slices already read.
  const improvement = await improvementOf({ tracker, config, clock }, list.slices, team);
  const active = activeSlices(list.slices, (owner) => resolveSliceLimit(owner, config.board).limit);
  const summary = summariseBoard({
    slices: list.slices,
    tasks: taskList.tasks,
    now: clock.now(),
    // The summary says nothing of which limits are suggestions, and takes none of that.
    config: boardSettings(config.board),
    // Only a limit that is the book's own number is called its suggestion, whatever the config says.
    suggestedLimits: config.board.suggestedLimits.filter(
      (column) => config.board.limits[column] === SUGGESTED_LIMITS[column],
    ),
    ...(merged ? { mismatches: findStatusMismatches({ tasks: taskList.tasks, merged }) } : {}),
    ...(flagged ? { flagMismatches: flagged } : {}),
    // Counted and listed as the Team board counts and lists them: see `countAgainstLimits`.
    ...(defects.read
      ? {
          defects: {
            listed: defects.listed,
            byStage: defects.byStage,
            team,
            teamsKnown: defects.teamsKnown,
          },
        }
      : {}),
  });
  const symptoms = options.symptoms
    ? await symptomsOf(options.symptoms, { slices: list.slices, defects, learn, summary })
    : undefined;
  return {
    ...(active ? { activeSlices: active } : {}),
    ...(improvement ? { improvement } : {}),
    ...(symptoms ? { symptoms } : {}),
    ...(names !== null && names.count > 0 ? { names } : {}),
    ...(learn ? { learn } : {}),
    ...(incidents ? { incidents } : {}),
    ...(specify ? { specify } : {}),
    ...(shaped ? { shaped } : {}),
    ...(links ? { links } : {}),
    ...(gates ? { gates } : {}),
    summary,
    // The walk of the board is in no order of priority, so a tracker with no rank is nothing to say here.
    problems: splitRankProblems(
      uniqueProblems([...list.problems, ...taskList.problems, ...defects.problems.team, ...notes]),
    ).problems,
  };
}

export interface SymptomsAsk {
  unplanned?: () => Promise<SymptomsInput['unplanned']>;
}

/** The symptoms from what the walk has already read: no tracker call is made for any of them. */
async function symptomsOf(
  asked: SymptomsAsk,
  read: {
    slices: readonly Slice[];
    defects: Awaited<ReturnType<typeof readBoardDefects>>;
    learn: BoardLearn | undefined;
    summary: ReturnType<typeof summariseBoard>;
  },
): Promise<NonNullable<BoardResponse['symptoms']>> {
  const unplanned = asked.unplanned
    ? await asked.unplanned().catch((): SymptomsInput['unplanned'] => 'n/a')
    : 'n/a';
  return {
    rows: symptomsSeen({
      columnsOver: read.summary.columns.filter((column) => column.state === 'over').length,
      noExamplesAtPlanning: read.slices.filter(
        (slice) => sliceStage(slice.stage) === 'planning' && slice.examples.length === 0,
      ).length,
      // Slices only: a stale defect is on the Team board's list too, and is not a slice.
      ageing: read.summary.stuck.filter((one) => one.defect === undefined).length,
      defectsWithNoTeam:
        read.defects.read && read.defects.teamsKnown
          ? read.defects.listed.filter((defect) => !defect.owningTeam).length
          : null,
      unplanned,
      learnUndecided: read.learn ? read.learn.counts.passed : null,
    }),
    note: SYMPTOMS_NOTE,
  };
}
