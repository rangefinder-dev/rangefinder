import {
  type ReleaseDefect,
  type ReleasePlan,
  type ReleaseResponse,
  type ReleaseSlice,
  workKindSaid,
} from '@rangefinder-dev/core/model';
import { type CSSProperties, useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { api } from './api';
import { matchingText, ShowMore, useCap, useHeadsHeight } from './board-cells';
import { ALL_FOLDED, type Folds, FoldsSchema, isLaneFolded, laneId, NO_FOLDS, withFold } from './board-folds';
import {
  BoardLoadError,
  blockedText,
  ProgressBar,
  plural,
  progressText,
  ScrollRegion,
  stageInWords,
  useNarrow,
} from './board-shared';
import { Loading, Problems, useLoad, usePageTitle } from './load';
import { useLocalMoves } from './local-moves';
import { MovesBoard, useDropZones, useMoveCard, useMover } from './moves';
import {
  DEFECTS_LANE,
  defectMatches,
  defectsAt,
  defectsCountText,
  defectsInAll,
  defectsLine,
  NotListed,
  ReleaseDefectGroups,
  ReleaseDefectLane,
  repoLaneKey,
} from './ReleaseDefects';
import { DarkOn, ReleaseMarksProvider, ReleaseModuleNotes } from './ReleaseMarks';
import { OpenReleaseDefectsColumn } from './ReleaseOpenDefects';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';
import { Board as UiBoard } from './ui/Board';
import { BoardColumn as UiBoardColumn } from './ui/BoardColumn';
import { IconButton } from './ui/IconButton';
import { Menu } from './ui/Menu';
import './release-board.css';

type ReleaseStage = ReleaseSlice['stage'];
/** Left to right, as work moves: proved, deployed (every part in production, dark), released. */
const COLUMN_STAGES = ['proved', 'deployed', 'released'] as const;
type ColumnStage = (typeof COLUMN_STAGES)[number];
/** The column a slice is shown in. A closed slice has been released: it stays in Released, and its card says "Closed". */
const columnOf = (stage: ReleaseStage): ColumnStage => (stage === 'closed' ? 'released' : stage);

const STORAGE_KEY = 'rangefinder.release-view';
const MAX_FILTER = 200;
/** The other repos a card in a lane names; past this they are counted. */
const MAX_ALSO_IN = 3;

/**
 * How one person looks at the release board. Each setting falls back on its own, so one bad value (an
 * older version's, or a hand edit) does not throw the rest away.
 */
const ViewSchema = z.object({
  groupByRepo: z.boolean().catch(false),
  showReleased: z.boolean().catch(true),
  filter: z.string().max(MAX_FILTER).catch(''),
  /** The columns folded away on a phone. */
  collapsed: z.array(z.enum(COLUMN_STAGES)).max(COLUMN_STAGES.length).catch([]),
  /** The repo lanes folded away, by repo name; the lane of slices with no repo is ''. */
  collapsedLanes: FoldsSchema,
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

interface ColumnInfo {
  stage: ColumnStage;
  name: string;
  /**
   * Everything at this stage, whatever the filter lets through, in words: "3 slices", or
   * "100 of 130 slices" where not all that were released are listed. Defects are said apart, and
   * first, as they are drawn: "2 defects, 3 slices".
   */
  count: string;
}

const inDays = (days: number): string => (days === 1 ? 'the last day' : `the last ${days} days`);

function columnName(stage: ColumnStage, withinDays: number): string {
  // The window is in the heading: an empty column then says "none lately", not "none ever".
  return stage === 'released' ? `Released, last ${plural(withinDays, 'day')}` : stageLabel(stage);
}

/**
 * The line the board opens with: what could go out and what is in its way, what is being tested,
 * what went, with the defects at each of the first two.
 */
export function releaseLine(data: ReleaseResponse): string {
  const at = (stage: ColumnStage) => data.slices.filter((slice) => columnOf(slice.stage) === stage);
  const testing = at('deployed').length;
  // Those past the list's end were released all the same.
  const released = at('released').length + data.released.notListed;
  // Defects are said by stage, after the slices there: they are on the board until they are released.
  const after = [
    defectsLine(data, 'proved'),
    testing === 0 ? '' : ` ${plural(testing, 'slice')} deployed.`,
    defectsLine(data, 'deployed'),
    released === 0 ? '' : ` ${plural(released, 'slice')} released in ${inDays(data.released.withinDays)}.`,
  ].join('');
  const ready = at('proved');
  if (ready.length === 0) return `No slice is at proved.${after}`;
  const repos = new Set(ready.flatMap((slice) => slice.repos.flatMap(({ repo }) => (repo ? [repo] : []))));
  const blocked = ready.filter((slice) => slice.blockerCount > 0).length;
  const across = repos.size === 0 ? '' : ` across ${plural(repos.size, 'repo')}`;
  const inTheWay =
    blocked === 0 ? 'none is blocked' : blocked === 1 ? '1 is blocked' : `${blocked} are blocked`;
  return `${plural(ready.length, 'slice')} proved${across}; ${inTheWay}.${after}`;
}

/**
 * When the tracker last recorded a change, as a day. For a released slice it is the nearest thing
 * there is to its release date, and is worded as what it is. Null when there is no time to show.
 */
export function lastUpdatedText(updatedAt: string | null): string | null {
  const day = dayInUtc(updatedAt);
  return day === null ? null : `last updated ${day.words}`;
}

/**
 * The day of an instant, in UTC and saying so: a release owner in one country and a tester in
 * another must read the same day off the same card, which the browser's own time zone cannot give.
 */
function dayInUtc(at: string | null): { iso: string; words: string } | null {
  if (at === null) return null;
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  // One fixed form, so the day never reads as a month.
  const day = when.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return { iso: when.toISOString(), words: `${day} UTC` };
}

/** Whether every task in the plan says it merges dark, as a sentence. It is what the plan says, not a check. */
function mergeDarkText(tasks: number, dark: number): string {
  if (tasks === 0) return 'The plan has no tasks.';
  if (dark === tasks) {
    if (tasks === 1) return 'Its one planned task says it merges dark.';
    return `${tasks === 2 ? 'Both' : `All ${tasks}`} planned tasks say they merge dark.`;
  }
  if (dark === 0) return `None of the ${tasks} planned tasks says it merges dark.`;
  return `${dark} of ${tasks} planned tasks ${dark === 1 ? 'says it merges' : 'say they merge'} dark.`;
}

function PlanLine({ plan }: { plan: ReleasePlan }) {
  if (plan.state === 'none') return <p className="release-plan">No plan is kept on this slice.</p>;
  if (plan.state === 'unreadable') return <p className="release-plan">The plan could not be read.</p>;
  if (plan.state === 'not-read') return <p className="release-plan">The plan was not read.</p>;
  const description = plan.flag?.description.trim().replace(/\.$/, '') ?? '';
  return (
    <p className="release-plan">
      {plan.flag ? (
        <>
          Dark behind <code className="board-key">{plan.flag.name}</code>
          {description === '' ? '. ' : `: ${description}. `}
        </>
      ) : (
        'The plan names no flag. '
      )}
      {mergeDarkText(plan.tasks, plan.mergeDark)}
    </p>
  );
}

/** A lane's key: the repo's name, or '' for work that names no repo. Bounded, as it is remembered. */
const laneKey = (repo: string | null): string => laneId(repoLaneKey(repo));
const repoName = (repo: string | null): string => repo ?? 'No repo';
/** The repos a slice is in. One with no tasks at all is in none, which is the "No repo" lane. */
const reposOf = (slice: ReleaseSlice): Array<string | null> =>
  slice.repos.length === 0 ? [null] : slice.repos.map(({ repo }) => repo);

/** The other repos a card in a lane has tasks in, in words. Null when it is in this one alone. */
function alsoInText(slice: ReleaseSlice, lane: string | null): string | null {
  const others = reposOf(slice).filter((repo) => repo !== lane);
  if (others.length === 0) return null;
  const named = others.slice(0, MAX_ALSO_IN).map(repoName).join(', ');
  const more = others.length > MAX_ALSO_IN ? `, +${others.length - MAX_ALSO_IN} more` : '';
  return `Also in ${named}${more}`;
}

/**
 * A slice on the board. In a repo's lane (`lane` given) it lists that repo's tasks only, and says
 * where its others are: the lane is "what would deploy from here".
 */
function Card({ slice, lane }: { slice: ReleaseSlice; lane?: string | null }) {
  const blocked = blockedText(slice.blockers, slice.blockerCount, slice.key);
  const repos = lane === undefined ? slice.repos : slice.repos.filter(({ repo }) => repo === lane);
  const alsoIn = lane === undefined ? null : alsoInText(slice, lane);
  const released = columnOf(slice.stage) === 'released';
  const updated = released ? dayInUtc(slice.updatedAt) : null;
  const move = useMoveCard({ key: slice.key, stage: slice.stage, kind: 'slice', movable: slice.movable });
  return (
    <li className="board-card release-card" {...move.item}>
      <div className="release-card-top">
        <Link className="board-key" to={`/slices/${encodeURIComponent(slice.key)}`}>
          {slice.key}
        </Link>
        {/* A spike or enabling work says so, in words: it is not a slice. */}
        {workKindSaid(slice) && <span className="board-feature">{workKindSaid(slice)}</span>}
        <span className="board-feature">{slice.feature?.title ?? slice.featureKey ?? 'No feature'}</span>
      </div>
      <div className="release-card-title">
        {slice.title}
        <DarkOn ticket={slice.key} />
      </div>
      {/* Released and since reviewed: said in words, in the column it went out in. */}
      {slice.stage === 'closed' && <div className="board-card-stage">{stageLabel('closed')}</div>}
      {blocked && <div className="board-flagged">{blocked}</div>}
      {slice.plan && <PlanLine plan={slice.plan} />}
      {alsoIn && <p className="release-also">{alsoIn}</p>}
      <ProgressBar progress={slice.progress} released={released} />
      <div className="release-card-foot">
        <span>{progressText(slice.progress, released)}</span>
        {updated && (
          <span>
            last updated <time dateTime={updated.iso}>{updated.words}</time>
          </span>
        )}
        {slice.url !== null && (
          <TrackerLink url={slice.url} name={`Open ${slice.key}`}>
            open in tracker
          </TrackerLink>
        )}
      </div>
      {move.control}
      {/* A slice with no tasks has nothing to list: the line above already says it has none. */}
      {repos.map(({ repo, tasks }) => (
        <div key={repo ?? ''} className="release-repo">
          <div className="release-repo-name">{repoName(repo)}</div>
          <ul className="release-tasks" aria-label={repo ? `Tasks in ${repo}` : 'Tasks with no repo'}>
            {tasks.map((task) => (
              <li key={task.key}>
                <span className="board-key">
                  <TrackerLink url={task.url} name={task.key}>
                    {task.key}
                  </TrackerLink>
                </span>
                <span className="release-task-title">
                  {task.title}
                  <DarkOn ticket={task.key} />
                </span>
                <span className="board-stage">{stageLabel(task.stage)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </li>
  );
}

interface RepoGroup {
  /** The repo, or null for work that names none. */
  repo: string | null;
  slices: ReleaseSlice[];
}

/** Slices under their repos, in repo-name order, those with no repo last. One in two repos is in both. */
function byRepo(slices: readonly ReleaseSlice[]): RepoGroup[] {
  const groups = new Map<string | null, RepoGroup>();
  for (const slice of slices) {
    for (const repo of new Set(reposOf(slice))) {
      const group = groups.get(repo) ?? { repo, slices: [] };
      group.slices.push(slice);
      groups.set(repo, group);
    }
  }
  return [...groups.values()].sort((a, b) =>
    a.repo === null ? 1 : b.repo === null ? -1 : a.repo.localeCompare(b.repo, 'en'),
  );
}

/** The cards of one cell or list. A very long one shows its first few and a button for the rest. */
function Cards({
  slices,
  label,
  where,
  lane,
}: {
  slices: readonly ReleaseSlice[];
  /** The list's name. */
  label: string;
  /** Which cell this is, for the button that shows the rest. */
  where: string;
  lane?: string | null;
}) {
  const cap = useCap(slices);
  return (
    <>
      <ul className="board-cards" aria-label={label}>
        {cap.shown.map((slice) => (
          <Card key={slice.key} slice={slice} {...(lane === undefined ? {} : { lane })} />
        ))}
      </ul>
      <ShowMore cap={cap} where={where} />
    </>
  );
}

function Column({
  column,
  shown,
  defects,
  data,
  routing,
  filtered,
  grouped,
  foldable,
  folded,
  onFold,
}: {
  column: ColumnInfo;
  /** The slices at this stage that the filter lets through. */
  shown: ReleaseSlice[];
  /** The defects at this stage that the filter lets through: the first cards in the column. */
  defects: ReleaseDefect[];
  /** The whole answer, for how many defects the column counts and does not list. */
  data: ReleaseResponse;
  routing: boolean;
  filtered: boolean;
  grouped: boolean;
  foldable: boolean;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  // Every defect the column counts, listed or not. Released holds none.
  const defectsHere = column.stage === 'released' ? 0 : defectsAt(data, column.stage).all;
  const zone = useDropZones();
  return (
    <UiBoardColumn
      title={column.name}
      headingId={headingId}
      bodyId={bodyId}
      folded={foldable && folded ? true : undefined}
      bodyProps={zone(column.stage)}
      head={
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
                {column.name}
              </button>
            ) : (
              column.name
            )}
          </h2>
          <span className="board-count">{column.count}</span>
        </div>
      }
    >
      {!(foldable && folded) && (
        <>
          <ReleaseDefectGroups defects={defects} column={column.name} routing={routing} level={3} />
          <NotListed data={data} stage={column.stage} />
        </>
      )}
      {foldable && folded ? null : shown.length === 0 ? (
        // A column that holds only defects is not empty, and nor is one whose defects are counted
        // and not listed: that one says how many, just above. Under a filter, nothing matching
        // is still said, since what is not listed could not be looked through.
        defects.length === 0 &&
        (filtered || defectsHere === 0) && (
          <p className="board-empty">{filtered ? 'Nothing matches the filter' : 'Nothing here'}</p>
        )
      ) : grouped ? (
        byRepo(shown).map((group) => (
          <div key={laneKey(group.repo)} className="release-group">
            <h3>{repoName(group.repo)}</h3>
            <Cards
              slices={group.slices}
              label={`${column.name}: ${repoName(group.repo)}`}
              where={`${column.name}: ${repoName(group.repo)}`}
              lane={group.repo}
            />
          </div>
        ))
      ) : (
        // One list under a heading that stays in view: it is not cut, as a lane's cell is.
        <ul className="board-cards" aria-label={`${column.name}: ${plural(shown.length, 'slice')}`}>
          {shown.map((slice) => (
            <Card key={slice.key} slice={slice} />
          ))}
        </ul>
      )}
    </UiBoardColumn>
  );
}

/** What a lane holds, in words that still say something when it is folded: "3 slices: 2 proved, 1 released". */
function laneSummary(slices: readonly ReleaseSlice[], columns: readonly ColumnInfo[]): string {
  const where = columns
    .map(({ stage }) => ({ stage, count: slices.filter((slice) => columnOf(slice.stage) === stage).length }))
    .filter((at) => at.count > 0)
    .map((at) => `${at.count} ${stageInWords(at.stage)}`);
  const blocked = slices.filter((slice) => slice.blockerCount > 0).length;
  const parts = blocked > 0 ? [...where, `${blocked} blocked`] : where;
  return `${plural(slices.length, 'slice')}: ${parts.join(', ')}`;
}

function Lane({
  group,
  columns,
  isShown,
  filtered,
  folded,
  onFold,
}: {
  /** Every slice of the repo that is in a column shown, whatever the filter lets through. */
  group: RepoGroup;
  columns: readonly ColumnInfo[];
  isShown: (slice: ReleaseSlice) => boolean;
  filtered: boolean;
  folded: boolean;
  onFold: (folded: boolean) => void;
}) {
  const headingId = useId();
  const bodyId = useId();
  const name = repoName(group.repo);
  const zone = useDropZones();
  return (
    <section className="release-lane" aria-labelledby={headingId}>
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
              {name}
            </button>
          </h3>
          {/* Always of the whole lane: under a filter a repo must not read as nearly empty. */}
          <span className="release-lane-summary">{laneSummary(group.slices, columns)}</span>
          {filtered && (
            <span className="release-lane-summary release-lane-matching">
              {matchingText(group.slices.filter(isShown).length, group.slices.length, group.slices.length)}
            </span>
          )}
        </div>
      </div>
      <div id={bodyId} className="release-lane-cells" hidden={folded}>
        {!folded &&
          columns.map((column) => {
            const slices = group.slices.filter(
              (slice) => columnOf(slice.stage) === column.stage && isShown(slice),
            );
            return (
              <div key={column.stage} className="release-lane-cell" {...zone(column.stage)}>
                {slices.length > 0 && (
                  <Cards
                    slices={slices}
                    label={`${column.name}: ${name}`}
                    where={`${column.name}: ${name}`}
                    lane={group.repo}
                  />
                )}
              </div>
            );
          })}
      </div>
    </section>
  );
}

/** The board as rows: one lane per repo across the columns, so what would deploy from a repo reads left to right. */
function Lanes({
  columns,
  groups,
  defects,
  isShown,
  filtered,
  folds,
  onFold,
}: {
  columns: readonly ColumnInfo[];
  /** The lanes to draw, each with all it holds in the columns shown. */
  groups: readonly RepoGroup[];
  /** The Defects lane, which comes before every repo's: null when it is not drawn. */
  defects: { data: ReleaseResponse; isShown: (defect: ReleaseDefect) => boolean } | null;
  isShown: (slice: ReleaseSlice) => boolean;
  filtered: boolean;
  folds: Folds;
  onFold: (key: string, folded: boolean) => void;
}) {
  const { heads, height } = useHeadsHeight();
  const style = {
    '--release-columns': columns.length,
    ...(height === null ? {} : { '--heads-height': `${height}px` }),
  } as CSSProperties;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard
    <section className="release-scroll" aria-label="Release board" tabIndex={0}>
      <div className="release-lanes" style={style}>
        <div className="release-lane-heads" ref={heads}>
          {columns.map((column) => (
            <div key={column.stage} className="release-column-head">
              <h2>{column.name}</h2>
              <span className="board-count">{column.count}</span>
            </div>
          ))}
        </div>
        {defects && (
          <ReleaseDefectLane
            data={defects.data}
            isShown={defects.isShown}
            filtered={filtered}
            columns={columns}
            folded={isLaneFolded(folds, DEFECTS_LANE)}
            onFold={(folded) => onFold(DEFECTS_LANE, folded)}
          />
        )}
        {groups.length === 0
          ? !defects && (
              <p className="board-empty">{filtered ? 'Nothing matches the filter' : 'Nothing here'}</p>
            )
          : groups.map((group) => (
              <Lane
                key={laneKey(group.repo)}
                group={group}
                columns={columns}
                isShown={isShown}
                filtered={filtered}
                folded={isLaneFolded(folds, laneKey(group.repo))}
                onFold={(folded) => onFold(laneKey(group.repo), folded)}
              />
            ))}
      </div>
    </section>
  );
}

function matches(slice: ReleaseSlice, needle: string): boolean {
  return [slice.key, slice.title, slice.feature?.title ?? slice.featureKey ?? ''].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

function Release({ data: read }: { data: ReleaseResponse }) {
  const data = useLocalMoves(read);
  const [view, setView] = useState<View>(rememberedView);
  const narrow = useNarrow();
  const filterId = useId();
  useEffect(() => rememberView(view), [view]);

  const columns: ColumnInfo[] = COLUMN_STAGES.filter(
    (stage) => view.showReleased || stage !== 'released',
  ).map((stage) => {
    const listed = data.slices.filter((slice) => columnOf(slice.stage) === stage).length;
    // Those past the list's end were released all the same: the heading counts them, and says how many are here.
    const notListed = stage === 'released' ? data.released.notListed : 0;
    const slices =
      notListed > 0 ? `${listed} of ${plural(listed + notListed, 'slice')}` : plural(listed, 'slice');
    // Released defects are not shown, so that column never counts any.
    const defects = stage === 'released' ? null : defectsCountText(data, stage);
    return {
      stage,
      name: columnName(stage, data.released.withinDays),
      count: defects === null ? slices : `${defects}, ${slices}`,
    };
  });
  const onBoard = data.slices.filter((slice) => view.showReleased || columnOf(slice.stage) !== 'released');
  const needle = view.filter.trim().toLowerCase();
  const filtered = needle !== '';
  const shown = filtered ? onBoard.filter((slice) => matches(slice, needle)) : onBoard;
  const shownKeys = new Set(shown.map((slice) => slice.key));
  const isShown = (slice: ReleaseSlice) => shownKeys.has(slice.key);
  // Every defect in the answer is in a column that is always shown: hiding Released hides none.
  const defectShown = (defect: ReleaseDefect) => !filtered || defectMatches(defect, needle);
  const shownDefects = data.defects.filter(defectShown);
  // Lanes need the width: on a phone the columns stack, and repos are sub-headings inside each.
  const inLanes = view.groupByRepo && !narrow;
  // Each lane holds all of its repo that is on the board; one with nothing the filter lets through is left out.
  const allGroups = inLanes ? byRepo(onBoard) : [];
  const groups = allGroups.filter((group) => group.slices.some(isShown));
  const fold = (stage: ColumnStage, folded: boolean) =>
    setView((current) => ({
      ...current,
      collapsed: folded
        ? [...new Set([...current.collapsed, stage])]
        : current.collapsed.filter((held) => held !== stage),
    }));
  const foldLane = (key: string, folded: boolean) =>
    setView((current) => ({
      ...current,
      collapsedLanes: withFold(current.collapsedLanes, key, folded, [
        ...(defectsInAll(data) > 0 ? [DEFECTS_LANE] : []),
        ...allGroups.map((group) => laneKey(group.repo)),
      ]),
    }));
  const waiting = data.slices.filter((slice) => columnOf(slice.stage) !== 'released').length;

  return (
    // A closed slice is drawn in Released: this board has no column of its own for it.
    <MovesBoard board="release" data={read} columnOf={(stage) => (stage === 'closed' ? 'released' : stage)}>
      <p className="board-lede">{releaseLine(data)}</p>
      <ReleaseModuleNotes />
      <OpenReleaseDefectsColumn open={data.openDefects} />
      {data.comingNext.inTesting > 0 && (
        <p className="board-note">
          Coming next: {plural(data.comingNext.inTesting, 'slice')} in testing, on{' '}
          <Link to="/board">the Team board</Link>.
        </p>
      )}
      <Problems problems={data.problems} />
      {data.plans.notRead > 0 && (
        <p className="board-flagged">
          Plans were read for {plural(waiting - data.plans.notRead, 'slice')}, nearest to release first;{' '}
          {data.plans.notRead} more {data.plans.notRead === 1 ? 'was' : 'were'} not read.
        </p>
      )}
      {/* About the Released column: with that column hidden there is no list for it to be about. */}
      {view.showReleased && data.released.notListed > 0 && (
        <p className="board-flagged">
          Only the most recently updated released slices are listed; {data.released.notListed} more{' '}
          {data.released.notListed === 1 ? 'is' : 'are'} not.
        </p>
      )}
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
        {inLanes && (
          <span className="board-control">
            {/* "All", not a list of the lanes in view: every lane folds, those the filter left out too. */}
            <IconButton
              name="Collapse all"
              direction="collapse"
              onClick={() => setView({ ...view, collapsedLanes: ALL_FOLDED })}
            />
            <IconButton
              name="Expand all"
              direction="expand"
              onClick={() => setView({ ...view, collapsedLanes: NO_FOLDS })}
            />
          </span>
        )}
        {filtered && (
          <span className="board-control board-shown" role="status">
            Showing {shown.length} of {plural(onBoard.length, 'slice')}
            {data.defects.length > 0 &&
              ` · ${shownDefects.length} of ${plural(data.defects.length, 'defect')}`}
          </span>
        )}
        <span className="spacer" />
        <Menu label={view.showReleased ? 'View' : 'View (1 hidden)'}>
          <label>
            <input
              type="checkbox"
              checked={view.groupByRepo}
              onChange={(event) => setView({ ...view, groupByRepo: event.target.checked })}
            />
            Group by repo
          </label>
          <label>
            <input
              type="checkbox"
              checked={view.showReleased}
              onChange={(event) => setView({ ...view, showReleased: event.target.checked })}
            />
            Show released
          </label>
        </Menu>
      </div>
      <ScrollRegion label="Release columns">
        {inLanes ? (
          <Lanes
            columns={columns}
            groups={groups}
            // As a repo's lane: left out when the filter lets none of its defects through. With no
            // filter it is there whenever a defect is counted, listed or not: it then says how many are not.
            defects={
              shownDefects.length > 0 || (!filtered && defectsInAll(data) > 0)
                ? { data, isShown: defectShown }
                : null
            }
            isShown={isShown}
            filtered={filtered}
            folds={view.collapsedLanes}
            onFold={foldLane}
          />
        ) : (
          <UiBoard style={{ '--board-col-min': '17.5rem' } as CSSProperties}>
            {columns.map((column) => (
              <Column
                key={column.stage}
                column={column}
                shown={shown.filter((slice) => columnOf(slice.stage) === column.stage)}
                defects={shownDefects.filter((defect) => defect.stage === column.stage)}
                data={data}
                routing={data.teamsKnown}
                filtered={filtered}
                grouped={view.groupByRepo}
                foldable={narrow}
                folded={view.collapsed.includes(column.stage)}
                onFold={(folded) => fold(column.stage, folded)}
              />
            ))}
          </UiBoard>
        )}
      </ScrollRegion>
      <p className="board-note">
        <MovesNote /> A slice counts as released within {inDays(data.released.withinDays)} by when the tracker
        last recorded a change to it, which is not always the day it went out.
        {data.defects.length > 0 &&
          ' A defect is shown until it is released: the Released column holds slices only. Its key opens its ticket in the tracker.'}
      </p>
    </MovesBoard>
  );
}

/** What the page does and does not do: nothing, unless the person can move work and does. */
function MovesNote() {
  return useMover()
    ? 'A card opens the slice here, or its ticket in the tracker. A card you move is moved in Jira, as you, with your own account: moving a ticket to Released records that it went out, and releases nothing.'
    : 'Read-only: a card opens the slice here, or its ticket in the tracker, and nothing on this page releases anything or moves a ticket.';
}

export function ReleasePage() {
  const { query } = useTeam();
  const load = useCallback(() => api.getRelease(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Release');
  return (
    <section className="board-page">
      <h1>Release</h1>
      {state.status === 'loading' && <Loading>Loading the release board</Loading>}
      {state.status === 'failed' && <BoardLoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' && (
        <ReleaseMarksProvider teamQuery={query}>
          <Release data={state.data} />
        </ReleaseMarksProvider>
      )}
    </section>
  );
}
