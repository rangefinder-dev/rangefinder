import {
  type Evidence,
  type EvidenceNote,
  EvidenceNoteSchema,
  type EvidenceRun,
  emptyEvidence,
  MAX_DECISIONS_KEPT,
  MAX_EVIDENCE_HISTORY,
  MAX_EVIDENCE_RUNS,
  mergeEvidence,
  PROOF_NOTE_MARKER,
  type ReleaseDecision,
  ReleaseDecisionsNoteSchema,
  type SliceEvidence,
  type SystemProof,
  type User,
  withoutFuture,
} from '@rangefinder-dev/core';
import {
  everyNote,
  type KeepOptions,
  keepVerified,
  NoteOfAnotherError,
  type NoteReader,
  NoteUnreadableError,
  oneAtATime,
  type ReadNote,
  readNotes,
  readStructuredNote,
  recordedFor,
  StructuredNoteTooLongError,
  structuredNoteText,
  type TrackerWriter,
} from '@rangefinder-dev/ports';

/**
 * Proof and release decisions are kept in the tracker, as notes on the slice, replaced in place:
 * the same way the plan is. Proof is one note to an environment, so that one busy environment
 * cannot use up another's room. Rangefinder keeps none of it anywhere else.
 */
export const proofMarker = (environment: string): string => `${PROOF_NOTE_MARKER}:${environment}`;
export const RELEASE_DECISION_MARKER = 'release-decision';

interface Keeper {
  tracker: NoteReader;
  writer: TrackerWriter;
}

/** The proof note of one environment has no room left even with all its history dropped. */
export class EvidenceNoteFullError extends Error {
  constructor(sliceKey: string, environment: string, inForce: number) {
    super(
      `The proof note for ${environment} on ${sliceKey} is full: it holds ${inForce} results in force, and all the history that could be dropped has been. Nothing was written. To make room, delete Rangefinder's proof note for ${environment} on the ticket (that environment's evidence then starts afresh from the next run), or split the slice: it has more examples than one slice should.`,
    );
    this.name = 'EvidenceNoteFullError';
  }
}

export interface EvidenceRead {
  /** Null when nothing readable is recorded in any environment. */
  evidence: SliceEvidence | null;
  /** The environments whose note is there and could not be read: never treated as empty. */
  unreadable: string[];
  /** For each of those, the story the note is on, where the tracker says. */
  unreadableOn?: Record<string, string>;
  /**
   * The environments (among `unreadable`) whose note is not damaged at all: it is a whole proof
   * note that names another slice, by the key it names.
   */
  ofAnother?: Record<string, string>;
  /** How many results were left out for being dated in the future. */
  ignored: number;
}

type Parsed =
  | { state: 'none' }
  | { state: 'unreadable'; on: string | undefined }
  /** A whole proof note of this environment that names another slice. */
  | { state: 'other'; on: string | undefined; key: string }
  | { state: 'read'; note: EvidenceNote };

const sameAs = <T>(held: readonly T[], one: T): boolean => {
  const text = JSON.stringify(one);
  return held.some((other) => JSON.stringify(other) === text);
};

/**
 * One environment's evidence. Where a slice shown from several stories holds a proof note on
 * more than one of them, it is the union of them all: every result, by example, flag state and
 * kind, the newest of each in force and the rest history. Nothing a story holds is left out
 * because another story's note is newer. A note that is there and does not parse as this
 * environment's proof is unreadable, and says which story it is on.
 */
