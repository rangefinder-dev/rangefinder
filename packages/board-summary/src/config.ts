import { z } from 'zod';

/**
 * The columns a team works in, in board order. Work before ready (backlog, proposed, being sliced,
 * committed) has not started, and "ready for release" and beyond are done for the team, so none
 * of them is a column here.
 */
export const BOARD_COLUMNS = ['ready', 'in-build', 'in-review', 'handover', 'in-testing'] as const;
export const BoardColumnSchema = z.enum(BOARD_COLUMNS);
export type BoardColumn = z.infer<typeof BoardColumnSchema>;

/** A limit of null means the column is unlimited. */
const limit = (byDefault: number | null) => z.number().int().min(1).max(1000).nullable().default(byDefault);

const DEFAULT_LIMITS = { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 };

export const BoardSummaryConfigSchema = z.strictObject({
  /**
   * Work-in-progress limits. The book's defaults apply to any column not mentioned;
   * set a column to null to lift its limit.
   */
  limits: z
    .strictObject({
      ready: limit(6),
      'in-build': limit(4),
      'in-review': limit(null),
      handover: limit(null),
      'in-testing': limit(3),
    })
    .default(DEFAULT_LIMITS),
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
});
export type BoardSummaryConfig = z.infer<typeof BoardSummaryConfigSchema>;
export type BoardSummaryConfigInput = z.input<typeof BoardSummaryConfigSchema>;
