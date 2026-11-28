import { z } from 'zod';
import { isRealDay, isReviewDay } from './learn.js';
import { PositionWhyResponseSchema, PositionWhySchema } from './position-why.js';
import { roadmapDay } from './roadmap.js';
import { hasVisibleCharacter } from './visible.js';

/**
 * Slicing (the book's chapters 4 to 6). A slice has a tier (must have, fast follow or nice to
 * have, with a line of why beside a must-have), may have a needed-by point (a named point whose
 * date something outside the program fixes), is small, medium or too big, and says what was
 * deferred and where it went. All of it is one note on the slice's own ticket, the slice card,
 * written only by a person's explicit act. Rangefinder points things out from it and decides
 * nothing.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

export const SLICE_CARD_VERSION = 1;
export const SLICE_TIERS = ['must-have', 'fast-follow', 'nice-to-have'] as const;
export const SliceTierSchema = z.enum(SLICE_TIERS);
export type SliceTier = z.infer<typeof SliceTierSchema>;
export const TIER_WORDS: Record<SliceTier, string> = {
  'must-have': 'Must have',
  'fast-follow': 'Fast follow',
  'nice-to-have': 'Nice to have',
};
export const SLICE_SIZES = ['small', 'medium', 'too-big'] as const;
export const SliceSizeSchema = z.enum(SLICE_SIZES);
export type SliceSize = z.infer<typeof SliceSizeSchema>;
export const SIZE_WORDS: Record<SliceSize, string> = {
  small: 'Small',
  medium: 'Medium',
  'too-big': 'Too big',
};

export const MAX_TIER_WHY = 240;
export const MAX_NEEDED_BY_NAME = 80;
export const MAX_DEFERRED = 10;
export const MAX_DEFERRED_WHAT = 200;
export const MAX_DEFERRED_TO = 100;
/** How many earlier versions a card keeps beside the current one. Past it the oldest goes, and only the oldest. */
export const MAX_EARLIER_SLICE_CARDS = 5;
/** How many slices' cards one request reads. More are counted and not read. */
export const MAX_SLICE_CARDS_READ = 30;
/** What a must-have with no why says, wherever it is shown. */
export const NO_REASON_GIVEN = 'no reason given';
export const NEEDED_BY_DATE_RULE =
  'The needed-by date must be a real date between the years 2000 and 2100, written YYYY-MM-DD.';

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line')
    .refine((value) => value.trim() !== '', 'must not be blank');
/** A person's words: one line with something in it that can be seen, the rule every reason goes by. */
const said = (max: number) => line(max).refine(hasVisibleCharacter, 'must say something that can be seen');

/** What was deferred, and the slice it went to: a key, or words. */
export const DeferredSchema = z.strictObject({ what: line(MAX_DEFERRED_WHAT), to: line(MAX_DEFERRED_TO) });
export type Deferred = z.infer<typeof DeferredSchema>;

/** What a card says, as it is kept: read back from a comment people can edit, so strict and bounded. */
const kept = {
  tier: SliceTierSchema.optional(),
  /** Why it is in its tier. Asked for beside a must-have; one with none says "no reason given". */
  tierWhy: line(MAX_TIER_WHY).optional(),
  /** A named point whose date something outside the program fixes. The name is the point. */
  neededBy: z
    .strictObject({
      name: line(MAX_NEEDED_BY_NAME),
      date: z.string().refine(isRealDay, 'must be a real date'),
    })
    .optional(),
  size: SliceSizeSchema.optional(),
  deferred: z.array(DeferredSchema).max(MAX_DEFERRED).optional(),
};

/** A card another has since been written in place of: kept as it was written. */
export const EarlierSliceCardSchema = z.strictObject({ ...kept, by: line(80), at: z.iso.datetime() });
export type EarlierSliceCard = z.infer<typeof EarlierSliceCardSchema>;

export const SliceCardNoteSchema = z.strictObject({
  version: z.literal(SLICE_CARD_VERSION),
  sliceKey: z.string().min(1).max(100),
  ...kept,
  by: line(80),
  at: z.iso.datetime(),
  /** The versions written before this one, newest first. Left out when there is none. */
  earlier: z.array(EarlierSliceCardSchema).max(MAX_EARLIER_SLICE_CARDS).optional(),
});
export type SliceCardNote = z.infer<typeof SliceCardNoteSchema>;

/** One person's one act: the whole card as it is to stand. Who and when are the server's to say. */
export const SliceCardRequestSchema = z
  .strictObject({
    tier: SliceTierSchema.optional(),
    tierWhy: said(MAX_TIER_WHY).optional(),
    neededBy: z
      .strictObject({
        name: said(MAX_NEEDED_BY_NAME),
        date: z.string().refine(isReviewDay, NEEDED_BY_DATE_RULE),
      })
      .optional(),
    size: SliceSizeSchema.optional(),
    deferred: z
      .array(z.strictObject({ what: said(MAX_DEFERRED_WHAT), to: said(MAX_DEFERRED_TO) }))
      .max(MAX_DEFERRED)
      .optional(),
  })
  .refine((value) => value.tierWhy === undefined || value.tier !== undefined, 'a why belongs to a tier');
export type SliceCardRequest = z.infer<typeof SliceCardRequestSchema>;

type CardSaid = Pick<SliceCardNote, 'tier' | 'tierWhy' | 'neededBy' | 'size' | 'deferred'>;

/** The why beside a tier: the person's, or "no reason given" for a must-have with none. Null where nothing is said. */
export function tierWhySaid(card: Pick<CardSaid, 'tier' | 'tierWhy'>): string | null {
  if (card.tier === undefined) return null;
  return card.tierWhy ?? (card.tier === 'must-have' ? NO_REASON_GIVEN : null);
}

