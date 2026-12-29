import { type Deps, releaseSettings } from '@rangefinder-dev/compose';
import {
  type BrokenGate,
  brief,
  commentCounts,
  type Evidence,
  EvidenceFullError,
  type ExploratoryRequest,
  exampleStanding,
  FLAG_NOTE_MARKER,
  type FlagGateAnswer,
  type FlagNameAct,
  facesCustomers,
  flagAdvice,
  flagGateCommentLine,
  flagOffStanding,
  flagState,
  GATE_ANSWER_MARKER,
  type GateAnswer,
  GateIdSchema,
  MAX_BROKEN_GATES,
  MAX_EVIDENCE_NAME,
  MAX_EVIDENCE_NOTE,
  MAX_FLAG_ADVICE,
  MAX_FLAG_AUDIENCE,
  MAX_FLAG_NOTE,
  MAX_GATE_ANSWERS,
  MAX_GATE_COMMENT,
  placeFlagAnswers,
  proofGrid,
  provedIn,
  provedOnlyAgainstStandIn,
  RUNG_WORDS,
  RungSchema,
  rungsFor,
  type Slice,
  type SliceProofResponse,
  type SystemProof,
  stoodAgainst,
  TESTER_QUESTIONS,
  type TesterAnswers,
  type User,
} from '@rangefinder-dev/core';
import {
  type FlagReading,
  FlagRecordFullError,
  NoteNotKeptError,
  NoteOfAnotherError,
  type NoteReader,
  NoteUnreadableError,
  notesOnce,
  noteUnreadableOn,
  PortUnavailableError,
  StructuredNoteTooLongError,
} from '@rangefinder-dev/ports';
import {
  addEvidence,
  confirmWording,
  EvidenceNoteFullError,
  keepGateAnswer,
  proofMarker,
  RELEASE_DECISION_MARKER,
  readEvidence,
  readGateAnswers,
} from '@rangefinder-dev/release';
import { z } from 'zod';
import { FLAG_NAME_MARKERS, FlagNameError, readFlagName, recordFlagName } from './flag-name.js';
import { flagServiceUnavailableNote, flagServiceView } from './flag-service-view.js';
import { gateAnswersGone, gateAnswersLetGo, recordGate, sayBeside } from './gate-log.js';
import { expectationGateBroken } from './gates.js';
import {
  EXPLORATORY_MARKER,
  ExploratoryNoteError,
  readExploratoryNote,
  writeExploratory,
} from './proof-exploratory.js';
import {
  MAX_TESTER_KEYS,
  readTesterAnswers,
  TESTER_MARKER,
  type TesterAnswerRequest,
  type TesterAnswersList,
  testerNoteText,
} from './proof-tester.js';
import { readFlagView, stageAgainstFlag } from './release-flags.js';

/**
 * The Proof section of a slice: its examples against the environments, the flag ladder and the
 * dark marker, and the things a person may record there, each as their own act: a proof of an
 * example (or an override of a failing run, with a reason), that a run's test still fits a
 * reworded example, how the system did with the flag off, and a step of the flag.
 *
 * Nothing here is a run's evidence: that is written by `rangefinder evidence report` alone. What
 * a person records is always marked as a person's and named from their sign-in; the request has
 * no field for who, when, or what kind, and one that sends such a field is refused.
 */

type Code =
  | 'slice_not_found'
  | 'release_not_found'
  | 'writes_off'
  | 'nothing_to_raise'
  | 'copy_only'
  | 'bad_request'
  | 'no_such_example'
  | 'no_such_environment'
  | 'no_such_rung'
  | 'flag_not_recorded_here'
  | 'flag_advice'
  /** The step breaks a gate and carries no comment that answers it: nothing was recorded. */
  | 'comment_needed'
  | 'record_full'
  | 'note_unreadable'
  | 'note_of_another'
  | 'not_kept'
  | 'nothing_to_override'
  | 'nothing_to_confirm'
  | 'not_release_owner'
  | 'pack_changed'
  | 'release_too_big'
  /** No slice of the release can hold a decision: none carries it, or none of its stories can be read. */
  | 'decision_has_no_slice'
  /** The release holds more tickets than were read. */
  | 'release_not_whole'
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
    /** The gates to answer, for `comment_needed`. */
    readonly gates?: BrokenGate[],
  ) {
    super(reason ? `${code}: ${reason}` : code);
    this.name = 'ReleaseRequestError';
  }
}

