import {
  changesWords,
  contentHash,
  decisionLacksReason,
  healthSignalWords,
  MAX_SPEC_SESSIONS,
  SPEC_VERSION,
  SPEC_VERSION_PLAIN,
  type Specification,
  SpecificationSchema,
  specHasWhy,
  specHealthSignals,
  specRevision,
  type User,
} from '@rangefinder-dev/core';
import type { PackWhys } from '@rangefinder-dev/plan';
import {
  MAX_NOTE_CHARS,
  newestReadable,
  PortUnavailableError,
  plainText,
  recordedFor,
  type Tracker,
  type TrackerWriter,
} from '@rangefinder-dev/ports';
import { z } from 'zod';

/*
 * Where a specification is kept: on the slice's own ticket, as one of Rangefinder's notes.
 * Rangefinder keeps none of it itself.
 *
 * A note begins with the specification as people read it, and ends with one line that Rangefinder
 * reads. Only that last line is ever read back: the words above it are for whoever opens the
 * ticket, and are never parsed.
 *
 * One note holds everything while everything fits. When it does not, the decision log and the
 * sessions move to a second note, and the first says what it expects the second to hold (a hash)
 * and carries the lines the second may not have yet, so that a write of the second that fails
 * loses nothing and doubles nothing: it is seen on the next read and put right by the next write.
 *
 * A note is read back only through `Tracker.getNote`, which hands back only what the writer
 * wrote: words anyone else leaves on the ticket are never read as a specification.
 */

export const SPEC_MARKER = 'specification-v1';
export const SPEC_LOG_MARKER = 'specification-log-v1';

const MACHINE_HEADING = 'Everything below this line is for Rangefinder. Do not edit it.';
const HISTORY_MISMATCH =
  'The decision log and sessions kept on the ticket do not match what the specification expects (the comment may have been edited by hand, or a write was lost). What can be read is shown.';
/** How many of the latest decisions and sessions the readable part lists. The line below it holds them all. */
const READABLE_DECISIONS = 5;
const READABLE_SESSIONS = 3;

/** A specification that would not fit its notes. It is refused whole: half a specification misleads. */
export class SpecTooLargeError extends Error {
  readonly part: 'definition' | 'history';
  constructor(part: 'definition' | 'history') {
    super(
      part === 'definition'
        ? 'The specification is too long to keep on the ticket. A slice with this much to say wants splitting.'
        : 'The decision log and sessions are too long to keep on the ticket.',
    );
    this.name = 'SpecTooLargeError';
    this.part = part;
  }
}

/** The ticket holds a specification written by a newer Rangefinder. It is never written over. */
export class NewerSpecificationError extends Error {
  constructor() {
    super(
      'The specification on this ticket was kept by a newer version of Rangefinder than this one, so it is not changed here. Upgrade this deployment.',
    );
    this.name = 'NewerSpecificationError';
  }
}

type History = Pick<Specification, 'decisions' | 'sessions'>;

const day = (at: string): string => at.slice(0, 10);

function historyLines(history: History): string[] {
  const lines: string[] = [];
  if (history.decisions.length > 0) {
    const shown = history.decisions.slice(-READABLE_DECISIONS);
    lines.push('', 'Latest decisions');
    for (const decision of shown) {
      // A decision is never edited: one that another stands in place of is still listed, and says so.
      const later = history.decisions.find((one) => one.replaces === decision.id);
      lines.push(
        `- ${day(decision.at)}: ${decision.what}${decision.why ? ` Why: ${decision.why}` : ''}${decisionLacksReason(decision) ? ' No reason given.' : ''} (${decision.by})${later ? ` [replaced on ${day(later.at)} by a later decision]` : ''}`,
      );
    }
    const earlier = history.decisions.length - shown.length;
    if (earlier > 0) lines.push(`(and ${earlier} earlier, in Rangefinder)`);
  }
  if (history.sessions.length > 0) {
    lines.push('', 'Three-perspectives sessions');
    for (const session of history.sessions.slice(-READABLE_SESSIONS)) {
      const { business, technical, testing, design } = session.views;
      lines.push(
        `- ${day(session.endedAt)}: business ${business}, technical ${technical}, testing ${testing}${design ? `, design ${design}` : ''}. ${changesWords(session.changes) || 'No changes to the draft'}. Recorded by ${session.endedBy}.`,
      );
    }
  }
  return lines;
}

