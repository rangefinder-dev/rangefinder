import type { ReleasePlan, ReleaseResponse, ReleaseSlice } from '@rangefinder-dev/core/model';
import { useCallback, useId } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { BoardLoadError, blockedText, plural } from './board-shared';
import { Loading, Problems, useLoad, usePageTitle } from './load';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';
import { useTeam } from './team';

const SECTIONS: ReadonlyArray<{ stage: ReleaseSlice['stage']; name: string }> = [
  { stage: 'in-release-testing', name: 'In release testing' },
  { stage: 'ready-for-release', name: 'Ready for release' },
  { stage: 'in-testing', name: 'In testing' },
  { stage: 'handover', name: 'Handed over, waiting for testing' },
];

/** The line the page opens with: what could go out, how widely it reaches, and what is in its way. */
export function releaseLine(slices: readonly ReleaseSlice[]): string {
  // What is already being tested for release is said after what could go next, and only when there is some.
  const testing = slices.filter((slice) => slice.stage === 'in-release-testing').length;
  const inTesting = testing === 0 ? '' : ` ${plural(testing, 'slice')} in release testing.`;
  const ready = slices.filter((slice) => slice.stage === 'ready-for-release');
  if (ready.length === 0) return `No slice is ready for release.${inTesting}`;
  const repos = new Set(ready.flatMap((slice) => slice.repos.flatMap(({ repo }) => (repo ? [repo] : []))));
  const blocked = ready.filter((slice) => slice.blockerCount > 0).length;
  const across = repos.size === 0 ? '' : ` across ${plural(repos.size, 'repo')}`;
  const inTheWay =
    blocked === 0 ? 'none is blocked' : blocked === 1 ? '1 is blocked' : `${blocked} are blocked`;
  return `${plural(ready.length, 'slice')} ready for release${across}; ${inTheWay}.${inTesting}`;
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

function Slice({ slice }: { slice: ReleaseSlice }) {
  const blocked = blockedText(slice.blockers, slice.blockerCount, slice.key);
  return (
    <li className="release-slice">
      <div className="release-slice-top">
        <Link className="board-key" to={`/slices/${encodeURIComponent(slice.key)}`}>
          {slice.key}
        </Link>
        <span className="release-slice-title">{slice.title}</span>
        <span className="board-feature">{slice.feature?.title ?? slice.featureKey ?? 'No feature'}</span>
        {slice.url !== null && (
          <span className="release-out">
            <TrackerLink url={slice.url} name={`Open ${slice.key}`}>
              open in tracker
            </TrackerLink>
          </span>
        )}
      </div>
      {blocked && <div className="board-flagged">{blocked}</div>}
      {slice.plan && <PlanLine plan={slice.plan} />}
      {slice.repos.length === 0 ? (
        <p className="board-empty">No tasks recorded.</p>
      ) : (
        <div className="release-repos">
          {slice.repos.map(({ repo, tasks }) => (
            <div key={repo ?? ''} className="release-repo">
              <div className="release-repo-name">{repo ?? 'No repo'}</div>
              <ul className="release-tasks" aria-label={repo ? `Tasks in ${repo}` : 'Tasks with no repo'}>
                {tasks.map((task) => (
                  <li key={task.key}>
                    <span className="board-key">
                      <TrackerLink url={task.url} name={task.key}>
                        {task.key}
                      </TrackerLink>
                    </span>
                    <span className="release-task-title">{task.title}</span>
                    <span className="board-stage">{stageLabel(task.stage)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

function Section({ name, slices }: { name: string; slices: ReleaseSlice[] }) {
  const headingId = useId();
  return (
    <section className="release-section" aria-labelledby={headingId}>
      <h2 id={headingId}>
        {name} · {plural(slices.length, 'slice')}
      </h2>
      {slices.length === 0 ? (
        <p className="board-empty">Nothing here.</p>
      ) : (
        <ul className="release-slices">
          {slices.map((slice) => (
            <Slice key={slice.key} slice={slice} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Release({ data }: { data: ReleaseResponse }) {
  const read = data.slices.length - data.plans.notRead;
  return (
    <>
      <p className="board-lede">{releaseLine(data.slices)}</p>
      <Problems problems={data.problems} />
      {data.plans.notRead > 0 && (
        <p className="board-flagged">
          Plans were read for {plural(read, 'slice')}, nearest to release first; {data.plans.notRead} more{' '}
          {data.plans.notRead === 1 ? 'was' : 'were'} not read.
        </p>
      )}
      {SECTIONS.map(({ stage, name }) => (
        <Section key={stage} name={name} slices={data.slices.filter((slice) => slice.stage === stage)} />
      ))}
      <p className="board-note">Read-only: nothing on this page releases anything or moves a ticket.</p>
    </>
  );
}

export function ReleasePage() {
  const { query } = useTeam();
  const load = useCallback(() => api.getRelease(query), [query]);
  const { state, retry } = useLoad(load);
  usePageTitle('Release');
  return (
    <section className="board-page">
      <h1>Release</h1>
      {state.status === 'loading' && <Loading>Loading the release view</Loading>}
      {state.status === 'failed' && <BoardLoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' && <Release data={state.data} />}
    </section>
  );
}
