import { z } from 'zod';
import { hasVisibleCharacter } from './visible.js';

/**
 * Why a slice is where it is in the order: one line, written by a person, on "why this is ahead
 * of what follows". Kept as a note on the slice's own ticket. It records the slice that was just
 * below it when it was written, so that a page can say what it was ahead of then if the order
 * has changed since. Nothing but a person writing another ever changes it.
 *
 * Schemas and types only, so a browser can load this.
 */

export const POSITION_WHY_VERSION = 1;
/** Short enough that the note's first line, which people read on the ticket, holds all of it. */
export const MAX_POSITION_WHY = 240;
/** How many slices' whys one request reads. More are counted and not read. */
export const MAX_POSITION_WHYS_READ = 30;

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line')
    .refine((value) => value.trim() !== '', 'must not be blank');
const key = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/)
  .max(100);

/** How many earlier whys a note keeps beside the current one. Past it the oldest goes, and only the oldest. */
export const MAX_EARLIER_POSITION_WHYS = 5;

/** A why that another has since been written in place of: kept as it was written. */
export const EarlierPositionWhySchema = z.strictObject({
  why: line(MAX_POSITION_WHY),
  by: line(80),
  at: z.iso.datetime(),
  above: key.nullable(),
});
export type EarlierPositionWhy = z.infer<typeof EarlierPositionWhySchema>;

/** What the note holds: read back from a comment people can edit, so strict and bounded. */
export const PositionWhyNoteSchema = z.strictObject({
  version: z.literal(POSITION_WHY_VERSION),
  sliceKey: z.string().min(1).max(100),
  why: line(MAX_POSITION_WHY),
  by: line(80),
  at: z.iso.datetime(),
  /** The slice just below this one when it was written. Null when nothing was, or the order was not known. */
  above: key.nullable(),
  /**
   * The whys written before this one, newest first: writing another deletes nothing. Left out
   * when there is none, so a note from before these were kept reads as it did.
   */
  earlier: z.array(EarlierPositionWhySchema).max(MAX_EARLIER_POSITION_WHYS).optional(),
});
export type PositionWhyNote = z.infer<typeof PositionWhyNoteSchema>;

/** A slice's why as a page shows it. */
export const PositionWhySchema = z.object({
  why: z.string().min(1).max(MAX_POSITION_WHY),
  by: z.string().max(80),
  at: z.iso.datetime(),
  above: z.string().max(100).nullable(),
  /**
   * True when it was written ahead of `above` and that slice is no longer the one just below:
   * the page then says "written when this was ahead of ...". The note itself is left as it is.
   */
  orderChanged: z.boolean(),
  /** The whys written before this one, newest first, as they were written. Only on a slice's own page. */
  earlier: z
    .array(
      z.object({
        why: z.string().min(1).max(MAX_POSITION_WHY),
        by: z.string().max(80),
        at: z.iso.datetime(),
        above: z.string().max(100).nullable(),
      }),
    )
    .max(MAX_EARLIER_POSITION_WHYS)
    .default([]),
});
export type PositionWhy = z.infer<typeof PositionWhySchema>;

export const PositionWhyResponseSchema = z.object({
  /** False where writing to the tracker is off. */
  canWrite: z.boolean(),
  positionWhy: PositionWhySchema.nullable(),
  /** The slice just below this one now, among its team's slices in the tracker's order. Null when none, or not known. */
  below: z.string().max(100).nullable(),
  notices: z.array(z.string().max(600)).max(5).default([]),
});
export type PositionWhyResponse = z.infer<typeof PositionWhyResponseSchema>;

/** One person's one act: the why, and nothing else. What it is ahead of is read by the server. */
export const PositionWhyRequestSchema = z.strictObject({
  why: line(MAX_POSITION_WHY).refine(hasVisibleCharacter, 'must say why in words that can be seen'),
});
export type PositionWhyRequest = z.infer<typeof PositionWhyRequestSchema>;

/** The whys of several slices, by key: only slices that have one are named. */
export const PositionWhysResponseSchema = z.object({
  whys: z.record(z.string().max(100), PositionWhySchema),
  /** How many of the keys asked for were not read: more than are read for one request. */
  notRead: z.number().int().min(0),
});
export type PositionWhysResponse = z.infer<typeof PositionWhysResponseSchema>;

/** The why in one line of at most `max` characters, for a card: cut with an ellipsis, never mid-surrogate. */
export function positionWhyBrief(why: string, max = 90): string {
  const chars = [...why];
  return chars.length <= max
    ? why
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}
