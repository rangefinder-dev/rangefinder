import { renderBoardSummary } from '@rangefinder-dev/board-summary';
import {
  DAYS,
  type Day,
  type Deps,
  type RangefinderConfig,
  type ScheduleSpec,
} from '@rangefinder-dev/compose';
import { dueLine } from '@rangefinder-dev/core';
import {
  NOTIFIER_CARD_LIMITS,
  type NotifierCard,
  type NotifierMessage,
  noopTelemetry,
  PortUnavailableError,
  type Telemetry,
} from '@rangefinder-dev/ports';
import { type AgentJobs, JobsRequestError } from './agent-jobs.js';
import { type BoardResponse, buildBoard } from './board.js';
import { boardLearn } from './learn-undecided.js';

const label = (stage: string): string => {
  // The Planning column keeps the id `ready`.
  const words = (stage === 'ready' ? 'planning' : stage).replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;
const days = (n: number): string => (n === 1 ? '1 day' : `${n} days`);

/**
 * The same summary as a card, for places that can show one. The words are the tracker's own and are
 * passed as they are: making them harmless is the job of whichever notifier shows them, in the way
 * its destination needs.
 */
function boardCard(board: BoardResponse, publicUrl: string | undefined): NotifierCard {
  const { summary } = board;
  const { facts: maxFacts, items: maxItems, itemText, factValue } = NOTIFIER_CARD_LIMITS;
  const sliceUrl = (key: string) =>
    publicUrl ? { url: `${publicUrl}/slices/${encodeURIComponent(key)}` } : {};
  type Listed = { key: string; defect?: { urgent: boolean; url: string | null } | undefined };
  /** A defect has no page here: its link is its ticket, and its line says that it is a defect. */
  const linkOf = (work: Listed) =>
    work.defect ? (work.defect.url ? { url: work.defect.url } : {}) : sliceUrl(work.key);
  const nameOf = (work: Listed) =>
    work.defect ? `${work.defect.urgent ? 'Urgent defect' : 'Defect'} ${work.key}` : work.key;
  const sections: NotifierCard['sections'] = [];
  /** A section holds only so many lines. What does not fit is counted in the last one, never just dropped. */
  const add = (title: string, items: NotifierCard['sections'][number]['items'], more = 0) => {
    if (items.length === 0) return;
    const fits = items.length <= maxItems && more === 0;
    const shown = fits ? items : items.slice(0, maxItems - 1);
    const left = items.length - shown.length + more;
    sections.push({ title, items: fits ? shown : [...shown, { text: `and ${left} more` }] });
  };
  add(
    'Start nothing new',
    summary.startNothingNewReasons.map((reason) => ({ text: clip(reason, itemText) })),
  );
  add(
    'Blocked',
    summary.blocked.map((slice) => {
      const first = slice.blockers[0];
      const what = first
        ? `${first.on === slice.key ? '' : `its task ${first.on} is `}blocked by ${first.key ? `${first.key} ` : ''}${first.title}`
        : 'blocked';
      const more = slice.blockers.length - 1 + slice.blockersMore;
      return {
        text: clip(
          `${nameOf(slice)} ${slice.title}: ${what}${more > 0 ? `, and ${more} more` : ''}`,
          itemText,
        ),
        ...linkOf(slice),
      };
    }),
    summary.blockedMore,
  );
  add(
    'Nearly done: finish these first',
    summary.nearlyDone.map((s) => ({
      text: clip(
        `${s.key} ${s.title} (${label(s.stage).toLowerCase()}, ${s.progress.teamDone} of ${s.progress.total} tasks done)`,
        itemText,
      ),
      ...sliceUrl(s.key),
    })),
  );
  add(
    `Not updated in ${days(summary.staleAfterDays)} or more`,
    summary.stuck.map((s) => ({
      text: clip(
        `${nameOf(s)} ${s.title} (${label(s.stage).toLowerCase()}, ${days(s.daysSinceUpdate)})`,
        itemText,
      ),
      ...linkOf(s),
    })),
  );
  add(
    'Status disagrees with the evidence',
    (summary.statusDisagrees ?? []).map((task) => ({
      text: clip(
        `${task.taskKey} is ${label(task.stage).toLowerCase()}, but ${task.pullRequests.map((p) => `${p.repo} #${p.number}`).join(' and ')} ${task.pullRequests.length === 1 ? 'is' : 'are'} merged`,
        itemText,
      ),
      ...sliceUrl(task.sliceKey),
    })),
  );
  add(
    'This summary is incomplete',
    board.problems.map((problem) => ({ text: clip(problem.message, itemText) })),
  );
  return {
    title: 'Walk the board',
    headline: clip(summary.headline, NOTIFIER_CARD_LIMITS.headline),
    // A board is read from the right: what is nearest to done comes first.
    facts: [...summary.columns]
      .reverse()
      .slice(0, maxFacts)
      .map((column) => ({
        label: label(column.stage),
        value: clip(
          column.limit === null
            ? `${column.count}${countedDefects(column)}`
            : `${column.count} of ${column.limit}${column.state === 'over' ? ', over the limit' : column.state === 'at' ? ', at the limit' : ''}${countedDefects(column)}`,
          factValue,
        ),
      })),
    sections,
    ...(publicUrl ? { link: { text: 'Open the summary', url: `${publicUrl}/walk` } } : {}),
  };
}

/** Said beside a column's count when defects are in it or left out of it, so the number is not a riddle. */
function countedDefects(column: {
  defects?: number | undefined;
  defectsNotCounted?: number | undefined;
}): string {
  const counted = column.defects
    ? `${column.defects} of them ${column.defects === 1 ? 'a defect' : 'defects'}`
    : '';
  const not = column.defectsNotCounted ? `${column.defectsNotCounted} with no team not counted` : '';
  const said = [counted, not].filter((part) => part !== '').join(', ');
  return said === '' ? '' : ` (${said})`;
}

/** The summary as it is posted. One place, so the scheduled message and the command's are the same. */
export function boardMessage(
  board: BoardResponse,
  config: Pick<RangefinderConfig, 'server'>,
): NotifierMessage {
  // Learn: how many are due for review. The count only: no slice and no person is named.
  const due = board.learn ? dueLine(board.learn.counts.passed) : null;
  const more = due === null ? '' : `\n${due}`;
  const card = boardCard(board, config.server.publicUrl);
  return {
    text: `Walk the board\n${renderBoardSummary(board.summary, { format: 'text' })}${more}`,
    markdown: `**Walk the board**\n${renderBoardSummary(board.summary, { format: 'markdown' })}${more}`,
    card:
      due === null
        ? card
        : {
            ...card,
            ...(card.sections.length < NOTIFIER_CARD_LIMITS.sections
              ? { sections: [...card.sections, { title: 'Learn', items: [{ text: due }] }] }
              : {
                  // A full card drops no list for it: the line goes after the headline, which gives way.
                  headline: `${card.headline.slice(0, NOTIFIER_CARD_LIMITS.headline - due.length - 1)} ${due}`,
                }),
          },
  };
}

interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The date and time a clock on the wall in that zone shows at this instant. */
function wallTime(instant: number, timeZone: string): Wall {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(instant))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

/** How far the zone's wall clock is ahead of UTC at this instant, in milliseconds. */
function offsetAt(instant: number, timeZone: string): number {
  const w = wallTime(instant, timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant at which the zone's wall clock shows this date and time. A time that happens twice
 * (clocks going back) maps to one of the two. A time the clocks skip maps to an instant within the
 * hour of the change, and always ON the date asked for: where the clocks jump at midnight the first
 * guess lands late the evening before, which would be the wrong day, so it is moved forward to the
 * first moment of the right one.
 */
function instantOf(year: number, month: number, day: number, hour: number, minute: number, timeZone: string) {
  const asIfUtc = Date.UTC(year, month - 1, day, hour, minute);
  const first = asIfUtc - offsetAt(asIfUtc, timeZone);
  let instant = asIfUtc - offsetAt(first, timeZone);
  const wanted = Date.UTC(year, month - 1, day);
  const QUARTER_HOUR = 15 * 60 * 1000;
  // No zone changes its clocks by more than a few hours; the bound only stops a surprise from looping.
  for (let step = 0; step < 16; step += 1) {
    const shown = wallTime(instant, timeZone);
    const shownDay = Date.UTC(shown.year, shown.month - 1, shown.day);
    if (shownDay === wanted) break;
    instant += shownDay < wanted ? QUARTER_HOUR : -QUARTER_HOUR;
  }
  return instant;
}

/** The first moment strictly after `after` at which the schedule is due. */
export function nextRun(after: Date, spec: ScheduleSpec): Date {
  if (spec.days.length === 0) throw new Error('a schedule needs at least one day');
  const [hour = 0, minute = 0] = spec.at.split(':').map(Number);
  const today = wallTime(after.getTime(), spec.timeZone);
  // Today, then each of the next seven days: one of them is a chosen day and lies ahead.
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    // Normalised through UTC only to roll the month and year over; no time zone is involved here.
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead));
    const name = DAYS[(date.getUTCDay() + 6) % 7] as Day;
    if (!spec.days.includes(name)) continue;
    const due = instantOf(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      hour,
      minute,
      spec.timeZone,
    );
    if (due > after.getTime()) return new Date(due);
  }
  throw new Error('no next run could be worked out');
}