/**
 * The specification as people read it on the ticket. For readers only: nothing ever parses it.
 * `history` says whether the decision log and the sessions are in this note.
 */
export function readableSpecification(spec: Specification, part: 'all' | 'definition' | 'history'): string {
  if (part === 'history') {
    return [
      `Decision log and sessions of the specification of ${spec.sliceKey}. Kept by Rangefinder: change it there, not here.`,
      ...historyLines(spec),
    ].join('\n');
  }
  const lines = [`Specification of ${spec.sliceKey}. Kept by Rangefinder: change it there, not here.`];
  if (spec.examples.length > 0) {
    lines.push('', 'Examples');
    for (const example of spec.examples) {
      lines.push(
        '',
        `${example.id}${example.title ? `: ${example.title}` : ''}`,
        `  Given ${example.given}`,
        `  When ${example.when}`,
        `  Then ${example.then}`,
        // The reason for it, where someone has said: under the example, and plainly not a part of it.
        ...(example.why ? [`  Why: ${example.why}`] : []),
      );
    }
  }
  if (spec.outOfScope.length > 0) {
    lines.push('', 'Out of scope');
    for (const item of spec.outOfScope) {
      lines.push(`- ${item.text}${item.laterSlice ? ` (later: ${item.laterSlice})` : ''}`);
      if (item.why) lines.push(`  Why: ${item.why}`);
    }
  }
  const signals = specHealthSignals(spec);
  if (signals.length > 0) {
    lines.push('', 'Health signals (what healthy looks like once this is released)');
    for (const signal of signals) lines.push(`- ${healthSignalWords(signal)}`);
  }
  const open = spec.openQuestions.filter((question) => question.state === 'open');
  if (open.length > 0) {
    lines.push('', 'Open questions');
    for (const question of open) {
      lines.push(
        `- ${question.id}: ${question.question} Who would know: ${question.whoKnows || 'not said'}. Its answer ${question.changesBuild ? 'would' : 'would not'} change what gets built.`,
      );
    }
  }
  if (part === 'all') lines.push(...historyLines(spec));
  else lines.push('', 'The decision log and the sessions are in the next comment from Rangefinder.');
  return lines.join('\n');
}

/** Compact, and with every character a tracker would tidy away written as an escape, as a plan is kept. */
const machineLine = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
const note = (readable: string, machine: unknown): string =>
  `${readable}\n\n${MACHINE_HEADING}\n${machineLine(machine)}`;

const historyOf = (spec: Specification): History => ({ decisions: spec.decisions, sessions: spec.sessions });
const same = (a: unknown, b: unknown): boolean => contentHash(a) === contentHash(b);

/** What of `history` the second note, as last read, does not hold. */
function pendingOf(history: History, logged: History | null): History {
  const decisions = logged?.decisions ?? [];
  const sessions = logged?.sessions ?? [];
  return {
    decisions: history.decisions.filter((d) => !decisions.some((held) => same(held, d))),
    sessions: history.sessions.filter((s) => !sessions.some((held) => same(held, s))),
  };
}

/**
 * The words of the notes for a specification: `single` when everything fits one note, else null,
 * and then `main` (the definition, with what it expects of the history) and `log`. `logged` is
 * what the second note held when it was last read.
 */
export function specNotes(
  spec: Specification,
  logged: History | null,
): { single: string | null; main: string; log: string } {
  const single = note(readableSpecification(spec, 'all'), spec);
  const { decisions, sessions, ...definition } = spec;
  const history = { decisions, sessions };
  return {
    single: single.length <= MAX_NOTE_CHARS ? single : null,
    main: note(readableSpecification(spec, 'definition'), {
      ...definition,
      history: { hash: contentHash(history), pending: pendingOf(history, logged) },
    }),
    log: note(readableSpecification(spec, 'history'), {
      // The log's version is its own. It holds decisions and sessions and never a why, so it is
      // version 1 whatever the definition is: it must never be left at a version an older
      // Rangefinder cannot read beside a definition that it can.
      version: SPEC_VERSION_PLAIN,
      sliceKey: spec.sliceKey,
      ...history,
    }),
  };
}

const HistorySchema = SpecificationSchema.pick({ decisions: true, sessions: true });
const SplitSchema = SpecificationSchema.omit({ decisions: true, sessions: true }).extend({
  history: z.strictObject({
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    pending: HistorySchema,
  }),
});
const LogSchema = SpecificationSchema.pick({
  version: true,
  sliceKey: true,
  decisions: true,
  sessions: true,
});

