import { z } from 'zod';
import { SliceAuthoritySchema } from './authority.js';
import {
  FORECAST_HORIZON_WEEKS,
  FORECAST_SEED,
  FORECAST_TRIALS,
  MIN_FORECAST_WEEKS,
  mulberry32,
} from './flow.js';
import { isRealDay } from './learn.js';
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
    // No needed-by here. The book says a slice's needed-by point is worked out from its release and
    // never set by itself, so the request has no field for one: a request that sends one is refused
    // by the strict schema, and a card written before keeps the value it holds (see `writeSliceCard`).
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

export const NEEDED_BY_STATES = ['late', 'at-risk', 'passed', 'not-compared'] as const;
export type NeededByState = (typeof NEEDED_BY_STATES)[number];

/**
 * A needed-by point held against a slice's forecast, in plain words. The forecast is a range,
 * and both of its ends are used:
 *
 * - `late`: needed before the day it is likely out by (the 50% date);
 * - `at-risk`: needed on or after that day and before the day it is safely out by (the 85%
 *   date), or with no safe date at all;
 * - `passed`: the needed-by date is before today, whatever the forecast;
 * - `not-compared`: there is no forecast, so the date is said and that it cannot be compared.
 *
 * Null when it is needed on or after the safe date: there is nothing to point out. A year is
 * said only where the dates named are in different years. `forecastTeam` says whose forecast it
 * was, where the page it is shown on is not that team's own.
 */
export function neededByAgainstForecast(
  neededBy: { name: string; date: string },
  forecast: { likelyBy: string | null; safelyBy: string | null } | null | undefined,
  today: string,
  forecastTeam?: string,
): { state: NeededByState; words: string } | null {
  const likelyBy = forecast?.likelyBy ?? null;
  const safelyBy = likelyBy === null ? null : (forecast?.safelyBy ?? null);
  const passed = neededBy.date < today.slice(0, 10);
  const state: NeededByState | null = passed
    ? 'passed'
    : likelyBy === null
      ? 'not-compared'
      : neededBy.date < likelyBy
        ? 'late'
        : safelyBy === null || neededBy.date < safelyBy
          ? 'at-risk'
          : null;
  if (state === null) return null;
  // The dates the words name: with one alone, the year is said when it is not this year.
  const named = [
    neededBy.date,
    ...(likelyBy === null ? [] : [likelyBy]),
    ...(state === 'at-risk' && safelyBy !== null ? [safelyBy] : []),
  ];
  const others = named.length > 1 ? named : [neededBy.date, today];
  const year = others.every((day) => day.slice(0, 4) === neededBy.date.slice(0, 4))
    ? neededBy.date
    : undefined;
  const day = (date: string): string => roadmapDay(date, year);
  const needed = `needed by ${day(neededBy.date)} for ${neededBy.name}`;
  const whose = forecastTeam && likelyBy !== null ? ` (the ${forecastTeam} team’s forecast)` : '';
  const words =
    state === 'passed'
      ? `${needed}, which has passed${likelyBy === null ? '' : `; likely by ${day(likelyBy)}`}${whose}`
      : state === 'not-compared'
        ? `${needed}; there is no forecast to compare it with`
        : state === 'late'
          ? `late: ${needed}; likely by ${day(likelyBy as string)}${whose}`
          : `at risk: ${needed}; likely by ${day(likelyBy as string)}, ${
              safelyBy === null ? 'with no safe date within two years' : `safely by ${day(safelyBy)}`
            }${whose}`;
  return { state, words };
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
  /**
   * Where the slice stands against its needed-by point, in words, held against its own team's
   * forecast: "late: needed by 1 Mar for Pilot start; likely by 14 Mar (the claims team’s
   * forecast)". Null with no needed-by point, with nothing to point out, or once it is out.
   */
  neededBySaid: z.string().max(400).nullable().default(null),
  /**
   * Where the slice's needed-by point comes from, when it is held by a release: the release's
   * own. A slice's needed-by belongs to its release; the card's, where it differs, is below.
   */
  neededByRelease: z
    .strictObject({
      release: z.string().min(1).max(100),
      name: z.string().min(1).max(255),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    })
    .nullable()
    .default(null),
  /** Set when the card's needed-by is earlier than its release's: advice only, and said in plain words. */
  neededByException: z.string().max(600).nullable().default(null),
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
  /** By key: where the slice stands against its needed-by point, in plain words. Only slices with something to say. */
  neededBySaid: z.record(z.string().max(100), z.string().max(400)).default({}),
  /** By key: the release a slice takes its needed-by point from. Only slices held by a release that has one. */
  neededByRelease: z
    .record(
      z.string().max(100),
      z.strictObject({
        release: z.string().min(1).max(100),
        name: z.string().min(1).max(255),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      }),
    )
    .default({}),
  /** By key: a card's needed-by that is earlier than its release's, in plain words. */
  neededByException: z.record(z.string().max(100), z.string().max(600)).default({}),
  /** The keys of those that are late, at risk or past their needed-by date: what a board names above its columns. */
  atRisk: z.array(z.string().max(100)).max(MAX_SLICE_CARDS_READ).default([]),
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
  /** The slice's authority note, read from the same listing of the ticket's comments. */
  authority: SliceAuthoritySchema.optional(),
});
export type PositionWhyWithCard = z.infer<typeof PositionWhyWithCardSchema>;

