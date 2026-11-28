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
  type DamagedNote,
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
 * Proof and release decisions are kept in the tracker, as notes on the slice, each note written
 * again in place the same way the plan is. What a note holds is only added to: a decision that a
 * later one replaces stays in it, marked. Proof is one note to an environment, so that one busy environment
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
  /**
   * Proof notes that could not be read while another story's could: the environment and the
   * story. What the other stories hold is read; these are said, and are never written over.
   */
  damaged?: Array<{ environment: string; on: string }>;
  /** How many results were left out for being dated in the future. */
  ignored: number;
}

type Parsed =
  | { state: 'none' }
  /** `damaged`: every note of the kind, when each is known by an id: a write may then go beside them. */
  | { state: 'unreadable'; on: string | undefined; damaged?: DamagedNote[] }
  /** A whole proof note of this environment that names another slice. */
  | { state: 'other'; on: string | undefined; key: string }
  | { state: 'read'; note: EvidenceNote; damaged: DamagedNote[] };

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
  const damaged: DamagedNote[] = [];
  for (const one of every) {
    const read = EvidenceNoteSchema.safeParse(readStructuredNote(one.text));
    if (!read.success || read.data.environment !== environment) {
      // On a story of a slice kept by its title: the others are still read, and this one is named.
      if (one.on !== undefined && one.id !== undefined) {
        damaged.push({ on: one.on, id: one.id });
        continue;
      }
      return { state: 'unreadable', on: one.on };
    }
    // Whose it is, is the tracker's to say: for a slice of stories it answers only with notes made for the slice.
    if (!recordedFor(note, sliceKey, read.data.sliceKey)) {
      return { state: 'other', on: one.on ?? sliceKey, key: read.data.sliceKey };
    }
    parsed.push(read.data);
  }
  // Every one of them damaged: nothing of the kind can be read, and it is not taken for empty.
  if (parsed.length === 0) return { state: 'unreadable', on: damaged[0]?.on, damaged };
  const [first, ...others] = parsed as [EvidenceNote, ...EvidenceNote[]];
  if (others.length === 0) return { state: 'read', note: first, damaged };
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
    damaged,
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
  const damagedNotes: Array<{ environment: string; on: string }> = [];
  for (const environment of environments) {
    const parsed = parseProof(notes[proofMarker(environment)], sliceKey, environment);
    if (parsed.state === 'unreadable' || parsed.state === 'other') {
      unreadable.push(environment);
      if (parsed.on !== undefined) unreadableOn[environment] = parsed.on;
      if (parsed.state === 'other') ofAnother[environment] = parsed.key;
    }
    if (parsed.state !== 'read') continue;
    for (const one of parsed.damaged) damagedNotes.push({ environment, on: one.on });
    all ??= emptyEvidence(sliceKey);
    all.entries.push(...parsed.note.entries);
    all.system.push(...parsed.note.system);
    all.history.push(...parsed.note.history);
    all.runs.push(...parsed.note.runs);
  }
  const on = {
    ...(Object.keys(unreadableOn).length > 0 ? { unreadableOn } : {}),
    ...(Object.keys(ofAnother).length > 0 ? { ofAnother } : {}),
    ...(damagedNotes.length > 0 ? { damaged: damagedNotes } : {}),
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

/**
 * Reads one environment's note for a write: throws for a note that cannot be read. `spare` is
 * given the notes that could not be read while others could: the write must not replace them.
 */
async function proofForWrite(
  tracker: NoteReader,
  sliceKey: string,
  environment: string,
  spare: string[] = [],
  tried?: { beside: boolean },
): Promise<EvidenceNote | null> {
  const marker = proofMarker(environment);
  // Read to be written, and to be read back: never from what was read a moment ago.
  tracker.forgetNotes?.();
  const parsed = parseProof(await tracker.getNote(sliceKey, marker), sliceKey, environment);
  if (parsed.state === 'other') throw new NoteOfAnotherError(marker, parsed.on, parsed.key);
  spare.length = 0;
  // Every note of the kind unreadable, each a note of its own that can be left alone: the
  // slice's own is written beside them, and they are never replaced.
  if (parsed.state === 'unreadable' && (parsed.damaged?.length ?? 0) > 0) {
    // Once only: written beside them and still not readable, it is refused in plain words, not tried again.
    if (tried?.beside === true) throw new NoteUnreadableError(marker, parsed.on);
    if (tried) tried.beside = true;
    for (const one of parsed.damaged ?? []) if (one.id !== undefined) spare.push(one.id);
    return null;
  }
  if (parsed.state === 'unreadable') throw new NoteUnreadableError(marker, parsed.on);
  if (parsed.state !== 'read') return null;
  for (const one of parsed.damaged) if (one.id !== undefined) spare.push(one.id);
  return parsed.note;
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
  const spare: string[] = [];
  const tried = { beside: false };
  const work = () =>
    keepVerified<EvidenceNote>({
      read: () => proofForWrite(tracker, sliceKey, environment, spare, tried),
      write: async (held) => {
        const { text } = evidenceNote(
          sliceKey,
          environment,
          mergeEvidence(asEvidence(held, sliceKey), sliceKey, incoming),
        );
        // A union: everything every story's proof note held is in it.
        return (await writer.upsertNote(sliceKey, { marker, text, actor, union: true, spare })) !== null;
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
  const spare: string[] = [];
  const tried = { beside: false };
  return oneAtATime(`${sliceKey}\u0001${marker}`, async () => {
    const kept = await keepVerified<EvidenceNote>({
      read: () => proofForWrite(tracker, sliceKey, environment, spare, tried),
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
        return (await writer.upsertNote(sliceKey, { marker, text, actor, union: true, spare })) !== null;
      },
      holds: (back) => back !== null && !back.entries.some(waiting),
    });
    return kept === null ? 0 : marked;
  });
}

/**
 * The decision note has no room for one more decision, and everything in it stands for the pack
 * in hand: none of those is let go, so the write is refused and nothing is written.
 */
export class DecisionNoteFullError extends Error {
  constructor() {
    super(
      'The decision note on this slice is full of decisions that stand for the release as it is now, and none of them is let go to make room. Nothing was written.',
    );
    this.name = 'DecisionNoteFullError';
  }
}

export interface DecisionsRead {
  decisions: ReleaseDecision[];
  /** True when there is a note and it could not be read: not the same as no decision. */
  unreadable: boolean;
  /** The story the note that could not be read is on, where the tracker says. */
  on?: string;
  /** Set when the note is not damaged: it is a whole decision note that names this other slice. */
  ofAnother?: string;
  /** How many older decisions the note has had to let go to stay within its bounds. */
  dropped?: number;
  /** Decision notes that could not be read while another story's could. Never written over. */
  damaged?: DamagedNote[];
}

/**
 * The release decisions kept on a slice. Where a slice shown from several stories holds a
 * decision note on more than one of them, every decision any of them holds, each once, in the
 * order they were made: none is left out because another story's note is newer.
 */
export async function readDecisions(tracker: NoteReader, sliceKey: string): Promise<DecisionsRead> {
  const note = await tracker.getNote(sliceKey, RELEASE_DECISION_MARKER);
  const every = everyNote(note);
  const decisions: ReleaseDecision[] = [];
  const damaged: DamagedNote[] = [];
  let dropped = 0;
  let read = 0;
  for (const one of every) {
    const parsed = ReleaseDecisionsNoteSchema.safeParse(readStructuredNote(one.text));
    if (!parsed.success) {
      // On a story of a slice kept by its title: the others are still read, and this one is named.
      if (one.on !== undefined && one.id !== undefined) {
        damaged.push({ on: one.on, id: one.id });
        continue;
      }
      return { decisions: [], unreadable: true, ...(one.on !== undefined ? { on: one.on } : {}) };
    }
    if (!recordedFor(note, sliceKey, parsed.data.sliceKey)) {
      return { decisions: [], unreadable: true, on: one.on ?? sliceKey, ofAnother: parsed.data.sliceKey };
    }
    read += 1;
    dropped = Math.max(dropped, parsed.data.dropped ?? 0);
    for (const decision of parsed.data.decisions) decisions.push(decision);
  }
  if (every.length > 0 && read === 0) {
    return { decisions: [], unreadable: true, ...(damaged[0] ? { on: damaged[0].on, damaged } : {}) };
  }
  const extra = { ...(dropped > 0 ? { dropped } : {}), ...(damaged.length > 0 ? { damaged } : {}) };
  return { decisions: standing(decisions), unreadable: false, ...extra };
}

const byTime = (a: ReleaseDecision, b: ReleaseDecision) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);
const sameOwner = (a: ReleaseDecision, b: ReleaseDecision) =>
  a.versionId === b.versionId && a.email.toLowerCase() === b.email.toLowerCase();

/**
 * Every decision once, in the order they were made, each marked for what it is now: a person's
 * newer decision for a release stands in place of their older ones, which are kept as they were
 * made and marked as replaced. Another person's is never displaced. Worked out from the decisions
 * themselves, whatever marks they carried, so that several notes read as one would.
 */
function standing(held: readonly ReleaseDecision[]): ReleaseDecision[] {
  const each: ReleaseDecision[] = [];
  for (const { replaced: _mark, ...decision } of held) if (!sameAs(each, decision)) each.push(decision);
  each.sort(byTime);
  return each.map((one, at) =>
    each.some((later, place) => place > at && sameOwner(later, one))
      ? { ...one, replaced: true as const }
      : one,
  );
}

/**
 * Keeps a decision on one slice as a new entry. Nothing held is changed or removed to make way
 * for it: an earlier decision of this person for the release stays as it was made, marked as
 * replaced, beside the other decisions held (the newest MAX_DECISIONS_KEPT in all, fewer when they
 * would not fit one note; what is let go is counted and named to `options.letGo`: replaced
 * entries first, then the oldest that stand on another pack, and never a decision that stands on
 * the pack this one is made on: with only those left and no room, DecisionNoteFullError), and
 * makes sure it stayed. False when the slice is not there. Rejects
 * with NoteUnreadableError when the note there cannot be read, and NoteNotKeptError when the
 * write never stayed.
 */
/** How much of a gate comment one readable line of the note carries. */
const READABLE_LINE = 500;

export async function keepDecision(
  { tracker, writer }: Keeper,
  sliceKey: string,
  decision: ReleaseDecision,
  actor: User,
  options: {
    /** Told, once the write has stayed, which decisions it let go to make room: none when it let none go. */
    letGo?: (gone: ReleaseDecision[]) => void;
  } = {},
): Promise<boolean> {
  let gone: ReleaseDecision[] = [];
  const words = `Release decision for ${decision.release}: ${decision.decision === 'release' ? 'release' : 'do not release'}, by ${decision.by} on ${decision.at.slice(0, 10)}.`;
  // The gate comment is said in the part people read too, every word of it: on lines of its own
  // under the first, split between words, since one readable line holds only so much.
  const more: string[] = [];
  if (decision.gateComment) {
    more.push(
      `Gate comment (${decision.gateComment.gates.join(', ')}; about ${decision.gateComment.slices.join(', ')}):`,
    );
    let line = '';
    for (const word of decision.gateComment.comment.split(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/u)) {
      // A word longer than a line holds is split: nothing of it is dropped.
      for (let rest = word; rest !== ''; rest = rest.slice(READABLE_LINE)) {
        const part = rest.slice(0, READABLE_LINE);
        if (line !== '' && line.length + 1 + part.length > READABLE_LINE) {
          more.push(line);
          line = '';
        }
        line = line === '' ? part : `${line} ${part}`;
      }
    }
    if (line !== '') more.push(line);
  }
  const spare: string[] = [];
  let triedBeside = false;
  let droppedBefore = 0;
  const readForWrite = async (): Promise<ReleaseDecision[] | null> => {
    tracker.forgetNotes?.();
    const read = await readDecisions(tracker, sliceKey);
    if (read.ofAnother !== undefined) {
      throw new NoteOfAnotherError(RELEASE_DECISION_MARKER, read.on, read.ofAnother);
    }
    spare.length = 0;
    // Every decision note unreadable, each one that can be left alone: this slice's goes beside them.
    if (read.unreadable && (read.damaged?.length ?? 0) > 0) {
      // Once only: see `proofForWrite`.
      if (triedBeside) throw new NoteUnreadableError(RELEASE_DECISION_MARKER, read.on);
      triedBeside = true;
      for (const one of read.damaged ?? []) if (one.id !== undefined) spare.push(one.id);
      droppedBefore = 0;
      return null;
    }
    if (read.unreadable) throw new NoteUnreadableError(RELEASE_DECISION_MARKER, read.on);
    for (const one of read.damaged ?? []) if (one.id !== undefined) spare.push(one.id);
    droppedBefore = read.dropped ?? 0;
    return read.decisions;
  };
  const kept = await oneAtATime(`${sliceKey}\u0001${RELEASE_DECISION_MARKER}`, () =>
    keepVerified<ReleaseDecision[]>({
      read: readForWrite,
      write: async (held) => {
        // Added to what is held, never in place of it: this person's earlier decisions for the
        // release stay, marked as replaced, and two owners who decide differently are both kept.
        let decisions = standing([...(held ?? []), decision]);
        let dropped = droppedBefore;
        gone = [];
        // Past what one note holds the oldest go, are counted, and are named to whoever made the
        // write. What has been replaced goes first, of whatever pack, the oldest first: a
        // decision that stands is never let go while a replaced one is held. Only then the
        // oldest that stands on another pack. Never a decision that stands on the pack this one
        // is made on, which is the pack a release owner is looking at.
        const letGo = (): boolean => {
          let at = decisions.findIndex((one) => one.replaced === true);
          if (at === -1) at = decisions.findIndex((one) => one.packHash !== decision.packHash);
          if (at === -1) return false;
          gone.push(decisions[at] as ReleaseDecision);
          decisions = decisions.filter((_, place) => place !== at);
          dropped += 1;
          return true;
        };
        while (decisions.length > MAX_DECISIONS_KEPT && letGo());
        let text: string;
        for (;;) {
          try {
            text = structuredNoteText(
              words,
              { version: 1, sliceKey, decisions, ...(dropped > 0 ? { dropped } : {}) },
              more,
            );
            break;
          } catch (error) {
            if (!(error instanceof StructuredNoteTooLongError)) throw error;
            // Nothing left that may go: refused, and nothing is written.
            if (!letGo()) throw new DecisionNoteFullError();
          }
        }
        return (
          (await writer.upsertNote(sliceKey, {
            marker: RELEASE_DECISION_MARKER,
            text,
            actor,
            union: true,
            spare,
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
  if (kept !== null) options.letGo?.(gone);
  return kept !== null;
}
