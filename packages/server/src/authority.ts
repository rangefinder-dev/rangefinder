import type { Deps } from '@rangefinder-dev/compose';
import {
  AUTHORITY_MARKER,
  type AuthorityAct,
  type AuthorityNote,
  AuthorityNoteSchema,
  applyAuthorityAct,
  authorityAdvice,
  authorityNoteLines,
  brief,
  type Slice,
  type SliceAuthority,
  sliceStage,
  type User,
} from '@rangefinder-dev/core';
import {
  newestReadable,
  oneAtATime,
  readStructuredNote,
  recordedFor,
  structuredNoteText,
} from '@rangefinder-dev/ports';
import { recordGate } from './gate-log.js';

/*
 * Authority at commitment: a small note of its own kind (`authority`) on the slice's ticket, in
 * a sentence each: what the slice owner settles alone, what goes up, and the real decider. Written
 * only by a signed-in person's explicit act. A note that cannot be read (damaged, or written by a
 * newer version) is never written over. Advice only.
 */

export const AUTHORITY_UNREADABLE =
  'There is a note of the authority agreed at commitment on the ticket that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, nothing is written over it, and none is shown.';

export class AuthorityError extends Error {
  constructor(
    readonly code: 'writes_off' | 'slice_not_found' | 'note_unreadable' | 'refused' | 'not_kept',
    readonly reason?: string,
  ) {
    super(code);
    this.name = 'AuthorityError';
  }
}

async function sliceOrFail(deps: Pick<Deps, 'tracker'>, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new AuthorityError('slice_not_found');
  return slice;
}

const parse = (text: string): AuthorityNote | null => {
  const read = AuthorityNoteSchema.safeParse(readStructuredNote(text));
  return read.success ? read.data : null;
};

interface Held {
  note: AuthorityNote | null;
  /** Notes of the kind that do not read, where the tracker knows each by an id: a write goes beside them. */
  spare: string[];
  blocked: boolean;
  problem: string | null;
}

async function readHeld(deps: Pick<Deps, 'tracker'>, slice: Pick<Slice, 'key'>): Promise<Held> {
  const held = await deps.tracker.getNote(slice.key, AUTHORITY_MARKER);
  const picked = newestReadable(held, (text) => parse(text) !== null);
  let note = picked.note ? parse(picked.note.text) : null;
  let blocked = false;
  let problem = picked.damaged.length > 0 ? AUTHORITY_UNREADABLE : null;
  if (picked.note && (!note || !recordedFor(picked.note, slice.key, note.sliceKey))) {
    note = null;
    blocked = true;
    problem = AUTHORITY_UNREADABLE;
  }
  return { note, spare: picked.damaged.map((one) => one.id), blocked, problem };
}

/** What a slice's page shows of its authority note, and the advice where the setting is on. Reads only. */
export async function readAuthority(deps: Deps, sliceKey: string): Promise<SliceAuthority> {
  const slice = await sliceOrFail(deps, sliceKey);
  const held = await readHeld(deps, slice);
  return {
    canWrite: deps.trackerWriter !== null,
    note: held.note,
    // With a note that could not be read, it is not known that none is recorded: no advice.
    advice:
      held.problem !== null
        ? []
        : authorityAdvice({
            on: deps.config.specify?.authorityAtCommitment === true,
            stage: sliceStage(slice.stage),
            recorded: held.note !== null,
          }),
    notices: held.problem ? [held.problem] : [],
  };
}

/** One person's explicit act. Replaces the note, keeping the last few versions before it. */
export async function recordAuthority(
  deps: Deps,
  sliceKey: string,
  act: AuthorityAct,
  user: User,
): Promise<SliceAuthority> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = deps.trackerWriter;
  if (!writer) throw new AuthorityError('writes_off');
  await oneAtATime(`${AUTHORITY_MARKER}\u0001${slice.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const held = await readHeld(deps, slice);
    if (held.blocked) throw new AuthorityError('note_unreadable', held.problem ?? AUTHORITY_UNREADABLE);
    const done = applyAuthorityAct(held.note, held.note?.sliceKey ?? slice.key, act, {
      by: brief(user.name, 80) || 'a signed-in person',
      at: deps.clock.now().toISOString(),
    });
    if (!done.ok) throw new AuthorityError('refused', done.reason);
    const words = authorityNoteLines(done.note);
    let written: unknown;
    try {
      written = await writer.upsertNote(slice.key, {
        marker: AUTHORITY_MARKER,
        text: structuredNoteText(words.summary, done.note, words.more),
        actor: user,
        ...(held.spare.length > 0 ? { spare: held.spare } : {}),
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new AuthorityError('slice_not_found');
    const back = await readHeld(deps, slice);
    if (back.note?.at !== done.note.at || back.note.decider !== done.note.decider) {
      throw new AuthorityError(
        'not_kept',
        'The note could not be read back from the ticket as it was written. Read the page again before trying once more.',
      );
    }
    await recordGate(deps, slice.key, `Authority: ${brief(done.did, 200)}`, user);
  });
  return readAuthority(deps, slice.key);
}