// --- the rough count of slices of a feature (a note on the feature's own ticket) ---

export const ROUGH_COUNT_VERSION = 1;
/** The most slices a rough count may say. Past it the number is a slip of the hand. */
export const MAX_ROUGH_COUNT = 200;
export const MAX_EARLIER_ROUGH_COUNTS = 5;
/** How many features' notes one roadmap reads. More are counted and not read. */
export const MAX_FEATURE_NOTES_READ = 30;

const count = z.number().int().min(1).max(MAX_ROUGH_COUNT);
const range = { low: count, high: count };

export const RoughCountNoteSchema = z
  .strictObject({
    version: z.literal(ROUGH_COUNT_VERSION),
    featureKey: z.string().min(1).max(100),
    ...range,
    by: line(80),
    at: z.iso.datetime(),
    /** The values written before this one, newest first. Left out when there is none. */
    earlier: z
      .array(z.strictObject({ ...range, by: line(80), at: z.iso.datetime() }))
      .max(MAX_EARLIER_ROUGH_COUNTS)
      .optional(),
  })
  .refine((note) => note.low <= note.high, 'the low count is more than the high count');
export type RoughCountNote = z.infer<typeof RoughCountNoteSchema>;

/** One person's one act: the count, as a range. A single number is a range of one. */
export const RoughCountRequestSchema = z
  .strictObject(range)
  .refine((value) => value.low <= value.high, 'the low count is more than the high count');
export type RoughCountRequest = z.infer<typeof RoughCountRequestSchema>;

/** "roughly 4 to 7 slices", or "roughly 5 slices". */
export function roughCountSaid(rough: { low: number; high: number }): string {
  return rough.low === rough.high
    ? `roughly ${rough.low} ${rough.low === 1 ? 'slice' : 'slices'}`
    : `roughly ${rough.low} to ${rough.high} slices`;
}

/** The readable part of the note, for whoever reads the feature's ticket. Nothing reads it back. */
export function roughCountNoteLines(note: RoughCountNote): { summary: string; more: string[] } {
  const earlier = note.earlier ?? [];
  return {
    summary: `Rough count for ${note.featureKey}, from a rough slicing: ${roughCountSaid(note)}.`,
    more: [
      `Written by ${note.by} on ${note.at.slice(0, 10)}.`,
      ...(earlier.length > 0
        ? [
            'Earlier values, newest first:',
            ...earlier.map((one) => `- ${one.at.slice(0, 10)}, ${one.by}: ${roughCountSaid(one)}.`),
          ]
        : []),
    ],
  };
}

