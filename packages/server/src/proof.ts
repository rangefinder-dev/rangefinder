import { type Deps, releaseSettings } from '@rangefinder-dev/compose';
import {
  brief,
  type Evidence,
  EvidenceFullError,
  facesCustomers,
  flagAdvice,
  flagStageMismatch,
  flagState,
  MAX_EVIDENCE_NAME,
  MAX_EVIDENCE_NOTE,
  MAX_FLAG_AUDIENCE,
  MAX_FLAG_NOTE,
  proofGrid,
  provedIn,
  RUNG_WORDS,
  RungSchema,
  rungsFor,
  type Slice,
  type SliceProofResponse,
  type SystemProof,
  type User,
} from '@rangefinder-dev/core';
import {
  type FlagReading,
  FlagRecordFullError,
  PortUnavailableError,
  StructuredNoteTooLongError,
} from '@rangefinder-dev/ports';
import { addEvidence, readEvidence } from '@rangefinder-dev/release';
import { z } from 'zod';
import { recordGate } from './gate-log.js';

/**
 * The Proof section of a slice: its examples against the environments, the flag ladder and the
 * dark marker, and the three things a person may record there, each as their own act: a proof of
 * an example, a pass of the system with the flag off, and a step of the flag.
 *
 * Nothing here is a run's evidence: that is written by `rangefinder evidence report` alone. What
 * a person records is always marked as a person's and named from their sign-in; the request has
 * no field for who, when, or what kind, and one that sends such a field is refused.
 */

type Code =
  | 'slice_not_found'
  | 'release_not_found'
  | 'writes_off'
  | 'bad_request'
  | 'no_such_example'
  | 'no_such_environment'
  | 'no_such_rung'
  | 'flag_not_recorded_here'
  | 'flag_advice'
  | 'record_full'
  | 'not_release_owner'
  | 'pack_changed'
  | 'release_too_big'
  | 'decision_partly_recorded';

/** Why a request about proof or a release could not be carried out. `code` is what the API answers with. */
export class ReleaseRequestError extends Error {
  constructor(
    readonly code: Code,
    readonly status: 400 | 403 | 404 | 409 | 502,
    /** One plain sentence a page can show. */
    readonly reason?: string,
    /** What was pointed out, for `flag_advice`. */
    readonly advice?: string[],
  ) {
    super(reason ? `${code}: ${reason}` : code);
    this.name = 'ReleaseRequestError';
  }
}

const note = (max: number) =>
  z
    .string()
    .max(max)
    // Line ends are kept: a note may be a few lines. Other control characters are not text.
    .regex(/^[^\u0000-\u0009\u000b-\u001f\u007f-\u009f]*$/u, 'must be plain text');

/** A person's proof of one example. Who, when and what kind are not theirs to say. */
export const PersonProofSchema = z.strictObject({
  exampleId: z.string().min(1).max(100),
  environment: z.string().min(1).max(40),
  result: z.enum(['passed', 'failed']),
  flag: z.enum(['on', 'off']),
  note: note(MAX_EVIDENCE_NOTE),
});

/** A person's record that the system as a whole passed, or did not, with the slice's flag off. */
export const SystemProofRequestSchema = z.strictObject({
  environment: z.string().min(1).max(40),
  result: z.enum(['passed', 'failed']),
  note: note(MAX_EVIDENCE_NOTE),
});

/** A step of the flag a person says they made. */
export const FlagStepRequestSchema = z.strictObject({
  rung: RungSchema,
  audience: z.string().trim().min(1).max(MAX_FLAG_AUDIENCE).nullable(),
  note: note(MAX_FLAG_NOTE),
  rehearsed: z.boolean().nullable(),
  rehearsalNote: note(MAX_FLAG_NOTE),
  /** Why they are going ahead, once something was pointed out. Null on the first asking. */
  reason: z.string().trim().min(1).max(MAX_FLAG_NOTE).nullable(),
});

async function sliceOrFail(deps: Deps, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new ReleaseRequestError('slice_not_found', 404);
  return slice;
}

function writerOrFail(deps: Deps) {
  if (!deps.trackerWriter) throw new ReleaseRequestError('writes_off', 409);
  return deps.trackerWriter;
}