/**
 * A person's note: plain text, a few lines at most. Characters that turn text round or hide in it
 * (bidirectional marks, zero-width characters) are taken out on the way in, so that what is kept
 * reads the way it is stored.
 */
const note = (max: number) =>
  z
    .string()
    .max(max * 2)
    .transform((text) => text.replace(/[\p{Cf}\u2028\u2029]/gu, ''))
    .pipe(
      z
        .string()
        .max(max)
        // Line ends are kept. Other control characters are not text.
        .regex(/^[^\u0000-\u0009\u000b-\u001f\u007f-\u009f]*$/u, 'must be plain text'),
    );

/** A person's proof of one example. Who, when and what kind are not theirs to say. */
export const PersonProofSchema = z.strictObject({
  exampleId: z.string().min(1).max(100),
  environment: z.string().min(1).max(40),
  result: z.enum(['passed', 'failed']),
  flag: z.enum(['on', 'off']),
  note: note(MAX_EVIDENCE_NOTE),
  /**
   * True to prove it by hand although the run is failing: an override. The note is then the
   * reason and must say something.
   */
  override: z.boolean().default(false),
});

/** A person's record that the system as a whole passed, or did not, with the slice's flag off. */
export const SystemProofRequestSchema = z.strictObject({
  environment: z.string().min(1).max(40),
  result: z.enum(['passed', 'failed']),
  note: note(MAX_EVIDENCE_NOTE),
  override: z.boolean().default(false),
});