const shownCount = { low: z.number().int().min(1), high: z.number().int().min(1) };
/** A feature's rough count as its page shows it. */
export const RoughCountShownSchema = z.object({
  ...shownCount,
  by: z.string().max(80),
  at: z.iso.datetime(),
  earlier: z
    .array(z.object({ ...shownCount, by: z.string().max(80), at: z.iso.datetime() }))
    .max(MAX_EARLIER_ROUGH_COUNTS)
    .default([]),
});
export type RoughCountShown = z.infer<typeof RoughCountShownSchema>;

export interface RoughWeeksInput {
  /** Slices released in each whole week the history reaches: the figures Reporting's forecast is made from. */
  weekly: readonly number[];
  low: number;
  high: number;
  seed?: number;
  trials?: number;
  horizonWeeks?: number;
}

export interface RoughWeeks {
  /** Why there are no weeks, in Reporting's words. Null when there are. */
  why: string | null;
  weeks: { low: number; high: number } | null;
}

/**
 * How many weeks a rough count of slices would take at the team's own weekly rate, as a range
 * and never a date. Worked out by the method of Reporting's forecast, with its seed, its number
 * of trials and its horizon:
 *
 * each trial plays the coming weeks one at a time, each releasing as many slices as one week of
 * the history did, picked at random with every week equally likely, and notes the week in which
 * it had released `low` slices and the week in which it had released `high`. The low end of the
 * range is the week by which half of the trials had released `low` slices (the 50% figure for
 * the low count). The high end is the week by which 85 in a hundred had released `high` slices
 * (the 85% figure for the high count).
 *
 * It assumes the team does nothing else, that the coming weeks are like those of the history,
 * and that slices are much of a size. With fewer than six whole weeks of history, or nothing
 * released in them, or a high end past the horizon, there are no weeks, and it says why.
 */
export function roughWeeks(input: RoughWeeksInput): RoughWeeks {
  const weekly = [...input.weekly];
  const none = (why: string): RoughWeeks => ({ why, weeks: null });
  if (weekly.some((n) => !Number.isInteger(n) || n < 0)) {
    return none('the weekly figures are not whole counts, so nothing can be worked out from them.');
  }
  if (weekly.length < MIN_FORECAST_WEEKS) {
    return none(
      `${weekly.length} whole ${weekly.length === 1 ? 'week' : 'weeks'} of history, and at least ${MIN_FORECAST_WEEKS} are needed for a forecast.`,
    );
  }
  if (weekly.every((n) => n === 0)) {
    return none(
      `nothing was released in the ${weekly.length} whole weeks of history, so there is no rate to forecast from.`,
    );
  }
  const low = Math.max(1, Math.floor(input.low));
  const high = Math.max(low, Math.floor(input.high));
  const trials = Math.min(20_000, Math.max(1, Math.floor(input.trials ?? FORECAST_TRIALS)));
  const horizon = Math.min(520, Math.max(1, Math.floor(input.horizonWeeks ?? FORECAST_HORIZON_WEEKS)));
  const random = mulberry32(input.seed ?? FORECAST_SEED);
  const reachedLow: number[] = [];
  const reachedHigh: number[] = [];
  for (let trial = 0; trial < trials; trial += 1) {
    let done = 0;
    let week = 0;
    let atLow = Number.POSITIVE_INFINITY;
    while (done < high && week < horizon) {
      week += 1;
      done += weekly[Math.floor(random() * weekly.length)] as number;
      if (done >= low && atLow === Number.POSITIVE_INFINITY) atLow = week;
    }
    reachedLow.push(atLow);
    reachedHigh.push(done >= high ? week : Number.POSITIVE_INFINITY);
  }
  const at = (weeks: number[], share: number): number =>
    [...weeks].sort((a, b) => a - b)[Math.ceil(share * weeks.length) - 1] ?? Number.POSITIVE_INFINITY;
  const first = at(reachedLow, 0.5);
  const last = at(reachedHigh, 0.85);
  if (!Number.isFinite(first) || !Number.isFinite(last)) {
    return none(`more than ${horizon} weeks away at the recent rate.`);
  }
  return { why: null, weeks: { low: first, high: last } };
}

