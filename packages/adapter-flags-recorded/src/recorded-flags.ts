import {
  FLAG_NOTE_MARKER,
  type FlagRecord,
  FlagRecordSchema,
  type FlagStep,
  MAX_FLAG_STEPS,
  RUNG_WORDS,
  type User,
} from '@rangefinder-dev/core';
import {
  type FlagReading,
  FlagRecordFullError,
  type FlagStepInput,
  type Flags,
  readStructuredNote,
  StructuredNoteTooLongError,
  structuredNoteText,
  type Tracker,
  type TrackerWriter,
} from '@rangefinder-dev/ports';

/** The one note on a slice that holds the record of its flag. */
export const FLAG_MARKER = FLAG_NOTE_MARKER;
const SOURCE = 'recorded';

/**
 * Flag state as people record it: each step a person says they made is kept on the slice's
 * ticket, as a note, and that record is all this knows. It talks to no flag service and switches
 * nothing. It is the stand-in until a flag service is the source of truth.
 *
 * Without a writer (writing to the tracker switched off) there is no `record` at all.
 */
export class RecordedFlags implements Flags {
  readonly #tracker: Pick<Tracker, 'getNote'>;
  readonly record?: NonNullable<Flags['record']>;

  constructor(tracker: Pick<Tracker, 'getNote'>, writer: TrackerWriter | null) {
    this.#tracker = tracker;
    if (writer) this.record = (sliceKey, step, actor, at) => this.#record(writer, sliceKey, step, actor, at);
  }

  async read(sliceKey: string): Promise<FlagReading> {
    return { source: SOURCE, steps: await this.#steps(sliceKey) };
  }

  /** A note typed over, or copied from another slice, is not a record of this slice's flag. */
  async #steps(sliceKey: string): Promise<FlagStep[]> {
    const note = await this.#tracker.getNote(sliceKey, FLAG_MARKER);
    if (!note) return [];
    const read = FlagRecordSchema.safeParse(readStructuredNote(note.text));
    return read.success && read.data.sliceKey === sliceKey ? read.data.steps : [];
  }

  async #record(
    writer: TrackerWriter,
    sliceKey: string,
    step: FlagStepInput,
    actor: User,
    at: Date,
  ): Promise<FlagReading | null> {
    const held = await this.#steps(sliceKey);
    if (held.length >= MAX_FLAG_STEPS) throw new FlagRecordFullError();
    const added: FlagStep = { ...step, at: at.toISOString(), by: actor.name.slice(0, 80) };
    const record: FlagRecord = FlagRecordSchema.parse({ version: 1, sliceKey, steps: [...held, added] });
    let text: string;
    try {
      text = structuredNoteText(
        `Flag for ${sliceKey}: recorded as ${RUNG_WORDS[added.rung]} by ${added.by} on ${added.at.slice(0, 10)}.`,
        record,
      );
    } catch (error) {
      if (error instanceof StructuredNoteTooLongError) throw new FlagRecordFullError();
      throw error;
    }
    const written = await writer.upsertNote(sliceKey, { marker: FLAG_MARKER, text, actor });
    return written === null ? null : { source: SOURCE, steps: record.steps };
  }
}
