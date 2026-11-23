import type { ReleaseDefect, ReleaseResponse } from '@rangefinder-dev/core/model';
import { useId } from 'react';
import { ShowMore, useCap } from './board-cells';
import { plural, stageInWords } from './board-shared';
import { DefectCard } from './TeamBoardDefects';

/** The two columns that hold defects. A released defect is not shown, so Released holds none. */
export type DefectStage = ReleaseDefect['stage'];

/** The Defects lane's key among the lanes that fold. A repo's name holds no colon, so it is no repo's. */
export const DEFECTS_LANE = 'defects:';

/** The book's two kinds of defect, as the Team board names them: what is fixed first, then the rest. */
const KINDS = [
  { name: 'Urgent defects', urgent: true },
  { name: 'Other defects', urgent: false },
] as const;

/** The filter matches a defect's key and its title, as on the Team board. */
export const defectMatches = (defect: ReleaseDefect, needle: string): boolean =>
  [defect.key, defect.title].some((text) => text.toLowerCase().includes(needle));

/** Every defect at a stage, listed or not: the server's count, and never fewer than are listed. */
export function defectsAt(data: ReleaseResponse, stage: DefectStage): { listed: number; all: number } {
  const listed = data.defects.filter((defect) => defect.stage === stage).length;
  const said =
    stage === 'ready-for-release' ? data.defectCounts.readyForRelease : data.defectCounts.inReleaseTesting;
  return { listed, all: Math.max(listed, said) };
}

/**
 * The defects of a column's heading, before its slices: "2 defects", or "2 defects listed, 3 not
 * listed" where the answer does not name every one. Null when the column has none.
 */
export function defectsCountText(data: ReleaseResponse, stage: DefectStage): string | null {
  const { listed, all } = defectsAt(data, stage);
  if (all === 0) return null;
  return all > listed
    ? `${plural(listed, 'defect')} listed, ${all - listed} not listed`
    : plural(listed, 'defect');
}

/** One sentence of the opening line: " 2 defects in release testing, 1 urgent." Empty when there are none. */
export function defectsLine(data: ReleaseResponse, stage: DefectStage): string {
  const { all } = defectsAt(data, stage);
  if (all === 0) return '';
  const urgent = data.defects.filter((defect) => defect.stage === stage && defect.urgent).length;
  return ` ${plural(all, 'defect')} ${stageInWords(stage)}, ${urgent} urgent.`;
}

/**
 * When the tracker last recorded a change, as a day in UTC: the same words a released slice's card
 * uses, so two people read the same day off the same card.
 */
function Updated({ at }: { at: string | null }) {
  if (at === null) return null;
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  const day = when.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return (
    <div className="board-card-note">
      last updated <time dateTime={when.toISOString()}>{day} UTC</time>
    </div>
  );
}

/** One kind's defects in one cell. A very long list shows its first few and a button for the rest. */
function KindCards({
  defects,
  label,
  routing,
}: {
  defects: readonly ReleaseDefect[];
  label: string;
  routing: boolean;
}) {
  const cap = useCap(defects);
  return (
    <>
      <ul className="board-cards" aria-label={label}>
        {cap.shown.map((defect) => (
          <DefectCard key={defect.key} defect={defect} routing={routing}>
            <Updated at={defect.updatedAt} />
          </DefectCard>
        ))}
      </ul>
      <ShowMore cap={cap} where={label} />
    </>
  );
}

/**
 * The defects of one column, first in it, under a sub-heading for each kind that has one there:
 * urgent, then the others. Nothing at all when the column has none.
 */
export function ReleaseDefectGroups({
  defects,
  column,
  routing,
  level,
}: {
  /** The defects at this column's stage that the filter lets through, in the server's order. */
  defects: readonly ReleaseDefect[];
  /** The column's name, for the lists' own names. */
  column: string;
  /** False where the tracker knows no teams: a defect with no team is then nothing to remark on. */
  routing: boolean;
  /** The sub-headings' level: 3 under a column's heading, 4 inside the Defects lane. */
  level: 3 | 4;
}) {
  const Heading = `h${level}` as const;
  return KINDS.map(({ name, urgent }) => {
    const here = defects.filter((defect) => defect.urgent === urgent);
    if (here.length === 0) return null;
    return (
      <div key={name} className="board-group board-defect-group">
        <Heading>{name}</Heading>
        <KindCards defects={here} label={`${column}: ${name}`} routing={routing} />
      </div>
    );
  });
}

/** What the lane holds, in words that still say something when it is folded. Always of the whole lane. */
function laneSummary(defects: readonly ReleaseDefect[], routing: boolean): string {
  const where = (['ready-for-release', 'in-release-testing'] as const)
    .map((stage) => ({ stage, count: defects.filter((defect) => defect.stage === stage).length }))
    .filter((at) => at.count > 0)
    .map((at) => `${at.count} ${stageInWords(at.stage)}`);
  const urgent = defects.filter((defect) => defect.urgent).length;
  const blocked = defects.filter((defect) => defect.blockerCount > 0).length;
  const unrouted = routing ? defects.filter((defect) => defect.owningTeam === null).length : 0;
  if (urgent > 0) where.push(`${urgent} urgent`);
  if (blocked > 0) where.push(`${blocked} blocked`);
  if (unrouted > 0) where.push(`${unrouted} with no team`);
  return `${plural(defects.length, 'defect')}: ${where.join(', ')}`;
}

/**
 * With "Group by repo": the defects in a lane of their own above the repo lanes, since a defect
 * names no repo. Each is in the column of its own stage; the Released column's cell is empty.
 */
export function ReleaseDefectLane({
  defects,
  isShown,
  filtered,
  columns,
  routing,
  folded,
  onFold,
}: {
  /** Every defect on the board, whatever the filter lets through. */
  defects: readonly ReleaseDefect[];
  isShown: (defect: ReleaseDefect) => boolean;
  filtered: boolean;
  columns: readonly { stage: string; name: string }[];
  routing: boolean;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  const matching = defects.filter(isShown);
  return (
    <section className="release-lane board-defect-lane" aria-labelledby={headingId}>
      <div className="release-lane-head">
        <div className="release-lane-head-inner">
          <h3 id={headingId}>
            <button
              type="button"
              className="board-fold"
              aria-expanded={!folded}
              aria-controls={bodyId}
              onClick={() => onFold(!folded)}
            >
              Defects
            </button>
          </h3>
          <span className="release-lane-summary">{laneSummary(defects, routing)}</span>
          {filtered && (
            <span className="release-lane-summary release-lane-matching">
              {matching.length} of {plural(defects.length, 'defect')}{' '}
              {matching.length === 1 ? 'matches' : 'match'} the filter
            </span>
          )}
        </div>
      </div>
      <div id={bodyId} className="release-lane-cells" hidden={folded}>
        {!folded &&
          columns.map((column) => (
            <div key={column.stage} className="release-lane-cell">
              <ReleaseDefectGroups
                defects={matching.filter((defect) => defect.stage === column.stage)}
                column={column.name}
                routing={routing}
                level={4}
              />
            </div>
          ))}
      </div>
    </section>
  );
}
