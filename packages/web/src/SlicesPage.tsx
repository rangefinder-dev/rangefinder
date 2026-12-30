import { isNotStarted, type SliceSummary, STAGES, type Stage } from '@rangefinder-dev/core/model';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { api } from './api';
import { MyReviewsDue } from './learn-upstream';
import { LoadError, Loading, Problems, StagePill, TableRegion, useLoad, usePageTitle } from './load';
import { NewFeature } from './NewFeature';
import { NO_OWNING_TEAM } from './no-owning-team';
import { stageLabel } from './stage-label';
import { useTeam } from './team';
import { PageHeader } from './ui/PageHeader';

const STORAGE_KEY = 'rangefinder.slices-view';
const DEFAULT_STALE_DAYS = 30;
const MAX_STALE_DAYS = 365;
const MAX_FILTER = 200;
const MAX_COLLAPSED = 500;
const DAY_MS = 86_400_000;
/**
 * Work nobody has started: every stage before specifying, and the stages from specifying to
 * planning (or Ready, where a tracker still says it), where a team has the slice but has not begun to build it. Only this can be stale: a
 * slice in build or later is in someone's hands.
 */
const notStarted = (stage: Stage): boolean =>
  isNotStarted(stage) ||
  stage === 'shaping' ||
  stage === 'specifying' ||
  stage === 'planning' ||
  stage === 'ready';

/**
 * How one person looks at the list. Each setting falls back on its own, so one bad value (an older
 * version's, or a hand edit) does not throw the rest away.
 */
const ViewSchema = z.object({
  groupBy: z.enum(['feature', 'stage', 'none']).catch('feature'),
  hideStale: z.boolean().catch(false),
  staleDays: z.number().int().min(1).max(MAX_STALE_DAYS).catch(DEFAULT_STALE_DAYS),
  filter: z.string().max(MAX_FILTER).catch(''),
  /** The groups that are closed, as `feature:<key>` or `stage:<stage>`, so each grouping keeps its own. */
  collapsed: z.array(z.string().max(100)).max(MAX_COLLAPSED).catch([]),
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

const compareKeys = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });
const byStageThenKey = (a: SliceSummary, b: SliceSummary): number =>
  STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || compareKeys(a.key, b.key);
const counted = (count: number): string => (count === 1 ? '1 slice' : `${count} slices`);

/** Not started, and untouched for longer than `days`. A slice whose update time is unknown is never called stale. */
function isStale(slice: SliceSummary, days: number, now: number): boolean {
  if (!notStarted(slice.stage) || slice.updatedAt === null) return false;
  const at = Date.parse(slice.updatedAt);
  return !Number.isNaN(at) && now - at > days * DAY_MS;
}

