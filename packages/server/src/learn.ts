import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  type Expectation,
  type ExpectationNote,
  ExpectationNoteSchema,
  type ExpectationRequest,
  expectationNoteLines,
  FLAG_REMOVAL_REF,
  type FlagRemoval,
  flagRemovalTask,
  flagState,
  LEARN_VERSION,
  type LearnDecision,
  type LearnDecisionNote,
  LearnDecisionNoteSchema,
  type LearnDecisionRequest,
  type LearnDecisions,
  type LearnList,
  type LearnResponse,
  learnDecisionNoteLines,
  MAX_EARLIER_EXPECTATIONS,
  MAX_REPLACED_LEARN_DECISIONS,
  reviewDateSaid,
  type ShownLearnDecision,
  type Slice,
  type User,
} from '@rangefinder-dev/core';
import {
  type NoteReader,
  newestReadable,
  notesOnce,
  oneAtATime,
  PortUnavailableError,
  readStructuredNote,
  recordedFor,
  SliceStoriesRefusedError,
  structuredNoteText,
} from '@rangefinder-dev/ports';
import { readFlagName } from './flag-name.js';
import { flagServiceView } from './flag-service-view.js';
import { GATE_LOG_MARKER, readGateLog, recordGate } from './gate-log.js';
import { inBatches } from './slices.js';
import { fundToReadAgain } from './slicing.js';

/*
 * Learn: what a slice is expected to show once it is on for users, and when somebody will look.
 * A note of its own kind on the slice's ticket, written through the same writer as every other
 * note: only where tracker.writes is on, as a person's explicit act, and for a slice shown from
 * several stories in the same way as its other notes. Writing another deletes nothing: the last
 * few earlier versions stay in the note. A note that cannot be read is never written over.
 */

export const EXPECTATION_MARKER = 'learn-expectation';

type LearnDeps = Pick<Deps, 'tracker' | 'trackerWriter' | 'clock' | 'config'> &
  Pick<Partial<Deps>, 'flags' | 'flagService'>;

const UNREADABLE = (what: string): string =>
  `There is a note on the ticket holding ${what} that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, and nothing is written over it.`;
const OF_ANOTHER = (what: string): string =>
  `The note on this ticket holding ${what} names another slice, so it is not this slice's. It is left as it is, and nothing is written over it.`;
const EARLIEST_DROPPED = 'The earliest of the earlier versions is no longer kept.';
const AT_ONCE = 4;

/** A request about Learn that cannot be done as asked. */
export class LearnRequestError extends Error {
  constructor(
    readonly code:
      | 'slice_not_found'
      | 'writes_off'
      | 'note_unreadable'
      | 'not_kept'
      | 'bad_request'
      /** There is no flag-removal task to raise: no decision, or no flag recorded on the ladder. */
      | 'nothing_to_raise'
      /** The task cannot be raised through Rangefinder here: the text is for copying. */
      | 'copy_only',
    readonly status: 400 | 403 | 404 | 409 | 502,
    readonly reason?: string,
    /** More for the answer to carry: the gates a held act is to answer. */
    readonly more?: Record<string, unknown>,
  ) {
    super(code);
    this.name = 'LearnRequestError';
  }
}

export interface Kept<T> {
  note: T | null;
  /** Why nothing is shown although a note is there. */
  problem: string | null;
  /** Notes of the kind that do not read, where the tracker knows each by an id: a write goes beside them. */
  spare: string[];
  /** True when a note is there that cannot be read and cannot be spared: a write is then refused. */
  blocked: boolean;
}

