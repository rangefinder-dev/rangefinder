import type { Deps } from '@rangefinder-dev/compose';
import {
  applyFlagNameAct,
  brief,
  FLAG_NAME_MARKER,
  type FlagNameAct,
  type FlagNameNote,
  FlagNameNoteSchema,
  flagNameNoteLines,
  planHash,
  type Slice,
  type SliceFlagName,
  sliceFlagName,
  type User,
} from '@rangefinder-dev/core';
import {
  everyNote,
  newestReadable,
  oneAtATime,
  readStructuredNote,
  recordedFor,
  structuredNoteText,
  type Tracker,
} from '@rangefinder-dev/ports';
import { PLAN_APPROVAL_MARKER, readStoredPlan } from './plan-page.js';

/*
 * The flag's one name: from the approved plan where it gives one, else from a small note a
 * person records on the slice's ticket (`flag-name`). Read from the plan note, the approval note
 * and that note: three notes of the one ticket, which a reader that reads a ticket once serves
 * from one listing of its comments.
 */

/** The notes the name is read from, for a reader that asks for a ticket's notes together. */
export const FLAG_NAME_MARKERS = ['plan', PLAN_APPROVAL_MARKER, FLAG_NAME_MARKER];

export const FLAG_NAME_UNREADABLE =
  'There is a note of the flag’s name on the ticket that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, nothing is written over it, and no recorded name is shown.';

const parse = (text: string): FlagNameNote | null => {
  const read = FlagNameNoteSchema.safeParse(readStructuredNote(text));
  return read.success ? read.data : null;
};

export interface FlagNameRead {
  said: SliceFlagName;
  note: FlagNameNote | null;
  /** Notes of the kind that do not read, where the tracker knows each by an id: a write goes beside them. */
  spare: string[];
  /** A note is there that cannot be read and cannot be spared: recording is refused. */
  blocked: boolean;
  problem: string | null;
}

/** The slice's flag name, with where it comes from and what to point out. Reads only. */
export async function readFlagName(
  reader: Pick<Tracker, 'getNote'>,
  slice: Pick<Slice, 'key'>,
): Promise<FlagNameRead> {
  const [{ stored }, approvalNote, held] = await Promise.all([
    readStoredPlan({ tracker: reader as Tracker }, slice),
    reader.getNote(slice.key, PLAN_APPROVAL_MARKER),
    reader.getNote(slice.key, FLAG_NAME_MARKER),
  ]);
  const picked = newestReadable(held, (text) => parse(text) !== null);
  const spare = picked.damaged.map((one) => one.id);
  let note = picked.note ? parse(picked.note.text) : null;
  let blocked = false;
  let problem = picked.damaged.length > 0 ? FLAG_NAME_UNREADABLE : null;
  if (picked.note && (!note || !recordedFor(picked.note, slice.key, note.sliceKey))) {
    note = null;
    blocked = true;
    problem = FLAG_NAME_UNREADABLE;
  }
  const planName = stored?.plan.flag?.name ?? null;
  // An approval is of one plan, by its hash: only an approval of the plan kept now counts.
  const hash = stored ? planHash(stored.plan) : null;
  const approved =
    hash !== null &&
    everyNote(approvalNote).some((one) => one.text.match(/^Plan ([0-9a-f]{64}) approved\b/)?.[1] === hash);
  return {
    said: sliceFlagName({
      plan: planName === null ? null : { name: brief(planName, 200), approved },
      recorded: note ? { name: note.name, by: note.by } : null,
    }),
    note,
    spare,
    blocked,
    problem,
  };
}

export class FlagNameError extends Error {
  constructor(
    readonly code: 'writes_off' | 'slice_not_found' | 'note_unreadable' | 'refused' | 'not_kept',
    readonly reason?: string,
  ) {
    super(code);
    this.name = 'FlagNameError';
  }
}

/** One person's explicit act: the slice's flag is named so. A small note of its own kind. */
export async function recordFlagName(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  slice: Pick<Slice, 'key'>,
  act: FlagNameAct,
  user: User,
): Promise<{ did: string; dropped: boolean }> {
  const writer = deps.trackerWriter;
  if (!writer) throw new FlagNameError('writes_off');
  return oneAtATime(`${FLAG_NAME_MARKER}\u0001${slice.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const read = await readFlagName(deps.tracker, slice);
    if (read.blocked) throw new FlagNameError('note_unreadable', read.problem ?? FLAG_NAME_UNREADABLE);
    const done = applyFlagNameAct(read.note, read.note?.sliceKey ?? slice.key, act, {
      by: brief(user.name, 80) || 'a signed-in person',
      at: deps.clock.now().toISOString(),
    });
    if (!done.ok) throw new FlagNameError('refused', done.reason);
    const words = flagNameNoteLines(done.note);
    let written: unknown;
    try {
      written = await writer.upsertNote(slice.key, {
        marker: FLAG_NAME_MARKER,
        text: structuredNoteText(words.summary, done.note, words.more),
        actor: user,
        ...(read.spare.length > 0 ? { spare: read.spare } : {}),
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new FlagNameError('slice_not_found');
    const back = await readFlagName(deps.tracker, slice);
    if (back.note?.at !== done.note.at || back.note.name !== done.note.name) {
      throw new FlagNameError(
        'not_kept',
        'The name could not be read back from the ticket as it was written. Read the page again before trying once more.',
      );
    }
    return { did: done.did, dropped: done.dropped };
  });
}
