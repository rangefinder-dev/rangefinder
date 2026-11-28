import {
  GATE_ANSWER_MARKER,
  type GateAnswer,
  GateAnswersNoteSchema,
  MAX_GATE_ANSWERS,
  RUNG_WORDS,
  type User,
} from '@rangefinder-dev/core';
import {
  type DamagedNote,
  everyNote,
  keepVerified,
  NoteOfAnotherError,
  type NoteReader,
  NoteUnreadableError,
  oneAtATime,
  readStructuredNote,
  recordedFor,
  StructuredNoteTooLongError,
  structuredNoteText,
  type TrackerWriter,
} from '@rangefinder-dev/ports';

/**
 * Gate answers: the whole comment a person gave when a release decision or a step of the flag
 * broke a gate, kept on the slice in a note of its own kind, beside the decision note and the
 * flag's record, which are not changed for it. Kept as every list on a slice is: added to and
 * never edited, read as the union of every counted note of the kind, a note that cannot be read
 * never written over, and what is let go to make room counted.
 */

export interface GateAnswersRead {
  /** Oldest first, each once. */
  answers: GateAnswer[];
  /** True when there is a note and it could not be read: not the same as no answer. */
  unreadable: boolean;
  /** The story the note that could not be read is on, where the tracker says. */
  on?: string;
  /** Set when the note is not damaged: it is a whole note of gate answers that names this other slice. */
  ofAnother?: string;
  /** How many older answers the note has had to let go to stay within its bounds. */
  dropped?: number;
  /** Notes of the kind that could not be read while another story's could. Never written over. */
  damaged?: DamagedNote[];
}

const same = (a: GateAnswer, b: GateAnswer): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The gate answers kept on a slice. Where a slice shown from several stories holds a note of them
 * on more than one, or more than one on a story, every answer any of them holds, each once, in
 * the order they were given: none is left out because another note is newer.
 */
export async function readGateAnswers(tracker: NoteReader, sliceKey: string): Promise<GateAnswersRead> {
  const note = await tracker.getNote(sliceKey, GATE_ANSWER_MARKER);
  const every = everyNote(note);
  const answers: GateAnswer[] = [];
  const damaged: DamagedNote[] = [];
  let dropped = 0;
  let read = 0;
  for (const one of every) {
    const parsed = GateAnswersNoteSchema.safeParse(readStructuredNote(one.text));
    if (!parsed.success) {
      // On a story of a slice kept by its title: the others are still read, and this one is named.
      if (one.on !== undefined && one.id !== undefined) {
        damaged.push({ on: one.on, id: one.id });
        continue;
      }
      return { answers: [], unreadable: true, ...(one.on !== undefined ? { on: one.on } : {}) };
    }
    if (!recordedFor(note, sliceKey, parsed.data.sliceKey)) {
      return { answers: [], unreadable: true, on: one.on ?? sliceKey, ofAnother: parsed.data.sliceKey };
    }
    read += 1;
    dropped = Math.max(dropped, parsed.data.dropped ?? 0);
    for (const answer of parsed.data.answers)
      if (!answers.some((held) => same(held, answer))) answers.push(answer);
  }
  if (every.length > 0 && read === 0) {
    return { answers: [], unreadable: true, ...(damaged[0] ? { on: damaged[0].on, damaged } : {}) };
  }
  answers.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return {
    answers,
    unreadable: false,
    ...(dropped > 0 ? { dropped } : {}),
    ...(damaged.length > 0 ? { damaged } : {}),
  };
}

/** What an answer was given with, in a few words. */
export function gateAnswerActWords(answer: GateAnswer): string {
  return answer.act.kind === 'release-decision'
    ? `the release decision for ${answer.act.release} by ${answer.by} on ${answer.act.at.slice(0, 10)}`
    : `the flag step to ${RUNG_WORDS[answer.act.rung]} by ${answer.by} on ${answer.act.at.slice(0, 10)}`;
}

/** How much of a comment one readable line of the note carries. */
const READABLE_LINE = 500;

