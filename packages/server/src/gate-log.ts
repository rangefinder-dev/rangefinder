import type { Deps } from '@rangefinder-dev/compose';
import { brief, type GateEntry, type User } from '@rangefinder-dev/core';
import { everyNote, MAX_NOTE_CHARS, type ReadNote } from '@rangefinder-dev/ports';

export type { GateEntry } from '@rangefinder-dev/core';

/** The one running note Rangefinder keeps on a slice's ticket of what passed through its gates. */
export const GATE_LOG_MARKER = 'gate-log';
/** The first line of a log that has lost its oldest entries to stay within one note. */
export const DROPPED_LINE = '(earlier entries dropped)';
/** What a page is given. The note can hold more; nobody reads further back than this on a screen. */
export const MAX_GATE_ENTRIES = 100;
const MAX_BY_CHARS = 80;
const MAX_WHAT_CHARS = 300;

/** `YYYY-MM-DD HH:MM  <by>: <what>`. A name holds no colon, so the first one ends it. */
const LINE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) +([^:]{1,80}): (.+)$/;

const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** One bounded line of plain text: no line ends, control characters or invisible formatting. */
const oneLine = (text: string, max: number): string =>
  // A cut can fall inside a character made of two halves; half of one is not text a tracker will take.
  brief(text.replace(/[\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), max).replace(LONE_HALF, '');

/** How long the person whose act is being logged may be kept waiting for the log. */
const DEFAULT_BUDGET_MS = 5_000;

function parseLine(line: string): GateEntry | null {
  const match = LINE.exec(line.trim());
  if (!match) return null;
  const at = `${match[1]}T${match[2]}:00.000Z`;
  const date = new Date(at);
  // A date that could not be one (month 13, the 30th of February) is somebody's typing, not an entry.
  if (Number.isNaN(date.getTime()) || date.toISOString() !== at) return null;
  const by = (match[3] ?? '').trim();
  const what = (match[4] ?? '').trim();
  return by && what ? { at, by, what } : null;
}

const TIMED = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/;

/**
 * The lines of the log as it is kept, oldest first. Where a slice shown from several stories
 * holds a log on more than one of them, every line any of them holds, each once, in the order of
 * their times: no line is left out because another story's log is newer. One log is read exactly
 * as it is written.
 */
function linesOf(note: ReadNote | null | undefined): string[] {
  const every = everyNote(note).map((one) =>
    one.text
      .split('\n')
      .map((kept) => kept.trimEnd())
      .filter((kept) => kept !== ''),
  );
  if (every.length < 2) return every[0] ?? [];
  const all: string[] = [];
  const seen = new Set<string>();
  let dropped = false;
  // The oldest note first, so that lines with the same time keep the order they were written in.
  for (const lines of every.reverse()) {
    for (const line of lines) {
      if (line === DROPPED_LINE) {
        dropped = true;
        continue;
      }
      if (seen.has(line)) continue;
      seen.add(line);
      all.push(line);
    }
  }
  const time = (line: string): string => TIMED.exec(line)?.[0] ?? '';
  const sorted = all
    .map((line, at) => ({ line, at }))
    .sort((a, b) => (time(a.line) < time(b.line) ? -1 : time(a.line) > time(b.line) ? 1 : a.at - b.at))
    .map((one) => one.line);
  return dropped ? [DROPPED_LINE, ...sorted] : sorted;
}

/**
 * Adds one line to the slice's gate log. Best effort, and it never throws: the act being logged has
 * already happened, and must not be reported as failed because its log line was. True when the line
 * was written.
 *
 * `what` and the actor's name are untrusted text (a finding's title comes from a model, a name from a
 * header): each is made one bounded line, and the name loses its colons, so neither can pass for a
 * second entry or change who an entry is read as being by.
 *
 * It reads the note and writes it back, so two acts at the same instant can lose one of the two lines.
 */
export async function recordGate(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string | null | undefined,
  what: string,
  actor: User,
  options: { budgetMs?: number } = {},
): Promise<boolean> {
  // The act is done and the person is waiting on it. A slow tracker costs them this long and no more;
  // a line that lands after that is still a true line.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), options.budgetMs ?? DEFAULT_BUDGET_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([write(deps, sliceKey, what, actor), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function write(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string | null | undefined,
  what: string,
  actor: User,
): Promise<boolean> {
  try {
    if (!deps.trackerWriter || !sliceKey) return false;
    const said = oneLine(what, MAX_WHAT_CHARS);
    if (said === '') return false;
    // Colons of every kind go: in the raw note, a look-alike would read as the end of the name.
    const by =
      oneLine(actor.name.replace(/[:\uFF1A\uA789\u2236\uFE55]/g, ' '), MAX_BY_CHARS) || 'a signed-in person';
    const at = deps.clock.now().toISOString();
    const line = `${at.slice(0, 10)} ${at.slice(11, 16)}  ${by}: ${said}`;

    // Read to be written: never from what was read a moment ago.
    deps.tracker.forgetNotes?.();
    const note = await deps.tracker.getNote(sliceKey, GATE_LOG_MARKER);
    // Lines that are not entries stay until they are the oldest: someone wrote them, and it is their ticket.
    const lines = linesOf(note);
    // The same thing by the same person twice running adds nothing, and repeating it would push older lines out.
    const last = parseLine(lines.at(-1) ?? '');
    if (last && last.by === by && last.what === said) return false;
    let dropped = false;
    while (lines[0] === DROPPED_LINE) {
      lines.shift();
      dropped = true;
    }
    lines.push(line);
    // Each line and its line end, and room for the first line that says some have gone.
    let size = lines.reduce((sum, kept) => sum + kept.length + 1, 0) + DROPPED_LINE.length;
    while (lines.length > 1 && size > MAX_NOTE_CHARS) {
      size -= (lines.shift() ?? '').length + 1;
      dropped = true;
    }
    const text = (dropped ? [DROPPED_LINE, ...lines] : lines).join('\n');
    // A union: every line every story's log held is in it.
    const written = await deps.trackerWriter.upsertNote(sliceKey, {
      marker: GATE_LOG_MARKER,
      text,
      actor,
      union: true,
    });
    return written !== null;
  } catch {
    return false;
  }
}

/**
 * Logs something about a pull request on a slice, but only when the pull request is in a repo one of
 * the slice's tasks names: the same rule that decides which pull requests a slice's page lists. A
 * pull request can mention any key it likes, and that alone must not let it write to that ticket.
 */
export async function recordReviewGate(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string | null | undefined,
  repo: string,
  what: string,
  actor: User,
  options: { budgetMs?: number } = {},
): Promise<boolean> {
  if (!sliceKey || !deps.trackerWriter) return false;
  const budget = options.budgetMs ?? DEFAULT_BUDGET_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budget);
    timer.unref?.();
  });
  let works: boolean | null;
  try {
    works = await Promise.race([
      deps.tracker
        .listTasks(sliceKey)
        .then((found) => (found?.tasks ?? []).some((task) => task.repo?.toLowerCase() === repo.toLowerCase()))
        .catch(() => false),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
  return works === true ? recordGate(deps, sliceKey, what, actor, options) : false;
}

/**
 * The slice's gate log, newest first, at most MAX_GATE_ENTRIES. Lines that are not entries are
 * skipped. The note can be edited by anyone who may edit comments in the tracker, so this is what
 * the note says, not proof of what happened. Rejects as the tracker does when it cannot be reached.
 */
export async function readGateLog(deps: Pick<Deps, 'tracker'>, sliceKey: string): Promise<GateEntry[]> {
  const note = await deps.tracker.getNote(sliceKey, GATE_LOG_MARKER);
  if (!note) return [];
  const entries: GateEntry[] = [];
  for (const line of linesOf(note)) {
    const entry = parseLine(line);
    // Whoever edited the note may have put anything on a line: what is handed on is bounded all the same.
    if (entry)
      entries.push({
        at: entry.at,
        by: oneLine(entry.by, MAX_BY_CHARS),
        what: oneLine(entry.what, MAX_WHAT_CHARS),
      });
  }
  return entries.slice(-MAX_GATE_ENTRIES).reverse();
}
