import {
  TESTER_QUESTIONS,
  type TesterAnswers,
  TesterAnswersSchema,
  type TesterQuestion,
} from '@rangefinder-dev/core';
import { type NoteReader, readStructuredNote, structuredNoteText } from '@rangefinder-dev/ports';
import { z } from 'zod';

/**
 * The tester's two questions about a slice's proof: "Are the tests part of the automated build?"
 * and "Is anything left to test by hand?". Each is answered yes or no with a line, by a person,
 * and kept as one note on the slice's ticket beside its proof notes. Until somebody answers, a
 * question is "not said". They advise whoever decides on a release: nothing reads them to gate,
 * place or count anything.
 */

/** The note the answers live in: one per slice, replaced in place. */
export const TESTER_MARKER = 'proof-tester';
export const NOT_SAID: TesterAnswers = { automatedBuild: null, leftByHand: null };
/** Slices whose answers one request may ask for. */
export const MAX_TESTER_KEYS = 50;

export const TesterAnswerRequestSchema = z.strictObject({
  question: z.enum(['automated-build', 'left-by-hand']),
  /** "not-said" takes the answer back. */
  answer: z.enum(['yes', 'no', 'not-said']),
  line: z
    .string()
    .max(300)
    .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/u, 'must be one plain line')
    .default(''),
});
export type TesterAnswerRequest = z.infer<typeof TesterAnswerRequestSchema>;

export const TesterAnswersListSchema = z.object({
  slices: z
    .array(
      z.object({
        key: z.string(),
        tester: TesterAnswersSchema,
        /** True where a note is there and could not be read: its answers are not known. */
        unreadable: z.boolean().default(false),
      }),
    )
    .max(MAX_TESTER_KEYS),
});
export type TesterAnswersList = z.infer<typeof TesterAnswersListSchema>;

/** What a slice's ticket holds of the two questions. A note that cannot be read is said to be so, never taken as empty. */
export async function readTesterAnswers(
  reader: NoteReader,
  sliceKey: string,
): Promise<{ tester: TesterAnswers; unreadable: boolean }> {
  const note = await reader.getNote(sliceKey, TESTER_MARKER);
  if (!note) return { tester: NOT_SAID, unreadable: false };
  const parsed = TesterAnswersSchema.safeParse(readStructuredNote(note.text));
  return parsed.success ? { tester: parsed.data, unreadable: false } : { tester: NOT_SAID, unreadable: true };
}

const SAID = { yes: 'Yes', no: 'No' } as const;

/** The note's text: a line a person can read for each question, and the data under it. */
export function testerNoteText(tester: TesterAnswers): string {
  const lines = (Object.keys(TESTER_QUESTIONS) as TesterQuestion[]).map((question) => {
    const { field, asks } = TESTER_QUESTIONS[question];
    const answer = tester[field];
    if (!answer) return `${asks} Not said.`;
    return `${asks} ${SAID[answer.answer]}${answer.line ? `: ${answer.line}` : '.'} (${answer.by}, ${answer.at.slice(0, 10)})`;
  });
  return structuredNoteText(
    "The tester's two questions about this slice's proof. They advise; nothing is gated on them.",
    tester,
    lines,
  );
}
