import { z } from 'zod';
import { MAX_DECISION_RECORDS, MAX_SHAPE_NAME, type ShapeLink, ShapeUrlSchema } from './shape.js';
import { hasVisibleCharacter } from './visible.js';

/**
 * Decision records as a kind. A feature's shape note links its decision records. What more is
 * kept of each is small: the day it was decided and its decision in one line. That is kept in a
 * note of its own kind beside the shape note, on the feature's own ticket, keyed to the link's
 * address: the stored shape of the shape note is as it was, and a version that does not know
 * this note ignores it. Rangefinder builds no page for a decision record and no editor: the
 * record itself lives wherever the link points, and the link is never fetched.
 *
 * A decision record is dated and then left alone. So what is recorded here is never edited in
 * place: recording again puts the earlier entry among the earlier ones, with until when.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

export const DECISION_FACTS_MARKER = 'decision-records';
export const DECISION_FACTS_VERSION = 1;
/** One line: the decision as a rule or a direction. */
export const MAX_DECISION_LINE = 200;
export const MAX_EARLIER_DECISION_FACTS = 5;

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line')
    .refine(hasVisibleCharacter, 'must say something that can be seen');
const day = z.iso
  .date('must be a day between 2000 and 2100')
  .refine((value) => value >= '2000-01-01' && value <= '2100-12-31', 'must be a day between 2000 and 2100');

const fact = {
  url: ShapeUrlSchema,
  decidedOn: day.optional(),
  decision: line(MAX_DECISION_LINE).optional(),
  by: line(MAX_SHAPE_NAME),
  at: z.iso.datetime(),
};
export const DecisionFactSchema = z.strictObject(fact);
export type DecisionFact = z.infer<typeof DecisionFactSchema>;

/** What the note holds: read back from a comment people can edit, so strict and bounded. */
export const DecisionFactsNoteSchema = z.strictObject({
  version: z.literal(DECISION_FACTS_VERSION),
  featureKey: z.string().min(1).max(100),
  facts: z.array(DecisionFactSchema).max(MAX_DECISION_RECORDS),
  /** Entries another has since been put in place of, or that were taken away: newest first. */
  earlier: z
    .array(
      z.strictObject({
        ...fact,
        until: z.iso.datetime(),
        /** True for what was recorded of a link no longer on the feature: moved here when the note was next written. */
        gone: z.literal(true).optional(),
      }),
    )
    .max(MAX_EARLIER_DECISION_FACTS)
    .optional(),
  by: line(MAX_SHAPE_NAME),
  at: z.iso.datetime(),
});
export type DecisionFactsNote = z.infer<typeof DecisionFactsNoteSchema>;

/** One person's one act: say when a linked record was decided and what it says. Neither given takes it away. */
export const DecisionFactsActSchema = z.strictObject({
  type: z.literal('describe-decision-record'),
  url: ShapeUrlSchema,
  decidedOn: day.optional(),
  decision: line(MAX_DECISION_LINE).optional(),
});
export type DecisionFactsAct = z.infer<typeof DecisionFactsActSchema>;

export type DecisionFactsResult =
  | { ok: true; note: DecisionFactsNote; did: string; dropped: boolean }
  | { ok: false; reason: string };