/** The one line Rangefinder reads: the last line of the note that is not blank. Everything above is for people. */
function machineOf(text: string): unknown {
  const lines = text.split('\n');
  let last = lines.length - 1;
  while (last >= 0 && (lines[last] ?? '').trim() === '') last -= 1;
  if (last < 0) return undefined;
  try {
    return JSON.parse(lines[last] ?? '');
  } catch {
    return undefined;
  }
}

/**
 * A list with identical repeats made one. `clash` is called for each id that two different things
 * share; those are left out of what is returned.
 */
function withoutRepeats<T>(items: readonly T[], idOf: (item: T) => string, clash: (id: string) => void): T[] {
  const first = new Map<string, T>();
  const clashing = new Set<string>();
  for (const item of items) {
    const id = idOf(item);
    const held = first.get(id);
    if (held === undefined) first.set(id, item);
    else if (!same(held, item)) clashing.add(id);
  }
  for (const id of clashing) clash(id);
  return [...first].filter(([id]) => !clashing.has(id)).map(([, item]) => item);
}

/** A history with no id used twice. Two different decisions under one id are a problem, and neither is kept. */
function soundHistory(history: History, problems: string[]): History {
  return {
    decisions: withoutRepeats(
      history.decisions,
      (d) => d.id,
      (id) =>
        problems.push(
          `The ticket holds two different decisions with the id ${id}. Neither is shown: put the comment right in the tracker.`,
        ),
    ),
    // A session has no id: the same session written twice is one, and two that differ are two.
    sessions: withoutRepeats(
      history.sessions,
      (s) => contentHash(s),
      () => undefined,
    ),
  };
}

/** The note under the marker is a whole specification of another slice. It is never written over. */
/** What is said of a history note that cannot be read, on the page and when a change is refused for it. */
export const damagedLog = (story: string): string =>
  `${story} holds the decision log of this specification, and it could not be read (it is damaged, or was written by a newer version). It is left as it is. The decisions and sessions it held are not shown, and the specification cannot be changed until that comment is repaired or removed on ${story} in the tracker.`;

/**
 * The note that holds a specification's decisions and sessions cannot be read. It is never
 * written over; and nothing is written beside it either, because a log begun now would stand
 * for the whole history without what that note holds.
 */
export class DamagedLogError extends Error {
  constructor(readonly story: string) {
    super(damagedLog(story));
    this.name = 'DamagedLogError';
  }
}

export class OtherSpecificationError extends Error {
  constructor(
    readonly story: string,
    readonly key: string,
  ) {
    super(specificationOfAnother(story, key));
    this.name = 'OtherSpecificationError';
  }
}

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const keyOr = (value: string, otherwise: string): string => (KEY.test(value) ? value : otherwise);

/** The fixed words for a specification on this ticket that is another slice's, naming the ticket and the key. */
export const specificationOfAnother = (story: string, key: string): string =>
  `${keyOr(story, 'This ticket')} already holds a specification that is not this slice\u2019s: it names ${keyOr(key, 'another slice')}. It is not written over, and nothing was written. If it was copied here by mistake, remove that note from ${keyOr(story, 'the ticket')} in the tracker.`;

export type KeptSpecification =
  /**
   * The slice has no specification (or is not there to be seen). `damaged`: notes under the
   * marker on its stories that do not read as one; a specification started now goes beside them.
   */
  | { state: 'none'; damaged?: Array<{ on: string; id: string }> }
  /** There is a note under the marker, and it does not read as a specification for this slice. */
  /** `damaged`: that note, where the tracker knows it by an id: a write then goes beside it. */
  | { state: 'unreadable'; damaged?: Array<{ on: string; id: string }> }
  /** There is a note under the marker written by a newer Rangefinder. It is not read, and never written over. */
  | { state: 'newer' }
  /**
   * There is a note under the marker that reads as a whole specification, of another slice: it
   * names `key`. It is not this slice's, feeds nothing, and is never written over.
   */
  | { state: 'other'; key: string }
  | {
      state: 'kept';
      spec: Specification;
      /** True when the history is in a second note. */
      split: boolean;
      /** What the second note held, when there is one and it could be read. For the next write. */
      logged: History | null;
      /** Set when the second note lacks lines the first one carried: nothing is lost, and the next write puts it right. */
      historyUnwritten?: true;
      /** What is wrong with what the ticket holds, as sentences a page can show. */
      problems: string[];
      /** Other notes under the marker, on the slice's stories, that do not read as a specification: never written over. */
      damaged?: Array<{ on: string; id: string }>;
      /** True when it was written before notes said their slice and counts for a slice kept by its title; and the story it is on. */
      legacy?: true;
      legacyOn?: string;
      /** The same for the second note, which holds the history. */
      logDamaged?: Array<{ on: string; id: string }>;
    };

