import { z } from 'zod';
import { FlagServiceViewSchema } from './flag-service.js';
import { RUNG_WORDS, type Rung, RungSchema } from './flags.js';
import { mondayOf } from './gates.js';
import { hasVisibleCharacter } from './visible.js';

/**
 * Learn. Released is not done: before a slice is switched on, somebody writes down what they
 * expect to see and when they will look; when that day comes they look, and decide to continue,
 * change or stop. Both are notes on the slice's own ticket, written by a person. Rangefinder
 * points out what has been released and not decided; it decides nothing and closes nothing.
 *
 * Schemas and pure rules only, so a browser can load this.
 */

export const LEARN_VERSION = 1;
/** What we expect to see: one to three lines. */
export const MAX_EXPECTATION_LINES = 3;
export const MAX_EXPECTATION = 240;
export const MAX_EXPECTATION_NUMBER = 60;
export const MAX_EXPECTATION_MEASURED = 120;
/** How many earlier versions a note keeps beside the current one. Past it the oldest goes, and only the oldest. */
export const MAX_EARLIER_EXPECTATIONS = 5;
/** How many slices' Learn notes one request reads. */
export const MAX_LEARN_KEYS = 50;

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line')
    .refine((value) => value.trim() !== '', 'must not be blank');
const said = (max: number) => line(max).refine(hasVisibleCharacter, 'must say something that can be seen');

/** Whether text is a day that exists, written YYYY-MM-DD. The 30th of February is not one. */
export function isRealDay(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}
export const DaySchema = z.string().refine(isRealDay, 'must be a real date, written YYYY-MM-DD');

/** The years a person may give a review date in. A date outside them is a slip of the hand. */
export const REVIEW_YEARS = { from: 2000, to: 2100 } as const;
export const REVIEW_DATE_RULE =
  'The review date must be a real date between the years 2000 and 2100, written YYYY-MM-DD.';
/** Whether text is a day a review may be put in the diary for: a real day, in a year from 2000 to 2100. */
export function isReviewDay(text: string): boolean {
  if (!isRealDay(text)) return false;
  const year = Number(text.slice(0, 4));
  return year >= REVIEW_YEARS.from && year <= REVIEW_YEARS.to;
}
/** What a request may give. A note already kept is read by `DaySchema`, so none is taken for damaged. */
export const ReviewDaySchema = z.string().refine(isReviewDay, REVIEW_DATE_RULE);

/** One thing we expect to see, optionally with a number and where it is measured. */
export const ExpectationLineSchema = z.strictObject({
  expect: said(MAX_EXPECTATION),
  number: said(MAX_EXPECTATION_NUMBER).optional(),
  measuredIn: said(MAX_EXPECTATION_MEASURED).optional(),
});
export type ExpectationLine = z.infer<typeof ExpectationLineSchema>;

const lines = z.array(ExpectationLineSchema).min(1).max(MAX_EXPECTATION_LINES);

/** An expectation another has since been written in place of: kept as it was written. */
export const EarlierExpectationSchema = z.strictObject({
  lines,
  reviewOn: DaySchema,
  by: line(80),
  at: z.iso.datetime(),
});
export type EarlierExpectation = z.infer<typeof EarlierExpectationSchema>;

/** What the note holds: read back from a comment people can edit, so strict and bounded. */
export const ExpectationNoteSchema = z.strictObject({
  version: z.literal(LEARN_VERSION),
  sliceKey: z.string().min(1).max(100),
  lines,
  /** The day the decision is in the diary for. */
  reviewOn: DaySchema,
  by: line(80),
  at: z.iso.datetime(),
  /** The versions written before this one, newest first. Left out when there is none. */
  earlier: z.array(EarlierExpectationSchema).max(MAX_EARLIER_EXPECTATIONS).optional(),
});
export type ExpectationNote = z.infer<typeof ExpectationNoteSchema>;

/** One person's one act: the lines and the date. Who and when are the server's to say. */
export const ExpectationRequestSchema = z.strictObject({ lines, reviewOn: ReviewDaySchema });
export type ExpectationRequest = z.infer<typeof ExpectationRequestSchema>;

/** One line as a person reads it: what, then the number and where it is measured when given. */
export function expectationLineSaid(one: ExpectationLine): string {
  const end = /[.!?]$/.test(one.expect) ? '' : '.';
  return `${one.expect}${end}${one.number ? ` Number: ${one.number}.` : ''}${one.measuredIn ? ` Measured in: ${one.measuredIn}.` : ''}`;
}

