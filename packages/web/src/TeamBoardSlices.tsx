import {
  type BoardCard,
  type BoardColumn,
  type BoardColumnsResponse,
  type BoardDefect,
  defectColumnOf,
  type Stage,
  sliceColumnOf,
  workKindSaid,
} from '@rangefinder-dev/core/model';
import { useId } from 'react';
import { Link } from 'react-router';
import { isFolded, LaneBoard, type ShownColumn, trackStyle } from './board-columns';
import { blockedText, ProgressBar, plural, progressText } from './board-shared';
import { useDropZones, useMoveCard } from './moves';
import { stageLabel } from './stage-label';
import { DefectCard } from './TeamBoardDefects';
import { TrackerLink } from './TrackerLink';
import { BoardColumn as UiBoardColumn } from './ui/BoardColumn';

/**
 * The slice board: the book's six columns (Committed, Specifying, Planning, In build, In testing,
 * Proved) and three rows, Urgent, Other defects and Slices. A card is a slice or a defect: a task is
 * never one here (the older view of tasks is `board.countBy: task`).
 */

/** The three rows, in order. The key is what the row folds by. */
export const ROW_KEYS = ['rows:urgent', 'rows:defects', 'rows:slices'] as const;

/**
 * A defect with a deployment set is urgent too, on a tracker that says so: the server marks
 * `urgent` for both. The column of a defect is the one its status is.
 */
export function defectColumn(defect: BoardDefect, showBacklog: boolean): Stage | null {
  const column = defectColumnOf(defect.stage);
  if (column === 'committed' && defect.stage !== 'committed') return showBacklog ? 'committed' : null;
  return column;
}

