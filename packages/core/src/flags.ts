import { z } from 'zod';
import { isReleased, type Stage } from './stage.js';

/**
 * The flag ladder. A slice goes to production dark, behind a flag that is off, and is switched on
 * by a person in steps. How many steps depends on the kind of flag. Rangefinder flips nothing: it
 * holds what a person recorded, or what a flag service says, and points things out.
 */
/** `none`: slices here are released by deploying them, behind no flag at all. */
export const FLAG_LEVELS = ['none', 'all-or-nothing', 'targeted', 'gradual'] as const;
export const FlagLevelSchema = z.enum(FLAG_LEVELS);
export type FlagLevel = z.infer<typeof FlagLevelSchema>;

/** Every rung there is, lowest first. `group`: a named group of customers, or a percentage. */
export const RUNGS = ['off', 'testers', 'group', 'everyone'] as const;
export const RungSchema = z.enum(RUNGS);
export type Rung = z.infer<typeof RungSchema>;

export const RUNG_WORDS: Record<Rung, string> = {
  off: 'off',
  testers: 'on for testers',
  group: 'on for a group',
  everyone: 'on for everyone',
};

/** The rungs a flag of this level has, lowest first. */
export function rungsFor(level: FlagLevel): Rung[] {
  if (level === 'none') return [];
  if (level === 'all-or-nothing') return ['off', 'everyone'];
  if (level === 'targeted') return ['off', 'testers', 'everyone'];
  return ['off', 'testers', 'group', 'everyone'];
}

/** A rung at which customers see the slice: before stepping onto one, turning it off is rehearsed. */
export const facesCustomers = (rung: Rung): boolean => rung === 'group' || rung === 'everyone';

/** The marker of the one note on a slice's ticket that holds a person's record of its flag. */
export const FLAG_NOTE_MARKER = 'flag';

export const MAX_FLAG_STEPS = 40;
export const MAX_FLAG_NOTE = 500;
export const MAX_FLAG_AUDIENCE = 100;
export const MAX_FLAG_ADVICE = 5;

/** One move of the flag, as recorded. */
export const FlagStepSchema = z.strictObject({
  rung: RungSchema,
  /** For `group`: which group, or what percentage, in the person's words. Null otherwise. */
  audience: z.string().min(1).max(MAX_FLAG_AUDIENCE).nullable(),
  at: z.iso.datetime(),
  /** Who moved it, or the name of the service that said so. */
  by: z.string().min(1).max(80),
  note: z.string().max(MAX_FLAG_NOTE),
  /**
   * Whether turning it off was rehearsed before this step. Asked for a rung customers see; null
   * for any other rung, where it is not asked.
   */
  rehearsed: z.boolean().nullable(),
  rehearsalNote: z.string().max(MAX_FLAG_NOTE),
  /** What was pointed out before the person confirmed. Empty when nothing was. */
  advice: z.array(z.string().max(600)).max(MAX_FLAG_ADVICE),
  /** Why they went ahead all the same. Null when nothing was pointed out. */
  reason: z.string().min(1).max(MAX_FLAG_NOTE).nullable(),
});
export type FlagStep = z.infer<typeof FlagStepSchema>;

/** A slice's ladder as it is kept on its ticket: every step, oldest first. */
export const FlagRecordSchema = z.strictObject({
  version: z.literal(1),
  sliceKey: z.string().min(1).max(100),
  steps: z.array(FlagStepSchema).max(MAX_FLAG_STEPS),
  /** How many of the oldest steps were dropped to keep room for turning the flag off. */
  dropped: z.number().int().min(0).max(1_000_000).default(0),
});
export type FlagRecord = z.infer<typeof FlagRecordSchema>;

/** Where the flag stands: the last step. Null when nothing is recorded, which is not "off". */
export function flagState(steps: readonly FlagStep[]): FlagStep | null {
  return steps.at(-1) ?? null;
}

export interface FlagAdviceInput {
  level: FlagLevel;
  /** The steps so far, oldest first. */
  steps: readonly FlagStep[];
  to: Rung;
  /** What the person says of the rehearsal for this step. Null when it was not asked. */
  rehearsed: boolean | null;
  /** Whether the evidence for the slice is complete in the environment its flag level says it must be. */
  proved: 'proved' | 'not-proved' | 'n/a';
  proveIn: string;
}

/**
 * What to point out before a person confirms a step. Advice, never a block: an empty answer means
 * there is nothing to say, and a full one means the person is asked for a reason and may go ahead.
 * Only steps onto a rung customers see draw any: going back down, or on for testers, draws none.
 */
export function flagAdvice(input: FlagAdviceInput): string[] {
  const { level, steps, to, rehearsed, proved, proveIn } = input;
  if (!facesCustomers(to)) return [];
  const advice: string[] = [];
  const rungs = rungsFor(level);
  const recorded = flagState(steps)?.rung;
  const from = recorded ?? 'off';
  const skipped = rungs.slice(rungs.indexOf(from) + 1, rungs.indexOf(to));
  if (rungs.indexOf(to) > rungs.indexOf(from) && skipped.length > 0) {
    advice.push(
      `This skips ${skipped.map((rung) => `"${RUNG_WORDS[rung]}"`).join(' and ')}: ${recorded === undefined ? 'no flag step is recorded' : `the flag is recorded as ${RUNG_WORDS[from]}`}.`,
    );
  }
  if (rehearsed !== true) {
    advice.push(
      `Turning it off has not been rehearsed. Turning the flag off is the rollback: rehearse it before it is ${RUNG_WORDS[to]}.`,
    );
  }
  if (proved === 'not-proved') advice.push(`The evidence for the slice is not complete in ${proveIn}.`);
  if (proved === 'n/a') {
    advice.push(
      `Whether the evidence for the slice is complete in ${proveIn} cannot be known: it has no acceptance examples.`,
    );
  }
  return advice;
}

/**
 * Status against flag: on for everyone and not yet Released, or Released (or closed) and not on
 * for everyone. One sentence, or null when they agree or when no flag state is known. It is for
 * people to settle which is right: nothing is moved.
 */
export function flagStageMismatch(stage: Stage, state: Pick<FlagStep, 'rung'> | null): string | null {
  if (state === null) return null;
  if (state.rung === 'everyone' && !isReleased(stage)) {
    return 'The flag is recorded as on for everyone, but the stage is not Released.';
  }
  if (state.rung !== 'everyone' && isReleased(stage)) {
    return `The stage is ${stage === 'closed' ? 'Closed' : 'Released'}, but the flag is recorded as ${RUNG_WORDS[state.rung]}.`;
  }
  return null;
}

/**
 * Whether the move to Released is offered: the flag is recorded as on for everyone and the slice
 * is not yet in Released. An offer only: the move is the person's own act, through the ordinary
 * move with every gate asked as usual. Nothing is ever moved for them.
 */
export function offersReleased(stage: Stage, state: Pick<FlagStep, 'rung'> | null): boolean {
  return state !== null && state.rung === 'everyone' && !isReleased(stage);
}