/** The readable part of the note, for whoever reads the ticket. Nothing reads it back. */
export function expectationNoteLines(note: ExpectationNote): { summary: string; more: string[] } {
  const earlier = note.earlier ?? [];
  return {
    summary: `What we expect to see once ${note.sliceKey} is on for users, and when we will look: review on ${note.reviewOn}.`,
    more: [
      ...note.lines.map((one) => `- ${expectationLineSaid(one)}`),
      `Written by ${note.by} on ${note.at.slice(0, 10)}.`,
      ...(earlier.length > 0
        ? [
            'Earlier versions, newest first:',
            ...earlier.map(
              (one) =>
                `- ${one.at.slice(0, 10)}, ${one.by}, review on ${one.reviewOn}: ${one.lines.map((held) => held.expect).join('; ')}`,
            ),
          ]
        : []),
    ],
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const ReviewDateSaidSchema = z.strictObject({
  state: z.enum(['to-come', 'today', 'passed']),
  /** Whole days until the date, or since it. */
  days: z.number().int().min(0),
});
export type ReviewDateSaid = z.infer<typeof ReviewDateSaidSchema>;

/** A review date against today, both as days in UTC. */
export function reviewDateSaid(reviewOn: string, today: string): ReviewDateSaid {
  const days = Math.round((Date.parse(`${reviewOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
  return { state: days > 0 ? 'to-come' : days === 0 ? 'today' : 'passed', days: Math.abs(days) };
}

const shownLine = z.object({
  expect: z.string().min(1).max(MAX_EXPECTATION),
  number: z.string().max(MAX_EXPECTATION_NUMBER).optional(),
  measuredIn: z.string().max(MAX_EXPECTATION_MEASURED).optional(),
});
const shownExpectation = z.object({
  lines: z.array(shownLine).min(1).max(MAX_EXPECTATION_LINES),
  reviewOn: z.string().max(10),
  by: z.string().max(80),
  at: z.iso.datetime(),
});

/** A slice's expectation as a page shows it. */
export const ExpectationSchema = shownExpectation.extend({
  review: ReviewDateSaidSchema,
  /** The versions before this one, newest first, as they were written. Only on a slice's own page. */
  earlier: z.array(shownExpectation).max(MAX_EARLIER_EXPECTATIONS).default([]),
});
export type Expectation = z.infer<typeof ExpectationSchema>;

/** The three decisions a review ends in. */
export const LEARN_DECISIONS = ['continue', 'change', 'stop'] as const;
export const LearnDecisionKindSchema = z.enum(LEARN_DECISIONS);
export type LearnDecisionKind = z.infer<typeof LearnDecisionKindSchema>;

/** What was seen against one expectation. */
export const SEEN_RESULTS = ['met', 'not-met', 'could-not-tell'] as const;
export const SeenResultSchema = z.enum(SEEN_RESULTS);
export type SeenResult = z.infer<typeof SeenResultSchema>;
export const SEEN_WORDS: Record<SeenResult, string> = {
  met: 'met',
  'not-met': 'not met',
  'could-not-tell': 'could not tell',
};

export const MAX_LEARN_WHY = 300;
export const MAX_SEEN_LINE = 240;
export const MAX_LEARN_FOLLOW_UP = 200;
/** How many decisions since replaced a note keeps beside the one that stands. */
export const MAX_REPLACED_LEARN_DECISIONS = 5;

/** One Learn decision, as it was made. Never edited: a later one replaces it, and this one stays. */
export const LearnDecisionSchema = z.strictObject({
  decision: LearnDecisionKindSchema,
  why: line(MAX_LEARN_WHY),
  /**
   * What was seen against each expectation, with the expectation in full as it stood then: its
   * words, and its number and where it is measured where it had them.
   */
  seen: z
    .array(
      z.strictObject({
        expect: line(MAX_EXPECTATION),
        number: line(MAX_EXPECTATION_NUMBER).optional(),
        measuredIn: line(MAX_EXPECTATION_MEASURED).optional(),
        result: SeenResultSchema,
        line: line(MAX_SEEN_LINE),
      }),
    )
    .max(MAX_EXPECTATION_LINES),
  /** For a change: the follow-up slice, as a key or in words. */
  followUp: line(MAX_LEARN_FOLLOW_UP).optional(),
  /** For a stop: what happens to the flag. */
  flag: line(MAX_LEARN_FOLLOW_UP).optional(),
  by: line(80),
  at: z.iso.datetime(),
  /** True once a later decision has been recorded in its place. */
  replaced: z.literal(true).optional(),
});
export type LearnDecision = z.infer<typeof LearnDecisionSchema>;

/** What the note holds: the decision that stands first, then those it replaced, newest first. */
export const LearnDecisionNoteSchema = z.strictObject({
  version: z.literal(LEARN_VERSION),
  sliceKey: z.string().min(1).max(100),
  decisions: z
    .array(LearnDecisionSchema)
    .min(1)
    .max(MAX_REPLACED_LEARN_DECISIONS + 1),
});
export type LearnDecisionNote = z.infer<typeof LearnDecisionNoteSchema>;

/**
 * One person's one act. Who and when are the server's to say, and so are the words of each
 * expectation: `seen` answers the slice's expectations in their order.
 */
export const LearnDecisionRequestSchema = z
  .strictObject({
    decision: LearnDecisionKindSchema,
    why: said(MAX_LEARN_WHY),
    seen: z
      .array(z.strictObject({ result: SeenResultSchema, line: said(MAX_SEEN_LINE) }))
      .max(MAX_EXPECTATION_LINES),
    followUp: said(MAX_LEARN_FOLLOW_UP).optional(),
    flag: said(MAX_LEARN_FOLLOW_UP).optional(),
  })
  .refine(
    (value) => value.decision === 'stop' || value.flag === undefined,
    'only a stop says what happens to the flag',
  )
  .refine(
    (value) => value.decision !== 'stop' || value.flag !== undefined,
    'a stop says what happens to the flag',
  )
  .refine(
    (value) => value.decision === 'change' || value.followUp === undefined,
    'only a change names a follow-up',
  );
export type LearnDecisionRequest = z.infer<typeof LearnDecisionRequestSchema>;

/** One line of what was seen: the expectation in full, then the result and the person's line. */
export const seenSaid = (one: {
  expect: string;
  number?: string | undefined;
  measuredIn?: string | undefined;
  result: SeenResult;
  line: string;
}): string => `- Expected: ${expectationLineSaid(one)} Seen: ${SEEN_WORDS[one.result]}. ${one.line}`;

const decisionTail = (one: LearnDecision): string =>
  `${one.followUp ? ` Follow-up: ${one.followUp}` : ''}${one.flag ? ` What happens to the flag: ${one.flag}` : ''}`;

/** The readable part of the decision note, for whoever reads the ticket. Nothing reads it back. */
export function learnDecisionNoteLines(note: LearnDecisionNote): { summary: string; more: string[] } {
  const [current, ...replaced] = note.decisions;
  if (!current) return { summary: `Learn decision for ${note.sliceKey}.`, more: [] };
  return {
    summary: `Learn decision for ${note.sliceKey}: ${current.decision}. Decided by ${current.by} on ${current.at.slice(0, 10)}.`,
    more: [
      `Why: ${current.why}`,
      ...current.seen.map(seenSaid),
      ...(current.followUp ? [`Follow-up: ${current.followUp}`] : []),
      ...(current.flag ? [`What happens to the flag: ${current.flag}`] : []),
      ...(replaced.length > 0
        ? [
            'Earlier decisions, since replaced, newest first:',
            ...replaced.map(
              (one) =>
                `- ${one.at.slice(0, 10)}, ${one.by}: ${one.decision}. Why: ${one.why}${decisionTail(one)}`,
            ),
          ]
        : []),
    ],
  };
}

const shownDecision = z.object({
  decision: LearnDecisionKindSchema,
  why: z.string().min(1).max(MAX_LEARN_WHY),
  seen: z
    .array(
      z.object({
        expect: z.string().max(MAX_EXPECTATION),
        number: z.string().max(MAX_EXPECTATION_NUMBER).optional(),
        measuredIn: z.string().max(MAX_EXPECTATION_MEASURED).optional(),
        result: SeenResultSchema,
        line: z.string().max(MAX_SEEN_LINE),
      }),
    )
    .max(MAX_EXPECTATION_LINES),
  followUp: z.string().max(MAX_LEARN_FOLLOW_UP).optional(),
  flag: z.string().max(MAX_LEARN_FOLLOW_UP).optional(),
  by: z.string().max(80),
  at: z.iso.datetime(),
});
export type ShownLearnDecision = z.infer<typeof shownDecision>;

/** A slice's Learn decisions as a page shows them: the one that stands, and those it replaced. */
export const LearnDecisionsSchema = z.object({
  current: shownDecision.nullable(),
  /** Newest first, each as it was made. */
  replaced: z.array(shownDecision).max(MAX_REPLACED_LEARN_DECISIONS).default([]),
});
export type LearnDecisions = z.infer<typeof LearnDecisionsSchema>;

/** The ref the flag-removal task is known by: one for each slice, so asking twice creates nothing twice. */
export const FLAG_REMOVAL_REF = 'flag-removal';

/**
 * The flag-removal task as a person would raise it: a title, and the text to use. The flag by
 * its name where a plan kept one, the decision, and the review question with what was seen.
 * Plain text made from what is kept on the ticket; it is for a person to copy or to raise.
 */
export function flagRemovalTask(input: {
  sliceKey: string;
  sliceTitle: string;
  flagName: string | null;
  rung: Rung;
  reviewOn: string | null;
  decision: ShownLearnDecision;
}): { title: string; text: string } {
  const { decision } = input;
  const flag = input.flagName ? `the flag ${input.flagName}` : `the flag of ${input.sliceKey}`;
  const title = `Remove ${flag}`;
  const lines = [
    title,
    '',
    `Slice: ${input.sliceKey} ${input.sliceTitle}`,
    `The flag is recorded as ${RUNG_WORDS[input.rung]}.`,
    `Learn decision: ${decision.decision}, by ${decision.by} on ${decision.at.slice(0, 10)}. ${decision.why}`,
    decision.seen.length > 0
      ? `Review question: did we see what we expected${input.reviewOn ? `, at the review on ${input.reviewOn}` : ''}?`
      : 'Review question: no expectation was written down, so there was nothing to hold it against.',
    ...decision.seen.map(seenSaid),
    ...(decision.flag ? [`What happens to the flag, as the decision says: ${decision.flag}`] : []),
    'The decision is made, so the flag has done its work: remove it from the code and from the flag service.',
    'Where a release flag holds this slice, that flag is removed by a task of its own; this task is for the flag of the slice.',
    'Close this task only after the review has been held, not when the code is merged.',
  ];
  return { title, text: lines.join('\n') };
}

/** What the page prompts once a decision is recorded and the flag is still recorded on the ladder. */
export const FlagRemovalSchema = z.object({
  /** The flag's name, where a plan kept on the slice gives one. */
  flagName: z.string().max(200).nullable(),
  /** Where the ladder says the flag stands. */
  rung: RungSchema,
  title: z.string().min(1).max(300),
  /** The text to use, ready to copy. */
  text: z.string().min(1).max(6000),
  /** Whether the task can be raised through Rangefinder here. False: copy the text and raise it in the tracker. */
  canCreate: z.boolean(),
  /** Why not, in a sentence, where it cannot. */
  whyNot: z.string().max(600).nullable().default(null),
  /** The key of the flag-removal task raised through Rangefinder, once one was. */
  task: z.string().max(100).nullable(),
  /**
   * Where `rung` comes from: a person's record on the slice, or (where nothing is recorded) what
   * the flag service shows. Said on the page, so the two are never taken for each other.
   */
  rungFrom: z.enum(['recorded', 'service']).default('recorded'),
  /**
   * What the flag service says of the flag, where one is configured: whether it still has it, or
   * when it was removed. Read beside the record and never in place of it.
   */
  service: FlagServiceViewSchema.optional(),
});
export type FlagRemoval = z.infer<typeof FlagRemovalSchema>;

/** The Learn section of a slice's page. */
/**
 * The fund note of the slice's feature, as it is shown beside a Learn decision to be read again:
 * the funded range, the assumptions and the stop conditions, and the feature they are of. Who
 * wrote them is on the feature's page, never here.
 */
export const FundToReadAgainSchema = z.object({
  featureKey: z.string().max(100),
  featureTitle: z.string().max(500),
  range: z.string().max(200),
  assumptions: z.array(z.string().max(300)).max(10),
  stopConditions: z.array(z.string().max(300)).max(10),
});
export type FundToReadAgain = z.infer<typeof FundToReadAgainSchema>;

export const LearnResponseSchema = z.object({
  /** False where writing to the tracker is off. */
  canWrite: z.boolean(),
  expectation: ExpectationSchema.nullable(),
  decision: LearnDecisionsSchema.default({ current: null, replaced: [] }),
  /** False where the tracker has no Closed stage mapped: the section says so, and works all the same. */
  closedMapped: z.boolean().default(true),
  /** Present once a decision is recorded while the flag is still recorded on the ladder. Never acted on by itself. */
  flagRemoval: FlagRemovalSchema.nullable().default(null),
  /** Present only where the slice's feature has a fund note: read again at each Learn checkpoint. */
  fund: FundToReadAgainSchema.optional(),
  notices: z.array(z.string().max(600)).max(8).default([]),
});
export type LearnResponse = z.infer<typeof LearnResponseSchema>;

/** What several slices hold, for a page that shows it beside each: a release's page. */
export const LearnListSchema = z.object({
  slices: z
    .array(
      z.object({
        key: z.string().max(100),
        expectation: ExpectationSchema.nullable(),
        /** True where a note is there and could not be read: what it holds is not known. */
        unreadable: z.boolean().default(false),
      }),
    )
    .max(MAX_LEARN_KEYS),
});
export type LearnList = z.infer<typeof LearnListSchema>;

/** One slice in Released, as far as Learn knows it. */
export interface ReleasedSliceLearn {
  key: string;
  title: string;
  team: string | null;
  /** Null where no expectation is written, and so no review date. */
  reviewOn: string | null;
  decided: boolean;
}

export const TeamUndecidedSchema = z.strictObject({
  /** Null for slices no team owns. */
  team: z.string().max(200).nullable(),
  /** Released, no decision, and the review date is still to come. */
  notReached: z.number().int().min(0),
  /** Released, no decision, and the review date is today or past. */
  passed: z.number().int().min(0),
  /** Released, no decision, and no review date at all. */
  noDate: z.number().int().min(0),
});
export type TeamUndecided = z.infer<typeof TeamUndecidedSchema>;

export const PassedReviewSchema = z.strictObject({
  key: z.string().max(100),
  /** As the tracker gave it: untrusted, only ever shown as text. */
  title: z.string().max(500),
  team: z.string().max(200).nullable(),
  reviewOn: z.string().max(10),
  /** Whole days since the review date: 0 when it is today. */
  days: z.number().int().min(0),
});
export type PassedReview = z.infer<typeof PassedReviewSchema>;

/**
 * Released and not decided: per team, split by the review date, and the slices whose review date
 * is today or past, oldest first. A count of the team's system: nothing here is of a person.
 */
export function releasedNotDecided(
  slices: readonly ReleasedSliceLearn[],
  today: string,
): { teams: TeamUndecided[]; passed: PassedReview[] } {
  const teams = new Map<string | null, TeamUndecided>();
  const passed: PassedReview[] = [];
  for (const slice of slices) {
    if (slice.decided) continue;
    let held = teams.get(slice.team);
    if (!held) {
      held = { team: slice.team, notReached: 0, passed: 0, noDate: 0 };
      teams.set(slice.team, held);
    }
    if (slice.reviewOn === null) held.noDate += 1;
    else {
      const review = reviewDateSaid(slice.reviewOn, today);
      if (review.state === 'to-come') held.notReached += 1;
      else {
        held.passed += 1;
        passed.push({
          key: slice.key,
          title: slice.title.slice(0, 500),
          team: slice.team,
          reviewOn: slice.reviewOn,
          days: review.days,
        });
      }
    }
  }
  return {
    // By name, and the slices no team owns last.
    teams: [...teams.values()].sort((a, b) =>
      a.team === null ? 1 : b.team === null ? -1 : a.team < b.team ? -1 : a.team > b.team ? 1 : 0,
    ),
    passed: passed.sort((a, b) =>
      a.reviewOn < b.reviewOn ? -1 : a.reviewOn > b.reviewOn ? 1 : a.key < b.key ? -1 : 1,
    ),
  };
}

export const UndecidedWeekSchema = z.strictObject({
  /** The Monday the week starts on, in UTC. */
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** How many slices were released and not decided at the end of the week (or now, for the week under way). */
  count: z.number().int().min(0),
});
export type UndecidedWeek = z.infer<typeof UndecidedWeekSchema>;

const WEEK_MS = 7 * DAY_MS;

/**
 * Released and not decided, for each week of a period: a slice counts from the week it was
 * released until it is decided, or leaves Released. Times are milliseconds; null for "has not
 * happened". A slice whose release time is not known counts only in the week under way, where
 * it is known to be so. It takes no name and gives none back.
 */
export function undecidedByWeek(
  items: ReadonlyArray<{ releasedAt: number | null; decidedAt: number | null; leftAt: number | null }>,
  period: { since: Date; until: Date },
): UndecidedWeek[] {
  const weeks: UndecidedWeek[] = [];
  const until = period.until.getTime();
  for (let start = mondayOf(period.since.getTime()); start < until; start += WEEK_MS) {
    const end = Math.min(start + WEEK_MS, until);
    const last = start + WEEK_MS >= until;
    let count = 0;
    for (const item of items) {
      const over = Math.min(
        item.decidedAt ?? Number.POSITIVE_INFINITY,
        item.leftAt ?? Number.POSITIVE_INFINITY,
      );
      if (over <= end) continue;
      if (item.releasedAt === null ? last : item.releasedAt <= end) count += 1;
    }
    weeks.push({ week: new Date(start).toISOString().slice(0, 10), count });
  }
  return weeks;
}

/** Released and not decided, for one team or for all: what the Upstream board and the walk show. */
export const ReleasedNotDecidedSchema = z.strictObject({
  team: z.string().max(200).nullable(),
  generatedAt: z.iso.datetime(),
  teams: z.array(TeamUndecidedSchema).max(200),
  /** Review date today or past and no decision, oldest first: at most 20 are listed. */
  passed: z.array(PassedReviewSchema).max(20),
  /** How many more are past their review date than are listed. */
  more: z.number().int().min(0),
  /** How many released slices' notes were not read: more than are read for one answer. */
  notRead: z.number().int().min(0),
  notes: z.array(z.string().max(600)).max(10),
});
export type ReleasedNotDecided = z.infer<typeof ReleasedNotDecidedSchema>;

/** What the walk of the board says of Learn: those past their review date, and the counts for the team shown. */
export const BoardLearnSchema = z.strictObject({
  passed: z.array(PassedReviewSchema).max(10),
  more: z.number().int().min(0),
  counts: z.strictObject({
    notReached: z.number().int().min(0),
    passed: z.number().int().min(0),
    noDate: z.number().int().min(0),
  }),
  notRead: z.number().int().min(0),
});
export type BoardLearn = z.infer<typeof BoardLearnSchema>;

/** One slice due for review, with what it was expected to show beside it. It names no person. */
export const DueReviewSchema = PassedReviewSchema.extend({
  lines: z.array(shownLine).min(1).max(MAX_EXPECTATION_LINES),
});
export type DueReview = z.infer<typeof DueReviewSchema>;

/** The diary: the slices whose review date is today or past and that have no decision, oldest first. */
export const LearnDueSchema = z.strictObject({
  team: z.string().max(200).nullable(),
  generatedAt: z.iso.datetime(),
  due: z.array(DueReviewSchema).max(30),
  /** How many more are due than are listed. */
  more: z.number().int().min(0),
  /** How many released slices' notes were not read. */
  notRead: z.number().int().min(0),
  /** How many released slices hold a Learn note that could not be read: whether they are due is not known. */
  unreadable: z.number().int().min(0).default(0),
});
export type LearnDue = z.infer<typeof LearnDueSchema>;

/** The one line a morning message carries: how many are due, and nothing of which. Null when none is. */
export function dueLine(due: number): string | null {
  if (due <= 0) return null;
  return `Due for a Learn review: ${due} slice${due === 1 ? '' : 's'} released with the review date reached and no decision.`;
}

/** What the Upstream page shows of Learn, answered together from one reading of the released slices. */
export const LearnReleasedSchema = z.strictObject({
  undecided: ReleasedNotDecidedSchema,
  due: LearnDueSchema,
  /**
   * The keys of the due slices whose expectation the person asking wrote: for them alone, so that
   * the list can say "you wrote this". Left out by a server from before it.
   */
  mine: z.array(z.string().min(1).max(100)).max(30).default([]),
});
export type LearnReleased = z.infer<typeof LearnReleasedSchema>;