/**
 * Whether a note's text reads as a specification that can be used: whole, or the first of two
 * notes, of a version this Rangefinder reads, with no two different items under one id. One that
 * does not is never the slice's, and never something a person is offered.
 */
export function specificationReads(text: string): boolean {
  const machine = machineOf(text);
  const whole = SpecificationSchema.safeParse(machine);
  const read = whole.success ? whole : SplitSchema.safeParse(machine);
  if (!read.success) return false;
  let clashed = false;
  const noClash = () => {
    clashed = true;
  };
  withoutRepeats(read.data.examples, (e) => e.id, noClash);
  withoutRepeats(read.data.outOfScope, (o) => o.id, noClash);
  withoutRepeats(read.data.openQuestions, (q) => q.id, noClash);
  return !clashed;
}

/**
 * The specification kept on a slice. Never throws on what is stored: a note someone has edited
 * into something else is "unreadable", not a failure. Rejects only as the tracker does.
 */
export async function readSpecification(
  tracker: Pick<Tracker, 'getNote'>,
  sliceKey: string,
  options: { history?: boolean } = {},
): Promise<KeptSpecification> {
  // Where a slice's notes are kept on stories and one of them does not read as a specification
  // of this version (typed over, or a newer version's), the newest that does is the
  // specification; the other is named and never written over.
  const picked = newestReadable(await tracker.getNote(sliceKey, SPEC_MARKER), (text) => {
    const data = machineOf(text);
    return SpecificationSchema.safeParse(data).success || SplitSchema.safeParse(data).success;
  });
  const damaged = picked.damaged.length > 0 ? { damaged: picked.damaged } : {};
  const kept = picked.note;
  if (!kept) return { state: 'none', ...damaged };
  // Written before notes said their slice, for a slice kept by its title: a write leaves it where it is.
  const legacy =
    kept.stories !== undefined &&
    (kept.stories.recorded ?? null) === null &&
    kept.stories.title !== undefined &&
    !kept.stories.title.startsWith('=')
      ? { legacy: true as const, legacyOn: kept.stories.on }
      : {};
  // Should this very note turn out not to be usable (two examples under one id), it is not
  // written over either: where the tracker knows it by an id, a write goes beside it.
  const unread =
    kept.stories?.id !== undefined
      ? { damaged: [...picked.damaged, { on: kept.stories.on, id: kept.stories.id }] }
      : {};
  const machine = machineOf(kept.text);
  const version = (machine as { version?: unknown } | undefined)?.version;
  if (typeof version === 'number' && version > SPEC_VERSION) return { state: 'newer' };

  const problems: string[] = [];
  let clashed = false;
  const noClash = () => {
    clashed = true;
  };
  const definitionOf = <T extends Pick<Specification, 'examples' | 'outOfScope' | 'openQuestions'>>(
    read: T,
  ): T => ({
    ...read,
    examples: withoutRepeats(read.examples, (e) => e.id, noClash),
    outOfScope: withoutRepeats(read.outOfScope, (o) => o.id, noClash),
    openQuestions: withoutRepeats(read.openQuestions, (q) => q.id, noClash),
  });

  const whole = SpecificationSchema.safeParse(machine);
  if (whole.success) {
    // Kept for this slice: under its key, or under another of the stories it is shown from.
    if (!recordedFor(kept, sliceKey, whole.data.sliceKey))
      return { state: 'other', key: whole.data.sliceKey };
    const spec = { ...definitionOf(whole.data), ...soundHistory(whole.data, problems) };
    // Two different examples under one id: which is meant cannot be known, so none of it is used.
    if (clashed) return { state: 'unreadable', ...unread };
    return { state: 'kept', ...damaged, ...legacy, spec, split: false, logged: null, problems };
  }
  const split = SplitSchema.safeParse(machine);
  if (!split.success) return { state: 'unreadable', ...unread };
  if (!recordedFor(kept, sliceKey, split.data.sliceKey)) return { state: 'other', key: split.data.sliceKey };
  const { history: expected, ...rest } = split.data;
  const definition = definitionOf(rest);
  if (clashed) return { state: 'unreadable', ...unread };
  // Whoever only wants the examples does not pay for a second reading of the ticket.
  if (options.history === false) {
    return {
      state: 'kept',
      ...damaged,
      ...legacy,
      spec: { ...definition, decisions: [], sessions: [] },
      split: true,
      logged: null,
      problems,
    };
  }
  // The second note, read the same way: one that does not read as a log is named and never written over.
  const pickedLog = newestReadable(
    await tracker.getNote(sliceKey, SPEC_LOG_MARKER),
    (text) => LogSchema.safeParse(machineOf(text)).success,
  );
  const logNote = pickedLog.note;
  const logDamaged = pickedLog.damaged.length > 0 ? { logDamaged: pickedLog.damaged } : {};
  const log = logNote ? LogSchema.safeParse(machineOf(logNote.text)) : null;
  const logged: History | null =
    // The log is the same specification's: it names the key the specification does.
    log?.success &&
    log.data.sliceKey === split.data.sliceKey &&
    recordedFor(logNote, sliceKey, log.data.sliceKey)
      ? { decisions: log.data.decisions, sessions: log.data.sessions }
      : null;
  const empty: History = { decisions: [], sessions: [] };
  if (logged && contentHash(logged) === expected.hash) {
    return {
      state: 'kept',
      ...damaged,
      ...legacy,
      ...logDamaged,
      spec: { ...definition, ...soundHistory(logged, problems) },
      split: true,
      logged,
      problems,
    };
  }
  // The second note is behind, or missing. The first carried what it lacked: together they are whole.
  const base = logged ?? empty;
  const pending = pendingOf(expected.pending, base);
  const merged: History = {
    decisions: [...base.decisions, ...pending.decisions],
    sessions: [...base.sessions, ...pending.sessions].slice(-MAX_SPEC_SESSIONS),
  };
  if (contentHash(merged) === expected.hash && HistorySchema.safeParse(merged).success) {
    return {
      state: 'kept',
      ...damaged,
      ...legacy,
      ...logDamaged,
      spec: { ...definition, ...soundHistory(merged, problems) },
      split: true,
      logged,
      historyUnwritten: true,
      problems,
    };
  }
  // Neither as it stands nor with what was carried: said, and what can be read is shown.
  const readable = HistorySchema.safeParse(merged).success ? merged : empty;
  problems.push(HISTORY_MISMATCH);
  return {
    state: 'kept',
    ...damaged,
    ...logDamaged,
    spec: { ...definition, ...soundHistory(readable, problems) },
    split: true,
    logged,
    problems,
  };
}

