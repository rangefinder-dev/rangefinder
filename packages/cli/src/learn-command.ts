import { ConfigError, type Deps } from '@rangefinder-dev/compose';
import { expectationLineSaid, type LearnDue } from '@rangefinder-dev/core';
import { dueForReview } from '@rangefinder-dev/server';
import type { Lines } from './plan-commands.js';

/**
 * `rangefinder learn due`: the slices released whose review date is today or past and that have
 * no Learn decision, oldest first, with what each was expected to show. The terminal's version of
 * the diary on the Upstream page. Reads only: it sends nothing, names no person and changes nothing.
 */
export async function learnDueCommand(
  deps: Pick<Deps, 'tracker' | 'clock' | 'config'>,
  options: { team: string | null; json: boolean },
): Promise<Lines> {
  if (deps.config.modules.release !== true) {
    throw new ConfigError(
      'Learn is part of proof and release, which is switched off here: set modules.release to true in the config (docs/learn.md).',
    );
  }
  const due = await dueForReview(deps, options.team);
  if (options.json) return { out: [JSON.stringify(due, null, 2)], err: [] };
  return { out: dueLines(due), err: [] };
}

const slices = (n: number): string => `${n} slice${n === 1 ? '' : 's'}`;

/** The diary as plain lines. Text from the tracker is printed as text, one line each. */
export function dueLines(due: LearnDue): string[] {
  const flat = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  const out: string[] = ['Due for a Learn review', ''];
  if (due.due.length === 0) {
    out.push(
      due.unreadable + due.notRead > 0
        ? 'Nothing that could be read is due for review.'
        : 'Nothing is due for review.',
    );
  }
  for (const one of due.due) {
    const when = one.days === 0 ? 'is today' : `passed ${one.days} day${one.days === 1 ? '' : 's'} ago`;
    out.push(
      `- ${flat(one.key)} ${flat(one.title)}: the review date, ${one.reviewOn}, ${when}.`,
      `  Expected: ${flat(one.lines.map((line) => expectationLineSaid(line)).join(' '))}`,
    );
  }
  if (due.more > 0) out.push(`And ${due.more} more.`);
  if (due.unreadable > 0) {
    out.push(
      `The Learn notes of ${slices(due.unreadable)} could not be read, so whether ${due.unreadable === 1 ? 'it is' : 'they are'} due is not known.`,
    );
  }
  if (due.notRead > 0)
    out.push(`${slices(due.notRead)} released ${due.notRead === 1 ? 'was' : 'were'} not looked at.`);
  out.push('', 'Rangefinder sends nothing by itself: this is a list to look at.');
  return out;
}
