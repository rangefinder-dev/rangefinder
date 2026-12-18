import type { Deps } from '@rangefinder-dev/compose';
import {
  type BoardColumnsResponse,
  type BoardGates,
  type BrokenGate,
  type GateCommentsResponse,
  type GateEntry,
  gateCommentsByWeek,
  type Incident,
  isActiveSlice,
  isFlagStepComment,
  isNotStarted,
  isReleaseDecisionComment,
  isReleased,
  limitColumn,
  MAX_BROKEN_GATES,
  MAX_GATE_REASON,
  notReadyWords,
  readGateComment,
  readyConditions,
  resolveSliceLimit,
  type SittingGate,
  type Slice,
  type Stage,
  specHealthSignals,
  stageIndex,
  stageSaid,
  type Task,
  urgentExceptionWords,
  usesSliceSlot,
  workKind,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { readSpecification } from '@rangefinder-dev/specify';
import { buildBoardColumns } from './board-views.js';
import { readGateComments, readGateLog } from './gate-log.js';
import { leftSomething, readLeftBehind } from './incidents.js';
import { readDecisionNote, readExpectationNote } from './learn.js';
import { shapeForReady } from './shape.js';
import { readSliceCardNote } from './slicing.js';

/**
 * Gates: the named rules looked at when a person asks to move a slice through Rangefinder.
 *
 * The owner's decision, which this file is built to: "Enforce via adding a comment but never
 * prevent anything actually happening." A move that breaks a gate needs the person's comment
 * saying why; with it the move goes ahead. So a gate can do two things only: say whether it
 * guards a stage here, and say why a slice breaks it. It has no way to refuse a move, and there
 * is no setting that gives it one.
 *
 * Every gate declares the kinds of work it applies to (`appliesTo`): a slice, a spike, enabling
 * work, or an incident. Seven are for work read as a slice; one is for incidents, and no slice
 * is ever asked it, as no incident is ever asked a slice's.
 *
 * To add a gate, add it to `GATES`. What it needs to read, it reads in `broken`: a gate into In
 * build (right-sizing, the team's active slices) reads the slice and the board; one into
 * Released or Closed reads the slice's notes (a release decision, a Learn decision).
 */

type GateDeps = Pick<Deps, 'tracker' | 'config' | 'clock'>;

/** What gates read that is shared between them and between slices: read once for one request. */
export interface GateReading {
  /** The Team board of one team (or of all, for null), as the board itself counts it. */
  board(team: string | null): Promise<BoardColumnsResponse>;
  /** The slices that board was made from, each with its team: from the same reading, never another. */
  slices(team: string | null): Promise<readonly Slice[]>;
}

/** One slice against one stage: on its way there by a move, or already sitting there. */
export interface GateCase {
  slice: Slice;
  stage: Stage;
  /** The team whose board and limits are meant. */
  team: string | null;
  /** True for a slice found sitting at the stage (the walk); false for a move into it. */
  sitting: boolean;
}

/**
 * The kinds of work a gate can apply to. A slice, a spike and enabling work are all read as
 * slices (`workKind`); an incident is not a slice at all, and is asked no slice's gate.
 */
export const GATED_KINDS = ['slice', 'spike', 'enabling', 'incident', 'task'] as const;
export type GatedKind = (typeof GATED_KINDS)[number];

/** One incident against one stage: on its way there by a move. */
export interface IncidentCase {
  incident: Incident;
  stage: Stage;
}

interface GateBase {
  /** Stable: what a request answers by, and what the gate log and the report count by. */
  readonly id: string;
  /** Its plain name, as a page says it. */
  readonly name: string;
  /**
   * The kinds of work the gate applies to: it is never asked of any other. Declared, so that
   * what a gate is for is read here and not worked out from what its `broken` happens to pass.
   */
  readonly appliesTo: readonly GatedKind[];
  /** Whether this gate is there at all for that stage, by the config alone: nothing is read. */
  guards(config: Deps['config'], stage: Stage): boolean;
}

/** A gate for work read as a slice: a slice, and a spike or enabling work where it says so. */
export interface SliceGate extends GateBase {
  readonly appliesTo: ReadonlyArray<Exclude<GatedKind, 'incident' | 'task'>>;
  /** Why the slice breaks the gate, in a sentence made from what was read. Null when it does not. */
  broken(deps: GateDeps, at: GateCase, reading: GateReading): Promise<string | null>;
}

/** A gate for incidents, and nothing else. */
export interface IncidentGate extends GateBase {
  readonly appliesTo: readonly ['incident'];
  /** Why the incident breaks the gate. Null when it does not. */
  brokenIncident(deps: GateDeps, at: IncidentCase): Promise<string | null>;
}

/** One hand-off to an agent: a slice, or one task of it (read as the slice it is of). */
export interface HandoffCase {
  slice: Slice;
  task: Task | null;
}

/**
 * A gate for handing work to an agent, and nothing else: an act that is not a move, so it guards
 * no stage and no move or walk of a column ever asks it. It applies to a slice and to a task.
 */
export interface HandoffGate extends GateBase {
  readonly appliesTo: readonly ['slice', 'task'];
  /** Why the work handed off is not ready. Null when it is, or when no ready conditions are asked of it. */
  brokenHandoff(deps: GateDeps, at: HandoffCase): Promise<string | null>;
}

export type Gate = SliceGate | IncidentGate | HandoffGate;
const isIncidentGate = (gate: Gate): gate is IncidentGate =>
  (gate.appliesTo as readonly GatedKind[]).includes('incident');
const isHandoffGate = (gate: Gate): gate is HandoffGate =>
  (gate.appliesTo as readonly GatedKind[]).includes('task');
const isSliceGate = (gate: Gate): gate is SliceGate => !isIncidentGate(gate) && !isHandoffGate(gate);

/**
 * Why a slice's ready conditions are not met, from its specification and shape as kept, in one
 * sentence. Null when they are. The one reading both the move into Planning and a hand-off go by.
 */
async function readyReason(deps: GateDeps, slice: Slice): Promise<string | null> {
  const kept = await readSpecification(deps.tracker, slice.key);
  if (kept.state === 'none') {
    return 'This slice has no specification, so none of its ready conditions is met.';
  }
  if (kept.state !== 'kept') {
    return 'The specification on this slice could not be read, so its ready conditions are not known to be met.';
  }
  const why = notReadyWords(readyConditions(kept.spec, await shapeForReady(deps, slice.key)));
  return why === null ? null : `${why}.`;
}

const readyConditionsGate: SliceGate = {
  id: 'ready-conditions',
  name: 'Ready conditions',
  appliesTo: ['slice'],
  // The move into Planning, where the ready conditions are met. A move into the name it had, Ready,
  // is the same thing, and asks the same.
  guards: (config, stage) => config.modules.specify === true && (stage === 'planning' || stage === 'ready'),
  broken: async (deps, at) => {
    // A spike or enabling work is not held to the ready conditions: a spike has no examples.
    if (workKind(at.slice) !== 'slice') return null;
    return readyReason(deps, at.slice);
  },
};

/**
 * What kind of work is let into Ready without the ready conditions being asked: a spike or
 * enabling work, where a gate asks the ready conditions at all. Null for a slice, for any other
 * stage, and where nothing asks them (then there is nothing to be exempt from).
 */
export function readyExemption(
  config: Deps['config'],
  work: Pick<Slice, 'kind'>,
  stage: Stage,
): 'spike' | 'enabling' | null {
  if (!readyConditionsGate.guards(config, stage)) return null;
  const kind = workKind(work);
  return kind === 'slice' ? null : kind;
}

/** Into a column at or over its limit: the limit in force, set or suggested, counted as the board counts it. */
const columnLimitGate: SliceGate = {
  id: 'column-limit',
  name: 'Column limit',
  appliesTo: ['slice', 'spike', 'enabling'],
  guards: (config, stage) =>
    ((config.board.limits as Partial<Record<Stage, number | null>>)[limitColumn(stage)] ?? null) !== null,
  // The limit on Claimed that this gate once read is now the slice limit, asked at the claim by
  // `two-active-slices`: this gate asks of a column's limit alone.
  broken: (deps, at, reading) => columnBroken(deps, at, reading),
};

/** The column's own limit, set or suggested, where one is set for the stage in the file. */
async function columnBroken(deps: GateDeps, at: GateCase, reading: GateReading): Promise<string | null> {
  {
    // Only where the file gives the stage a limit: the claimed limits alone ask nothing of the column.
    // Planning is the column that Ready was: the limit set for Ready is its limit.
    const columnStage = limitColumn(at.stage);
    if (((deps.config.board.limits as Partial<Record<Stage, number | null>>)[columnStage] ?? null) === null) {
      return null;
    }
    const board = await reading.board(at.team);
    const column = board.columns.find((held) => held.stage === columnStage);
    if (!column || column.limit === null) return null;
    const noun = `${board.countBy === 'task' ? 'tasks' : 'slices'}${column.defects > 0 ? ' and defects' : ''}`;
    const which = column.limitSuggested === true ? 'the suggested limit' : 'the limit the team set';
    const name = stageSaid(at.stage);
    const held = `${column.count} of ${column.limit} ${noun}`;
    const urgent = urgentExceptionWords(column.defectsUrgent ?? 0);
    if (at.sitting) return column.count > column.limit ? `${name} holds ${held}: over ${which}.` : null;
    if (column.count >= column.limit) return `${name} already holds ${held}. That is ${which}. ${urgent}`;
    // Under its limit, but the move itself brings more than fit: counted as the limit counts.
    const brings = bringing(board, at);
    return column.count + brings > column.limit
      ? `${name} holds ${held}, and this move brings ${brings} more. That is ${which}. ${urgent}`
      : null;
  }
}

/**
 * The stages that make up the Committed column of the upstream board: Committed alone. A slice a
 * team has claimed (specifying onward) has left it; what was once Ready is Planning, and claimed.
 */
const isInCommittedColumn = (stage: Stage): boolean => stage === 'committed';

/**
 * One in, one out on Committed (the book's second control): nothing is added to what has been
 * promised without something taken out, or a date or cost moving. A slice moved into Committed
 * through Rangefinder while Committed already holds other slices is asked what it displaces, or
 * which date or cost moves. Committed is one list across teams, so every team's slices count.
 * A slice found sitting there is not asked: the gate is of the move. Like every gate it asks for a
 * comment and never prevents the move.
 */
const committedOneInOneOutGate: SliceGate = {
  id: 'committed-one-in-one-out',
  name: 'One in, one out on Committed',
  appliesTo: ['slice'],
  guards: (_config, stage) => isInCommittedColumn(stage),
  broken: async (_deps, at, reading) => {
    if (at.sitting || workKind(at.slice) !== 'slice') return null;
    // Already in the column: this move adds nothing to what has been promised.
    if (isInCommittedColumn(at.slice.stage)) return null;
    const held = (await reading.slices(null)).filter(
      (slice) =>
        isInCommittedColumn(slice.stage) && workKind(slice) === 'slice' && slice.key !== at.slice.key,
    ).length;
    if (held === 0) return null;
    return `Committed already holds ${held} ${held === 1 ? 'slice' : 'slices'}. Nothing is added to what is promised without something taken out, or a date or cost moving.`;
  },
};

/**
 * How many of what the limit counts a move of this slice brings to the column: one where slices
 * are counted; where tasks are, the stories of a slice shown from several that are not there yet
 * (they are its tasks), and nothing for a slice of one story, which is no task.
 */
function bringing(board: BoardColumnsResponse, at: GateCase): number {
  if (board.countBy === 'slice') return 1;
  const card = board.cards.find((held) => held.key === at.slice.key);
  const stories = card?.stories ?? at.slice.grouped?.from ?? [];
  if (stories.length <= 1) return 0;
  const there = new Set(
    (card?.tasks ?? [])
      .filter((task) => limitColumn(task.stage) === limitColumn(at.stage))
      .map((task) => task.key),
  );
  return stories.filter((key) => !there.has(key)).length;
}

const NO_EXPECTATION =
  'Nobody has written down what this slice is expected to show once it is on, or when it will be looked at.';

/**
 * On for users without an expectation: to Released, or a step of the flag onto a rung users see,
 * while the slice has no expectation written down. Only where the release module is on.
 */
const expectationGate: SliceGate = {
  id: 'expectation-before-on',
  name: 'On for users without an expectation',
  appliesTo: ['slice', 'spike', 'enabling'],
  guards: (config, stage) => config.modules.release === true && stage === 'released',
  broken: async (deps, at) => {
    const kept = await readExpectationNote(deps, at.slice.key);
    if (kept.note) return null;
    return kept.problem !== null
      ? 'The note holding what this slice is expected to show could not be read, so it is not known to have an expectation.'
      : NO_EXPECTATION;
  },
};

/**
 * To Closed without a Learn decision. The decision is what closes the card: a slice moved to
 * Closed with none recorded is asked why. Only where the release module is on. Rangefinder never
 * closes a card by itself.
 */
const learnDecisionGate: SliceGate = {
  id: 'learn-decision',
  name: 'Closed without a Learn decision',
  appliesTo: ['slice', 'spike', 'enabling'],
  guards: (config, stage) => config.modules.release === true && stage === 'closed',
  broken: async (deps, at) => {
    const kept = await readDecisionNote(deps, at.slice.key);
    if (kept.note) return null;
    return kept.problem !== null
      ? 'The note holding the Learn decision of this slice could not be read, so it is not known to have one.'
      : 'No Learn decision is recorded on this slice: nobody has looked at what it showed and decided to continue, change or stop.';
  },
};

/**
 * The stages the claim questions are asked at: Shaping, where a claim lands, Specifying, where a
 * tracker that has no Shaping status takes it, and In build, where one that has neither takes it
 * straight. Whether a move is a claim at all is
 * the slice's own: one that has already started is moving on, and the slice limit is not asked of it.
 */
export const isClaimStage = (stage: Stage): boolean =>
  stage === 'shaping' || stage === 'specifying' || stage === 'in-build';

/** A team is the same team whatever the case it is written in: the tracker's option and the setting need not agree on it. */
const sameTeam =
  (team: string | null) =>
  (name: string | null | undefined): boolean =>
    (name ?? null) === null || team === null
      ? (name ?? null) === team
      : name?.trim().toLowerCase() === team.trim().toLowerCase();

/**
 * The slice limit, asked at the claim: a slice that has not started is claimed (moved into Shaping,
 * or past it) by a team whose build slots are already as full as its slice limit: as many slices from
 * Planning to In testing. The book's number is two, a suggestion until a team sets its own (`board.sliceLimit`,
 * or `board.claimedLimit` for one team, or the retired `board.activeSlicesLimit`). Counted as the Team
 * board counts them: never a spike or enabling work, and never the slice that is moving. A slice at
 * Proved has given its slot back. The slices a team is preparing in Shaping and Specifying are held
 * by the shaping limit instead.
 *
 * It asks at the claim and says an exception is for a person to explain. A slice found sitting in
 * a column is not asked: which of a team's slices came in last is not what it knows, and a team
 * over its number is pointed out by the advice on the Team board and in the walk.
 */
const activeSlicesGate: SliceGate = {
  id: 'two-active-slices',
  name: 'More slices than the slice limit',
  appliesTo: ['slice'],
  guards: (config, stage) => isClaimStage(stage) && sliceLimitsExist(config),
  broken: async (deps, at, reading) => {
    if (at.sitting || workKind(at.slice) !== 'slice' || !isNotStarted(at.slice.stage)) return null;
    // The claiming team's own: the team the move is made for, else the one the slice names.
    const team = at.team ?? at.slice.owningTeam ?? null;
    const { limit, suggested } = resolveSliceLimit(team, deps.config.board);
    if (limit === null) return null;
    const same = sameTeam(team);
    // Every team's slices are read, and the team's picked out here: the board's own
    // team view matches the name as written, and the gate must not.
    const active = (await reading.slices(null)).filter(
      (slice) =>
        same(slice.owningTeam) &&
        isActiveSlice(slice) &&
        usesSliceSlot(slice.stage) &&
        slice.key !== at.slice.key,
    ).length;
    if (active < limit) return null;
    const who = team === null ? 'Slices with no team already have' : `The team ${team} already has`;
    const held = `${active} ${active === 1 ? 'slice' : 'slices'} from Planning to In testing`;
    return `${who} ${held}. ${suggested ? 'The suggested' : 'The team’s'} slice limit is ${limit}: this would be one more.`;
  },
};

/** Whether any slice limit is in force by the settings alone: the suggestion is, unless every one is lifted. */
function sliceLimitsExist(config: Deps['config']): boolean {
  const { sliceLimit, claimedLimit } = config.board;
  if (Object.keys(claimedLimit).length > 0) return true;
  if (typeof sliceLimit === 'object' && sliceLimit !== null) return true;
  return resolveSliceLimit(null, config.board).limit !== null;
}

/**
 * Too big to start: a slice marked too big on its slice card, moving into In build. The book: a
 * slice that is too big is sliced again. It asks for a comment and never prevents the move.
 */
const tooBigGate: SliceGate = {
  id: 'too-big',
  name: 'Too big to start',
  appliesTo: ['slice'],
  guards: (_config, stage) => isClaimStage(stage),
  broken: async (deps, at) => {
    if (workKind(at.slice) !== 'slice') return null;
    const kept = await readSliceCardNote(deps, at.slice.key);
    // A card that is there and cannot be read (damaged, or written by a newer version) is like a
    // reading that failed: what it says of the slice's size is not known, so the gate asks, and
    // says so. A slice with no card at all is not asked.
    if (kept.note === null) {
      return kept.problem !== null
        ? `${tooBigGate.name} could not be checked: the slice card on ${at.slice.key} cannot be read.`
        : null;
    }
    return kept.note.size === 'too-big'
      ? 'This slice is marked too big on its slice card. A slice that is too big is sliced again before it is started.'
      : null;
  },
};
/** What the gate says of a slice whose specification holds no health signal. */
export const NO_HEALTH_SIGNAL =
  'No health signal is written on this slice: nobody has said what healthy looks like once it is released, or where to look.';

/**
 * Why a slice has no health signal that can be counted on, from its specification as kept. Null
 * when it has one. A specification that cannot be read is not known to have any, and says so.
 */
export function healthSignalsMissing(kept: Awaited<ReturnType<typeof readSpecification>>): string | null {
  // A note is there that does not read as a specification (typed over): not known, never "none".
  if (kept.state === 'none' && (kept.damaged?.length ?? 0) === 0) {
    return 'This slice has no specification, so no health signal is written: nobody has said what healthy looks like once it is released, or where to look.';
  }
  if (kept.state !== 'kept') {
    return 'The specification on this slice could not be read, so it is not known to have a health signal.';
  }
  return specHealthSignals(kept.spec).length > 0 ? null : NO_HEALTH_SIGNAL;
}

/**
 * Released without health signals (the book's chapter 13): a slice is not finished when it is
 * released, so before it is, somebody says what healthy looks like and where to look. Asked on
 * the move to Released, and of a release owner's decision to release. Only where the Specify
 * module is on: the signals are a part of the specification. A spike or enabling work is not asked.
 */
const healthSignalsGate: SliceGate = {
  id: 'health-signals-before-release',
  name: 'Released without health signals',
  appliesTo: ['slice'],
  guards: (config, stage) => config.modules.specify === true && stage === 'released',
  broken: async (deps, at) => {
    if (workKind(at.slice) !== 'slice') return null;
    // Without the decision log: the signals are in the specification's own note.
    return healthSignalsMissing(await readSpecification(deps.tracker, at.slice.key, { history: false }));
  },
};
export const HEALTH_SIGNALS_GATE = { id: healthSignalsGate.id, name: healthSignalsGate.name };

/**
 * What kind of work goes to Released without the health signals being asked: a spike or enabling
 * work, where the gate is there at all. Null for a slice, for any other stage, and with Specify off.
 */
export function healthExemption(
  config: Deps['config'],
  work: Pick<Slice, 'kind'>,
  stage: Stage,
): 'spike' | 'enabling' | null {
  if (!healthSignalsGate.guards(config, stage)) return null;
  const kind = workKind(work);
  return kind === 'slice' ? null : kind;
}

/** What the incident gate says of an incident with nothing recorded. */
export const NOTHING_LEFT_BEHIND =
  'Nothing is recorded of what this incident left behind: no test, alert, changed instruction, toil item or slice, and no reason why nothing.';

/** Whether the config has incidents at all: the sample data always, Jira where the file says how to recognise one. */
const recognisesIncidents = (config: Deps['config']): boolean =>
  config.tracker.kind === 'memory' ||
  (config.tracker.kind === 'jira' && config.tracker.incidents !== undefined);

/**
 * An incident leaves something (the book's chapter 13): a test, an alert, a changed instruction,
 * a toil item or a slice, or "nothing, because ...". Asked when an incident is moved to its done
 * stage (Released or Closed) through Rangefinder with nothing recorded. For incidents only, and
 * only where Operate is on and the tracker recognises incidents. A note that cannot be read
 * makes it ask. Like every gate it asks for a comment and never prevents.
 */
const incidentLeavesSomethingGate: IncidentGate = {
  id: 'incident-leaves-something',
  name: 'Incident closed with nothing left behind',
  appliesTo: ['incident'],
  guards: (config, stage) =>
    config.modules.operate === true && recognisesIncidents(config) && isReleased(stage),
  brokenIncident: async (deps, at) => {
    const kept = await readLeftBehind(deps, at.incident.key);
    if (kept.state === 'unreadable') {
      return 'The note of what this incident left behind cannot be read, so it is not known to have left anything.';
    }
    return leftSomething(kept) ? null : NOTHING_LEFT_BEHIND;
  },
};
export const INCIDENT_GATE = { id: incidentLeavesSomethingGate.id, name: incidentLeavesSomethingGate.name };

/**
 * Handing work to an agent that is not ready (the ready conditions are not met): asked of a slice
 * and of a task, which is held to its slice's conditions. Only where the Specify module is on, as
 * the ready conditions are; a spike or enabling work is not held to them. A note that cannot be
 * read makes it ask. Like every gate it asks for a comment and never prevents. It guards no stage:
 * a hand-off is not a move.
 */
const handoffUnreadyGate: HandoffGate = {
  id: 'handoff-unready',
  name: 'Hand-off before ready',
  appliesTo: ['slice', 'task'],
  guards: () => false,
  brokenHandoff: async (deps, at) => {
    if (workKind(at.slice) !== 'slice') return null;
    const why = await readyReason(deps, at.slice);
    if (why === null) return null;
    return at.task === null ? why : `This task's slice is not ready. ${why}`;
  },
};
export const HANDOFF_GATE = { id: handoffUnreadyGate.id, name: handoffUnreadyGate.name };

/**
 * The gate a hand-off to an agent is held to, with its reason when the work breaks it. Null when
 * it does not, and where the Specify module is off (the gate then does not exist). A reading that
 * fails asks for the comment all the same, as it does for a move.
 */
export async function brokenHandoffGate(deps: GateDeps, at: HandoffCase): Promise<BrokenGate | null> {
  if (deps.config.modules.specify !== true) return null;
  let reason: string | null;
  try {
    reason = await handoffUnreadyGate.brokenHandoff(deps, at);
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    reason = `${handoffUnreadyGate.name} could not be checked just now: the tracker could not be read.`;
  }
  return reason === null
    ? null
    : { id: handoffUnreadyGate.id, name: handoffUnreadyGate.name, reason: reason.slice(0, MAX_GATE_REASON) };
}

/** Every gate there is, in the order they are named. The registry is made for more. */
export const GATES: readonly Gate[] = [
  readyConditionsGate,
  columnLimitGate,
  // Into Committed.
  committedOneInOneOutGate,
  // Into In build.
  activeSlicesGate,
  tooBigGate,
  // To Released, and on from there.
  healthSignalsGate,
  expectationGate,
  learnDecisionGate,
  // An incident to its done stage: no slice is ever asked it.
  incidentLeavesSomethingGate,
  // Handing work to an agent: not a move, so no stage guards it.
  handoffUnreadyGate,
];
/** The gates for work read as a slice: the seven. Everything that looks at slices goes by these. */
const SLICE_GATES: readonly SliceGate[] = GATES.filter(isSliceGate);

/** The gates that come with the release module: with it off they do not exist, and nothing names them. */
const OF_RELEASE: ReadonlySet<string> = new Set([expectationGate.id, learnDecisionGate.id]);

/** The gates there are here at all, by the config: what a report names, so that a gate with no comment can be said to have none. */
export const gatesThere = (config: Deps['config']): Array<SliceGate | HandoffGate> => [
  ...gatesOfSlices(config),
  // Where hand-off is switched on and the ready conditions are asked at all.
  ...(config.handoff?.enabled === true && config.modules.specify === true ? [handoffUnreadyGate] : []),
];

const gatesOfSlices = (config: Deps['config']): SliceGate[] =>
  SLICE_GATES.filter(
    (gate) =>
      (!OF_RELEASE.has(gate.id) || config.modules.release === true) &&
      // With every slice limit lifted the advice and the gate are both off: it is not there.
      (gate.id !== activeSlicesGate.id || sliceLimitsExist(config)) &&
      // Health signals are a part of the specification: with Specify off the gate does not exist.
      (gate.id !== healthSignalsGate.id || config.modules.specify === true),
  );

/**
 * The gate a step of the flag onto a rung users see is held to, with its reason when the slice
 * breaks it. Null when it does not, and where the release module is off. A reading that fails
 * asks for the comment all the same, as it does for a move.
 */
export async function expectationGateBroken(deps: GateDeps, slice: Slice): Promise<BrokenGate | null> {
  if (deps.config.modules.release !== true) return null;
  let reason: string | null;
  try {
    reason = await expectationGate.broken(
      deps,
      { slice, stage: 'released', team: slice.owningTeam ?? null, sitting: false },
      gateReading(deps),
    );
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    reason = `${expectationGate.name} could not be checked just now: the tracker could not be read.`;
  }
  return reason === null ? null : { id: expectationGate.id, name: expectationGate.name, reason };
}

/**
 * The gates that are there for a stage for work read as a slice, by the config alone. With
 * none, nothing need be read. Never a gate for incidents: see `incidentGatesGuarding`.
 */
export const gatesGuarding = (config: Deps['config'], stage: Stage): SliceGate[] =>
  SLICE_GATES.filter((gate) => gate.guards(config, stage));

/** The gates that are there for a stage for an incident, by the config alone. */
export const incidentGatesGuarding = (config: Deps['config'], stage: Stage): IncidentGate[] =>
  GATES.filter(isIncidentGate).filter((gate) => gate.guards(config, stage));

/**
 * The gates an incident breaks on its way to a stage, each with its reason. A reading that
 * fails asks for the comment all the same, and says it could not be checked.
 */
export async function brokenIncidentGates(deps: GateDeps, at: IncidentCase): Promise<BrokenGate[]> {
  const broken: BrokenGate[] = [];
  for (const gate of incidentGatesGuarding(deps.config, at.stage)) {
    let reason: string | null;
    try {
      reason = await gate.brokenIncident(deps, at);
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      reason = `${gate.name} could not be checked just now: the tracker could not be read.`;
    }
    if (reason !== null) {
      broken.push({ id: gate.id, name: gate.name, reason: reason.slice(0, MAX_GATE_REASON) });
    }
  }
  return broken.slice(0, MAX_BROKEN_GATES);
}

/** A reading for one request: each team's board is read once, however many gates and slices ask. */
export function gateReading(deps: GateDeps): GateReading {
  const boards = new Map<string | null, Promise<{ board: BoardColumnsResponse; slices: readonly Slice[] }>>();
  const read = (team: string | null) => {
    let held = boards.get(team);
    if (!held) {
      held = (async () => {
        let slices: readonly Slice[] = [];
        const board = await buildBoardColumns(deps, team, {
          onSlices: (made) => {
            slices = made;
          },
        });
        return { board, slices };
      })();
      boards.set(team, held);
    }
    return held;
  };
  return {
    board: async (team) => (await read(team)).board,
    slices: async (team) => (await read(team)).slices,
  };
}

/**
 * The gates this slice breaks at this stage, each with its reason. A gate whose reading fails is
 * said to be one that could not be checked, and asks for the comment all the same: it never
 * stops the move, and it never lets one pass unremarked.
 */
export async function brokenGates(
  deps: GateDeps,
  at: GateCase,
  reading: GateReading = gateReading(deps),
): Promise<BrokenGate[]> {
  const broken: BrokenGate[] = [];
  const kind = workKind(at.slice);
  for (const gate of gatesGuarding(deps.config, at.stage)) {
    // Only the gates that apply to this kind of work are asked at all.
    if (!gate.appliesTo.includes(kind)) continue;
    let reason: string | null;
    try {
      reason = await gate.broken(deps, at, reading);
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      reason = `${gate.name} could not be checked just now: the tracker could not be read.`;
    }
    if (reason !== null) {
      broken.push({ id: gate.id, name: gate.name, reason: reason.slice(0, MAX_GATE_REASON) });
    }
  }
  return broken.slice(0, MAX_BROKEN_GATES);
}

/** How many slices one walk looks at for gates, nearest to Ready first. */
export const MAX_SITTING_LOOKED = 30;
const MAX_SITTING_LISTED = 10;
const AT_ONCE = 4;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How far back the walk asks the tracker when a slice entered where it stands. */
const ENTRY_WEEKS = 12;

/** The gates that are broken by the column, not by the slice: the walk names who came in last. */
const OF_THE_COLUMN: ReadonlySet<string> = new Set([columnLimitGate.id]);

/**
 * When each ticket last entered the stage it stands at, by the tracker's own history. Null
 * where the tracker keeps none, or it could not be read: nothing is then known of any entry.
 */
async function entries(deps: GateDeps, team: string | null): Promise<Map<string, number> | null> {
  if (!deps.tracker.stageHistory) return null;
  try {
    const since = new Date(deps.clock.now().getTime() - ENTRY_WEEKS * 7 * DAY_MS);
    const read = await deps.tracker.stageHistory(team === null ? {} : { owningTeam: team }, { since });
    const entered = new Map<string, number>();
    for (const item of read.items) {
      const last = item.transitions.at(-1);
      const at = last ? Date.parse(last.at) : Number.NaN;
      // Only a move into the stage is an entry: where a ticket was first seen says nothing of when it came.
      if (last && item.transitions.length > 1 && Number.isFinite(at))
        entered.set(`${item.key}\u0001${last.stage}`, at);
    }
    return entered;
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return null;
  }
}

/**
 * For the walk of the board: the slices sitting past a gate with no comment recorded for it. A
 * move made in Jira itself is not seen when it is made; this is where it is pointed out. A
 * tracker that fails part way costs the rest of this reading, never the board.
 *
 * A comment answers only when it is for the same gate and the same stage, and was made at or
 * after the slice last entered that stage. Both times are the tracker's own (the comment's, and
 * the history's), so no allowance is made for two clocks. Where there is no history for the
 * slice, the gate and the stage are all that can be matched.
 *
 * A column over its limit names the slices that came into it when it was already full: of
 * everything in the column in the order it arrived, those past the limit. Where limits count
 * tasks, whose arrival no history has, it is the slices that came in last, as many as the column
 * is over by. Without a history nobody is named: the column is said to be over, and that which
 * slice went past the gate is not known.
 */
export async function gatesSitting(
  deps: GateDeps,
  slices: readonly Slice[],
  team: string | null,
): Promise<BoardGates> {
  const candidates = slices
    .filter((slice) => gatesGuarding(deps.config, slice.stage).length > 0)
    .sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage));
  const looked = candidates.slice(0, MAX_SITTING_LOOKED);
  const reading = gateReading(deps);
  const sitting: SittingGate[] = [];
  const unknown: BoardGates['unknown'] = [];
  let read = 0;
  try {
    // What each slice looked at breaks, by its own stage.
    const found: Array<{ slice: Slice; broken: BrokenGate[] }> = [];
    for (let i = 0; i < looked.length; i += AT_ONCE) {
      const batch = looked.slice(i, i + AT_ONCE);
      const broken = await Promise.all(
        batch.map((slice) => brokenGates(deps, { slice, stage: slice.stage, team, sitting: true }, reading)),
      );
      batch.forEach((slice, at) => {
        found.push({ slice, broken: broken[at] ?? [] });
      });
      read += batch.length;
    }
    const any = found.some((one) => one.broken.length > 0);
    // The history is asked for only when something is broken: it is what says who came when.
    const entered = any ? await entries(deps, team) : null;
    const enteredAt = (key: string, stage: Stage): number | null =>
      entered?.get(`${key}\u0001${stage}`) ?? null;

    const pending: Array<{ slice: Slice; gate: BrokenGate }> = [];
    // A gate of the column: who is named goes by the order of arrival.
    const named = new Set<string>();
    const stages = [...new Set(found.map((one) => one.slice.stage))];
    for (const stage of stages) {
      const here = found.filter((one) => one.slice.stage === stage);
      for (const gate of here.flatMap((one) => one.broken).filter((held) => OF_THE_COLUMN.has(held.id))) {
        if (named.has(`${gate.id}\u0001${stage}`)) continue;
        named.add(`${gate.id}\u0001${stage}`);
        if (entered === null) {
          unknown.push({
            stage,
            gate: {
              ...gate,
              reason:
                `${gate.reason} Which slice went past the gate is not known: this tracker keeps no record of when a slice entered a stage.`.slice(
                  0,
                  MAX_GATE_REASON,
                ),
            },
          });
          continue;
        }
        const board = await reading.board(team);
        // Planning is the column that Ready was: its column is found by the stage the limit is kept under.
        const column = board.columns.find((held) => held.stage === limitColumn(stage));
        if (!column || column.limit === null) continue;
        const arrival = (key: string): number => enteredAt(key, stage) ?? 0;
        const latestFirst = [...here].sort((a, b) => arrival(b.slice.key) - arrival(a.slice.key));
        let past: Slice[];
        if (board.countBy === 'slice') {
          // Everything the column counts, oldest first: those past the limit came into a full column.
          const defects = board.defects
            .filter((defect) => limitColumn(defect.stage) === limitColumn(stage))
            .map((defect) => defect.key);
          const order = [...here.map((one) => one.slice.key), ...defects].sort(
            (a, b) => arrival(a) - arrival(b),
          );
          const late = new Set(order.slice(column.limit));
          past = latestFirst.map((one) => one.slice).filter((slice) => late.has(slice.key));
        } else {
          past = latestFirst.map((one) => one.slice).slice(0, Math.max(0, column.count - column.limit));
        }
        for (const slice of past) {
          const mine = here
            .find((one) => one.slice.key === slice.key)
            ?.broken.find((held) => held.id === gate.id);
          if (mine) pending.push({ slice, gate: mine });
        }
      }
    }
    // A gate of the slice itself: every slice that breaks it.
    for (const one of found) {
      for (const gate of one.broken)
        if (!OF_THE_COLUMN.has(gate.id)) pending.push({ slice: one.slice, gate });
    }
    // Then the gate log of each slice still in question, read once: a comment for that gate and
    // that stage, recorded at or after the slice came in, answers it.
    const logs = new Map<
      string,
      Promise<Array<{ gate: string; stage: Stage | null; at: number; flagStep: boolean }>>
    >();
    const said = (entries: readonly GateEntry[]) =>
      entries.flatMap((entry) => {
        const read = readGateComment(entry.what);
        return read && !read.followUp
          ? [
              {
                gate: read.gate,
                stage: read.stage,
                at: Date.parse(entry.at),
                // Given with a flag step or with a release decision: said for the gate, at no stage.
                flagStep: isFlagStepComment(entry.what) || isReleaseDecisionComment(entry.what),
              },
            ]
          : [];
      });
    const logOf = (key: string) => {
      let held = logs.get(key);
      if (!held) {
        held = (async () => {
          const own = said(await readGateComments(deps, key));
          // A comment given when a flag step was recorded may be a line of the log Rangefinder
          // keeps (the person had no connection of their own): it answers the same.
          const kept =
            deps.config.modules.release === true
              ? said(await readGateLog(deps, key)).filter((one) => one.flagStep)
              : [];
          return [...own, ...kept];
        })();
        logs.set(key, held);
      }
      return held;
    };
    for (let i = 0; i < pending.length; i += AT_ONCE) {
      const batch = pending.slice(i, i + AT_ONCE);
      const answered = await Promise.all(
        batch.map(async ({ slice, gate }) => {
          const came = enteredAt(slice.key, slice.stage);
          return (await logOf(slice.key)).some(
            (one) =>
              one.gate === gate.id &&
              // Given at the flag step: the person has said why for this gate, from the time of
              // the step on, wherever the slice stands since. Given at a move: for that stage
              // and that visit only.
              (one.flagStep ||
                (one.stage === slice.stage &&
                  (came === null || (Number.isFinite(one.at) && one.at >= came)))),
          );
        }),
      );
      batch.forEach(({ slice, gate }, at) => {
        if (!answered[at]) {
          sitting.push({ key: slice.key, title: slice.title.slice(0, 500), stage: slice.stage, gate });
        }
      });
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
  }
  return {
    sitting: sitting.slice(0, MAX_SITTING_LISTED),
    unknown: unknown.slice(0, 10),
    more: Math.max(0, sitting.length - MAX_SITTING_LISTED),
    notLookedAt: candidates.length - read,
    // Counted from the list the walk already has: nothing more is read for it.
    exempt: slices.filter((slice) => readyExemption(deps.config, slice, slice.stage) !== null).length,
  };
}

