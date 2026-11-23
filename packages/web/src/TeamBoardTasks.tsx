import type { BoardCard, BoardTask, Stage } from '@rangefinder-dev/core/model';
import { useId } from 'react';
import { Link } from 'react-router';
import {
  ColumnHead,
  isBoardStage,
  isFolded,
  LaneBoard,
  type ShownColumn,
  TEAM_STAGES,
  taskColumn,
} from './board-columns';
import { blockedText, compareKeys, plural, progressText, stageInWords } from './board-shared';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';

/** A slice as a row of the board: the slice, and those of its tasks the filter lets through. */
export interface TaskLane {
  card: BoardCard;
  tasks: BoardTask[];
}

const slicePath = (key: string) => `/slices/${encodeURIComponent(key)}`;
const featureName = (card: BoardCard): string | null => card.feature?.title ?? card.featureKey;
const has = (text: string, needle: string) => text.toLowerCase().includes(needle);

/** A slice with no tasks at all is still work on the board: it is shown as one card of its own. */
const hasNoTasks = (card: BoardCard) => card.tasks.length === 0 && card.tasksMore === 0;

/**
 * The lanes, in the book's order: by feature, features in key order and slices with none last, then
 * by slice key. A slice that matches the filter keeps every task; otherwise only its matching tasks
 * are kept, and a slice left with nothing is left out.
 */
export function taskLanes(cards: readonly BoardCard[], needle: string): TaskLane[] {
  const ordered = [...cards].sort((a, b) => {
    if (a.featureKey === null || b.featureKey === null) {
      if (a.featureKey !== b.featureKey) return a.featureKey === null ? 1 : -1;
      return compareKeys(a.key, b.key);
    }
    return compareKeys(a.featureKey, b.featureKey) || compareKeys(a.key, b.key);
  });
  if (needle === '') return ordered.map((card) => ({ card, tasks: card.tasks }));
  return ordered.flatMap((card) => {
    if ([card.key, card.title, featureName(card) ?? ''].some((text) => has(text, needle))) {
      return [{ card, tasks: card.tasks }];
    }
    const tasks = card.tasks.filter((task) => has(task.key, needle) || has(task.title, needle));
    return tasks.length > 0 ? [{ card, tasks }] : [];
  });
}

/** What is below a column's heading when the cards are tasks, before any filter. */
export function tasksHere(cards: readonly BoardCard[], stage: Stage): string {
  const tasks = cards.reduce(
    (sum, card) => sum + card.tasks.filter((task) => taskColumn(task.stage) === stage).length,
    0,
  );
  const bare = cards.filter((card) => card.stage === stage && hasNoTasks(card)).length;
  if (bare === 0) return plural(tasks, 'task');
  const slices = `${plural(bare, 'slice')} with no tasks`;
  return tasks === 0 ? slices : `${plural(tasks, 'task')}, ${slices}`;
}

const COLUMN_ORDER: readonly Stage[] = ['backlog', ...TEAM_STAGES];

/** Where a slice's tasks are, in words that still say something when its lane is folded. */
function laneSummary(card: BoardCard): string {
  const total = card.tasks.length + card.tasksMore;
  if (total === 0) return 'No tasks yet';
  // In the order of the workflow, by the column each task is shown in. Backlog is named even when
  // its column is hidden, so a task with no column to sit in is still accounted for.
  const stages = [...new Set(card.tasks.map((task) => taskColumn(task.stage)))].sort(
    (a, b) => COLUMN_ORDER.indexOf(a) - COLUMN_ORDER.indexOf(b),
  );
  const where = stages.map(
    (stage) =>
      `${card.tasks.filter((task) => taskColumn(task.stage) === stage).length} ${stageInWords(stage)}`,
  );
  if (card.tasksMore > 0) where.push(`${card.tasksMore} not listed`);
  return `${plural(total, 'task')}: ${where.join(', ')}`;
}
function TaskCard({ task }: { task: BoardTask }) {
  const blocked = blockedText(task.blockers, task.blockerCount);
  return (
    <li className="board-card board-task">
      <div className="board-card-top">
        <span className="board-key">
          <TrackerLink url={task.url} name={`Open ${task.key}`}>
            {task.key}
          </TrackerLink>
        </span>
        {task.repo !== null && <span className="board-feature">{task.repo}</span>}
      </div>
      <div className="board-card-title">{task.title}</div>
      {blocked && <div className="board-flagged">{blocked}</div>}
    </li>
  );
}

/** The one card of a slice that has no tasks yet, in the slice's own column. */
function SliceOnlyCard({ card }: { card: BoardCard }) {
  return (
    <li className="board-card board-task">
      <div className="board-card-top">
        <Link className="board-key" to={slicePath(card.key)}>
          {card.key}
        </Link>
      </div>
      <div className="board-card-note">No tasks yet</div>
    </li>
  );
}

/** The cards of one slice in one column, or nothing when it has none there. */
function Cell({ lane, stage }: { lane: TaskLane; stage: Stage }) {
  const { card } = lane;
  const tasks = lane.tasks.filter((task) => taskColumn(task.stage) === stage);
  const bare = hasNoTasks(card) && card.stage === stage;
  if (tasks.length === 0 && !bare) return null;
  return (
    <ul className="board-cards" aria-label={`${stageLabel(stage)}: ${card.key}`}>
      {bare && <SliceOnlyCard card={card} />}
      {tasks.map((task) => (
        <TaskCard key={task.key} task={task} />
      ))}
    </ul>
  );
}

