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
  /** The step it stands with: the one it was given with, or the retry that took it up. Null: no such step is recorded. */
  step: { rung: string; at: string } | null;
  /** True when `step` is the very step the answer was given with. */
  exact: boolean;
  /**
   * With no step: why the answer can answer nothing further. `superseded`: the act was tried
   * again with a comment of its own (`spentBy`), which stands in its place. `lapsed`: another
   * step of the flag was recorded since. Left out while it may still be taken up.
   */
  spent?: 'superseded' | 'lapsed' | 'replaced';
  spentBy?: { rung: string; at: string };
  /**
   * With `replaced`: when the later answer was given that stands in this one's place. The same
   * act was tried again, refused again, and left an answer of its own; that later one is what
   * the retry takes up (`spentBy` is the step that took it, once there is one).
   */
  replacedBy?: string;
}

/**
 * Each flag-step answer with the step it belongs to. The step it names (same rung, same moment)
 * where the ticket has it. Where it has not (the answer was kept and then the step was refused),
 * only the retry of that very act may take it up: the FIRST step recorded on the flag after the
 * answer, when it is onto the same rung, by the same person, and has no answer of its own. A
 * retry that carried its own comment supersedes the earlier answer; any other step recorded
 * since makes it lapse. Either way it is kept and shown, and never answers a later step: a gate
 * is never skipped. Of several answers left by refused tries at one act, only the last may be
 * taken up: the earlier ones are replaced by it, and say so. Nothing stored changes: this is
 * worked out on reading.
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
  const own = new Set<string>();
  const placed = new Map<GateAnswer, PlacedFlagAnswer>();
  for (const answer of ofFlag) {
    if (answer.act.kind !== 'flag-step') continue;
    const act = answer.act;
    const step = steps.find((one) => one.rung === act.rung && one.at === act.at);
    if (step) {
      own.add(id(step));
      placed.set(answer, { answer, step: { rung: step.rung, at: step.at }, exact: true });
    }
  }
  const inOrder = steps.slice().sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const taken = new Set<string>();
  // Newest first, so that of several answers left by tries at one act the last is the one taken up.
  const settled = new Map<GateAnswer, PlacedFlagAnswer>();
  // The later answer of the same person for the same rung that a step took up, or that still waits.
  const takenFor = new Map<string, string>();
  const waiting = new Map<string, string>();
  const same = (answer: GateAnswer, rung: string): string => `${rung}\u0001${answer.email.toLowerCase()}`;
  for (const answer of ofFlag.slice().reverse()) {
    const held = placed.get(answer);
    if (held) {
      settled.set(answer, held);
      continue;
    }
    if (answer.act.kind !== 'flag-step') continue;
    const act = answer.act;
    const next = inOrder.find((step) => step.at > act.at);
    if (!next) {
      const later = waiting.get(same(answer, act.rung));
      if (later !== undefined) {
        settled.set(answer, { answer, step: null, exact: false, spent: 'replaced', replacedBy: later });
      } else {
        waiting.set(same(answer, act.rung), act.at);
        settled.set(answer, { answer, step: null, exact: false });
      }
      continue;
    }
    const at = { rung: next.rung, at: next.at };
    const retry = next.rung === act.rung && next.by === answer.by;
    const later = takenFor.get(`${id(next)}\u0001${same(answer, act.rung)}`);
    if (retry && !own.has(id(next)) && !taken.has(id(next))) {
      taken.add(id(next));
      takenFor.set(`${id(next)}\u0001${same(answer, act.rung)}`, act.at);
      settled.set(answer, { answer, step: at, exact: false });
    } else if (retry && later !== undefined) {
      // The retry had no comment of its own: it took up a later answer to the same act.
      settled.set(answer, {
        answer,
        step: null,
        exact: false,
        spent: 'replaced',
        replacedBy: later,
        spentBy: at,
      });
    } else if (retry) {
      settled.set(answer, { answer, step: null, exact: false, spent: 'superseded', spentBy: at });
    } else {
      settled.set(answer, { answer, step: null, exact: false, spent: 'lapsed', spentBy: at });
    }
  }
  return ofFlag.flatMap((answer) => settled.get(answer) ?? []);
}
