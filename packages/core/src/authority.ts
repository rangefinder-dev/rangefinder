import { z } from 'zod';
import { type Stage, stageIndex } from './stage.js';
import { hasVisibleCharacter } from './visible.js';

/**
 * Authority at commitment (the book's chapter 18): when a slice is committed, agree in a sentence
 * what the slice owner settles alone and what goes up, and name the real decider where the owner
 * is a proxy. It is a small note of its own kind (`authority`) on the slice's ticket, written by
 * a signed-in person's explicit act. The slice owner is the one the claim already records; this
 * note holds no owner of its own. Advice only: nothing waits on it.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

export const AUTHORITY_MARKER = 'authority';
export const AUTHORITY_VERSION = 1;
export const MAX_AUTHORITY_LINE = 400;
export const MAX_AUTHORITY_NAME = 80;
export const MAX_EARLIER_AUTHORITY = 5;

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line')
    .refine(hasVisibleCharacter, 'must say something that can be seen');

const parts = {
  /** What the slice owner settles alone: one sentence. */
  ownerSettles: line(MAX_AUTHORITY_LINE),
  /** What goes up, and is not the owner's to settle. */
  goesUp: line(MAX_AUTHORITY_LINE),
  /** The real decider: a name. */
  decider: line(MAX_AUTHORITY_NAME),
};

const when = z.iso.datetime();

export const AuthorityNoteSchema = z.strictObject({
  version: z.literal(AUTHORITY_VERSION),
  sliceKey: z.string().min(1).max(100),
  ...parts,
  by: line(MAX_AUTHORITY_NAME),
  at: when,
  /** What was said before, newest first: kept, never edited. */
  earlier: z
    .array(z.strictObject({ ...parts, by: line(MAX_AUTHORITY_NAME), at: when, until: when }))
    .max(MAX_EARLIER_AUTHORITY)
    .optional(),
});
export type AuthorityNote = z.infer<typeof AuthorityNoteSchema>;

/** One person's one act: this is what the owner settles, what goes up, and who decides. */
export const AuthorityActSchema = z.strictObject(parts);
export type AuthorityAct = z.infer<typeof AuthorityActSchema>;

export function applyAuthorityAct(
  current: AuthorityNote | null,
  sliceKey: string,
  act: AuthorityAct,
  actor: { by: string; at: string },
): { ok: true; note: AuthorityNote; did: string; dropped: boolean } | { ok: false; reason: string } {
  const said = {
    ownerSettles: act.ownerSettles.trim(),
    goesUp: act.goesUp.trim(),
    decider: act.decider.trim(),
  };
  if (
    current &&
    current.ownerSettles === said.ownerSettles &&
    current.goesUp === said.goesUp &&
    current.decider === said.decider
  ) {
    return { ok: false, reason: 'That changes nothing: the note already says so.' };
  }
  const all = current
    ? [
        {
          ownerSettles: current.ownerSettles,
          goesUp: current.goesUp,
          decider: current.decider,
          by: current.by,
          at: current.at,
          until: actor.at,
        },
        ...(current.earlier ?? []),
      ]
    : [];
  const earlier = all.slice(0, MAX_EARLIER_AUTHORITY);
  const read = AuthorityNoteSchema.safeParse({
    version: AUTHORITY_VERSION,
    sliceKey,
    ...said,
    by: actor.by,
    at: actor.at,
    ...(earlier.length > 0 ? { earlier } : {}),
  });
  if (!read.success) return { ok: false, reason: 'That could not be kept as it was given.' };
  return {
    ok: true,
    note: read.data,
    did: `authority at commitment recorded: decider ${said.decider}`,
    dropped: all.length > MAX_EARLIER_AUTHORITY,
  };
}

/** The part of the note that people read on the ticket. Nothing ever parses it. */
export function authorityNoteLines(note: AuthorityNote): { summary: string; more: string[] } {
  const earlier = note.earlier ?? [];
  return {
    summary: `Authority agreed at commitment for ${note.sliceKey}: the real decider is ${note.decider}. Kept by Rangefinder: change it there, not here.`,
    more: [
      `The slice owner settles alone: ${note.ownerSettles}`,
      `What goes up: ${note.goesUp}`,
      `Recorded by ${note.by} on ${note.at.slice(0, 10)}.`,
      ...(earlier.length > 0
        ? [
            'Earlier, newest first:',
            ...earlier.map(
              (one) =>
                `- until ${one.until.slice(0, 10)}: the owner settled ${one.ownerSettles} Went up: ${one.goesUp} Decider: ${one.decider} (recorded by ${one.by} on ${one.at.slice(0, 10)})`,
            ),
          ]
        : []),
    ],
  };
}

/**
 * Advice for a committed slice with no authority note: one line, and only where the setting is
 * on. "Committed" here is from Committed to Proved, the slices a commitment was made for and that
 * are still the team's. Never a gate, never a move.
 */
export function authorityAdvice(input: { on: boolean; stage: Stage; recorded: boolean }): string[] {
  if (!input.on || input.recorded) return [];
  const at = stageIndex(input.stage);
  if (at < stageIndex('committed') || at > stageIndex('proved')) return [];
  return [
    'This slice is committed and nothing says what its owner settles alone, what goes up, or who the real decider is. The book asks for that in a sentence when a slice is committed, so that a question does not wait for someone who is not in the room.',
  ];
}

/** What a page shows of a slice's authority note. */
export const SliceAuthoritySchema = z.object({
  canWrite: z.boolean(),
  note: AuthorityNoteSchema.nullable(),
  advice: z.array(z.string().max(700)).max(3).default([]),
  notices: z.array(z.string().max(600)).max(4).default([]),
});
export type SliceAuthority = z.infer<typeof SliceAuthoritySchema>;
