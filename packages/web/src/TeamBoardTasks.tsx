import {
  type BoardCard,
  type BoardTask,
  isNotStarted,
  type Stage,
  workKindSaid,
} from '@rangefinder-dev/core/model';
import { useId } from 'react';
import { Link } from 'react-router';
import {
  ColumnHead,
  isBoardStage,
  isFolded,
  LaneBoard,
  type ShownColumn,
  sliceColumn,
  TEAM_STAGES,
  taskColumn,
} from './board-columns';
import { hasNoTasks } from './board-counts';
import { blockedText, compareKeys, plural, progressText, stageInWords } from './board-shared';
import { useDropZones, useMoveCard } from './moves';
import { stageLabel } from './stage-label';
import { DefectGroups, type DefectKind, DefectLanes, defectsIn } from './TeamBoardDefects';
import { TrackerLink } from './TrackerLink';
import { BoardColumn as UiBoardColumn } from './ui/BoardColumn';

/** A slice as a row of the board: the slice, and those of its tasks the filter lets through. */
export interface TaskLane {
  card: BoardCard;
  tasks: BoardTask[];
  /** True when the filter matched some of the slice's tasks and not the slice: only those are kept. */
  partial: boolean;
}

const slicePath = (key: string) => `/slices/${encodeURIComponent(key)}`;
const featureName = (card: BoardCard): string | null => card.feature?.title ?? card.featureKey;
const has = (text: string, needle: string) => text.toLowerCase().includes(needle);

/**
 * The lanes, in the book's order: by feature, features in key order and slices with none last, then
 * by slice key. A slice that matches the filter keeps every task; otherwise only its matching tasks
 * are kept, and a slice left with nothing is left out. A matching task with no column on the page
 * (in backlog while backlog is hidden) makes no lane, since the lane would be empty: it is counted
 * in `hiddenMatches`, so the page can say it is there.
 */
export function taskLanes(
  cards: readonly BoardCard[],
  needle: string,
  showBacklog: boolean,
): { lanes: TaskLane[]; hiddenMatches: number } {
  const ordered = [...cards].sort((a, b) => {
    if (a.featureKey === null || b.featureKey === null) {
      if (a.featureKey !== b.featureKey) return a.featureKey === null ? 1 : -1;
      return compareKeys(a.key, b.key);
    }
    return compareKeys(a.featureKey, b.featureKey) || compareKeys(a.key, b.key);
  });
  if (needle === '') {
    return { lanes: ordered.map((card) => ({ card, tasks: card.tasks, partial: false })), hiddenMatches: 0 };
  }
  let hiddenMatches = 0;
  const lanes = ordered.flatMap((card): TaskLane[] => {
    if ([card.key, card.title, featureName(card) ?? ''].some((text) => has(text, needle))) {
      return [{ card, tasks: card.tasks, partial: false }];
    }
    const matching = card.tasks.filter((task) => has(task.key, needle) || has(task.title, needle));
    const tasks = matching.filter((task) => showBacklog || taskColumn(task.stage) !== 'backlog');
    hiddenMatches += matching.length - tasks.length;
    return tasks.length > 0 ? [{ card, tasks, partial: true }] : [];
  });
  return { lanes, hiddenMatches };
}

/**
 * What is below a column's heading when the cards are tasks, before any filter. `unlisted` is how
 * many more tasks the limit counted there, when it counts tasks: listed and not listed, side by side.
 */
export function tasksHere(cards: readonly BoardCard[], stage: Stage, unlisted = 0): string {
  const tasks = cards.reduce(
    (sum, card) => sum + card.tasks.filter((task) => taskColumn(task.stage) === stage).length,
    0,
  );
  const bare = cards.filter((card) => sliceColumn(card.stage) === stage && hasNoTasks(card)).length;
  const slices = bare === 0 ? null : `${plural(bare, 'slice')} with no tasks`;
  if (unlisted > 0) {
    const listed = `${plural(tasks, 'task')} listed, ${unlisted} not listed`;
    return slices === null ? listed : `${listed}, ${slices}`;
  }
  if (slices === null) return plural(tasks, 'task');
  return tasks === 0 ? slices : `${plural(tasks, 'task')}, ${slices}`;
}

