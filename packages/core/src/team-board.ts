import { isNotStarted, limitColumn, type Stage, sliceStage, stageIndex } from './stage.js';

/**
 * The Team board as the book draws it: Committed, Shaping, Specifying, Planning, In build, In testing and
 * Proved. The cards are slices and defects; a task is never a card here (the old task view is
 * `board.countBy: task`, off unless asked for). `ready` is the id Planning has always had here:
 * `board.limits.ready` is its limit, and it is the column a task or a defect at Ready was counted in.
 *
 * Schemas and pure rules only, so a browser can load this.
 */
export const TEAM_BOARD_COLUMNS = [
  'committed',
  'shaping',
  'specifying',
  'ready',
  'in-build',
  'in-testing',
  'proved',
] as const satisfies readonly Stage[];
export type TeamBoardColumn = (typeof TEAM_BOARD_COLUMNS)[number];

const isColumn = (stage: Stage): stage is TeamBoardColumn =>
  (TEAM_BOARD_COLUMNS as readonly Stage[]).includes(stage);

/**
 * The column a slice is in, or null when it is not on this board: before Committed it is the
 * upstream board's, and from Deployed on it has left the team. A slice is never in review or
 * handover: a tracker that still puts one there is read as the stage that took their place.
 */
export function sliceColumnOf(stage: Stage): TeamBoardColumn | null {
  const column = limitColumn(sliceStage(stage));
  return isColumn(column) ? column : null;
}

/**
 * The column a defect is in: the one its status is. To do is Specifying, In build and In review are
 * In build, Handover and In testing are In testing, and Ready to deploy is Proved. A defect that has
 * not started (backlog, and the upstream stages) is in the first column, and is drawn only when
 * backlog is asked for. From Deployed on it is the release owner's: null.
 */
export function defectColumnOf(stage: Stage): TeamBoardColumn | null {
  if (isNotStarted(stage)) return 'committed';
  switch (stage) {
    // A defect skips Shaping: one a tracker puts there is read as Specifying.
    case 'shaping':
    case 'specifying':
    case 'planning':
    case 'ready':
      return 'specifying';
    case 'in-build':
    case 'in-review':
      return 'in-build';
    case 'handover':
    case 'in-testing':
      return 'in-testing';
    case 'proved':
      return 'proved';
    default:
      return null;
  }
}

/**
 * Whether a slice at this stage holds one of its team's slice slots: from Planning to In testing,
 * the slices being built. In Shaping and Specifying it holds a shaping slot instead
 * (`usesShapingSlot`). At Proved it is done for the team, and its slot is free.
 */
export function usesSliceSlot(stage: Stage): boolean {
  const read = sliceStage(stage);
  return stageIndex(read) >= stageIndex('planning') && stageIndex(read) <= stageIndex('in-testing');
}

/** Whether a slice at this stage holds one of its team's shaping slots: in Shaping or Specifying. */
export function usesShapingSlot(stage: Stage): boolean {
  return stage === 'shaping' || stage === 'specifying';
}

/** The book's number for the shaping limit: one, so one slice is prepared while another is built. */
export const SHAPING_LIMIT_SUGGESTED = 1;

/** The book's number: one or two to start with. A suggestion, in use until a team sets its own. */
export const SLICE_LIMIT_SUGGESTED = 2;

/** What the config says of the slice limit, in every name it is given under. */
export interface SliceLimitSettings {
  /** `board.sliceLimit`: one number for every team, or a number for each team named. null: none. */
  sliceLimit?: number | null | Readonly<Record<string, number>> | undefined;
  /** `board.claimedLimit`: read as a team's slice limit, as it was the limit on Claimed. */
  claimedLimit: Readonly<Record<string, number>>;
  /** `board.activeSlicesLimit`: retired, and still read. undefined where it was never set. */
  activeSlicesLimit?: number | null | undefined;
}

export interface SliceLimit {
  /** null: no limit. */
  limit: number | null;
  /** True when nobody set it: the book's suggestion is in use, and it is said to be one. */
  suggested: boolean;
  /** Which setting it came from, so that a page can say where to change it. */
  source: 'sliceLimit' | 'claimedLimit' | 'activeSlicesLimit' | 'suggested';
}