/** The newest answer as people read it on the ticket: what it answers, then every word of it, split between words. */
function readableLines(answers: readonly GateAnswer[]): { summary: string; more: string[] } {
  const last = answers.at(-1);
  if (!last) return { summary: 'Gate answers.', more: [] };
  const more: string[] = [
    `Gates: ${last.gates.join(', ')}. About: ${last.slices.join(', ')}. The comment, in full:`,
  ];
  let line = '';
  for (const word of last.comment.split(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/u)) {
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
  if (answers.length > 1) {
    more.push(
      `${answers.length - 1} earlier gate answer${answers.length === 2 ? ' is' : 's are'} kept in the line below, and shown with ${answers.length === 2 ? 'its' : 'their'} act on the slice's pages.`,
    );
  }
  return { summary: `Gate answer for ${gateAnswerActWords(last)}.`, more };
}

/**
 * Keeps one gate answer on a slice as a new entry, and makes sure it stayed. Nothing held is
 * changed. The newest MAX_GATE_ANSWERS are kept, fewer when they would not fit one note: the
 * oldest go first, and how many went is answered and kept in the note. Null when the slice is
 * not there. Rejects with NoteUnreadableError when the note there cannot be read (it is never
 * written over), and NoteNotKeptError when the write never stayed.
 */
export async function keepGateAnswer(
  { tracker, writer }: { tracker: NoteReader; writer: TrackerWriter },
  sliceKey: string,
  answer: GateAnswer,
  actor: User,
): Promise<{ letGo: number } | null> {
  const spare: string[] = [];
  let triedBeside = false;
  let droppedBefore = 0;
  let letGo = 0;
  const readForWrite = async (): Promise<GateAnswer[] | null> => {
    tracker.forgetNotes?.();
    const read = await readGateAnswers(tracker, sliceKey);
    if (read.ofAnother !== undefined)
      throw new NoteOfAnotherError(GATE_ANSWER_MARKER, read.on, read.ofAnother);
    // Every note of the kind unreadable, each one that can be left alone: this slice's goes beside them.
    if (read.unreadable && (read.damaged?.length ?? 0) > 0) {
      // Once only: written beside them and still not readable, it is refused in plain words.
      if (triedBeside) throw new NoteUnreadableError(GATE_ANSWER_MARKER, read.on);
      triedBeside = true;
      spare.length = 0;
      for (const one of read.damaged ?? []) if (one.id !== undefined) spare.push(one.id);
      droppedBefore = 0;
      return null;
    }
    if (read.unreadable) throw new NoteUnreadableError(GATE_ANSWER_MARKER, read.on);
    spare.length = 0;
    for (const one of read.damaged ?? []) if (one.id !== undefined) spare.push(one.id);
    droppedBefore = read.dropped ?? 0;
    return read.answers;
  };
  const kept = await oneAtATime(`${sliceKey}\u0001${GATE_ANSWER_MARKER}`, () =>
    keepVerified<GateAnswer[]>({
      read: readForWrite,
      write: async (held) => {
        let answers = [...(held ?? [])];
        if (!answers.some((one) => same(one, answer))) answers.push(answer);
        let dropped = droppedBefore;
        letGo = 0;
        const drop = (): boolean => {
          // Never the answer being kept: with only that left and no room, it does not fit at all.
          if (answers.length <= 1) return false;
          answers = answers.slice(1);
          dropped += 1;
          letGo += 1;
          return true;
        };
        while (answers.length > MAX_GATE_ANSWERS && drop());
        let text: string;
        for (;;) {
          const { summary, more } = readableLines(answers);
          try {
            text = structuredNoteText(
              summary,
              { version: 1, sliceKey, answers, ...(dropped > 0 ? { dropped } : {}) },
              more,
            );
            break;
          } catch (error) {
            if (!(error instanceof StructuredNoteTooLongError) || !drop()) throw error;
          }
        }
        return (
          (await writer.upsertNote(sliceKey, {
            marker: GATE_ANSWER_MARKER,
            text,
            actor,
            union: true,
            ...(spare.length > 0 ? { spare: [...spare] } : {}),
          })) !== null
        );
      },
      holds: (back) => (back ?? []).some((one) => same(one, answer)),
    }),
  );
  return kept === null ? null : { letGo };
}
