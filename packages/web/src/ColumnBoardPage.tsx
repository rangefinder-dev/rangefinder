import {
  type BoardCard,
  type BoardColumn,
  type BoardColumnsResponse,
  STAGES,
  type Stage,
  StageSchema,
} from '@rangefinder-dev/core/model';
import { type CSSProperties, useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { api } from './api';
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
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';

const STORAGE_KEY = 'rangefinder.board-view';
const MAX_FILTER = 200;
const MAX_LANES = 500;
const MAX_LANE_KEY = 200;

/**
 * How one person looks at the board. Each setting falls back on its own, so one bad value (an older
 * version's, or a hand edit) does not throw the rest away.
 */
const ViewSchema = z.object({
  showBacklog: z.boolean().catch(false),
  groupByFeature: z.boolean().catch(false),
  filter: z.string().max(MAX_FILTER).catch(''),
  /** The columns folded away on a phone. */
  collapsed: z.array(StageSchema).max(STAGES.length).catch([]),
  /** The swim lanes folded away, by feature key; the lane of slices with no feature is ''. */
  collapsedLanes: z.array(z.string().max(MAX_LANE_KEY)).max(MAX_LANES).catch([]),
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

/** The count against the limit, in words: the state is never carried by colour alone. */
function countText(column: BoardColumn, cards: number, countBy: 'task' | 'slice'): string {
  // Always how many cards are below it. The limit may count something else (tasks), so it is said
  // beside that, never in its place.
  const here = plural(cards, 'slice');
  if (column.limit === null) return here;
  const against = `${column.count} of ${plural(column.limit, countBy)}`;
  if (column.state === 'over') return `${here} · ${against}, over limit`;
  if (column.state === 'at') return `${here} · ${against}, at limit`;
  return `${here} · ${against}`;
}

/** One sentence under the heading: how much is in flight and whether a limit says to stop starting. */
function lede(columns: readonly BoardColumn[], slices: number): string {
  const inFlight = `${plural(slices, 'slice')} in flight.`;
  // Read from the right: the column nearest to done is the one to clear first.
  const over = [...columns].reverse().find((column) => column.state === 'over');
  if (over) {
    return `${inFlight} ${stageLabel(over.stage)} is over its limit: finish something before starting anything new.`;
  }
  const at = [...columns].reverse().find((column) => column.state === 'at');
  if (at)
    return `${inFlight} ${stageLabel(at.stage)} is at its limit: start nothing new there until it clears.`;
  return inFlight;
}

function Card({ card, inLane = false }: { card: BoardCard; inLane?: boolean }) {
  const blocked = blockedText(card.blockers, card.blockerCount, card.key);
  return (
    <li className="board-card">
      <div className="board-card-top">
        <Link className="board-key" to={`/slices/${encodeURIComponent(card.key)}`}>
          {card.key}
        </Link>
        {/* Inside a lane the lane says which feature: once is enough. */}
        {!inLane && (card.feature || card.featureKey) && (
          <span className="board-feature">{card.feature?.title ?? card.featureKey}</span>
        )}
      </div>
      <div className="board-card-title">{card.title}</div>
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

function Column({
  column,
  cards,
  shown,
  countBy,
  grouped,
  foldable,
  folded,
  onFold,
}: {
  column: BoardColumn;
  /** Every card at this stage, and those of them the filter lets through. */
  cards: number;
  shown: BoardCard[];
  countBy: 'task' | 'slice';
  grouped: boolean;
  foldable: boolean;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  const name = stageLabel(column.stage);
  const warn = column.state === 'over' || column.state === 'at';
  return (
    <section className="board-column" aria-labelledby={headingId} data-limit={column.state}>
      <div className="board-column-head">
        <h2 id={headingId}>
          {foldable ? (
            <button
              type="button"
              className="board-fold"
              aria-expanded={!folded}
              aria-controls={bodyId}
              onClick={() => onFold(!folded)}
            >
              {name}
            </button>
          ) : (
            name
          )}
        </h2>
        <span className={warn ? 'board-count board-count-warn' : 'board-count'}>
          {countText(column, cards, countBy)}
        </span>
      </div>
      <div id={bodyId} className="board-column-body" hidden={foldable && folded}>
        {shown.length === 0 ? (
          <p className="board-empty">Nothing here</p>
        ) : grouped ? (
          byFeature(shown).map((group) => (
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
          <ul className="board-cards" aria-label={`${name}: ${plural(shown.length, 'slice')}`}>
            {shown.map((card) => (
              <Card key={card.key} card={card} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** A column's name and its count against its limit: the top of a column, or of the lanes. */
function ColumnHead({
  column,
  cards,
  countBy,
}: {
  column: BoardColumn;
  cards: number;
  countBy: 'task' | 'slice';
}) {
  const warn = column.state === 'over' || column.state === 'at';
  return (
    <div className="board-column-head" data-limit={column.state}>
      <h2>{stageLabel(column.stage)}</h2>
      <span className={warn ? 'board-count board-count-warn' : 'board-count'}>
        {countText(column, cards, countBy)}
      </span>
    </div>
  );
}

/** What a lane holds, in words that still say something when it is folded: "3 slices: 2 in build, 1 ready". */
function laneSummary(cards: readonly BoardCard[], columns: readonly BoardColumn[]): string {
  const where = columns
    .map((column) => ({
      stage: column.stage,
      count: cards.filter((card) => card.stage === column.stage).length,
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
  columns: readonly BoardColumn[];
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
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
        {!folded &&
          columns.map((column) => {
            const cards = group.cards.filter((card) => card.stage === column.stage);
            return (
              <div key={column.stage} className="board-lane-cell">
                {cards.length > 0 && (
                  <ul className="board-cards" aria-label={`${stageLabel(column.stage)}: ${group.name}`}>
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

/** The board as rows: one lane per feature across every column, so a feature reads left to right. */
function Lanes({
  columns,
  onBoard,
  shown,
  countBy,
  collapsed,
  onFold,
}: {
  columns: readonly BoardColumn[];
  onBoard: readonly BoardCard[];
  shown: readonly BoardCard[];
  countBy: 'task' | 'slice';
  collapsed: readonly string[];
  onFold: (key: string, folded: boolean) => void;
}) {
  const groups = byFeature(shown);
  return (
    <div className="board-lanes" style={{ '--board-columns': columns.length } as CSSProperties}>
      <div className="board-lane-heads">
        {columns.map((column) => (
          <ColumnHead
            key={column.stage}
            column={column}
            cards={onBoard.filter((card) => card.stage === column.stage).length}
            countBy={countBy}
          />
        ))}
      </div>
      {groups.length === 0 ? (
        <p className="board-empty">Nothing here</p>
      ) : (
        groups.map((group) => (
          <Lane
            key={group.key}
            group={group}
            columns={columns}
            folded={collapsed.includes(group.key)}
            onFold={(folded) => onFold(group.key, folded)}
          />
        ))
      )}
    </div>
  );
}

function Board({ board }: { board: BoardColumnsResponse }) {
  const [view, setView] = useState<View>(rememberedView);
  const narrow = useNarrow();
  const filterId = useId();
  useEffect(() => rememberView(view), [view]);

  const columns = board.columns.filter((column) => view.showBacklog || column.stage !== 'backlog');
  const stages = new Set<Stage>(columns.map((column) => column.stage));
  const onBoard = board.cards.filter((card) => stages.has(card.stage));
  const needle = view.filter.trim().toLowerCase();
  const shown = needle === '' ? onBoard : onBoard.filter((card) => matches(card, needle));
  const fold = (stage: Stage, folded: boolean) =>
    setView((current) => ({
      ...current,
      collapsed: folded
        ? [...new Set([...current.collapsed, stage])]
        : current.collapsed.filter((held) => held !== stage),
    }));
  // Lanes need the width: on a phone the columns stack, and features are sub-headings inside each.
  const inLanes = view.groupByFeature && !narrow;
  const laneKeys = inLanes ? byFeature(shown).map((group) => group.key.slice(0, MAX_LANE_KEY)) : [];
  const foldLane = (key: string, folded: boolean) =>
    setView((current) => ({
      ...current,
      collapsedLanes: folded
        ? [...new Set([...current.collapsedLanes, key])].slice(-MAX_LANES)
        : current.collapsedLanes.filter((held) => held !== key),
    }));

  return (
    <>
      <p className="board-lede">{lede(columns, onBoard.length)}</p>
      <p className="board-note">
        <Link to="/walk">Walk the board: the morning summary</Link>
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
        <label className="board-control">
          <input
            type="checkbox"
            checked={view.groupByFeature}
            onChange={(event) => setView({ ...view, groupByFeature: event.target.checked })}
          />
          Swim lanes by feature
        </label>
        {inLanes && (
          <span className="board-control">
            <button
              type="button"
              className="button"
              onClick={() => setView({ ...view, collapsedLanes: laneKeys.slice(0, MAX_LANES) })}
            >
              Collapse all
            </button>
            <button type="button" className="button" onClick={() => setView({ ...view, collapsedLanes: [] })}>
              Expand all
            </button>
          </span>
        )}
        <label className="board-control">
          <input
            type="checkbox"
            checked={view.showBacklog}
            onChange={(event) => setView({ ...view, showBacklog: event.target.checked })}
          />
          Show backlog
        </label>
        {needle !== '' && (
          <span className="board-control board-shown" role="status">
            Showing {shown.length} of {plural(onBoard.length, 'slice')}
          </span>
        )}
      </div>
      <ScrollRegion label="Board columns">
        {inLanes ? (
          <Lanes
            columns={columns}
            onBoard={onBoard}
            shown={shown}
            countBy={board.countBy}
            collapsed={view.collapsedLanes}
            onFold={foldLane}
          />
        ) : (
          <div className="board-grid">
            {columns.map((column) => (
              <Column
                key={column.stage}
                column={column}
                cards={onBoard.filter((card) => card.stage === column.stage).length}
                shown={shown.filter((card) => card.stage === column.stage)}
                countBy={board.countBy}
                grouped={view.groupByFeature}
                foldable={narrow}
                folded={view.collapsed.includes(column.stage)}
                onFold={(folded) => fold(column.stage, folded)}
              />
            ))}
          </div>
        )}
      </ScrollRegion>
      <p className="board-note">
        Read-only: a card opens the slice here, or its ticket in the tracker, and nothing on this page moves a
        ticket. Limits count {board.countBy}s. A slice is called not updated after{' '}
        {plural(board.staleAfterDays, 'day')} without a change in the tracker.
      </p>
    </>
  );
}

export function ColumnBoardPage() {
  const { query } = useTeam();
  const load = useCallback(() => api.getBoardColumns(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Board');
  return (
    <section className="board-page">
      <h1>Board</h1>
      {state.status === 'loading' && <Loading>Loading the board</Loading>}
      {state.status === 'failed' && <BoardLoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' &&
        (state.data.cards.length === 0 ? (
          <>
            <Problems problems={state.data.problems} />
            <p className="notice">No slices in flight</p>
            <p className="board-note">
              <Link to="/walk">Walk the board: the morning summary</Link>
            </p>
          </>
        ) : (
          <Board board={state.data} />
        ))}
    </section>
  );
}
