import { MAX_SHAPED_READ, type Replenishment } from '@rangefinder-dev/core/model';
import { useCallback, useId, useState } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { utcTime } from './BoardTopRow';
import { LoadError, Loading, useLoad, usePageTitle } from './load';
import { useTeam } from './team';

/**
 * The replenishment view, for the replenishment meeting: Committed in rank order beside Planning
 * with its limit and how many places are free. Read-only: nothing is moved from here.
 */

type Line = Replenishment['committed']['slices'][number];

function Slices({ slices, numbered }: { slices: readonly Line[]; numbered: boolean }) {
  return (
    <ul className="plain-list">
      {slices.map((slice) => (
        <li key={slice.key}>
          {numbered && slice.place !== null && `${slice.place}. `}
          <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link> {slice.title}
          {slice.feature && <span className="muted"> {slice.feature.title}</span>}
          {slice.kind && <span className="muted"> {slice.kind === 'spike' ? 'Spike' : 'Enabling work'}</span>}
        </li>
      ))}
    </ul>
  );
}

const more = (n: number): string => `${n} more ${n === 1 ? 'is' : 'are'} not listed.`;

function View({ view }: { view: Replenishment }) {
  const committedId = useId();
  const readyId = useId();
  const { committed, ready } = view;
  const noun = ready.countBy === 'task' ? 'tasks' : 'slices';
  return (
    <>
      {view.words && <p className="board-lede">{view.words}</p>}
      {view.notes.map((note) => (
        <p key={note} className="board-note">
          {note}
        </p>
      ))}
      {view.shapedAhead?.teams.map((one) => (
        <p key={one.team ?? ''} className="board-note">
          {one.team ?? 'Slices with no team'}: {one.count} slices are shaped and not started, more than the{' '}
          {view.shapedAhead?.limit} the book suggests. Shaping further ahead is waste.
        </p>
      ))}
      <div className="replenishment">
        <section aria-labelledby={committedId}>
          <h2 id={committedId}>Committed, in {committed.ranked ? 'rank' : 'key'} order</h2>
          {committed.slices.length === 0 ? (
            <p className="muted">Nothing is in Committed.</p>
          ) : (
            <Slices slices={committed.slices} numbered={committed.ranked} />
          )}
          {committed.notListed > 0 && <p className="muted">{more(committed.notListed)}</p>}
        </section>
        <section aria-labelledby={readyId}>
          <h2 id={readyId}>Planning</h2>
          <p>
            {ready.limit === null
              ? `${ready.count} ${noun}. No limit is set.`
              : `${ready.count} of ${ready.limit} ${noun}${ready.limitSuggested ? ', the suggested limit' : ''}. ${ready.free} ${ready.free === 1 ? 'place' : 'places'} free.`}
          </p>
          {ready.slices.length > 0 && <Slices slices={ready.slices} numbered={false} />}
          {ready.notListed > 0 && <p className="muted">{more(ready.notListed)}</p>}
        </section>
      </div>
      <p className="muted">
        {view.shapedRead
          ? `The slices before Planning were looked at too: shaped and not started counts those that meet every ready condition.${
              view.shapedNotLookedAt > 0
                ? ` ${view.shapedNotLookedAt} ${view.shapedNotLookedAt === 1 ? 'slice' : 'slices'} before Planning ${view.shapedNotLookedAt === 1 ? 'was' : 'were'} not looked at: at most ${MAX_SHAPED_READ} are read, nearest to Planning first, and a reading that fails stops there.`
                : ''
            }`
          : 'Shaped and not started counts the slices in Planning only.'}
      </p>
      <p className="muted">Read {utcTime(view.asOf)}. Nothing is moved from here.</p>
    </>
  );
}

export function ReplenishmentPage() {
  usePageTitle('Replenishment');
  const { query } = useTeam();
  // Off until ticked, and not remembered: looking at the slices before Planning reads their
  // specifications, so it is done only when a person asks for it.
  const [shaped, setShaped] = useState(false);
  const boxId = useId();
  const load = useCallback(() => api.getReplenishment(query, shaped), [query, shaped]);
  const { state, retry } = useLoad(load);
  return (
    <section>
      <h1>Replenishment</h1>
      <p className="muted">
        For the replenishment meeting: what to pull into Planning next, and how many. The same order as the{' '}
        <Link to="/upstream">Upstream board</Link>.
      </p>
      <p className="board-control">
        <input
          id={boxId}
          type="checkbox"
          checked={shaped}
          onChange={(event) => setShaped(event.target.checked)}
        />{' '}
        <label htmlFor={boxId}>
          Also look at the slices before Planning for being shaped and not started (reads their
          specifications)
        </label>
      </p>
      {state.status === 'loading' && <Loading>Loading the replenishment view</Loading>}
      {state.status === 'failed' && <LoadError error={state.error} onRetry={retry} />}
      {state.status === 'loaded' && <View view={state.data} />}
    </section>
  );
}
