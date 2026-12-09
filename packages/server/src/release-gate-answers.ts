import type { Deps } from '@rangefinder-dev/compose';
import {
  MAX_RELEASE_GATE_ANSWERS,
  RELEASE_GATE_ANSWER_MARKER,
  type ReleaseGateAnswer,
  ReleaseGateAnswersNoteSchema,
  type User,
} from '@rangefinder-dev/core';
import {
  keepVerified,
  NoteNotKeptError,
  NoteUnreadableError,
  oneAtATime,
  PortUnavailableError,
  readStructuredNote,
  StructuredNoteTooLongError,
  structuredNoteText,
} from '@rangefinder-dev/ports';
import { ReleaseRequestError } from './proof.js';

// Every word of a gate comment given on a release (a step of its flag, the decision to release)
// is kept in a note of its own kind on the release's own issue. The decision note and the flag's
// record are not changed for it. When room runs out the oldest answers go, and are counted:
// what is let go is said on the page and in the gate log, never silent.

export interface HeldAnswers {
  answers: ReleaseGateAnswer[];
  dropped: number;
  unreadable: boolean;
}

export async function readReleaseGateAnswers(
  deps: Pick<Deps, 'tracker'>,
  releaseKey: string,
): Promise<HeldAnswers> {
  const note = await deps.tracker.getItemNote?.(releaseKey, RELEASE_GATE_ANSWER_MARKER);
  if (!note) return { answers: [], dropped: 0, unreadable: false };
  const parsed = ReleaseGateAnswersNoteSchema.safeParse(readStructuredNote(note.text));
  if (!parsed.success || parsed.data.releaseKey !== releaseKey) {
    return { answers: [], dropped: 0, unreadable: true };
  }
  return { answers: parsed.data.answers, dropped: parsed.data.dropped ?? 0, unreadable: false };
}

/**
 * Keeps one answer, whole, before the act it answers. Returns how many older answers were let go
 * to make room (0 when none). Refuses, with nothing written, where the note cannot be read or kept.
 */
export async function keepReleaseGateAnswer(
  deps: Pick<Deps, 'tracker' | 'trackerWriter'>,
  releaseKey: string,
  answer: ReleaseGateAnswer,
  actor: User,
): Promise<number> {
  const writer = deps.trackerWriter;
  if (!writer?.upsertItemNote || !deps.tracker.getItemNote) throw new ReleaseRequestError('writes_off', 409);
  let letGo = 0;
  try {
    await oneAtATime(`${releaseKey}\u0001${RELEASE_GATE_ANSWER_MARKER}`, () =>
      keepVerified<HeldAnswers>({
        read: async () => {
          deps.tracker.forgetNotes?.();
          const held = await readReleaseGateAnswers(deps, releaseKey);
          if (held.unreadable) throw new NoteUnreadableError(RELEASE_GATE_ANSWER_MARKER, releaseKey);
          return held;
        },
        write: async (held) => {
          let answers = [...(held?.answers ?? []), answer];
          let dropped = held?.dropped ?? 0;
          letGo = 0;
          for (;;) {
            while (answers.length > MAX_RELEASE_GATE_ANSWERS) {
              answers = answers.slice(1);
              dropped += 1;
              letGo += 1;
            }
            try {
              const text = structuredNoteText(
                `Gate answers on release ${releaseKey}: the newest by ${answer.by} on ${answer.at.slice(0, 10)}.`,
                { version: 1, releaseKey, answers, ...(dropped > 0 ? { dropped } : {}) },
              );
              return (
                (await writer.upsertItemNote?.(releaseKey, {
                  marker: RELEASE_GATE_ANSWER_MARKER,
                  text,
                  actor,
                })) !== null
              );
            } catch (error) {
              if (!(error instanceof StructuredNoteTooLongError) || answers.length <= 1) throw error;
              answers = answers.slice(1);
              dropped += 1;
              letGo += 1;
            }
          }
        },
        holds: (back) =>
          (back?.answers ?? []).some(
            (one) => one.at === answer.at && one.email.toLowerCase() === answer.email.toLowerCase(),
          ),
      }),
    );
  } catch (error) {
    if (error instanceof NoteNotKeptError) throw new ReleaseRequestError('not_kept', 502);
    if (error instanceof NoteUnreadableError) throw new ReleaseRequestError('note_unreadable', 409);
    if (error instanceof PortUnavailableError) throw new ReleaseRequestError('not_kept', 502);
    throw error;
  }
  return letGo;
}