/** A person's word that the run's test still fits an example as it is now worded. */
export const ConfirmWordingSchema = z.strictObject({
  exampleId: z.string().min(1).max(100),
  environment: z.string().min(1).max(40),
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
  /** Where the step breaks a gate: the person's comment, and the gates it answers. As for a move. */
  comment: z.string().max(MAX_GATE_COMMENT).optional(),
  gates: z.array(GateIdSchema).max(MAX_BROKEN_GATES).optional(),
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

const EARLIEST_FLAG_NAME_DROPPED = 'The earliest of the earlier names of the flag is no longer kept.';

const UNKNOWN_FLAG: FlagReading = { source: 'not configured', steps: [] };

/** Every note the module keeps on a slice: asked for together, so a ticket is read once. */
export function releaseMarkers(environments: readonly string[]): string[] {
  return [
    ...environments.map(proofMarker),
    FLAG_NOTE_MARKER,
    RELEASE_DECISION_MARKER,
    GATE_ANSWER_MARKER,
    // The flag's one name is read from the plan, its approval and the small note of the name.
    ...FLAG_NAME_MARKERS,
    // The tester's exploratory time: read from the same listing of the ticket's notes.
    EXPLORATORY_MARKER,
  ];
}

/** A reader that reads each slice's ticket once for everything this module keeps there. Per request. */
export function releaseNotesOnce(deps: Pick<Deps, 'tracker' | 'config'>): NoteReader {
  return notesOnce(deps.tracker, releaseMarkers(releaseSettings(deps.config).environments));
}

/** What a page says of notes it could not read and results it left out. Fixed words. */
export function evidenceNotes(read: {
  unreadable: readonly string[];
  ignored: number;
  unreadableOn?: Record<string, string> | undefined;
  ofAnother?: Record<string, string> | undefined;
  damaged?: ReadonlyArray<{ environment: string; on: string }> | undefined;
}): string[] {
  const notes = read.unreadable.map((environment) => {
    const on = read.unreadableOn?.[environment];
    const where = on ? `on ${brief(on, 60)}` : 'on the ticket';
    const other = read.ofAnother?.[environment];
    // Not damaged: a whole proof note of another slice. It is said as that, never as unreadable.
    if (other !== undefined) {
      return `There is a proof note for ${environment} ${where} that is not this slice\u2019s: it names ${brief(other, 60)}. It is not counted and is never written over, and nothing can be recorded for ${environment} until it is removed from there.`;
    }
    return `There is a proof note for ${environment} ${where} that Rangefinder could not read: it was written by a newer version, or it is damaged. It is not treated as empty, and nothing can be recorded for ${environment} until it is removed or repaired${on ? ' there' : ''}.`;
  });
  // One note of several that could not be read: the others are, and this one is named with its story.
  for (const one of (read.damaged ?? []).slice(0, 10)) {
    notes.push(
      `A proof note for ${one.environment} on ${brief(one.on, 60)} could not be read (written by a newer version, or damaged): only what this slice\u2019s other notes hold for ${one.environment} is shown, and that note is left as it is. Repair it or remove it there.`,
    );
  }
  if (read.ignored > 0) {
    notes.push(
      `${read.ignored} result${read.ignored === 1 ? ' is' : 's are'} dated in the future and ${read.ignored === 1 ? 'was' : 'were'} left out.`,
    );
  }
  return notes;
}

async function pageOf(deps: Deps, slice: Slice): Promise<SliceProofResponse> {
  const settings = releaseSettings(deps.config);
  const notesReader = releaseNotesOnce(deps);
  const [read, flag, taskList, asked, named, explored] = await Promise.all([
    readEvidence(notesReader, slice.key, settings.environments, deps.clock.now()),
    deps.flags ? deps.flags.read(slice.key, notesReader) : UNKNOWN_FLAG,
    deps.tracker.listTasks(slice.key),
    readTesterAnswers(deps.tracker, slice.key),
    // The flag's one name: from the same reading of the ticket's notes.
    readFlagName(notesReader, slice),
    readExploratoryNote(notesReader, slice.key),
  ]);
  const { evidence } = read;
  const notes = evidenceNotes(read);
  if (named.problem) notes.push(named.problem);
  if (explored.problem) notes.push(explored.problem);
  if (flag.unreadable === true) {
    const where = flag.unreadableOn ? `on ${brief(flag.unreadableOn, 60)}` : 'on the ticket';
    notes.push(
      flag.ofAnother !== undefined
        ? `There is a record of a flag ${where} that is not this slice\u2019s: it names ${brief(flag.ofAnother, 60)}. It is not counted and is never written over; where this slice\u2019s flag stands is not known, and no step can be recorded until that record is removed from there.`
        : `There is a record of the flag ${where} that Rangefinder could not read, so where the flag stands is not known, and no step can be recorded until it is removed or repaired${flag.unreadableOn ? ' there' : ''}.`,
    );
  }
  for (const on of (flag.damagedOn ?? []).slice(0, 5)) {
    notes.push(
      `A record of the flag on ${brief(on, 60)} could not be read (written by a newer version, or damaged): only the steps in this slice\u2019s other records of the flag are shown, and that record is left as it is. Repair it or remove it there.`,
    );
  }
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
  // What the flag service says, beside the record and never in place of it.
  const service = await flagServiceView(deps, named.said.name, state);
  if (service?.status === 'unavailable') notes.push(flagServiceUnavailableNote(service));
  // Held against the flag of the release that holds the slice, where one does: the slice's own
  // flag being on says nothing of whether customers have it.
  const against = stageAgainstFlag(await readFlagView(deps, [slice.key]), slice.key, slice.stage, state);
  // The gate answers of the steps shown: read from the same listing of the ticket's comments.
  const answered = await readGateAnswers(notesReader, slice.key);
  if (answered.unreadable) {
    notes.push(
      `There is a note of gate answers ${answered.on ? `on ${brief(answered.on, 60)}` : 'on the ticket'} that Rangefinder could not read (written by a newer version, or damaged): the comments given with flag steps are not shown, and that note is left as it is.`,
    );
  }
  if ((answered.dropped ?? 0) > 0) notes.push(gateAnswersGone(answered.dropped ?? 0, MAX_GATE_ANSWERS));
  const shownSteps = flag.steps.slice(-40);
  // Each answer with the step it was given with, or the later step that took it up. One the
  // ticket holds with no step at all is shown too, and says so: it never reads as a step's.
  const gateAnswers: FlagGateAnswer[] = placeFlagAnswers(answered.answers, flag.steps).flatMap(
    ({ answer, step, exact, spent, spentBy, replacedBy }): FlagGateAnswer[] => {
      if (answer.act.kind !== 'flag-step') return [];
      const rung = answer.act.rung;
      if (step === null && spent !== undefined) {
        // Kept and shown, and never usable again: it answers no later step.
        const why =
          spent === 'replaced'
            ? `the step was tried again on ${(replacedBy ?? '').slice(0, 10)} and that try left an answer of its own, which ${
                spentBy
                  ? `the step recorded on ${spentBy.at.slice(0, 10)} took up.`
                  : 'is the one the next such step takes up.'
              }`
            : spent === 'superseded'
              ? `the step was recorded again on ${(spentBy?.at ?? '').slice(0, 10)} with a comment of its own, which stands in its place.`
              : `another step of the flag was recorded on ${(spentBy?.at ?? '').slice(0, 10)}, so it was never taken up.`;
        return [
          {
            rung,
            at: answer.act.at,
            comment: answer.comment,
            gates: answer.gates,
            unrecorded: brief(
              `the step it answers was not recorded: ${why} This answer is kept and answers nothing further.`,
              400,
            ),
          },
        ];
      }
      if (step === null) {
        return [
          {
            rung,
            at: answer.act.at,
            comment: answer.comment,
            gates: answer.gates,
            unrecorded: brief(
              `the step it answers was not recorded: the ticket holds no step of the flag to ${RUNG_WORDS[rung]} made at that moment (the tracker refused it, or it was never written). If the next step recorded on this flag is that step again, by ${answer.by}, it takes this answer up without asking again.`,
              400,
            ),
          },
        ];
      }
      if (!shownSteps.some((one) => one.rung === step.rung && one.at === step.at)) return [];
      return [
        {
          rung,
          at: step.at,
          comment: answer.comment,
          gates: answer.gates,
          ...(exact || answer.act.at === step.at ? {} : { givenAt: answer.act.at }),
        },
      ];
    },
  );
  const grid = proofGrid(slice.examples.slice(0, 200), evidence, settings.environments, settings.flagLevel);
  // Stand-in or real, by the environment map: only where the config file holds one.
  const map = deps.config.systems?.environmentMap;
  return {
    canWrite: deps.trackerWriter !== null,
    environments: settings.environments,
    proveIn: settings.proveIn,
    grid,
    ...(against.offerReleased ? { offerReleased: true as const } : {}),
    ...(map
      ? {
          stoodAgainst: Object.fromEntries(
            settings.environments.map((name) => [name, stoodAgainst(map, name)] as const),
          ),
          standInOnly: provedOnlyAgainstStandIn(grid, map, read.unreadable),
        }
      : {}),
    system: (evidence?.system ?? []).slice().sort((a, b) => (a.at < b.at ? 1 : -1)),
    proved: provedIn(slice.examples, evidence, settings.proveIn, settings.flagLevel),
    runs: (evidence?.runs ?? [])
      .slice()
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, 10),
    grouped: slice.grouped != null,
    flag: {
      level: settings.flagLevel,
      rungs: rungsFor(settings.flagLevel),
      source: flag.source,
      steps: flag.steps.slice(-40),
      recordable:
        deps.flags?.record !== undefined && flag.unreadable !== true && settings.flagLevel !== 'none',
      mismatch: against.mismatch,
      ...(against.heldBy
        ? {
            heldBy: {
              release: against.heldBy.key,
              name: brief(against.heldBy.name, 255),
              rung: against.heldBy.state?.rung ?? null,
            },
          }
        : {}),
      name: named.said,
      ...(service ? { service } : {}),
      dropped: flag.dropped ?? 0,
      // Each gate comment whole, with the step it was given with: from the note beside the record.
      ...(gateAnswers.length > 0 ? { gateAnswers } : {}),
    },
    dark: {
      label: settings.darkLabel,
      slice: dark.includes(slice.key),
      tasks: taskKeys.filter((key) => dark.includes(key)),
      known,
    },
    notes: [...notes, ...(asked.unreadable ? [TESTER_UNREADABLE] : [])].slice(0, 20),
    tester: asked.tester,
    ...(explored.record ? { exploratory: explored.record } : {}),
  };
}

const TESTER_UNREADABLE =
  'There is a note of the tester\u2019s two questions on the ticket that Rangefinder could not read: it was written by a newer version, or it is damaged. Its answers are not shown, it is never written over, and nothing can be answered until it is removed or repaired in the tracker.';

/**
 * One person's answer to one of the tester's two questions, or its taking back ("not said").
 * Kept on the slice's ticket beside its proof notes. It advises: nothing here reads the answers
 * to decide anything.
 */
export async function recordTesterAnswer(
  deps: Deps,
  sliceKey: string,
  request: TesterAnswerRequest,
  actor: User,
): Promise<SliceProofResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = writerOrFail(deps);
  const { field, asks } = TESTER_QUESTIONS[request.question];
  const read = await readTesterAnswers(deps.tracker, slice.key);
  // A note that cannot be read is somebody's, or a newer version's: spared, never written over.
  if (read.unreadable) refuseUnkept(new NoteUnreadableError(TESTER_MARKER, read.on));
  const { tester } = read;
  const next: TesterAnswers = {
    ...tester,
    [field]:
      request.answer === 'not-said'
        ? null
        : {
            answer: request.answer,
            line: request.line.trim(),
            by: who(actor),
            at: deps.clock.now().toISOString(),
          },
  };
  const kept = await writer
    .upsertNote(slice.key, { marker: TESTER_MARKER, text: testerNoteText(next), actor })
    .catch(refuseUnkept);
  if (!kept) throw new ReleaseRequestError('slice_not_found', 404);
  deps.tracker.forgetNotes?.();
  await recordGate(
    deps,
    slice.key,
    `The tester's question "${asks}" ${request.answer === 'not-said' ? 'taken back to not said' : `answered: ${request.answer}`}`,
    actor,
  );
  return pageOf(deps, slice);
}

