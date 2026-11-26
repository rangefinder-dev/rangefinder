import { z } from 'zod';

/** The book's stages, in board order (left to right). */
export const STAGES = [
  // Not ready, and the tracker says no more than that.
  'backlog',
  // The book's upstream board, before delivery: asked for; being shaped; sliced, sized and funded.
  'proposed',
  // The book now calls this stage "being shaped". The identifier keeps its first spelling: it is
  // in config files, in settings changed in the app and in every stored history.
  'being-sliced',
  'committed',
  'ready',
  'in-build',
  'in-review',
  'handover',
  'in-testing',
  'ready-for-release',
  // Release testing is the release owner's: the slice has left the team and is not yet out.
  'in-release-testing',
  'released',
  // Reviewed against what was expected: the last column of the book's upstream board.
  'closed',
] as const;

export const StageSchema = z.enum(STAGES);
export type Stage = z.infer<typeof StageSchema>;

/**
 * A stage as it is written for a person: in a config file, and in what the command line prints.
 * Only one differs from its identifier: "being-shaped", which was "being-sliced" before the book
 * renamed the stage.
 */
export function stageWritten(stage: Stage): string {
  return stage === 'being-sliced' ? 'being-shaped' : stage;
}

/** A stage as a config file may write it: "being-shaped", or any identifier ("being-sliced" still reads). */
export const StageWrittenSchema = z
  .enum([...STAGES, 'being-shaped'])
  .transform((stage): Stage => (stage === 'being-shaped' ? 'being-sliced' : stage));

export function stageIndex(stage: Stage): number {
  return STAGES.indexOf(stage);
}

/** "Ready for release" is done for the team: the clock stops there, and at every stage after it. */
export function isTeamDone(stage: Stage): boolean {
  return stageIndex(stage) >= stageIndex('ready-for-release');
}

/**
 * Before ready: backlog and the upstream board's stages ahead of delivery. Work there has not
 * started, so it is never stuck or stale and no limit of the team's counts it.
 */
export function isNotStarted(stage: Stage): boolean {
  return stageIndex(stage) < stageIndex('ready');
}

/**
 * In delivery, as the book's upstream board means it: being built, from in build until it is out.
 * Ready is not yet that (it is committed work waiting to start), and released work has left.
 */
export function isInDelivery(stage: Stage): boolean {
  return stageIndex(stage) >= stageIndex('in-build') && stageIndex(stage) < stageIndex('released');
}

/** Out to users: released, and closed (released and since reviewed). Every rule about released work means both. */
export function isReleased(stage: Stage): boolean {
  return stage === 'released' || stage === 'closed';
}
