import { z } from 'zod';

/**
 * The columns a team works in, in board order. Work before ready (backlog, proposed, being shaped,
 * committed) has not started, and "ready for release" and beyond are done for the team, so none
 * of them is a column here.
 */
export const BOARD_COLUMNS = ['ready', 'in-build', 'in-review', 'handover', 'in-testing'] as const;
export const BoardColumnSchema = z.enum(BOARD_COLUMNS);
export type BoardColumn = z.infer<typeof BoardColumnSchema>;

/** A limit of null means the column is unlimited. Left out, the column takes the book's suggestion. */
const limit = z.number().int().min(1).max(1000).nullable().optional();

/**
 * The limits the book suggests, in use for a column the team gave none: Ready 6, In build 4,
 * In testing 3. It suggests that a team sets one for In review and gives no number for it, so In
 * review and Handover have no limit until one is set. A limit only advises.
 */
export const SUGGESTED_LIMITS: Readonly<Record<BoardColumn, number | null>> = {
  ready: 6,
  'in-build': 4,
  'in-review': null,
  handover: null,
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
  /** What a limit counts. The team board holds the tasks of slices in build, so tasks by default. */
  countBy: z.enum(['task', 'slice']).default('task'),
  /**
   * How long a released slice stays on the boards that show released work (upstream and release).
   * The morning summary does not use it: it is here because it is a setting of the board.
   */
  releasedWithinDays: z.number().int().min(1).max(90).default(14),
  /**
   * The most slices that may be in delivery at once on the upstream board: the book's limit on In
   * delivery. Null, the default, is no limit. The morning summary does not use it either.
   */
  upstreamLimit: z.number().int().min(1).max(1000).nullable().default(null),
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
 * one for. A config in use carries it, and reads back as itself; given by hand it can only name
 * a column whose limit is the book's, never one the team changed.
 */
export const BoardSummaryConfigSchema = BoardSummaryFileSchema.transform((file, ctx) => {
  const set = (column: BoardColumn) => file.limits[column] !== undefined;
  const limits = Object.fromEntries(
    BOARD_COLUMNS.map((column) => [
      column,
      set(column) ? (file.limits[column] ?? null) : SUGGESTED_LIMITS[column],
    ]),
  ) as Record<BoardColumn, number | null>;
  const worked = BOARD_COLUMNS.filter((column) => !set(column) && SUGGESTED_LIMITS[column] !== null);
  if (file.suggestedLimits === undefined) return { ...file, limits, suggestedLimits: worked };
  for (const column of file.suggestedLimits) {
    if (SUGGESTED_LIMITS[column] === null || limits[column] !== SUGGESTED_LIMITS[column]) {
      ctx.addIssue({
        code: 'custom',
        path: ['suggestedLimits'],
        message: `names ${column}, whose limit is not the book's suggestion. Leave suggestedLimits out: it is worked out from board.limits`,
      });
    }
  }
  const named = new Set(file.suggestedLimits);
  return { ...file, limits, suggestedLimits: BOARD_COLUMNS.filter((column) => named.has(column)) };
});
export type BoardSummaryConfig = z.infer<typeof BoardSummaryConfigSchema>;
export type BoardSummaryConfigInput = z.input<typeof BoardSummaryConfigSchema>;

/**
 * The settings a config in use was made from, for whatever takes settings: every limit as it is in
 * use, each given, and nothing that was worked out.
 */
export function boardSettings(config: BoardSummaryConfig): BoardSummaryConfigInput {
  const { limits, staleAfterDays, countBy, releasedWithinDays, upstreamLimit } = config;
  return { limits, staleAfterDays, countBy, releasedWithinDays, upstreamLimit };
}