const COLUMN_ORDER: readonly Stage[] = ['backlog', ...TEAM_STAGES];

/**
 * Where a slice's tasks are, in words that still say something when its lane is folded. A lane the
 * filter cut down says how many of its tasks match, never totals the cards below do not add up to.
 */
function laneSummary({ card, tasks, partial }: TaskLane, showBacklog: boolean): string {
  const total = card.tasks.length + card.tasksMore;
  if (total === 0) return 'No tasks yet';
  if (partial) return `${tasks.length} of ${plural(total, 'task')} match`;
  // In the order of the workflow, by the column each task is shown in. Backlog is named even when
  // its column is hidden, and says so, so a task with no column to sit in is still accounted for.
  const stages = [...new Set(card.tasks.map((task) => taskColumn(task.stage)))].sort(
    (a, b) => COLUMN_ORDER.indexOf(a) - COLUMN_ORDER.indexOf(b),
  );
  const where = stages.map((stage) => {
    const count = card.tasks.filter((task) => taskColumn(task.stage) === stage).length;
    const hidden = stage === 'backlog' && !showBacklog ? ' (hidden)' : '';
    return `${count} ${stageInWords(stage)}${hidden}`;
  });
  if (card.tasksMore > 0) where.push(`${card.tasksMore} not listed`);
  // For a slice shown from several stories: how many of its tasks are each platform's, in the
  // order the platforms are first met. Nothing is said for a slice whose tasks name none.
  const platforms = [...new Set(card.tasks.flatMap((task) => task.platform ?? []))].map(
    (platform) => `${card.tasks.filter((task) => task.platform === platform).length} ${platform}`,
  );
  const byPlatform = platforms.length > 0 ? `. By platform: ${platforms.join(', ')}` : '';
  return `${plural(total, 'task')}: ${where.join(', ')}${byPlatform}`;
}

function TaskCard({ task }: { task: BoardTask }) {
  const blocked = blockedText(task.blockers, task.blockerCount);
  const move = useMoveCard({ key: task.key, stage: task.stage, kind: 'task', movable: task.movable });
  return (
    <li className="board-card board-task" {...move.item}>
      <div className="board-card-top">
        <span className="board-key">
          <TrackerLink url={task.url} name={`Open ${task.key}`}>
            {task.key}
          </TrackerLink>
        </span>
        {task.platform !== undefined && <span className="board-feature">{task.platform}</span>}
        {task.repo !== null && <span className="board-feature">{task.repo}</span>}
      </div>
      <div className="board-card-title">{task.title}</div>
      {/* Only a high-risk task is marked, in words: medium and low say nothing, to keep cards quiet. */}
      {task.risk === 'high' && <div className="board-feature">High risk</div>}
      {blocked && <div className="board-flagged">{blocked}</div>}
      {move.control}
    </li>
  );
}

/** The one card of a slice that has no tasks yet, in the slice's own column. */
function SliceOnlyCard({ card }: { card: BoardCard }) {
  const move = useMoveCard({ key: card.key, stage: card.stage, kind: 'slice', movable: card.movable });
  return (
    <li className="board-card board-task" {...move.item}>
      <div className="board-card-top">
        <Link className="board-key" to={slicePath(card.key)}>
          {card.key}
        </Link>
      </div>
      {/* Its lane's heading says what kind of work it is; the card says only that it has no tasks. */}
      <div className="board-card-note">No tasks yet</div>
      {move.control}
    </li>
  );
}

