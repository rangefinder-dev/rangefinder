import { type Specification, SpecificationSchema, specRevision, type User } from '@rangefinder-dev/core';
import { MAX_NOTE_CHARS, plainText, type Tracker, type TrackerWriter } from '@rangefinder-dev/ports';

/*
 * Where a specification is kept: on the slice's own ticket, as two of Rangefinder's notes, each
 * under a marker that carries the version of its shape. Rangefinder keeps none of it itself.
 *
 * - the definition: the examples, what is out of scope, the questions, the tester's statement and
 *   any session now open;
 * - the history: the decision log and the sessions held.
 *
 * Two notes and not one so that a long history does not use up the room of the definition. A note
 * is read back only through `Tracker.getNote`, which hands back only what the writer wrote: words
 * anyone else leaves on the ticket are never read as a specification, whatever they look like.
 */

export const SPEC_MARKER = 'specification-v1';
export const SPEC_LOG_MARKER = 'specification-log-v1';

/** A specification that would not fit its note. It is refused whole: half a specification misleads. */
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

/** Compact, and with every character a tracker would tidy away written as an escape, as a plan is kept. */
const noteText = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

/** The two notes' words for a specification. */
export function specNotes(spec: Specification): { main: string; log: string } {
  const { decisions, sessions, ...definition } = spec;
  return {
    main: noteText(definition),
    log: noteText({ version: spec.version, sliceKey: spec.sliceKey, decisions, sessions }),
  };
}

const DefinitionSchema = SpecificationSchema.omit({ decisions: true, sessions: true });
const HistorySchema = SpecificationSchema.pick({
  version: true,
  sliceKey: true,
  decisions: true,
  sessions: true,
});

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export type KeptSpecification =
  /** The slice has no specification (or is not there to be seen). */
  | { state: 'none' }
  /** There is a note under the marker, and it does not read as a specification for this slice. */
  | { state: 'unreadable' }
  | {
      state: 'kept';
      spec: Specification;
      /** Set when the history could not be read: the definition stands, with an empty history. */
      logUnreadable?: true;
    };

/**
 * The specification kept on a slice. Never throws on what is stored: a note someone has edited
 * into something else is "unreadable", not a failure. Rejects only as the tracker does.
 */
export async function readSpecification(
  tracker: Pick<Tracker, 'getNote'>,
  sliceKey: string,
  options: { history?: boolean } = {},
): Promise<KeptSpecification> {
  const note = await tracker.getNote(sliceKey, SPEC_MARKER);
  if (!note) return { state: 'none' };
  const definition = DefinitionSchema.safeParse(parse(note.text));
  if (!definition.success || definition.data.sliceKey !== sliceKey) return { state: 'unreadable' };
  const empty: Specification = { ...definition.data, decisions: [], sessions: [] };
  // Whoever only wants the examples does not pay for a second reading of the ticket.
  if (options.history === false) return { state: 'kept', spec: empty };
  const logNote = await tracker.getNote(sliceKey, SPEC_LOG_MARKER);
  if (!logNote) return { state: 'kept', spec: empty };
  const history = HistorySchema.safeParse(parse(logNote.text));
  if (!history.success || history.data.sliceKey !== sliceKey) {
    return { state: 'kept', spec: empty, logUnreadable: true };
  }
  return {
    state: 'kept',
    spec: { ...definition.data, decisions: history.data.decisions, sessions: history.data.sessions },
  };
}

/**
 * Writes the specification to the slice's ticket, for the person who acted. Only the note that
 * differs from `previous` is written (both, when there is no `previous` or `all` is set). Checked
 * before anything is written: one that would not fit, or would not read back as itself, is refused
 * and the ticket is left as it was. False when the slice is not there to be written to.
 */
export async function keepSpecification(
  writer: Pick<TrackerWriter, 'upsertNote'>,
  sliceKey: string,
  spec: Specification,
  previous: Specification | null,
  actor: User,
  options: { all?: boolean } = {},
): Promise<boolean> {
  const checked = SpecificationSchema.parse(spec);
  const notes = specNotes(checked);
  if (notes.main.length > MAX_NOTE_CHARS) throw new SpecTooLargeError('definition');
  if (notes.log.length > MAX_NOTE_CHARS) throw new SpecTooLargeError('history');
  // What the tracker's own tidying would leave must still be this specification.
  const back = {
    ...(parse(plainText(notes.main)) as object),
    ...(parse(plainText(notes.log)) as object),
  };
  const read = SpecificationSchema.safeParse(back);
  if (!read.success || specRevision(read.data) !== specRevision(checked)) {
    throw new SpecTooLargeError('definition');
  }
  const before = previous && !options.all ? specNotes(previous) : null;
  const hasHistory = checked.decisions.length > 0 || checked.sessions.length > 0;
  // The history first: a decision that is recorded while its question still reads as open is put
  // right by doing the act again; a question that reads as answered by a decision nobody can find is not.
  if (before ? before.log !== notes.log : hasHistory || options.all === true) {
    const kept = await writer.upsertNote(sliceKey, { marker: SPEC_LOG_MARKER, text: notes.log, actor });
    if (!kept) return false;
  }
  if (!before || before.main !== notes.main) {
    const kept = await writer.upsertNote(sliceKey, { marker: SPEC_MARKER, text: notes.main, actor });
    if (!kept) return false;
  }
  return true;
}