const UNKNOWN_FLAG: FlagReading = { source: 'not configured', steps: [] };

async function pageOf(deps: Deps, slice: Slice): Promise<SliceProofResponse> {
  const settings = releaseSettings(deps.config);
  const [evidence, flag, taskList] = await Promise.all([
    readEvidence(deps.tracker, slice.key),
    deps.flags ? deps.flags.read(slice.key) : UNKNOWN_FLAG,
    deps.tracker.listTasks(slice.key),
  ]);
  const notes: string[] = [];
  const taskKeys = taskList.tasks.map((task) => task.key).slice(0, 200);
  // Which tickets are dark is detail: a tracker that cannot say costs that detail, never the section.
  let dark: string[] = [];
  let known = deps.releases != null;
  if (deps.releases) {
    try {
      dark = await deps.releases.darkAmong([slice.key, ...taskKeys]);
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      known = false;
      notes.push('The tracker could not say which tickets carry the dark label.');
    }
  }
  const state = flagState(flag.steps);
  return {
    canWrite: deps.trackerWriter !== null,
    environments: settings.environments,
    proveIn: settings.proveIn,
    grid: proofGrid(slice.examples.slice(0, 200), evidence, settings.environments),
    system: evidence?.system ?? [],
    proved: provedIn(slice.examples, evidence, settings.proveIn, settings.flagLevel),
    lastRun: evidence?.runs.at(-1) ?? null,
    flag: {
      level: settings.flagLevel,
      rungs: rungsFor(settings.flagLevel),
      source: flag.source,
      steps: flag.steps.slice(-40),
      recordable: deps.flags?.record !== undefined,
      mismatch: flagStageMismatch(slice.stage, state),
    },
    dark: {
      label: settings.darkLabel,
      slice: dark.includes(slice.key),
      tasks: taskKeys.filter((key) => dark.includes(key)),
      known,
    },
    notes,
  };
}

/** The Proof section of a slice. Reads only. */
export async function readSliceProof(deps: Deps, sliceKey: string): Promise<SliceProofResponse> {
  return pageOf(deps, await sliceOrFail(deps, sliceKey));
}

const who = (user: User): string => brief(user.name, MAX_EVIDENCE_NAME) || 'a signed-in person';

/** What a full note becomes for the person: a refusal that says so. Anything else is thrown on. */
function refuseWhenFull(error: unknown): never {
  if (
    error instanceof StructuredNoteTooLongError ||
    error instanceof FlagRecordFullError ||
    error instanceof EvidenceFullError
  ) {
    throw new ReleaseRequestError(
      'record_full',
      409,
      'There is no room left on the ticket for this record. Nothing was written.',
    );
  }
  throw error;
}

function environmentOrFail(deps: Deps, environment: string): string {
  if (!releaseSettings(deps.config).environments.includes(environment)) {
    throw new ReleaseRequestError(
      'no_such_environment',
      400,
      'That is not one of the environments in release.environments.',
    );
  }
  return environment;
}

/**
 * One person's proof of one example in one environment. The example's wording is taken from the
 * slice as it is now, never from the request, so the proof is of what the person could see.
 */
export async function recordPersonProof(
  deps: Deps,
  sliceKey: string,
  request: z.infer<typeof PersonProofSchema>,
  actor: User,
): Promise<SliceProofResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = writerOrFail(deps);
  const environment = environmentOrFail(deps, request.environment);
  const example = slice.examples.find((one) => one.id === request.exampleId);
  if (!example) throw new ReleaseRequestError('no_such_example', 400, 'The slice has no such example now.');
  const entry: Evidence = {
    exampleId: example.id,
    exampleHash: example.hash,
    result: request.result,
    kind: 'person',
    environment,
    flag: request.flag,
    at: deps.clock.now().toISOString(),
    by: who(actor),
    ...(request.note.trim() !== '' ? { note: request.note.trim() } : {}),
  };
  const kept = await addEvidence(
    { tracker: deps.tracker, writer },
    slice.key,
    { entries: [entry] },
    actor,
  ).catch(refuseWhenFull);
  if (!kept) throw new ReleaseRequestError('slice_not_found', 404);
  await recordGate(
    deps,
    slice.key,
    `Proof by hand: ${example.id} ${request.result} in ${environment} with the flag ${request.flag}`,
    actor,
  );
  return pageOf(deps, slice);
}

