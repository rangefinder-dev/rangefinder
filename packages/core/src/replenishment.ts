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
});

export const ReplenishmentSchema = z.object({
  asOf: z.iso.datetime(),
  team: z.string().min(1).max(200).nullable(),
  committed: z.object({
    /** True when every committed slice has a rank: only then is the list an order to pull in. */
    ranked: z.boolean(),
    slices: z.array(SliceLine).max(MAX_REPLENISHMENT_SLICES),
    notListed: z.number().int().min(0),
  }),
  ready: z.object({
    /** What the limit is held against, as on the Team board: the same number. */
    count: z.number().int().min(0),
    /** `board.limits.ready`. Null when none is set. */
    limit: z.number().int().min(1).nullable(),
    /** Said only where it is so: a limit nobody set, which is the book's suggestion. */
    limitSuggested: z.literal(true).optional(),
    /** The limit less the count, never below nought. Null with no limit. */
    free: z.number().int().min(0).nullable(),
    countBy: z.enum(['slice', 'task']),
    slices: z.array(SliceLine).max(MAX_REPLENISHMENT_SLICES),
    notListed: z.number().int().min(0),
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

/** What the meeting needs in a sentence or two: how many places are free in Ready, and what to pull. */
export function replenishmentWords(view: Pick<Replenishment, 'committed' | 'ready'>): string {
  const { committed, ready } = view;
  const noun = ready.countBy === 'task' ? 'tasks' : 'slices';
  const first = committed.slices[0];
  const order = (many: number): string => {
    if (committed.slices.length === 0) return 'Nothing is in Committed to pull.';
    if (!committed.ranked) {
      return 'Some committed slices have no rank, so the order to pull in is not known here.';
    }
    // A free place counted in tasks is not a slice's place: only the order is said.
    if (ready.countBy === 'task' || many <= 0) {
      return `Committed is in rank order: the first is ${first?.key ?? ''}.`;
    }
    const next = committed.slices.slice(0, many).map((slice) => slice.key);
    return `Next to pull from Committed, in rank order: ${next.join(', ')}.`;
  };
  if (ready.limit === null) {
    return `Planning has no limit set (board.limits.ready), so there is no number of free places. ${order(0)}`;
  }
  // A limit nobody set is the book's suggestion, and is called that wherever it is said.
  const suggested = ready.limitSuggested === true;
  const held = `${ready.count} of ${ready.limit} ${noun}${suggested ? ', its suggested limit' : ''}`;
  if (ready.count > ready.limit) {
    return `Planning is over its ${suggested ? 'suggested limit' : 'limit'}: ${ready.count} of ${ready.limit} ${noun}. Nothing is pulled until something leaves Planning.`;
  }
  if (ready.count === ready.limit) {
    return `Planning is full: ${held}. Nothing is pulled until something leaves Planning.`;
  }
  const free = ready.limit - ready.count;
  const places = `${free} ${free === 1 ? 'place is' : 'places are'} free${
    ready.countBy === 'task' ? ', counted in tasks as the limit is' : ''
  }`;
  return `Planning holds ${held}: ${places}. ${order(free)}`;
}