export function SliceCard({ card }: { card: BoardCard }) {
  const blocked = blockedText(card.blockers, card.blockerCount, card.key);
  const move = useMoveCard({ key: card.key, stage: card.stage, kind: 'slice', movable: card.movable });
  return (
    <li className="board-card" {...move.item}>
      <div className="board-card-top">
        <Link className="board-key" to={`/slices/${encodeURIComponent(card.key)}`}>
          {card.key}
        </Link>
        {workKindSaid(card) && <span className="board-feature">{workKindSaid(card)}</span>}
        {(card.feature || card.featureKey) && (
          <span className="board-feature">{card.feature?.title ?? card.featureKey}</span>
        )}
      </div>
      <div className="board-card-title">{card.title}</div>
      {/* Read from its tasks: how many changes are merged, waiting for review and being built. */}
      {card.changes !== undefined && <div className="board-card-changes">{card.changes}</div>}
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

/** The heading of the Slices row: how many of the team's slice limit are in use. "1 of 2". */
export function sliceUse(board: Pick<BoardColumnsResponse, 'sliceLimit'>): string | null {
  const use = board.sliceLimit;
  if (use === undefined) return null;
  if (use.limit === null) return `${plural(use.used, 'slice')} in use, no slice limit`;
  const over = use.used > use.limit ? ', over the limit' : use.used === use.limit ? ', at the limit' : '';
  return `${use.used} of ${use.limit}${use.suggested ? ' (suggested limit)' : ''}${over}`;
}

/** The review limit, said beside the board: "3 changes waiting for review, over the review limit of 3 or 4"; never a gate. */
export function reviewUse(board: Pick<BoardColumnsResponse, 'reviewLimit'>): string | null {
  const use = board.reviewLimit;
  if (use === undefined || use.limit === null) return null;
  if (use.waiting <= use.limit) return null;
  return `${plural(use.waiting, 'change')} waiting for review, more than the review limit of ${use.limit}. A change waits less when fewer are started: review before starting more. This advises; nothing is stopped.`;
}

function Row({
  name,
  summary,
  columns,
  folded,
  onFold,
  cell,
}: {
  name: string;
  summary: string;
  columns: readonly ShownColumn[];
  folded: boolean;
  onFold: (folded: boolean) => void;
  cell: (stage: Stage) => React.ReactNode;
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
            {name}
          </button>
        </h3>
        <span className="board-lane-summary">{summary}</span>
      </div>
      <div id={bodyId} className="board-lane-cells" hidden={folded}>
        {!folded &&
          columns
            .filter((shown) => !isFolded(shown))
            .map(({ column: { stage } }) => (
              <div key={stage} className="board-lane-cell" {...zone(stage)}>
                {cell(stage)}
              </div>
            ))}
      </div>
    </section>
  );
}

/** The six columns and three rows, for a wide screen. */
export function SliceRows({
  board,
  columns,
  slices,
  defects,
  showBacklog,
  folded,
  onFold,
}: {
  board: BoardColumnsResponse;
  columns: readonly ShownColumn[];
  slices: readonly BoardCard[];
  defects: readonly BoardDefect[];
  showBacklog: boolean;
  folded: (key: string) => boolean;
  onFold: (key: string, folded: boolean) => void;
}) {
  const shownDefects = defects.filter((defect) => defectColumn(defect, showBacklog) !== null);
  const urgent = shownDefects.filter((defect) => defect.urgent);
  const other = shownDefects.filter((defect) => !defect.urgent);
  const defectCells = (list: readonly BoardDefect[], label: string) => (stage: Stage) => {
    const here = list.filter((defect) => defectColumn(defect, showBacklog) === stage);
    if (here.length === 0) return null;
    return (
      <ul className="board-cards" aria-label={`${stageLabel(stage)}: ${label}`}>
        {here.map((defect) => (
          <DefectCard
            key={defect.key}
            defect={{ ...defect, stage: defectColumn(defect, showBacklog) ?? defect.stage }}
            routing={board.teamsKnown}
          >
            {defect.staleDays !== null && (
              <div className="board-card-note">not updated in {plural(defect.staleDays, 'day')}</div>
            )}
          </DefectCard>
        ))}
      </ul>
    );
  };
  const summaryOf = (list: readonly BoardDefect[]) => plural(list.length, 'defect');
  return (
    <LaneBoard columns={columns} countBy="slice" min={210}>
      <Row
        name="Urgent"
        summary={summaryOf(urgent)}
        columns={columns}
        folded={folded(ROW_KEYS[0])}
        onFold={(to) => onFold(ROW_KEYS[0], to)}
        cell={defectCells(urgent, 'Urgent')}
      />
      <Row
        name="Other defects"
        summary={summaryOf(other)}
        columns={columns}
        folded={folded(ROW_KEYS[1])}
        onFold={(to) => onFold(ROW_KEYS[1], to)}
        cell={defectCells(other, 'Other defects')}
      />
      <Row
        name="Slices"
        summary={sliceUse(board) ?? plural(slices.length, 'slice')}
        columns={columns}
        folded={folded(ROW_KEYS[2])}
        onFold={(to) => onFold(ROW_KEYS[2], to)}
        cell={(stage) => {
          const here = slices.filter((card) => sliceColumnOf(card.stage) === stage);
          if (here.length === 0) return null;
          return (
            <ul className="board-cards" aria-label={`${stageLabel(stage)}: slices`}>
              {here.map((card) => (
                <SliceCard key={card.key} card={card} />
              ))}
            </ul>
          );
        }}
      />
    </LaneBoard>
  );
}

/** One column on a phone: defects first, then its slices. */
export function SliceColumn({
  shown,
  slices,
  defects,
  showBacklog,
}: {
  shown: ShownColumn;
  slices: readonly BoardCard[];
  defects: readonly BoardDefect[];
  showBacklog: boolean;
}) {
  const headingId = useId();
  const zone = useDropZones();
  const { column } = shown;
  const here = slices.filter((card) => sliceColumnOf(card.stage) === column.stage);
  const mine = defects.filter((defect) => defectColumn(defect, showBacklog) === column.stage);
  return (
    <UiBoardColumn
      title={stageLabel(column.stage)}
      count={shown.here}
      headingId={headingId}
      limit={column.state}
      bodyProps={zone(column.stage)}
    >
      {mine.length > 0 && (
        <ul className="board-cards" aria-label={`${stageLabel(column.stage)}: defects`}>
          {mine.map((defect) => (
            <DefectCard key={defect.key} defect={{ ...defect, stage: column.stage }} routing={true} />
          ))}
        </ul>
      )}
      {here.length > 0 && (
        <ul className="board-cards" aria-label={`${stageLabel(column.stage)}: slices`}>
          {here.map((card) => (
            <SliceCard key={card.key} card={card} />
          ))}
        </ul>
      )}
      {here.length === 0 && mine.length === 0 && <p className="board-empty">Nothing here</p>}
    </UiBoardColumn>
  );
}

export type { BoardColumn };
export { trackStyle };
