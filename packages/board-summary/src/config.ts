import { DEFAULT_ACTIVE_SLICES_LIMIT, DEFAULT_SLICE_NAME_FORM, isSliceNameForm } from '@rangefinder-dev/core';
import { z } from 'zod';

/**
 * The columns a team works in, in board order. Work before specifying (backlog, proposed, selected,
 * sliced, committed) has not started, and proved and beyond are done for the team, so none of them
 * is a column here. `ready` is the Planning column under the name it had: the limit set for it is
 * Planning's, and a task or a defect at Ready is counted in it.
 */
/** The book's number of features in Selected at once: a suggestion, in use until `board.selectedLimit` is set. */
export const SUGGESTED_SELECTED_LIMIT = 2;

export const BOARD_COLUMNS = ['ready', 'in-build', 'in-review', 'handover', 'in-testing'] as const;
export const BoardColumnSchema = z.enum(BOARD_COLUMNS);
export type BoardColumn = z.infer<typeof BoardColumnSchema>;

/** A limit of null means the column is unlimited. Left out, the column takes the book's suggestion. */
const limit = z.number().int().min(1).max(1000).nullable().optional();

/**
 * The limits the book suggests, in use for a column the team gave none: Planning (Ready) 2 and
 * In testing 2 (In build is covered by the slice limit). It suggests that a team sets one for In review and gives no number for it, so In
 * review and Handover have no limit until one is set. A limit only advises.
 */
export const SUGGESTED_LIMITS: Readonly<Record<BoardColumn, number | null>> = {
  ready: 2,
  'in-build': null,
  'in-review': null,
  handover: null,
  'in-testing': 2,
};

/**
 * The numbers the book suggested before the slice limit: Planning 6, In build 4, In testing 3. No
 * longer suggested, still read: a config written whole with them is a config in use, and keeps them.
 */
const RETIRED_SUGGESTED_LIMITS: Readonly<Partial<Record<BoardColumn, number>>> = {
  ready: 6,
  'in-build': 4,
  'in-testing': 3,
};

