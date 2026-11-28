import {
  TESTER_QUESTIONS,
  TesterAnswerSchema,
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

/**
 * The note's data as this version writes and reads it. Strict: a field this version does not know
 * means a newer version wrote the note, and it is then not read here and never written over, so
 * nothing in it is stripped.
 */
const TesterNoteSchema = z.strictObject({
  version: z.literal(1),
  automatedBuild: TesterAnswerSchema.strict().nullable(),
  leftByHand: TesterAnswerSchema.strict().nullable(),
});

/**
 * What a slice's ticket holds of the two questions. A note that is there and cannot be read (a
 * newer version's, or edited into something else) is said to be so and names the story it is on:
 * it is never taken as empty.
 */
export async function readTesterAnswers(
  reader: NoteReader,
  sliceKey: string,
): Promise<{ tester: TesterAnswers; unreadable: boolean; on?: string | undefined }> {
  const note = await reader.getNote(sliceKey, TESTER_MARKER);
  if (!note) return { tester: NOT_SAID, unreadable: false };
  const parsed = TesterNoteSchema.safeParse(readStructuredNote(note.text));
  if (!parsed.success) return { tester: NOT_SAID, unreadable: true, on: note.stories?.on };
  const { automatedBuild, leftByHand } = parsed.data;
  return { tester: { automatedBuild, leftByHand }, unreadable: false };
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
    { version: 1, ...tester },
    lines,
  );
}
