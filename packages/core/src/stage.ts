import { z } from 'zod';

/** The book's stages, in board order (left to right). */
export const STAGES = [
  'backlog',
  'ready',
  'in-build',
  'in-review',
  'handover',
  'in-testing',
  'ready-for-release',
  // Release testing is the release owner's: the slice has left the team and is not yet out.
  'in-release-testing',
  'released',
] as const;

export const StageSchema = z.enum(STAGES);
export type Stage = z.infer<typeof StageSchema>;

export function stageIndex(stage: Stage): number {
  return STAGES.indexOf(stage);
}

/** "Ready for release" is done for the team: the clock stops there, and at every stage after it. */
export function isTeamDone(stage: Stage): boolean {
  return stageIndex(stage) >= stageIndex('ready-for-release');
}