function matches(slice: SliceSummary, needle: string): boolean {
  return [slice.key, slice.title, slice.feature?.title ?? ''].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

interface Group {
  /** What is remembered when the group is collapsed. */
  id: string;
  name: string;
  slices: SliceSummary[];
}

function groupSlices(slices: SliceSummary[], groupBy: 'feature' | 'stage'): Group[] {
  if (groupBy === 'stage') {
    return STAGES.flatMap((stage) => {
      const inStage = slices.filter((slice) => slice.stage === stage).sort(byStageThenKey);
      return inStage.length === 0 ? [] : [{ id: `stage:${stage}`, name: stageLabel(stage), slices: inStage }];
    });
  }
  const byFeature = new Map<string, Group>();
  const none: Group = { id: 'feature:', name: 'No feature', slices: [] };
  for (const slice of slices) {
    const key = slice.feature?.key ?? slice.featureKey;
    if (key === null) {
      none.slices.push(slice);
      continue;
    }
    const group = byFeature.get(key) ?? {
      id: `feature:${key}`,
      // A feature that could not be read is still a group: its key is all there is to call it.
      name: slice.feature ? `${slice.feature.title} (${key})` : key,
      slices: [],
    };
    group.slices.push(slice);
    byFeature.set(key, group);
  }
  const groups = [...byFeature.entries()].sort(([a], [b]) => compareKeys(a, b)).map(([, group]) => group);
  if (none.slices.length > 0) groups.push(none);
  for (const group of groups) group.slices.sort(byStageThenKey);
  return groups;
}

function progressText({ total, teamDone }: SliceSummary['progress']): string {
  return total === 0 ? 'No tasks yet' : `${teamDone} of ${total} tasks done`;
}

function SlicesTable({
  slices,
  label = 'Slices',
  without,
}: {
  slices: SliceSummary[];
  label?: string;
  /** The column the grouping already says, once, in the group's name. */
  without?: 'feature' | 'stage';
}) {
  return (
    <TableRegion label={label}>
      {/* Fixed column widths, so the same column starts at the same place in every group's table. */}
      <table className="slices-table">
        <thead>
          <tr>
            <th scope="col" className="col-key">
              Slice
            </th>
            <th scope="col">Title</th>
            {without !== 'feature' && (
              <th scope="col" className="col-feature">
                Feature
              </th>
            )}
            {without !== 'stage' && (
              <th scope="col" className="col-stage">
                Stage
              </th>
            )}
            <th scope="col" className="col-progress">
              Progress
            </th>
          </tr>
        </thead>
        <tbody>
          {slices.map((slice) => (
            <tr key={slice.key}>
              <td className="key">
                <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link>
              </td>
              <td>{slice.title}</td>
              {without !== 'feature' && (
                <td>{slice.feature ? slice.feature.title : <span className="muted">None</span>}</td>
              )}
              {without !== 'stage' && (
                <td>
                  <StagePill stage={slice.stage} />
                </td>
              )}
              <td className="nowrap">{progressText(slice.progress)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableRegion>
  );
}

/** The list with its controls: what to group by, what to leave out, and which groups are open. */
function SlicesView({ slices }: { slices: SliceSummary[] }) {
  const [view, setView] = useState<View>(rememberedView);
  // What is in the days box while it is being typed in, which need not be a number in range.
  const [daysText, setDaysText] = useState(() => String(view.staleDays));
  const id = useId();
  useEffect(() => rememberView(view), [view]);
  const change = (changes: Partial<View>) => setView((current) => ({ ...current, ...changes }));

  const { shown: everyShown, staleHidden } = useMemo(() => {
    const needle = view.filter.trim().toLowerCase();
    const matching = needle === '' ? slices : slices.filter((slice) => matches(slice, needle));
    if (!view.hideStale) return { shown: matching, staleHidden: 0 };
    const now = Date.now();
    const fresh = matching.filter((slice) => !isStale(slice, view.staleDays, now));
    return { shown: fresh, staleHidden: matching.length - fresh.length };
  }, [slices, view.filter, view.hideStale, view.staleDays]);

  // Slices no team owns are not hidden and not mixed in: they are a marked group of their own.
  const shown = useMemo(() => everyShown.filter((slice) => slice.owningTeam !== null), [everyShown]);
  const unowned = useMemo(() => everyShown.filter((slice) => slice.owningTeam === null), [everyShown]);
  const groups = useMemo(
    () => (view.groupBy === 'none' ? [] : groupSlices(shown, view.groupBy)),
    [shown, view.groupBy],
  );
  const collapsed = new Set(view.collapsed);
  const setCollapsed = (ids: string[], closed: boolean) =>
    setView((current) => {
      const rest = current.collapsed.filter((other) => !ids.includes(other));
      // The newest are kept if the list is ever full: they are the ones on the screen.
      return { ...current, collapsed: (closed ? [...rest, ...ids] : rest).slice(-MAX_COLLAPSED) };
    });
  const { groupBy } = view;
  const filtering = view.filter.trim() !== '' || view.hideStale;

  return (
    <>
      <div className="list-controls">
        <span className="control">
          <label htmlFor={`${id}-group`}>Group by</label>
          <select
            id={`${id}-group`}
            value={view.groupBy}
            onChange={(event) => change({ groupBy: ViewSchema.shape.groupBy.parse(event.target.value) })}
          >
            <option value="feature">Feature</option>
            <option value="stage">Stage</option>
            <option value="none">None</option>
          </select>
        </span>
        <span className="control">
          <input
            id={`${id}-stale`}
            type="checkbox"
            checked={view.hideStale}
            onChange={(event) => change({ hideStale: event.target.checked })}
          />
          <label htmlFor={`${id}-stale`}>Hide stale</label>
          <span aria-hidden="true">: not updated in</span>
          <input
            type="number"
            aria-label="not updated in this many days"
            min={1}
            max={MAX_STALE_DAYS}
            step={1}
            value={daysText}
            onChange={(event) => {
              setDaysText(event.target.value);
              // Only a whole number in range is taken up; until then the last good one applies.
              const days = Number(event.target.value);
              if (/^\d{1,3}$/.test(event.target.value) && days >= 1 && days <= MAX_STALE_DAYS) {
                change({ staleDays: days });
              }
            }}
            onBlur={() => setDaysText(String(view.staleDays))}
          />
          <span aria-hidden="true">days</span>
        </span>
        <span className="control">
          <label htmlFor={`${id}-filter`}>Filter</label>
          <input
            id={`${id}-filter`}
            type="search"
            maxLength={MAX_FILTER}
            value={view.filter}
            onChange={(event) => change({ filter: event.target.value.slice(0, MAX_FILTER) })}
          />
        </span>
        {groups.length > 0 && (
          <span className="control">
            <button
              type="button"
              className="button"
              onClick={() =>
                setCollapsed(
                  groups.map((group) => group.id),
                  false,
                )
              }
            >
              Expand all
            </button>
            <button
              type="button"
              className="button"
              onClick={() =>
                setCollapsed(
                  groups.map((group) => group.id),
                  true,
                )
              }
            >
              Collapse all
            </button>
          </span>
        )}
      </div>
      {staleHidden > 0 && (
        <p className="list-hidden">
          <span role="status">
            {staleHidden === 1 ? '1 stale slice hidden' : `${staleHidden} stale slices hidden`}
          </span>{' '}
          <button type="button" className="button" onClick={() => change({ hideStale: false })}>
            Show them
          </button>
        </p>
      )}
      {everyShown.length === 0 && (
        <div className="notice">
          <p>No slices match</p>
          {filtering && (
            <button type="button" className="button" onClick={() => change({ filter: '', hideStale: false })}>
              Clear filters
            </button>
          )}
        </div>
      )}
      {shown.length > 0 && view.groupBy === 'none' && <SlicesTable slices={shown} />}
      {groupBy !== 'none' &&
        groups.map((group) => (
          <details
            key={group.id}
            className="group"
            open={!collapsed.has(group.id)}
            // The browser opens and closes it (mouse, Enter or Space); we only note which way it went.
            onToggle={(event) => {
              const closed = !event.currentTarget.open;
              if (closed !== collapsed.has(group.id)) setCollapsed([group.id], closed);
            }}
          >
            <summary>
              {group.name} · {counted(group.slices.length)}
            </summary>
            <SlicesTable slices={group.slices} label={`Slices: ${group.name}`} without={groupBy} />
          </details>
        ))}
      {unowned.length > 0 && (
        <section className="slices-unowned" aria-label="Slices with no owning team">
          <h2 className="slices-unowned-heading">
            {NO_OWNING_TEAM} · {counted(unowned.length)}
          </h2>
          <SlicesTable slices={unowned} label="Slices: no owning team" />
        </section>
      )}
    </>
  );
}

export function SlicesPage() {
  const { query } = useTeam();
  const load = useCallback(() => api.listSlices(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Slices in flight');

  return (
    <section className="page">
      <PageHeader title="Slices in flight" />
      <NewFeature />
      <MyReviewsDue />
      {state.status === 'loading' && <Loading>Loading slices</Loading>}
      {state.status === 'failed' && <LoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' && <Problems problems={state.data.problems} />}
      {state.status === 'loaded' &&
        (state.data.slices.length === 0 ? (
          <p className="notice">No slices in flight</p>
        ) : (
          <SlicesView slices={state.data.slices} />
        ))}
    </section>
  );
}