function parseProof(note: ReadNote | null | undefined, sliceKey: string, environment: string): Parsed {
  const every = everyNote(note);
  if (every.length === 0) return { state: 'none' };
  const parsed: EvidenceNote[] = [];
  for (const one of every) {
    const read = EvidenceNoteSchema.safeParse(readStructuredNote(one.text));
    // Whose it is, is the tracker's to say: for a slice of stories it answers only with notes made for the slice.
    if (!read.success || read.data.environment !== environment) return { state: 'unreadable', on: one.on };
    if (!recordedFor(note, sliceKey, read.data.sliceKey)) {
      return { state: 'other', on: one.on ?? sliceKey, key: read.data.sliceKey };
    }
    parsed.push(read.data);
  }
  const [first, ...others] = parsed as [EvidenceNote, ...EvidenceNote[]];
  if (others.length === 0) return { state: 'read', note: first };
  let all: SliceEvidence = {
    sliceKey,
    entries: first.entries,
    system: first.system,
    history: first.history,
    runs: first.runs,
  };
  for (const other of others) {
    all = mergeEvidence(all, sliceKey, { entries: other.entries, system: other.system });
    const history = [...all.history];
    for (const entry of other.history) if (!sameAs(history, entry)) history.push(entry);
    const runs = [...all.runs];
    for (const run of other.runs) {
      if (
        !runs.some(
          (held) => held.at === run.at && held.environment === run.environment && held.flag === run.flag,
        )
      ) {
        runs.push(run);
      }
    }
    const byTime = (a: { at: string }, b: { at: string }) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
    all = {
      ...all,
      // The oldest history gives way first; a result in force never does.
      history: history.sort(byTime).slice(-MAX_EVIDENCE_HISTORY),
      runs: runs.sort(byTime).slice(-MAX_EVIDENCE_RUNS),
    };
  }
  return {
    state: 'read',
    note: {
      ...first,
      sliceKey: first.sliceKey,
      entries: all.entries,
      system: all.system,
      history: all.history,
      runs: all.runs,
    },
  };
}

/**
 * The evidence kept on a slice, across the environments given, in one reading of its ticket where
 * the tracker can. A note that is there and cannot be read (a newer version's, typed over, or
 * copied from another ticket) is named in `unreadable`: it is never taken for "no evidence".
 * Results dated in the future are left out and counted. Whose note it is, is the tracker's to check.
 */
export async function readEvidence(
  tracker: NoteReader,
  sliceKey: string,
  environments: readonly string[],
  now: Date,
): Promise<EvidenceRead> {
  const notes = await readNotes(tracker, sliceKey, environments.map(proofMarker));
  let all: SliceEvidence | null = null;
  const unreadable: string[] = [];
  const unreadableOn: Record<string, string> = {};
  const ofAnother: Record<string, string> = {};
  for (const environment of environments) {
    const parsed = parseProof(notes[proofMarker(environment)], sliceKey, environment);
    if (parsed.state === 'unreadable' || parsed.state === 'other') {
      unreadable.push(environment);
      if (parsed.on !== undefined) unreadableOn[environment] = parsed.on;
      if (parsed.state === 'other') ofAnother[environment] = parsed.key;
    }
    if (parsed.state !== 'read') continue;
    all ??= emptyEvidence(sliceKey);
    all.entries.push(...parsed.note.entries);
    all.system.push(...parsed.note.system);
    all.history.push(...parsed.note.history);
    all.runs.push(...parsed.note.runs);
  }
  const on = {
    ...(Object.keys(unreadableOn).length > 0 ? { unreadableOn } : {}),
    ...(Object.keys(ofAnother).length > 0 ? { ofAnother } : {}),
  };
  if (all === null) return { evidence: null, unreadable, ignored: 0, ...on };
  const { evidence, ignored } = withoutFuture(all, now);
  return { evidence, unreadable, ignored, ...on };
}

function proofSummary(note: EvidenceNote): string {
  const examples = new Set(note.entries.map((entry) => entry.exampleId)).size;
  return `Proof for ${note.sliceKey} in ${note.environment}: results for ${examples} example${examples === 1 ? '' : 's'}.`;
}

/**
 * The note for one environment's evidence, and the evidence as it is then kept. When it would not
 * fit, the history gives way, oldest first, and then all but the last run: both are bounded by
 * design and neither is a result in force. Results in force are never cut: if they alone do not
 * fit, EvidenceNoteFullError, which says what to do.
 */
export function evidenceNote(
  sliceKey: string,
  environment: string,
  evidence: SliceEvidence,
): { text: string; kept: EvidenceNote } {
  let kept: EvidenceNote = EvidenceNoteSchema.parse({
    version: 2,
    sliceKey,
    environment,
    entries: evidence.entries,
    system: evidence.system,
    history: evidence.history,
    runs: evidence.runs,
  });
  for (;;) {
    try {
      return { text: structuredNoteText(proofSummary(kept), kept), kept };
    } catch (error) {
      if (!(error instanceof StructuredNoteTooLongError)) throw error;
      if (kept.history.length > 0)
        kept = { ...kept, history: kept.history.slice(Math.ceil(kept.history.length / 4)) };
      else if (kept.runs.length > 1) kept = { ...kept, runs: kept.runs.slice(1) };
      else throw new EvidenceNoteFullError(sliceKey, environment, kept.entries.length + kept.system.length);
    }
  }
}

