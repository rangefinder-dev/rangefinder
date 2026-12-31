import { type BoardColumn, isNotStarted, limitColumn, type Stage } from '@rangefinder-dev/core/model';
import { type CSSProperties, type ReactNode, useEffect, useId, useRef } from 'react';
import { plural } from './board-shared';
import { stageLabel } from './stage-label';

/**
 * The Team board's own stages, named one by one. Work at any other stage is not this board's: before
 * these it is backlog, shown only when asked for, and past them it is the release owner's. A stage
 * added to the workflow later is therefore off this board until it is put on this list.
 */
export const TEAM_STAGES = [
  'shaping',
  'specifying',
  // The column that Ready was, called Planning: the server counts and limits a slice in Planning
  // here, and a task or a defect at Ready is in it (see `limitColumn`).
  'ready',
  'in-build',
  'in-review',
  'handover',
  'in-testing',
  'proved',
] as const satisfies readonly Stage[];

const LAST_TEAM_STAGE: Stage = 'proved';
const isTeamStage = (stage: Stage): boolean => (TEAM_STAGES as readonly Stage[]).includes(stage);

/**
 * Whether a slice at this stage could be on the Team board at all, backlog included. Every stage
 * before ready is backlog to this board: proposed, selected, sliced and committed are the upstream
 * board's to tell apart.
 */
export const isBoardStage = (stage: Stage): boolean => isNotStarted(stage) || isTeamStage(limitColumn(stage));

/** The column a slice is shown in: its own stage, or Backlog for any stage before specifying. */
export const sliceColumn = (stage: Stage): Stage => (isNotStarted(stage) ? 'backlog' : limitColumn(stage));

/**
 * The column a task is shown in. A task past proved, in a slice the team still holds, is
 * done for the team: it sits in the last column, not off the board.
 */
export function taskColumn(stage: Stage): Stage {
  return isBoardStage(stage) ? sliceColumn(stage) : LAST_TEAM_STAGE;
}

/** The board's columns left to right, taken from the server's by name: never "all but some". */
export function teamColumns(columns: readonly BoardColumn[], showBacklog: boolean): BoardColumn[] {
  const stages: readonly Stage[] = showBacklog ? ['backlog', ...TEAM_STAGES] : TEAM_STAGES;
  return stages.map((stage) => {
    // One Backlog column for every stage before specifying: what the server counted at each, together.
    // None of them has a limit.
    if (stage === 'backlog') {
      const early = columns.filter((column) => isNotStarted(column.stage));
      const sum = (pick: (column: BoardColumn) => number) =>
        early.reduce((total, column) => total + pick(column), 0);
      return {
        stage,
        count: sum((column) => column.count),
        defects: sum((column) => column.defects),
        defectsNotCounted: sum((column) => column.defectsNotCounted),
        defectsUrgent: sum((column) => column.defectsUrgent),
        limit: null,
        state: 'under',
      };
    }
    return (
      columns.find((column) => column.stage === stage) ?? {
        stage,
        count: 0,
        defects: 0,
        defectsNotCounted: 0,
        defectsUrgent: 0,
        limit: null,
        state: 'under',
      }
    );
  });
}

/** A column as one view shows it: what is below it in words, and whether it is folded to a strip. */
export interface ShownColumn {
  column: BoardColumn;
  /** What is below the heading in this view, such as "3 tasks". */
  here: string;
  /** What the limit counted that is not below the heading, and why. Absent when nothing is out of sight. */
  note?: string;
  /** Present when the column can fold away. */
  fold?: { folded: boolean; onFold: (folded: boolean) => void; controls?: string };
}

export const isFolded = (shown: ShownColumn): boolean => shown.fold?.folded ?? false;

/** The count against the limit, in words: the state is never carried by colour alone. */
export function countText(column: BoardColumn, here: string, countBy: 'task' | 'slice'): string {
  // Always what is below it. The limit may count something else, so it is said beside that, never
  // in its place, and it is the server's count: the filter and the view do not change it.
  if (column.limit === null) return here;
  // The count takes in every defect at the stage, so where there are any the words say so: "5 of 4
  // tasks" would not be true of four tasks and a defect.
  const counted =
    column.defects > 0 ? `${plural(column.limit, countBy)} and defects` : plural(column.limit, countBy);
  const against = `${column.count} of ${counted}`;
  // A limit nobody set is the book's suggestion, and is called that wherever it is shown.
  const limit = column.limitSuggested ? 'suggested limit' : 'limit';
  if (column.state === 'over') return `${here} · ${against}, over ${limit}`;
  if (column.state === 'at') return `${here} · ${against}, at ${limit}`;
  return column.limitSuggested ? `${here} · ${against}, ${limit}` : `${here} · ${against}`;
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
    <div
      className="board-column-head"
      data-stage={column.stage}
      data-limit={column.state}
      data-folded={isFolded(shown)}
    >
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
      {/* A strip has room for its name and count only; the count already says how many are not listed. */}
      {shown.note !== undefined && !isFolded(shown) && <span className="board-count-note">{shown.note}</span>}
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
    // The lanes and the headings above them share the open columns; a folded one is a strip beside them.
    '--board-lane-tracks': `repeat(${columns.length - folded}, minmax(0, 1fr))`,
    '--board-min': `${width}px`,
  } as CSSProperties;
}

/**
 * Lanes across every column: the stage names once along the top, staying in view, and the lanes
 * below. A folded column is a strip of its own beside all of that, a real column of the layout, so
 * the board is always at least as tall as the strip's name and count are long, however few lanes.
 */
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
  const mainId = useId();
  const board = useRef<HTMLDivElement>(null);
  const justFolded = useRef<string | null>(null);
  // Folding moves a heading between the row of headings and a strip of its own, which makes a new
  // button of it. The keyboard follows it there, or it would be left on nothing. Runs after every
  // draw, and acts only after a fold.
  useEffect(() => {
    const stage = justFolded.current;
    if (stage === null) return;
    justFolded.current = null;
    board.current?.querySelector<HTMLElement>(`[data-stage="${stage}"] .board-fold`)?.focus();
  });
  // A column's cells are spread across the lanes, so what its fold button controls is all of them.
  const head = (shown: ShownColumn) => {
    const { fold } = shown;
    const onFold = (folded: boolean) => {
      justFolded.current = shown.column.stage;
      fold?.onFold(folded);
    };
    return (
      <ColumnHead
        key={shown.column.stage}
        shown={fold ? { ...shown, fold: { ...fold, onFold, controls: mainId } } : shown}
        countBy={countBy}
      />
    );
  };
  return (
    <div ref={board} className="board-lanes" style={trackStyle(columns, min, 'minmax(0, 1fr)')}>
      <div id={mainId} className="board-lanes-main">
        <div className="board-lane-heads">{columns.filter((shown) => !isFolded(shown)).map(head)}</div>
        {children}
      </div>
      {columns.filter(isFolded).map((shown) => (
        <div key={shown.column.stage} className="board-lanes-strip">
          {head(shown)}
        </div>
      ))}
    </div>
  );
}