/** How many slices' gate logs are read for one count of gate comments, the most lately changed first. */
export const MAX_GATE_LOGS_READ = 60;

/**
 * Gate comments by week and by gate, for one team or for all: counted from the gate logs of the
 * team's slices, in flight and released within the weeks read. It is a measure of the team's
 * system: who wrote a comment is read with each line and is in nothing this gives back.
 */
export async function gateComments(
  deps: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
  options: { movesOn: boolean },
): Promise<GateCommentsResponse> {
  const now = deps.clock.now();
  const weeks = deps.config.reporting?.weeks ?? 12;
  // The whole weeks read, and the week under way after them.
  const since = new Date(now.getTime() - weeks * 7 * DAY_MS);
  const notes: string[] = [];
  if (!options.movesOn) {
    notes.push(
      deps.config.modules.release === true
        ? 'Moving work from the boards is not switched on here, so no move makes a gate comment. The comments counted are those made when a flag step was recorded.'
        : 'Moving work from the boards is not switched on here, so no gate comment is made.',
    );
  }
  const of = team === null ? {} : { owningTeam: team };
  const [flight, released] = await Promise.all([
    deps.tracker.listSlices(of),
    deps.tracker.listSlices({ ...of, released: { withinDays: weeks * 7 } }),
  ]);
  const byKey = new Map([...flight.slices, ...released.slices].map((slice) => [slice.key, slice]));
  const slices = [...byKey.values()].sort((a, b) => ((a.updatedAt ?? '') < (b.updatedAt ?? '') ? 1 : -1));
  const looked = slices.slice(0, MAX_GATE_LOGS_READ);
  if (slices.length > looked.length) {
    notes.push(
      `Only the ${looked.length} slices changed most lately had their gate logs read: ${slices.length - looked.length} were not, so the counts may be short.`,
    );
  }
  const entries: GateEntry[] = [];
  // Counted by the gates there are, once for each comment a person made: see `readGateComments`.
  const there = gatesThere(deps.config);
  const registered = new Set(there.map((gate) => gate.id));
  // A gate comment for a step of the flag made where the person has no connection of their own
  // is a line of the log Rangefinder keeps: counted too, and only with the release module on.
  const flagSteps = async (key: string): Promise<GateEntry[]> =>
    // Likewise a comment made when work was handed to an agent: no move, so it is a line of the log.
    deps.config.modules.release === true || deps.config.handoff?.enabled === true
      ? (await readGateLog(deps, key)).filter((entry) => {
          const said = readGateComment(entry.what);
          return said !== null && !said.followUp && said.stage === null && registered.has(said.gate);
        })
      : [];
  let read = 0;
  try {
    for (let i = 0; i < looked.length; i += AT_ONCE) {
      const batch = looked.slice(i, i + AT_ONCE);
      const logs = await Promise.all(
        batch.map(async (slice) => [
          ...(await readGateComments(deps, slice.key, { oncePerGate: registered })),
          ...(await flagSteps(slice.key)),
        ]),
      );
      read += batch.length;
      entries.push(...logs.flat());
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push(
      `The gate logs of ${looked.length - read} of ${looked.length} slices could not be read, so the counts may be short.`,
    );
  }
  notes.push(
    'Counted from the gate logs on the slices. A log keeps only so many lines, and a comment whose log line was not written is not counted. The last week is the one under way.',
  );
  return {
    team,
    generatedAt: now.toISOString(),
    gates: there.map((gate) => ({ id: gate.id, name: gate.name })),
    // Only when and what: the name on each entry is left behind here.
    weeks: gateCommentsByWeek(
      entries.map((entry) => ({ at: entry.at, what: entry.what })),
      { since, until: new Date(now.getTime() + 1) },
    ),
    slicesRead: read,
    notes,
  };
}