/** One person's record of how the system as a whole did in one environment with the slice's flag OFF. */
export async function recordSystemProof(
  deps: Deps,
  sliceKey: string,
  request: z.infer<typeof SystemProofRequestSchema>,
  actor: User,
): Promise<SliceProofResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = writerOrFail(deps);
  const environment = environmentOrFail(deps, request.environment);
  const proof: SystemProof = {
    environment,
    flag: 'off',
    result: request.result,
    kind: 'person',
    at: deps.clock.now().toISOString(),
    by: who(actor),
    ...(request.note.trim() !== '' ? { note: request.note.trim() } : {}),
  };
  const kept = await addEvidence(
    { tracker: deps.tracker, writer },
    slice.key,
    { system: [proof] },
    actor,
  ).catch(refuseWhenFull);
  if (!kept) throw new ReleaseRequestError('slice_not_found', 404);
  await recordGate(
    deps,
    slice.key,
    `Proof by hand: the system ${request.result} in ${environment} with the flag off`,
    actor,
  );
  return pageOf(deps, slice);
}

/**
 * One step of the flag, as the person who made it records it. Advice, never a block: when there is
 * something to point out and the person has given no reason yet, nothing is recorded and the
 * answer is what was pointed out; asked again with a reason, the step is recorded with both.
 * Rangefinder switches no flag and moves no ticket: this is a record of what a person did.
 */
export async function recordFlagStep(
  deps: Deps,
  sliceKey: string,
  request: z.infer<typeof FlagStepRequestSchema>,
  actor: User,
): Promise<SliceProofResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  writerOrFail(deps);
  const flags = deps.flags;
  if (!flags?.record) {
    throw new ReleaseRequestError(
      'flag_not_recorded_here',
      409,
      'The state of the flag is not recorded here.',
    );
  }
  const settings = releaseSettings(deps.config);
  if (!rungsFor(settings.flagLevel).includes(request.rung)) {
    throw new ReleaseRequestError(
      'no_such_rung',
      400,
      `A flag that is ${settings.flagLevel} has no such rung.`,
    );
  }
  const customers = facesCustomers(request.rung);
  if (request.rung === 'group' && request.audience === null) {
    throw new ReleaseRequestError('bad_request', 400, 'Say which group, or what percentage.');
  }
  if (customers && request.rehearsed === null) {
    throw new ReleaseRequestError('bad_request', 400, 'Say whether turning it off was rehearsed.');
  }
  const [reading, evidence] = await Promise.all([
    flags.read(slice.key),
    readEvidence(deps.tracker, slice.key),
  ]);
  const advice = flagAdvice({
    level: settings.flagLevel,
    steps: reading.steps,
    to: request.rung,
    rehearsed: customers ? request.rehearsed : null,
    proved: provedIn(slice.examples, evidence, settings.proveIn, settings.flagLevel).state,
    proveIn: settings.proveIn,
  });
  if (advice.length > 0 && request.reason === null) {
    throw new ReleaseRequestError('flag_advice', 409, undefined, advice);
  }
  const recorded = await flags
    .record(
      slice.key,
      {
        rung: request.rung,
        audience: request.rung === 'group' ? request.audience : null,
        note: request.note.trim(),
        rehearsed: customers ? request.rehearsed : null,
        rehearsalNote: customers ? request.rehearsalNote.trim() : '',
        advice,
        reason: advice.length > 0 ? request.reason : null,
      },
      actor,
      deps.clock.now(),
    )
    .catch(refuseWhenFull);
  if (!recorded) throw new ReleaseRequestError('slice_not_found', 404);
  await recordGate(
    deps,
    slice.key,
    advice.length > 0
      ? `Flag recorded as ${RUNG_WORDS[request.rung]}, with ${advice.length} thing${advice.length === 1 ? '' : 's'} pointed out first: ${request.reason}`
      : `Flag recorded as ${RUNG_WORDS[request.rung]}`,
    actor,
  );
  return pageOf(deps, slice);
}