/** The board's settings as a config file may give them. */
export const BoardSummaryFileSchema = z.strictObject({
  /**
   * Work-in-progress limits. The book's suggestions apply to any column not mentioned;
   * set a column to null to lift its limit.
   */
  limits: z
    .strictObject({
      ready: limit,
      'in-build': limit,
      'in-review': limit,
      handover: limit,
      'in-testing': limit,
    })
    .default({}),
  /** A slice not updated for this many days or more is pointed out as stuck. */
  staleAfterDays: z.number().int().min(1).max(365).default(3),
  /** What a limit counts. Slices by default, as the book draws the Team board; `task` brings back the older view of tasks, off unless asked for. */
  countBy: z.enum(['task', 'slice']).default('slice'),
  /**
   * How long a released slice stays on the boards that show released work (upstream and release).
   * The morning summary does not use it: it is here because it is a setting of the board.
   */
  releasedWithinDays: z.number().int().min(1).max(90).default(14),
  /**
   * The most slices each team may have claimed (shaping to proved) at once, by team name: the
   * book's slice limit, one or two a team, which lives on the team's own board. The Upstream board
   * does not count it (a finished slice waits in Claimed until it is deployed). A team with no
   * entry has no limit. Only ever set in the file.
   */
  claimedLimit: z
    .record(z.string().min(1).max(100), z.union([z.literal(1), z.literal(2)]))
    .default({})
    .refine((given) => Object.keys(given).length <= 100, 'names at most 100 teams'),
  /**
   * The most features that may be in Selected at once on the upstream board: the book's limit of
   * one or two features in Selected. Until it is set, the book's suggestion (two) is in use and the
   * board says so. Over it, the board says slicing runs ahead of delivery. It advises, and is no gate.
   */
  selectedLimit: z.number().int().min(1).max(1000).nullable().default(null),
  /**
   * What the limit on Claimed was before it was set for each team: the most slices that may be
   * claimed at once, all teams together. Null, the default, is none. Still read so that a file that
   * sets it loads, and counted nowhere on the Upstream board; set `claimedLimit` per team instead.
   */
  upstreamLimit: z.number().int().min(1).max(1000).nullable().default(null),
  /**
   * The shaping limit: the most slices one team may have in Shaping and Specifying together. The
   * book's number is one, so one slice is prepared while another is built, because shaping far
   * ahead is waste. More is pointed out on the Upstream board and in the walk of the board; it
   * advises and is no gate. Null turns the advice off.
   */
  shapedLimit: z.number().int().min(1).max(1000).nullable().default(1),
  /**
   * The review limit: the most changes (tasks In review) one team may have waiting for a review at
   * once. The book suggests three or four, so a change is not left waiting while more are started.
   * More is said on the team board and in `check`; it advises and is no gate. Null turns it off.
   */
  reviewLimit: z.number().int().min(1).max(1000).nullable().default(3),
  /**
   * How many of the first slices of Committed count as "near the top" for improvement work (the
   * book's chapter 5). Only used with `improvementAgeWeeks`. Only ever set in the file.
   */
  improvementTopN: z.number().int().min(1).max(1000).default(3),
  /**
   * The weeks an improvement slice may wait near the top of Committed before the Upstream board and
   * the walk say it has, and that the rule the team agreed puts it at the top. Null, the default,
   * is no advice and nothing is read for it. It never moves a slice and is no gate. Only in the file.
   */
  improvementAgeWeeks: z.number().int().min(1).max(520).nullable().default(null),
  /**
   * The most slices one team may have in build at once: the book's "a team has one or two active
   * slices". More is pointed out on the Team board and in the walk of the board, and a move into
   * In build that would make one more asks for a comment (the gate `two-active-slices`): it never
   * prevents anything. Null turns both the advice and the gate off. Only ever set in the file.
   */
  activeSlicesLimit: z.number().int().min(1).max(1000).nullable().optional(),
  /**
   * The slice limit: the most slices a team may have from Planning to In testing at once (Proved
   * frees the slot). One number for every team, or a number for each team named, one or two. Left
   * out, the book's two is in use and the board says it is a suggestion. Null: no limit. It advises
   * and asks for a comment at the claim; it never prevents. `claimedLimit` is read as a team's own
   * entry, and `activeSlicesLimit` as the number for every team, as both were the limit before.
   */
  sliceLimit: z
    .union([
      z.number().int().min(1).max(1000).nullable(),
      z
        .record(z.string().min(1).max(100), z.number().int().min(1).max(1000))
        .refine((given) => Object.keys(given).length <= 100, 'names at most 100 teams'),
    ])
    .optional(),
  /**
   * Right-sizing at the pull: when a person moves a slice into In build through Rangefinder they
   * are asked one question, "Is this small enough to finish in a few days?". No number is
   * recorded and nothing is estimated. On where moves are on, unless this is false.
   */
  askRightSize: z.boolean().default(true),
  /**
   * The form a slice's name is held to, as a template. Unless set it is `{outcome}`: a slice is
   * named for what the user can do, which any title is, and a slice named by number ("Claims, slice
   * 3") is pointed out (the book: do not name slices by number). A team that set the old
   * "{feature}, slice {n}: {outcome}" keeps it, and is held to it. A template is literal text and
   * the placeholders `{feature}` and `{outcome}` (any text that is not empty) and `{n}` (digits); it
   * is never read as a pattern, and a title is matched in time that grows only with its length. A
   * platform prefix on a title is taken off first. A slice whose title does not follow it (or, by
   * default, is named by number) is counted on the Upstream board and in the walk of the board; it
   * advises only. Null turns the advice off. Only ever set in the file.
   */
  sliceNameForm: z
    .string()
    .refine(
      isSliceNameForm,
      'must be a template of at most 200 characters on one line: literal text and the placeholders {feature}, {n} and {outcome}, each used once at most, at least one of them, and never two side by side. For example "{feature}: {outcome}"',
    )
    .nullable()
    .default(DEFAULT_SLICE_NAME_FORM),
  /**
   * No longer a setting, and refused when given: it held a regular expression, and one title
   * could keep such a pattern busy for seconds while nobody else was answered.
   */
  sliceNamePattern: z
    .unknown()
    .optional()
    .refine((given) => given === undefined, {
      message:
        'is no longer a setting: a pattern could take so long on one title that the server stopped answering. Set board.sliceNameForm to a template instead, such as "{feature}: {outcome}", or to null for no advice',
    }),
  /**
   * Not something to set: Rangefinder works it out and writes it when a config in use is written
   * down, so that reading it back gives the same config. See `BoardSummaryConfigSchema`.
   */
  suggestedLimits: z.array(BoardColumnSchema).max(BOARD_COLUMNS.length).optional(),
});

