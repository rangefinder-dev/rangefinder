import {
  expectationLineSaid,
  type LearnDue,
  LearnDueSchema,
  type LearnReleased,
  LearnReleasedSchema,
  type TeamUndecided,
} from '@rangefinder-dev/core/model';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { learnRequest } from './learn-api';
import { useModules } from './modules';

/*
 * What the Upstream board says of Learn, read beside the board and never as part of it: how much
 * is released and not yet decided. Failing, it says nothing and the board stands.
 */

const slices = (n: number): string => `${n} slice${n === 1 ? '' : 's'}`;

/** Released and not decided, in one line, counted over every team given. */
export function undecidedWords(teams: readonly TeamUndecided[]): string {
  const sum = (field: 'notReached' | 'passed' | 'noDate') => teams.reduce((all, one) => all + one[field], 0);
  const [passed, notReached, noDate] = [sum('passed'), sum('notReached'), sum('noDate')];
  const total = passed + notReached + noDate;
  if (total === 0) return 'Released and not decided: none.';
  return `Released and not decided: ${slices(total)}. ${passed} at or past the review date, ${notReached} not yet at it, ${noDate} with no review date.`;
}

/**
 * What the Upstream page shows of Learn for the team shown, in ONE call: the server reads the
 * released slices once for both parts. Null until it is in, where it cannot be read, and with
 * the module off.
 */
export function useLearnReleased(on: boolean, teamQuery: string): LearnReleased | null {
  const [held, setHeld] = useState<{ query: string; value: LearnReleased } | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    learnRequest(`/api/learn/released${teamQuery}`, LearnReleasedSchema).then(
      (value) => {
        if (live) setHeld({ query: teamQuery, value });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [on, teamQuery]);
  return on && held?.query === teamQuery ? held.value : null;
}

/**
 * The diary: the slices whose review date is today or past and that have no decision, oldest
 * first, with what each was expected to show; and the review dates as a calendar file. Text from
 * the tracker and from notes is shown as text.
 */
export function DueForReview({
  due,
  teamQuery,
  mine,
}: {
  due: LearnDue;
  teamQuery: string;
  /** The keys of the slices whose expectation this person wrote: marked, for them alone. */
  mine?: ReadonlySet<string> | undefined;
}) {
  return (
    <section aria-label="Due for review" className="upstream-due">
      <h2>Due for review</h2>
      {due.due.length === 0 ? (
        <p className="muted">
          {due.unreadable + due.notRead > 0
            ? 'Nothing that could be read is due for review.'
            : 'Nothing is due for review.'}
        </p>
      ) : (
        <ul className="plain-list">
          {due.due.map((slice) => (
            <li key={slice.key}>
              <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link> {slice.title}: the
              review date, {slice.reviewOn},{' '}
              {slice.days === 0 ? 'is today' : `passed ${slice.days} day${slice.days === 1 ? '' : 's'} ago`}.
              Expected: {slice.lines.map((one) => expectationLineSaid(one)).join(' ')}
              {mine?.has(slice.key) && <> You wrote this expectation.</>}
            </li>
          ))}
        </ul>
      )}
      {due.more > 0 && <p className="muted">And {due.more} more.</p>}
      {due.unreadable > 0 && (
        <p className="muted">
          The Learn notes of {due.unreadable} released {due.unreadable === 1 ? 'slice' : 'slices'} could not
          be read, so whether {due.unreadable === 1 ? 'it is' : 'they are'} due is not known.
        </p>
      )}
      {due.notRead > 0 && (
        <p className="muted">
          {due.notRead} more released {due.notRead === 1 ? 'slice was' : 'slices were'} not looked at.
        </p>
      )}
      <p>
        <a href={`/api/learn/reviews.ics${teamQuery}`} download="review-dates.ics">
          Review dates as a calendar file (.ics)
        </a>
      </p>
      <p className="muted">
        Rangefinder sends nothing by itself. The file has one all-day event for each slice, with no ticket
        keys and no people.
      </p>
    </section>
  );
}

/**
 * The reviews due that this person wrote the expectation for: their own reminders, read from the
 * server, which matches on the name the expectation was written under. Null until it is in, where
 * it cannot be read, and with the module off. Nothing is sent to anybody: this is a page.
 */
export function useMyDueReviews(on: boolean): LearnDue | null {
  const [held, setHeld] = useState<LearnDue | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    learnRequest('/api/learn/mine', LearnDueSchema).then(
      (value) => {
        if (live) setHeld(value);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [on]);
  return on ? held : null;
}

/**
 * On the home page: the reviews that are due, or past due, for expectations the person wrote. Says
 * nothing when none is due, so a person with nothing to look at sees nothing. It advises: it
 * decides nothing, and a review is held and decided on the slice's page.
 */
export function MyReviewsDue() {
  const due = useMyDueReviews(useModules()?.release === true);
  if (due === null || due.due.length === 0) return null;
  return (
    <section aria-label="Reviews due" className="notice">
      <h2>Reviews due</h2>
      <p>
        You wrote the expectation for {due.due.length + due.more === 1 ? 'this slice' : 'these slices'}, and
        the review date has come. Look at what happened, and decide: continue, change or stop.
      </p>
      <ul className="plain-list">
        {due.due.map((slice) => (
          <li key={slice.key}>
            <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link> {slice.title}: the review
            date, {slice.reviewOn},{' '}
            {slice.days === 0 ? 'is today' : `passed ${slice.days} day${slice.days === 1 ? '' : 's'} ago`}.
          </li>
        ))}
      </ul>
      {due.more > 0 && <p className="muted">And {due.more} more.</p>}
      <p className="muted">Rangefinder sends nothing by itself: this is only shown here.</p>
    </section>
  );
}
