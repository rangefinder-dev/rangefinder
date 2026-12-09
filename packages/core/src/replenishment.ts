import { z } from 'zod';
import { ShapedAheadSchema } from './shape.js';
import { LinkUrlSchema } from './slice.js';

/**
 * The replenishment view, for the replenishment meeting: Committed in rank order beside Ready
 * with its limit and how many places are free, so the meeting can see what to pull next and how
 * many. Read-only: nothing is moved from it, and nobody is named on it.
 *
 * Schemas and words only, so a browser can load this.
 */

export const MAX_REPLENISHMENT_SLICES = 100;

const SliceLine = z.object({
  key: z.string().min(1).max(100),
  /** Untrusted: a ticket's title. */
  title: z.string().max(300),
  url: LinkUrlSchema.nullable(),
  feature: z.object({ key: z.string().min(1).max(100), title: z.string().max(300) }).nullable(),
  /** Its place in the order to pull in, from 1. Null where the order is not known. */
  place: z.number().int().min(1).nullable(),
  /** A spike or enabling work says so. */
  kind: z.enum(['spike', 'enabling']).optional(),
  /** The first slice this team could claim: set on one line only, and only where the order is known. */
  claimable: z.literal(true).optional(),
  /**
   * Whether it is shaped: read from its specification only when the slices were asked to be looked
   * at. Absent when it was not read, which is not the same as not shaped.
   */
  shaping: z.enum(['ready', 'not-ready', 'no-specification']).optional(),
  /** With `shaping` not ready: a few words on the ready condition that matters most. */
  notReadyWhy: z.string().max(700).optional(),
});

export const ReplenishmentSchema = z.object({
  asOf: z.iso.datetime(),
  team: z.string().min(1).max(200).nullable(),
  committed: z.object({
    /** True when every committed slice has a rank: only then is the list an order to pull in. */
    ranked: z.boolean(),
    slices: z.array(SliceLine).max(MAX_REPLENISHMENT_SLICES),
    notListed: z.number().int().min(0),
    /** Committed slices another team has claimed: they are not in this team's list. */
    claimedByOthers: z.number().int().min(0).default(0),
  }),
  /**
   * The team's slice slots: the slice limit less the slices from Specifying to In testing. A slice
   * that reaches Proved frees its slot. Where no limit is set there is no number of free slots.
   */
  slots: z.object({
    limit: z.number().int().min(1).nullable(),
    /** Slices from Specifying to In testing. */
    used: z.number().int().min(0),
    /** The limit less the use, never below nought. Null with no limit. */
    free: z.number().int().min(0).nullable(),
    /** Said only where it is so: a limit nobody set, which is the book's suggestion. */
    limitSuggested: z.literal(true).optional(),
  }),
  /** The whole of it in a sentence or two. */
  words: z.string().min(1).max(900).optional(),
  /**
   * Whether the slices before Ready were looked at for being shaped: only when asked for, since
   * it reads their specifications. False: only the slices in Ready are counted, and no note is read.
   */
  shapedRead: z.boolean().default(false),
  /**
   * How many slices before Ready were not looked at for being shaped: past the most one reading
   * looks at, or after the tracker failed part way. Said whether or not any team is over.
   */
  shapedNotLookedAt: z.number().int().min(0).default(0),
  /** Teams with more slices shaped and not started than the limit: the existing advice. */
  shapedAhead: ShapedAheadSchema.optional(),
  notes: z.array(z.string().max(600)).max(10),
});
export type Replenishment = z.infer<typeof ReplenishmentSchema>;

/** What the meeting needs in a sentence or two: how many slice slots are free, and what to claim. */
export function replenishmentWords(view: Pick<Replenishment, 'committed' | 'slots'>): string {
  const { committed, slots } = view;
  const first = committed.slices.find((slice) => slice.claimable === true);
  const order = (many: number): string => {
    if (committed.slices.length === 0) return 'Nothing is in Committed to claim.';
    if (!committed.ranked) {
      return 'Some committed slices have no rank, so the order to claim in is not known here, and no slice is marked.';
    }
    if (many > 0) {
      const next = committed.slices.slice(0, many).map((slice) => slice.key);
      return `Next to claim from Committed, in rank order: ${next.join(', ')}.`;
    }
    return first
      ? `Committed is in rank order, and the first this team could claim is ${first.key}.`
      : 'Committed is in rank order, and none of it is free for this team to claim.';
  };
  if (slots.limit === null) {
    return `No slice limit is set (board.sliceLimit), so there is no number of free slots. ${order(0)}`;
  }
  const held = `${slots.used} of ${slots.limit} slices between Specifying and In testing${slots.limitSuggested ? ', the suggested limit' : ''}`;
  if (slots.used > slots.limit) {
    return `The team is over its slice limit: ${held}. Nothing is claimed until a slice is proved. ${order(0)}`;
  }
  if (slots.used === slots.limit) {
    return `No slot is free: ${held}. Nothing is claimed until a slice is proved. ${order(0)}`;
  }
  const free = slots.limit - slots.used;
  return `${free} ${free === 1 ? 'slot is' : 'slots are'} free: ${held}. ${order(free)}`;
}