/** One note of a kind that is one thing at a time and names its slice, read by the rule every such note goes by. */
export async function readKept<T extends { sliceKey: string }>(
  deps: { tracker: NoteReader },
  sliceKey: string,
  marker: string,
  what: string,
  parse: (text: string) => T | null,
): Promise<Kept<T>> {
  const picked = newestReadable(await deps.tracker.getNote(sliceKey, marker), (text) => parse(text) !== null);
  const spare = picked.damaged.map((one) => one.id);
  const problem = picked.damaged.length > 0 ? UNREADABLE(what) : null;
  if (!picked.note) return { note: null, problem, spare, blocked: false };
  const note = parse(picked.note.text);
  if (!note) return { note: null, problem: UNREADABLE(what), spare, blocked: true };
  if (!recordedFor(picked.note, sliceKey, note.sliceKey)) {
    return { note: null, problem: OF_ANOTHER(what), spare, blocked: true };
  }
  return { note, problem, spare, blocked: false };
}

const parseExpectation = (text: string): ExpectationNote | null => {
  const read = ExpectationNoteSchema.safeParse(readStructuredNote(text));
  return read.success ? read.data : null;
};

export const readExpectationNote = (deps: { tracker: NoteReader }, sliceKey: string) =>
  readKept(deps, sliceKey, EXPECTATION_MARKER, 'what this slice is expected to show', parseExpectation);

export const DECISION_MARKER = 'learn-decision';

const parseDecision = (text: string): LearnDecisionNote | null => {
  const read = LearnDecisionNoteSchema.safeParse(readStructuredNote(text));
  return read.success ? read.data : null;
};

export const readDecisionNote = (deps: { tracker: NoteReader }, sliceKey: string) =>
  readKept(deps, sliceKey, DECISION_MARKER, 'the Learn decision of this slice', parseDecision);

const shownDecision = ({ replaced: _replaced, ...one }: LearnDecision): ShownLearnDecision => one;

export function shownDecisions(note: LearnDecisionNote | null): LearnDecisions {
  const [current, ...replaced] = note?.decisions ?? [];
  return { current: current ? shownDecision(current) : null, replaced: replaced.map(shownDecision) };
}

/**
 * A reader that reads each ticket's comments once for both kinds of Learn note. Made for one
 * request and thrown away: it must never outlive a write.
 */
export const learnNotesOnce = (reader: NoteReader): NoteReader =>
  notesOnce(reader, [EXPECTATION_MARKER, DECISION_MARKER]);

/**
 * The same dependencies, with each ticket's Learn notes read once however many parts of one
 * request ask for them (the gates of the walk, and what is released and not decided). For one
 * read-only request: it must never outlive a write.
 */
