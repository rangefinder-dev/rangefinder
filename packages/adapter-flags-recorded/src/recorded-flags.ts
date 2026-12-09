import {
  FLAG_NOTE_MARKER,
  type FlagRecord,
  FlagRecordSchema,
  type FlagStep,
  MAX_FLAG_STEPS,
  RELEASE_FLAG_NOTE_MARKER,
  ReleaseFlagRecordSchema,
  RUNG_WORDS,
  type User,
} from '@rangefinder-dev/core';
import {
  type DamagedNote,
  everyNote,
  type FlagReading,
  FlagRecordFullError,
  type FlagStepInput,
  type Flags,
  keepVerified,
  NoteOfAnotherError,
  type NoteReader,
  NoteUnreadableError,
  oneAtATime,
  readStructuredNote,
  recordedFor,
  StructuredNoteTooLongError,
  structuredNoteText,
  type TrackerWriter,
} from '@rangefinder-dev/ports';

/** The one note on a slice that holds the record of its flag. */
export const FLAG_MARKER = FLAG_NOTE_MARKER;
/** The one note on a release's own issue that holds the record of its flag: a kind of its own. */
export const RELEASE_FLAG_MARKER = RELEASE_FLAG_NOTE_MARKER;
const SOURCE = 'recorded';

type Held =
  | { state: 'none' }
  | { state: 'unreadable'; on?: string | undefined; ofAnother?: string; damaged?: DamagedNote[] }
  | { state: 'read'; record: FlagRecord; damaged: DamagedNote[] };

/**
 * Flag state as people record it: each step a person says they made is kept on the slice's
 * ticket, as a note, and that record is all this knows. It talks to no flag service and switches
 * nothing. It is the stand-in until a flag service is the source of truth.
 *
 * Without a writer (writing to the tracker switched off) there is no `record` at all.
 */
export class RecordedFlags implements Flags {
  readonly #tracker: NoteReader;
  readonly #marker: string;
  readonly #release: boolean;
  readonly record?: NonNullable<Flags['record']>;

  /**
   * `kind` `release`: the record is the release flag, kept on a release's own issue under a
   * marker of its own; `tracker` and `writer` are then those of items (see `releaseFlagsOver`).
   */
  constructor(tracker: NoteReader, writer: TrackerWriter | null, kind: 'slice' | 'release' = 'slice') {
    this.#tracker = tracker;
    this.#release = kind === 'release';
    this.#marker = this.#release ? RELEASE_FLAG_MARKER : FLAG_MARKER;
    if (writer) this.record = (sliceKey, step, actor, at) => this.#record(writer, sliceKey, step, actor, at);
  }

  async read(sliceKey: string, notes?: NoteReader): Promise<FlagReading> {
    const held = await this.#held(notes ?? this.#tracker, sliceKey);
    // A record that is there and cannot be read is not "nothing recorded": the state is not known.
    // Every record unreadable, each a note that can be left alone: no step is known, the notes
    // are named, and a step can still be recorded, beside them.
    if (held.state === 'unreadable' && (held.damaged?.length ?? 0) > 0) {
      return { source: SOURCE, steps: [], damagedOn: (held.damaged ?? []).map((one) => one.on) };
    }
    if (held.state === 'unreadable') {
      return {
        source: SOURCE,
        steps: [],
        unreadable: true,
        ...(held.on ? { unreadableOn: held.on } : {}),
        ...(held.ofAnother ? { ofAnother: held.ofAnother } : {}),
      };
    }
    if (held.state === 'none') return { source: SOURCE, steps: [] };
    return {
      source: SOURCE,
      ...(held.damaged.length > 0 ? { damagedOn: held.damaged.map((one) => one.on) } : {}),
      steps: held.record.steps,
      ...(held.record.dropped > 0 ? { dropped: held.record.dropped } : {}),
    };
  }