/** Never one long timer: a sleeping machine or a changed clock is noticed within the hour. */
const LONGEST_WAIT_MS = 60 * 60 * 1000;
/** A stand-up summary this late is noise. It is skipped; tomorrow's is on time. */
const TOO_LATE_MS = 15 * 60 * 1000;

export interface ScheduleOptions {
  log?: (line: string) => void;
  telemetry?: Telemetry;
  /** Runs `fn` after `ms`; returns a way to cancel. For tests. */
  setTimer?: (fn: () => void, ms: number) => () => void;
  /**
   * The Deps as they stand when a summary is due, so that it is made with the settings then in
   * use (a limit changed in the app, say). Left out, the Deps given at the start are used.
   */
  current?: () => Deps;
}

interface TimerOptions {
  log?: (line: string) => void;
  /** Counts each run and how it ended (docs/telemetry.md). Left out: nothing is measured. */
  telemetry?: Telemetry;
  /** Runs `fn` after `ms`; returns a way to cancel. For tests. */
  setTimer?: (fn: () => void, ms: number) => () => void;
}

/**
 * Calls `fire` at each due time of `spec`, from inside the running server: once for each due time,
 * never retried and never late. `what` is how the thing is named in the log ("board summary").
 * Whatever `fire` does, it must handle its own failures: one that throws is logged as a stop.
 */