export function withLearnNotesOnce<D extends Pick<Deps, 'tracker'>>(
  deps: D,
  /** Other kinds of note the same request reads of the same tickets: read in the same one listing. */
  beside: readonly string[] = [],
): D {
  // The gate log too: the walk reads it for a comment given at a flag step, from the same listing.
  const once = notesOnce(deps.tracker, [EXPECTATION_MARKER, DECISION_MARKER, GATE_LOG_MARKER, ...beside]);
  const tracker = new Proxy(deps.tracker, {
    get(target, property) {
      if (property === 'getNote') return once.getNote.bind(once);
      // Asked for several kinds together: answered from the same one reading, kind by kind.
      if (property === 'getNotes') {
        return async (sliceKey: string, markers: readonly string[]) =>
          Object.fromEntries(
            await Promise.all(
              markers.map(async (marker) => [marker, await once.getNote(sliceKey, marker)] as const),
            ),
          );
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { ...deps, tracker };
}

export const today = (deps: Pick<Deps, 'clock'>): string => deps.clock.now().toISOString().slice(0, 10);
export const personName = (user: User): string =>
  brief(user.name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), 80) || 'a signed-in person';

export function shownExpectation(note: ExpectationNote, day: string, earlier = false): Expectation {
  return {
    lines: note.lines,
    reviewOn: note.reviewOn,
    by: note.by,
    at: note.at,
    review: reviewDateSaid(note.reviewOn, day),
    earlier: earlier ? (note.earlier ?? []) : [],
  };
}

export async function sliceOrFail(deps: Pick<Deps, 'tracker'>, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new LearnRequestError('slice_not_found', 404);
  return slice;
}

/**
 * Whether the tracker, as it is configured, has a Closed stage at all: a status mapped to it, or
 * a label that says it. Where it has none, no card can be shown as closed; Learn works all the
 * same, and says so.
 */
export function closedStageMapped(tracker: {
  kind: string;
  statusMap?: Record<string, string> | undefined;
  stageLabels?: Record<string, unknown> | undefined;
}): boolean {
  if (tracker.kind === 'memory') return true;
  if (tracker.kind !== 'jira' && tracker.kind !== 'jira-server') return false;
  return (
    Object.values(tracker.statusMap ?? {}).includes('closed') ||
    Object.keys(tracker.stageLabels ?? {}).includes('closed')
  );
}

const COPY_ONLY_GROUPED =
  'This slice is shown from several stories, and Rangefinder cannot say which story the task belongs under. Copy the text and raise the task in the tracker.';
const COPY_ONLY_WRITES =
  'Writing to the tracker is switched off here. Copy the text and raise the task in the tracker.';
const RAISED = /^Flag-removal task raised: ([A-Za-z][A-Za-z0-9_]*-\d+)$/;

const severalStories = (slice: Slice): boolean => (slice.grouped?.from.length ?? 0) > 1;

/**
 * The flag-removal prompt: once a Learn decision is recorded, while the slice's flag is still
 * recorded on the ladder. The text to use is made here; nothing is raised until a person asks.
 * A reading that fails says nothing: the prompt is advice, and the page stands without it.
 */
async function flagRemovalOf(
  deps: LearnDeps,
  slice: Slice,
  decision: ShownLearnDecision | null,
  reviewOn: string | null,
): Promise<FlagRemoval | null> {
  if (decision === null || !deps.flags) return null;
  try {
    const reading = await deps.flags.read(slice.key);
    const state = reading.unreadable === true ? null : flagState(reading.steps);
    // The flag's one name: the approved plan's, or what a person recorded.
    const [named, log] = await Promise.all([readFlagName(deps.tracker, slice), readGateLog(deps, slice.key)]);
    const flagName = named.said.name;
    // What the flag service says, beside the record: whether it still has the flag, or when it was removed.
    const service = await flagServiceView(deps, flagName, state);
    // Nothing recorded: the prompt is still there while the service shows the flag, and says where its rung is from.
    const fromService = state === null && service?.existence === 'there' && service.rung !== null;
    if (state === null && !fromService) return null;
    const rung = state?.rung ?? service?.rung ?? 'off';
    const raised = log.map((entry) => RAISED.exec(entry.what)?.[1]).find((key) => key !== undefined);
    const canCreate = deps.trackerWriter !== null && !severalStories(slice);
    return {
      flagName,
      rung,
      rungFrom: state ? ('recorded' as const) : ('service' as const),
      ...(service ? { service } : {}),
      ...flagRemovalTask({
        sliceKey: slice.key,
        sliceTitle: brief(slice.title, 200),
        flagName,
        rung,
        reviewOn,
        decision,
      }),
      canCreate,
      whyNot: canCreate ? null : severalStories(slice) ? COPY_ONLY_GROUPED : COPY_ONLY_WRITES,
      task: raised ?? null,
    };
  } catch (error) {
    if (error instanceof PortUnavailableError) return null;
    throw error;
  }
}

async function page(deps: LearnDeps, slice: Slice): Promise<LearnResponse> {
  const notes = { tracker: learnNotesOnce(deps.tracker) };
  const [kept, decided] = await Promise.all([
    readExpectationNote(notes, slice.key),
    readDecisionNote(notes, slice.key),
  ]);
  const decision = shownDecisions(decided.note);
  const fund = await fundToReadAgain(deps, slice);
  return {
    canWrite: deps.trackerWriter !== null,
    expectation: kept.note ? shownExpectation(kept.note, today(deps), true) : null,
    decision,
    flagRemoval: await flagRemovalOf(deps, slice, decision.current, kept.note?.reviewOn ?? null),
    // The fund note of the slice's feature, to be read again beside the decision.
    ...(fund ? { fund } : {}),
    closedMapped: closedStageMapped(deps.config.tracker),
    notices: [kept.problem, decided.problem].filter((one): one is string => one !== null),
  };
}

const NO_EXPECTATION_DECIDED =
  'No expectation was written down for this slice, so the decision says nothing of what was seen against one.';
const EXPECTATION_UNREADABLE_DECIDED =
  'The expectation on this slice could not be read, so the decision says nothing of what was seen against it.';
const EARLIEST_DECISION_DROPPED = 'The earliest of the earlier decisions is no longer kept.';

/**
 * One person's explicit act: having looked, continue, change or stop. Recorded with why and what
 * was seen against each expectation, in their name, on this day. A decision is never edited: a
 * later one is recorded in its place and the earlier stays in the note as it was made, marked as
 * replaced. Any signed-in person may record one: Rangefinder knows no one's team.
 */
export async function recordLearnDecision(
  deps: LearnDeps,
  sliceKey: string,
  request: LearnDecisionRequest,
  user: User,
): Promise<LearnResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = deps.trackerWriter;
  if (!writer) throw new LearnRequestError('writes_off', 409);
  return oneAtATime(`${DECISION_MARKER}\u0001${slice.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const [kept, expected] = await Promise.all([
      readDecisionNote(deps, slice.key),
      readExpectationNote(deps, slice.key),
    ]);
    if (kept.blocked) throw new LearnRequestError('note_unreadable', 409, kept.problem ?? undefined);
    const lines = expected.note?.lines ?? [];
    // A note that is there and cannot be read is not "none written": what it holds is not known.
    const unreadable = expected.note === null && expected.problem !== null;
    if (request.seen.length !== lines.length) {
      throw new LearnRequestError(
        'bad_request',
        400,
        unreadable
          ? 'The expectation on this slice could not be read, so there is nothing to say what was seen against.'
          : lines.length === 0
            ? 'No expectation is written down for this slice, so there is nothing to say what was seen against.'
            : `Say what was seen against each of the ${lines.length} expectation${lines.length === 1 ? '' : 's'}: met, not met or could not tell, with a line.`,
      );
    }
    const made: LearnDecision = {
      decision: request.decision,
      why: request.why.trim(),
      // The expectation's own words, as they stand now: the decision keeps what it was made against.
      seen: request.seen.map((one, at) => ({
        expect: lines[at]?.expect ?? '',
        ...(lines[at]?.number ? { number: lines[at]?.number } : {}),
        ...(lines[at]?.measuredIn ? { measuredIn: lines[at]?.measuredIn } : {}),
        result: one.result,
        line: one.line.trim(),
      })),
      ...(request.followUp ? { followUp: request.followUp.trim() } : {}),
      ...(request.flag ? { flag: request.flag.trim() } : {}),
      by: personName(user),
      at: deps.clock.now().toISOString(),
    };
    const earlier = (kept.note?.decisions ?? []).map((one) => ({ ...one, replaced: true as const }));
    const note: LearnDecisionNote = LearnDecisionNoteSchema.parse({
      version: LEARN_VERSION,
      sliceKey: kept.note?.sliceKey ?? slice.key,
      decisions: [made, ...earlier].slice(0, MAX_REPLACED_LEARN_DECISIONS + 1),
    });
    const words = learnDecisionNoteLines({ ...note, sliceKey: slice.key });
    let written: Awaited<ReturnType<typeof writer.upsertNote>>;
    try {
      written = await writer.upsertNote(slice.key, {
        marker: DECISION_MARKER,
        text: structuredNoteText(words.summary, note, words.more),
        actor: user,
        ...(kept.spare.length > 0 ? { spare: kept.spare } : {}),
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new LearnRequestError('slice_not_found', 404);
    const back = await readDecisionNote(deps, slice.key);
    if (back.note?.decisions[0]?.at !== made.at || back.note.decisions[0]?.why !== made.why) {
      throw new LearnRequestError(
        'not_kept',
        502,
        'The decision could not be read back from the ticket as it was recorded. Read the page again before trying once more.',
      );
    }
    await recordGate(deps, slice.key, `Learn decision: ${made.decision}. ${brief(made.why, 200)}`, user);
    const answer = await page(deps, slice);
    const notices = [...answer.notices];
    if (unreadable) notices.push(EXPECTATION_UNREADABLE_DECIDED);
    else if (lines.length === 0) notices.push(NO_EXPECTATION_DECIDED);
    if (earlier.length > MAX_REPLACED_LEARN_DECISIONS) notices.push(EARLIEST_DECISION_DROPPED);
    return { ...answer, notices: notices.slice(0, 8) };
  });
}

/** What a slice's page shows of Learn. Reads only. */
export async function readLearn(deps: LearnDeps, sliceKey: string): Promise<LearnResponse> {
  return page(deps, await sliceOrFail(deps, sliceKey));
}

/**
 * One person's explicit act: this is what we expect to see, and this is the day we will look.
 * Replaces the slice's note of this kind, keeping the last few versions before it. A note that
 * cannot be read is never written over: where the tracker can tell it apart the new one goes
 * beside it, and otherwise the act is refused. A date already past is kept, and said.
 */
export async function writeExpectation(
  deps: LearnDeps,
  sliceKey: string,
  request: ExpectationRequest,
  user: User,
): Promise<LearnResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = deps.trackerWriter;
  if (!writer) throw new LearnRequestError('writes_off', 409);
  return oneAtATime(`${EXPECTATION_MARKER}\u0001${slice.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const kept = await readExpectationNote(deps, slice.key);
    if (kept.blocked) throw new LearnRequestError('note_unreadable', 409, kept.problem ?? undefined);
    const note: ExpectationNote = ExpectationNoteSchema.parse({
      version: LEARN_VERSION,
      sliceKey: kept.note?.sliceKey ?? slice.key,
      lines: request.lines.map((one) => ({
        expect: one.expect.trim(),
        ...(one.number ? { number: one.number.trim() } : {}),
        ...(one.measuredIn ? { measuredIn: one.measuredIn.trim() } : {}),
      })),
      reviewOn: request.reviewOn,
      by: personName(user),
      at: deps.clock.now().toISOString(),
      ...(kept.note
        ? {
            earlier: [
              { lines: kept.note.lines, reviewOn: kept.note.reviewOn, by: kept.note.by, at: kept.note.at },
              ...(kept.note.earlier ?? []),
            ].slice(0, MAX_EARLIER_EXPECTATIONS),
          }
        : {}),
    });
    const words = expectationNoteLines({ ...note, sliceKey: slice.key });
    let written: Awaited<ReturnType<typeof writer.upsertNote>>;
    try {
      written = await writer.upsertNote(slice.key, {
        marker: EXPECTATION_MARKER,
        text: structuredNoteText(words.summary, note, words.more),
        actor: user,
        ...(kept.spare.length > 0 ? { spare: kept.spare } : {}),
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new LearnRequestError('slice_not_found', 404);
    // What is answered is what the ticket now holds; and it must be this act's.
    const back = await readExpectationNote(deps, slice.key);
    if (back.note?.at !== note.at || back.note.reviewOn !== note.reviewOn) {
      throw new LearnRequestError(
        'not_kept',
        502,
        'The expectation could not be read back from the ticket as it was written. Read the page again before trying once more.',
      );
    }
    await recordGate(
      deps,
      slice.key,
      `Expectation written: ${note.lines.length} line${note.lines.length === 1 ? '' : 's'}, review on ${note.reviewOn}`,
      user,
    );
    const answer = await page(deps, slice);
    const notices = [...answer.notices];
    if (reviewDateSaid(note.reviewOn, today(deps)).state === 'passed') {
      notices.push(`The review date, ${note.reviewOn}, is already past: it was kept as written.`);
    }
    if ((kept.note?.earlier ?? []).length >= MAX_EARLIER_EXPECTATIONS) notices.push(EARLIEST_DROPPED);
    return { ...answer, notices: notices.slice(0, 8) };
  });
}

/** What several slices hold, each read once, a few at a time. A slice that cannot be read says so. */
export async function learnFor(
  deps: Pick<Deps, 'tracker' | 'clock'>,
  keys: readonly string[],
): Promise<LearnList> {
  const wanted = [...new Set(keys)];
  const day = today(deps);
  const read = await inBatches(wanted, AT_ONCE, async (key) => {
    try {
      const kept = await readExpectationNote(deps, key);
      return {
        key,
        expectation: kept.note ? shownExpectation(kept.note, day) : null,
        unreadable: kept.problem !== null,
      };
    } catch (error) {
      if (error instanceof PortUnavailableError) return { key, expectation: null, unreadable: true };
      throw error;
    }
  });
  return { slices: read };
}

/**
 * One person's explicit act: raise the flag-removal task under the slice, through the tracker's
 * writer as every task Rangefinder creates is, in their name. Only where the prompt stands (a
 * decision recorded, the flag still on the ladder). One task for a slice: asking twice creates
 * nothing twice. For a slice shown from several stories nothing is created: the text is copied.
 */
export async function raiseFlagRemovalTask(
  deps: LearnDeps,
  sliceKey: string,
  user: User,
): Promise<LearnResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = deps.trackerWriter;
  if (!writer) throw new LearnRequestError('writes_off', 409);
  // One at a time for a slice: three people asking at once make one task, and one line says so.
  return oneAtATime(`flag-removal\u0001${slice.key}`, () => raiseOnce(deps, slice, writer, user));
}

async function raiseOnce(
  deps: LearnDeps,
  slice: Slice,
  writer: NonNullable<Deps['trackerWriter']>,
  user: User,
): Promise<LearnResponse> {
  const before = await page(deps, slice);
  const prompt = before.flagRemoval;
  if (!prompt) {
    throw new LearnRequestError(
      'nothing_to_raise',
      409,
      'There is no flag-removal task to raise: it is prompted once a Learn decision is recorded while the flag is still recorded on the ladder.',
    );
  }
  if (!prompt.canCreate) throw new LearnRequestError('copy_only', 409, prompt.whyNot ?? COPY_ONLY_GROUPED);
  let made: Awaited<ReturnType<typeof writer.createTasks>>;
  try {
    made = await writer.createTasks(
      slice.key,
      [{ ref: FLAG_REMOVAL_REF, title: prompt.title, description: prompt.text, repo: null }],
      user,
    );
  } catch (error) {
    if (error instanceof SliceStoriesRefusedError)
      throw new LearnRequestError('copy_only', 409, COPY_ONLY_GROUPED);
    throw error;
  } finally {
    deps.tracker.forget?.();
  }
  if (made === null) throw new LearnRequestError('slice_not_found', 404);
  const key = (made.created[0] ?? made.existing[0])?.key;
  // The line is written once, by whoever raised the task: asking again says nothing more.
  if (key !== undefined && prompt.task !== key) {
    await recordGate(deps, slice.key, `Flag-removal task raised: ${key}`, user);
    deps.tracker.forgetNotes?.();
  }
  const after = await page(deps, slice);
  // The answer names the task even where its line in the gate log could not be written.
  return after.flagRemoval && key !== undefined && after.flagRemoval.task === null
    ? { ...after, flagRemoval: { ...after.flagRemoval, task: key } }
    : after;
}
