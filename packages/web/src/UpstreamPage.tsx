import type { Feature, Stage, UpstreamCard, UpstreamResponse } from '@rangefinder-dev/core/model';
import { type CSSProperties, useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { api } from './api';
import { BoardLoadError, compareKeys, plural, ScrollRegion } from './board-shared';
import { Loading, Problems, useLoad, usePageTitle } from './load';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';
import './upstream.css';

/**
 * The book's upstream board: what has been committed to, for whoever owns priority. Six columns,
 * where the team board has one for every stage: how far through delivery a slice is matters less
 * here than whether it has started and whether it has gone out.
 */
type ColumnId = 'backlog' | 'ready' | 'in-delivery' | 'ready-for-release' | 'in-release-testing' | 'released';

interface ColumnSpec {
  id: ColumnId;
  /** The column's name where it stands alone: a cell's sub-heading, a list's name. */
  name: string;
  /** The column inside a sentence: "2 in backlog, 1 in delivery". */
  words: string;
}

const COLUMNS: readonly ColumnSpec[] = [
  { id: 'backlog', name: 'Backlog', words: 'in backlog' },
  { id: 'ready', name: 'Ready', words: 'ready' },
  { id: 'in-delivery', name: 'In delivery', words: 'in delivery' },
  { id: 'ready-for-release', name: 'Ready for release', words: 'ready for release' },
  { id: 'in-release-testing', name: 'In release testing', words: 'in release testing' },
  { id: 'released', name: 'Released', words: 'released' },
];

/** The stages the team works a slice through. Upstream they are one column; each chip says which. */
const DELIVERY: readonly Stage[] = ['in-build', 'in-review', 'handover', 'in-testing'];

const columnOf = (stage: Stage): ColumnId => (DELIVERY.includes(stage) ? 'in-delivery' : (stage as ColumnId));

const STORAGE_KEY = 'rangefinder.upstream-view';
const MAX_ROWS = 500;
const MAX_ROW_KEY = 200;

/**
 * How one person looks at this board. Each setting falls back on its own, so one bad value (an
 * older version's, or a hand edit) does not throw the rest away.
 */
const MAX_FILTER = 200;

const ViewSchema = z.object({
  showBacklog: z.boolean().catch(true),
  showReleased: z.boolean().catch(true),
  filter: z.string().max(MAX_FILTER).catch(''),
  /** The rows folded away, by feature key; the row of slices with no feature is ''. */
  collapsed: z.array(z.string().max(MAX_ROW_KEY)).max(MAX_ROWS).catch([]),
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

/** One row per feature, in key order; slices with no feature share a last row. */
function rowsOf(cards: readonly UpstreamCard[]): Row[] {
  const rows = new Map<string, Row>();
  const none: Row = { key: '', name: 'No feature', feature: null, cards: [] };
  for (const card of cards) {
    if (card.featureKey === null) {
      none.cards.push(card);
      continue;
    }
    const row = rows.get(card.featureKey) ?? {
      key: card.featureKey.slice(0, MAX_ROW_KEY),
      // A feature that could not be read is still a row: its key is all there is to call it.
      name: card.feature?.title ?? card.featureKey,
      feature: card.feature,
      cards: [],
    };
    row.cards.push(card);
    rows.set(card.featureKey, row);
  }
  const ordered = [...rows.entries()].sort(([a], [b]) => compareKeys(a, b)).map(([, row]) => row);
  return none.cards.length > 0 ? [...ordered, none] : ordered;
}

const inColumn = (cards: readonly UpstreamCard[], id: ColumnId): UpstreamCard[] =>
  cards.filter((card) => columnOf(card.stage) === id);

/** "2 in backlog, 1 in delivery, 3 released": where the slices are, left to right. */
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

/** A column's heading. Released says how far back it goes, so an empty one is not read as "never". */
const heading = (column: ColumnSpec, releasedWithinDays: number): string =>
  column.id === 'released' ? `${column.name}, ${windowInWords(releasedWithinDays)}` : column.name;

function Chip({ card, sayStage }: { card: UpstreamCard; sayStage: boolean }) {
  return (
    <li>
      {/* Ticket text is rendered as text: React escapes it, and nothing here reads it as markup. */}
      <Link className="upstream-chip" to={`/slices/${encodeURIComponent(card.key)}`}>
        <span className="board-key">{card.key}</span>{' '}
        <span className="upstream-chip-title">{card.title}</span>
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

function FeatureRow({
  row,
  columns,
  releasedWithinDays,
  folded,
  onFold,
}: {
  row: Row;
  columns: readonly ColumnSpec[];
  releasedWithinDays: number;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  return (
    <section className="upstream-row" aria-labelledby={headingId}>
      <div className="upstream-row-head">
        <h3 id={headingId}>
          <button
            type="button"
            className="board-fold upstream-fold"
            aria-expanded={!folded}
            aria-controls={bodyId}
            onClick={() => onFold(!folded)}
          >
            {row.name}
          </button>
        </h3>
        <p className="upstream-summary">{summary(row.cards)}</p>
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
            const cards = inColumn(row.cards, column.id).sort((a, b) => compareKeys(a.key, b.key));
            // An empty cell still holds its place under the column's heading; there is nothing in it to read.
            if (cards.length === 0)
              return <div key={column.id} className="upstream-cell upstream-cell-empty" />;
            return (
              <div key={column.id} className="upstream-cell">
                {/* Shown where the rows stack and the shared headings above are gone. */}
                <h4 className="upstream-cell-label">{heading(column, releasedWithinDays)}</h4>
                <ul className="upstream-chips" aria-label={`${column.name}: ${row.name}`}>
                  {cards.map((card) => (
                    <Chip key={card.key} card={card} sayStage={column.id === 'in-delivery'} />
                  ))}
                </ul>
              </div>
            );
          })}
      </div>
    </section>
  );
}

function Board({ board }: { board: UpstreamResponse }) {
  const [view, setView] = useState<View>(rememberedView);
  useEffect(() => rememberView(view), [view]);

  const filterId = useId();
  const needle = view.filter.trim().toLowerCase();
  const shown =
    needle === ''
      ? board.cards
      : board.cards.filter((card) =>
          [card.key, card.title, card.feature?.title ?? card.featureKey ?? ''].some((text) =>
            text.toLowerCase().includes(needle),
          ),
        );
  // Rows with nothing matching are left out; the counts in the headings stay those of the whole board.
  const rows = rowsOf(shown);
  const allRows = rowsOf(board.cards);
  const columns = COLUMNS.filter(
    (column) =>
      (view.showBacklog || column.id !== 'backlog') && (view.showReleased || column.id !== 'released'),
  );
  const fold = (key: string, folded: boolean) =>
    setView((current) => ({
      ...current,
      collapsed: folded
        ? [...new Set([...current.collapsed, key])].slice(-MAX_ROWS)
        : current.collapsed.filter((held) => held !== key),
    }));
  const within = windowInWords(board.releasedWithinDays);
  // The count of released slices is only of those inside the window, so the sentence says the window.
  const lede = whereInWords(board.cards)
    .map((part) => (part.endsWith(' released') ? `${part} in the ${within}` : part))
    .join(', ');

  return (
    <>
      <p className="board-lede">
        {plural(allRows.length, 'feature')}, {plural(board.cards.length, 'slice')}: {lede}.
      </p>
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
          <button
            type="button"
            className="button"
            onClick={() => setView({ ...view, collapsed: rows.map((row) => row.key).slice(0, MAX_ROWS) })}
          >
            Collapse all
          </button>
          <button type="button" className="button" onClick={() => setView({ ...view, collapsed: [] })}>
            Expand all
          </button>
        </span>
        <label className="board-control">
          <input
            type="checkbox"
            checked={view.showBacklog}
            onChange={(event) => setView({ ...view, showBacklog: event.target.checked })}
          />
          Show backlog
        </label>
        <label className="board-control">
          <input
            type="checkbox"
            checked={view.showReleased}
            onChange={(event) => setView({ ...view, showReleased: event.target.checked })}
          />
          Show released
        </label>
        {needle !== '' && (
          <span className="board-control board-shown" role="status">
            Showing {shown.length} of {plural(board.cards.length, 'slice')}
          </span>
        )}
      </div>
      <ScrollRegion label="Upstream board">
        <div className="upstream-board" style={{ '--upstream-columns': columns.length } as CSSProperties}>
          <div className="upstream-heads">
            <div className="upstream-heads-feature" aria-hidden="true">
              Feature
            </div>
            {columns.map((column) => (
              <div key={column.id} className="upstream-head">
                <h2>{heading(column, board.releasedWithinDays)}</h2>
                <span className="board-count">
                  {plural(inColumn(board.cards, column.id).length, 'slice')}
                </span>
              </div>
            ))}
          </div>
          {rows.length === 0 && <p className="board-empty">Nothing matches the filter</p>}
          {rows.map((row) => (
            <FeatureRow
              key={row.key}
              row={row}
              columns={columns}
              releasedWithinDays={board.releasedWithinDays}
              folded={view.collapsed.includes(row.key)}
              onFold={(folded) => fold(row.key, folded)}
            />
          ))}
        </div>
      </ScrollRegion>
      <p className="board-note">
        Read-only: a chip opens the slice here, and nothing on this page moves a ticket. Within a cell the
        slices are in key order: the tracker's rank is not read, so this is not an order of priority. A slice
        is called not updated after {plural(board.staleAfterDays, 'day')} without a change in the tracker.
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