/**
 * The whys of the slice's specification, for a context pack: each example's by its id, and the
 * out-of-scope lines in order with theirs. Null when the slice has no specification that can be
 * read, or none of its lines says why: the pack is then exactly what it is without.
 */
export async function packWhys(
  tracker: Pick<Tracker, 'getNote'>,
  sliceKey: string,
): Promise<PackWhys | null> {
  const kept = await readSpecification(tracker, sliceKey, { history: false });
  if (kept.state !== 'kept') return null;
  const signals = specHealthSignals(kept.spec);
  if (!specHasWhy(kept.spec) && signals.length === 0) return null;
  return {
    examples: Object.fromEntries(kept.spec.examples.flatMap((e) => (e.why ? [[e.id, e.why]] : []))),
    outOfScope: kept.spec.outOfScope.map((o) => ({ text: o.text, ...(o.why ? { why: o.why } : {}) })),
    // Information for whoever plans: what healthy looks like once it is released. Never fetched.
    ...(signals.length > 0
      ? {
          healthSignals: signals.map((s) => ({
            healthy: s.healthy,
            where: s.where,
            ...(s.tell ? { tell: s.tell } : {}),
          })),
        }
      : {}),
  };
}

/** What the tracker's own tidying would leave must still be exactly this. */
function survives(text: string, machine: unknown): boolean {
  return same(machineOf(plainText(text)), machine) || text.length === 0;
}

export interface KeptResult {
  /** False when the slice is not there to be written to: nothing was written. */
  written: boolean;
  /**
   * False when the definition was written and the second note could not be: the act is kept and
   * reads back whole, and the next write puts the second note right.
   */
  historyWritten: boolean;
}