function atEachDueTime(
  spec: ScheduleSpec,
  clock: Pick<Deps['clock'], 'now'>,
  options: TimerOptions,
  what: string,
  fire: () => Promise<void>,
): { stop(): void } {
  const log = options.log ?? (() => undefined);
  const setTimer =
    options.setTimer ??
    ((fn, ms) => {
      const timer = setTimeout(fn, ms);
      // The schedule alone never keeps the process alive.
      timer.unref();
      return () => clearTimeout(timer);
    });
  const Sentence = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;

  let stopped = false;
  let cancel: () => void = () => undefined;
  let due = nextRun(clock.now(), spec);

  const arm = (): void => {
    if (stopped) return;
    const wait = Math.max(0, Math.min(due.getTime() - clock.now().getTime(), LONGEST_WAIT_MS));
    cancel = setTimer(() => {
      // A failure here must never be an unhandled rejection: it would stop the whole server, and every tenant with it.
      wake().catch(() => {
        stopped = true;
        log(`Scheduled ${what} stopped: its next time could not be worked out.`);
      });
    }, wait);
  };

  const wake = async (): Promise<void> => {
    if (stopped) return;
    const now = clock.now();
    if (now.getTime() >= due.getTime()) {
      const late = now.getTime() - due.getTime();
      // Move on before doing anything, so no path can fire for the same time twice.
      due = nextRun(now, spec);
      const telemetry = options.telemetry ?? noopTelemetry;
      const schedule =
        what === 'board summary' ? 'summary' : what === 'document check' ? 'document-check' : 'other';
      if (late > TOO_LATE_MS) {
        log(`Scheduled ${what} skipped: its time had long passed.`);
        telemetry.count('rangefinder.schedule.runs', 1, {
          'rangefinder.schedule': schedule,
          'rangefinder.outcome': 'skipped',
        });
      } else {
        const span = telemetry.startSpan('rangefinder.schedule.run', { 'rangefinder.schedule': schedule });
        let outcome: 'ok' | 'error' = 'ok';
        try {
          await telemetry.within(span, fire);
        } catch (error) {
          outcome = 'error';
          throw error;
        } finally {
          span.setAttribute('rangefinder.outcome', outcome);
          span.setStatus(outcome === 'ok' ? 'ok' : 'error');
          span.end();
          telemetry.count('rangefinder.schedule.runs', 1, {
            'rangefinder.schedule': schedule,
            'rangefinder.outcome': outcome,
          });
        }
      }
    }
    arm();
  };

  log(`${Sentence} scheduled: next at ${due.toISOString()}.`);
  arm();
  return {
    stop() {
      stopped = true;
      cancel();
    },
  };
}

