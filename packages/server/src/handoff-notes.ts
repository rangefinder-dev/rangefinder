import type { Deps } from '@rangefinder-dev/compose';
import {
  addHandoffLine,
  HANDOFF_MARKER,
  type HandoffLine,
  type HandoffRecord,
  HandoffRecordSchema,
  handoffLineWords,
  type User,
} from '@rangefinder-dev/core';
import {
  type DamagedNote,
  everyNote,
  keepVerified,
  NoteOfAnotherError,
  type NoteReader,
  NoteUnreadableError,
  oneAtATime,
  readStructuredNote,
  recordedFor,
  StructuredNoteTooLongError,
  structuredNoteText,
} from '@rangefinder-dev/ports';

/*
 * The note of hand-offs: dated lines on the slice's ticket, only ever added to, readable there.
 * It follows the rules every note does: written only for a signed-in person's explicit act; for a
 * slice shown from several stories, kept on the story the slice is shown under and read as the
 * union of every counted note of the kind; a note that cannot be read (damaged, or of a newer
 * version) is never written over; a whole note that names another slice is not counted and not
 * written over; a comment by another account is not a note (the tracker adapter answers only
 * with notes its own account wrote).
 */

export type HeldHandoff =
  | { state: 'none' }
  | { state: 'unreadable'; on?: string | undefined; ofAnother?: string; damaged?: DamagedNote[] }
  | { state: 'read'; record: HandoffRecord; damaged: DamagedNote[] };

/** What the note holds now, from the reader's one reading of the slice's notes. */
export async function readHandoff(reader: NoteReader, sliceKey: string): Promise<HeldHandoff> {
  const note = await reader.getNote(sliceKey, HANDOFF_MARKER);
  const every = everyNote(note);
  if (every.length === 0) return { state: 'none' };
  const records: HandoffRecord[] = [];
  const damaged: DamagedNote[] = [];
  for (const one of every) {
    const read = HandoffRecordSchema.safeParse(readStructuredNote(one.text));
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
  const [first, ...others] = records as [HandoffRecord, ...HandoffRecord[]];
  if (others.length === 0) return { state: 'read', record: first, damaged };
  // Several stories: every line any of them holds, each once, in the order they were made.
  const seen = new Set<string>();
  const lines: HandoffLine[] = [];
  for (const record of records) {
    for (const one of record.lines) {
      const text = JSON.stringify(one);
      if (seen.has(text)) continue;
      seen.add(text);
      lines.push(one);
    }
  }
  lines.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const over = Math.max(0, lines.length - 40);
  return {
    state: 'read',
    record: {
      ...first,
      lines: lines.slice(over),
      dropped: Math.max(...records.map((record) => record.dropped ?? 0)) + over || undefined,
    } as HandoffRecord,
    damaged,
  };
}

const wordsOf = (record: HandoffRecord): { summary: string; more: string[] } => {
  const last = record.lines.at(-1);
  return {
    summary: last
      ? `Hand-offs to an agent for ${record.sliceKey}: ${record.lines.length} lines${record.dropped ? ` (${record.dropped} older not kept)` : ''}. The last: ${handoffLineWords(last)}`
      : `Hand-offs to an agent for ${record.sliceKey}.`,
    more: record.lines.map(handoffLineWords),
  };
};

/** The note for a record, the oldest lines let go (and counted) until it fits in one comment. */
function fitted(record: HandoffRecord): { record: HandoffRecord; text: string } {
  let current = record;
  for (;;) {
    try {
      const { summary, more } = wordsOf(current);
      return { record: current, text: structuredNoteText(summary, current, more) };
    } catch (error) {
      if (!(error instanceof StructuredNoteTooLongError) || current.lines.length <= 1) throw error;
      current = { ...current, lines: current.lines.slice(1), dropped: (current.dropped ?? 0) + 1 };
    }
  }
}

type WriteDeps = Pick<Deps, 'tracker' | 'trackerWriter'>;

/**
 * Adds one line, for a signed-in person's explicit act. Answers with the record as it then
 * stands; null when the slice is not there. Rejects with NoteUnreadableError (or NoteOfAnotherError)
 * where a note is there that cannot be read, and with NoteNotKeptError when the line did not stay.
 */
export async function appendHandoff(
  deps: WriteDeps,
  sliceKey: string,
  added: HandoffLine,
  actor: User,
): Promise<HandoffRecord | null> {
  const writer = deps.trackerWriter;
  if (!writer) return null;
  const mine = JSON.stringify(added);
  const count = (record: HandoffRecord | null): number =>
    (record?.lines ?? []).filter((one) => JSON.stringify(one) === mine).length;
  let before: number | null = null;
  const spare: string[] = [];
  let triedBeside = false;
  const kept = await oneAtATime(`${sliceKey}\u0001${HANDOFF_MARKER}`, () =>
    keepVerified<HandoffRecord>({
      read: async () => {
        deps.tracker.forgetNotes?.();
        const held = await readHandoff(deps.tracker, sliceKey);
        if (held.state === 'unreadable' && held.ofAnother !== undefined) {
          throw new NoteOfAnotherError(HANDOFF_MARKER, held.on, held.ofAnother);
        }
        spare.length = 0;
        // Every record unreadable, each a note that can be left alone: this slice's goes beside them.
        const besides = held.state === 'unreadable' ? (held.damaged ?? []) : [];
        if (held.state === 'unreadable' && (besides.length === 0 || triedBeside)) {
          throw new NoteUnreadableError(HANDOFF_MARKER, held.on);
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
        const { text } = fitted(addHandoffLine(held, sliceKey, added));
        return (
          (await writer.upsertNote(sliceKey, { marker: HANDOFF_MARKER, text, actor, union: true, spare })) !==
          null
        );
      },
      holds: (back) => count(back) > (before ?? 0),
    }),
  );
  return kept;
}
