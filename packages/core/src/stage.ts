import { z } from 'zod';

/** The book's stages, in board order (left to right). */
export const STAGES = [
  // Not ready, and the tracker says no more than that.
  'backlog',
  // The book's upstream board, before delivery: asked for; being shaped; sliced, sized and funded.
  'proposed',
  // The book now calls this stage "Selected" (it was "being shaped", and before that "being
  // sliced"). The identifier keeps its first spelling: it is in config files, in settings changed
  // in the app and in every stored history. A person writes it `selected`.
  'being-sliced',
  // Sliced: the slices are named and in order, each with what is in and out, none promised. The
  // feature's card stays here; a slice has a card of its own only from committed on.
  'sliced',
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
 * Only one differs from its identifier: "selected", which was "being-shaped" and, before that,
 * "being-sliced". Both earlier spellings still read.
 */
export function stageWritten(stage: Stage): string {
  return stage === 'being-sliced' ? 'selected' : stage;
}

/**
 * A stage as a config file may write it: "selected", or the earlier "being-shaped", or any
 * identifier ("being-sliced" still reads).
 */
export const StageWrittenSchema = z
  .enum([...STAGES, 'selected', 'being-shaped'])
  .transform((stage): Stage => (stage === 'selected' || stage === 'being-shaped' ? 'being-sliced' : stage));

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
 * Claimed, as the book's board means it: a team has taken the slice and is building it, from in
 * build until it is out. Ready is not yet that: it is committed work waiting for a team to start,
 * and it stays under Committed until a team starts building (a choice, said in docs/board.md).
 * Released work has left.
 */
export function isClaimed(stage: Stage): boolean {
  return stageIndex(stage) >= stageIndex('in-build') && stageIndex(stage) < stageIndex('released');
}

/** What `isClaimed` was called before the board's columns were renamed: the same answer. */
export const isInDelivery = isClaimed;

/** Out to users: released, and closed (released and since reviewed). Every rule about released work means both. */
export function isReleased(stage: Stage): boolean {
  return stage === 'released' || stage === 'closed';
}