/**
 * A rough count held against the slices that exist. A count that says fewer slices than exist
 * is pointed out (`existing`), and the larger of the two is what is sized. What is released is
 * done, so it is taken off: `toDo` is the slices still to do, which is what weeks are for. Each
 * is left out where it adds nothing: nothing exists past the count, and nothing is released.
 */
export function roughSizing(
  rough: { low: number; high: number },
  exists: { open: number; released: number },
): { existing?: number; toDo?: { low: number; high: number }; passed?: number } {
  const released = Math.max(0, Math.floor(exists.released));
  const existing = Math.max(0, Math.floor(exists.open)) + released;
  // Nothing is open and as many as the count says, or more, are out: the count has been passed.
  // Nothing is known to be still to do, so no size is given (never "1 slice still to do").
  if (existing === released && released >= rough.high) return { passed: released };
  const toDo = {
    low: Math.max(1, Math.max(rough.low, existing) - released),
    high: Math.max(1, Math.max(rough.high, existing) - released),
  };
  return {
    ...(rough.high < existing ? { existing } : {}),
    ...(toDo.low !== rough.low || toDo.high !== rough.high ? { toDo } : {}),
  };
}

const slicesSaid = (n: number): string => `${n} ${n === 1 ? 'slice' : 'slices'}`;
const rangeSaid = (one: { low: number; high: number }): string =>
  one.low === one.high ? slicesSaid(one.low) : `${one.low} to ${one.high} slices`;

/**
 * A feature's rough size in words: its rough count, what is pointed out of it, and the weeks
 * where there are some. Weeks are a range of weeks of work for the slices still to do, never a
 * date, and are only ever said with whose rate they are at: weeks with no team to name are not
 * said. They are never said as one number: where the 50% figure and the 85% figure fall in the
 * same week it says "about", keeps both percentages, and says that the history is too even to
 * give a range. Null when there is no rough count.
 */
export function roughSizedWords(feature: {
  rough?: { low: number; high: number } | undefined;
  /** How many slices exist, where that is more than the rough count says. */
  existing?: number | undefined;
  /** The slices still to do, where that is not the rough count itself. */
  toDo?: { low: number; high: number } | undefined;
  weeks?: { low: number; high: number } | undefined;
  /** The team whose weekly rate the weeks were worked out from. */
  weeksTeam?: string | undefined;
  /** How many are released, where none is open and the rough count has been met: no size is shown. */
  passed?: number | undefined;
}): string | null {
  if (!feature.rough) return null;
  if (feature.passed !== undefined) {
    const how = feature.passed > feature.rough.high ? 'passed' : 'reached';
    return `${roughCountSaid(feature.rough)}; the rough count has been ${how}: ${slicesSaid(feature.passed)} ${
      feature.passed === 1 ? 'is' : 'are'
    } released and none is open, so no size is shown`;
  }
  const head = `${roughCountSaid(feature.rough)}${
    feature.existing === undefined
      ? ''
      : `, which is fewer than the ${slicesSaid(feature.existing)} that exist, so it is sized from ${feature.existing}`
  }`;
  if (!feature.weeks || !feature.weeksTeam) {
    return feature.toDo ? `${head}; ${rangeSaid(feature.toDo)} still to do` : head;
  }
  const basis = feature.toDo ?? feature.rough;
  const { low, high } = feature.weeks;
  const one = basis.low === basis.high;
  const weeks = low === high ? `about ${low} ${low === 1 ? 'week' : 'weeks'}` : `${low} to ${high} weeks`;
  const shares =
    low === high
      ? `${
          one
            ? `the 50% and the 85% figure for ${slicesSaid(basis.low)} are`
            : `the 50% figure for ${slicesSaid(basis.low)} and the 85% figure for ${basis.high} are`
        } the same week: the history is too even to give a range`
      : one
        ? `50% and 85% for ${slicesSaid(basis.low)}`
        : `50% for ${slicesSaid(basis.low)}, 85% for ${basis.high}`;
  const sized = `${weeks} at the ${feature.weeksTeam} team’s recent rate if it did nothing else (${shares})`;
  return feature.toDo
    ? `${head}; the ${rangeSaid(feature.toDo)} still to do, not counting those released: ${sized}`
    : `${head}, ${sized}`;
}