  /**
   * A note typed over, copied from another slice or of a newer version is unreadable, not empty.
   * Where a slice shown from several stories holds a record on more than one of them, the steps
   * are those of every one, each once, in the order they were made: none is left out because
   * another story's note is newer. Past what one record holds, the oldest go, and are counted.
   */
  async #held(reader: NoteReader, sliceKey: string): Promise<Held> {
    const note = await reader.getNote(sliceKey, this.#marker);
    const every = everyNote(note);
    if (every.length === 0) return { state: 'none' };
    const records: FlagRecord[] = [];
    const damaged: DamagedNote[] = [];
    for (const one of every) {
      const parsed = this.#release
        ? ReleaseFlagRecordSchema.safeParse(readStructuredNote(one.text))
        : FlagRecordSchema.safeParse(readStructuredNote(one.text));
      const read = parsed.success
        ? {
            success: true as const,
            data: (this.#release
              ? { ...parsed.data, sliceKey: (parsed.data as { releaseKey: string }).releaseKey }
              : parsed.data) as FlagRecord,
          }
        : { success: false as const };
      if (!read.success) {
        // One of several, on a story: the others are still read, and this one is named. Alone, it is the kind.
        if (one.on !== undefined && one.id !== undefined) {
          damaged.push({ on: one.on, id: one.id });
          continue;
        }
        return { state: 'unreadable', on: one.on };
      }
      if (!recordedFor(note, sliceKey, read.data.sliceKey)) {
        return { state: 'unreadable', on: one.on ?? sliceKey, ofAnother: read.data.sliceKey };
      }
      records.push(read.data);
    }
    if (records.length === 0) return { state: 'unreadable', on: damaged[0]?.on, damaged };
    const [first, ...others] = records as [FlagRecord, ...FlagRecord[]];
    if (others.length === 0) return { state: 'read', record: first, damaged };
    const steps = [...first.steps];
    const seen = new Set(steps.map((step) => JSON.stringify(step)));
    for (const other of others) {
      for (const step of other.steps) {
        const text = JSON.stringify(step);
        if (seen.has(text)) continue;
        seen.add(text);
        steps.push(step);
      }
    }
    steps.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const over = Math.max(0, steps.length - MAX_FLAG_STEPS);
    return {
      state: 'read',
      record: {
        ...first,
        steps: steps.slice(over),
        dropped: Math.max(...records.map((record) => record.dropped)) + over,
      },
      damaged,
    };
  }