/**
 * One person's explicit act: this is the time spent exploring the slice by hand. Kept on the
 * slice's ticket as a note of its own kind. It advises: nothing here reads it to decide anything.
 */
export async function recordExploratory(
  deps: Deps,
  sliceKey: string,
  request: ExploratoryRequest,
  actor: User,
): Promise<SliceProofResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  try {
    await writeExploratory(deps, slice.key, request, actor);
  } catch (error) {
    if (!(error instanceof ExploratoryNoteError)) throw error;
    throw new ReleaseRequestError(error.code, error.status, error.reason);
  }
  return pageOf(deps, slice);
}

/**
 * One person's explicit act: the slice's flag is named so. Kept as a small note on the slice's
 * ticket; the approved plan's name, where there is one, is still the one shown, and a different
 * name here is pointed out.
 */
export async function recordSliceFlagName(
  deps: Deps,
  sliceKey: string,
  act: FlagNameAct,
  actor: User,
): Promise<SliceProofResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  writerOrFail(deps);
  let did: string;
  let dropped: boolean;
  try {
    ({ did, dropped } = await recordFlagName(deps, slice, act, actor));
  } catch (error) {
    if (!(error instanceof FlagNameError)) throw error;
    if (error.code === 'writes_off') throw new ReleaseRequestError('writes_off', 409);
    if (error.code === 'slice_not_found') throw new ReleaseRequestError('slice_not_found', 404);
    if (error.code === 'note_unreadable') throw new ReleaseRequestError('note_unreadable', 409, error.reason);
    if (error.code === 'not_kept') throw new ReleaseRequestError('not_kept', 409, error.reason);
    throw new ReleaseRequestError('bad_request', 400, error.reason);
  }
  await recordGate(deps, slice.key, `Flag: ${brief(did, 200)}`, actor);
  const page = await pageOf(deps, slice);
  // An earlier name let go to make room is said, never dropped in silence.
  return dropped ? { ...page, notes: [...page.notes, EARLIEST_FLAG_NAME_DROPPED].slice(0, 20) } : page;
}