// --- fund notes on a feature (a note on the feature's own ticket) ---

export const FUND_VERSION = 1;
export const MAX_FUND_RANGE = 200;
export const MAX_FUND_LINE = 300;
export const MAX_FUND_LINES = 10;
export const MAX_EARLIER_FUNDS = 5;

/** What a fund note says: the funded range in free text, its assumptions and its stop conditions. No money figure is asked for or read. */
const funded = {
  range: line(MAX_FUND_RANGE),
  assumptions: z.array(line(MAX_FUND_LINE)).max(MAX_FUND_LINES),
  stopConditions: z.array(line(MAX_FUND_LINE)).max(MAX_FUND_LINES),
};

export const FundNoteSchema = z.strictObject({
  version: z.literal(FUND_VERSION),
  featureKey: z.string().min(1).max(100),
  ...funded,
  by: line(80),
  at: z.iso.datetime(),
  /** The versions written before this one, newest first. Left out when there is none. */
  earlier: z
    .array(z.strictObject({ ...funded, by: line(80), at: z.iso.datetime() }))
    .max(MAX_EARLIER_FUNDS)
    .optional(),
});
export type FundNote = z.infer<typeof FundNoteSchema>;

/** One person's one act: the fund note as it is to stand. Who and when are the server's to say. */
export const FundRequestSchema = z.strictObject({
  range: said(MAX_FUND_RANGE),
  assumptions: z.array(said(MAX_FUND_LINE)).max(MAX_FUND_LINES),
  stopConditions: z.array(said(MAX_FUND_LINE)).max(MAX_FUND_LINES),
});
export type FundRequest = z.infer<typeof FundRequestSchema>;

const countOf = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The readable part of the note, for whoever reads the feature's ticket. Nothing reads it back. */
export function fundNoteLines(note: FundNote): { summary: string; more: string[] } {
  const earlier = note.earlier ?? [];
  const list = (title: string, lines: string[]): string[] =>
    lines.length > 0 ? [`${title}:`, ...lines.map((one) => `- ${one}`)] : [`${title}: none written.`];
  return {
    summary: `Funding of ${note.featureKey}: funded as a range, ${ended(note.range)}`,
    more: [
      ...list('Assumptions', note.assumptions),
      ...list('Stop conditions', note.stopConditions),
      'Read these again at each Learn checkpoint.',
      `Written by ${note.by} on ${note.at.slice(0, 10)}.`,
      ...(earlier.length > 0
        ? [
            'Earlier versions, newest first:',
            ...earlier.map(
              (one) =>
                `- ${one.at.slice(0, 10)}, ${one.by}: ${one.range} (${countOf(one.assumptions.length, 'assumption', 'assumptions')}, ${countOf(one.stopConditions.length, 'stop condition', 'stop conditions')}).`,
            ),
          ]
        : []),
    ],
  };
}