/**
 * The slice limit for one team: its own entry in `sliceLimit`, then its `claimedLimit`, then the
 * one number for every team (`sliceLimit`, then the retired `activeSlicesLimit`), then the book's
 * suggestion. A null anywhere on that path is a limit nobody holds the team to.
 */
export function resolveSliceLimit(team: string | null, settings: SliceLimitSettings): SliceLimit {
  const { sliceLimit, claimedLimit, activeSlicesLimit } = settings;
  const own = typeof sliceLimit === 'object' && sliceLimit !== null ? sliceLimit : null;
  if (team !== null && own !== null && Object.hasOwn(own, team) && own[team] !== undefined) {
    return { limit: own[team] ?? null, suggested: false, source: 'sliceLimit' };
  }
  if (team !== null && Object.hasOwn(claimedLimit, team) && claimedLimit[team] !== undefined) {
    return { limit: claimedLimit[team] ?? null, suggested: false, source: 'claimedLimit' };
  }
  if (sliceLimit === null || typeof sliceLimit === 'number') {
    return { limit: sliceLimit, suggested: false, source: 'sliceLimit' };
  }
  if (activeSlicesLimit !== undefined) {
    return { limit: activeSlicesLimit, suggested: false, source: 'activeSlicesLimit' };
  }
  return { limit: SLICE_LIMIT_SUGGESTED, suggested: true, source: 'suggested' };
}

/** What a slice's child tasks say of its changes: how many are where. */
export interface Changes {
  total: number;
  /** Ready to deploy or later. */
  merged: number;
  /** In review. */
  waiting: number;
  /** In build. */
  building: number;
  /** Not yet started: To do, Planning, Specifying and before. */
  notStarted: number;
  /** In testing, or handed over to be. */
  testing: number;
}

/** The changes of a slice, counted from its tasks as they stand. Each is counted once. */
export function sliceChangesOf(tasks: ReadonlyArray<{ stage: Stage }>): Changes {
  const counts: Changes = {
    total: tasks.length,
    merged: 0,
    waiting: 0,
    building: 0,
    notStarted: 0,
    testing: 0,
  };
  for (const { stage } of tasks) {
    if (stageIndex(stage) >= stageIndex('proved')) counts.merged += 1;
    else if (stage === 'in-review') counts.waiting += 1;
    else if (stage === 'in-build') counts.building += 1;
    else if (stage === 'in-testing' || stage === 'handover') counts.testing += 1;
    else counts.notStarted += 1;
  }
  return counts;
}

/**
 * A slice card's line about its changes, in plain words: "4 changes: 2 merged, 1 waiting for
 * review, 1 being built". A part that is nought is not said, and the parts add up to the whole. No
 * reviewer is named: the board reads no pull request, so no login is recorded for it to name.
 */
export function cardChangesWords(changes: Changes): string {
  if (changes.total === 0) return 'No changes yet';
  const parts = [
    changes.merged > 0 ? `${changes.merged} merged` : null,
    changes.waiting > 0 ? `${changes.waiting} waiting for review` : null,
    changes.building > 0 ? `${changes.building} being built` : null,
    changes.notStarted > 0 ? `${changes.notStarted} not started` : null,
    changes.testing > 0 ? `${changes.testing} in testing` : null,
  ].filter((part): part is string => part !== null);
  return `${changes.total} ${changes.total === 1 ? 'change' : 'changes'}: ${parts.join(', ')}`;
}

/**
 * What the column-limit gate says of urgent work: an urgent defect may go past a limit, one at a
 * time, and a second urgent item in the column is pointed out. Counted by item, never by person,
 * and only ever said: nothing is refused for it.
 */
export function urgentExceptionWords(urgentInColumn: number): string {
  const rule = 'An urgent defect may go past it, one at a time.';
  if (urgentInColumn < 2) return rule;
  return `${rule} ${urgentInColumn} urgent defects are in it, so a second one is past the limit with the first.`;
}
