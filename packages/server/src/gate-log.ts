import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  type GateEntry,
  healthNotAskedLine,
  readGateComment,
  readyNotAskedLine,
  rightSizeLine,
  type User,
} from '@rangefinder-dev/core';
import {
  everyNote,
  MAX_NOTE_CHARS,
  PortUnavailableError,
  type ReadNote,
  SliceStoriesRefusedError,
} from '@rangefinder-dev/ports';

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
/** What tells one entry from another just like it, at the end of a line: written where a slice is shown from stories. */
const ENTRY_ID = / \[#([0-9a-f]{8})\]$/;
const withoutId = (text: string): string => text.replace(ENTRY_ID, '');

/**
 * The lines of the log as it is kept, oldest first. Where a slice shown from several stories
 * holds a log on more than one of them, every line any of them holds, in the order of their
 * times: no line is left out because another story's log is newer. A line is one entry by its
 * id, which is carried when a log is written again elsewhere; a line with no id is one entry of
 * the story it is on, so that two alike on two stories are two. One log is read exactly as it
 * is written.
 */
function linesOf(note: ReadNote | null | undefined): string[] {
  const every = everyNote(note).map((one) => ({
    on: one.on ?? '',
    lines: one.text
      .split('\n')
      .map((kept) => kept.trimEnd())
      .filter((kept) => kept !== ''),
  }));
  if (every.length < 2) return every[0]?.lines ?? [];
  const all: string[] = [];
  const seen = new Set<string>();
  let dropped = false;
  // The oldest note first, so that lines with the same time keep the order they were written in.
  for (const { on, lines } of every.reverse()) {
    for (const line of lines) {
      if (line === DROPPED_LINE) {
        dropped = true;
        continue;
      }
      const id = ENTRY_ID.exec(line)?.[1];
      const identity = id !== undefined ? `#${id}` : `${on}\u0001${line}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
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

/** For each slice of each tracker: settled when every line begun for it has finished being written. */
const turns = new WeakMap<object, Map<string, Promise<void>>>();

/**
 * Lines for one slice of one tracker go one at a time, in the order they were asked for, each
 * reading the log only after the one before has finished writing it: the log is read and written
 * back, and two at once would each write back what they read. `work` is begun when its turn
 * comes; whoever comes next waits for `done`, which is the write itself, however long ago its
 * caller stopped waiting for the answer. A caller whose turn has not come within `waitMs` gives
 * up: its work is never begun, so it writes nothing, and it is answered with `gaveUp`.
 */
function inTurn<T>(
  tracker: object,
  sliceKey: string,
  waitMs: number,
  work: () => { answer: Promise<T>; done: Promise<unknown> },
  gaveUp: () => T,
): Promise<T> {
  let held = turns.get(tracker);
  if (!held) {
    held = new Map();
    turns.set(tracker, held);
  }
  const lines = held;
  const before = lines.get(sliceKey) ?? Promise.resolve();
  let finish: () => void = () => undefined;
  const mine = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const tail = Promise.all([before, mine]).then(() => undefined);
  lines.set(sliceKey, tail);
  void tail.then(() => {
    if (lines.get(sliceKey) === tail) lines.delete(sliceKey);
  });
  const turn = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), waitMs);
    timer.unref?.();
    void before.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  return turn.then((came) => {
    if (!came) {
      finish();
      return gaveUp();
    }
    const begun = work();
    void begun.done.then(finish, finish);
    return begun.answer;
  });
}

/** What became of one line: written, not needed, or not written and why. */
export type GateOutcome = { written: true } | { written: false; why: string | null };

/** The lines that could not be written while one request was answered: for the answer to carry, and the log. */
const unwritten = new AsyncLocalStorage<string[]>();

/**
 * Runs `work` and answers with the gate-log lines that could not be written while it ran, in
 * plain words. A line that is not written is never silent: the act it records still stands, and
 * whoever made it is told.
 */
export async function withGateNotices<T>(work: () => Promise<T>): Promise<{ answer: T; notices: string[] }> {
  const notices: string[] = [];
  const answer = await unwritten.run(notices, work);
  return { answer, notices };
}

/**
 * Something the act being answered has to say beside its answer, in plain words: carried the
 * same way as a gate-log line that could not be written, and shown by the page the same way.
 */
export const sayBeside = (words: string): void => {
  unwritten.getStore()?.push(words.slice(0, 600));
};

/** Said beside the answer to the act that made a slice's gate answer note let its oldest go. */
export const gateAnswersLetGo = (sliceKey: string, letGo: number, most: number): string =>
  `${letGo === 1 ? 'The oldest gate answer' : `The ${letGo} oldest gate answers`} on ${sliceKey.slice(0, 60)} ${
    letGo === 1 ? 'is' : 'are'
  } no longer kept, to make room for this one: its note holds the newest ${most} at most.`;

/** Said on a page that shows a slice's gate answers, for as long as some have been let go. */
export const gateAnswersGone = (dropped: number, most: number): string =>
  `${dropped.toLocaleString('en')} older gate answer${dropped === 1 ? ' is' : 's are'} no longer kept on this slice: its note holds the newest ${most} at most.`;

/** In a sentence: the act was recorded, and its line in the gate log was not. */
export const gateNotice = (why: string): string => `Recorded; its gate-log line could not be written: ${why}`;

/**
 * Adds one line to the slice's gate log. Best effort, and it never throws: the act being logged has
 * already happened, and must not be reported as failed because its log line was. True when the line
 * was written.
 *
 * `what` and the actor's name are untrusted text (a finding's title comes from a model, a name from a
 * header): each is made one bounded line, and the name loses its colons, so neither can pass for a
 * second entry or change who an entry is read as being by.
 *
 * It reads the note and writes it back, so the lines of one slice are written one after another
 * in this process: two acts at the same instant both keep their line. Another process (a build
 * reporting evidence) is not ordered with these.
 */
export async function recordGate(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string | null | undefined,
  what: string,
  actor: User,
  options: { budgetMs?: number } = {},
): Promise<boolean> {
  return (await recordGateLine(deps, sliceKey, what, actor, options)).written;
}

/**
 * As `recordGate`, saying why when the line was not written. `why` null: there was nothing to
 * write (no writer, or the very same line by the same person is already the last). Otherwise a
 * sentence, which is also handed to whatever is answering the request (`withGateNotices`).
 */
export async function recordGateLine(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string | null | undefined,
  what: string,
  actor: User,
  options: { budgetMs?: number } = {},
): Promise<GateOutcome> {
  const budget = options.budgetMs ?? DEFAULT_BUDGET_MS;
  // The act is done and the person is waiting on it. A slow tracker costs them the wait for the
  // line's turn and then the wait for its write, each this long and no more. A write that was
  // begun and outlasts its wait may still land, and that is what is said; a line whose turn
  // never came was never begun, and that is what is said of it.
  const begin = (): { answer: Promise<GateOutcome>; done: Promise<unknown> } => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<GateOutcome>((resolve) => {
      timer = setTimeout(
        () => resolve({ written: false, why: 'the tracker took too long. The line may still be written.' }),
        budget,
      );
      timer.unref?.();
    });
    const done = write(deps, sliceKey, what, actor);
    return { answer: Promise.race([done, late]).finally(() => clearTimeout(timer)), done };
  };
  const outcome = await (sliceKey
    ? inTurn(deps.tracker, sliceKey, budget, begin, () => ({
        written: false as const,
        why: 'earlier lines for this slice were still being written when the wait for its turn ran out. This line was not written.',
      }))
    : begin().answer);
  if (!outcome.written && outcome.why !== null) unwritten.getStore()?.push(gateNotice(outcome.why));
  return outcome;
}

async function write(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string | null | undefined,
  what: string,
  actor: User,
): Promise<GateOutcome> {
  try {
    if (!deps.trackerWriter || !sliceKey) return { written: false, why: null };
    const said = oneLine(what, MAX_WHAT_CHARS);
    if (said === '') return { written: false, why: null };
    // Colons of every kind go: in the raw note, a look-alike would read as the end of the name.
    const by =
      oneLine(actor.name.replace(/[:\uFF1A\uA789\u2236\uFE55]/g, ' '), MAX_BY_CHARS) || 'a signed-in person';
    const at = deps.clock.now().toISOString();

    // Read to be written: never from what was read a moment ago.
    deps.tracker.forgetNotes?.();
    const note = await deps.tracker.getNote(sliceKey, GATE_LOG_MARKER);
    // Where the tracker shows stories as one slice, an entry carries an id: a log may be written
    // again on another story, and the entry must be known for the same one there.
    const ofStories =
      note?.stories !== undefined ||
      (note === null && ((await deps.tracker.notesApart?.(sliceKey)) ?? null) !== null);
    const line = `${at.slice(0, 10)} ${at.slice(11, 16)}  ${by}: ${said}${ofStories ? ` [#${randomBytes(4).toString('hex')}]` : ''}`;
    // Lines that are not entries stay until they are the oldest: someone wrote them, and it is their ticket.
    const lines = linesOf(note);
    // The same thing by the same person twice running adds nothing, and repeating it would push older lines out.
    const last = parseLine(lines.at(-1) ?? '');
    if (last && last.by === by && withoutId(last.what) === said) return { written: false, why: null };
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
    return written !== null
      ? { written: true }
      : { written: false, why: 'the slice is not there to be written to.' };
  } catch (error) {
    // Whatever stopped it is said in words of our own: a refusal's fixed phrase, or that the tracker failed.
    if (error instanceof SliceStoriesRefusedError) return { written: false, why: error.reason };
    return {
      written: false,
      why:
        error instanceof PortUnavailableError
          ? 'the tracker could not be reached or refused the write.'
          : 'writing it failed.',
    };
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
  const lines = linesOf(note);
  const entries: GateEntry[] = [];
  for (const line of lines) {
    const entry = parseLine(line);
    // Whoever edited the note may have put anything on a line: what is handed on is bounded all the same.
    if (entry)
      entries.push({
        at: entry.at,
        by: oneLine(entry.by, MAX_BY_CHARS),
        what: oneLine(withoutId(entry.what), MAX_WHAT_CHARS),
      });
  }
  return entries.slice(-MAX_GATE_ENTRIES).reverse();
}

/**
 * The fixed lines a move of a spike or enabling work leaves where a gate was not asked of it (into
 * Ready: the ready conditions; to Released: the health signals). Read back only as exactly these.
 */
const NOT_ASKED_LINES: ReadonlySet<string> = new Set([
  readyNotAskedLine('spike'),
  readyNotAskedLine('enabling'),
  healthNotAskedLine('spike'),
  healthNotAskedLine('enabling'),
  // The answer to the right-size question at the pull: a line of the person's, not a gate comment.
  rightSizeLine('yes'),
  rightSizeLine('no'),
  rightSizeLine('not-sure'),
]);

/** What is shown for a gate comment whose author the tracker does not name. Never a name from its text. */
export const AUTHOR_NOT_KNOWN = 'author not known';

/**
 * The gate comments people wrote themselves on the slice's ticket, newest first: for moves of
 * theirs that broke a gate. A gate comment is a person's own comment in the tracker, and anyone
 * who can comment can write one. So only three things are taken from such a note, and nothing
 * else ever is:
 *
 * - its lines that are gate comments (`Gate comment [gate-id] ...`): every other line is ignored,
 *   so a note cannot pass for any other kind of record;
 * - who wrote it: the comment's own author, as the tracker reports it, never a name in its text;
 * - when: the comment's own time in the tracker, never a time in its text. A note the tracker
 *   gives no time for is left out: there is nowhere honest to put it.
 */
export async function readGateComments(
  deps: Pick<Deps, 'tracker'>,
  sliceKey: string,
  /**
   * For a count: `oncePerGate` names the gates there are. Only lines for those are answered
   * with, and of one comment only the first line for each gate: a person's comment answers a
   * gate once, however many lines it holds, and an id that is no gate is nothing to count.
   */
  options: {
    oncePerGate?: ReadonlySet<string>;
    /**
     * For the slice's page only: also the line that says the ready conditions were not asked of
     * a spike or enabling work, when it is exactly one of the two fixed lines. It is no gate
     * comment, so nothing that counts or answers by gate comments asks for it.
     */
    withNotAsked?: boolean;
  } = {},
): Promise<GateEntry[]> {
  const notes = (await deps.tracker.personGateNotes?.(sliceKey)) ?? [];
  const entries: GateEntry[] = [];
  for (const note of notes) {
    const made = note.at === null ? Number.NaN : Date.parse(note.at);
    if (!Number.isFinite(made)) continue;
    const by = note.author === null ? '' : oneLine(note.author, MAX_BY_CHARS);
    const counted = new Set<string>();
    for (const line of note.text.split('\n')) {
      const what = oneLine(line, MAX_WHAT_CHARS);
      if (options.withNotAsked === true && NOT_ASKED_LINES.has(what)) {
        entries.push({ at: new Date(made).toISOString(), by: by === '' ? AUTHOR_NOT_KNOWN : by, what });
        continue;
      }
      const said = readGateComment(what);
      if (!said || said.followUp) continue;
      if (options.oncePerGate) {
        if (!options.oncePerGate.has(said.gate) || counted.has(said.gate)) continue;
        counted.add(said.gate);
      }
      entries.push({ at: new Date(made).toISOString(), by: by === '' ? AUTHOR_NOT_KNOWN : by, what });
    }
  }
  return entries
    .map((entry, place) => ({ entry, place }))
    .sort((a, b) => (a.entry.at < b.entry.at ? 1 : a.entry.at > b.entry.at ? -1 : b.place - a.place))
    .map((one) => one.entry)
    .slice(0, MAX_GATE_ENTRIES);
}

/**
 * What a slice's page shows as its gate log: the log Rangefinder keeps, and people's own gate
 * comments, newest first. Only the page reads both; everything that goes by the log itself
 * (which tasks a plan made, say) reads `readGateLog`, and what counts gate comments reads
 * `readGateComments`.
 */
export async function readSliceGateLog(deps: Pick<Deps, 'tracker'>, sliceKey: string): Promise<GateEntry[]> {
  const [log, comments] = await Promise.all([
    readGateLog(deps, sliceKey),
    readGateComments(deps, sliceKey, { withNotAsked: true }),
  ]);
  return [...log, ...comments]
    .map((entry, place) => ({ entry, place }))
    .sort((a, b) => (a.entry.at < b.entry.at ? 1 : a.entry.at > b.entry.at ? -1 : a.place - b.place))
    .map((one) => one.entry)
    .slice(0, MAX_GATE_ENTRIES);
}
