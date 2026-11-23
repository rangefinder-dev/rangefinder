import {
  compareRank,
  type Feature,
  isReleased,
  type Stage,
  type UpstreamCard,
  type UpstreamResponse,
} from '@rangefinder-dev/core/model';
import { type CSSProperties, useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { api } from './api';
import { matchingText, ShowMore, useCap, useHeadsHeight } from './board-cells';
import { ALL_FOLDED, FoldsSchema, isLaneFolded, laneId, NO_FOLDS, withFold } from './board-folds';
import { BoardLoadError, compareKeys, plural, ScrollRegion, useNarrow } from './board-shared';
import { Loading, Problems, useLoad, usePageTitle } from './load';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';
import './upstream.css';

/**
 * The book's upstream board: what has been committed to, for whoever owns priority. Exactly the
 * book's six columns, one card per slice: asked for, being sliced, committed, in delivery, released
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
  { id: 'being-sliced', name: 'Being sliced', words: 'being sliced' },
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

const STORAGE_KEY = 'rangefinder.upstream-view';

/**
 * How one person looks at this board. Each setting falls back on its own, so one bad value (an
 * older version's, or a hand edit) does not throw the rest away.
 */
const MAX_FILTER = 200;

const ViewSchema = z.object({
  /**
   * Proposed and Being sliced. A view stored before these columns held `showBacklog`: it is not a
   * setting any more and is passed over, so that view is read without error and shows every column.
   */
  showProposed: z.boolean().catch(true),
  showReleased: z.boolean().catch(true),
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

function Chip({ card, sayStage }: { card: UpstreamCard; sayStage: boolean }) {
  // A title is shown on two lines at most. Whether this one was cut depends on the width it was
  // given, so it is asked when the pointer or the keyboard arrives: only then is a tooltip wanted,
  // and a title that only repeats what is in view would be read out twice.
  const [cut, setCut] = useState(false);
  const titleRef = useRef<HTMLSpanElement>(null);
  const measure = () => {
    const title = titleRef.current;
    if (title) setCut(title.scrollHeight > title.clientHeight);
  };
  return (
    <li>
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
      </Link>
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
}: {
  column: ColumnSpec;
  /** In the order the board is in. */
  cards: readonly UpstreamCard[];
  rowName: string;
  /** The column's heading, for where the rows stack and the shared headings above are gone. */
  label: string;
  narrow: boolean;
}) {
  const cap = useCap(cards);
  // Under the feature's own heading, which is a level higher where the rows stack.
  const Label = narrow ? 'h3' : 'h4';
  const where = `${column.name}: ${rowName}`;
  return (
    <div className="upstream-cell">
      <Label className="upstream-cell-label">{label}</Label>
      <ul className="upstream-chips" aria-label={where}>
        {cap.shown.map((card) => (
          <Chip key={card.key} card={card} sayStage={saysStage(card.stage)} />
        ))}
      </ul>
      <ShowMore cap={cap} where={where} />
    </div>
  );
}

function FeatureRow({
  row,
  columns,
  isShown,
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
            if (cards.length === 0)
              return <div key={column.id} className="upstream-cell upstream-cell-empty" />;
            return (
              <Cell
                key={column.id}
                column={column}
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
  const filtered = needle !== '';
  const columns = COLUMNS.filter(
    (column) =>
      (view.showProposed || !BEFORE_COMMITTED.includes(column.id)) &&
      (view.showReleased || !GONE_OUT.includes(column.id)),
  );
  // The filter works on what is on the page: a slice in a hidden column is neither matched nor counted.
  const onPage = board.cards.filter((card) => columns.some((column) => column.id === columnOf(card.stage)));
  const shown = new Set(
    (filtered ? onPage.filter((card) => matches(card, needle)) : onPage).map((c) => c.key),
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
  const within = windowInWords(board.releasedWithinDays);
  // The counts of released and closed slices are only of those inside the window, so the sentence says the window.
  const lede = whereInWords(board.cards)
    .map((part) => (/ (released|closed)$/.test(part) ? `${part} in the ${within}` : part))
    .join(', ');
  const { limit, state } = board.inDelivery;
  const boardStyle = {
    '--upstream-columns': columns.length,
    ...(height === null ? {} : { '--heads-height': `${height}px` }),
  } as CSSProperties;

  return (
    <>
      <p className="board-lede">
        {plural(allRows.length, 'feature')}, {plural(board.cards.length, 'slice')}: {lede}.
      </p>
      {/* The book's rule, said when it is broken: a new request cannot enter without something leaving. */}
      {limit !== null && state === 'over' && (
        <p className="board-lede upstream-over-limit">
          In delivery is over its limit of {limit}: something leaves before something new starts.
        </p>
      )}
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
              filtered={filtered}
              releasedWithinDays={board.releasedWithinDays}
              narrow={narrow}
              folded={isLaneFolded(view.collapsed, row.key)}
              onFold={(folded) => fold(row.key, folded)}
            />
          ))}
        </div>
      </ScrollRegion>
      <p className="board-note">
        Read-only: a chip opens the slice here, and nothing on this page moves a ticket.{' '}
        {byRank
          ? 'Features are in the order of their highest-ranked slice that is not yet released and is in a column that is shown, and the slices in a cell are in rank order, any with no rank last.'
          : `Features and the slices in a cell are in key order, which is not an order of priority${ranked ? '' : ': the tracker gave no rank'}.`}{' '}
        A slice is called not updated after {plural(board.staleAfterDays, 'day')} without a change in the
        tracker.
      </p>
    </>
  );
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
