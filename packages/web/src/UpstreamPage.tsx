import {
  asLine,
  compareRank,
  improvementWords,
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
  type UpstreamFeatureCard,
  type UpstreamResponse,
  workKindSaid,
} from '@rangefinder-dev/core/model';
import {
  type CSSProperties,
  createContext,
  type DragEvent,
  type ReactNode,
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
import { ShowMore, useCap, useHeadsHeight } from './board-cells';
import { ALL_FOLDED, FoldsSchema, isLaneFolded, laneId, NO_FOLDS, withFold } from './board-folds';
import { BoardLoadError, compareKeys, plural, ScrollRegion, useNarrow } from './board-shared';
import { DueForReview, undecidedWords, useLearnReleased } from './learn-upstream';
import { Loading, Problems, useLoad, usePageTitle } from './load';
import { useLocalMoves } from './local-moves';
import { useModules } from './modules';
import {
  type MoveIssue,
  MoveStatusLine,
  MovesBoard,
  RankControls,
  useDropZones,
  useMoveCard,
  useMover,
} from './moves';
import { NewFeature } from './NewFeature';
import { NO_OWNING_TEAM } from './no-owning-team';
import { stageLabel } from './stage-label';
import { useTeam } from './team';
import { Board as UiBoard } from './ui/Board';
import { BoardColumn as UiBoardColumn } from './ui/BoardColumn';
import { IconButton } from './ui/IconButton';
import { Menu } from './ui/Menu';
import './upstream.css';

/**
 * The book's upstream board, in two sections of four columns. Discovery: Proposed, Selected, Sliced
 * and Committed, with no rows for teams; Delivery: Claimed, Deployed, Released and Closed, a row for
 * each team. A request or
 * a feature is a card with a dashed edge in Proposed and Selected, and in those two only: once a
 * feature is sliced its card is gone, and each of its slices has a card of its own, with a solid
 * edge, from Sliced on, naming its feature. Committed is one numbered list in the order of rank, the
 * top the next.
 */
type ColumnId =
  | 'proposed'
  | 'being-sliced'
  | 'sliced'
  | 'committed'
  | 'claimed'
  | 'deployed'
  | 'released'
  | 'closed';

interface ColumnSpec {
  id: ColumnId;
  /** The column's name where it stands alone: a cell's sub-heading, a list's name. */
  name: string;
  /** The column inside a sentence: "2 proposed, 1 claimed". */
  words: string;
}

const COLUMNS: readonly ColumnSpec[] = [
  { id: 'proposed', name: 'Proposed', words: 'proposed' },
  { id: 'being-sliced', name: 'Selected', words: 'selected' },
  { id: 'sliced', name: 'Sliced', words: 'sliced' },
  { id: 'committed', name: 'Committed', words: 'committed' },
  { id: 'claimed', name: 'Claimed', words: 'claimed' },
  { id: 'deployed', name: 'Deployed', words: 'deployed' },
  { id: 'released', name: 'Released', words: 'released' },
  { id: 'closed', name: 'Closed', words: 'closed' },
];

/** The board's two sections: the first four columns are Discovery, the last four Delivery. */
const DISCOVERY: readonly ColumnId[] = ['proposed', 'being-sliced', 'sliced', 'committed'];
const DELIVERY: readonly ColumnId[] = ['claimed', 'deployed', 'released', 'closed'];

/** The columns each tick box shows or hides: what is not yet promised, and what has gone out. */
const BEFORE_COMMITTED: readonly ColumnId[] = ['proposed', 'being-sliced', 'sliced'];
/** The two columns that hold a feature's or a request's card, with a dashed edge: nothing sliced is one. */
const REQUESTS: readonly ColumnId[] = ['proposed', 'being-sliced'];
const GONE_OUT: readonly ColumnId[] = ['released', 'closed'];

/**
 * Where each stage is drawn. Backlog (the tracker says no more than "not ready") is with what has
 * been asked for; everything from shaping to proved is Claimed (a slice leaves Committed when a
 * team claims it), and each chip there says which. Deployed is a column of its own: every part is in
 * production, dark, and the slice waits to be switched on. Every stage is named, so one added later
 * does not compile until it has been given a column: nothing is ever drawn under a column that
 * does not exist.
 */
const COLUMN_OF: Record<Stage, ColumnId> = {
  backlog: 'proposed',
  proposed: 'proposed',
  'being-sliced': 'being-sliced',
  sliced: 'sliced',
  committed: 'committed',
  shaping: 'claimed',
  specifying: 'claimed',
  planning: 'claimed',
  // Not a slice's stage, and read as planning where a tracker still has one there.
  ready: 'claimed',
  'in-build': 'claimed',
  'in-review': 'claimed',
  handover: 'claimed',
  'in-testing': 'claimed',
  proved: 'claimed',
  deployed: 'deployed',
  released: 'released',
  closed: 'closed',
};

/** Whether a chip says its stage: where its column holds more than one, and the stage is not the column's own. */
const saysStage = (stage: Stage): boolean => columnOf(stage) === 'claimed';

const columnOf = (stage: Stage): ColumnId => COLUMN_OF[stage];

/** Whether a card is a request or a feature, not yet a slice with a card of its own: drawn with a dashed edge. A sliced slice has a solid one. */
const isDiscovery = (stage: Stage): boolean => REQUESTS.includes(columnOf(stage));

/**
 * The stage a column stands for when a slice is dropped on it. Claimed holds five stages and names
 * none, and Deployed is the release owner's: nothing can be moved into either from this board, and
 * the server refuses it too.
 */
const STAGE_OF: Record<ColumnId, Stage> = {
  proposed: 'proposed',
  'being-sliced': 'being-sliced',
  sliced: 'sliced',
  committed: 'committed',
  claimed: 'in-build',
  deployed: 'deployed',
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

/** Slices in the order of commitment: by rank, one with no rank after every one that has, then by key. */
const byRankThenKey = (a: UpstreamCard, b: UpstreamCard): number =>
  compareRank(a.rank, b.rank) || compareKeys(a.key, b.key);
const byKey = (a: UpstreamCard, b: UpstreamCard): number => compareKeys(a.key, b.key);

const inColumn = (cards: readonly UpstreamCard[], id: ColumnId): UpstreamCard[] =>
  cards.filter((card) => columnOf(card.stage) === id);

/** "2 proposed, 1 committed, 2 claimed": where the slices are, left to right. */
function whereInWords(cards: readonly UpstreamCard[]): string[] {
  return COLUMNS.flatMap((column) => {
    const count = inColumn(cards, column.id).length;
    return count === 0 ? [] : [`${count} ${column.words}`];
  });
}

const windowInWords = (days: number): string => `last ${plural(days, 'day')}`;

/** A column's heading. Released and Closed say how far back they go, so an empty one is not read as "never". */
const heading = (column: ColumnSpec, releasedWithinDays: number): string =>
  GONE_OUT.includes(column.id) ? `${column.name}, ${windowInWords(releasedWithinDays)}` : column.name;

/** "3 of 2 features, over limit": a count against a limit, the state said in words, never in colour alone. */
function against(count: number, limit: number, noun: string, state: 'under' | 'at' | 'over' | null) {
  const text = `${count} of ${plural(limit, noun)}`;
  if (state === 'over') return { text: `${text}, over limit`, warn: true };
  if (state === 'at') return { text: `${text}, at limit`, warn: true };
  return { text, warn: false };
}

/**
 * How many a column holds, in words. Proposed and Selected hold cards: features, and requests (a
 * slice asked for that is under no feature card). Sliced holds slices, as Committed does. Selected is said against its limit, which is the
 * server's count of every feature there. Committed and the rest of Delivery count slices; Claimed
 * says the server's count, with no limit: that is on the team boards.
 */
function countInWords(
  column: ColumnSpec,
  board: UpstreamResponse,
  features: readonly UpstreamFeatureCard[],
  cards: readonly UpstreamCard[],
): { text: string; warn: boolean } {
  if (column.id === 'being-sliced' && board.selected) {
    const { count, limit, state } = board.selected;
    return against(count, limit, 'feature', state);
  }
  // Claimed is the server's count, of every slice claimed for the team shown: no filter changes it.
  if (column.id === 'claimed') return { text: plural(board.claimed.count, 'slice'), warn: false };
  if (REQUESTS.includes(column.id)) {
    const cardsHere = features.filter((feature) => feature.stage === column.id).length;
    const requests = inColumn(cards, column.id).length;
    const parts = [
      ...(cardsHere > 0 || requests === 0 ? [plural(cardsHere, 'feature')] : []),
      ...(requests > 0 ? [plural(requests, 'request')] : []),
    ];
    return { text: parts.join(', '), warn: false };
  }
  return { text: plural(inColumn(cards, column.id).length, 'slice'), warn: false };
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
  // Only for a slice being shaped, or committed and being prepared for the team: roles on the slice, as names typed. Not assignees.
  const shapingNames = useContext(NamesContext)[card.key];
  const shaping = shapingWords(
    card.stage === 'being-sliced' || card.stage === 'committed' ? shapingNames : undefined,
  );
  const kind = workKindSaid(card);
  // A slice on a card of its own, not listed on a feature's, says which feature it is a part of.
  const featureName =
    card.feature === null || card.feature === undefined
      ? null
      : card.feature.title === ''
        ? card.feature.key
        : card.feature.title;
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
    <li
      className={isDiscovery(card.stage) ? 'upstream-card upstream-card-dashed' : 'upstream-card'}
      {...move.item}
      {...reorder}
    >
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
        {/* A slice that is sliced or committed names its feature: its feature's card is no longer on the board. */}
        {featureName && <span className="upstream-chip-feature"> Feature: {featureName}</span>}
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

/**
 * What a column holds, as a list of chips. A very long one shows its first few and a button for the
 * rest. Committed is one numbered list in the order of rank, the top the next: a slice with no rank
 * has no number and comes after those that have.
 */
function Cell({
  column,
  cards,
  where,
  label,
  topRanked,
  nextKey,
  numbered = false,
  lead = null,
  level = 'h3',
  after = null,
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
  /** The cell's name for those who cannot see which one it is: "Committed", or "Claimed: claims". */
  where: string;
  /** The column's heading, for where the sections stack and the shared headings above are gone. */
  label: string;
  /** One numbered list in rank order: Committed, in rank order. */
  numbered?: boolean;
  /** Cards drawn before the chips, in the same list: the feature cards of the column. */
  lead?: ReactNode;
  /** Under the section's heading, or under a team's, which is a level higher. */
  level?: 'h3' | 'h4';
  /** Drawn after the chips: the group of slices that have no owning team. */
  after?: ReactNode;
}) {
  const Label = level;
  const cap = useCap(cards);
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
  const chip = (card: UpstreamCard) => (
    <Chip
      key={card.key}
      card={card}
      sayStage={saysStage(card.stage)}
      rank={places(card)}
      next={card.key === nextKey}
    />
  );
  // Numbered: those with a place in the order, then those without, which are not numbered.
  const inOrder = numbered && topRanked !== undefined ? cap.shown.filter((card) => card.rank !== null) : [];
  const apart = numbered && topRanked !== undefined ? cap.shown.filter((card) => card.rank === null) : [];
  return (
    <div className="upstream-cell" {...zone(STAGE_OF[column.id])}>
      <Label className="upstream-cell-label">{label}</Label>
      {lead}
      {numbered && topRanked !== undefined ? (
        <>
          <ol className="upstream-chips upstream-numbered" aria-label={where}>
            {inOrder.map(chip)}
          </ol>
          {apart.length > 0 && (
            <ul className="upstream-chips" aria-label={`${where}: no place in the order`}>
              {apart.map(chip)}
            </ul>
          )}
        </>
      ) : (
        <ul className="upstream-chips" aria-label={where}>
          {cap.shown.map(chip)}
        </ul>
      )}
      <ShowMore cap={cap} where={where} />
      {after}
    </div>
  );
}

/** A cell with nothing in it: still somewhere a slice can be dropped. */
function EmptyCell({ column }: { column: ColumnSpec }) {
  const zone = useDropZones();
  return <div className="upstream-cell upstream-cell-empty" {...zone(STAGE_OF[column.id])} />;
}

/**
 * A feature as a card, in Proposed or Selected: a dashed edge, and the word "Feature", so that it
 * is told from a slice in words and not by its edge alone. It lists the slices that are still
 * requests, in order; once the feature is sliced its card is gone and its slices have cards of
 * their own, in Sliced.
 */
function FeatureCardView({
  card,
  shown,
}: {
  card: UpstreamFeatureCard;
  /** Which of its slices the filter lets through. */
  shown: (slice: UpstreamCard) => boolean;
}) {
  const slices = card.slices.filter(shown);
  const name = card.title === '' ? card.key : card.title;
  // A feature is moved between Proposed and Selected, by drag and by the Move button, as a slice is.
  const move = useMoveCard({
    key: card.key,
    stage: card.stage,
    kind: 'feature',
    movable: card.movable,
  });
  const { onDragStart, onDragEnd, ...item } = move.item;
  // The slices listed on this card are draggable themselves: only a drag that starts on the card is the feature's.
  const own = {
    ...item,
    ...(onDragStart
      ? {
          onDragStart: (event: DragEvent) => {
            if (event.target === event.currentTarget) onDragStart(event);
          },
        }
      : {}),
    ...(onDragEnd
      ? {
          onDragEnd: (event: DragEvent) => {
            if (event.target === event.currentTarget) onDragEnd();
          },
        }
      : {}),
  };
  const says =
    card.sliceCount === 0 ? 'Not sliced yet.' : `${plural(card.sliceCount, 'slice')} so far, none promised.`;
  return (
    <li
      className="upstream-card upstream-card-dashed upstream-feature"
      aria-label={`Feature: ${name}`}
      {...own}
    >
      <p className="upstream-feature-name">
        <span className="upstream-chip-note">Feature</span>{' '}
        <Link to={`/features/${encodeURIComponent(card.key)}`}>{name}</Link>
      </p>
      <p className="upstream-summary">{says}</p>
      {slices.length > 0 && (
        <ol className="upstream-chips upstream-numbered" aria-label={`Slices of ${name} not yet sliced`}>
          {slices.map((slice) => (
            <Chip key={slice.key} card={slice} sayStage={false} rank={null} next={false} />
          ))}
        </ol>
      )}
      {card.slicesMore > 0 && (
        <p className="upstream-summary">{plural(card.slicesMore, 'more slice')} not listed here.</p>
      )}
      {card.unowned && (
        <p className="upstream-summary upstream-unowned-note">
          Its slices have no owning team: set Owning team in Jira.
        </p>
      )}
      {card.basis === 'slices' && (
        <p className="upstream-summary">
          The tracker does not say where this feature stands: it is here for its slices.
        </p>
      )}
      {move.control}
      {move.control === null && <MoveStatusLine issueKey={card.key} />}
    </li>
  );
}

/**
 * One team's row of Delivery: how many slices it has claimed, then what it has
 * released and closed. Only that team's titles.
 */
function TeamRow({
  name,
  limitWords,
  cells,
  folded,
  onFold,
}: {
  name: string;
  /** "2 slices claimed": a count, never a limit. */
  limitWords: string;
  cells: ReactNode;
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
            {name}
          </button>
        </h3>
        <p className="upstream-summary">{limitWords}</p>
      </div>
      <div id={bodyId} className="upstream-cells" hidden={folded}>
        {!folded && cells}
      </div>
    </section>
  );
}

function matches(card: UpstreamCard, needle: string): boolean {
  return [card.key, card.title, card.feature?.title ?? card.featureKey ?? ''].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

function Board({ board: read }: { board: UpstreamResponse }) {
  // Drawn with what the person has just asked for, until the server has answered.
  const board = useLocalMoves(read);
  const [view, setView] = useState<View>(rememberedView);
  useEffect(() => rememberView(view), [view]);
  const narrow = useNarrow();
  const { heads, height } = useHeadsHeight();

  const filterId = useId();
  // Every slice the board holds: those with a card of their own, and those listed on a feature's.
  const features = board.features;
  const claimed = board.claimed;
  const listed = features.flatMap((feature) => feature.slices);
  const everyCard = [...board.cards, ...listed];
  // A board with no rank on any slice has one order it can be in, whatever was chosen before.
  const ranked = everyCard.some((card) => card.rank !== null);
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
  const columnShown = (id: ColumnId) => columns.some((column) => column.id === id);
  // The filter works on what is on the page: a slice in a hidden column is neither matched nor counted.
  const onPage = everyCard.filter((card) => columnShown(columnOf(card.stage)));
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
  const inColumnShown = (card: UpstreamCard) => columnShown(columnOf(card.stage));
  const compare = byRank ? byRankThenKey : byKey;
  // A feature card is drawn when its column is shown and the filter lets it, or one of its slices, through.
  const featureShown = (feature: UpstreamFeatureCard): boolean =>
    columnShown(feature.stage) &&
    (!filtered ||
      (textFiltered && `${feature.key} ${feature.title}`.toLowerCase().includes(needle)) ||
      feature.slices.some(isShown));
  const featureOrder = (a: UpstreamFeatureCard, b: UpstreamFeatureCard): number =>
    byRank ? 0 : compareKeys(a.key, b.key);
  // Of the slices drawn: those are the ones a reader sees placed after the ranked ones.
  const unranked = byRank ? everyCard.filter((card) => isShown(card) && card.rank === null).length : 0;
  // Delivery has a row for each team: those with something claimed, and those with
  // something released or closed in the window. The slices no team owns are the last row.
  const deliveryCards = board.cards.filter((card) => DELIVERY.includes(columnOf(card.stage)));
  const teamNames = [
    ...new Set([...claimed.teams.map((row) => row.team), ...deliveryCards.map((card) => card.team ?? null)]),
  ].sort((a, b) => (a === null ? 1 : b === null ? -1 : compareKeys(a, b)));
  const rowKey = (team: string | null): string => laneId(team ?? '');
  const fold = (key: string, folded: boolean) =>
    setView((current) => ({
      ...current,
      collapsed: withFold(current.collapsed, key, folded, teamNames.map(rowKey)),
    }));
  // Why each slice is where it is: asked for only when the box is ticked, for the slices on the
  // page that have not gone out, in the order of the page, and no more than one request reads.
  const noteKeys = (on: boolean): string =>
    on
      ? everyCard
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
  const { query, choice } = useTeam();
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
  // which teams have more slices in Shaping and Specifying than the limit. Each is read beside the
  // board, never as part of it; failing, each says nothing and the board stands.
  const specifyOn = useModules()?.specify === true;
  const hiddenByView = (view.showProposed ? 0 : 1) + (view.showReleased ? 0 : 1);
  const shapingKeys = specifyOn
    ? everyCard
        .filter((card) => card.stage === 'being-sliced' || card.stage === 'committed')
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
  const lede = whereInWords(everyCard)
    .map((part) => (/ (released|closed)$/.test(part) ? `${part} in the ${within}` : part))
    .join(', ');
  const selected = board.selected;
  // The limit on features in Selected is the team's agreement: past it, the person is told and decides.
  const selectedAdvice = (issue: MoveIssue, to: Stage): string | null =>
    issue.kind === 'feature' && to === 'being-sliced' && selected && selected.count + 1 > selected.limit
      ? `This takes Selected to ${selected.count + 1} of ${plural(selected.limit, 'feature')}: slicing would run ahead of delivery.`
      : null;
  // What is first in the order of work is said only where it is known: in rank order, with at
  // least one Committed slice, and every Committed slice on the board ranked. Committed is one
  // numbered list, so the first is the top of it: it is marked, and the line points at the mark.
  const committed = board.cards.filter((card) => columnOf(card.stage) === 'committed');
  const committedUnranked = byRank && committed.some((card) => card.rank === null);
  const first =
    byRank && committed.length > 0 && !committedUnranked
      ? ([...committed].sort(byRankThenKey)[0] ?? null)
      : null;
  // Only while the marked slice is drawn: not left out by the filter.
  const nextKey = first !== null && isShown(first) ? first.key : null;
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
    '--upstream-columns': 4,
    ...(height === null ? {} : { '--heads-height': `${height}px` }),
  } as CSSProperties;
  const headOf = (column: ColumnSpec) => {
    const count = countInWords(column, board, features, board.cards);
    return (
      <div key={column.id} className="upstream-head">
        <h3>{heading(column, board.releasedWithinDays)}</h3>
        <span className={count.warn ? 'board-count board-count-warn' : 'board-count'}>{count.text}</span>
        {column.id === 'being-sliced' && choice !== null && choice !== '*' && (
          <span className="upstream-head-note">
            On this page Selected counts only the features {choice} has slices in, not every feature on the
            board.
          </span>
        )}
        {column.id === 'being-sliced' && selected?.suggested === true && (
          <span className="upstream-head-note">
            The limit of {selected.limit} is the book’s suggestion: nobody has set one.
          </span>
        )}
        {/* Only where it is known which Committed slice is first: see `committedLine`. */}
        {column.id === 'committed' && (
          <span className="upstream-head-note">
            {committedLine !== null && `${committedLine} `}Nothing is added to what is promised without
            something taken out, or a date or cost moving.
          </span>
        )}
        {/* The book: a finished slice waits in Claimed until it is deployed, so no limit is counted here. */}
        {column.id === 'claimed' && (
          <span className="upstream-head-note">
            Limits are on each team’s board, not here: a finished slice waits in Claimed until it is deployed.
          </span>
        )}
        {/* Released is not done: how many are released with no Learn decision. */}
        {column.id === 'released' && undecidedLine !== null && (
          <span className="upstream-head-note">{undecidedLine}</span>
        )}
      </div>
    );
  };
  /** One column's cell: for Discovery, its feature cards then its requests; Committed is one numbered list. */
  const discoveryCell = (column: ColumnSpec) => {
    const all = inColumn(board.cards, column.id).filter(isShown).sort(compare);
    // Slices no team owns are not hidden and not mixed in: they are a marked group, so they get set.
    const cards = all.filter((card) => card.team !== null);
    const unowned = all.filter((card) => card.team === null);
    const here = features
      .filter((feature) => feature.stage === column.id && featureShown(feature))
      .sort(featureOrder);
    const lead =
      here.length === 0 ? null : (
        <ul className="upstream-chips" aria-label={`${column.name}: features`}>
          {here.map((feature) => (
            <FeatureCardView key={feature.key} card={feature} shown={filtered ? isShown : () => true} />
          ))}
        </ul>
      );
    if (all.length === 0 && lead === null) return <EmptyCell key={column.id} column={column} />;
    const after =
      unowned.length === 0 ? null : (
        <div className="upstream-unowned">
          <p className="upstream-unowned-note">{NO_OWNING_TEAM}</p>
          <ul className="upstream-chips" aria-label={`${column.name}: no owning team`}>
            {unowned.map((card) => (
              <Chip
                key={card.key}
                card={card}
                sayStage={saysStage(card.stage)}
                rank={null}
                next={card.key === nextKey}
              />
            ))}
          </ul>
        </div>
      );
    return (
      <Cell
        key={column.id}
        column={column}
        topRanked={byRank ? topRanked(column.id) : undefined}
        nextKey={nextKey}
        cards={cards}
        where={column.id === 'committed' || column.id === 'sliced' ? column.name : `${column.name}: requests`}
        label={column.name}
        numbered={column.id === 'committed'}
        lead={lead}
        after={after}
      />
    );
  };

  return (
    <MovesBoard board="upstream" data={read} columnOf={columnOf} advice={selectedAdvice}>
      <p className="board-lede">
        {plural(features.length, 'feature')} in Discovery, {plural(everyCard.length, 'slice')}: {lede}.
      </p>
      {/* The first control: one or two features in Selected. Over it, slicing is running ahead of delivery. */}
      {selected?.state === 'over' && (
        <p className="board-lede upstream-over-limit">
          Selected holds {selected.count} of {plural(selected.limit, 'feature')}, over its limit: slicing runs
          ahead of delivery.
        </p>
      )}
      {board.featuresRead === 'not-listed' && (
        <p className="board-note">
          This tracker does not list features, so a feature nobody has sliced yet is not shown.
        </p>
      )}
      {/* The book: the shaping limit. Said when a team has more. It advises. */}
      {aheadOver.map((one) => (
        <p key={one.team ?? ''} className="board-lede upstream-over-limit">
          {shapedAheadWords(one, ahead?.limit ?? 0, true)}
        </p>
      ))}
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
      {/* Improvement work that has waited near the top past the weeks agreed. Advice: nothing is moved. */}
      {board.improvement && <ImprovementLines improvement={board.improvement} />}
      {/* Where the rows stack there is no Released heading to carry it. */}
      {narrow && undecidedLine !== null && <p className="board-lede">{undecidedLine}</p>}
      {/* Where the rows stack there are no column headings to carry the counts: they are listed here. */}
      {narrow && (
        <ul className="upstream-counts" aria-label="What each column holds">
          {columns.map((column) => (
            <li key={column.id}>
              {heading(column, board.releasedWithinDays)}:{' '}
              {countInWords(column, board, features, board.cards).text}
            </li>
          ))}
        </ul>
      )}
      {/* The same line the Committed heading carries on a wide screen. */}
      {narrow && committedLine !== null && <p className="upstream-top-next">{committedLine}</p>}
      <Problems problems={board.problems} />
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
        {/* "All", not a list of the rows in view: every row folds, those the filter left out too. */}
        <span className="board-control">
          <IconButton
            name="Collapse all teams"
            direction="collapse"
            onClick={() => setView({ ...view, collapsed: ALL_FOLDED })}
          />
          <IconButton
            name="Expand all teams"
            direction="expand"
            onClick={() => setView({ ...view, collapsed: NO_FOLDS })}
          />
        </span>
        {filtered && (
          <span className="board-control board-shown" role="status">
            Showing {shown.size} of {plural(onPage.length, 'slice')}
          </span>
        )}
        <span className="spacer" />
        <Menu label={hiddenByView === 0 ? 'View' : `View (${hiddenByView} hidden)`}>
          <label>
            <input
              type="checkbox"
              checked={view.showProposed}
              onChange={(event) => setView({ ...view, showProposed: event.target.checked })}
            />
            Show proposed, selected and sliced
          </label>
          <label>
            <input
              type="checkbox"
              checked={view.showReleased}
              onChange={(event) => setView({ ...view, showReleased: event.target.checked })}
            />
            Show released
          </label>
          <label>
            <input
              type="checkbox"
              checked={view.showWhys}
              onChange={(event) => setView({ ...view, showWhys: event.target.checked })}
            />
            Show why each is here
          </label>
          <label>
            <input
              type="checkbox"
              checked={view.showCards}
              onChange={(event) => setView({ ...view, showCards: event.target.checked })}
            />
            Show tier and needed-by
          </label>
        </Menu>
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
                {/* Discovery: what is asked for, selected, sliced and committed. No rows for teams. */}
                <section className="upstream-section" aria-label="Discovery">
                  <h2 className="upstream-section-name">Discovery</h2>
                  <UiBoard
                    className="upstream-discovery"
                    style={{ '--board-col-min': '9.5rem' } as CSSProperties}
                  >
                    {columns
                      .filter((column) => DISCOVERY.includes(column.id))
                      .map((column) => (
                        <UiBoardColumn
                          key={column.id}
                          title={column.name}
                          label={column.name}
                          head={narrow ? null : <div className="board-column-head">{headOf(column)}</div>}
                        >
                          {discoveryCell(column)}
                        </UiBoardColumn>
                      ))}
                  </UiBoard>
                </section>
                {/* Delivery: claimed, released, closed, a row for each team. */}
                <section className="upstream-section" aria-label="Delivery">
                  <h2 className="upstream-section-name">Delivery</h2>
                  {!narrow && (
                    <div className="upstream-heads upstream-heads-delivery" ref={heads}>
                      <div className="upstream-heads-feature" aria-hidden="true">
                        Team
                      </div>
                      {columns.filter((column) => DELIVERY.includes(column.id)).map(headOf)}
                    </div>
                  )}
                  {teamNames.length === 0 && <p className="board-empty">No team has anything here yet</p>}
                  {teamNames.map((team) => {
                    const row = claimed.teams.find((one) => one.team === team);
                    const mine = deliveryCards.filter((card) => (card.team ?? null) === team);
                    const count = row?.count ?? inColumn(mine, 'claimed').length;
                    const limitWords = `${plural(count, 'slice')} claimed`;
                    return (
                      <TeamRow
                        key={team ?? ''}
                        name={team ?? 'No team'}
                        limitWords={limitWords}
                        folded={isLaneFolded(view.collapsed, rowKey(team))}
                        onFold={(folded) => fold(rowKey(team), folded)}
                        cells={columns
                          .filter((column) => DELIVERY.includes(column.id))
                          .map((column) => {
                            const cards = inColumn(mine, column.id).filter(isShown).sort(compare);
                            if (cards.length === 0) return <EmptyCell key={column.id} column={column} />;
                            return (
                              <Cell
                                key={column.id}
                                column={column}
                                topRanked={undefined}
                                nextKey={null}
                                cards={cards}
                                where={`${column.name}: ${team ?? 'No team'}`}
                                label={heading(column, board.releasedWithinDays)}
                                level="h4"
                              />
                            );
                          })}
                      />
                    );
                  })}
                </section>
              </div>
            </ScrollRegion>
          </WhysContext.Provider>
        </NamesContext.Provider>
      </CardsContext.Provider>
      <p className="board-note">
        <MovesNote />{' '}
        {byRank
          ? 'The slices in a cell are in rank order, any with no rank last. Feature cards are in the order of their best-ranked slice not yet committed.'
          : `The slices in a cell are in key order, which is not an order of priority${ranked ? '' : ': the tracker gave no rank'}.`}{' '}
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
  const specifyOn = useModules()?.specify === true;
  const load = useCallback(() => api.getUpstream(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Upstream');
  return (
    <section className="board-page">
      <NewFeature
        heading="Upstream"
        actions={
          <>
            {specifyOn && (
              <Link className="button" to="/request">
                New request
              </Link>
            )}
            {/* For the replenishment meeting: Committed in rank order beside the team's free slice slots. */}
            <Link className="button" to="/replenishment">
              Replenishment
            </Link>
          </>
        }
      />
      {state.status === 'loading' && <Loading>Loading the upstream board</Loading>}
      {state.status === 'failed' && <BoardLoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' &&
        (state.data.cards.length === 0 && state.data.features.length === 0 ? (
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

function ImprovementLines({ improvement }: { improvement: NonNullable<UpstreamResponse['improvement']> }) {
  if (improvement.waiting.length === 0 && improvement.ageUnknown === 0) return null;
  return (
    <div className="board-lede">
      {improvement.waiting.map((line) => (
        <p key={line.key}>
          <strong>{line.key}</strong> {improvementWords(line, improvement)}
        </p>
      ))}
      {improvement.ageUnknown > 0 && (
        <p>
          {improvement.ageUnknown} improvement {improvement.ageUnknown === 1 ? 'slice' : 'slices'} near the
          top could not be dated from the tracker's history, so how long{' '}
          {improvement.ageUnknown === 1 ? 'it has' : 'they have'} waited is not known.
        </p>
      )}
    </div>
  );
}