/** The act applied to the note (or to none yet). Pure: nothing is read or written. */
export function applyDecisionFactsAct(
  current: DecisionFactsNote | null,
  featureKey: string,
  act: DecisionFactsAct,
  actor: { by: string; at: string },
  /**
   * The addresses linked on the ticket now. What is recorded for any other address does not
   * count toward the cap: it is moved to the earlier history, kept, and said to be for a link no
   * longer here. Left out, nothing is moved.
   */
  linked?: readonly string[],
): DecisionFactsResult {
  if (act.decidedOn !== undefined && act.decidedOn > actor.at.slice(0, 10)) {
    return { ok: false, reason: 'A decision cannot be dated after today.' };
  }
  const all0 = current?.facts ?? [];
  const here = (url: string): boolean => linked === undefined || linked.includes(url) || url === act.url;
  const facts = all0.filter((one) => here(one.url));
  const left = all0
    .filter((one) => !here(one.url))
    .map((one) => ({ ...one, until: actor.at, gone: true as const }));
  const held = facts.find((one) => one.url === act.url);
  const decision = act.decision?.trim();
  const empty = act.decidedOn === undefined && decision === undefined;
  if (
    (held === undefined && empty) ||
    (held !== undefined && held.decidedOn === act.decidedOn && held.decision === decision)
  ) {
    return { ok: false, reason: 'That changes nothing: the note already says so.' };
  }
  if (held === undefined && facts.length >= MAX_DECISION_RECORDS) {
    return { ok: false, reason: `At most ${MAX_DECISION_RECORDS} decision records are described.` };
  }
  const all = [...(held ? [{ ...held, until: actor.at }] : []), ...left, ...(current?.earlier ?? [])];
  const earlier = all.slice(0, MAX_EARLIER_DECISION_FACTS);
  const made: DecisionFact | null = empty
    ? null
    : {
        url: act.url,
        ...(act.decidedOn !== undefined ? { decidedOn: act.decidedOn } : {}),
        ...(decision !== undefined ? { decision } : {}),
        by: actor.by,
        at: actor.at,
      };
  const next = {
    version: DECISION_FACTS_VERSION,
    featureKey,
    facts: [...facts.filter((one) => one !== held), ...(made ? [made] : [])],
    ...(earlier.length > 0 ? { earlier } : {}),
    by: actor.by,
    at: actor.at,
  };
  const read = DecisionFactsNoteSchema.safeParse(next);
  if (!read.success) return { ok: false, reason: 'That could not be kept as it was given.' };
  const said = [
    ...(act.decidedOn !== undefined ? [`decided ${act.decidedOn}.`] : []),
    ...(decision !== undefined ? [decision] : []),
  ].join(' ');
  return {
    ok: true,
    note: read.data,
    did: made
      ? `a decision record is described: ${said} (${act.url})`
      : `what was recorded of a decision record is taken away (${act.url})`,
    dropped: all.length > MAX_EARLIER_DECISION_FACTS,
  };
}

const factWords = (one: { decidedOn?: string | undefined; decision?: string | undefined; url: string }) =>
  `${one.decidedOn ? `Decided ${one.decidedOn}` : 'No day recorded'}${one.decision ? `: ${one.decision}` : '.'} ${one.url}`;

/** The part of the note that people read on the ticket. Nothing ever parses it. */
export function decisionFactsNoteLines(note: DecisionFactsNote): { summary: string; more: string[] } {
  const earlier = note.earlier ?? [];
  return {
    summary: `Decision records of the feature ${note.featureKey}: when each was decided and what it says. Kept by Rangefinder: change it there, not here.`,
    more: [
      ...note.facts.map((one) => `- ${factWords(one)} (recorded by ${one.by} on ${one.at.slice(0, 10)})`),
      ...(earlier.length > 0
        ? [
            'Earlier entries, newest first:',
            ...earlier.map(
              (one) =>
                `- Until ${one.until.slice(0, 10)}${one.gone ? ', for a link no longer here' : ''}: ${factWords(one)} (recorded by ${one.by} on ${one.at.slice(0, 10)})`,
            ),
          ]
        : []),
    ],
  };
}

export const DecisionRecordShownSchema = z.object({
  url: z.string(),
  label: z.string().nullable(),
  decidedOn: z.string().nullable(),
  decision: z.string().nullable(),
});
export type DecisionRecordShown = z.infer<typeof DecisionRecordShownSchema>;

/**
 * The linked decision records as a page lists them: newest first by the day decided, those with
 * no day after them in the order they were linked. What is recorded of an address that is no
 * longer linked is not shown (it stays in the note).
 */
export function decisionRecordsNewestFirst(
  links: readonly Pick<ShapeLink, 'url' | 'label'>[],
  facts: readonly Pick<DecisionFact, 'url' | 'decidedOn' | 'decision'>[] | null,
): DecisionRecordShown[] {
  const shown = links.map((link) => {
    const held = facts?.find((one) => one.url === link.url);
    return {
      url: link.url,
      label: link.label ?? null,
      decidedOn: held?.decidedOn ?? null,
      decision: held?.decision ?? null,
    };
  });
  const dated = shown
    .filter((one) => one.decidedOn !== null)
    .sort((a, b) =>
      (a.decidedOn as string) < (b.decidedOn as string) ? 1 : a.decidedOn === b.decidedOn ? 0 : -1,
    );
  return [...dated, ...shown.filter((one) => one.decidedOn === null)];
}
