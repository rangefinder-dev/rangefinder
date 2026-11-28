import { z } from 'zod';
import { RungSchema } from './flags.js';
import { GateIdSchema, MAX_BROKEN_GATES, MAX_GATE_COMMENT } from './gates.js';
import { MAX_VERSION_NAME, VERSION_ID } from './release.js';

/**
 * A gate answer: the whole comment a person gave when an act that is not a move broke a gate (a
 * release owner's decision to release, a step of the flag), kept in a note of its own kind beside
 * the act's own note. The decision note and the flag note are not changed for it: they are what
 * they always were, so a Rangefinder from before gate answers reads them as before, and passes
 * over this kind, whose marker it does not know.
 *
 * Schemas and types only, so a browser can load this.
 */

/** The note on a slice that holds its gate answers. */
export const GATE_ANSWER_MARKER = 'gate-answer';
/** How many answers one note keeps. Past it the oldest go, and are counted. */
export const MAX_GATE_ANSWERS = 12;
/** The most a note may hold and still be read. */
export const MAX_GATE_ANSWERS_READ = 100;

/** The act an answer was given with: enough to find it again, and no more. */
export const GateAnswerActSchema = z.discriminatedUnion('kind', [
  /** The decision for this release recorded at this moment by whoever the answer names. */
  z.strictObject({
    kind: z.literal('release-decision'),
    release: z.string().min(1).max(MAX_VERSION_NAME),
    versionId: z.string().regex(VERSION_ID),
    at: z.iso.datetime(),
  }),
  /** The step of the slice's flag onto this rung recorded at this moment. */
  z.strictObject({ kind: z.literal('flag-step'), rung: RungSchema, at: z.iso.datetime() }),
]);
export type GateAnswerAct = z.infer<typeof GateAnswerActSchema>;

export const GateAnswerSchema = z.strictObject({
  act: GateAnswerActSchema,
  /** The gates the comment answers, by id. */
  gates: z.array(GateIdSchema).min(1).max(MAX_BROKEN_GATES),
  /** The slices it was about: those that broke the gate. */
  slices: z.array(z.string().min(1).max(100)).min(1).max(30),
  /** Every word the person gave. Never cut. */
  comment: z.string().min(1).max(MAX_GATE_COMMENT),
  /** Who answered: from their sign-in, never from what they sent. */
  by: z.string().min(1).max(80),
  email: z.email().max(254),
  at: z.iso.datetime(),
});
export type GateAnswer = z.infer<typeof GateAnswerSchema>;

export const GateAnswersNoteSchema = z.strictObject({
  version: z.literal(1),
  sliceKey: z.string().min(1).max(100),
  /** Oldest first. */
  answers: z.array(GateAnswerSchema).max(MAX_GATE_ANSWERS_READ),
  /** How many older answers have been let go to stay within the note's bounds. Left out when none. */
  dropped: z.number().int().min(1).max(1_000_000).optional(),
});
export type GateAnswersNote = z.infer<typeof GateAnswersNoteSchema>;

/** Whether an answer is the one given with this release decision. */
export function answersDecision(
  answer: GateAnswer,
  decision: { versionId: string; at: string; email: string },
): boolean {
  return (
    answer.act.kind === 'release-decision' &&
    answer.act.versionId === decision.versionId &&
    answer.act.at === decision.at &&
    answer.email.toLowerCase() === decision.email.toLowerCase()
  );
}