const asEvidence = (note: EvidenceNote | null, sliceKey: string): SliceEvidence | null =>
  note === null
    ? null
    : { sliceKey, entries: note.entries, system: note.system, history: note.history, runs: note.runs };

export interface AddOptions extends KeepOptions {
  /** False to skip the in-process queue: only for a test that stands for two separate processes. */
  lock?: boolean;
}

/** Reads one environment's note for a write: throws for a note that cannot be read. */
async function proofForWrite(
  tracker: NoteReader,
  sliceKey: string,
  environment: string,
): Promise<EvidenceNote | null> {
  const marker = proofMarker(environment);
  // Read to be written, and to be read back: never from what was read a moment ago.
  tracker.forgetNotes?.();
  const parsed = parseProof(await tracker.getNote(sliceKey, marker), sliceKey, environment);
  if (parsed.state === 'other') throw new NoteOfAnotherError(marker, parsed.on, parsed.key);
  if (parsed.state === 'unreadable') throw new NoteUnreadableError(marker, parsed.on);
  return parsed.state === 'read' ? parsed.note : null;
}

/**
 * Adds what a run or a person has just shown in one environment to that environment's note, and
 * makes sure it stayed. One writer at a time in this process; and since another process (a second
 * build job) may write the same note at the same moment, what was written is read back, and when
 * this write's results are not there it is merged and written again, a few times. Answers with
 * the note as kept, or null when the slice is not there. Rejects with NoteUnreadableError when
 * the note cannot be read (it is not written over), EvidenceNoteFullError when there is no room,
 * and NoteNotKeptError when the write never stayed.
 */
export async function addEvidence(
  { tracker, writer }: Keeper,
  sliceKey: string,
  environment: string,
  incoming: { entries?: readonly Evidence[]; system?: readonly SystemProof[]; run?: EvidenceRun | undefined },
  actor: User,
  options: AddOptions = {},
): Promise<EvidenceNote | null> {
  const marker = proofMarker(environment);
  const work = () =>
    keepVerified<EvidenceNote>({
      read: () => proofForWrite(tracker, sliceKey, environment),
      write: async (held) => {
        const { text } = evidenceNote(
          sliceKey,
          environment,
          mergeEvidence(asEvidence(held, sliceKey), sliceKey, incoming),
        );
        // A union: everything every story's proof note held is in it.
        return (await writer.upsertNote(sliceKey, { marker, text, actor, union: true })) !== null;
      },
      // Held, or since replaced by something newer in the same place: either way it was not lost.
      holds: (back) =>
        back !== null &&
        (incoming.entries ?? []).every((mine) =>
          back.entries.some(
            (kept) =>
              kept.exampleId === mine.exampleId &&
              kept.flag === mine.flag &&
              kept.kind === mine.kind &&
              kept.at >= mine.at,
          ),
        ) &&
        (incoming.system ?? []).every((mine) =>
          back.system.some(
            (kept) => kept.flag === mine.flag && kept.kind === mine.kind && kept.at >= mine.at,
          ),
        ),
      options,
    });
  return options.lock === false ? work() : oneAtATime(`${sliceKey}\u0001${marker}`, work);
}

/**
 * Records that a person has looked and the run's test still fits the example as it is now worded:
 * every automated result for that example and wording in the environment that was waiting on it.
 * How many were marked; 0 when there was nothing to confirm, and then nothing is written.
 */
export async function confirmWording(
  { tracker, writer }: Keeper,
  sliceKey: string,
  environment: string,
  exampleId: string,
  hash: string,
  actor: User,
  now: Date,
): Promise<number> {
  const marker = proofMarker(environment);
  const waiting = (entry: Evidence) =>
    entry.kind === 'automated' &&
    entry.exampleId === exampleId &&
    entry.exampleHash === hash &&
    entry.unconfirmed === true &&
    entry.confirmedBy === undefined;
  const by = actor.name.slice(0, 80);
  let marked = 0;
  return oneAtATime(`${sliceKey}\u0001${marker}`, async () => {
    const kept = await keepVerified<EvidenceNote>({
      read: () => proofForWrite(tracker, sliceKey, environment),
      write: async (held) => {
        if (held === null) return false;
        marked = Math.max(marked, held.entries.filter(waiting).length);
        if (marked === 0) return false;
        const entries = held.entries.map((entry) =>
          waiting(entry) ? { ...entry, confirmedBy: by, confirmedAt: now.toISOString() } : entry,
        );
        const { text } = evidenceNote(sliceKey, environment, {
          ...(asEvidence(held, sliceKey) as SliceEvidence),
          entries,
        });
        // A union: everything every story's proof note held is in it.
        return (await writer.upsertNote(sliceKey, { marker, text, actor, union: true })) !== null;
      },
      holds: (back) => back !== null && !back.entries.some(waiting),
    });
    return kept === null ? 0 : marked;
  });
}