const shownFund = {
  range: z.string().max(MAX_FUND_RANGE),
  assumptions: z.array(z.string().max(MAX_FUND_LINE)).max(MAX_FUND_LINES),
  stopConditions: z.array(z.string().max(MAX_FUND_LINE)).max(MAX_FUND_LINES),
};
/** A feature's fund note as its page shows it. */
export const FundShownSchema = z.object({
  ...shownFund,
  by: z.string().max(80),
  at: z.iso.datetime(),
  earlier: z
    .array(z.object({ ...shownFund, by: z.string().max(80), at: z.iso.datetime() }))
    .max(MAX_EARLIER_FUNDS)
    .default([]),
});
export type FundShown = z.infer<typeof FundShownSchema>;

// --- suggestions a person dismissed (a note on the feature's own ticket) ---

export const DISMISSED_VERSION = 1;
/** A dismissed name is kept as a normalised name, cut here: the same cut is made when matching. */
export const MAX_DISMISSED_NAME = 80;
/** The most names one note holds. Past it the oldest is let go. */
export const MAX_DISMISSED = 40;
export const MAX_EARLIER_DISMISSED = 5;
/** The most names one act adds or restores. */
export const MAX_DISMISSED_PER_ACT = 10;

/**
 * A suggestion's name as it is matched: made one in letter case, spacing and punctuation, so that
 * "Show the Total!" and "show the  total" are the same suggestion. Empty when nothing of it can be seen.
 */
export function normaliseSuggestionName(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, MAX_DISMISSED_NAME)
    .trim();
}

const dismissedName = z
  .string()
  .max(MAX_DISMISSED_NAME)
  .refine((value) => value !== '' && value === normaliseSuggestionName(value), 'must be a normalised name');

const dismissedNames = z.array(dismissedName).max(MAX_DISMISSED);

export const DismissedSuggestionsNoteSchema = z.strictObject({
  version: z.literal(DISMISSED_VERSION),
  featureKey: z.string().min(1).max(100),
  /** The normalised names dismissed, oldest first. */
  names: dismissedNames,
  by: line(80),
  at: z.iso.datetime(),
  /** The lists before this one, newest first. Left out when there is none. */
  earlier: z
    .array(z.strictObject({ names: dismissedNames, by: line(80), at: z.iso.datetime() }))
    .max(MAX_EARLIER_DISMISSED)
    .optional(),
});
export type DismissedSuggestionsNote = z.infer<typeof DismissedSuggestionsNoteSchema>;

const askedName = z
  .string()
  .max(300)
  .refine((value) => normaliseSuggestionName(value) !== '', 'must say something that can be seen');

/** One person's one act: names to dismiss and names to bring back. Who and when are the server's to say. */
export const DismissedSuggestionsRequestSchema = z
  .strictObject({
    dismiss: z.array(askedName).max(MAX_DISMISSED_PER_ACT).default([]),
    restore: z.array(askedName).max(MAX_DISMISSED).default([]),
  })
  .refine((value) => value.dismiss.length + value.restore.length > 0, 'nothing to dismiss or restore');
export type DismissedSuggestionsRequest = z.infer<typeof DismissedSuggestionsRequestSchema>;

/** The readable part of the note, for whoever reads the feature's ticket. Nothing reads it back. */
export function dismissedSuggestionsNoteLines(note: DismissedSuggestionsNote): {
  summary: string;
  more: string[];
} {
  const earlier = note.earlier ?? [];
  return {
    summary: `Suggested slices of ${note.featureKey} that a person dismissed: ${note.names.length}.`,
    more: [
      ...(note.names.length > 0 ? note.names.map((one) => `- ${one}`) : ['None are dismissed now.']),
      'Rangefinder hides a suggestion with one of these names when it is asked for again.',
      `Written by ${note.by} on ${note.at.slice(0, 10)}.`,
      ...(earlier.length > 0
        ? [
            'Earlier lists, newest first:',
            ...earlier.map(
              (one) => `- ${one.at.slice(0, 10)}, ${one.by}: ${countOf(one.names.length, 'name', 'names')}.`,
            ),
          ]
        : []),
    ],
  };
}

/** The most slices a feature's page lists. More are counted and said. */
export const MAX_FEATURE_SLICES = 200;

