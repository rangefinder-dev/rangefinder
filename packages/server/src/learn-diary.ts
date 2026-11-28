import { createHash } from 'node:crypto';
import type { Deps } from '@rangefinder-dev/compose';
import {
  type ExpectationLine,
  expectationLineSaid,
  type LearnDue,
  reviewDateSaid,
} from '@rangefinder-dev/core';
import { today } from './learn.js';
import { type ReleasedReading, readReleasedLearn } from './learn-undecided.js';

/*
 * The diary. "Put the decision in the diary": the slices due for review, and the review dates of
 * a team as a calendar file a person can add to their own calendar. Rangefinder sends nothing by
 * itself: the file is made when somebody asks for it, and holds no person and, unless asked, no
 * ticket key.
 */

type DiaryDeps = Pick<Deps, 'tracker' | 'clock' | 'config'>;

/** The slices whose review date is today or past and that have no Learn decision, oldest first. */
export async function dueForReview(
  deps: DiaryDeps,
  team: string | null,
  /** A reading made already for the same answer: nothing is then read again. */
  reading?: ReleasedReading,
): Promise<LearnDue> {
  const { read, notRead } = reading ?? (await readReleasedLearn(deps, team));
  const day = today(deps);
  const due = read
    .flatMap((one) => {
      if (one.unreadable || one.decided || one.reviewOn === null || one.lines.length === 0) return [];
      const review = reviewDateSaid(one.reviewOn, day);
      if (review.state === 'to-come') return [];
      return [
        {
          key: one.slice.key,
          title: one.slice.title.slice(0, 500),
          team: one.slice.owningTeam ?? null,
          reviewOn: one.reviewOn,
          days: review.days,
          lines: one.lines,
        },
      ];
    })
    .sort((a, b) => (a.reviewOn < b.reviewOn ? -1 : a.reviewOn > b.reviewOn ? 1 : a.key < b.key ? -1 : 1));
  return {
    team,
    generatedAt: deps.clock.now().toISOString(),
    due: due.slice(0, 30),
    more: Math.max(0, due.length - 30),
    notRead,
  };
}

export interface ReviewEvent {
  key: string;
  /** As the tracker gave it: untrusted. */
  title: string;
  reviewOn: string;
  lines: readonly ExpectationLine[];
}

/** The review dates still to be decided on: released slices, and those from in testing onward, with no decision. */
export async function reviewEvents(deps: DiaryDeps, team: string | null): Promise<ReviewEvent[]> {
  const { read } = await readReleasedLearn(deps, team, { nearRelease: true });
  return read
    .flatMap((one) =>
      one.unreadable || one.decided || one.reviewOn === null
        ? []
        : [{ key: one.slice.key, title: one.slice.title, reviewOn: one.reviewOn, lines: one.lines }],
    )
    .sort((a, b) => (a.reviewOn < b.reviewOn ? -1 : a.reviewOn > b.reviewOn ? 1 : a.key < b.key ? -1 : 1));
}

/** One plain line: nothing from a ticket can end a line, and so nothing can start a property of its own. */
const flat = (text: string, max: number): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim()
    .slice(0, max);
/** Text as a calendar file holds it: the backslash, the semicolon and the comma are escaped. */
const escaped = (text: string): string => text.replace(/[\\;,]/g, (c) => `\\${c}`);

/** A content line folded so that no line is longer than 75 octets; a character is never cut in two. */
function folded(line: string): string[] {
  const out: string[] = [];
  let held = '';
  let size = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char, 'utf8');
    // A continuation begins with a space, which counts toward its 75.
    if (size + bytes > 75) {
      out.push(held);
      held = ' ';
      size = 1;
    }
    held += char;
    size += bytes;
  }
  out.push(held);
  return out;
}

const compact = (day: string): string => day.replaceAll('-', '');
const nextDay = (day: string): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * The review dates as an iCalendar file: one all-day event for each slice. The title is in plain
 * words ("Learn review: " and the slice's title), with the ticket key only when asked for. No
 * person is in it: no organiser, no attendee, no address; and no alarm. What the slice was
 * expected to show is the event's description.
 */
export function reviewCalendar(
  events: readonly ReviewEvent[],
  options: { now: Date; keys: boolean },
): string {
  const stamp = `${options.now.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Rangefinder//Learn review dates//EN'];
  for (const event of events.slice(0, 200)) {
    // Stable for the slice and its date, and not the key itself.
    const uid = createHash('sha256').update(`${event.key}\u0001${event.reviewOn}`).digest('hex').slice(0, 32);
    const title = flat(event.title, 200) || 'a slice';
    const about = [
      'Look at what was expected, and decide: continue, change or stop.',
      ...event.lines.map((one) => `- ${flat(expectationLineSaid(one), 500)}`),
    ]
      .map(escaped)
      .join('\\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}@rangefinder`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(event.reviewOn)}`,
      `DTEND;VALUE=DATE:${compact(nextDay(event.reviewOn))}`,
      `SUMMARY:${escaped(`Learn review: ${options.keys ? `${flat(event.key, 100)} ` : ''}${title}`)}`,
      `DESCRIPTION:${about}`,
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.flatMap(folded).join('\r\n')}\r\n`;
}
