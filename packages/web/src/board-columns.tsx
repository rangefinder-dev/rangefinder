import type { BoardColumn, Stage } from '@rangefinder-dev/core/model';
import type { CSSProperties, ReactNode } from 'react';
import { plural } from './board-shared';
import { stageLabel } from './stage-label';

/**
 * The Team board's own stages, named one by one. Work at any other stage is not this board's: before
 * these it is backlog, shown only when asked for, and past them it is the release owner's. A stage
 * added to the workflow later is therefore off this board until it is put on this list.
 */
export const TEAM_STAGES = [
  'ready',
  'in-build',
  'in-review',
  'handover',
  'in-testing',
  'ready-for-release',
] as const satisfies readonly Stage[];

const LAST_TEAM_STAGE: Stage = 'ready-for-release';
const isTeamStage = (stage: Stage): boolean => (TEAM_STAGES as readonly Stage[]).includes(stage);

/** Whether a slice at this stage could be on the Team board at all, backlog included. */
export const isBoardStage = (stage: Stage): boolean => stage === 'backlog' || isTeamStage(stage);

/**
 * The column a task is shown in. A task past ready for release, in a slice the team still holds, is
 * done for the team: it sits in the last column, not off the board.
 */
export function taskColumn(stage: Stage): Stage {
  return isBoardStage(stage) ? stage : LAST_TEAM_STAGE;
}

/** The board's columns left to right, taken from the server's by name: never "all but some". */
export function teamColumns(columns: readonly BoardColumn[], showBacklog: boolean): BoardColumn[] {
  const stages: readonly Stage[] = showBacklog ? ['backlog', ...TEAM_STAGES] : TEAM_STAGES;
  return stages.map(
    (stage) =>
      columns.find((column) => column.stage === stage) ?? { stage, count: 0, limit: null, state: 'under' },
  );
}

/** A column as one view shows it: what is below it in words, and whether it is folded to a strip. */
export interface ShownColumn {
  column: BoardColumn;
  /** What is below the heading in this view, such as "3 tasks". */
  here: string;
  /** Present when the column can fold away. */
  fold?: { folded: boolean; onFold: (folded: boolean) => void; controls?: string };
}

export const isFolded = (shown: ShownColumn): boolean => shown.fold?.folded ?? false;

/** The count against the limit, in words: the state is never carried by colour alone. */
export function countText(column: BoardColumn, here: string, countBy: 'task' | 'slice'): string {
  // Always what is below it. The limit may count something else, so it is said beside that, never
  // in its place, and it is the server's count: the filter and the view do not change it.
  if (column.limit === null) return here;
  const against = `${column.count} of ${plural(column.limit, countBy)}`;
  if (column.state === 'over') return `${here} · ${against}, over limit`;
  if (column.state === 'at') return `${here} · ${against}, at limit`;
  return `${here} · ${against}`;
}

/** A column's name and its count against its limit: the top of a column, or of the lanes. */
export function ColumnHead({
  shown,
  countBy,
  headingId,
}: {
  shown: ShownColumn;
  countBy: 'task' | 'slice';
  headingId?: string;
}) {
  const { column, fold } = shown;
  const name = stageLabel(column.stage);
  const warn = column.state === 'over' || column.state === 'at';
  return (
    <div className="board-column-head" data-limit={column.state} data-folded={isFolded(shown)}>
      <h2 id={headingId}>
        {fold ? (
          <button
            type="button"
            className="board-fold"
            aria-expanded={!fold.folded}
            aria-controls={fold.controls}
            onClick={() => fold.onFold(!fold.folded)}
          >
            {name}
          </button>
        ) : (
          name
        )}
      </h2>
      <span className={warn ? 'board-count board-count-warn' : 'board-count'}>
        {countText(column, shown.here, countBy)}
      </span>
    </div>
  );
}

const COLUMN_GAP = 14;
const FOLDED_WIDTH = 44;

/**
 * The widths of the columns on a wide screen: equal shares no narrower than `min`, and a folded
 * column a narrow strip. Given as custom properties, so the stylesheet for a phone, where the
 * columns stack, is not overridden.
 */
export function trackStyle(columns: readonly ShownColumn[], min: number, share: string): CSSProperties {
  const tracks = columns.map((shown) => (isFolded(shown) ? `${FOLDED_WIDTH}px` : share)).join(' ');
  const folded = columns.filter(isFolded).length;
  const width = (columns.length - folded) * min + folded * FOLDED_WIDTH + (columns.length - 1) * COLUMN_GAP;
  return {
    '--board-tracks': tracks,
    // The lanes stop short of a folded strip, so its name can read down the side of them.
    '--board-lane-tracks': `repeat(${columns.length - folded}, minmax(0, 1fr))`,
    '--board-strips': `${folded * (FOLDED_WIDTH + COLUMN_GAP)}px`,
    '--board-min': `${width}px`,
  } as CSSProperties;
}

/** Lanes across every column: the stage names once along the top, staying in view, and the lanes below. */
export function LaneBoard({
  columns,
  countBy,
  min,
  children,
}: {
  columns: readonly ShownColumn[];
  countBy: 'task' | 'slice';
  /** The narrowest an open column may be, in pixels: a task card needs less room than a slice's. */
  min: number;
  children: ReactNode;
}) {
  return (
    <div className="board-lanes" style={trackStyle(columns, min, 'minmax(0, 1fr)')}>
      <div className="board-lane-heads">
        {columns.map((shown) => (
          <ColumnHead key={shown.column.stage} shown={shown} countBy={countBy} />
        ))}
      </div>
      {children}
    </div>
  );
}