/** What a feature's page shows: its slices in the tracker's order, its rough count and its fund note. */
export const FeatureSlicingResponseSchema = z.object({
  /** False where writing to the tracker is off, or the tracker keeps no notes on a feature. */
  canWrite: z.boolean(),
  feature: z.object({
    key: z.string().max(100),
    title: z.string().max(500),
    /** The feature's Owning team, where the tracker says one: the team a new slice gets. */
    owningTeam: z.string().max(200).optional(),
  }),
  /** The feature's slices, those with a place in the tracker's order first, in that order. Read-only, and nobody is named. */
  slices: z
    .array(
      z.object({
        key: z.string().min(1).max(100),
        title: z.string().max(500),
        /** A stage's identifier. */
        stage: z.string().min(1).max(40),
        ranked: z.boolean(),
        kind: z.enum(['spike', 'enabling']).optional(),
      }),
    )
    .max(MAX_FEATURE_SLICES)
    .default([]),
  /** How many of its slices are not listed: more than a page lists. */
  slicesNotShown: z.number().int().min(0).default(0),
  roughCount: RoughCountShownSchema.nullable(),
  fund: FundShownSchema.nullable().default(null),
  /** The normalised names of suggested slices a person dismissed, oldest first. Kept in the tracker. */
  dismissed: z.array(z.string().max(MAX_DISMISSED_NAME)).max(MAX_DISMISSED).default([]),
  notices: z.array(z.string().max(600)).max(8).default([]),
});
export type FeatureSlicingResponse = z.infer<typeof FeatureSlicingResponseSchema>;

// --- offers for slicing: a model drafts, a person copies. Nothing is created by Rangefinder. ---

/** The most a person may paste about a feature, or as a request, for one offer. */
export const MAX_OFFER_PASTE = 60_000;
const pasted = z
  .string()
  .max(MAX_OFFER_PASTE)
  .refine((value) => value.trim() !== '', 'must hold some text');
const offerLine = z.string().max(300);
const offered = {
  /** What drafted the offers: the configured agent's name, as the server knows it. */
  draftedBy: z.string().max(200),
  notices: z.array(z.string().max(600)).max(8).default([]),
  /** How many more this person may ask for today. Null when nothing is counted. */
  leftToday: z.number().int().min(0).nullable().default(null),
};
/** What a model was given of what exists, and how much of it was not given: nothing is cut unsaid. */
const given = z.object({ slices: z.number().int().min(0), notGiven: z.number().int().min(0) });

export const SliceCandidatesRequestSchema = z.strictObject({ description: pasted.optional() });
export type SliceCandidatesRequest = z.infer<typeof SliceCandidatesRequestSchema>;
export const SliceCandidatesResponseSchema = z.object({
  ...offered,
  candidates: z
    .array(z.object({ id: z.string().max(10), title: offerLine, outcome: offerLine, why: offerLine }))
    .max(10),
  given,
});
export type SliceCandidatesResponse = z.infer<typeof SliceCandidatesResponseSchema>;

export const RequestTextSchema = z.strictObject({ text: pasted });
export type RequestText = z.infer<typeof RequestTextSchema>;
export const RequestSummaryResponseSchema = z.object({
  ...offered,
  summary: z.object({
    whoAsked: offerLine.nullable(),
    outcome: offerLine.nullable(),
    known: z.array(offerLine).max(10),
    notKnown: z.array(offerLine).max(10),
  }),
});
export type RequestSummaryResponse = z.infer<typeof RequestSummaryResponseSchema>;

export const RequestOverlapResponseSchema = z.object({
  ...offered,
  overlaps: z
    .array(
      z.object({
        id: z.string().max(10),
        kind: z.enum(['feature', 'slice']),
        title: offerLine,
        why: offerLine,
      }),
    )
    .max(10),
  given: given.extend({ features: z.number().int().min(0) }),
});
export type RequestOverlapResponse = z.infer<typeof RequestOverlapResponseSchema>;
