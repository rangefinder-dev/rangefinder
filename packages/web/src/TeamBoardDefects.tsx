import type { BoardDefect, Stage } from '@rangefinder-dev/core/model';
import { type ReactNode, useId } from 'react';
import { isBoardStage, isFolded, type ShownColumn } from './board-columns';
import { blockedText, plural, stageInWords } from './board-shared';
import { PriorityControl, useDropZones, useMoveCard } from './moves';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';

/**
 * The book's rows by kind of work, the two that come before the slices: what is fixed first, and
 * the other defects. Each is on the board while its kind has any defect the board was given,
 * whether or not a column is now showing it: a defect must never vanish.
 */
export interface DefectKind {
  /** The row's key among the lanes that fold. No slice or feature key holds a colon. */
  key: string;
  name: string;
  /** The defects the filter lets through that have a column to sit in, in the server's order. */
  defects: BoardDefect[];
  /** Those the filter lets through that are in backlog while backlog is hidden: counted, not drawn. */
  hidden: BoardDefect[];
  /** How many the row holds before any filter, backlog included. */
  total: number;
  /** False where the tracker knows no teams: a defect with no team is then nothing to remark on. */
  routing: boolean;
}

const KINDS = [
  { key: 'defects:urgent', name: 'Urgent defects', urgent: true },
  { key: 'defects:other', name: 'Other defects', urgent: false },
] as const;

/** Whether a defect is in one of the board's columns as they are now shown. */
export const defectOnBoard = (defect: BoardDefect, showBacklog: boolean): boolean =>
  isBoardStage(defect.stage) && (showBacklog || defect.stage !== 'backlog');

/**
 * The rows of defects to draw, urgent first. A defect in backlog is drawn only with "Show backlog",
 * as a slice is, but its row is there either way and counts it. The filter matches a defect's key
 * and its title; a row it leaves with nothing at all is left out.
 */
export function defectKinds(
  defects: readonly BoardDefect[],
  needle: string,
  showBacklog: boolean,
  teamsKnown = true,
): DefectKind[] {
  const given = defects.filter((defect) => isBoardStage(defect.stage));
  return KINDS.flatMap(({ key, name, urgent }): DefectKind[] => {
    const all = given.filter((defect) => defect.urgent === urgent);
    const matching =
      needle === ''
        ? all
        : all.filter((defect) =>
            [defect.key, defect.title].some((text) => text.toLowerCase().includes(needle)),
          );
    if (matching.length === 0) return [];
    return [
      {
        key,
        name,
        defects: matching.filter((defect) => defectOnBoard(defect, showBacklog)),
        hidden: matching.filter((defect) => !defectOnBoard(defect, showBacklog)),
        total: all.length,
        routing: teamsKnown,
      },
    ];
  });
}

/** How many defects the rows show in one column. */
export const defectsIn = (kinds: readonly DefectKind[], stage: Stage): number =>
  kinds.reduce((sum, kind) => sum + kind.defects.filter((defect) => defect.stage === stage).length, 0);

/** Whether any row holds a defect that has no column to sit in just now. */
export const anyDefectHidden = (kinds: readonly DefectKind[]): boolean =>
  kinds.some((kind) => kind.hidden.length > 0);

/** "2 in backlog, not shown": said wherever a row counts a defect that the page does not draw. */
const hiddenText = (kind: DefectKind): string => `${kind.hidden.length} in backlog, not shown`;

/**
 * What a row holds, in words that still say something when it is folded: "3 defects: 2 in build,
 * 1 ready, 1 blocked, 1 with no team". It counts every defect of the kind, those in a hidden
 * backlog too, which are said beside it. Under a filter it says how many match, never a total the
 * cards below do not add up to.
 */
function kindSummary(kind: DefectKind, columns: readonly ShownColumn[]): string {
  const matching = [...kind.defects, ...kind.hidden];
  if (matching.length < kind.total) {
    return `${matching.length} of ${plural(kind.total, 'defect')} ${matching.length === 1 ? 'matches' : 'match'} the filter`;
  }
  const where = columns
    .map(({ column }) => ({
      stage: column.stage,
      count: kind.defects.filter((defect) => defect.stage === column.stage).length,
    }))
    .filter((at) => at.count > 0)
    .map((at) => `${at.count} ${stageInWords(at.stage)}`);
  const blocked = matching.filter((defect) => defect.blockerCount > 0).length;
  const unrouted = kind.routing ? matching.filter((defect) => defect.owningTeam === null).length : 0;
  if (blocked > 0) where.push(`${blocked} blocked`);
  if (unrouted > 0) where.push(`${unrouted} with no team`);
  const count = plural(matching.length, 'defect');
  return where.length === 0 ? count : `${count}: ${where.join(', ')}`;
}

/** The same setting as the "Show backlog" tick box, offered where the page says something is not shown. */
function ShowBacklog({ onShow }: { onShow: () => void }) {
  return (
    <button type="button" className="button board-show-backlog" onClick={onShow}>
      Show backlog
    </button>
  );
}