export interface DecisionsRead {
  decisions: ReleaseDecision[];
  /** True when there is a note and it could not be read: not the same as no decision. */
  unreadable: boolean;
  /** The story the note that could not be read is on, where the tracker says. */
  on?: string;
  /** Set when the note is not damaged: it is a whole decision note that names this other slice. */
  ofAnother?: string;
}

/**
 * The release decisions kept on a slice. Where a slice shown from several stories holds a
 * decision note on more than one of them, every decision any of them holds, each once, in the
 * order they were made: none is left out because another story's note is newer.
 */
export async function readDecisions(tracker: NoteReader, sliceKey: string): Promise<DecisionsRead> {
  const note = await tracker.getNote(sliceKey, RELEASE_DECISION_MARKER);
  const decisions: ReleaseDecision[] = [];
  for (const one of everyNote(note)) {
    const read = ReleaseDecisionsNoteSchema.safeParse(readStructuredNote(one.text));
    if (!read.success) {
      return { decisions: [], unreadable: true, ...(one.on !== undefined ? { on: one.on } : {}) };
    }
    if (!recordedFor(note, sliceKey, read.data.sliceKey)) {
      return { decisions: [], unreadable: true, on: one.on ?? sliceKey, ofAnother: read.data.sliceKey };
    }
    for (const decision of read.data.decisions) if (!sameAs(decisions, decision)) decisions.push(decision);
  }
  decisions.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  if (everyNote(note).length < 2) return { decisions, unreadable: false };
  // From several notes: a person's newer decision for a release stands in place of their older
  // one, as it does within one note. Another person's is never displaced.
  const newest = decisions.filter(
    (one, at) =>
      !decisions.some(
        (later, place) =>
          place > at &&
          later.versionId === one.versionId &&
          later.email.toLowerCase() === one.email.toLowerCase(),
      ),
  );
  return { decisions: newest, unreadable: false };
}

/**
 * Keeps a decision on one slice: the newest of this person for its release, beside the other
 * decisions held (the newest five in all), and makes sure it stayed. False when the slice is not there. Rejects
 * with NoteUnreadableError when the note there cannot be read, and NoteNotKeptError when the
 * write never stayed.
 */
export async function keepDecision(
  { tracker, writer }: Keeper,
  sliceKey: string,
  decision: ReleaseDecision,
  actor: User,
): Promise<boolean> {
  const words = `Release decision for ${decision.release}: ${decision.decision === 'release' ? 'release' : 'do not release'}, by ${decision.by} on ${decision.at.slice(0, 10)}.`;
  const readForWrite = async (): Promise<ReleaseDecision[] | null> => {
    tracker.forgetNotes?.();
    const read = await readDecisions(tracker, sliceKey);
    if (read.ofAnother !== undefined) {
      throw new NoteOfAnotherError(RELEASE_DECISION_MARKER, read.on, read.ofAnother);
    }
    if (read.unreadable) throw new NoteUnreadableError(RELEASE_DECISION_MARKER, read.on);
    return read.decisions;
  };
  const kept = await oneAtATime(`${sliceKey}\u0001${RELEASE_DECISION_MARKER}`, () =>
    keepVerified<ReleaseDecision[]>({
      read: readForWrite,
      write: async (held) => {
        // The newest decision of each person for each release: two owners who decide differently are both kept.
        const others = (held ?? []).filter(
          (one) =>
            one.versionId !== decision.versionId || one.email.toLowerCase() !== decision.email.toLowerCase(),
        );
        const decisions = [...others, decision]
          .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
          .slice(-MAX_DECISIONS_KEPT);
        const text = structuredNoteText(words, { version: 1, sliceKey, decisions });
        return (
          (await writer.upsertNote(sliceKey, {
            marker: RELEASE_DECISION_MARKER,
            text,
            actor,
            union: true,
          })) !== null
        );
      },
      holds: (back) =>
        (back ?? []).some(
          (one) =>
            one.versionId === decision.versionId &&
            one.email.toLowerCase() === decision.email.toLowerCase() &&
            one.at >= decision.at,
        ),
    }),
  );
  return kept !== null;
}
