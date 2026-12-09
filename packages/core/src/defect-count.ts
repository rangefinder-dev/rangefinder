import type { TrackerProblem } from './contract.js';
import type { Defect } from './defect.js';
import { isReleased, limitColumn, STAGES, type Stage, stageIndex } from './stage.js';
import { defectColumnOf, sliceColumnOf } from './team-board.js';

/**
 * Whether a defect at this stage is on the Team board, backlog included. Past proved it
 * is the release owner's, and on the Release board.
 */
export const defectOnTeamBoard = (stage: Stage): boolean => stageIndex(stage) <= stageIndex('proved');

/**
 * Whether a defect at this stage is on the Release board. At proved it is on both
 * boards, as a slice there is. A released defect is on neither: there is no Released column for
 * defects.
 */
export const defectOnReleaseBoard = (stage: Stage): boolean => stage === 'proved' || stage === 'deployed';

/** Every defect at one stage of the Team board, whether or not a list names each of them. */
export interface DefectStageCount {
  stage: Stage;
  count: number;
  /** How many of `count` are to be fixed first. */
  urgent: number;
  /** How many of `count` no team owns. */
  noTeam: number;
}

/** How many defects there are in all, for a list that may not name every one. */
export interface DefectTally {
  /** In board order; only stages of the Team board that hold a defect. */
  byStage: DefectStageCount[];
  /** Past proved and not yet released: on the Release board, with the release owner. */
  pastBoard: number;
  /** How many of `pastBoard` are to be fixed first. Left out by a tracker that cannot say: read as none. */
  pastBoardUrgent?: number;
}

/**
 * Which board a problem with the defects is about. A cut of the Team board's list is nothing the
 * Release board should say, and the other way round: each view is given its own and what concerns
 * both. Only a cut to what is listed belongs to one board; a list not read to its end, a status
 * that is not mapped and defects that could not be read are short on every board.
 */
export function defectProblemBoard(
  problem: Pick<TrackerProblem, 'code' | 'cut'>,
): 'team' | 'release' | 'both' {
  if (problem.code !== 'too_many_defects') return 'both';
  if (problem.cut === 'listed') return 'team';
  if (problem.cut === 'release-listed') return 'release';
  return 'both';
}

/** The tally of a list that names every defect. A released defect is counted nowhere. */
export function tallyDefects(
  defects: readonly Pick<Defect, 'stage' | 'urgent' | 'owningTeam'>[],
): DefectTally & { pastBoardUrgent: number } {
  const held = new Map<Stage, DefectStageCount>();
  let pastBoard = 0;
  let pastBoardUrgent = 0;
  for (const defect of defects) {
    if (isReleased(defect.stage)) continue;
    if (!defectOnTeamBoard(defect.stage)) {
      pastBoard += 1;
      if (defect.urgent) pastBoardUrgent += 1;
      continue;
    }
    const at = held.get(defect.stage) ?? { stage: defect.stage, count: 0, urgent: 0, noTeam: 0 };
    at.count += 1;
    if (defect.urgent) at.urgent += 1;
    if (defect.owningTeam === null) at.noTeam += 1;
    held.set(defect.stage, at);
  }
  return { byStage: STAGES.flatMap((stage) => held.get(stage) ?? []), pastBoard, pastBoardUrgent };
}

export interface LimitCountInput {
  /** What a limit counts, apart from defects. */
  countBy: 'task' | 'slice';
  tasks: readonly { stage: Stage }[];
  slices: readonly { stage: Stage }[];
  /** Left out by a tracker that reads no defects. */
  defects?: {
    byStage: readonly DefectStageCount[];
    /** The team the board is shown for, or null for every team. */
    team: string | null;
    /** False when the tracker has no way to say who owns a defect: none is then "unrouted". */
    teamsKnown: boolean;
  };
}

export interface StageCount {
  /** What the limit is held against: the tasks or slices at the stage, and the defects counted there. */
  count: number;
  /** How many of `count` are defects. */
  defects: number;
  /** Defects at the stage that are shown and not counted: those with no team, on one team's board. */
  defectsNotCounted: number;
}

/**
 * What a column's limit is held against. The one place that decides it: the Team board and the
 * morning summary both ask here, so the two cannot count differently.
 *
 * A defect is work in the column like any other, so it counts once at its own stage, whatever else
 * the limit counts. On one team's board a defect that no team owns is shown, since someone must
 * route it, and is not counted: it is not that team's work yet, and every team is shown the same one.
 */
export function countAgainstLimits(input: LimitCountInput): (stage: Stage) => StageCount {
  // The Team board counts slices and defects in the six columns the book draws; the task view keeps
  // the older columns. Either way a column is named by the stage whose limit it holds.
  const bySlice = input.countBy === 'slice';
  const columnOfWork = (stage: Stage): Stage | null => (bySlice ? sliceColumnOf(stage) : limitColumn(stage));
  const columnOfDefect = (stage: Stage): Stage | null =>
    bySlice ? defectColumnOf(stage) : limitColumn(stage);
  const work = new Map<Stage, number>();
  for (const item of bySlice ? input.slices : input.tasks) {
    const column = columnOfWork(item.stage);
    if (column === null) continue;
    work.set(column, (work.get(column) ?? 0) + 1);
  }
  const leaveOutUnrouted =
    input.defects !== undefined && input.defects.team !== null && input.defects.teamsKnown;
  const defects = new Map<Stage, { counted: number; not: number }>();
  for (const at of input.defects?.byStage ?? []) {
    const not = leaveOutUnrouted ? Math.min(at.noTeam, at.count) : 0;
    const column = columnOfDefect(at.stage);
    if (column === null) continue;
    const held = defects.get(column) ?? { counted: 0, not: 0 };
    defects.set(column, { counted: held.counted + at.count - not, not: held.not + not });
  }
  return (stage) => {
    // Asked at Planning, it answers for the column Planning is counted in.
    const column = bySlice ? stage : limitColumn(stage);
    const here = defects.get(column) ?? { counted: 0, not: 0 };
    return {
      count: (work.get(column) ?? 0) + here.counted,
      defects: here.counted,
      defectsNotCounted: here.not,
    };
  };
}