/**
 * A defect's card, on the Team board and on the Release board alike. `children` is what each board
 * says last: how long it has gone without a change on the one, when it was last updated on the other.
 */
export function DefectCard({
  defect,
  routing,
  children,
}: {
  defect: Pick<
    BoardDefect,
    | 'key'
    | 'title'
    | 'stage'
    | 'url'
    | 'priority'
    | 'urgent'
    | 'owningTeam'
    | 'blockers'
    | 'blockerCount'
    | 'suggestedTeam'
  >;
  routing: boolean;
  children?: ReactNode;
}) {
  const priority = defect.priority === null ? null : `Priority: ${defect.priority}`;
  const blocked = blockedText(defect.blockers, defect.blockerCount);
  const move = useMoveCard({ key: defect.key, stage: defect.stage, kind: 'defect' });
  return (
    <li className="board-card board-task board-defect" data-urgent={defect.urgent} {...move.item}>
      <div className="board-card-top">
        <span className="board-key">
          <TrackerLink url={defect.url} name={`Open ${defect.key}`}>
            {defect.key}
          </TrackerLink>
        </span>
        {/* The tracker's own name for it, in words: how urgent it is is never said by colour. */}
        {/* One line, cut when the card is narrow: the whole of it is there on hover. */}
        {priority === null ? (
          <span className="board-feature">No priority</span>
        ) : (
          <span className="board-feature" title={priority}>
            {priority}
          </span>
        )}
      </div>
      <div className="board-card-title">{defect.title}</div>
      {blocked && <div className="board-flagged">{blocked}</div>}
      {/* Nobody owns it, so nobody will pick it up: this is the defect that vanishes if it is not said. */}
      {routing && defect.owningTeam === null && <div className="board-flagged">No team: needs routing</div>}
      {/* An offer by rule, from the repo the title names: for a person to set in the tracker. Nothing is set here. */}
      {routing && defect.owningTeam === null && defect.suggestedTeam !== undefined && (
        <div className="board-card-note">
          Suggested team: {defect.suggestedTeam.team}, for a person to set in the tracker.{' '}
          {defect.suggestedTeam.why}
        </div>
      )}
      {children}
      {move.control}
      {/* Draws nothing unless the person can move work: then, the priorities Jira allows them to give it. */}
      <PriorityControl issueKey={defect.key} />
    </li>
  );
}

function DefectCards({ kind, stage }: { kind: DefectKind; stage: Stage }) {
  const here = kind.defects.filter((defect) => defect.stage === stage);
  if (here.length === 0) return null;
  return (
    <ul className="board-cards" aria-label={`${stageLabel(stage)}: ${kind.name}`}>
      {here.map((defect) => (
        <DefectCard key={defect.key} defect={defect} routing={kind.routing}>
          {defect.staleDays !== null && (
            <div className="board-card-note">not updated in {plural(defect.staleDays, 'day')}</div>
          )}
        </DefectCard>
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
  onShowBacklog,
}: {
  kind: DefectKind;
  columns: readonly ShownColumn[];
  folded: boolean;
  onFold: (folded: boolean) => void;
  onShowBacklog: () => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  const zone = useDropZones();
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
        {/* Counted above and not drawn below: said, with the way to see them, so none can vanish. */}
        {kind.hidden.length > 0 && (
          <>
            <span className="board-lane-summary board-not-shown">{hiddenText(kind)}</span>
            <ShowBacklog onShow={onShowBacklog} />
          </>
        )}
      </div>
      <div id={bodyId} className="board-lane-cells" hidden={folded}>
        {/* A folded column is a strip beside the lanes: it has no cell, and its cards are not rendered. */}
        {!folded &&
          columns
            .filter((shown) => !isFolded(shown))
            .map(({ column: { stage } }) => (
              <div key={stage} className="board-lane-cell" {...zone(stage)}>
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
  onShowBacklog,
}: {
  kinds: readonly DefectKind[];
  columns: readonly ShownColumn[];
  folded: (key: string) => boolean;
  onFold: (key: string, folded: boolean) => void;
  onShowBacklog: () => void;
}) {
  return kinds.map((kind) => (
    <DefectLane
      key={kind.key}
      kind={kind}
      columns={columns}
      folded={folded(kind.key)}
      onFold={(to) => onFold(kind.key, to)}
      onShowBacklog={onShowBacklog}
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

/**
 * Where there are no rows to head (plain columns, and every view on a phone): above the columns,
 * each kind's defects that are in backlog while backlog is hidden. They have no column to be in, and
 * without this the page would count them and show nothing.
 */
export function DefectsNotShown({
  kinds,
  onShowBacklog,
}: {
  kinds: readonly DefectKind[];
  onShowBacklog: () => void;
}) {
  return kinds
    .filter((kind) => kind.hidden.length > 0)
    .map((kind) => (
      <p key={kind.key} className="board-note board-not-shown">
        <span>
          {kind.name}: {hiddenText(kind)}
        </span>{' '}
        <ShowBacklog onShow={onShowBacklog} />
      </p>
    ));
}
