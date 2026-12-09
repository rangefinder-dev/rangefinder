import { MAX_SHAPED_READ, type Replenishment } from '@rangefinder-dev/core/model';
import { useCallback, useId, useState } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { utcTime } from './BoardTopRow';
import { LoadError, Loading, useLoad, usePageTitle } from './load';
import { useTeam } from './team';

/**
 * The replenishment view, for the replenishment meeting: Committed in rank order beside the team's
 * slice slots. Read-only: nothing is moved from here.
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
          {slice.claimable && <span className="muted"> The first this team could claim</span>}
          {slice.shaping && <span className="muted"> {shapingWords(slice)}</span>}
        </li>
      ))}
    </ul>
  );
}

function shapingWords(slice: Line): string {
  if (slice.shaping === 'ready') return 'Meets the ready conditions';
  if (slice.shaping === 'no-specification') return 'No specification yet';
  return slice.notReadyWhy ? `Not ready: ${slice.notReadyWhy}` : 'Not ready';
}

const more = (n: number): string => `${n} more ${n === 1 ? 'is' : 'are'} not listed.`;

function View({ view }: { view: Replenishment }) {
  const committedId = useId();
  const slotsId = useId();
  const { committed, slots } = view;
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
          {committed.claimedByOthers > 0 && (
            <p className="muted">
              {committed.claimedByOthers} committed{' '}
              {committed.claimedByOthers === 1 ? 'slice has' : 'slices have'} been claimed by other teams and{' '}
              {committed.claimedByOthers === 1 ? 'is' : 'are'} not listed.
            </p>
          )}
        </section>
        <section aria-labelledby={slotsId}>
          <h2 id={slotsId}>Slice slots</h2>
          <p>
            {slots.limit === null
              ? `${slots.used} slices. No limit is set.`
              : `${slots.used} of ${slots.limit} slices between Specifying and In testing${slots.limitSuggested ? ', the suggested limit' : ''}. ${slots.free} ${slots.free === 1 ? 'slot' : 'slots'} free.`}
          </p>
          <p className="muted">A slice that is proved gives its slot back.</p>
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
        For the replenishment meeting: what to claim from Committed next, and how many slots are free. The
        same order as the <Link to="/upstream">Upstream board</Link>.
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
