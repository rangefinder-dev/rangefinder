import {
  type ReleasedNotDecided,
  ReleasedNotDecidedSchema,
  type TeamUndecided,
} from '@rangefinder-dev/core/model';
import { useEffect, useState } from 'react';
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
