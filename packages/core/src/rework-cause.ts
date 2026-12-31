import { z } from 'zod';

/**
 * Rework by cause (the book, chapter 15). When work is reopened or sent back, the person who does
 * it says why, from the book's one short list. Never inferred, and never by a model. The causes
 * are counted for a team, never per person, and never set as a target.
 *
 * The first four are waste. Something learned is not: a spike or a prototype finds out what was
 * not known, and finding it out is the work.
 */
export const REWORK_CAUSES = [
  'a-guess',
  'a-decision-reopened',
  'found-late',
  'parts-did-not-fit',
  'something-learned',
] as const;
export type ReworkCause = (typeof REWORK_CAUSES)[number];
export const ReworkCauseSchema = z.enum(REWORK_CAUSES);

/** Said to a person, as they choose it. */
export const REWORK_CAUSE_NAMES: Readonly<Record<ReworkCause, string>> = {
  'a-guess': 'A guess',
  'a-decision-reopened': 'A decision reopened',
  'found-late': 'Found late',
  'parts-did-not-fit': 'Parts that did not fit',
  'something-learned': 'Something learned',
};

/** What each cause means, in the words the book uses. */
export const REWORK_CAUSE_MEANINGS: Readonly<Record<ReworkCause, string>> = {
  'a-guess': 'Someone guessed at what was wanted or how it works, and the guess was wrong.',
  'a-decision-reopened': 'A decision that was made was opened again.',
  'found-late': 'A problem that could have been seen earlier was found late.',
  'parts-did-not-fit': 'Parts built apart did not fit together.',
  'something-learned': 'Something new was learned that nobody could have known. This is not waste.',
};

/** Whether a cause is waste. Learning is not. */
export const isReworkWaste = (cause: ReworkCause): boolean => cause !== 'something-learned';

/** One act of one person on one slice: the request body. The note is optional and one line. */
export const ReworkCauseRequestSchema = z.strictObject({
  cause: ReworkCauseSchema,
});
export type ReworkCauseRequest = z.infer<typeof ReworkCauseRequestSchema>;

const LINE = /^Rework cause: (.+)\.?$/;

/** The line the gate log keeps for it. It names the cause and nobody. */
export const reworkCauseLine = (cause: ReworkCause): string => `Rework cause: ${REWORK_CAUSE_NAMES[cause]}`;

/** The cause a gate-log line records, or null when the line is of something else. */
export function readReworkCause(what: string): ReworkCause | null {
  const found = LINE.exec(what.trim());
  const name = found?.[1]?.replace(/\.$/, '');
  return REWORK_CAUSES.find((cause) => REWORK_CAUSE_NAMES[cause] === name) ?? null;
}

export const ReworkCausesResponseSchema = z.strictObject({
  team: z.string().nullable(),
  generatedAt: z.string(),
  /** One count for each cause, in the book's order. A cause nobody recorded is nought. */
  causes: z.array(
    z.strictObject({
      cause: ReworkCauseSchema,
      name: z.string(),
      waste: z.boolean(),
      count: z.number().int().min(0),
    }),
  ),
  /** How many were recorded in all, and how many of them are waste. */
  recorded: z.number().int().min(0),
  waste: z.number().int().min(0),
  slicesRead: z.number().int().min(0),
  notes: z.array(z.string()),
});
export type ReworkCausesResponse = z.infer<typeof ReworkCausesResponseSchema>;

/** Count recorded causes, in the book's order. Counts only: who recorded each is not read. */
export function countReworkCauses(whats: readonly string[]): ReworkCausesResponse['causes'] {
  const counts = new Map<ReworkCause, number>();
  for (const what of whats) {
    const cause = readReworkCause(what);
    if (cause !== null) counts.set(cause, (counts.get(cause) ?? 0) + 1);
  }
  return REWORK_CAUSES.map((cause) => ({
    cause,
    name: REWORK_CAUSE_NAMES[cause],
    waste: isReworkWaste(cause),
    count: counts.get(cause) ?? 0,
  }));
}
