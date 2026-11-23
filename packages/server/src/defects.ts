import type { Deps } from '@rangefinder-dev/compose';
import {
  type Defect,
  type DefectStageCount,
  defectOnTeamBoard,
  STAGES,
  type Stage,
  type TrackerProblem,
  tallyDefects,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';

/** The defects of one team's board, or of every team's: what the Team board and its summary both start from. */
export interface BoardDefects {
  /** Whether the tracker reads defects at all. */
  read: boolean;
  /** Every defect the tracker listed that is on the board, backlog included. */
  listed: Defect[];
  /** Every defect on the board by stage, listed or not: what a count is made from. */
  byStage: DefectStageCount[];
  /** Past ready for release and not released: on no board, so said in words. */
  pastBoard: number;
  /** False when the tracker cannot say who owns a defect. */
  teamsKnown: boolean;
  problems: TrackerProblem[];
}

export interface ReadDefectsOptions {
  /** Where the cause goes when the defects cannot be read: the page is never told it. */
  logError?: (error: unknown) => void;
}

const NONE: Omit<BoardDefects, 'problems' | 'read'> = {
  listed: [],
  byStage: [],
  pastBoard: 0,
  teamsKnown: true,
};

/**
 * The defects for the Team board and for the morning summary of it: none from a tracker that reads
 * none. Their failing to be read costs the board its defects and nothing else, and the board says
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
  if (!tracker.listDefects) return { ...NONE, read: false, problems: [] };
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
    return {
      read: true,
      listed,
      byStage: STAGES.flatMap((stage) => counts.get(stage) ?? []),
      pastBoard: Math.max(list.tally?.pastBoard ?? 0, own.pastBoard),
      teamsKnown: list.teamsKnown ?? true,
      problems: list.problems,
    };
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    (options.logError ?? ((cause: unknown) => console.error(cause)))(error);
    return {
      ...NONE,
      read: true,
      problems: [
        {
          code: 'defects_unavailable',
          message: 'The defects could not be read, so none are shown. Run `rangefinder check` for the cause.',
        },
      ],
    };
  }
}
