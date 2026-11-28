import {
  asLine,
  compareRank,
  type Feature,
  isReleased,
  MAX_POSITION_WHYS_READ,
  MAX_SHAPES_READ,
  type PositionWhy,
  positionWhyBrief,
  type ShapedAhead,
  type ShapesResponse,
  type SliceCardBrief,
  type Stage,
  shapedAheadWords,
  sliceCardMarks,
  sliceNamesWords,
  type UpstreamCard,
  type UpstreamResponse,
  workKindSaid,
} from '@rangefinder-dev/core/model';
import {
  type CSSProperties,
  createContext,
  type DragEvent,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { api } from './api';
import { matchingText, ShowMore, useCap, useHeadsHeight } from './board-cells';
import { ALL_FOLDED, FoldsSchema, isLaneFolded, laneId, NO_FOLDS, withFold } from './board-folds';
import { BoardLoadError, compareKeys, plural, ScrollRegion, useNarrow } from './board-shared';
import { DueForReview, undecidedWords, useLearnReleased } from './learn-upstream';
import { Loading, Problems, useLoad, usePageTitle } from './load';
import { useModules } from './modules';
import { MoveStatusLine, MovesBoard, RankControls, useDropZones, useMoveCard, useMover } from './moves';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';
import './upstream.css';

/**
 * The book's upstream board: what has been committed to, for whoever owns priority. Exactly the
 * book's six columns, one card per slice: asked for, being shaped, committed, in delivery, released
 * and closed. How far through delivery a slice is matters less here than whether it has been
 * promised, whether it has started and whether it has gone out.
 */
type ColumnId = 'proposed' | 'being-sliced' | 'committed' | 'in-delivery' | 'released' | 'closed';

interface ColumnSpec {
  id: ColumnId;
  /** The column's name where it stands alone: a cell's sub-heading, a list's name. */
  name: string;
  /** The column inside a sentence: "2 in backlog, 1 in delivery". */
  words: string;
}

const COLUMNS: readonly ColumnSpec[] = [
  { id: 'proposed', name: 'Proposed', words: 'proposed' },
  { id: 'being-sliced', name: 'Being shaped', words: 'being shaped' },
  { id: 'committed', name: 'Committed', words: 'committed' },
  { id: 'in-delivery', name: 'In delivery', words: 'in delivery' },
  { id: 'released', name: 'Released', words: 'released' },
  { id: 'closed', name: 'Closed', words: 'closed' },
];

/** The columns each tick box shows or hides: what is not yet promised, and what has gone out. */
const BEFORE_COMMITTED: readonly ColumnId[] = ['proposed', 'being-sliced'];
const GONE_OUT: readonly ColumnId[] = ['released', 'closed'];

/**
 * Where each stage is drawn. Backlog (the tracker says no more than "not ready") is with what has
 * been asked for; ready is committed work waiting to start, and its chip says so; everything from
 * in build until it is out is one column, and each chip there says which. Every stage is named, so
 * one added later does not compile until it has been given a column: nothing is ever drawn under a
 * column that does not exist.
 */
const COLUMN_OF: Record<Stage, ColumnId> = {
  backlog: 'proposed',
  proposed: 'proposed',
  'being-sliced': 'being-sliced',
  committed: 'committed',
  ready: 'committed',
  'in-build': 'in-delivery',
  'in-review': 'in-delivery',
  handover: 'in-delivery',
  'in-testing': 'in-delivery',
  'ready-for-release': 'in-delivery',
  'in-release-testing': 'in-delivery',
  released: 'released',
  closed: 'closed',
};

/** Whether a chip says its stage: where its column holds more than one, and the stage is not the column's own. */
const saysStage = (stage: Stage): boolean => columnOf(stage) === 'in-delivery' || stage === 'ready';

const columnOf = (stage: Stage): ColumnId => COLUMN_OF[stage];

/**
 * The stage a column stands for when a slice is dropped on it. In delivery holds six stages and
 * names none: nothing can be moved into it from this board, and the server refuses it too.
 */
const STAGE_OF: Record<ColumnId, Stage> = {
  proposed: 'proposed',
  'being-sliced': 'being-sliced',
  committed: 'committed',
  'in-delivery': 'in-build',
  released: 'released',
  closed: 'closed',
};

const STORAGE_KEY = 'rangefinder.upstream-view';

/**
 * How one person looks at this board. Each setting falls back on its own, so one bad value (an
 * older version's, or a hand edit) does not throw the rest away.
 */
const MAX_FILTER = 200;

const ViewSchema = z.object({
  /**
   * Proposed and Being shaped. A view stored before these columns held `showBacklog`: it is not a
   * setting any more and is passed over, so that view is read without error and shows every column.
   */
  showProposed: z.boolean().catch(true),
  showReleased: z.boolean().catch(true),
  /** Why each slice is where it is, one line on its card. Off until asked for: it is read from notes on the tickets. */
  showWhys: z.boolean().catch(false),
  /** Each slice's tier and needed-by point, as quiet marks on its card. Off until asked for: read from notes on the tickets. */
  showCards: z.boolean().catch(false),
  filter: z.string().max(MAX_FILTER).catch(''),
  /** The rows folded away, by feature key; the row of slices with no feature is ''. */
  collapsed: FoldsSchema,
  /** The order asked for. It is only ever used when the tracker gave a rank: without one there is no choice. */
  order: z.enum(['rank', 'key']).catch('rank'),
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

interface Row {
  /** The feature's key, cut to what the stored view will hold; '' for slices with no feature. */
  key: string;
  name: string;
  feature: Feature | null;
  cards: UpstreamCard[];
}

/** Slices in the order of commitment: by rank, one with no rank after every one that has, then by key. */
const byRankThenKey = (a: UpstreamCard, b: UpstreamCard): number =>
  compareRank(a.rank, b.rank) || compareKeys(a.key, b.key);
const byKey = (a: UpstreamCard, b: UpstreamCard): number => compareKeys(a.key, b.key);

/**
 * How high a feature stands: the best rank among its slices that have not gone out and are in a
 * column on the page. What is released or closed is done, however high it once ranked, so it says nothing
 * about what comes next; and a slice in a hidden column lifts no feature, or a row would stand
 * first for a reason nobody can see. Null when no such slice has a rank.
 */
function bestRankInFlight(
  cards: readonly UpstreamCard[],
  onPage: (card: UpstreamCard) => boolean,
): string | null {
  let best: string | null = null;
  for (const card of cards) {
    if (!isReleased(card.stage) && onPage(card) && compareRank(card.rank, best) < 0) best = card.rank;
  }
  return best;
}

/**
 * One row per feature; slices with no feature share a last row. By rank, the features are in the
 * order of their best slice in flight in the columns shown (`onPage`, null for key order), those
 * with none after them; in key order otherwise, and between features that rank the same.
 */
function rowsOf(cards: readonly UpstreamCard[], onPage: ((card: UpstreamCard) => boolean) | null): Row[] {
  const rows = new Map<string, Row>();
  const none: Row = { key: '', name: 'No feature', feature: null, cards: [] };
  for (const card of cards) {
    if (card.featureKey === null) {
      none.cards.push(card);
      continue;
    }
    const row = rows.get(card.featureKey) ?? {
      key: laneId(card.featureKey),
      // A feature that could not be read is still a row: its key is all there is to call it.
      name: card.feature?.title ?? card.featureKey,
      feature: card.feature,
      cards: [],
    };
    row.cards.push(card);
    rows.set(card.featureKey, row);
  }
  const ordered = [...rows.entries()]
    .map(([key, row]) => ({ key, row, best: onPage ? bestRankInFlight(row.cards, onPage) : null }))
    .sort((a, b) => compareRank(a.best, b.best) || compareKeys(a.key, b.key))
    .map(({ row }) => row);
  return none.cards.length > 0 ? [...ordered, none] : ordered;
}

const inColumn = (cards: readonly UpstreamCard[], id: ColumnId): UpstreamCard[] =>
  cards.filter((card) => columnOf(card.stage) === id);

/** "2 proposed, 1 committed, 2 in delivery": where the slices are, left to right. */
function whereInWords(cards: readonly UpstreamCard[]): string[] {
  return COLUMNS.flatMap((column) => {
    const count = inColumn(cards, column.id).length;
    return count === 0 ? [] : [`${count} ${column.words}`];
  });
}

/** What a row holds, in words that still say something when it is folded. */
function summary(cards: readonly UpstreamCard[]): string {
  const blocked = cards.filter((card) => card.blockerCount > 0).length;
  const parts = blocked > 0 ? [...whereInWords(cards), `${blocked} blocked`] : whereInWords(cards);
  return `${plural(cards.length, 'slice')}: ${parts.join(', ')}`;
}

const windowInWords = (days: number): string => `last ${plural(days, 'day')}`;

/** A column's heading. Released and Closed say how far back they go, so an empty one is not read as "never". */
const heading = (column: ColumnSpec, releasedWithinDays: number): string =>
  GONE_OUT.includes(column.id) ? `${column.name}, ${windowInWords(releasedWithinDays)}` : column.name;

/**
 * How many slices a column holds, in words. In delivery, when it has a limit, is said against it:
 * "5 of 4 slices, over limit". That count is the server's, of every slice in delivery for the team
 * shown, so no filter changes it; the state is in the words, never in a colour alone.
 */
function countInWords(column: ColumnSpec, board: UpstreamResponse): { text: string; warn: boolean } {
  const { count, limit, state } = board.inDelivery;
  if (column.id !== 'in-delivery' || limit === null) {
    return { text: plural(inColumn(board.cards, column.id).length, 'slice'), warn: false };
  }
  const against = `${count} of ${plural(limit, 'slice')}`;
  if (state === 'over') return { text: `${against}, over limit`, warn: true };
  if (state === 'at') return { text: `${against}, at limit`, warn: true };
  return { text: against, warn: false };
}

/** Where a slice may be put in the order of rank from where it is listed: null where there is nowhere to go. */
interface RankPlaces {
  above: string | null;
  below: string | null;
  top: string | null;
}

/** The whys of the slices on the board, by key, while they are shown. Empty when they are not. */
const WhysContext = createContext<ReadonlyMap<string, PositionWhy>>(new Map());
/** How many slices' whys are asked for at once: what the server reads for one request. */
const WHYS_ASKED = MAX_POSITION_WHYS_READ;
const NO_WHYS: ReadonlyMap<string, PositionWhy> = new Map();
/** What the slice cards of the board say, by key, while they are shown: each card's marks, and where a slice is forecast later than it is needed. */
interface CardsShown {
  cards: Readonly<Record<string, SliceCardBrief>>;
  /** Where each slice stands against its needed-by point, in words. */
  said: Readonly<Record<string, string>>;
  /** Those that are late, at risk or past their date. */
  atRisk: readonly string[];
}
const NO_CARDS: CardsShown = { cards: {}, said: {}, atRisk: [] };
const CardsContext = createContext<CardsShown>(NO_CARDS);
/** The designer and the technical lead of the slices being shaped, by key. Empty where Specify is off. */
type ShapeNames = ShapesResponse['shapes'];
const NamesContext = createContext<ShapeNames>({});
const NO_NAMES: ShapeNames = {};

/** Who is shaping a slice, in a few words: only the roles that are named. Null when neither is. */
function shapingWords(names: ShapeNames[string] | undefined): string | null {
  if (!names) return null;
  const parts = [
    ...(names.designer ? [`Designer: ${names.designer}.`] : []),
    ...(names.technicalLead ? [`Technical lead: ${names.technicalLead}.`] : []),
  ];
  return parts.length > 0 ? parts.join(' ') : null;
}

function Chip({
  card,
  sayStage,
  rank,
  next,
}: {
  card: UpstreamCard;
  sayStage: boolean;
  rank: RankPlaces | null;
  /** True for the one Committed slice that is first in the order of work. */
  next: boolean;
}) {
  // A title is shown on two lines at most. Whether this one was cut depends on the width it was
  // given, so it is asked when the pointer or the keyboard arrives: only then is a tooltip wanted,
  // and a title that only repeats what is in view would be read out twice.
  const [cut, setCut] = useState(false);
  const titleRef = useRef<HTMLSpanElement>(null);
  const measure = () => {
    const title = titleRef.current;
    if (title) setCut(title.scrollHeight > title.clientHeight);
  };
  const why = useContext(WhysContext).get(card.key);
  const cardsShown = useContext(CardsContext);
  const marks = cardsShown.cards[card.key] ? sliceCardMarks(cardsShown.cards[card.key] ?? {}) : [];
  const neededBySaid = cardsShown.said[card.key];
  // Only for a slice being shaped: roles on the slice, as names typed. Not assignees.
  const shapingNames = useContext(NamesContext)[card.key];
  const shaping = shapingWords(card.stage === 'being-sliced' ? shapingNames : undefined);
  const kind = workKindSaid(card);
  const mover = useMover();
  const move = useMoveCard({ key: card.key, stage: card.stage, kind: 'slice', movable: card.movable });
  // A ranked slice dragged onto another of the same column is put just before it.
  const takes = (): string | null => {
    const dragged = mover?.dragging.current;
    if (!mover || rank === null || !dragged || dragged.key === card.key) return null;
    // One request at a time for a card: while one is on its way, it is not dropped anywhere.
    if (mover.busy(dragged.key)) return null;
    return columnOf(dragged.stage) === columnOf(card.stage) ? dragged.key : null;
  };
  const reorder =
    mover && rank !== null
      ? {
          draggable: true as const,
          onDragStart: (event: DragEvent) => {
            mover.dragging.current = mover.busy(card.key)
              ? null
              : { key: card.key, stage: card.stage, kind: 'slice', movable: card.movable };
            event.dataTransfer?.setData('text/plain', card.key);
          },
          onDragEnd: () => {
            mover.dragging.current = null;
          },
          onDragOver: (event: DragEvent) => {
            if (takes() !== null) event.preventDefault();
          },
          onDrop: (event: DragEvent) => {
            const dragged = takes();
            if (dragged === null) return;
            // Taken here: the cell behind must not also read it as a move to its column.
            event.preventDefault();
            event.stopPropagation();
            mover.dragging.current = null;
            mover.rank(dragged, { before: card.key });
          },
        }
      : {};
  return (
    <li {...move.item} {...reorder}>
      {/* Ticket text is rendered as text: React escapes it, and nothing here reads it as markup. */}
      <Link
        className="upstream-chip"
        to={`/slices/${encodeURIComponent(card.key)}`}
        onMouseEnter={measure}
        onFocus={measure}
      >
        <span className="board-key">{card.key}</span>{' '}
        <span className="upstream-chip-title" ref={titleRef} title={cut ? card.title : undefined}>
          {card.title}
        </span>
        {/* A spike or enabling work says so, in words: it is not a slice. */}
        {kind && (
          <>
            {' '}
            <span className="upstream-chip-note">{kind}</span>
          </>
        )}
        {next && (
          <>
            {' '}
            <span className="upstream-chip-note upstream-chip-next">Next</span>
          </>
        )}
        {sayStage && (
          <>
            {' '}
            <span className="upstream-chip-stage">{stageLabel(card.stage)}</span>
          </>
        )}
        {card.blockerCount > 0 && (
          <>
            {' '}
            <span className="upstream-chip-note">blocked</span>
          </>
        )}
        {card.staleDays !== null && (
          <>
            {' '}
            <span className="upstream-chip-note">not updated in {plural(card.staleDays, 'day')}</span>
          </>
        )}
        {shaping && <span className="upstream-chip-why">{shaping}</span>}
        {/* The slice card, as quiet marks: the tier, the needed-by point, and the size only when too big. */}
        {marks.map((mark) => (
          <span key={mark} className="upstream-chip-why">
            {mark}
          </span>
        ))}
        {neededBySaid && <span className="upstream-chip-why">{asLine(neededBySaid)}</span>}
        {/* One line, cut short: the whole of it is on the slice's page, where this link goes. */}
        {why && (
          <span className="upstream-chip-why">
            Why here: {positionWhyBrief(why.why, 80)}
            {why.orderChanged ? ' (the order has changed since)' : ''}
          </span>
        )}
      </Link>
      {move.control}
      {rank !== null && (
        <RankControls issueKey={card.key} above={rank.above} below={rank.below} top={rank.top} />
      )}
      {/* A slice with no column to go to has no control to say what a reorder did: it is said here. */}
      {move.control === null && <MoveStatusLine issueKey={card.key} />}
    </li>
  );
}

/** One feature's slices in one column. A very long one shows its first few and a button for the rest. */
function Cell({
  column,
  cards,
  rowName,
  label,
  narrow,
  topRanked,
  nextKey,
}: {
  column: ColumnSpec;
  /** In the order the board is in. */
  cards: readonly UpstreamCard[];
  /**
   * The highest-ranked slice in flight of this column on the whole board, where the board is in
   * rank order; undefined where it is not, and nothing can be reordered.
   */
  topRanked: string | null | undefined;
  /** The key of the Committed slice that is first in the order of work, where that is known. */
  nextKey: string | null;
  rowName: string;
  /** The column's heading, for where the rows stack and the shared headings above are gone. */
  label: string;
  narrow: boolean;
}) {
  const cap = useCap(cards);
  // Under the feature's own heading, which is a level higher where the rows stack.
  const Label = narrow ? 'h3' : 'h4';
  const where = `${column.name}: ${rowName}`;
  const zone = useDropZones();
  // Only slices with a rank that are not yet out have a place in the order to change.
  const ranked =
    topRanked === undefined
      ? []
      : // A slice the server would not move is not one it would reorder either.
        cards.filter((card) => card.rank !== null && !isReleased(card.stage) && card.movable !== false);
  const places = (card: UpstreamCard): RankPlaces | null => {
    const at = ranked.indexOf(card);
    if (at === -1) return null;
    return {
      above: ranked[at - 1]?.key ?? null,
      below: ranked[at + 1]?.key ?? null,
      top: topRanked === null || topRanked === undefined || topRanked === card.key ? null : topRanked,
    };
  };
  return (
    <div className="upstream-cell" {...zone(STAGE_OF[column.id])}>
      <Label className="upstream-cell-label">{label}</Label>
      <ul className="upstream-chips" aria-label={where}>
        {cap.shown.map((card) => (
          <Chip
            key={card.key}
            card={card}
            sayStage={saysStage(card.stage)}
            rank={places(card)}
            next={card.key === nextKey}
          />
        ))}
      </ul>
      <ShowMore cap={cap} where={where} />
    </div>
  );
}

/** A cell with nothing in it: still somewhere a slice can be dropped. */
function EmptyCell({ column }: { column: ColumnSpec }) {
  const zone = useDropZones();
  return <div className="upstream-cell upstream-cell-empty" {...zone(STAGE_OF[column.id])} />;
}

function FeatureRow({
  row,
  columns,
  isShown,
  topRanked,
  nextKey,
  compare,
  filtered,
  releasedWithinDays,
  narrow,
  folded,
  onFold,
}: {
  row: Row;
  /** The order of the chips within a cell. */
  compare: (a: UpstreamCard, b: UpstreamCard) => number;
  /** Per column, the highest-ranked slice in flight on the board. Absent where the board is not in rank order. */
  topRanked?: (column: ColumnId) => string | null;
  /** The key of the Committed slice that is first in the order of work, where that is known. */
  nextKey: string | null;
  columns: readonly ColumnSpec[];
  /** Whether a card is drawn: in a column that is shown, and let through by the filter. */
  isShown: (card: UpstreamCard) => boolean;
  filtered: boolean;
  releasedWithinDays: number;
  narrow: boolean;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  // Where the rows stack there are no column headings above, and the feature comes straight under the page's.
  const Heading = narrow ? 'h2' : 'h3';
  const onPage = row.cards.filter((card) => columns.some((column) => column.id === columnOf(card.stage)));
  return (
    <section className="upstream-row" aria-labelledby={headingId}>
      <div className="upstream-row-head">
        <Heading id={headingId}>
          <button
            type="button"
            className="board-fold upstream-fold"
            aria-expanded={!folded}
            aria-controls={bodyId}
            onClick={() => onFold(!folded)}
          >
            {row.name}
          </button>
        </Heading>
        {/* Always of the whole feature: under a filter a feature must not read as nearly empty. */}
        <p className="upstream-summary">{summary(row.cards)}</p>
        {filtered && (
          <p className="upstream-summary upstream-matching">
            {matchingText(onPage.filter(isShown).length, onPage.length, row.cards.length)}
          </p>
        )}
        {row.feature?.url && (
          <p className="upstream-out">
            <TrackerLink url={row.feature.url} name={`Open ${row.name}`}>
              open in tracker
            </TrackerLink>
          </p>
        )}
      </div>
      <div id={bodyId} className="upstream-cells" hidden={folded}>
        {!folded &&
          columns.map((column) => {
            const cards = inColumn(row.cards, column.id).filter(isShown).sort(compare);
            // An empty cell still holds its place under the column's heading; there is nothing in it to read.
            if (cards.length === 0) return <EmptyCell key={column.id} column={column} />;
            return (
              <Cell
                key={column.id}
                column={column}
                topRanked={topRanked?.(column.id)}
                nextKey={nextKey}
                cards={cards}
                rowName={row.name}
                label={heading(column, releasedWithinDays)}
                narrow={narrow}
              />
            );
          })}
      </div>
    </section>
  );
}

function matches(card: UpstreamCard, needle: string): boolean {
  return [card.key, card.title, card.feature?.title ?? card.featureKey ?? ''].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

function Board({ board }: { board: UpstreamResponse }) {
  const [view, setView] = useState<View>(rememberedView);
  useEffect(() => rememberView(view), [view]);
  const narrow = useNarrow();
  const { heads, height } = useHeadsHeight();

  const filterId = useId();
  // A board with no rank on any slice has one order it can be in, whatever was chosen before.
  const ranked = board.cards.some((card) => card.rank !== null);
  const byRank = ranked && view.order === 'rank';
  const needle = view.filter.trim().toLowerCase();
  const [onlyNamedOff, setOnlyNamedOff] = useState(false);
  const textFiltered = needle !== '';
  const filtered = textFiltered || (onlyNamedOff && board.names !== undefined);
  const columns = COLUMNS.filter(
    (column) =>
      (view.showProposed || !BEFORE_COMMITTED.includes(column.id)) &&
      (view.showReleased || !GONE_OUT.includes(column.id)),
  );
  // The filter works on what is on the page: a slice in a hidden column is neither matched nor counted.
  const onPage = board.cards.filter((card) => columns.some((column) => column.id === columnOf(card.stage)));
  // "Show only these": the slices not named in the form. A way of looking for now, not a
  // setting of the board: it is not remembered.
  const namesOnly = onlyNamedOff && board.names !== undefined;
  const shown = new Set(
    onPage
      .filter((card) => !textFiltered || matches(card, needle))
      .filter((card) => !namesOnly || card.nameOff === true)
      .map((c) => c.key),
  );
  const isShown = (card: UpstreamCard) => shown.has(card.key);
  const inColumnShown = (card: UpstreamCard) => columns.some((column) => column.id === columnOf(card.stage));
  const allRows = rowsOf(board.cards, byRank ? inColumnShown : null);
  // Of the slices drawn: those are the ones a reader sees placed after the ranked ones.
  const unranked = byRank ? board.cards.filter((card) => isShown(card) && card.rank === null).length : 0;
  // Under a filter, rows with nothing matching are left out. With none, every feature keeps its row,
  // even one whose slices are all in hidden columns: its summary still says what it holds.
  const rows = filtered ? allRows.filter((row) => row.cards.some(isShown)) : allRows;
  const fold = (key: string, folded: boolean) =>
    setView((current) => ({
      ...current,
      collapsed: withFold(
        current.collapsed,
        key,
        folded,
        allRows.map((row) => row.key),
      ),
    }));
  // Why each slice is where it is: asked for only when the box is ticked, for the slices on the
  // page that have not gone out, in the order of the page, and no more than one request reads.
  const noteKeys = (on: boolean): string =>
    on
      ? allRows
          .flatMap((row) => row.cards)
          .filter((card) => inColumnShown(card) && !GONE_OUT.includes(columnOf(card.stage)))
          .map((card) => card.key)
          .slice(0, WHYS_ASKED)
          .join(',')
      : '';
  // With the cards shown, the whys come with them from one reading of each ticket: they are
  // never asked for apart.
  const whyKeys = noteKeys(view.showWhys && !view.showCards);
  const cardKeys = noteKeys(view.showCards);
  const [whys, setWhys] = useState<{
    keys: string;
    found: ReadonlyMap<string, PositionWhy>;
    failed: boolean;
  }>({
    keys: '',
    found: NO_WHYS,
    failed: false,
  });
  useEffect(() => {
    if (whyKeys === '') return;
    let current = true;
    api.getPositionWhys(whyKeys.split(',')).then(
      (answer) => {
        if (current) setWhys({ keys: whyKeys, found: new Map(Object.entries(answer.whys)), failed: false });
      },
      () => {
        if (current) setWhys({ keys: whyKeys, found: NO_WHYS, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [whyKeys]);
  const { query } = useTeam();
  const [cards, setCards] = useState<{
    keys: string;
    found: CardsShown;
    whys: ReadonlyMap<string, PositionWhy>;
    notRead: number;
    failed: boolean;
  }>({ keys: '', found: NO_CARDS, whys: NO_WHYS, notRead: 0, failed: false });
  useEffect(() => {
    if (cardKeys === '') return;
    let current = true;
    api.getSliceCards(cardKeys.split(','), query).then(
      (answer) => {
        if (current)
          setCards({
            keys: cardKeys,
            found: { cards: answer.cards, said: answer.neededBySaid, atRisk: answer.atRisk },
            whys: new Map(Object.entries(answer.whys)),
            notRead: answer.notRead,
            failed: false,
          });
      },
      () => {
        if (current) setCards({ keys: cardKeys, found: NO_CARDS, whys: NO_WHYS, notRead: 0, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [cardKeys, query]);
  const cardsRead = view.showCards && cards.keys === cardKeys && cardKeys !== '';
  const cardsShown = cardsRead ? cards.found : NO_CARDS;
  const lateKeys = cardsShown.atRisk;
  const whysShown = !view.showWhys
    ? NO_WHYS
    : view.showCards
      ? cardsRead
        ? cards.whys
        : NO_WHYS
      : whys.keys === whyKeys
        ? whys.found
        : NO_WHYS;
  // Shape, only where the Specify module is on: who is shaping the slices in Being shaped, and
  // which teams have more slices shaped and not started than the limit. Each is read beside the
  // board, never as part of it; failing, each says nothing and the board stands.
  const specifyOn = useModules()?.specify === true;
  const shapingKeys = specifyOn
    ? board.cards
        .filter((card) => card.stage === 'being-sliced')
        .map((card) => card.key)
        .slice(0, MAX_SHAPES_READ)
        .join(',')
    : '';
  const [names, setNames] = useState<{ keys: string; found: ShapeNames }>({ keys: '', found: NO_NAMES });
  useEffect(() => {
    if (shapingKeys === '') return;
    let current = true;
    api.getShapes(shapingKeys.split(',')).then(
      (answer) => {
        if (current) setNames({ keys: shapingKeys, found: answer.shapes });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [shapingKeys]);
  const namesShown = names.keys === shapingKeys ? names.found : NO_NAMES;
  const [asked, setAsked] = useState<ShapedAhead | null>(null);
  useEffect(() => {
    if (!specifyOn) return;
    let current = true;
    setAsked(null);
    api.getShapedAhead(query).then(
      (answer) => {
        if (current) setAsked(answer);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [specifyOn, query]);
  // With Specify off the board's own answer carries it, when a team is over.
  const ahead = specifyOn ? asked : (board.shaped ?? null);
  const aheadOver = ahead === null || ahead.limit === null ? [] : ahead.teams.filter((one) => one.over);
  // Learn, only with the release module on: how much is released and not yet decided.
  const releaseOn = useModules()?.release === true;
  const learn = useLearnReleased(releaseOn, query);
  const undecidedLine = learn === null ? null : undecidedWords(learn.undecided.teams);
  const due = learn?.due ?? null;
  const within = windowInWords(board.releasedWithinDays);
  // The counts of released and closed slices are only of those inside the window, so the sentence says the window.
  const lede = whereInWords(board.cards)
    .map((part) => (/ (released|closed)$/.test(part) ? `${part} in the ${within}` : part))
    .join(', ');
  const { limit, state } = board.inDelivery;
  // What is first in the order of work is said only where it is known: in rank order, with at
  // least one Committed slice, and every Committed slice on the board ranked. Rows are features,
  // so the first is not the top chip of the column: it is marked, and the line points at the mark.
  const committed = board.cards.filter((card) => columnOf(card.stage) === 'committed');
  const committedUnranked = byRank && committed.some((card) => card.rank === null);
  const first =
    byRank && committed.length > 0 && !committedUnranked
      ? ([...committed].sort(byRankThenKey)[0] ?? null)
      : null;
  // Only while the marked slice is drawn: not left out by the filter, and not in a folded row.
  const nextKey =
    first !== null &&
    isShown(first) &&
    !isLaneFolded(view.collapsed, rows.find((row) => row.cards.includes(first))?.key ?? '')
      ? first.key
      : null;
  const committedLine =
    nextKey !== null
      ? 'Committed is worked in rank order. The slice marked Next is first.'
      : committedUnranked
        ? 'Some committed slices have no rank, so the order of work is not known here.'
        : null;
  /** The highest-ranked slice in flight of a column, among those on the page: where "to top" goes. */
  const topRanked = (column: ColumnId): string | null => {
    let best: UpstreamCard | null = null;
    for (const card of onPage) {
      if (columnOf(card.stage) !== column || card.rank === null || isReleased(card.stage)) continue;
      if (card.movable === false) continue;
      if (best === null || compareRank(card.rank, best.rank) < 0) best = card;
    }
    return best?.key ?? null;
  };
  const boardStyle = {
    '--upstream-columns': columns.length,
    ...(height === null ? {} : { '--heads-height': `${height}px` }),
  } as CSSProperties;

  return (
    <MovesBoard board="upstream" data={board} columnOf={columnOf}>
      <p className="board-lede">
        {plural(allRows.length, 'feature')}, {plural(board.cards.length, 'slice')}: {lede}.
      </p>
      {/* The book's rule, said when it is broken: a new request cannot enter without something leaving. */}
      {limit !== null && state === 'over' && (
        <p className="board-lede upstream-over-limit">
          In delivery is over its limit of {limit}: something leaves before something new starts.
        </p>
      )}
      {/* The book: no more than two slices shaped and not started. Said when a team has more. It advises. */}
      {aheadOver.map((one) => (
        <p key={one.team ?? ''} className="board-lede upstream-over-limit">
          {shapedAheadWords(one, ahead?.limit ?? 0, true)}
        </p>
      ))}
      {/* Before anything is committed to: a request pasted, summarised and held against what exists. */}
      {specifyOn && (
        <p className="board-note">
          <Link to="/request">Look at a new request</Link>
        </p>
      )}
      {/* The name form: one count and a filter, never a line on each card. It advises. */}
      {board.names && (
        <p className="board-lede">
          {sliceNamesWords(board.names)}{' '}
          <label className="board-control">
            <input
              type="checkbox"
              checked={onlyNamedOff}
              onChange={(event) => setOnlyNamedOff(event.target.checked)}
            />
            Show only these
          </label>
        </p>
      )}
      {/* Where the rows stack there is no Released heading to carry it. */}
      {narrow && undecidedLine !== null && <p className="board-lede">{undecidedLine}</p>}
      {/* For the replenishment meeting: what to pull into Ready next, and how many. Read-only. */}
      <p className="board-note">
        <Link to="/replenishment">Replenishment view</Link>: Committed in rank order beside Ready and its free
        places.
      </p>
      {/* Where the rows stack there are no column headings to carry the counts: they are listed here. */}
      {narrow && (
        <ul className="upstream-counts" aria-label="Slices in each column">
          {columns.map((column) => (
            <li key={column.id}>
              {heading(column, board.releasedWithinDays)}: {countInWords(column, board).text}
            </li>
          ))}
        </ul>
      )}
      {/* The same line the Committed heading carries on a wide screen. */}
      {narrow && committedLine !== null && <p className="upstream-top-next">{committedLine}</p>}
      <Problems problems={board.problems} />
      <div className="board-controls">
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
        <span className="board-control">
          {/* "All", not a list of the rows in view: every row folds, those the filter left out too. */}
          <button
            type="button"
            className="button"
            onClick={() => setView({ ...view, collapsed: ALL_FOLDED })}
          >
            Collapse all
          </button>
          <button type="button" className="button" onClick={() => setView({ ...view, collapsed: NO_FOLDS })}>
            Expand all
          </button>
        </span>
        <label className="board-control">
          <input
            type="checkbox"
            checked={view.showProposed}
            onChange={(event) => setView({ ...view, showProposed: event.target.checked })}
          />
          Show proposed
        </label>
        <label className="board-control">
          <input
            type="checkbox"
            checked={view.showReleased}
            onChange={(event) => setView({ ...view, showReleased: event.target.checked })}
          />
          Show released
        </label>
        <label className="board-control">
          <input
            type="checkbox"
            checked={view.showWhys}
            onChange={(event) => setView({ ...view, showWhys: event.target.checked })}
          />
          Show why each is here
        </label>
        <label className="board-control">
          <input
            type="checkbox"
            checked={view.showCards}
            onChange={(event) => setView({ ...view, showCards: event.target.checked })}
          />
          Show tier and needed-by
        </label>
        {ranked && (
          <fieldset className="board-control board-choice">
            <legend>Order</legend>
            {(['rank', 'key'] as const).map((order) => (
              <label key={order}>
                <input
                  type="radio"
                  name="upstream-order"
                  checked={view.order === order}
                  onChange={() => setView({ ...view, order })}
                />
                {order === 'rank' ? 'Rank' : 'Key'}
              </label>
            ))}
          </fieldset>
        )}
        {filtered && (
          <span className="board-control board-shown" role="status">
            Showing {shown.size} of {plural(onPage.length, 'slice')}
          </span>
        )}
      </div>
      {/* Always said, in words: a board that looks ordered must not be read as a priority it is not.
          A status, so that a change of order is announced to someone who cannot see the rows move. */}
      <p className="upstream-order" role="status">
        {byRank
          ? `In the tracker's rank order${
              unranked === 0
                ? ''
                : unranked === 1
                  ? '. 1 slice has no rank and comes last'
                  : `. ${unranked} slices have no rank and come last`
            }`
          : ranked
            ? 'In key order'
            : 'In key order: the tracker gave no rank'}
      </p>
      <ReorderLine byRank={byRank} ranked={ranked} />
      {view.showWhys && whys.failed && whys.keys === whyKeys && (
        <p className="muted" role="status">
          Why each slice is here could not be read just now.
        </p>
      )}
      {view.showCards && cards.failed && cards.keys === cardKeys && (
        <p className="muted" role="status">
          The slice cards could not be read just now.
        </p>
      )}
      {cardsRead && !cards.failed && cards.notRead > 0 && (
        <p className="muted" role="status">
          The cards of {plural(cards.notRead, 'slice')} were not read: only so many are read for one view.
        </p>
      )}
      {lateKeys.length > 0 && (
        <p className="notice" role="status">
          {plural(lateKeys.length, 'slice')} {lateKeys.length === 1 ? 'is' : 'are'} late, at risk or past{' '}
          {lateKeys.length === 1 ? 'its' : 'their'} needed-by date: {lateKeys.slice(0, 10).join(', ')}
          {lateKeys.length > 10 ? ` and ${lateKeys.length - 10} more` : ''}.
        </p>
      )}
      <CardsContext.Provider value={cardsShown}>
        <NamesContext.Provider value={namesShown}>
          <WhysContext.Provider value={whysShown}>
            <ScrollRegion label="Upstream board">
              <div className="upstream-board" style={boardStyle}>
                {/* On a phone the rows stack and these are not drawn: a heading that is hidden still breaks the order. */}
                {!narrow && (
                  <div className="upstream-heads" ref={heads}>
                    <div className="upstream-heads-feature" aria-hidden="true">
                      Feature
                    </div>
                    {columns.map((column) => {
                      const count = countInWords(column, board);
                      return (
                        <div key={column.id} className="upstream-head">
                          <h2>{heading(column, board.releasedWithinDays)}</h2>
                          <span className={count.warn ? 'board-count board-count-warn' : 'board-count'}>
                            {count.text}
                          </span>
                          {/* Only where it is known which Committed slice is first: see `committedLine`. */}
                          {column.id === 'committed' && committedLine !== null && (
                            <span className="upstream-head-note">{committedLine}</span>
                          )}
                          {/* Released is not done: how many are released with no Learn decision. */}
                          {column.id === 'released' && undecidedLine !== null && (
                            <span className="upstream-head-note">{undecidedLine}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {rows.length === 0 && <p className="board-empty">Nothing matches the filter</p>}
                {rows.map((row) => (
                  <FeatureRow
                    key={row.key}
                    row={row}
                    columns={columns}
                    isShown={isShown}
                    compare={byRank ? byRankThenKey : byKey}
                    {...(byRank ? { topRanked } : {})}
                    nextKey={nextKey}
                    filtered={filtered}
                    releasedWithinDays={board.releasedWithinDays}
                    narrow={narrow}
                    folded={isLaneFolded(view.collapsed, row.key)}
                    onFold={(folded) => fold(row.key, folded)}
                  />
                ))}
              </div>
            </ScrollRegion>
          </WhysContext.Provider>
        </NamesContext.Provider>
      </CardsContext.Provider>
      <p className="board-note">
        <MovesNote />{' '}
        {byRank
          ? 'Features are in the order of their highest-ranked slice that is not yet released and is in a column that is shown, and the slices in a cell are in rank order, any with no rank last.'
          : `Features and the slices in a cell are in key order, which is not an order of priority${ranked ? '' : ': the tracker gave no rank'}.`}{' '}
        A slice is called not updated after {plural(board.staleAfterDays, 'day')} without a change in the
        tracker.
      </p>
      {/* The diary: what is due for a Learn review. Only with the release module on. */}
      {due !== null && <DueForReview due={due} teamQuery={query} />}
    </MovesBoard>
  );
}

/** Why nothing can be reordered, where a person who can move work would look for it. One line, or nothing. */
function ReorderLine({ byRank, ranked }: { byRank: boolean; ranked: boolean }) {
  if (!useMover() || byRank) return null;
  return (
    <p className="upstream-order">
      {ranked
        ? 'Slices can be reordered in rank order only: choose Order: Rank.'
        : 'Slices cannot be reordered here: the tracker gave no rank.'}
    </p>
  );
}

/** What the page does and does not do to a ticket: nothing, unless the person can move work and does. */
function MovesNote() {
  return useMover()
    ? 'A chip opens the slice here. A slice you move or reorder is changed in Jira, as you, with your own account: Rangefinder moves nothing by itself. Work is started, and released, from the Team and Release boards.'
    : 'Read-only: a chip opens the slice here, and nothing on this page moves a ticket.';
}

export function UpstreamPage() {
  const { query } = useTeam();
  const load = useCallback(() => api.getUpstream(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Upstream');
  return (
    <section className="board-page">
      <h1>Upstream</h1>
      {state.status === 'loading' && <Loading>Loading the upstream board</Loading>}
      {state.status === 'failed' && <BoardLoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' &&
        (state.data.cards.length === 0 ? (
          <>
            <Problems problems={state.data.problems} />
            <p className="notice">
              No slices in flight, and none released in the {windowInWords(state.data.releasedWithinDays)}
            </p>
          </>
        ) : (
          <Board board={state.data} />
        ))}
    </section>
  );
}
