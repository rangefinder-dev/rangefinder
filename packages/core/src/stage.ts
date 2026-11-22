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
  'released',
] as const;

export const StageSchema = z.enum(STAGES);
export type Stage = z.infer<typeof StageSchema>;

/** "Ready for release" is done for the team: the clock stops there. */
export function isTeamDone(stage: Stage): boolean {
  return stage === 'ready-for-release' || stage === 'released';
}

export function stageIndex(stage: Stage): number {
  return STAGES.indexOf(stage);
}
