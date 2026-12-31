import {
  activeSlicesWords,
  type BoardCard,
  type BoardColumn,
  type BoardColumnsResponse,
  type BoardDefect,
  isNotStarted,
  limitAdvice,
  STAGES,
  type Stage,
  StageSchema,
  sliceColumnOf,
  workKindSaid,
} from '@rangefinder-dev/core/model';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { api } from './api';
import { WalkSummary } from './BoardPage';
import { BoardTopRow } from './BoardTopRow';
import {
  ColumnHead,
  isBoardStage,
  isFolded,
  LaneBoard,
  type ShownColumn,
  sliceColumn,
  teamColumns,
  trackStyle,
} from './board-columns';
import { unseen } from './board-counts';
import { ALL_FOLDED, type Folds, FoldsSchema, isLaneFolded, NO_FOLDS, withFold } from './board-folds';
import {
  BoardLoadError,
  blockedText,
  compareKeys,
  ProgressBar,
  plural,
  progressText,
  ScrollRegion,
  stageInWords,
  useNarrow,
} from './board-shared';
import { Loading, Problems, useLoad, usePageTitle } from './load';
import { useLocalMoves } from './local-moves';
import { type MoveIssue, MovesBoard, useDropZones, useMoveCard, useMover } from './moves';
import { stageLabel } from './stage-label';
import {
  anyDefectHidden,
  DefectGroups,
  type DefectKind,
  DefectLanes,
  DefectsNotShown,
  defectKinds,
  defectOnBoard,
  defectsIn,
} from './TeamBoardDefects';
import { defectColumn, ROW_KEYS, reviewUse, SliceColumn, SliceRows, sliceUse } from './TeamBoardSlices';
import {
  laneHasCardIn,
  OnlyInFolded,
  onlyInFolded,
  onTeamBoard,
  TaskColumn,
  type TaskLane,
  TaskLanes,
  taskLanes,
  tasksHere,
} from './TeamBoardTasks';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';
import { Board as UiBoard } from './ui/Board';
import { BoardColumn as UiBoardColumn } from './ui/BoardColumn';
import { IconButton } from './ui/IconButton';
import { Menu } from './ui/Menu';

const STORAGE_KEY = 'rangefinder.board-view';
const MAX_FILTER = 200;

/**
 * How one person looks at the board. Each setting falls back on its own, so one bad value (an older
 * version's, or a hand edit) does not throw the rest away.
 */
const ViewSchema = z.object({
  /** What a card is: a task, in a lane for each slice (the book's layout), or a slice. */
  cards: z.enum(['tasks', 'slices']).catch('tasks'),
  showBacklog: z.boolean().catch(false),
  groupByFeature: z.boolean().catch(false),
  filter: z.string().max(MAX_FILTER).catch(''),
  /** The columns folded away on a phone. */
  collapsed: z.array(StageSchema).max(STAGES.length).catch([]),
  /** The swim lanes folded away, by feature key; the lane of slices with no feature is ''. */
  collapsedLanes: FoldsSchema,
  /** The slice lanes folded away where the cards are tasks, by slice key. */
  collapsedSlices: FoldsSchema,
  /** Proved folded to a strip, on a wide screen. */
  releaseFolded: z.boolean().catch(false),
  /** The morning summary open beside the board. */
  walkOpen: z.boolean().catch(false),
});
type View = z.infer<typeof ViewSchema>;
const DEFAULT_VIEW: View = ViewSchema.parse({});

/** What the browser remembered, if it will remember anything at all. */
function rememberedView(): View {
  try {
    const parsed = ViewSchema.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
    return parsed.success ? parsed.data : DEFAULT_VIEW;
  } catch {
    return DEFAULT_VIEW;
  }
}

function rememberView(view: View): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(view));
  } catch {
    // Private browsing, or storage switched off: the view lasts for this visit only.
  }
}

