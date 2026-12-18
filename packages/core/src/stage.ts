import { z } from 'zod';

/**
 * The stages, in board order (left to right): the book's slice status line, Proposed to Closed,
 * and three that only a task or a defect has.
 *
 * - The slice's line is: proposed, selected (`being-sliced`), sliced, committed, shaping, specifying,
 *   planning, in build, in testing, proved, deployed, released, closed. Shaping sits between Committed
 *   and Specifying: claiming a slice moves it there.
 * - `ready`, `in-review` and `handover` are not stages of a slice any more. A task or a defect
 *   still has them (Ready is its To do), and a slice that a tracker or an old setting puts there
 *   is read as the stage that took its place: see `sliceStage`.
 * - Two names that were stages are only names now: `ready-for-release` and `in-release-testing`
 *   read as `proved`. See `STAGE_ALIASES`.
 */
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
  // feature's card is gone from the board by now, and each slice has a card of its own, naming it.
  'sliced',
  'committed',
  // Claimed: a team has taken the slice, and its designer and technical lead draw its screens and
  // solution design. A slice with nothing to design passes through the same day. A defect skips it.
  'shaping',
  // Shaped: the team writes down what the slice must do (its examples, a named tester), then
  // agrees how it will be built.
  'specifying',
  'planning',
  // A task's or a defect's To do. For a slice, `ready` reads as `planning`.
  'ready',
  'in-build',
  // A task's or a defect's, not a slice's: for a slice, `in-review` reads as `in-build`.
  'in-review',
  // A task's or a defect's, not a slice's: for a slice, `handover` reads as `in-testing`.
  'handover',
  'in-testing',
  // Proved: done for the team. The tester has proved the slice, its slot is free and the clock stops.
  'proved',
  // Deployed: every part of the slice is in production, dark. Not yet out to users.
  'deployed',
  'released',
  // Reviewed against what was expected: the last column of the book's upstream board.
  'closed',
] as const;

export type Stage = (typeof STAGES)[number];

/**
 * Names that were stages and are read as another: in a config file, in a setting, in anything stored,
 * and on the wire. Both read as `proved`: the slice has left the team's hands either way, and the
 * wait for a deployment, or for a release owner's testing, is outside the team's clock.
 */
export const STAGE_ALIASES = {
  'ready-for-release': 'proved',
  'in-release-testing': 'proved',
} as const satisfies Record<string, Stage>;

/** The stage a name that is only an alias stands for; any other name, a stage, is itself. */
function aliased(name: string): string {
  return Object.hasOwn(STAGE_ALIASES, name)
    ? ((STAGE_ALIASES as Record<string, string>)[name] ?? name)
    : name;
}

/**
 * A stage as it is read from anywhere: an earlier name (`ready-for-release`, `in-release-testing`)
 * reads as the stage that replaced it, so nothing stored or sent before stops working.
 */
export const StageSchema = z
  .enum([...STAGES, ...(Object.keys(STAGE_ALIASES) as Array<keyof typeof STAGE_ALIASES>)])
  .transform((name): Stage => aliased(name) as Stage);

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
 * identifier ("being-sliced" still reads), or either earlier name that now reads as `proved`.
 */
export const StageWrittenSchema = z
  .enum([
    ...STAGES,
    ...(Object.keys(STAGE_ALIASES) as Array<keyof typeof STAGE_ALIASES>),
    'selected',
    'being-shaped',
  ])
  .transform(
    (stage): Stage =>
      stage === 'selected' || stage === 'being-shaped' ? 'being-sliced' : (aliased(stage) as Stage),
  );

export function stageIndex(stage: Stage): number {
  return STAGES.indexOf(stage);
}

/**
 * A stage as it is for a slice. A tracker, or a setting written before the book's new status line,
 * may put a slice at Ready, In review or Handover; those are a task's stages now. For a slice they
 * read as the stage that took their place: Ready as planning, In review as in build (the review of
 * its changes is part of building them), Handover as in testing. Every other stage is itself.
 * Tasks and defects are never read this way: they keep all three.
 */
export function sliceStage(stage: Stage): Stage {
  if (stage === 'ready') return 'planning';
  if (stage === 'in-review') return 'in-build';
  if (stage === 'handover') return 'in-testing';
  return stage;
}

/**
 * The Team board column a stage is counted in, held against a limit and shown in. Planning is the
 * column that Ready was: `board.limits.ready` is its limit, and a task or a defect at Ready is in
 * it. So a slice at planning is counted where a slice at ready was, and the limit that guarded a move
 * into Ready still guards a move into Planning. Every other stage is its own column.
 */
export function limitColumn(stage: Stage): Stage {
  return stage === 'planning' ? 'ready' : stage;
}

/** "Proved" is done for the team: the clock stops there, and at every stage after it. */
export function isTeamDone(stage: Stage): boolean {
  return stageIndex(stage) >= stageIndex('proved');
}

/**
 * Before shaping: backlog and the upstream board's stages ahead of delivery. Work there has not
 * been claimed, so it is never stuck or stale and no limit of the team's counts it.
 */
export function isNotStarted(stage: Stage): boolean {
  return stageIndex(stage) < stageIndex('shaping');
}

/**
 * Claimed, as the book's board means it: a team has taken the slice, from shaping until it is
 * proved. Deployed work has left the team, and released work has left.
 */
export function isClaimed(stage: Stage): boolean {
  return stageIndex(stage) >= stageIndex('shaping') && stageIndex(stage) <= stageIndex('proved');
}

/** What `isClaimed` was called before the board's columns were renamed: the same answer. */
export const isInDelivery = isClaimed;

/** Out to users: released, and closed (released and since reviewed). Every rule about released work means both. */
export function isReleased(stage: Stage): boolean {
  return stage === 'released' || stage === 'closed';
}
