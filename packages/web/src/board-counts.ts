import type { BoardCard, BoardColumn } from '@rangefinder-dev/core/model';
import { isNotStarted } from '@rangefinder-dev/core/model';
import { isBoardStage, sliceColumn } from './board-columns';

/** What the server counted at a stage that is not on the page, and why. */
export interface Unseen {
  count: number;
  /** One sentence for the heading: "2 more counted are not shown here: 1 in ...; 1 beyond ...". */
  note: string;
}

export interface CountedView {
  /** What the limits count. */
  countBy: 'task' | 'slice';
  showBacklog: boolean;
}

/** A slice with no tasks at all is still work on the board: it is shown as one card of its own. */
export const hasNoTasks = (card: BoardCard): boolean => card.tasks.length === 0 && card.tasksMore === 0;

const shownOnBoard = (card: BoardCard, showBacklog: boolean): boolean =>
  isBoardStage(card.stage) && (showBacklog || !isNotStarted(card.stage));

/**
 * The server counts everything in flight at a stage; the page draws only what is on this board, and
 * only the tasks it was given. Where the column's count is more than the page shows, this says how
 * many more and where they are, so "over limit" is never left pointing at cards that are not there.
 * Null when nothing counted is out of sight. Always before any filter.
 *
 * Work that is on the page under another heading is in sight, and is not reported: where the cards
 * are slices and the limit counts tasks (or the other way round) that is the ordinary case, and a
 * note on every column would say nothing.
 */
export function unseen(column: BoardColumn, cards: readonly BoardCard[], view: CountedView): Unseen | null {
  const { stage } = column;
  /** Counted, and drawn somewhere on the page as it is now shown. */
  let inSight = 0;
  let inHiddenBacklog = 0;
  let pastBoard = 0;
  for (const card of cards) {
    // A task is counted at its own stage, whatever column it is drawn in; a slice at the slice's.
    const here =
      view.countBy === 'task'
        ? card.tasks.filter((task) => sliceColumn(task.stage) === stage).length
        : sliceColumn(card.stage) === stage
          ? 1
          : 0;
    if (!isBoardStage(card.stage)) pastBoard += here;
    else if (!shownOnBoard(card, view.showBacklog)) inHiddenBacklog += here;
    else inSight += here;
  }
  // The count takes in the defects at the stage. Those are drawn in rows of their own wherever the
  // column is, so they are in sight and are not what this reports.
  const count = column.count - column.defects - inSight;
  if (count <= 0) return null;

  // What no card accounts for: tasks past those listed when any slice has some, and otherwise work
  // whose slice the board was not given (a task of a released slice is still counted at its stage).
  const rest = count - inHiddenBacklog - pastBoard;
  let beyondListed = 0;
  let notGiven = 0;
  if (rest > 0) {
    if (view.countBy === 'slice') notGiven = rest;
    else if (cards.some((card) => card.tasksMore > 0)) beyondListed = rest;
    else pastBoard += rest;
  }
  const reasons: [number, string][] = [
    [inHiddenBacklog, 'in backlog slices while backlog is hidden'],
    [pastBoard, 'in slices past this board'],
    [beyondListed, 'beyond those listed for each slice'],
    [notGiven, 'not listed by the server'],
  ];
  const applying = reasons.filter(([n]) => n > 0);
  // If the cards and the count disagree the other way, the reasons are still true; their sizes are not known.
  const said = applying.map(([n, why]) => (rest >= 0 ? `${n} ${why}` : why)).join('; ');
  const more = `${count} more counted ${count === 1 ? 'is' : 'are'} not shown here`;
  return { count, note: said === '' ? more : `${more}: ${said}` };
}