const lower = (text: string): string => text.toLowerCase();
const ended = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

function saidInOneLine(card: CardSaid): string {
  const why = tierWhySaid(card);
  return [
    ...(card.tier ? [`${lower(TIER_WORDS[card.tier])}${why === null ? '' : ` (${why})`}.`] : []),
    ...(card.neededBy ? [`Needed by ${card.neededBy.date} for ${card.neededBy.name}.`] : []),
    ...(card.size ? [`Size: ${lower(SIZE_WORDS[card.size])}.`] : []),
  ].join(' ');
}

/** The readable part of the note, for whoever reads the ticket. Nothing reads it back. */
export function sliceCardNoteLines(note: SliceCardNote): { summary: string; more: string[] } {
  const words = saidInOneLine(note);
  const earlier = note.earlier ?? [];
  return {
    summary: `Slice card for ${note.sliceKey}${words === '' ? '.' : `: ${words}`}`,
    more: [
      ...(note.deferred ?? []).map((one) => `- Deferred: ${ended(one.what)} Went to: ${ended(one.to)}`),
      `Written by ${note.by} on ${note.at.slice(0, 10)}.`,
      ...(earlier.length > 0
        ? [
            'Earlier versions, newest first:',
            ...earlier.map((one) => {
              const then = saidInOneLine(one);
              return `- ${one.at.slice(0, 10)}, ${one.by}: ${then === '' ? 'nothing said.' : then}`;
            }),
          ]
        : []),
    ],
  };
}

/**
 * What a board's card says of a slice card, as quiet marks: the tier (with its why, or "no reason
 * given" for a must-have), the needed-by point, and the size only when it is too big.
 */
export function sliceCardMarks(card: CardSaid): string[] {
  const why = tierWhySaid(card);
  return [
    ...(card.tier ? [`${TIER_WORDS[card.tier]}${why === null ? '' : `: ${why}`}`] : []),
    ...(card.neededBy ? [`Needed by ${roadmapDay(card.neededBy.date)}: ${card.neededBy.name}`] : []),
    ...(card.size === 'too-big' ? ['Too big: slice it again'] : []),
  ];
}

/**
 * A needed-by date that is earlier than the date the slice is likely out by, in plain words:
 * "needed by 1 Mar for Pilot start; likely by 14 Mar". Null when it is not earlier, or there is
 * no likely date. The year is said only where the two dates are in different years.
 */
export function neededByAgainstLikely(
  neededBy: { name: string; date: string },
  likelyBy: string | null | undefined,
): string | null {
  if (!likelyBy || !(neededBy.date < likelyBy)) return null;
  const year = neededBy.date.slice(0, 4) === likelyBy.slice(0, 4) ? neededBy.date : undefined;
  return `needed by ${roadmapDay(neededBy.date, year)} for ${neededBy.name}; likely by ${roadmapDay(likelyBy, year)}`;
}

const shown = {
  tier: SliceTierSchema.optional(),
  tierWhy: z.string().max(MAX_TIER_WHY).optional(),
  neededBy: z
    .object({ name: z.string().min(1).max(MAX_NEEDED_BY_NAME), date: z.string().max(10) })
    .optional(),
  size: SliceSizeSchema.optional(),
  deferred: z
    .array(z.object({ what: z.string().max(MAX_DEFERRED_WHAT), to: z.string().max(MAX_DEFERRED_TO) }))
    .max(MAX_DEFERRED)
    .optional(),
};

/** A slice card as a board shows it: what it says, and nothing of who wrote it. */
export const SliceCardBriefSchema = z.object(shown);
export type SliceCardBrief = z.infer<typeof SliceCardBriefSchema>;

/** A slice card as the slice's own page shows it. */
export const SliceCardShownSchema = z.object({
  ...shown,
  by: z.string().max(80),
  at: z.iso.datetime(),
  earlier: z
    .array(z.object({ ...shown, by: z.string().max(80), at: z.iso.datetime() }))
    .max(MAX_EARLIER_SLICE_CARDS)
    .default([]),
});
export type SliceCardShown = z.infer<typeof SliceCardShownSchema>;

export const SliceCardResponseSchema = z.object({
  /** False where writing to the tracker is off. */
  canWrite: z.boolean(),
  card: SliceCardShownSchema.nullable(),
  /** "needed by 1 Mar for Pilot start; likely by 14 Mar", where Reporting forecasts this slice later than it is needed. */
  late: z.string().max(300).nullable().default(null),
  notices: z.array(z.string().max(600)).max(8).default([]),
});
export type SliceCardResponse = z.infer<typeof SliceCardResponseSchema>;

/**
 * What a board shows of its slices' notes, from one reading of each slice's ticket: the cards and
 * the position whys together, by key. Only slices that have one are named.
 */
export const SliceCardsResponseSchema = z.object({
  cards: z.record(z.string().max(100), SliceCardBriefSchema),
  whys: z.record(z.string().max(100), PositionWhySchema),
  /** By key: a needed-by date earlier than the slice's likely date, in plain words. */
  late: z.record(z.string().max(100), z.string().max(300)).default({}),
  /** How many of the keys asked for were not read: more than are read for one request. */
  notRead: z.number().int().min(0),
});
export type SliceCardsResponse = z.infer<typeof SliceCardsResponseSchema>;

/**
 * What a slice's page reads in one request: why the slice is where it is, and its card beside
 * it, both from one reading of the ticket. The card is there only when asked for.
 */
export const PositionWhyWithCardSchema = PositionWhyResponseSchema.extend({
  card: SliceCardResponseSchema.optional(),
});
export type PositionWhyWithCard = z.infer<typeof PositionWhyWithCardSchema>;