function matches(card: BoardCard, needle: string): boolean {
  return [card.key, card.title, card.feature?.title ?? card.featureKey ?? ''].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

const are = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? ' is' : 's are'}`;

/**
 * Defects past proved are not on this board: where they are is said in words, and the
 * words are the way to the Release board, which shows them.
 */
function PastBoard({ count }: { count: number }) {
  return <Link to="/release">{are(count, 'defect')} past this board, with the release owner.</Link>;
}

/**
 * The line under the heading: how much is in flight and whether a limit says to stop starting. In
 * two parts, the defects and then the rest, so that the link to the defects past the board can sit
 * between them.
 */
function lede(
  columns: readonly BoardColumn[],
  slices: number,
  /** Every defect the board was given, backlog included, whether or not backlog is shown. */
  defects: readonly BoardDefect[],
  showBacklog: boolean,
): { defects: string; rest: string } {
  // Defects first, as on the board: they are what is fixed before anything new is started.
  const urgent = defects.filter((defect) => defect.urgent);
  // How many there are, and how many are urgent, are the server's counts of every defect on the
  // board, listed or not: a list that was cut holds only some of them, and never more than the count.
  const counted = columns.filter((column) => isBoardStage(column.stage));
  const sum = (pick: (column: BoardColumn) => number) =>
    counted.reduce((total, column) => total + pick(column), 0);
  const all = Math.max(
    defects.length,
    sum((column) => column.defects + column.defectsNotCounted),
  );
  const urgentInAll = Math.min(
    all,
    Math.max(
      urgent.length,
      sum((column) => column.defectsUrgent),
    ),
  );
  const said = all === 0 ? [] : [`${plural(all, 'defect')}, ${urgentInAll} urgent.`];
  // What is to be fixed first and has no column on the page is the defect most easily lost.
  const hidden = showBacklog ? 0 : urgent.filter((defect) => defect.stage === 'backlog').length;
  if (hidden > 0) said.push(`${are(hidden, 'urgent defect')} in backlog, not shown.`);
  const inFlight = `${plural(slices, 'slice')} in flight.`;
  const before = said.join(' ');
  // Read from the right: the column nearest to done is the one to clear first.
  const over = [...columns].reverse().find((column) => column.state === 'over');
  if (over) {
    return {
      defects: before,
      rest: `${inFlight} ${stageLabel(over.stage)} is over its ${over.limitSuggested ? 'suggested limit' : 'limit'}: finish something before starting anything new.`,
    };
  }
  const at = [...columns].reverse().find((column) => column.state === 'at');
  if (at) {
    return {
      defects: before,
      rest: `${inFlight} ${stageLabel(at.stage)} is at its ${at.limitSuggested ? 'suggested limit' : 'limit'}: start nothing new there until it clears.`,
    };
  }
  return { defects: before, rest: inFlight };
}

/**
 * The defects below a column's heading, before the rest of what is there: "2 defects (1 with no
 * team, not counted), 3 tasks". The server's count is of every defect at the stage; where that is
 * more than the page was given it says listed and not listed, as it does for tasks.
 */
function defectsText(column: BoardColumn, listed: number, work: string): string {
  const all = Math.max(listed, column.defects + column.defectsNotCounted);
  if (all === 0) return work;
  const count =
    all > listed
      ? `${plural(listed, 'defect')} listed, ${all - listed} not listed`
      : plural(listed, 'defect');
  // On one team's board a defect with no team is drawn here and is not in the count beside it.
  const not = column.defectsNotCounted > 0 ? ` (${column.defectsNotCounted} with no team, not counted)` : '';
  return `${count}${not}, ${work}`;
}

function Card({ card, inLane = false }: { card: BoardCard; inLane?: boolean }) {
  const blocked = blockedText(card.blockers, card.blockerCount, card.key);
  const move = useMoveCard({ key: card.key, stage: card.stage, kind: 'slice', movable: card.movable });
  return (
    <li className="board-card" {...move.item}>
      <div className="board-card-top">
        <Link className="board-key" to={`/slices/${encodeURIComponent(card.key)}`}>
          {card.key}
        </Link>
        {/* A spike or enabling work says so, in words: it is not a slice. */}
        {workKindSaid(card) && <span className="board-feature">{workKindSaid(card)}</span>}
        {/* Inside a lane the lane says which feature: once is enough. */}
        {!inLane && (card.feature || card.featureKey) && (
          <span className="board-feature">{card.feature?.title ?? card.featureKey}</span>
        )}
      </div>
      <div className="board-card-title">{card.title}</div>
      {/* In the one Backlog column, a slice the upstream board has further along says how far. */}
      {isNotStarted(card.stage) && card.stage !== 'backlog' && (
        <div className="board-card-stage">{stageLabel(card.stage)}</div>
      )}
      {blocked && <div className="board-flagged">{blocked}</div>}
      <ProgressBar progress={card.progress} />
      <div className="board-card-foot">
        <span>{progressText(card.progress)}</span>
        {card.staleDays !== null && <span>not updated in {plural(card.staleDays, 'day')}</span>}
        {card.url !== null && (
          <TrackerLink url={card.url} name={`Open ${card.key}`}>
            open in tracker
          </TrackerLink>
        )}
      </div>
      {move.control}
    </li>
  );
}

interface FeatureGroup {
  key: string;
  name: string;
  cards: BoardCard[];
}

/** Cards under their features, in feature-key order, those with no feature last. */
function byFeature(cards: readonly BoardCard[]): FeatureGroup[] {
  const groups = new Map<string, FeatureGroup>();
  const none: FeatureGroup = { key: '', name: 'No feature', cards: [] };
  for (const card of cards) {
    if (card.featureKey === null) {
      none.cards.push(card);
      continue;
    }
    const group = groups.get(card.featureKey) ?? {
      key: card.featureKey,
      // A feature that could not be read is still a group: its key is all there is to call it.
      name: card.feature?.title ?? card.featureKey,
      cards: [],
    };
    group.cards.push(card);
    groups.set(card.featureKey, group);
  }
  const ordered = [...groups.values()].sort((a, b) => compareKeys(a.key, b.key));
  return none.cards.length > 0 ? [...ordered, none] : ordered;
}

/** A column of slice cards: side by side on a wide screen, stacked on a phone. */
function Column({
  shown,
  cards,
  defects,
  countBy,
  grouped,
  quiet,
}: {
  shown: ShownColumn;
  /** True when an empty column must not say "Nothing here": see `quietColumns`. */
  quiet: boolean;
  /** The slices at this stage that the filter lets through. */
  cards: BoardCard[];
  /** The rows of defects: those at this stage are the first cards in the column. */
  defects: readonly DefectKind[];
  countBy: 'task' | 'slice';
  grouped: boolean;
}) {
  const headingId = useId();
  const bodyId = useId();
  const { column } = shown;
  const name = stageLabel(column.stage);
  const folded = isFolded(shown);
  const fold = shown.fold && { ...shown.fold, controls: bodyId };
  const zone = useDropZones();
  return (
    <UiBoardColumn
      title={name}
      head={<ColumnHead shown={{ ...shown, fold }} countBy={countBy} headingId={headingId} />}
      headingId={headingId}
      bodyId={bodyId}
      limit={column.state}
      folded={folded}
      bodyProps={zone(column.stage)}
    >
      {/* Folded, its cards are not rendered at all. */}
      {!folded && <DefectGroups kinds={defects} stage={column.stage} />}
      {folded ? null : cards.length === 0 ? (
        !quiet && defectsIn(defects, column.stage) === 0 && <p className="board-empty">Nothing here</p>
      ) : grouped ? (
        byFeature(cards).map((group) => (
          <div key={group.key} className="board-group">
            <h3>{group.name}</h3>
            <ul className="board-cards" aria-label={`${name}: ${group.name}`}>
              {group.cards.map((card) => (
                <Card key={card.key} card={card} />
              ))}
            </ul>
          </div>
        ))
      ) : (
        <ul className="board-cards" aria-label={`${name}: ${plural(cards.length, 'slice')}`}>
          {cards.map((card) => (
            <Card key={card.key} card={card} />
          ))}
        </ul>
      )}
    </UiBoardColumn>
  );
}

/** What a lane holds, in words that still say something when it is folded: "3 slices: 2 in build, 1 ready". */
function laneSummary(cards: readonly BoardCard[], columns: readonly ShownColumn[]): string {
  const where = columns
    .map(({ column }) => ({
      stage: column.stage,
      count: cards.filter((card) => sliceColumn(card.stage) === column.stage).length,
    }))
    .filter((at) => at.count > 0)
    .map((at) => `${at.count} ${stageInWords(at.stage)}`);
  const blocked = cards.filter((card) => card.blockerCount > 0).length;
  const parts = blocked > 0 ? [...where, `${blocked} blocked`] : where;
  return `${plural(cards.length, 'slice')}: ${parts.join(', ')}`;
}

function Lane({
  group,
  columns,
  folded,
  onFold,
}: {
  group: FeatureGroup;
  columns: readonly ShownColumn[];
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  const zone = useDropZones();
  return (
    <section className="board-lane" aria-labelledby={headingId}>
      <div className="board-lane-head">
        <h3 id={headingId}>
          <button
            type="button"
            className="board-fold"
            aria-expanded={!folded}
            aria-controls={bodyId}
            onClick={() => onFold(!folded)}
          >
            {group.name}
          </button>
        </h3>
        <span className="board-lane-summary">{laneSummary(group.cards, columns)}</span>
      </div>
      <div id={bodyId} className="board-lane-cells" hidden={folded}>
        {/* A folded column is a strip beside the lanes: it has no cell, and its cards are not rendered. */}
        {!folded &&
          columns
            .filter((shown) => !isFolded(shown))
            .map(({ column: { stage } }) => {
              const cards = group.cards.filter((card) => sliceColumn(card.stage) === stage);
              return (
                <div key={stage} className="board-lane-cell" {...zone(stage)}>
                  {cards.length > 0 && (
                    <ul className="board-cards" aria-label={`${stageLabel(stage)}: ${group.name}`}>
                      {cards.map((card) => (
                        <Card key={card.key} card={card} inLane />
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
      </div>
    </section>
  );
}

/** Slices as rows: one lane per feature across every column, so a feature reads left to right. */
function Lanes({
  columns,
  shown,
  defects,
  countBy,
  folded,
  onFold,
  onShowBacklog,
}: {
  columns: readonly ShownColumn[];
  shown: readonly BoardCard[];
  /** The rows of defects, which come before every feature. */
  defects: readonly DefectKind[];
  countBy: 'task' | 'slice';
  /** Whether the lane of this feature is folded away. */
  folded: (key: string) => boolean;
  onFold: (key: string, folded: boolean) => void;
  onShowBacklog: () => void;
}) {
  const every = byFeature(shown);
  // A feature whose every slice is in a column folded away would be a heading with nothing under it.
  const groups = every.filter(
    (group) =>
      !onlyInFolded(columns, (stage) => group.cards.some((card) => sliceColumn(card.stage) === stage)),
  );
  return (
    <LaneBoard columns={columns} countBy={countBy} min={210}>
      <DefectLanes
        kinds={defects}
        columns={columns}
        folded={folded}
        onFold={onFold}
        onShowBacklog={onShowBacklog}
      />
      <OnlyInFolded columns={columns} count={every.length - groups.length} one="feature" />
      {every.length === 0
        ? defects.length === 0 && <p className="board-empty">Nothing here</p>
        : groups.map((group) => (
            <Lane
              key={group.key}
              group={group}
              columns={columns}
              folded={folded(group.key)}
              onFold={(folded) => onFold(group.key, folded)}
            />
          ))}
    </LaneBoard>
  );
}

/**
 * On a phone a slice is headed in every column it has a task in. Its notes go under the first of
 * those in view, left to right: a column that is folded away shows nothing, so it cannot carry them.
 */
function notesColumns(lanes: readonly TaskLane[], columns: readonly ShownColumn[]): Map<string, Stage> {
  const open = columns.filter((shown) => !isFolded(shown)).map((shown) => shown.column.stage);
  const first = new Map<string, Stage>();
  for (const lane of lanes) {
    const stage = open.find((at) => laneHasCardIn(lane, at));
    if (stage !== undefined) first.set(lane.card.key, stage);
  }
  return first;
}

/** The morning summary beside the board on a wide screen. It scrolls on its own, as the board does. */
function WalkPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const headingId = useId();
  const panel = useRef<HTMLElement>(null);
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard
    <aside id={id} ref={panel} className="board-walk" aria-labelledby={headingId} tabIndex={0}>
      <div className="board-walk-head">
        <h2 id={headingId} className="board-walk-title">
          Walk the board
        </h2>
        <Link to="/walk">Open as a page</Link>
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
      </div>
      {/* Mounted only while open: nothing is asked of the server until someone wants it. Its Retry */}
      {/* leaves the keyboard here in the panel, not at the top of the page behind it. */}
      <WalkSummary level={3} focusAfterRetry={() => panel.current} />
    </aside>
  );
}

/** The morning summary on a phone: a section above the board that folds. */
function WalkSection({ open, onToggle }: { open: boolean; onToggle: (open: boolean) => void }) {
  const headingId = useId();
  const bodyId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <section className="board-walk-fold" aria-labelledby={headingId}>
      <h2 id={headingId} className="board-walk-title">
        <button
          type="button"
          ref={toggle}
          className="board-fold"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onToggle(!open)}
        >
          Walk the board
        </button>
      </h2>
      <div id={bodyId} className="board-walk-body" hidden={!open}>
        {open && (
          <>
            <p className="board-note">
              <Link to="/walk">Open as a page</Link>
            </p>
            <WalkSummary level={3} focusAfterRetry={() => toggle.current} />
          </>
        )}
      </div>
    </section>
  );
}

function Board({ board: read }: { board: BoardColumnsResponse }) {
  // Drawn with what the person has just asked for, until the server has answered.
  const board = useLocalMoves(read);
  const [view, setView] = useState<View>(rememberedView);
  const narrow = useNarrow();
  const filterId = useId();
  const walkId = useId();
  const walkButton = useRef<HTMLButtonElement>(null);
  useEffect(() => rememberView(view), [view]);

  const asTasks = view.cards === 'tasks';
  // A defect sits in a column as a slice does: every stage before ready is the one Backlog column.
  // Done once, here, so that nothing below compares a defect's stage with a column's and misses.
  const boardDefects = board.defects.map((defect) => ({ ...defect, stage: sliceColumn(defect.stage) }));
  // The board's own stages by name. A slice anywhere else, past proved above all, is not here.
  const onBoard = board.cards.filter((card) => onTeamBoard(card, view.showBacklog));
  const needle = view.filter.trim().toLowerCase();
  // The rows by kind of work that come before the slices, in both kinds of card.
  const defectsOnBoard = boardDefects.filter((defect) => defectOnBoard(defect, view.showBacklog));
  // Every defect the board was given, backlog included: what the rows and the opening line count.
  const defectsGiven = boardDefects.filter((defect) => isBoardStage(defect.stage));
  const defects = defectKinds(boardDefects, needle, view.showBacklog, board.teamsKnown);
  const defectsMatching = defects.reduce((sum, kind) => sum + kind.defects.length + kind.hidden.length, 0);
  const showBacklog = () => setView((current) => ({ ...current, showBacklog: true }));
  const { lanes, hiddenMatches } = asTasks
    ? taskLanes(onBoard, needle, view.showBacklog)
    : { lanes: [], hiddenMatches: 0 };
  const shown = asTasks
    ? lanes.map((lane) => lane.card)
    : needle === ''
      ? onBoard
      : onBoard.filter((card) => matches(card, needle));

  const serverColumns = teamColumns(board.columns, view.showBacklog);
  const columns: ShownColumn[] = serverColumns.map((column) => {
    const { stage } = column;
    // What the limit counted that is not below this heading: said beside the count, with why.
    const out = unseen(column, board.cards, { countBy: board.countBy, showBacklog: view.showBacklog });
    // Listed against not listed only where both are the same thing: tasks under a count of tasks.
    const unlisted = out !== null && (board.countBy === 'task') === asTasks ? out.count : 0;
    const slicesHere = plural(onBoard.filter((card) => sliceColumn(card.stage) === stage).length, 'slice');
    const work = asTasks
      ? tasksHere(onBoard, stage, unlisted)
      : unlisted > 0
        ? `${slicesHere} listed, ${unlisted} not listed`
        : slicesHere;
    // The defects below the heading are said first, as they are drawn first. Before any filter.
    const defectsHere = defectsOnBoard.filter((defect) => defect.stage === stage).length;
    const here = defectsText(column, defectsHere, work);
    const said = out === null ? { column, here } : { column, here, note: out.note };
    if (narrow) {
      // On a phone the columns stack, and each one folds.
      return {
        ...said,
        fold: {
          folded: view.collapsed.includes(stage),
          onFold: (folded) =>
            setView((current) => ({
              ...current,
              collapsed: folded
                ? [...new Set([...current.collapsed, stage])]
                : current.collapsed.filter((held) => held !== stage),
            })),
        },
      };
    }
    // On a wide screen only the last one does: what is done for the team can be put out of the way.
    if (stage !== 'proved') return said;
    return {
      ...said,
      fold: {
        folded: view.releaseFolded,
        onFold: (folded) => setView((current) => ({ ...current, releaseFolded: folded })),
      },
    };
  });

  // Lanes need the width: on a phone the columns stack, with sub-headings inside each.
  const sliceLanes = !asTasks && view.groupByFeature && !narrow;
  const taskRows = asTasks && !narrow;
  const laneKeys = [
    // The rows of defects are lanes like the others: they fold one by one and with Collapse all.
    ...(taskRows || sliceLanes ? defects.map((kind) => kind.key) : []),
    ...(taskRows
      ? lanes.map((lane) => lane.card.key)
      : sliceLanes
        ? byFeature(shown).map((group) => group.key)
        : []),
  ];
  const folding = taskRows ? 'collapsedSlices' : 'collapsedLanes';
  const setFolds = (folds: Folds) => setView((current) => ({ ...current, [folding]: folds }));
  const foldLane = (key: string, folded: boolean) =>
    setView((current) => ({ ...current, [folding]: withFold(current[folding], key, folded, laneKeys) }));
  const notesIn = asTasks && narrow ? notesColumns(lanes, columns) : new Map<string, Stage>();
  // With no slice on the page and defects that have no column to be in, an empty column that said
  // "Nothing here" would read as "no work": what is said above the columns is the whole truth.
  const quietColumns = shown.length === 0 && anyDefectHidden(defects);
  const closeWalk = () => {
    setView((current) => ({ ...current, walkOpen: false }));
    // The panel, and the Close button in it, are about to go: the keyboard goes back to what opened it.
    walkButton.current?.focus();
  };

  const opening = lede(serverColumns, onBoard.length, defectsGiven, view.showBacklog);
  // What a move would do to a limit, said before it is made. The count is the server's, of what
  // the limit counts: tasks or slices, and every defect.
  const advice = (issue: MoveIssue, toStage: Stage): string | null => {
    const column = board.columns.find((held) => held.stage === toStage);
    if (!column) return null;
    const said = (adding: number) =>
      limitAdvice({ name: stageLabel(toStage), count: column.count, limit: column.limit }, adding);
    // A slice is not asked here: the server looks at its gates when the move is asked for, and
    // asks once, for the comment, with what it read then. A task or a defect is not gated, so
    // it is still told of the limit first.
    if (issue.kind === 'slice') return null;
    return issue.kind === 'defect' || issue.kind === board.countBy ? said(1) : null;
  };

  return (
    <MovesBoard board="team" data={read} columnOf={sliceColumn} advice={advice}>
      <div className="board-status">
        <p className="board-lede">
          {opening.defects !== '' && `${opening.defects} `}
          {board.defectsPastBoard > 0 && (
            <>
              <PastBoard count={board.defectsPastBoard} />{' '}
            </>
          )}
          {opening.rest}
        </p>
        {/* The book: a team has one or two active slices. Said when a team has more. It advises. */}
        {board.activeSlices?.teams.map((one) => (
          <p key={one.team ?? ''} className="board-lede upstream-over-limit">
            {activeSlicesWords(one, board.activeSlices?.limit ?? 0, true)}
          </p>
        ))}
      </div>
      <Problems problems={board.problems} />
      {/* The top row, above the lanes: open production incidents and the build. It comes with the board. */}
      <BoardTopRow row={board.topRow} />
      <div className="toolbar">
        <span className="board-control">
          <label htmlFor={filterId}>Filter</label>
          <input
            id={filterId}
            type="search"
            maxLength={MAX_FILTER}
            value={view.filter}
            onChange={(event) => setView({ ...view, filter: event.target.value })}
          />
        </span>
        <fieldset className="board-control board-choice">
          <legend>Cards</legend>
          {(['tasks', 'slices'] as const).map((cards) => (
            <label key={cards}>
              <input
                type="radio"
                name="board-cards"
                checked={view.cards === cards}
                onChange={() => setView({ ...view, cards })}
              />
              {cards === 'tasks' ? 'Tasks' : 'Slices'}
            </label>
          ))}
        </fieldset>
        {(taskRows || sliceLanes) && (
          <span className="board-control">
            {/* "All", not a list of the lanes in view: every lane folds, however many there are. */}
            <IconButton name="Collapse all" direction="collapse" onClick={() => setFolds(ALL_FOLDED)} />
            <IconButton name="Expand all" direction="expand" onClick={() => setFolds(NO_FOLDS)} />
          </span>
        )}
        {needle !== '' && (
          <span className="board-control board-shown" role="status">
            Showing {shown.length} of {plural(onBoard.length, 'slice')}
            {defectsGiven.length > 0 && ` · ${defectsMatching} of ${plural(defectsGiven.length, 'defect')}`}
            {/* A task that matches but has no column to sit in makes no empty lane: it is said here. */}
            {hiddenMatches > 0 &&
              ` · ${hiddenMatches} ${hiddenMatches === 1 ? 'match' : 'matches'} in backlog, not shown`}
          </span>
        )}
        <span className="spacer" />
        {!narrow && (
          <button
            type="button"
            className="button"
            ref={walkButton}
            aria-expanded={view.walkOpen}
            aria-controls={view.walkOpen ? walkId : undefined}
            onClick={() => setView({ ...view, walkOpen: !view.walkOpen })}
          >
            Walk the board
          </button>
        )}
        <Menu label={view.showBacklog ? 'View' : 'View (1 hidden)'}>
          {!asTasks && (
            <label>
              <input
                type="checkbox"
                checked={view.groupByFeature}
                onChange={(event) => setView({ ...view, groupByFeature: event.target.checked })}
              />
              Swim lanes by feature
            </label>
          )}
          <label>
            <input
              type="checkbox"
              checked={view.showBacklog}
              onChange={(event) => setView({ ...view, showBacklog: event.target.checked })}
            />
            Show backlog
          </label>
        </Menu>
      </div>
      {narrow && (
        <WalkSection
          open={view.walkOpen}
          onToggle={(walkOpen) => setView((current) => ({ ...current, walkOpen }))}
        />
      )}
      {/* Rows say this in their own headings; where there are none it is said once, above the columns. */}
      {!(taskRows || sliceLanes) && <DefectsNotShown kinds={defects} onShowBacklog={showBacklog} />}
      <div className="board-split">
        <ScrollRegion label="Board columns">
          {taskRows ? (
            <TaskLanes
              columns={columns}
              lanes={lanes}
              defects={defects}
              countBy={board.countBy}
              folded={(key) => isLaneFolded(view.collapsedSlices, key)}
              onFold={foldLane}
              onShowBacklog={showBacklog}
            />
          ) : sliceLanes ? (
            <Lanes
              columns={columns}
              shown={shown}
              defects={defects}
              countBy={board.countBy}
              folded={(key) => isLaneFolded(view.collapsedLanes, key)}
              onFold={foldLane}
              onShowBacklog={showBacklog}
            />
          ) : (
            <UiBoard style={narrow ? undefined : trackStyle(columns, 210, 'minmax(210px, 1fr)')}>
              {columns.map((column) =>
                asTasks ? (
                  <TaskColumn
                    key={column.column.stage}
                    shown={column}
                    lanes={lanes}
                    defects={defects}
                    countBy={board.countBy}
                    showBacklog={view.showBacklog}
                    notesIn={notesIn}
                    quiet={quietColumns}
                  />
                ) : (
                  <Column
                    key={column.column.stage}
                    shown={column}
                    cards={shown.filter((card) => sliceColumn(card.stage) === column.column.stage)}
                    defects={defects}
                    countBy={board.countBy}
                    grouped={view.groupByFeature}
                    quiet={quietColumns}
                  />
                ),
              )}
            </UiBoard>
          )}
        </ScrollRegion>
        {!narrow && view.walkOpen && <WalkPanel id={walkId} onClose={closeWalk} />}
      </div>
      <p className="board-note">
        <MovesNote /> Work past proved is the release owner's, and is not on this board. Limits count{' '}
        {board.countBy}s
        {board.columns.some((column) => column.defects > 0) && ', and each defect once at its stage'}.
        {board.columns.some((column) => column.limitSuggested) &&
          ' A suggested limit is the book’s, shown because no limit is set for that column (board.limits).'}
        {board.columns.some((column) => column.defectsNotCounted > 0) &&
          ' A defect with no team is shown to every team and is not counted against one team’s limits.'}{' '}
        A slice or a defect is called not updated after {plural(board.staleAfterDays, 'day')} without a change
        in the tracker.
      </p>
    </MovesBoard>
  );
}

/**
 * The slice board: six columns, and the rows Urgent, Other defects and Slices. Cards are slices and
 * defects, never tasks. The slices row says how much of the team's slice limit is in use.
 */
function SliceBoardView({ board: read }: { board: BoardColumnsResponse }) {
  const board = useLocalMoves(read);
  const { choice: team } = useTeam();
  const [view, setView] = useState<View>(rememberedView);
  const narrow = useNarrow();
  const filterId = useId();
  const walkId = useId();
  const walkButton = useRef<HTMLButtonElement>(null);
  useEffect(() => rememberView(view), [view]);
  const needle = view.filter.trim().toLowerCase();
  const slices = needle === '' ? board.cards : board.cards.filter((card) => matches(card, needle));
  const defects =
    needle === ''
      ? board.defects
      : board.defects.filter((defect) =>
          [defect.key, defect.title].some((text) => text.toLowerCase().includes(needle)),
        );
  const hiddenDefects = board.defects.filter((defect) => defectColumn(defect, view.showBacklog) === null);
  const columns: ShownColumn[] = board.columns.map((column) => {
    const { stage } = column;
    const slicesHere = slices.filter((card) => sliceColumnOf(card.stage) === stage).length;
    const defectsHere = defects.filter((defect) => defectColumn(defect, view.showBacklog) === stage).length;
    const here = defectsText(column, defectsHere, plural(slicesHere, 'slice'));
    // These are held by a limit that is counted across columns, on the Slices row: said, so no column looks unlimited by mistake.
    const note =
      stage === 'shaping' || stage === 'specifying'
        ? 'covered by the shaping limit'
        : stage === 'in-build'
          ? 'covered by the slice limit'
          : undefined;
    const said: ShownColumn = note === undefined ? { column, here } : { column, here, note };
    if (narrow) {
      return {
        ...said,
        fold: {
          folded: view.collapsed.includes(stage),
          onFold: (folded) =>
            setView((current) => ({
              ...current,
              collapsed: folded
                ? [...new Set([...current.collapsed, stage])]
                : current.collapsed.filter((held) => held !== stage),
            })),
        },
      };
    }
    if (stage !== 'proved') return said;
    return {
      ...said,
      fold: {
        folded: view.releaseFolded,
        onFold: (folded) => setView((current) => ({ ...current, releaseFolded: folded })),
      },
    };
  });
  const opening = lede(
    board.columns,
    board.cards.length,
    board.defects.filter((defect) => defectColumn(defect, true) !== null),
    view.showBacklog,
  );
  const use = sliceUse(board);
  const closeWalk = () => {
    setView((current) => ({ ...current, walkOpen: false }));
    walkButton.current?.focus();
  };
  const foldRow = (key: string, folded: boolean) =>
    setView((current) => ({
      ...current,
      collapsedLanes: withFold(current.collapsedLanes, key, folded, [...ROW_KEYS]),
    }));
  return (
    <MovesBoard
      board="team"
      data={read}
      columnOf={(stage) => sliceColumnOf(stage) ?? stage}
      claim={(issue, toStage) => {
        // Only a slice of Committed that no team has, on a board for one team, moved to Shaping.
        if (issue.kind !== 'slice' || issue.stage !== 'committed' || toStage !== 'shaping') return null;
        const card = board.cards.find((one) => one.key === issue.key);
        return card && !card.owningTeam && team !== null && team !== '*' ? team : null;
      }}
    >
      <div className="board-status">
        <p className="board-lede">
          {opening.defects !== '' && `${opening.defects} `}
          {board.defectsPastBoard > 0 && (
            <>
              <PastBoard count={board.defectsPastBoard} />{' '}
            </>
          )}
          {opening.rest}
        </p>
        {use !== null && <p className="board-lede">Slice limit: {use}.</p>}
        {board.defectShare?.advice != null && <p className="board-lede">{board.defectShare.advice}</p>}
        {board.defects.filter((defect) => defect.urgent && defectColumn(defect, true) !== null).length >
          1 && (
          <p className="board-lede upstream-over-limit">
            {board.defects.filter((defect) => defect.urgent && defectColumn(defect, true) !== null).length}{' '}
            urgent defects are open. One urgent item at a time may go past a limit; the second is for the team
            to decide.
          </p>
        )}
        {board.committed !== undefined && board.committed.claimedByOthers > 0 && (
          <p className="board-note">
            {plural(board.committed.claimedByOthers, 'slice')} on the Committed list{' '}
            {board.committed.claimedByOthers === 1 ? 'has' : 'have'} been claimed by another team and{' '}
            {board.committed.claimedByOthers === 1 ? 'is' : 'are'} not shown here.
          </p>
        )}
        {board.activeSlices?.teams.map((one) => (
          <p key={one.team ?? ''} className="board-lede upstream-over-limit">
            {activeSlicesWords(one, one.limit ?? board.activeSlices?.limit ?? 0, true)}
          </p>
        ))}
        {reviewUse(board) !== null && <p className="board-lede upstream-over-limit">{reviewUse(board)}</p>}
      </div>
      <Problems problems={board.problems} />
      <BoardTopRow row={board.topRow} />
      <div className="toolbar">
        <span className="board-control">
          <label htmlFor={filterId}>Filter</label>
          <input
            id={filterId}
            type="search"
            maxLength={MAX_FILTER}
            value={view.filter}
            onChange={(event) => setView({ ...view, filter: event.target.value })}
          />
        </span>
        {needle !== '' && (
          <span className="board-control board-shown" role="status">
            Showing {slices.length} of {plural(board.cards.length, 'slice')}
            {board.defects.length > 0 && ` · ${defects.length} of ${plural(board.defects.length, 'defect')}`}
          </span>
        )}
        <span className="spacer" />
        {!narrow && (
          <button
            type="button"
            className="button"
            ref={walkButton}
            aria-expanded={view.walkOpen}
            aria-controls={view.walkOpen ? walkId : undefined}
            onClick={() => setView({ ...view, walkOpen: !view.walkOpen })}
          >
            Walk the board
          </button>
        )}
        <Menu label={view.showBacklog ? 'View' : 'View (1 hidden)'}>
          <label>
            <input
              type="checkbox"
              checked={view.showBacklog}
              onChange={(event) => setView({ ...view, showBacklog: event.target.checked })}
            />
            Show backlog
          </label>
        </Menu>
      </div>
      {narrow && (
        <WalkSection
          open={view.walkOpen}
          onToggle={(walkOpen) => setView((current) => ({ ...current, walkOpen }))}
        />
      )}
      {hiddenDefects.length > 0 && (
        <p className="board-note board-not-shown">
          {plural(hiddenDefects.length, 'defect')} in backlog, not shown.{' '}
          <button
            type="button"
            className="button board-show-backlog"
            onClick={() => setView((current) => ({ ...current, showBacklog: true }))}
          >
            Show backlog
          </button>
        </p>
      )}
      <div className="board-split">
        <ScrollRegion label="Board columns">
          {narrow ? (
            <UiBoard>
              {columns.map((shown) => (
                <SliceColumn
                  key={shown.column.stage}
                  shown={shown}
                  slices={slices}
                  defects={defects}
                  showBacklog={view.showBacklog}
                />
              ))}
            </UiBoard>
          ) : (
            <SliceRows
              board={board}
              columns={columns}
              slices={slices}
              defects={defects}
              showBacklog={view.showBacklog}
              folded={(key) => isLaneFolded(view.collapsedLanes, key)}
              onFold={foldRow}
            />
          )}
        </ScrollRegion>
        {!narrow && view.walkOpen && <WalkPanel id={walkId} onClose={closeWalk} />}
      </div>
      <p className="board-note">
        <MovesNote /> Work past proved is the release owner's, and is not on this board. Limits count slices
        {board.columns.some((column) => column.defects > 0) && ', and each defect once at its column'}.
        {board.columns.some((column) => column.limitSuggested) &&
          ' A suggested limit is the book’s, shown because no limit is set for that column (board.limits).'}
        {board.sliceLimit?.suggested === true &&
          ' The slice limit is the book’s suggestion of two, because no slice limit is set (board.sliceLimit).'}{' '}
        A slice or a defect is called not updated after {plural(board.staleAfterDays, 'day')} without a change
        in the tracker.
      </p>
    </MovesBoard>
  );
}

/** What the page does and does not do to a ticket: nothing, unless the person can move work and does. */
function MovesNote() {
  return useMover()
    ? 'A key opens the slice here, or its ticket in the tracker. A card you move is moved in Jira, as you, with your own account: Rangefinder moves nothing by itself and keeps no stage of its own.'
    : 'Read-only: a key opens the slice here, or its ticket in the tracker, and nothing on this page moves a ticket.';
}

export function ColumnBoardPage() {
  const { query } = useTeam();
  const load = useCallback(() => api.getBoardColumns(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Team board');
  return (
    <section className="board-page">
      <h1>Team board</h1>
      {state.status === 'loading' && <Loading>Loading the board</Loading>}
      {state.status === 'failed' && <BoardLoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' &&
        // Only what could ever be on this board counts: work past proved is not in flight here.
        // A defect is work in flight whether or not any slice is.
        (state.data.cards.some((card) => isBoardStage(card.stage)) ||
        state.data.defects.some((defect) => isBoardStage(defect.stage)) ? (
          state.data.countBy === 'slice' ? (
            <SliceBoardView board={state.data} />
          ) : (
            <Board board={state.data} />
          )
        ) : (
          <>
            <Problems problems={state.data.problems} />
            <p className="notice">No slices in flight</p>
            {/* Nothing on this board is not the same as no defects: these are on the Release board. */}
            {state.data.defectsPastBoard > 0 && (
              <p className="board-lede">
                <PastBoard count={state.data.defectsPastBoard} />
              </p>
            )}
            <p className="board-note">
              <Link to="/walk">Walk the board: the morning summary</Link>
            </p>
          </>
        ))}
    </section>
  );
}
