import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  EXPLORATORY_VERSION,
  type ExploratoryNote,
  ExploratoryNoteSchema,
  type ExploratoryRecord,
  type ExploratoryRequest,
  exploratoryTimeSaid,
  type Slice,
  type User,
} from '@rangefinder-dev/core';
import {
  type NoteReader,
  newestReadable,
  oneAtATime,
  readStructuredNote,
  recordedFor,
  structuredNoteText,
} from '@rangefinder-dev/ports';
import { recordGate } from './gate-log.js';

/*
 * The tester's exploratory time: how long a person explored a slice by hand, beyond its examples,
 * and a line on what they looked at. A note of its own kind on the slice's ticket, written through
 * the same writer as every other note (so only where tracker.writes is on, and in the name of the
 * person who acted). A later record takes the place of an earlier one; each is in the gate log.
 * It advises whoever decides on a release: nothing reads it to gate, place or count anything.
 */

export const EXPLORATORY_MARKER = 'proof-exploratory';

const UNREADABLE =
  'There is a note of exploratory time on this ticket that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, and nothing is written over it.';
const OF_ANOTHER =
  'The note of exploratory time on this ticket names another slice, so it is not this slice’s. It is left as it is, and nothing is written over it.';

/** Why the exploratory time could not be recorded. The caller says it in the words of the page. */
export class ExploratoryNoteError extends Error {
  constructor(
    readonly code: 'slice_not_found' | 'writes_off' | 'note_unreadable' | 'not_kept',
    readonly status: 404 | 409 | 502,
    readonly reason?: string,
  ) {
    super(code);
    this.name = 'ExploratoryNoteError';
  }
}

const parse = (text: string): ExploratoryNote | null => {
  const read = ExploratoryNoteSchema.safeParse(readStructuredNote(text));
  return read.success ? read.data : null;
};

interface Kept {
  note: ExploratoryNote | null;
  problem: string | null;
  spare: string[];
  blocked: boolean;
}

async function readKept(reader: NoteReader, sliceKey: string): Promise<Kept> {
  const picked = newestReadable(
    await reader.getNote(sliceKey, EXPLORATORY_MARKER),
    (text) => parse(text) !== null,
  );
  const spare = picked.damaged.map((one) => one.id);
  const problem = picked.damaged.length > 0 ? UNREADABLE : null;
  if (!picked.note) return { note: null, problem, spare, blocked: false };
  const note = parse(picked.note.text);
  if (!note) return { note: null, problem: UNREADABLE, spare, blocked: true };
  if (!recordedFor(picked.note, sliceKey, note.sliceKey)) {
    return { note: null, problem: OF_ANOTHER, spare, blocked: true };
  }
  return { note, problem, spare, blocked: false };
}

async function sliceOrFail(deps: Pick<Deps, 'tracker'>, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new ExploratoryNoteError('slice_not_found', 404);
  return slice;
}

/**
 * What a slice's ticket holds of the exploratory time, for its Proof page. A note that is there
 * and cannot be read is said to be so and never taken as empty.
 */
export async function readExploratoryNote(
  reader: NoteReader,
  sliceKey: string,
): Promise<{ record: ExploratoryRecord | null; problem: string | null }> {
  const kept = await readKept(reader, sliceKey);
  return {
    record: kept.note
      ? { minutes: kept.note.minutes, line: kept.note.line, by: kept.note.by, at: kept.note.at }
      : null,
    problem: kept.problem,
  };
}

/**
 * One person's explicit act: this is the time spent exploring the slice by hand. Replaces the
 * slice's note of this kind. A note that cannot be read is never written over: where the tracker
 * can tell it apart the new one goes beside it, and otherwise the act is refused.
 */
export async function writeExploratory(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string,
  request: ExploratoryRequest,
  user: User,
): Promise<void> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = deps.trackerWriter;
  if (!writer) throw new ExploratoryNoteError('writes_off', 409);
  return oneAtATime(`${EXPLORATORY_MARKER}\u0001${slice.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const kept = await readKept(deps.tracker, slice.key);
    if (kept.blocked) throw new ExploratoryNoteError('note_unreadable', 409, kept.problem ?? UNREADABLE);
    const by = brief(user.name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), 80) || 'a signed-in person';
    const note: ExploratoryNote = ExploratoryNoteSchema.parse({
      version: EXPLORATORY_VERSION,
      sliceKey: kept.note?.sliceKey ?? slice.key,
      minutes: request.minutes,
      line: request.line.trim(),
      by,
      at: deps.clock.now().toISOString(),
    });
    let written: Awaited<ReturnType<typeof writer.upsertNote>>;
    try {
      written = await writer.upsertNote(slice.key, {
        marker: EXPLORATORY_MARKER,
        text: structuredNoteText(
          `Exploratory time: ${exploratoryTimeSaid(note.minutes)}.${note.line === '' ? '' : ` ${note.line}`} (${note.by}, ${note.at.slice(0, 10)})`,
          note,
          [],
        ),
        actor: user,
        ...(kept.spare.length > 0 ? { spare: kept.spare } : {}),
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new ExploratoryNoteError('slice_not_found', 404);
    // What is answered is what the ticket now holds; and it must be this act's.
    const back = await readKept(deps.tracker, slice.key);
    if (back.note?.minutes !== note.minutes || back.note.at !== note.at) {
      throw new ExploratoryNoteError(
        'not_kept',
        502,
        'The exploratory time could not be read back from the ticket as it was written. Read the page again before trying once more.',
      );
    }
    await recordGate(
      deps,
      slice.key,
      `Exploratory time recorded: ${exploratoryTimeSaid(note.minutes)}`,
      user,
    );
  });
}
