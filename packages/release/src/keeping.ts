import {
  type Evidence,
  type EvidenceRun,
  MAX_DECISIONS_KEPT,
  mergeEvidence,
  PROOF_NOTE_MARKER,
  type ReleaseDecision,
  ReleaseDecisionsNoteSchema,
  type SliceEvidence,
  SliceEvidenceSchema,
  type SystemProof,
  type User,
} from '@rangefinder-dev/core';
import {
  readStructuredNote,
  StructuredNoteTooLongError,
  structuredNoteText,
  type Tracker,
  type TrackerWriter,
} from '@rangefinder-dev/ports';

/**
 * Proof and release decisions are kept in the tracker, as notes on the slice, one of each, replaced
 * in place: the same way the plan is. Rangefinder keeps none of it anywhere else.
 */
export const PROOF_MARKER = PROOF_NOTE_MARKER;
export const RELEASE_DECISION_MARKER = 'release-decision';

type Reader = Pick<Tracker, 'getNote'>;
interface Keeper {
  tracker: Reader;
  writer: TrackerWriter;
}

/**
 * The evidence kept on a slice. Null when there is none, when the slice is not there, and when
 * the note no longer holds evidence for this slice: a note typed over, or copied from another
 * ticket, is no evidence, and that is not a failure. Whose note it is, is the tracker's to check.
 */
export async function readEvidence(tracker: Reader, sliceKey: string): Promise<SliceEvidence | null> {
  const note = await tracker.getNote(sliceKey, PROOF_MARKER);
  if (!note) return null;
  const read = SliceEvidenceSchema.safeParse(readStructuredNote(note.text));
  return read.success && read.data.sliceKey === sliceKey ? read.data : null;
}

function proofSummary(evidence: SliceEvidence): string {
  const examples = new Set(evidence.entries.map((entry) => entry.exampleId)).size;
  const environments = [...new Set(evidence.entries.map((entry) => entry.environment))].sort();
  return `Proof for ${evidence.sliceKey}: evidence for ${examples} example${examples === 1 ? '' : 's'}${environments.length > 0 ? ` in ${environments.join(', ')}` : ''}.`;
}

/**
 * The note for this evidence, and the evidence as it is then kept. When it would not fit, the
 * history gives way, oldest first, and then all but the last run: both are bounded by design.
 * The evidence in force is never cut: if it alone does not fit, StructuredNoteTooLongError.
 */
export function evidenceNote(evidence: SliceEvidence): { text: string; kept: SliceEvidence } {
  let kept = evidence;
  for (;;) {
    try {
      return { text: structuredNoteText(proofSummary(kept), kept), kept };
    } catch (error) {
      if (!(error instanceof StructuredNoteTooLongError)) throw error;
      if (kept.history.length > 0)
        kept = { ...kept, history: kept.history.slice(Math.ceil(kept.history.length / 4)) };
      else if (kept.runs.length > 1) kept = { ...kept, runs: kept.runs.slice(1) };
      else throw error;
    }
  }
}

/**
 * Adds what a run or a person has just shown to the slice's evidence and keeps it. Answers with
 * the evidence as kept, or null when the slice is not there. It reads the note and writes it back,
 * so two reports at the same instant can lose one of the two.
 */
export async function addEvidence(
  { tracker, writer }: Keeper,
  sliceKey: string,
  incoming: { entries?: readonly Evidence[]; system?: readonly SystemProof[]; run?: EvidenceRun },
  actor: User,
): Promise<SliceEvidence | null> {
  const held = await readEvidence(tracker, sliceKey);
  const { text, kept } = evidenceNote(mergeEvidence(held, sliceKey, incoming));
  const written = await writer.upsertNote(sliceKey, { marker: PROOF_MARKER, text, actor });
  return written === null ? null : kept;
}

/** The release decisions kept on a slice, as they were kept. Empty when there are none to believe. */
export async function readDecisions(tracker: Reader, sliceKey: string): Promise<ReleaseDecision[]> {
  const note = await tracker.getNote(sliceKey, RELEASE_DECISION_MARKER);
  if (!note) return [];
  const read = ReleaseDecisionsNoteSchema.safeParse(readStructuredNote(note.text));
  return read.success && read.data.sliceKey === sliceKey ? read.data.decisions : [];
}

/**
 * Keeps a decision on one slice: the newest for its release, beside the newest for each of the
 * last few other releases. False when the slice is not there.
 */
export async function keepDecision(
  { tracker, writer }: Keeper,
  sliceKey: string,
  decision: ReleaseDecision,
  actor: User,
): Promise<boolean> {
  const others = (await readDecisions(tracker, sliceKey)).filter(
    (held) => held.versionId !== decision.versionId,
  );
  const decisions = [...others, decision]
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .slice(-MAX_DECISIONS_KEPT);
  const words = `Release decision for ${decision.release}: ${decision.decision === 'release' ? 'release' : 'do not release'}, by ${decision.by} on ${decision.at.slice(0, 10)}.`;
  const text = structuredNoteText(words, { version: 1, sliceKey, decisions });
  return (await writer.upsertNote(sliceKey, { marker: RELEASE_DECISION_MARKER, text, actor })) !== null;
}