  /** The note for a record. Throws StructuredNoteTooLongError when it does not fit. */
  #text(record: FlagRecord): string {
    const last = record.steps.at(-1);
    return structuredNoteText(
      last
        ? `${this.#release ? 'Release flag' : 'Flag'} for ${record.sliceKey}: recorded as ${RUNG_WORDS[last.rung]} by ${last.by} on ${last.at.slice(0, 10)}.`
        : `${this.#release ? 'Release flag' : 'Flag'} for ${record.sliceKey}.`,
      this.#release
        ? { version: 1, releaseKey: record.sliceKey, steps: record.steps, dropped: record.dropped }
        : record,
    );
  }

  /**
   * The record with the step added. A step to `off` always goes in: turning the flag off is the
   * rollback, so the oldest steps are dropped, and counted, until it fits. Any other step is
   * refused when the record is full.
   */
  #with(held: FlagRecord | null, sliceKey: string, added: FlagStep): { record: FlagRecord; text: string } {
    let steps = [...(held?.steps ?? []), added];
    let dropped = held?.dropped ?? 0;
    const isOff = added.rung === 'off';
    if (steps.length > MAX_FLAG_STEPS) {
      if (!isOff) throw new FlagRecordFullError();
      dropped += steps.length - MAX_FLAG_STEPS;
      steps = steps.slice(-MAX_FLAG_STEPS);
    }
    for (;;) {
      const record = FlagRecordSchema.parse({ version: 1, sliceKey, steps, dropped });
      try {
        return { record, text: this.#text(record) };
      } catch (error) {
        if (!(error instanceof StructuredNoteTooLongError)) throw error;
        if (!isOff || steps.length <= 1) throw new FlagRecordFullError();
        steps = steps.slice(1);
        dropped += 1;
      }
    }
  }

  async #record(
    writer: TrackerWriter,
    sliceKey: string,
    step: FlagStepInput,
    actor: User,
    at: Date,
  ): Promise<FlagReading | null> {
    const added: FlagStep = { ...step, at: at.toISOString(), by: actor.name.slice(0, 80) };
    // This step is told from one just like it (the same person, rung and instant) by counting:
    // it is kept when there is one more of them than there was before it was first written.
    const count = (record: FlagRecord | null): number =>
      (record?.steps ?? []).filter(
        (one) =>
          one.at === added.at && one.by === added.by && one.rung === added.rung && one.note === added.note,
      ).length;
    let before: number | null = null;
    const spare: string[] = [];
    let triedBeside = false;
    const kept = await oneAtATime(`${sliceKey}\u0001${this.#marker}`, () =>
      keepVerified<FlagRecord>({
        read: async () => {
          this.#tracker.forgetNotes?.();
          const held = await this.#held(this.#tracker, sliceKey);
          if (held.state === 'unreadable' && held.ofAnother !== undefined) {
            throw new NoteOfAnotherError(this.#marker, held.on, held.ofAnother);
          }
          spare.length = 0;
          // Every record unreadable, each a note that can be left alone: this slice's goes beside them.
          const besides = held.state === 'unreadable' ? (held.damaged ?? []) : [];
          // Written beside them once and still not readable: refused in plain words, not tried again.
          if (held.state === 'unreadable' && (besides.length === 0 || triedBeside)) {
            throw new NoteUnreadableError(this.#marker, held.on);
          }
          if (held.state === 'unreadable') triedBeside = true;
          const record = held.state === 'read' ? held.record : null;
          for (const one of held.state === 'read' ? held.damaged : besides) {
            if (one.id !== undefined) spare.push(one.id);
          }
          before ??= count(record);
          return record;
        },
        write: async (held) => {
          // Written already by an earlier attempt and still there: nothing to add.
          if (count(held) > (before ?? 0)) return true;
          const { text } = this.#with(held, sliceKey, added);
          // A union: every step every story's record held is in it.
          return (
            (await writer.upsertNote(sliceKey, { marker: this.#marker, text, actor, union: true, spare })) !==
            null
          );
        },
        holds: (back) => count(back) > (before ?? 0),
      }),
    );
    if (kept === null) return null;
    return { source: SOURCE, steps: kept.steps, ...(kept.dropped > 0 ? { dropped: kept.dropped } : {}) };
  }
}

/**
 * Reads and writes of a tracker's ITEM notes (a release's own issue) in the shape the recorded
 * flags want. The release flag is kept on the release's issue, never on a slice's ticket.
 */
export function releaseFlagsOver(
  tracker: { getItemNote?: (key: string, marker: string) => Promise<ReadNoteLike | null> | undefined },
  writer: Pick<TrackerWriter, 'upsertItemNote'> | null,
): RecordedFlags | null {
  const get = tracker.getItemNote;
  if (!get) return null;
  const reader: NoteReader = {
    getNote: async (key, marker) => {
      const found = await get.call(tracker, key, marker);
      return found ? { text: found.text, by: found.by ?? null } : null;
    },
  };
  const upsert = writer?.upsertItemNote;
  const items = upsert
    ? ({
        upsertNote: (key: string, input: { marker: string; text: string; actor: User }) =>
          upsert.call(writer, key, { marker: input.marker, text: input.text, actor: input.actor }),
      } as unknown as TrackerWriter)
    : null;
  return new RecordedFlags(reader, items, 'release');
}

interface ReadNoteLike {
  text: string;
  by?: string | null | undefined;
}
