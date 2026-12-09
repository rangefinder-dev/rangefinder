import { z } from 'zod';
import {
  FlagLevelSchema,
  type FlagStep,
  FlagStepSchema,
  facesCustomers,
  MAX_FLAG_STEPS,
  RUNG_WORDS,
  RungSchema,
} from './flags.js';
import { isReleased, type Stage } from './stage.js';

/**
 * The release flag. A release is held behind ONE flag: it is the one switch, and the release is
 * Released when any rung customers see is recorded on it. Each slice keeps its own flag as well,
 * which goes on everywhere at Proved; that one says the slice's code is safe to have switched on,
 * and nothing more. The release flag's record is a note of its own kind on the release's own
 * issue: no existing note changes shape.
 */
export const RELEASE_FLAG_NOTE_MARKER = 'release-flag';

/** A release's ladder as it is kept on its issue: every step, oldest first. The steps are those of a slice's flag. */
export const ReleaseFlagRecordSchema = z.strictObject({
  version: z.literal(1),
  releaseKey: z.string().min(1).max(100),
  steps: z.array(FlagStepSchema).max(MAX_FLAG_STEPS),
  dropped: z.number().int().min(0).max(1_000_000).default(0),
});
export type ReleaseFlagRecord = z.infer<typeof ReleaseFlagRecordSchema>;

export interface EffectiveFlag {
  /** The step that says where the flag stands, or null where nothing is recorded. */
  state: FlagStep | null;
  /** Whose it is: the release's where the slice is held by a release, otherwise the slice's own. */
  of: 'release' | 'slice';
}

/**
 * The flag state a slice's stage is held against. Where a release holds the slice, that is the
 * RELEASE flag's: the slice's own flag being on says nothing of whether customers have it. A slice
 * in no release is held against its own flag, as it always was. With a release whose flag has
 * nothing recorded, nothing is known, and nothing is pointed out.
 */
export function effectiveFlag(input: {
  slice: FlagStep | null;
  /** Null: the slice is held by no release. Otherwise the release's flag state, which may be null. */
  release: { state: FlagStep | null } | null;
}): EffectiveFlag {
  if (input.release === null) return { state: input.slice, of: 'slice' };
  return { state: input.release.state, of: 'release' };
}

/** Whether customers can see anything of the release: any customer-visible rung of its flag. */
export const releaseIsOut = (state: Pick<FlagStep, 'rung'> | null): boolean =>
  state !== null && facesCustomers(state.rung);

/**
 * Status against the RELEASE flag: a slice of a release is Released when any rung customers see
 * is recorded on its release's flag, not when its own flag is on. One sentence, or null when they
 * agree or when nothing is recorded. For people to settle which is right: nothing is moved.
 */
export function releaseFlagStageMismatch(
  stage: Stage,
  state: Pick<FlagStep, 'rung'> | null,
  releaseName: string,
): string | null {
  if (state === null) return null;
  const out = facesCustomers(state.rung);
  if (out && !isReleased(stage)) {
    return `The flag of ${releaseName} is recorded as ${RUNG_WORDS[state.rung]}, but the stage is not Released.`;
  }
  if (!out && isReleased(stage)) {
    return `The stage is ${stage === 'closed' ? 'Closed' : 'Released'}, but the flag of ${releaseName} is recorded as ${RUNG_WORDS[state.rung]}.`;
  }
  return null;
}

/**
 * Whether the move to Released is offered for a slice of a release: customers can see the release
 * and the slice is not yet in Released. An offer only: the move is the person's own act.
 */
export const offersReleasedByRelease = (stage: Stage, state: Pick<FlagStep, 'rung'> | null): boolean =>
  releaseIsOut(state) && !isReleased(stage);

/** What a release's page shows of its flag: where it stands and how it got there. Reads and writes use one shape. */
export const ReleaseFlagResponseSchema = z.strictObject({
  release: z.strictObject({ key: z.string().min(1).max(100), name: z.string().min(1).max(255) }),
  level: FlagLevelSchema,
  /** Empty where releases here are behind no flag at all. */
  rungs: z.array(RungSchema).max(4),
  /** Where the state comes from: `recorded` is a person's record on the release's issue. */
  source: z.string().min(1).max(60),
  /** Oldest first. The last is where the flag stands; empty when nothing is known. */
  steps: z.array(FlagStepSchema).max(MAX_FLAG_STEPS),
  /** Whether a person records the steps here. */
  recordable: z.boolean(),
  /** How many of the oldest steps are no longer kept. */
  dropped: z.number().int().min(0),
  /** How many slices the release holds, and how many of them are proved or later. */
  slices: z.strictObject({ total: z.number().int().min(0), proved: z.number().int().min(0) }),
  /** True once any rung customers see is recorded: the release is out. */
  out: z.boolean(),
  notes: z.array(z.string().max(600)).max(10),
});
export type ReleaseFlagResponse = z.infer<typeof ReleaseFlagResponseSchema>;