export interface ScheduleOptions extends TimerOptions {
  /**
   * The Deps as they stand when a summary is due, so that it is made with the settings then in
   * use (a limit changed in the app, say). Left out, the Deps given at the start are used.
   */
  current?: () => Deps;
}

/**
 * Posts the walk-the-board summary at the configured time, from inside the running server.
 * Returns null when nothing is scheduled.
 *
 * It is sent at most once for each due time and never retried or sent late: a second or a stale
 * morning message is worse than a missed one. Nothing is remembered across a restart, so a server
 * that is down at the time simply misses that day. Run it in ONE instance: each instance with a
 * schedule posts its own copy.
 */
export function startSchedule(deps: Deps, options: ScheduleOptions = {}): { stop(): void } | null {
  const spec = deps.config.schedule.boardSummary;
  const notifier = deps.notifier;
  if (!spec || !notifier) return null;
  const log = options.log ?? (() => undefined);

  const post = async (): Promise<void> => {
    try {
      // Why the defects could not be read stays out of the log line: a cause can carry an address.
      const logError = () => log('Scheduled board summary: the defects could not be read, so it has none.');
      // When and where it is posted is the file's to say; what it says follows the settings now in use.
      const now = options.current?.() ?? deps;
      await notifier.send(
        boardMessage(
          await buildBoard(now, now.config.defaultTeam, {
            logError,
            // With the release module on the message says how many are due for a Learn review.
            ...(now.config.modules.release === true
              ? {
                  learn: (team) =>
                    boardLearn(now, team).catch((error: unknown) => {
                      if (!(error instanceof PortUnavailableError)) throw error;
                      return undefined;
                    }),
                }
              : {}),
          }),
          now.config,
        ),
      );
      log('Scheduled board summary sent.');
    } catch (error) {
      // The name of the failure only: an error's message can carry the address it was sent to.
      const what = error instanceof Error ? error.name : 'error';
      log(`Scheduled board summary could not be sent (${what}). It is not retried.`);
    }
  };

  return atEachDueTime(spec, deps.clock, options, 'board summary', post);
}

/**
 * At the configured time, asks for one job for each document in `agentJobs.documentCheck`: compare
 * the document with the code and propose a correction. The runner decides whether it may (paused,
 * limits, one running already), runs it later and keeps the result as a job; nothing waits here.
 * Returns null when nothing is scheduled.
 *
 * Like the summary it is asked for once for each due time and never retried or late, and the
 * documents are not compared by every instance: run the schedule in ONE.
 */
export function startDocumentSchedule(
  deps: Deps,
  jobs: Pick<AgentJobs, 'start'>,
  options: ScheduleOptions = {},
): { stop(): void } | null {
  const spec = deps.config.schedule.documentCheck;
  if (!spec) return null;
  const log = options.log ?? (() => undefined);

  const ask = async (): Promise<void> => {
    // The documents as they stand now: a setting changed in the app is in use at once.
    const now = options.current?.() ?? deps;
    const documents = now.config.agentJobs.documentCheck?.documents ?? [];
    for (const document of documents) {
      try {
        await jobs.start({ kind: 'document-check', document: document.name }, null);
        log('Scheduled document check queued.');
      } catch (error) {
        // The reason is a sentence of our own; anything else is named by its kind alone.
        const said =
          error instanceof JobsRequestError
            ? error.reason
            : `failed (${error instanceof Error ? error.name : 'error'})`;
        log(`Scheduled document check not started: ${said} It is not retried.`);
      }
    }
  };

  return atEachDueTime(spec, deps.clock, options, 'document check', ask);
}
