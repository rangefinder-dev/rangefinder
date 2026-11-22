import { BoardSummarySchema, summariseBoard } from '@rangefinder-dev/board-summary';
import type { Deps } from '@rangefinder-dev/compose';
import { TrackerProblemSchema } from '@rangefinder-dev/core';
import { z } from 'zod';
import { uniqueProblems } from './slices.js';

export const BoardResponseSchema = z.object({
  summary: BoardSummarySchema,
  /** What the tracker hid or cut short: a summary of an incomplete board must say so. */
  problems: z.array(TrackerProblemSchema),
});
export type BoardResponse = z.infer<typeof BoardResponseSchema>;

/** The board as it stands now for the configured team: what to walk through at the stand-up. */
export async function buildBoard({
  tracker,
  config,
  clock,
}: Pick<Deps, 'tracker' | 'config' | 'clock'>): Promise<BoardResponse> {
  const list = await tracker.listSlices(config.owningTeam ? { owningTeam: config.owningTeam } : {});
  const taskList = await tracker.listTasksFor(list.slices.map((s) => s.key));
  return {
    summary: summariseBoard({
      slices: list.slices,
      tasks: taskList.tasks,
      now: clock.now(),
      config: config.board,
    }),
    problems: uniqueProblems([...list.problems, ...taskList.problems]),
  };
}
