import { z } from 'zod';
import { hasVisibleCharacter } from './visible.js';

/**
 * The flag's one name. A slice has one flag, and it has the same name everywhere: in each
 * repository, in the configuration, and on the ticket. The name comes from the approved plan
 * where the plan gives one. Where it does not, a person records it as a small note of its own
 * kind (`flag-name`) on the slice's ticket. Two different names for one slice are pointed out.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

export const FLAG_NAME_MARKER = 'flag-name';
export const FLAG_NAME_VERSION = 1;
export const MAX_FLAG_NAME = 120;
export const MAX_EARLIER_FLAG_NAMES = 5;

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line')
    .refine(hasVisibleCharacter, 'must say something that can be seen');

export const FlagNameNoteSchema = z.strictObject({
  version: z.literal(FLAG_NAME_VERSION),
  sliceKey: z.string().min(1).max(100),
  name: line(MAX_FLAG_NAME),
  by: line(80),
  at: z.iso.datetime(),
  /** Names another has since been put in place of, newest first. */
  earlier: z
    .array(
      z.strictObject({
        name: line(MAX_FLAG_NAME),
        by: line(80),
        at: z.iso.datetime(),
        until: z.iso.datetime(),
      }),
    )
    .max(MAX_EARLIER_FLAG_NAMES)
    .optional(),
});
export type FlagNameNote = z.infer<typeof FlagNameNoteSchema>;

/** One person's one act: the slice's flag is named so. */
export const FlagNameActSchema = z.strictObject({ name: line(MAX_FLAG_NAME) });
export type FlagNameAct = z.infer<typeof FlagNameActSchema>;

export function applyFlagNameAct(
  current: FlagNameNote | null,
  sliceKey: string,
  act: FlagNameAct,
  actor: { by: string; at: string },
): { ok: true; note: FlagNameNote; did: string; dropped: boolean } | { ok: false; reason: string } {
  const name = act.name.trim();
  if (current?.name === name) return { ok: false, reason: 'That changes nothing: the note already says so.' };
  const all = current
    ? [{ name: current.name, by: current.by, at: current.at, until: actor.at }, ...(current.earlier ?? [])]
    : [];
  const earlier = all.slice(0, MAX_EARLIER_FLAG_NAMES);
  const read = FlagNameNoteSchema.safeParse({
    version: FLAG_NAME_VERSION,
    sliceKey,
    name,
    by: actor.by,
    at: actor.at,
    ...(earlier.length > 0 ? { earlier } : {}),
  });
  if (!read.success) return { ok: false, reason: 'That could not be kept as it was given.' };
  return {
    ok: true,
    note: read.data,
    did: `the flag is named ${name}`,
    dropped: all.length > MAX_EARLIER_FLAG_NAMES,
  };
}

/** The part of the note that people read on the ticket. Nothing ever parses it. */
export function flagNameNoteLines(note: FlagNameNote): { summary: string; more: string[] } {
  const earlier = note.earlier ?? [];
  return {
    summary: `The flag of ${note.sliceKey} is named ${note.name}. Kept by Rangefinder: change it there, not here.`,
    more: [
      `Recorded by ${note.by} on ${note.at.slice(0, 10)}.`,
      ...(earlier.length > 0
        ? [
            'Earlier names, newest first:',
            ...earlier.map(
              (one) =>
                `- ${one.name}, until ${one.until.slice(0, 10)} (recorded by ${one.by} on ${one.at.slice(0, 10)})`,
            ),
          ]
        : []),
    ],
  };
}

/** The slice's flag name as a page shows it: the name, where it comes from, and what to point out. */
export const SliceFlagNameSchema = z.object({
  name: z.string().max(200).nullable(),
  from: z.enum(['approved-plan', 'person']).nullable(),
  pointedOut: z.array(z.string().max(600)).max(4),
});
export type SliceFlagName = z.infer<typeof SliceFlagNameSchema>;

/**
 * The one name: the approved plan's where it gives one, else what a person recorded. A plan
 * that is kept and not approved names nothing (and that is said). Two different names are
 * pointed out, and the approved plan's is the one shown.
 */
export function sliceFlagName(input: {
  plan: { name: string; approved: boolean } | null;
  recorded: { name: string; by: string } | null;
}): SliceFlagName {
  const { plan, recorded } = input;
  const pointedOut: string[] = [];
  if (plan?.approved) {
    if (recorded && recorded.name !== plan.name) {
      pointedOut.push(
        `Two names for one flag: the approved plan names it ${plan.name}, and ${recorded.by} recorded it as ${recorded.name}. A slice has one flag, under one name everywhere.`,
      );
    }
    return { name: plan.name, from: 'approved-plan', pointedOut };
  }
  if (plan && (!recorded || recorded.name !== plan.name)) {
    pointedOut.push(
      recorded
        ? `Two names for one flag: ${recorded.by} recorded it as ${recorded.name}, and the plan kept on the slice, which is not approved, names it ${plan.name}. A slice has one flag, under one name everywhere.`
        : `The plan kept on the slice names the flag ${plan.name}, and that plan is not approved, so it is not taken as the slice’s flag name.`,
    );
  }
  if (recorded) return { name: recorded.name, from: 'person', pointedOut };
  return { name: null, from: null, pointedOut };
}

/** "the flag claims.photo-upload", or "the flag" where no name is known. */
export const flagSaid = (name: string | null | undefined): string => (name ? `the flag ${name}` : 'the flag');