/**
 * The board's settings in use: every column has its limit, the team's or the book's suggestion,
 * and `suggestedLimits` names the columns whose limit is a suggestion nobody set, so that a board
 * can say so. It is worked out: the columns the file gives no limit, of those the book suggests
 * one for.
 *
 * A file has no need to give `suggestedLimits`, and may only repeat what would be worked out:
 * exactly those columns. One other form is read, because it is how a config in use looks when it
 * is written down whole: every column's limit given, and each named column at the book's number.
 * Anything else is refused.
 */
export const BoardSummaryConfigSchema = BoardSummaryFileSchema.transform((read, ctx) => {
  // Refused above when set: it is no part of a config in use.
  const { sliceNamePattern: _gone, ...file } = read;
  const set = (column: BoardColumn) => file.limits[column] !== undefined;
  const limits = Object.fromEntries(
    BOARD_COLUMNS.map((column) => [
      column,
      set(column) ? (file.limits[column] ?? null) : SUGGESTED_LIMITS[column],
    ]),
  ) as Record<BoardColumn, number | null>;
  const worked = BOARD_COLUMNS.filter((column) => !set(column) && SUGGESTED_LIMITS[column] !== null);
  const given = file.suggestedLimits;
  if (given === undefined) return { ...file, limits, suggestedLimits: worked };
  const named = new Set(given);
  // A config in use, written down whole: every limit is there, the suggested ones at the book's number.
  const whole =
    BOARD_COLUMNS.every(set) &&
    named.size === given.length &&
    given.every(
      (column) =>
        (SUGGESTED_LIMITS[column] !== null && limits[column] === SUGGESTED_LIMITS[column]) ||
        limits[column] === RETIRED_SUGGESTED_LIMITS[column],
    );
  const exact =
    named.size === given.length && named.size === worked.length && worked.every((c) => named.has(c));
  if (!whole && !exact) {
    ctx.addIssue({
      code: 'custom',
      path: ['suggestedLimits'],
      message: `must be exactly the columns the book suggests a limit for and board.limits sets none: here that is ${worked.length > 0 ? worked.join(', ') : 'none'}. Leave suggestedLimits out: Rangefinder works it out and writes it, and it is not for editing by hand`,
    });
  }
  return { ...file, limits, suggestedLimits: BOARD_COLUMNS.filter((column) => named.has(column)) };
});
export type BoardSummaryConfig = z.infer<typeof BoardSummaryConfigSchema>;
export type BoardSummaryConfigInput = z.input<typeof BoardSummaryConfigSchema>;

/**
 * The settings a config in use was made from, for whatever takes settings: every limit as it is in
 * use, each given, and nothing that was worked out.
 */
export function boardSettings(config: BoardSummaryConfig): BoardSummaryConfigInput {
  const {
    limits,
    staleAfterDays,
    countBy,
    releasedWithinDays,
    upstreamLimit,
    shapedLimit,
    reviewLimit,
    selectedLimit,
  } = config;
  return {
    limits,
    staleAfterDays,
    countBy,
    releasedWithinDays,
    upstreamLimit,
    shapedLimit,
    reviewLimit,
    selectedLimit,
  };
}
