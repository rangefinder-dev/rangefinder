import type { Deps } from '@rangefinder-dev/compose';
import {
  type BoardDefect,
  type Defect,
  type DefectStageCount,
  defectOnReleaseBoard,
  defectOnTeamBoard,
  defectProblemBoard,
  MAX_CARD_BLOCKERS,
  MAX_DEFECT_RELEASES,
  MAX_OPEN_RELEASE_DEFECTS,
  type OpenReleaseDefects,
  STAGES,
  type Stage,
  type TrackerProblem,
  tallyDefects,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';

/**
 * The defects of one team's boards, or of every team's: what the Team board, its summary and the
 * Release board all start from.
 */
export interface BoardDefects {
  /** Whether the tracker reads defects at all. */
  read: boolean;
  /** Every defect the tracker listed that is on the Team board, backlog included. */
  listed: Defect[];
  /** Every defect on the Team board by stage, listed or not: what a count is made from. */
  byStage: DefectStageCount[];
  /** Past ready for release and not released: the Release board's alone, and said in words on the Team board. */
  pastBoard: number;
  /**
   * Every defect the tracker listed that is on the Release board: ready for release, which the Team
   * board holds too, and in release testing. None that is released.
   */
  forRelease: Defect[];
  /**
   * Every defect at each of the Release board's two stages, listed or not, and how many of them are
   * urgent: what that board counts, so that it never has to count its cards.
   */
  release: { readyForRelease: ReleaseStageCount; inReleaseTesting: ReleaseStageCount };
  /** False when the tracker cannot say who owns a defect. */
  teamsKnown: boolean;
  /**
   * What the tracker said about its defects, by the board it concerns: a cut of one board's list is
   * given to that board alone, and what is short on both is in both. `team` is the Team board's and
   * the morning summary's; `release` the Release board's.
   */
  problems: { team: TrackerProblem[]; release: TrackerProblem[] };
}

interface ReleaseStageCount {
  count: number;
  urgent: number;
}

/** Each board's own problems, and those that concern both in both, in the order they were said. */
export function splitDefectProblems(problems: readonly TrackerProblem[]): BoardDefects['problems'] {
  return {
    team: problems.filter((problem) => defectProblemBoard(problem) !== 'release'),
    release: problems.filter((problem) => defectProblemBoard(problem) !== 'team'),
  };
}

export interface ReadDefectsOptions {
  /** Where the cause goes when the defects cannot be read: the page is never told it. */
  logError?: (error: unknown) => void;
}

const NONE: Omit<BoardDefects, 'problems' | 'read'> = {
  listed: [],
  byStage: [],
  pastBoard: 0,
  forRelease: [],
  release: { readyForRelease: { count: 0, urgent: 0 }, inReleaseTesting: { count: 0, urgent: 0 } },
  teamsKnown: true,
};

/** Urgent first, so that a cut never loses what is to be fixed first; then the latest touched, then by key. */
export function urgentFirst(defects: readonly Defect[]): Defect[] {
  const updatedMs = (defect: Defect): number => {
    const at = defect.updatedAt === null ? Number.NaN : Date.parse(defect.updatedAt);
    return Number.isNaN(at) ? 0 : at;
  };
  return [...defects].sort(
    (a, b) =>
      Number(b.urgent) - Number(a.urgent) ||
      updatedMs(b) - updatedMs(a) ||
      a.key.localeCompare(b.key, 'en', { numeric: true }),
  );
}

/** What a defect's card says on any board: a few of its blockers listed, and all of them counted. */
export function defectCard(defect: Defect): Omit<BoardDefect, 'staleDays'> {
  const blockers = defect.blockers ?? [];
  return {
    key: defect.key,
    title: defect.title,
    stage: defect.stage,
    url: defect.url,
    priority: defect.priority,
    urgent: defect.urgent,
    owningTeam: defect.owningTeam,
    featureKey: defect.featureKey,
    blockers: blockers
      .slice(0, MAX_CARD_BLOCKERS)
      .map((blocker) => ({ on: defect.key, key: blocker.key, title: blocker.title })),
    blockerCount: blockers.length,
  };
}

/**
 * The one reading of defects, for the Team board, the morning summary of it and the Release board:
 * none from a tracker that reads none. Their failing to be read costs the board its defects and nothing else, and the board says
 * so: a board that silently showed no defects would be the vanishing the rows are there to prevent.
 *
 * Why they could not be read is the tracker's own text, some of it Jira's. It goes to the log, for
 * whoever runs the server; the page gets one fixed sentence and where to look.
 */
export async function readBoardDefects(
  tracker: Deps['tracker'],
  team: string | null,
  options: ReadDefectsOptions = {},
): Promise<BoardDefects> {
  if (!tracker.listDefects) return { ...NONE, read: false, problems: splitDefectProblems([]) };
  try {
    const list = await tracker.listDefects(team === null ? {} : { owningTeam: team });
    const listed = list.defects.filter((defect) => defectOnTeamBoard(defect.stage));
    const own = tallyDefects(list.defects);
    // A tracker that cut its list says how many there were. It is never taken to mean fewer than
    // the list itself holds: a count below what the page shows would be a count that lies.
    const counts = new Map<Stage, DefectStageCount>(own.byStage.map((at) => [at.stage, at]));
    for (const said of list.tally?.byStage ?? []) {
      if (!defectOnTeamBoard(said.stage)) continue;
      const held = counts.get(said.stage);
      counts.set(said.stage, {
        stage: said.stage,
        count: Math.max(said.count, held?.count ?? 0),
        urgent: Math.max(said.urgent, held?.urgent ?? 0),
        noTeam: Math.max(said.noTeam, held?.noTeam ?? 0),
      });
    }
    const pastBoard = Math.max(list.tally?.pastBoard ?? 0, own.pastBoard);
    const ready = counts.get('ready-for-release');
    return {
      read: true,
      listed,
      byStage: STAGES.flatMap((stage) => counts.get(stage) ?? []),
      pastBoard,
      forRelease: list.defects.filter((defect) => defectOnReleaseBoard(defect.stage)),
      release: {
        readyForRelease: { count: ready?.count ?? 0, urgent: ready?.urgent ?? 0 },
        inReleaseTesting: {
          count: pastBoard,
          // Never more urgent than there are, whatever a tracker says.
          urgent: Math.min(pastBoard, Math.max(list.tally?.pastBoardUrgent ?? 0, own.pastBoardUrgent)),
        },
      },
      teamsKnown: list.teamsKnown ?? true,
      problems: splitDefectProblems(list.problems),
    };
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    (options.logError ?? ((cause: unknown) => console.error(cause)))(error);
    return {
      ...NONE,
      read: true,
      // Missing from every board that shows defects, so said on each.
      problems: splitDefectProblems([
        {
          code: 'defects_unavailable',
          message: 'The defects could not be read, so none are shown. Run `rangefinder check` for the cause.',
        },
      ]),
    };
  }
}

/**
 * The defects raised against a release that are still open: one that names a release (any, or
 * the one given) and is not yet ready for release. Urgent first, counted, and counted by
 * priority. From the defects a board already read: nothing more is asked of the tracker. No
 * person is on a defect's card.
 */
export function openReleaseDefects(listed: readonly Defect[], release?: string): OpenReleaseDefects {
  const open = urgentFirst(
    listed.filter(
      (defect) =>
        defectOnTeamBoard(defect.stage) &&
        defect.stage !== 'ready-for-release' &&
        (defect.releases ?? []).length > 0 &&
        (release === undefined || (defect.releases ?? []).includes(release)),
    ),
  );
  const byPriority: OpenReleaseDefects['byPriority'] = [];
  for (const defect of open) {
    const held = byPriority.find((one) => one.priority === defect.priority);
    if (held) held.count += 1;
    else if (byPriority.length < MAX_OPEN_RELEASE_DEFECTS)
      byPriority.push({ priority: defect.priority, count: 1 });
  }
  const defects = open.slice(0, MAX_OPEN_RELEASE_DEFECTS).map((defect) => ({
    ...defectCard(defect),
    releases: (defect.releases ?? []).slice(0, MAX_DEFECT_RELEASES),
  }));
  return {
    count: open.length,
    urgent: open.filter((defect) => defect.urgent).length,
    byPriority,
    defects,
    notListed: open.length - defects.length,
    unreadable: false,
  };
}

/** Whether a reading of defects failed altogether: nothing is then known of them, which is not "none". */
export const defectsUnreadable = (read: BoardDefects): boolean =>
  [...read.problems.team, ...read.problems.release].some((problem) => problem.code === 'defects_unavailable');