/** The two questions as answered for several slices at once: for a release's page. Reads only. */
export async function readTesterAnswersFor(deps: Deps, keys: readonly string[]): Promise<TesterAnswersList> {
  const slices: TesterAnswersList['slices'] = [];
  for (const key of keys.slice(0, MAX_TESTER_KEYS)) {
    slices.push({ key, ...(await readTesterAnswers(deps.tracker, key)) });
  }
  return { slices };
}

/** The Proof section of a slice. Reads only. */
export async function readSliceProof(deps: Deps, sliceKey: string): Promise<SliceProofResponse> {
  return pageOf(deps, await sliceOrFail(deps, sliceKey));
}

const who = (user: User): string => brief(user.name, MAX_EVIDENCE_NAME) || 'a signed-in person';

/** What a write that could not be kept becomes for the person: a refusal that says why. Anything else is thrown on. */
export function refuseUnkept(error: unknown): never {
  // The message names the story the note is on, where that is known, and says what to do there.
  if (error instanceof NoteOfAnotherError)
    throw new ReleaseRequestError('note_of_another', 409, error.message);
  if (error instanceof NoteUnreadableError)
    throw new ReleaseRequestError('note_unreadable', 409, error.message);
  if (error instanceof NoteNotKeptError) throw new ReleaseRequestError('not_kept', 409, error.message);
  if (error instanceof EvidenceNoteFullError)
    throw new ReleaseRequestError('record_full', 409, error.message);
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

/** An override gives its reason, and is of a pass. */
function overrideOrFail(request: { override: boolean; result: string; note: string }): void {
  if (!request.override) return;
  if (request.result !== 'passed') {
    throw new ReleaseRequestError(
      'bad_request',
      400,
      'An override says it passed, by hand, although the run fails.',
    );
  }
  if (request.note.trim() === '') {
    throw new ReleaseRequestError(
      'bad_request',
      400,
      'An override needs its reason: say why the failing run is set aside.',
    );
  }
}

/**
 * One person's proof of one example in one environment. The example's wording is taken from the
 * slice as it is now, never from the request, so the proof is of what the person could see. It
 * never takes the place of a run's result: both are kept. An override is recorded only when the
 * run for that example is in fact failing there, and says that it is one.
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
  const settings = releaseSettings(deps.config);
  const example = slice.examples.find((one) => one.id === request.exampleId);
  if (!example) throw new ReleaseRequestError('no_such_example', 400, 'The slice has no such example now.');
  overrideOrFail(request);
  if (request.override) {
    const read = await readEvidence(deps.tracker, slice.key, [environment], deps.clock.now());
    const failing = (read.evidence?.entries ?? []).some(
      (entry) =>
        entry.exampleId === example.id &&
        entry.exampleHash === example.hash &&
        entry.kind === 'automated' &&
        entry.result === 'failed' &&
        entry.flag !== 'off',
    );
    if (!failing) {
      throw new ReleaseRequestError(
        'nothing_to_override',
        409,
        'There is no failing run for this example here to override. Record it as an ordinary proof.',
      );
    }
  }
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
    ...(request.override ? { override: true as const } : {}),
  };
  const kept = await addEvidence(
    { tracker: deps.tracker, writer },
    slice.key,
    environment,
    { entries: [entry] },
    actor,
  ).catch(refuseUnkept);
  if (!kept) throw new ReleaseRequestError('slice_not_found', 404);
  const now = exampleStanding(
    kept.entries.filter((one) => one.exampleId === example.id),
    example.hash,
    settings.flagLevel,
  );
  await recordGate(
    deps,
    slice.key,
    request.override
      ? `Override by hand: ${example.id} passed in ${environment} with the flag ${request.flag} although the run is failing, because: ${request.note.trim()}`
      : `Proof by hand: ${example.id} ${request.result} in ${environment} with the flag ${request.flag}${now === 'disagree' ? ' (a run and a person now disagree)' : ''}`,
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
  overrideOrFail(request);
  if (request.override) {
    const read = await readEvidence(deps.tracker, slice.key, [environment], deps.clock.now());
    const standing = flagOffStanding(
      (read.evidence?.system ?? []).filter((proof) => proof.kind === 'automated'),
      environment,
    );
    if (standing !== 'failed') {
      throw new ReleaseRequestError(
        'nothing_to_override',
        409,
        'There is no failing run with the flag off here to override. Record it as an ordinary pass.',
      );
    }
  }
  const proof: SystemProof = {
    environment,
    flag: 'off',
    result: request.result,
    kind: 'person',
    at: deps.clock.now().toISOString(),
    by: who(actor),
    ...(request.note.trim() !== '' ? { note: request.note.trim() } : {}),
    ...(request.override ? { override: true as const } : {}),
  };
  const kept = await addEvidence(
    { tracker: deps.tracker, writer },
    slice.key,
    environment,
    { system: [proof] },
    actor,
  ).catch(refuseUnkept);
  if (!kept) throw new ReleaseRequestError('slice_not_found', 404);
  await recordGate(
    deps,
    slice.key,
    request.override
      ? `Override by hand: the system passed in ${environment} with the flag off although the run is failing, because: ${request.note.trim()}`
      : `Proof by hand: the system ${request.result} in ${environment} with the flag off`,
    actor,
  );
  return pageOf(deps, slice);
}

/**
 * One person's word that the run's test still fits an example as it is worded now. Until someone
 * says so (or the test's tag carries the new wording's hash), a run made after the example was
 * reworded proves nothing. It is their act, in their name, and it is logged.
 */
export async function recordWordingConfirmed(
  deps: Deps,
  sliceKey: string,
  request: z.infer<typeof ConfirmWordingSchema>,
  actor: User,
): Promise<SliceProofResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = writerOrFail(deps);
  const environment = environmentOrFail(deps, request.environment);
  const example = slice.examples.find((one) => one.id === request.exampleId);
  if (!example) throw new ReleaseRequestError('no_such_example', 400, 'The slice has no such example now.');
  const marked = await confirmWording(
    { tracker: deps.tracker, writer },
    slice.key,
    environment,
    example.id,
    example.hash,
    actor,
    deps.clock.now(),
  ).catch(refuseUnkept);
  if (marked === 0) {
    throw new ReleaseRequestError(
      'nothing_to_confirm',
      409,
      'No run for this example here is waiting to be confirmed against its wording.',
    );
  }
  await recordGate(
    deps,
    slice.key,
    `Confirmed that the test for ${example.id} still fits its wording (${example.hash.slice(0, 6)}), in ${environment}`,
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
  options: {
    /** Writes a gate comment as the person, with their own connection. False when it was not written so. */
    gateNote?: (sliceKey: string, line: string) => Promise<boolean>;
  } = {},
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
      settings.flagLevel === 'none'
        ? 'Slices here are released behind no flag (release.flagLevel is none), so there is no step to record.'
        : `A flag that is ${settings.flagLevel} has no such rung.`,
    );
  }
  const customers = facesCustomers(request.rung);
  if (request.rung === 'group' && request.audience === null) {
    throw new ReleaseRequestError('bad_request', 400, 'Say which group, or what percentage.');
  }
  if (customers && request.rehearsed === null) {
    throw new ReleaseRequestError('bad_request', 400, 'Say whether turning it off was rehearsed.');
  }
  const notesReader = releaseNotesOnce(deps);
  const [reading, read] = await Promise.all([
    flags.read(slice.key, notesReader),
    readEvidence(notesReader, slice.key, settings.environments, deps.clock.now()),
  ]);
  if (reading.unreadable === true) {
    throw new ReleaseRequestError('note_unreadable', 409, noteUnreadableOn(reading.unreadableOn));
  }
  const advice = flagAdvice({
    level: settings.flagLevel,
    steps: reading.steps,
    to: request.rung,
    rehearsed: customers ? request.rehearsed : null,
    proved: provedIn(slice.examples, read.evidence, settings.proveIn, settings.flagLevel).state,
    proveIn: settings.proveIn,
  });
  // On for users without an expectation: a gate, asked as a move's is. It asks for a comment and
  // then the step is recorded; it never prevents. One answer carries the gate and the advice.
  const gate = customers ? await expectationGateBroken(deps, slice) : null;
  let answered = gate === null || (commentCounts(request.comment) && (request.gates ?? []).includes(gate.id));
  // A gate answer this person gave for this very step, kept on the ticket when the step itself
  // was then refused: it is taken up, and the person is not asked again. Read from the listing
  // already made; a note that cannot be read takes nothing up, so the gate asks.
  let takenUp: GateAnswer | null = null;
  if (gate !== null && !answered) {
    const held = await readGateAnswers(notesReader, slice.key);
    takenUp =
      placeFlagAnswers(held.answers, reading.steps).find(
        ({ answer, step, spent }) =>
          step === null &&
          // Only an answer still waiting for the retry of its own act: never one superseded or lapsed.
          spent === undefined &&
          answer.act.kind === 'flag-step' &&
          answer.act.rung === request.rung &&
          answer.email.toLowerCase() === actor.email.toLowerCase() &&
          answer.gates.includes(gate.id) &&
          commentCounts(answer.comment),
      )?.answer ?? null;
    answered = takenUp !== null;
  }
  if (!answered) {
    throw new ReleaseRequestError('comment_needed', 409, undefined, advice, gate ? [gate] : []);
  }
  if (advice.length > 0 && request.reason === null) {
    throw new ReleaseRequestError('flag_advice', 409, undefined, advice);
  }
  const comment = gate ? (takenUp?.comment ?? request.comment ?? '').trim() : '';
  // The step's own record says the gate too, and why the person went ahead.
  const pointedOut = gate ? [...advice, gate.reason].slice(0, MAX_FLAG_ADVICE) : advice;
  const why = request.reason ?? (gate ? comment.slice(0, MAX_FLAG_NOTE) : null);
  const at = deps.clock.now();
  // Every word of the gate comment, in a note of its own kind beside the flag's record, naming
  // the step it answers. Kept first: the gate log's line may be cut to fit, and this is the copy
  // that never is. The flag's record is not changed for it.
  if (gate && comment !== '' && takenUp === null) {
    const writer = deps.trackerWriter;
    if (!writer) throw new ReleaseRequestError('writes_off', 409);
    const kept = await keepGateAnswer(
      { tracker: deps.tracker, writer },
      slice.key,
      {
        act: { kind: 'flag-step', rung: request.rung, at: at.toISOString() },
        gates: [gate.id],
        slices: [slice.key.slice(0, 100)],
        comment,
        by: who(actor).slice(0, 80),
        email: actor.email,
        at: at.toISOString(),
      },
      actor,
    ).catch(refuseUnkept);
    if (!kept) throw new ReleaseRequestError('slice_not_found', 404);
    if (kept.letGo > 0) {
      await recordGate(
        deps,
        slice.key,
        `Gate answers no longer kept on this slice, to make room: the ${kept.letGo} oldest`,
        actor,
      );
      sayBeside(gateAnswersLetGo(slice.key, kept.letGo, MAX_GATE_ANSWERS));
    }
  }
  // From here the ticket holds a gate answer for this step. If the step is now refused, the
  // answer stays (nothing kept is taken back): the person is told it is kept and will be taken
  // up, and the page shows it as an answer whose step was not recorded.
  const answerKept = gate !== null && comment !== '';
  const refuseStep = (error: unknown): never => {
    if (!answerKept) return refuseUnkept(error);
    const KEPT =
      'Your gate comment is kept on the ticket: record the step again and it is taken up, without asking again.';
    try {
      refuseUnkept(error);
    } catch (refused) {
      if (refused instanceof ReleaseRequestError) {
        throw new ReleaseRequestError(
          refused.code,
          refused.status,
          `${refused.reason ?? 'The step of the flag was not recorded.'} ${KEPT}`,
          refused.advice,
          refused.gates,
        );
      }
      throw refused;
    }
    throw error;
  };
  const recorded = await flags
    .record(
      slice.key,
      {
        rung: request.rung,
        audience: request.rung === 'group' ? request.audience : null,
        note: request.note.trim(),
        rehearsed: customers ? request.rehearsed : null,
        rehearsalNote: customers ? request.rehearsalNote.trim() : '',
        advice: pointedOut,
        reason: pointedOut.length > 0 ? why : null,
      },
      actor,
      at,
    )
    .catch(refuseStep);
  if (!recorded) throw new ReleaseRequestError('slice_not_found', 404);
  if (takenUp !== null) {
    await recordGate(
      deps,
      slice.key,
      `Flag step to ${RUNG_WORDS[request.rung]} recorded, taking up the gate comment given on ${takenUp.at.slice(0, 10)} with a try at this step that was not recorded`,
      actor,
    );
  }
  await recordGate(
    deps,
    slice.key,
    pointedOut.length > 0
      ? `Flag recorded as ${RUNG_WORDS[request.rung]}, with ${pointedOut.length} thing${pointedOut.length === 1 ? '' : 's'} pointed out first: ${why}`
      : `Flag recorded as ${RUNG_WORDS[request.rung]}`,
    actor,
  );
  if (gate) {
    // The gate comment: the person's own note where they have a connection of their own, as for
    // a move; otherwise a line of the log Rangefinder keeps, in their name.
    const line = flagGateCommentLine({ gate, rung: RUNG_WORDS[request.rung], comment });
    const own = (await options.gateNote?.(slice.key, line)) ?? false;
    if (!own) await recordGate(deps, slice.key, line, actor);
  }
  return pageOf(deps, slice);
}
