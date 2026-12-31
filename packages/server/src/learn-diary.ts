import { createHash } from 'node:crypto';
import type { Deps } from '@rangefinder-dev/compose';
import {
  type ExpectationLine,
  expectationLineSaid,
  isReviewDay,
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
  /** Only the reviews whose expectation was written under this name: a person's own reminders. */
  options: { writtenBy?: string } = {},
): Promise<LearnDue> {
  const { read, notRead } = reading ?? (await readReleasedLearn(deps, team));
  const day = today(deps);
  const due = read
    .flatMap((one) => {
      if (one.unreadable || one.decided || one.reviewOn === null || one.lines.length === 0) return [];
      if (options.writtenBy !== undefined && one.writtenBy !== options.writtenBy) return [];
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
    unreadable: read.filter((one) => one.unreadable).length,
  };
}

export interface ReviewEvent {
  key: string;
  /** As the tracker gave it: untrusted. */
  title: string;
  /** As the note holds it. One that is not a day from 2000 to 2100 is never put in a file. */
  reviewOn: string;
  /** When the expectation was last written: what lets a calendar take a changed date. */
  writtenAt: string;
  lines: readonly ExpectationLine[];
}

/** What a calendar file could not hold, so that it can say it may be incomplete. */
export interface LeftOut {
  /** Slices whose notes could not be read. */
  unreadable?: number;
  /** Slices not looked at: more than are read for one answer. */
  notRead?: number;
}

/** The review dates still to be decided on: released slices, and those from in testing onward, with no decision. */
export async function reviewEvents(
  deps: DiaryDeps,
  team: string | null,
): Promise<{ events: ReviewEvent[]; leftOut: LeftOut }> {
  const { read, notRead } = await readReleasedLearn(deps, team, { nearRelease: true });
  const events = read
    .flatMap((one) =>
      one.unreadable || one.decided || one.reviewOn === null
        ? []
        : [
            {
              key: one.slice.key,
              title: one.slice.title,
              reviewOn: one.reviewOn,
              writtenAt: one.writtenAt ?? deps.clock.now().toISOString(),
              lines: one.lines,
            },
          ],
    )
    .sort((a, b) => (a.reviewOn < b.reviewOn ? -1 : a.reviewOn > b.reviewOn ? 1 : a.key < b.key ? -1 : 1));
  return { events, leftOut: { unreadable: read.filter((one) => one.unreadable).length, notRead } };
}

/**
 * What says which tracker a key is of, for an event's identity: the same key in another tracker
 * is another slice. Never an address with a credential in it: the site and the project only.
 */
export function trackerIdentity(tracker: { kind: string; baseUrl?: string; projectKey?: string }): string {
  return tracker.kind === 'jira' || tracker.kind === 'jira-server'
    ? `${tracker.kind}:${tracker.baseUrl ?? ''}:${tracker.projectKey ?? ''}`
    : tracker.kind;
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
/** A moment as a calendar file writes it, in UTC: `20261128T090000Z`. */
const stampOf = (at: Date): string => `${at.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
/** Minutes since the start of 2020: a whole number that only grows as an expectation is written again. */
const SEQUENCE_FROM = Date.UTC(2020, 0, 1);
const many = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;

/**
 * The review dates as an iCalendar file: one all-day event for each slice. The title is in plain
 * words ("Learn review: " and the slice's title), with the ticket key only when asked for. No
 * person is in it: no organiser, no attendee, no address; and no alarm. What the slice was
 * expected to show is the event's description.
 *
 * An event is known by its slice and its tracker, never by its date: when the review date is
 * changed and the file is taken in again, a calendar moves the event it has. LAST-MODIFIED and
 * SEQUENCE say that it changed. A date that is not a day from 2000 to 2100 is never written: the
 * event is left out, and the calendar's own description says how many were, with whatever else
 * could not be read or was not looked at.
 */
export function reviewCalendar(
  events: readonly ReviewEvent[],
  options: { now: Date; keys: boolean; tracker: string; leftOut?: LeftOut },
): string {
  const good = events.filter((event) => isReviewDay(event.reviewOn));
  const listed = good.slice(0, MAX_CALENDAR_EVENTS);
  const badDate = events.length - good.length;
  const notRead = (options.leftOut?.notRead ?? 0) + (good.length - listed.length);
  const unreadable = options.leftOut?.unreadable ?? 0;
  const short = [
    ...(unreadable > 0 ? [`the notes of ${many(unreadable, 'slice', 'slices')} could not be read`] : []),
    ...(notRead > 0 ? [`${many(notRead, 'slice was', 'slices were')} not looked at`] : []),
    ...(badDate > 0
      ? [
          `${many(badDate, 'slice has', 'slices have')} a review date that is not a date between 2000 and 2100`,
        ]
      : []),
  ];
  const about = `Review dates for Learn decisions.${short.length > 0 ? ` This file may be incomplete: ${short.join('; ')}.` : ''}`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Rangefinder//Learn review dates//EN',
    // The calendar's own description: where the file says that it may be incomplete.
    `DESCRIPTION:${escaped(about)}`,
  ];
  for (const event of listed) {
    // Of the slice and its tracker, and not the key itself: the same whatever the date becomes.
    const uid = createHash('sha256')
      .update(`${options.tracker}\u0001${event.key}`)
      .digest('hex')
      .slice(0, 32);
    const title = flat(event.title, 200) || 'a slice';
    const said = [
      'Look at what was expected, and decide: continue, change or stop.',
      ...event.lines.map((one) => `- ${flat(expectationLineSaid(one), 500)}`),
    ]
      .map(escaped)
      .join('\\n');
    const written = Date.parse(event.writtenAt);
    const changed = Number.isFinite(written) ? new Date(written) : options.now;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}@rangefinder`,
      `DTSTAMP:${stampOf(options.now)}`,
      `LAST-MODIFIED:${stampOf(changed)}`,
      `SEQUENCE:${Math.max(0, Math.floor((changed.getTime() - SEQUENCE_FROM) / 60_000))}`,
      `DTSTART;VALUE=DATE:${compact(event.reviewOn)}`,
      `DTEND;VALUE=DATE:${compact(nextDay(event.reviewOn))}`,
      `SUMMARY:${escaped(`Learn review: ${options.keys ? `${flat(event.key, 100)} ` : ''}${title}`)}`,
      `DESCRIPTION:${said}`,
      'TRANSP:TRANSPARENT',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.flatMap(folded).join('\r\n')}\r\n`;
}

/** How many events one file holds. More are counted, and the file says so. */
export const MAX_CALENDAR_EVENTS = 200;
