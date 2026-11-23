import type { BoardDefect, Stage } from '@rangefinder-dev/core/model';
import { useId } from 'react';
import { isBoardStage, isFolded, type ShownColumn } from './board-columns';
import { blockedText, plural, stageInWords } from './board-shared';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';

/**
 * The book's rows by kind of work, the two that come before the slices: what is fixed first, and
 * the other defects. Each is on the board only while it has a defect to show.
 */
export interface DefectKind {
  /** The row's key among the lanes that fold. No slice or feature key holds a colon. */
  key: string;
  name: string;
  /** The defects the filter lets through, in the server's order: the latest touched first. */
  defects: BoardDefect[];
  /** How many the row holds before any filter. */
  total: number;
}

const KINDS = [
  { key: 'defects:urgent', name: 'Urgent defects', urgent: true },
  { key: 'defects:other', name: 'Other defects', urgent: false },
] as const;

/** Whether a defect is on the board at all: in one of its columns as they are now shown. */
export const defectOnBoard = (defect: BoardDefect, showBacklog: boolean): boolean =>
  isBoardStage(defect.stage) && (showBacklog || defect.stage !== 'backlog');

/**
 * The rows of defects to draw, urgent first. A defect in backlog follows "Show backlog", as a slice
 * does. The filter matches a defect's key and its title; a row it leaves with nothing is left out.
 */
export function defectKinds(
  defects: readonly BoardDefect[],
  needle: string,
  showBacklog: boolean,
): DefectKind[] {
  const onBoard = defects.filter((defect) => defectOnBoard(defect, showBacklog));
  return KINDS.flatMap(({ key, name, urgent }): DefectKind[] => {
    const all = onBoard.filter((defect) => defect.urgent === urgent);
    const matching =
      needle === ''
        ? all
        : all.filter((defect) =>
            [defect.key, defect.title].some((text) => text.toLowerCase().includes(needle)),
          );
    return matching.length > 0 ? [{ key, name, defects: matching, total: all.length }] : [];
  });
}

/** How many defects the rows show in one column. */
export const defectsIn = (kinds: readonly DefectKind[], stage: Stage): number =>
  kinds.reduce((sum, kind) => sum + kind.defects.filter((defect) => defect.stage === stage).length, 0);

/**
 * What a row holds, in words that still say something when it is folded: "3 defects: 2 in build,
 * 1 ready, 1 blocked, 1 with no team". Under a filter it says how many match, never a total the
 * cards below do not add up to.
 */
function kindSummary(kind: DefectKind, columns: readonly ShownColumn[]): string {
  if (kind.defects.length < kind.total) {
    return `${kind.defects.length} of ${plural(kind.total, 'defect')} ${kind.defects.length === 1 ? 'matches' : 'match'} the filter`;
  }
  const where = columns
    .map(({ column }) => ({
      stage: column.stage,
      count: kind.defects.filter((defect) => defect.stage === column.stage).length,
    }))
    .filter((at) => at.count > 0)
    .map((at) => `${at.count} ${stageInWords(at.stage)}`);
  const blocked = kind.defects.filter((defect) => defect.blockerCount > 0).length;
  const unrouted = kind.defects.filter((defect) => defect.owningTeam === null).length;
  if (blocked > 0) where.push(`${blocked} blocked`);
  if (unrouted > 0) where.push(`${unrouted} with no team`);
  return `${plural(kind.defects.length, 'defect')}: ${where.join(', ')}`;
}

function DefectCard({ defect }: { defect: BoardDefect }) {
  const blocked = blockedText(defect.blockers, defect.blockerCount);
  return (
    <li className="board-card board-task board-defect" data-urgent={defect.urgent}>
      <div className="board-card-top">
        <span className="board-key">
          <TrackerLink url={defect.url} name={`Open ${defect.key}`}>
            {defect.key}
          </TrackerLink>
        </span>
        {/* The tracker's own name for it, in words: how urgent it is is never said by colour. */}
        <span className="board-feature">
          {defect.priority === null ? 'No priority' : `Priority: ${defect.priority}`}
        </span>
      </div>
      <div className="board-card-title">{defect.title}</div>
      {blocked && <div className="board-flagged">{blocked}</div>}
      {/* Nobody owns it, so nobody will pick it up: this is the defect that vanishes if it is not said. */}
      {defect.owningTeam === null && <div className="board-flagged">No team: needs routing</div>}
      {defect.staleDays !== null && (
        <div className="board-card-note">not updated in {plural(defect.staleDays, 'day')}</div>
      )}
    </li>
  );
}

function DefectCards({ kind, stage }: { kind: DefectKind; stage: Stage }) {
  const here = kind.defects.filter((defect) => defect.stage === stage);
  if (here.length === 0) return null;
  return (
    <ul className="board-cards" aria-label={`${stageLabel(stage)}: ${kind.name}`}>
      {here.map((defect) => (
        <DefectCard key={defect.key} defect={defect} />
      ))}
    </ul>
  );
}

/** One row of defects across every column, each defect in the column of its own stage. It folds like any lane. */
export function DefectLane({
  kind,
  columns,
  folded,
  onFold,
}: {
  kind: DefectKind;
  columns: readonly ShownColumn[];
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  return (
    <section className="board-lane board-defect-lane" aria-labelledby={headingId}>
      <div className="board-lane-head">
        <h3 id={headingId}>
          <button
            type="button"
            className="board-fold"
            aria-expanded={!folded}
            aria-controls={bodyId}
            onClick={() => onFold(!folded)}
          >
            {kind.name}
          </button>
        </h3>
        <span className="board-lane-summary">{kindSummary(kind, columns)}</span>
      </div>
      <div id={bodyId} className="board-lane-cells" hidden={folded}>
        {/* A folded column is a strip beside the lanes: it has no cell, and its cards are not rendered. */}
        {!folded &&
          columns
            .filter((shown) => !isFolded(shown))
            .map(({ column: { stage } }) => (
              <div key={stage} className="board-lane-cell">
                <DefectCards kind={kind} stage={stage} />
              </div>
            ))}
      </div>
    </section>
  );
}

/** The rows of defects as lanes, urgent first: what goes above every other lane of the board. */
export function DefectLanes({
  kinds,
  columns,
  folded,
  onFold,
}: {
  kinds: readonly DefectKind[];
  columns: readonly ShownColumn[];
  folded: (key: string) => boolean;
  onFold: (key: string, folded: boolean) => void;
}) {
  return kinds.map((kind) => (
    <DefectLane
      key={kind.key}
      kind={kind}
      columns={columns}
      folded={folded(kind.key)}
      onFold={(to) => onFold(kind.key, to)}
    />
  ));
}

/**
 * Where the columns are drawn one by one (plain columns, and every view on a phone): the defects of
 * one column, first in it, under a sub-heading for each kind that has one there.
 */
export function DefectGroups({ kinds, stage }: { kinds: readonly DefectKind[]; stage: Stage }) {
  return kinds
    .filter((kind) => kind.defects.some((defect) => defect.stage === stage))
    .map((kind) => (
      <div key={kind.key} className="board-group board-defect-group">
        <h3>{kind.name}</h3>
        <DefectCards kind={kind} stage={stage} />
      </div>
    ));
}