/** The cards of one slice in one column, or nothing when it has none there. */
function Cell({ lane, stage }: { lane: TaskLane; stage: Stage }) {
  const { card } = lane;
  const tasks = lane.tasks.filter((task) => taskColumn(task.stage) === stage);
  const bare = hasNoTasks(card) && sliceColumn(card.stage) === stage;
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
function SliceFacts({ card, notes = true }: { card: BoardCard; notes?: boolean }) {
  const blocked = blockedText(card.blockers, card.blockerCount, card.key);
  return (
    <>
      {/* A slice with no tasks says so on its one card. */}
      {card.progress.total > 0 && <span className="board-lane-summary">{progressText(card.progress)}</span>}
      {/* Where a slice is headed more than once (a phone's columns), these are said under one heading only. */}
      {notes && blocked && <span className="board-flagged">{blocked}</span>}
      {notes && card.staleDays !== null && (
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
  const showBacklog = columns.some((shown) => shown.column.stage === 'backlog');
  const zone = useDropZones();
  const sliceMove = useMoveCard({ key: card.key, stage: card.stage, kind: 'slice', movable: card.movable });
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
          {/* A spike or enabling work says so, in words: it is not a slice. */}
          {workKindSaid(card) && <span className="board-feature">{workKindSaid(card)}</span>}
          {feature !== null && <span className="board-feature">{feature}</span>}
          {/* The slice's own stage, which its tasks' columns do not say: often it is behind or ahead of them. */}
          <span className="board-lane-summary">Slice {stageInWords(card.stage)}</span>
          <span className="board-lane-summary">{laneSummary(lane, showBacklog)}</span>
          <SliceFacts card={card} />
          {/* The slice itself has no card among its tasks: where it has tasks, it is moved from here. */}
          {!hasNoTasks(card) && sliceMove.control}
        </div>
      </div>
      <div id={bodyId} className="board-lane-cells" hidden={folded}>
        {/* A folded column is a strip beside the lanes: it has no cell, and its cards are not rendered. */}
        {!folded &&
          columns
            .filter((shown) => !isFolded(shown))
            .map((shown) => (
              <div key={shown.column.stage} className="board-lane-cell" {...zone(shown.column.stage)}>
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
  defects,
  countBy,
  folded,
  onFold,
  onShowBacklog,
}: {
  columns: readonly ShownColumn[];
  lanes: readonly TaskLane[];
  /** The rows of defects, which come before every slice. */
  defects: readonly DefectKind[];
  countBy: 'task' | 'slice';
  /** Whether the lane of this slice is folded away. */
  folded: (key: string) => boolean;
  onFold: (key: string, folded: boolean) => void;
  onShowBacklog: () => void;
}) {
  // A lane whose every card is in a column folded away would be a heading with nothing under it.
  const inView = lanes.filter((lane) => !onlyInFolded(columns, (stage) => laneHasCardIn(lane, stage)));
  return (
    <LaneBoard columns={columns} countBy={countBy} min={180}>
      <DefectLanes
        kinds={defects}
        columns={columns}
        folded={folded}
        onFold={onFold}
        onShowBacklog={onShowBacklog}
      />
      <OnlyInFolded columns={columns} count={lanes.length - inView.length} one="slice" />
      {lanes.length === 0
        ? defects.length === 0 && <p className="board-empty">Nothing here</p>
        : inView.map((lane) => (
            <SliceLane
              key={lane.card.key}
              lane={lane}
              columns={columns}
              folded={folded(lane.card.key)}
              onFold={(folded) => onFold(lane.card.key, folded)}
            />
          ))}
    </LaneBoard>
  );
}

/**
 * Whether everything a lane has to draw is in columns that are folded away: something in a folded
 * column and nothing in an open one. A lane with nothing anywhere is not that, and is left as it was.
 */
export function onlyInFolded(columns: readonly ShownColumn[], hasCardIn: (stage: Stage) => boolean): boolean {
  const withCards = columns.filter((shown) => hasCardIn(shown.column.stage));
  return withCards.length > 0 && withCards.every(isFolded);
}

/** Says how many lanes are left out because their work is all in a folded column, so none goes missing unsaid. */
export function OnlyInFolded({
  columns,
  count,
  one,
}: {
  columns: readonly ShownColumn[];
  count: number;
  one: 'slice' | 'feature';
}) {
  if (count === 0) return null;
  const names = columns.filter(isFolded).map((shown) => stageLabel(shown.column.stage));
  return (
    <p className="board-empty board-only-folded">
      {count} {count === 1 ? `${one} is` : `${one}s are`} only in {names.join(' or ')}, which is folded away:
      open it to see {count === 1 ? 'it' : 'them'}.
    </p>
  );
}

/** Whether a lane has anything to draw in a column: one of its tasks, or the slice's own card. */
export const laneHasCardIn = ({ card, tasks }: TaskLane, stage: Stage): boolean =>
  tasks.some((task) => taskColumn(task.stage) === stage) ||
  (hasNoTasks(card) && sliceColumn(card.stage) === stage);

/**
 * On a phone, where the columns stack: one column, its task cards under a sub-heading for each
 * slice. A slice is headed in every column it has a task in, so each sub-heading says which feature
 * it is and where all its tasks are; what blocks it and how long it has gone without a change are
 * said once, under the first of its headings in view (`notesIn`).
 */
export function TaskColumn({
  shown,
  lanes,
  defects,
  countBy,
  showBacklog,
  notesIn,
  quiet = false,
}: {
  shown: ShownColumn;
  lanes: readonly TaskLane[];
  /** True when an empty column must not say "Nothing here": see `quietColumns` on the page. */
  quiet?: boolean;
  /** The rows of defects: those at this stage come first, under a sub-heading for each kind. */
  defects: readonly DefectKind[];
  countBy: 'task' | 'slice';
  showBacklog: boolean;
  /** For each slice key, the column that carries its blocked and not-updated notes. */
  notesIn: ReadonlyMap<string, Stage>;
}) {
  const headingId = useId();
  const bodyId = useId();
  const stage = shown.column.stage;
  const zone = useDropZones();
  const here = lanes.filter((lane) => laneHasCardIn(lane, stage));
  const fold = shown.fold && { ...shown.fold, controls: bodyId };
  return (
    <UiBoardColumn
      title={stageLabel(stage)}
      head={<ColumnHead shown={{ ...shown, fold }} countBy={countBy} headingId={headingId} />}
      headingId={headingId}
      bodyId={bodyId}
      limit={shown.column.state}
      folded={isFolded(shown) ? true : undefined}
      bodyProps={zone(stage)}
    >
      {/* Folded, its cards are not rendered at all. */}
      {!isFolded(shown) && <DefectGroups kinds={defects} stage={stage} />}
      {isFolded(shown)
        ? null
        : here.length === 0
          ? !quiet && defectsIn(defects, stage) === 0 && <p className="board-empty">Nothing here</p>
          : here.map((lane) => {
              const feature = featureName(lane.card);
              return (
                <div key={lane.card.key} className="board-group">
                  <h3>
                    <Link className="board-key" to={slicePath(lane.card.key)}>
                      {lane.card.key}
                    </Link>{' '}
                    <span>{lane.card.title}</span>
                  </h3>
                  <p className="board-group-facts">
                    {workKindSaid(lane.card) && (
                      <span className="board-feature">{workKindSaid(lane.card)}</span>
                    )}
                    {feature !== null && <span className="board-feature">{feature}</span>}
                    {/* The wide layout says this in the lane heading; here there is no lane to say it. */}
                    <span className="board-lane-summary">Slice {stageInWords(lane.card.stage)}</span>
                    {/* A slice with no tasks says so on its one card, just below. */}
                    {!hasNoTasks(lane.card) && (
                      <span className="board-lane-summary">{laneSummary(lane, showBacklog)}</span>
                    )}
                    <SliceFacts card={lane.card} notes={notesIn.get(lane.card.key) === stage} />
                  </p>
                  <Cell lane={lane} stage={stage} />
                </div>
              );
            })}
    </UiBoardColumn>
  );
}

/** Whether a slice is on the board at all: in one of its columns as they are now shown. */
export const onTeamBoard = (card: BoardCard, showBacklog: boolean): boolean =>
  isBoardStage(card.stage) && (showBacklog || !isNotStarted(card.stage));
