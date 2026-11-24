import type { ReleaseDefect, ReleaseResponse, Stage } from '@rangefinder-dev/core/model';
import { useId } from 'react';
import { ShowMore, useCap } from './board-cells';
import { plural, stageInWords } from './board-shared';
import { useDropZones } from './moves';
import { DefectCard } from './TeamBoardDefects';

/** The two columns that hold defects. A released defect is not shown, so Released holds none. */
export type DefectStage = ReleaseDefect['stage'];

/**
 * The Defects lane's key among the lanes that fold. A repo may be named anything, so no repo's lane
 * is ever keyed by a name that starts as this does: `repoLaneKey` puts one more colon before such a
 * name, and so this key is no repo's whatever the repo is called.
 */
export const DEFECTS_LANE = ':defects';

/** A repo's lane key: its name, set apart from the Defects lane's key. '' is the lane of no repo. */
export const repoLaneKey = (repo: string | null): string =>
  repo === null ? '' : repo.startsWith(':') ? `:${repo}` : repo;

const DEFECT_STAGES = ['ready-for-release', 'in-release-testing'] as const;

/** The book's two kinds of defect, as the Team board names them: what is fixed first, then the rest. */
const KINDS = [
  { name: 'Urgent defects', urgent: true },
  { name: 'Other defects', urgent: false },
] as const;

/** The filter matches a defect's key and its title, as on the Team board. */
export const defectMatches = (defect: ReleaseDefect, needle: string): boolean =>
  [defect.key, defect.title].some((text) => text.toLowerCase().includes(needle));

/**
 * Every defect at a stage, listed or not, and how many of them are urgent: the server's counts, and
 * never fewer than are listed. Nothing here is counted off the cards alone, since a list that was
 * cut holds only some of them.
 */
export function defectsAt(
  data: ReleaseResponse,
  stage: DefectStage,
): { listed: number; all: number; urgent: number; notListed: number } {
  const here = data.defects.filter((defect) => defect.stage === stage);
  const said =
    stage === 'ready-for-release' ? data.defectCounts.readyForRelease : data.defectCounts.inReleaseTesting;
  const all = Math.max(here.length, said.count);
  const urgent = Math.max(here.filter((defect) => defect.urgent).length, said.urgent);
  return { listed: here.length, all, urgent: Math.min(urgent, all), notListed: all - here.length };
}

/** How many defects the board has in all, listed or not. */
export const defectsInAll = (data: ReleaseResponse): number =>
  DEFECT_STAGES.reduce((sum, stage) => sum + defectsAt(data, stage).all, 0);

/** "3 defects are not listed": what a column says of those it counts and cannot show. */
export const notListedText = (count: number): string =>
  `${plural(count, 'defect')} ${count === 1 ? 'is' : 'are'} not listed`;

/**
 * The defects of a column's heading, before its slices: "2 defects", or "2 defects listed, 3 not
 * listed" where the answer does not name every one. Null when the column has none.
 */
export function defectsCountText(data: ReleaseResponse, stage: DefectStage): string | null {
  const { listed, all, notListed } = defectsAt(data, stage);
  if (all === 0) return null;
  return notListed > 0
    ? `${plural(listed, 'defect')} listed, ${notListed} not listed`
    : plural(listed, 'defect');
}

/** One sentence of the opening line: " 2 defects in release testing, 1 urgent." Empty when there are none. */
export function defectsLine(data: ReleaseResponse, stage: DefectStage): string {
  const { all, urgent } = defectsAt(data, stage);
  if (all === 0) return '';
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

/**
 * What the lane holds, in words that still say something when it is folded. Always of the whole
 * lane, and of every defect, listed or not: how many there are, where, and how many are urgent come
 * from the server's counts. What only a card can say (blocked, no team) is said of those listed.
 */
function laneSummary(data: ReleaseResponse): string {
  const at = DEFECT_STAGES.map((stage) => ({ stage, ...defectsAt(data, stage) }));
  const all = at.reduce((sum, here) => sum + here.all, 0);
  const urgent = at.reduce((sum, here) => sum + here.urgent, 0);
  const notListed = at.reduce((sum, here) => sum + here.notListed, 0);
  const said = at.filter((here) => here.all > 0).map((here) => `${here.all} ${stageInWords(here.stage)}`);
  if (urgent > 0) said.push(`${urgent} urgent`);
  if (notListed > 0) said.push(`${notListed} not listed`);
  const blocked = data.defects.filter((defect) => defect.blockerCount > 0).length;
  const unrouted = data.teamsKnown ? data.defects.filter((defect) => defect.owningTeam === null).length : 0;
  const ofListed: string[] = [];
  if (blocked > 0) ofListed.push(`${blocked} blocked`);
  if (unrouted > 0) ofListed.push(`${unrouted} with no team`);
  const head = `${plural(all, 'defect')}: ${said.join(', ')}`;
  if (ofListed.length === 0) return head;
  return notListed > 0
    ? `${head}; of those listed, ${ofListed.join(', ')}`
    : `${head}, ${ofListed.join(', ')}`;
}

/**
 * Under a column's defects: how many more it counts than it lists. A column or cell whose defects
 * are all past the end of the list still says they are there, and is never called empty.
 */
export function NotListed({ data, stage }: { data: ReleaseResponse; stage: string }) {
  const here = DEFECT_STAGES.find((held) => held === stage);
  const notListed = here ? defectsAt(data, here).notListed : 0;
  return notListed > 0 ? <p className="board-empty board-not-listed">{notListedText(notListed)}</p> : null;
}

/**
 * With "Group by repo": the defects in a lane of their own above the repo lanes, since a defect
 * names no repo. Each is in the column of its own stage; the Released column's cell is empty.
 */
export function ReleaseDefectLane({
  data,
  isShown,
  filtered,
  columns,
  folded,
  onFold,
}: {
  /** The whole answer: every defect listed, whatever the filter lets through, and the counts of all there are. */
  data: ReleaseResponse;
  isShown: (defect: ReleaseDefect) => boolean;
  filtered: boolean;
  columns: readonly { stage: Stage; name: string }[];
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  const zone = useDropZones();
  const defects = data.defects;
  const routing = data.teamsKnown;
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
          <span className="release-lane-summary">{laneSummary(data)}</span>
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
            <div key={column.stage} className="release-lane-cell" {...zone(column.stage)}>
              <ReleaseDefectGroups
                defects={matching.filter((defect) => defect.stage === column.stage)}
                column={column.name}
                routing={routing}
                level={4}
              />
              <NotListed data={data} stage={column.stage} />
            </div>
          ))}
      </div>
    </section>
  );
}