/** How the slice stands, beside its name: its own blockers and its tasks', and how long since a change. */
function SliceFacts({ card }: { card: BoardCard }) {
  const blocked = blockedText(card.blockers, card.blockerCount, card.key);
  return (
    <>
      {/* A slice with no tasks says so on its one card. */}
      {card.progress.total > 0 && <span className="board-lane-summary">{progressText(card.progress)}</span>}
      {blocked && <span className="board-flagged">{blocked}</span>}
      {card.staleDays !== null && (
        <span className="board-lane-summary">not updated in {plural(card.staleDays, 'day')}</span>
      )}
      {card.url !== null && (
        <span className="board-lane-summary">
          <TrackerLink url={card.url} name={`Open ${card.key}`}>
            open in tracker
          </TrackerLink>
        </span>
      )}
    </>
  );
}

function SliceLane({
  lane,
  columns,
  folded,
  onFold,
}: {
  lane: TaskLane;
  columns: readonly ShownColumn[];
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  const { card } = lane;
  const feature = featureName(card);
  return (
    <section className="board-lane" aria-labelledby={headingId}>
      <div className="board-lane-head board-slice-head">
        {/* Its own button, beside the heading: the key in the heading is a link, and a link cannot sit inside a button. */}
        <button
          type="button"
          className="board-fold board-fold-icon"
          aria-expanded={!folded}
          aria-controls={bodyId}
          aria-label={`${card.key} ${card.title}`}
          onClick={() => onFold(!folded)}
        />
        {/* Beside the button, wrapping among themselves, so a long name never pushes the button onto a line of its own. */}
        <div className="board-slice-facts">
          <h3 id={headingId}>
            <Link className="board-key" to={slicePath(card.key)}>
              {card.key}
            </Link>{' '}
            <span>{card.title}</span>
          </h3>
          {feature !== null && <span className="board-feature">{feature}</span>}
          <span className="board-lane-summary">{laneSummary(card)}</span>
          <SliceFacts card={card} />
        </div>
      </div>
      <div id={bodyId} className="board-lane-cells" hidden={folded}>
        {/* A folded column is a strip beside the lanes: it has no cell, and its cards are not rendered. */}
        {!folded &&
          columns
            .filter((shown) => !isFolded(shown))
            .map((shown) => (
              <div key={shown.column.stage} className="board-lane-cell">
                <Cell lane={lane} stage={shown.column.stage} />
              </div>
            ))}
      </div>
    </section>
  );
}

/** The book's Team board: a lane for each slice, and each task in the column of its own stage. */
export function TaskLanes({
  columns,
  lanes,
  countBy,
  collapsed,
  onFold,
}: {
  columns: readonly ShownColumn[];
  lanes: readonly TaskLane[];
  countBy: 'task' | 'slice';
  collapsed: readonly string[];
  onFold: (key: string, folded: boolean) => void;
}) {
  return (
    <LaneBoard columns={columns} countBy={countBy} min={180}>
      {lanes.length === 0 ? (
        <p className="board-empty">Nothing here</p>
      ) : (
        lanes.map((lane) => (
          <SliceLane
            key={lane.card.key}
            lane={lane}
            columns={columns}
            folded={collapsed.includes(lane.card.key)}
            onFold={(folded) => onFold(lane.card.key, folded)}
          />
        ))
      )}
    </LaneBoard>
  );
}

/** On a phone, where the columns stack: one column, its task cards under a sub-heading for each slice. */
export function TaskColumn({
  shown,
  lanes,
  countBy,
}: {
  shown: ShownColumn;
  lanes: readonly TaskLane[];
  countBy: 'task' | 'slice';
}) {
  const headingId = useId();
  const bodyId = useId();
  const stage = shown.column.stage;
  const here = lanes.filter(
    ({ card, tasks }) =>
      tasks.some((task) => taskColumn(task.stage) === stage) || (hasNoTasks(card) && card.stage === stage),
  );
  const fold = shown.fold && { ...shown.fold, controls: bodyId };
  return (
    <section className="board-column" aria-labelledby={headingId} data-limit={shown.column.state}>
      <ColumnHead shown={{ ...shown, fold }} countBy={countBy} headingId={headingId} />
      <div id={bodyId} className="board-column-body" hidden={isFolded(shown)}>
        {/* Folded, its cards are not rendered at all. */}
        {isFolded(shown) ? null : here.length === 0 ? (
          <p className="board-empty">Nothing here</p>
        ) : (
          here.map((lane) => (
            <div key={lane.card.key} className="board-group">
              <h3>
                <Link className="board-key" to={slicePath(lane.card.key)}>
                  {lane.card.key}
                </Link>{' '}
                <span>{lane.card.title}</span>
              </h3>
              <p className="board-group-facts">
                <SliceFacts card={lane.card} />
              </p>
              <Cell lane={lane} stage={stage} />
            </div>
          ))
        )}
      </div>
    </section>
  );
}

/** Whether a slice is on the board at all: in one of its columns as they are now shown. */
export const onTeamBoard = (card: BoardCard, showBacklog: boolean): boolean =>
  isBoardStage(card.stage) && (showBacklog || card.stage !== 'backlog');