/**
 * Writes the specification to the slice's ticket, for the person who acted. `before` is what was
 * read from the ticket just now (null when it had none). Checked before anything is written: one
 * that would not fit, or would not read back as itself, is refused and the ticket is left as it was.
 *
 * In one note when it fits. Otherwise in two, the definition first; except on the very write that
 * goes from one note to two, where the history goes first, because until the definition says the
 * history is elsewhere nobody reads the second note, so a failure in between loses nothing.
 */
export async function keepSpecification(
  writer: Pick<TrackerWriter, 'upsertNote'>,
  sliceKey: string,
  spec: Specification,
  before: KeptSpecification | null,
  actor: User,
  options: {
    /** To look for a newer specification when the caller has not read the ticket itself. */ tracker?: Pick<
      Tracker,
      'getNote'
    >;
  } = {},
): Promise<KeptResult> {
  const found =
    before ??
    (options.tracker ? await readSpecification(options.tracker, sliceKey, { history: false }) : null);
  if (found?.state === 'newer') throw new NewerSpecificationError();
  // A whole specification of another slice is somebody's record: it is not replaced by this one.
  if (found?.state === 'other') throw new OtherSpecificationError(sliceKey, found.key);
  // Its history is in a second note that cannot be read: refused once, before anything is written.
  if (found?.state === 'kept' && found.split && (found.logDamaged?.length ?? 0) > 0) {
    throw new DamagedLogError(found.logDamaged?.[0]?.on ?? sliceKey);
  }
  const checked = SpecificationSchema.parse(spec);
  const wasSplit = found?.state === 'kept' && found.split;
  const logged = found?.state === 'kept' && found.split ? found.logged : null;
  const history = historyOf(checked);
  // Going from one note to two, the second is written whole first, so the first has nothing to carry.
  const notes = specNotes(checked, wasSplit ? logged : history);
  // A note that did not read as a specification is somebody's, or damaged: never the one replaced.
  const spare = (
    found?.state === 'none' || found?.state === 'kept' || found?.state === 'unreadable'
      ? (found.damaged ?? [])
      : []
  ).map((one) => one.id);
  const spareLog = (found?.state === 'kept' ? (found.logDamaged ?? []) : []).map((one) => one.id);
  const write = async (marker: string, text: string): Promise<boolean> =>
    (await writer.upsertNote(sliceKey, {
      marker,
      text,
      actor,
      ...(marker === SPEC_MARKER && spare.length > 0 ? { spare } : {}),
      ...(marker === SPEC_LOG_MARKER && spareLog.length > 0 ? { spare: spareLog } : {}),
    })) !== null;

  if (notes.single !== null) {
    if (!survives(notes.single, JSON.parse(machineLine(checked)))) throw new SpecTooLargeError('definition');
    if (!(await write(SPEC_MARKER, notes.single))) return { written: false, historyWritten: false };
    // Back to one note: the second is no longer read. It is brought up to date all the same, so
    // that whoever reads the ticket does not find an old log beside a new specification.
    if (wasSplit) await write(SPEC_LOG_MARKER, notes.log).catch(() => false);
    return { written: true, historyWritten: true };
  }
  if (notes.main.length > MAX_NOTE_CHARS) throw new SpecTooLargeError('definition');
  if (notes.log.length > MAX_NOTE_CHARS) throw new SpecTooLargeError('history');
  if (specRevision(SpecificationSchema.parse({ ...checked })) !== specRevision(checked)) {
    throw new SpecTooLargeError('definition');
  }
  if (!wasSplit) {
    // From one note to two. The history first: it is not read until the definition points at it.
    if (!(await write(SPEC_LOG_MARKER, notes.log))) return { written: false, historyWritten: false };
    if (!(await write(SPEC_MARKER, notes.main))) return { written: false, historyWritten: true };
    return { written: true, historyWritten: true };
  }
  if (!(await write(SPEC_MARKER, notes.main))) return { written: false, historyWritten: false };
  // Nothing new for the second note: it is left alone.
  if (logged && same(logged, history)) return { written: true, historyWritten: true };
  try {
    return { written: true, historyWritten: await write(SPEC_LOG_MARKER, notes.log) };
  } catch (error) {
    // The act is kept: the definition carries the lines the second note lacks. Said, not thrown.
    if (error instanceof PortUnavailableError) return { written: true, historyWritten: false };
    throw error;
  }
}
