import { z } from 'zod';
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
export const ExpectationRequestSchema = z.strictObject({ lines, reviewOn: DaySchema });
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
  /** What was seen against each expectation, with the expectation's words as they were then. */
  seen: z
    .array(
      z.strictObject({ expect: line(MAX_EXPECTATION), result: SeenResultSchema, line: line(MAX_SEEN_LINE) }),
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
      ...current.seen.map((one) => `- Expected: ${one.expect} Seen: ${SEEN_WORDS[one.result]}. ${one.line}`),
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

/** The Learn section of a slice's page. */
export const LearnResponseSchema = z.object({
  /** False where writing to the tracker is off. */
  canWrite: z.boolean(),
  expectation: ExpectationSchema.nullable(),
  decision: LearnDecisionsSchema.default({ current: null, replaced: [] }),
  /** False where the tracker has no Closed stage mapped: the section says so, and works all the same. */
  closedMapped: z.boolean().default(true),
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
