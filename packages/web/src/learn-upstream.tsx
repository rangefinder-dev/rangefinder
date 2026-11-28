import {
  expectationLineSaid,
  type LearnDue,
  LearnDueSchema,
  type ReleasedNotDecided,
  ReleasedNotDecidedSchema,
  type TeamUndecided,
} from '@rangefinder-dev/core/model';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { learnRequest } from './learn-api';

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

/** Released and not decided for the team shown. Null until it is in, where it cannot be read, and with the module off. */
export function useReleasedNotDecided(on: boolean, teamQuery: string): ReleasedNotDecided | null {
  const [held, setHeld] = useState<{ query: string; value: ReleasedNotDecided } | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    learnRequest(`/api/learn/undecided${teamQuery}`, ReleasedNotDecidedSchema).then(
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

/** What is due for review for the team shown. Null until it is in, where it cannot be read, and with the module off. */
export function useDueForReview(on: boolean, teamQuery: string): LearnDue | null {
  const [held, setHeld] = useState<{ query: string; value: LearnDue } | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    learnRequest(`/api/learn/due${teamQuery}`, LearnDueSchema).then(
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
export function DueForReview({ due, teamQuery }: { due: LearnDue; teamQuery: string }) {
  return (
    <section aria-label="Due for review" className="upstream-due">
      <h2>Due for review</h2>
      {due.due.length === 0 ? (
        <p className="muted">Nothing is due for review.</p>
      ) : (
        <ul className="plain-list">
          {due.due.map((slice) => (
            <li key={slice.key}>
              <Link to={`/slices/${encodeURIComponent(slice.key)}`}>{slice.key}</Link> {slice.title}: the
              review date, {slice.reviewOn},{' '}
              {slice.days === 0 ? 'is today' : `passed ${slice.days} day${slice.days === 1 ? '' : 's'} ago`}.
              Expected: {slice.lines.map((one) => expectationLineSaid(one)).join(' ')}
            </li>
          ))}
        </ul>
      )}
      {due.more > 0 && <p className="muted">And {due.more} more.</p>}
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
