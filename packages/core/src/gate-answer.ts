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

/** A gate answer given with a step of the flag, held against the steps the ticket has. */
export interface PlacedFlagAnswer {
  answer: GateAnswer;
  /** The step it stands with: the one it was given with, or a later one that took it up. Null: no such step is recorded. */
  step: { rung: string; at: string } | null;
  /** True when `step` is the very step the answer was given with. */
  exact: boolean;
}

/**
 * Each flag-step answer with the step it belongs to. The step it names (same rung, same moment)
 * where the ticket has it. Where it has not (the answer was kept and then the step was refused),
 * the first later step onto the same rung by the same person that has no answer of its own takes
 * it up, once. An answer with neither is one whose step was not recorded. Nothing stored changes.
 */
export function placeFlagAnswers(
  answers: readonly GateAnswer[],
  steps: ReadonlyArray<{ rung: string; at: string; by: string }>,
): PlacedFlagAnswer[] {
  const ofFlag = answers
    .filter((answer) => answer.act.kind === 'flag-step')
    .slice()
    .sort((a, b) => (a.act.at < b.act.at ? -1 : a.act.at > b.act.at ? 1 : 0));
  const id = (step: { rung: string; at: string }): string => `${step.rung}\u0001${step.at}`;
  const taken = new Set<string>();
  const placed = new Map<GateAnswer, PlacedFlagAnswer>();
  for (const answer of ofFlag) {
    if (answer.act.kind !== 'flag-step') continue;
    const act = answer.act;
    const own = steps.find((step) => step.rung === act.rung && step.at === act.at);
    if (own) {
      taken.add(id(own));
      placed.set(answer, { answer, step: { rung: own.rung, at: own.at }, exact: true });
    }
  }
  const later = steps.slice().sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return ofFlag.map((answer): PlacedFlagAnswer => {
    const held = placed.get(answer);
    if (held) return held;
    if (answer.act.kind !== 'flag-step') return { answer, step: null, exact: false };
    const act = answer.act;
    const next = later.find(
      (step) => step.rung === act.rung && step.at > act.at && step.by === answer.by && !taken.has(id(step)),
    );
    if (!next) return { answer, step: null, exact: false };
    taken.add(id(next));
    return { answer, step: { rung: next.rung, at: next.at }, exact: false };
  });
}
