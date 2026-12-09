import { MAX_SPEC_LINE } from './specification.js';
import { hasVisibleCharacter } from './visible.js';

/**
 * How hard a decision is to take back (the book's chapter 8): before deciding fast, ask whether a
 * flag or the next slice could undo it. The answer goes on the decision's why line, so the stored
 * shape of a decision is as it always was. Advice only: nothing here refuses a decision for
 * being slow to undo.
 */

/** The four kinds of decision that a flag or the next slice cannot take back. */
export const IRREVERSIBLE_KINDS = [
  'stored data',
  'a contract or interface other teams depend on',
  'an external integration that cannot be unsent',
  'a regulatory commitment',
] as const;

export type UndoAnswer = 'not-asked' | 'yes' | 'no';

const MAX_LEAD = 80;

/**
 * The why line with the answer added to it, and what to point out. A line that would not fit is
 * refused whole, never cut, so that a person is never recorded as having said something they did
 * not.
 */
export function decisionWeight(input: {
  why: string;
  undo: UndoAnswer;
  lead: string;
}): { ok: true; why: string; advice: string[] } | { ok: false; reason: string } {
  const typed = input.why.trim();
  // A reason that stops without a full stop gets one, so the added sentence reads as its own.
  const why = typed === '' || /[.!?]$/u.test(typed) ? typed : `${typed}.`;
  if (input.undo === 'not-asked') return { ok: true, why: typed, advice: [] };
  const join = (...parts: string[]) => parts.filter((part) => part !== '').join(' ');
  if (input.undo === 'yes') {
    return fit(join(why, 'A flag or the next slice can undo this.'), []);
  }
  const lead = hasVisibleCharacter(input.lead) ? input.lead.trim() : '';
  if (lead.length > MAX_LEAD)
    return { ok: false, reason: `The technical lead’s name is longer than ${MAX_LEAD} characters.` };
  return fit(
    join(
      why,
      'A flag or the next slice cannot undo this.',
      lead ? `Technical lead consulted: ${lead}.` : 'Technical lead not named.',
    ),
    lead
      ? []
      : [
          'This kind of decision is not one to make fast: the book gives it a day and the technical lead’s view, and, where it crosses the authority agreed at commitment, the person above.',
        ],
  );
}

function fit(
  why: string,
  advice: string[],
): { ok: true; why: string; advice: string[] } | { ok: false; reason: string } {
  if (why.length > MAX_SPEC_LINE) {
    return {
      ok: false,
      reason: `With the answer added the reason is longer than ${MAX_SPEC_LINE} characters. Shorten it.`,
    };
  }
  return { ok: true, why, advice };
}
