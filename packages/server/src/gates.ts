import type { Deps } from '@rangefinder-dev/compose';
import {
  type BoardColumnsResponse,
  type BoardGates,
  type BrokenGate,
  type GateCommentsResponse,
  type GateEntry,
  gateCommentsByWeek,
  MAX_BROKEN_GATES,
  MAX_GATE_REASON,
  notReadyWords,
  readGateComment,
  readyConditions,
  type SittingGate,
  type Slice,
  type Stage,
  stageIndex,
  stageSaid,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { readSpecification } from '@rangefinder-dev/specify';
import { buildBoardColumns } from './board-views.js';
import { readGateLog } from './gate-log.js';

/**
 * Gates: the named rules looked at when a person asks to move a slice through Rangefinder.
 *
 * The owner's decision, which this file is built to: "Enforce via adding a comment but never
 * prevent anything actually happening." A move that breaks a gate needs the person's comment
 * saying why; with it the move goes ahead. So a gate can do two things only: say whether it
 * guards a stage here, and say why a slice breaks it. It has no way to refuse a move, and there
 * is no setting that gives it one.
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

export interface Gate {
  /** Stable: what a request answers by, and what the gate log and the report count by. */
  readonly id: string;
  /** Its plain name, as a page says it. */
  readonly name: string;
  /** Whether this gate is there at all for that stage, by the config alone: nothing is read. */
  guards(config: Deps['config'], stage: Stage): boolean;
  /** Why the slice breaks the gate, in a sentence made from what was read. Null when it does not. */
  broken(deps: GateDeps, at: GateCase, reading: GateReading): Promise<string | null>;
}

/** Into Ready without Specify's ready conditions. Only where the Specify module is on. */
const readyConditionsGate: Gate = {
  id: 'ready-conditions',
  name: 'Ready conditions',
  guards: (config, stage) => config.modules.specify === true && stage === 'ready',
  broken: async (deps, at) => {
    const kept = await readSpecification(deps.tracker, at.slice.key);
    if (kept.state === 'none') {
      return 'This slice has no specification, so none of its ready conditions is met.';
    }
    if (kept.state !== 'kept') {
      return 'The specification on this slice could not be read, so its ready conditions are not known to be met.';
    }
    const why = notReadyWords(readyConditions(kept.spec));
    return why === null ? null : `${why}.`;
  },
};

/** Into a column at or over its limit: the limit in force, set or suggested, counted as the board counts. */
const columnLimitGate: Gate = {
  id: 'column-limit',
  name: 'Column limit',
  guards: (config, stage) =>
    ((config.board.limits as Partial<Record<Stage, number | null>>)[stage] ?? null) !== null,
  broken: async (_deps, at, reading) => {
    const board = await reading.board(at.team);
    const column = board.columns.find((held) => held.stage === at.stage);
    if (!column || column.limit === null) return null;
    const noun = `${board.countBy === 'task' ? 'tasks' : 'slices'}${column.defects > 0 ? ' and defects' : ''}`;
    const which = column.limitSuggested === true ? 'the suggested limit' : 'the limit the team set';
    const name = stageSaid(at.stage);
    const held = `${column.count} of ${column.limit} ${noun}`;
    if (at.sitting) return column.count > column.limit ? `${name} holds ${held}: over ${which}.` : null;
    if (column.count >= column.limit) return `${name} already holds ${held}. That is ${which}.`;
    // Under its limit, but the move itself brings more than fit: counted as the limit counts.
    const brings = bringing(board, at);
    return column.count + brings > column.limit
      ? `${name} holds ${held}, and this move brings ${brings} more. That is ${which}.`
      : null;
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
    (card?.tasks ?? []).filter((task) => task.stage === at.stage).map((task) => task.key),
  );
  return stories.filter((key) => !there.has(key)).length;
}

/** Every gate there is, in the order they are named. The first two; the registry is made for more. */
export const GATES: readonly Gate[] = [readyConditionsGate, columnLimitGate];

/** The gates that are there for a stage, by the config alone. With none, nothing need be read. */
export const gatesGuarding = (config: Deps['config'], stage: Stage): Gate[] =>
  GATES.filter((gate) => gate.guards(config, stage));

/** A reading for one request: each team's board is read once, however many gates and slices ask. */
export function gateReading(deps: GateDeps): GateReading {
  const boards = new Map<string | null, Promise<BoardColumnsResponse>>();
  return {
    board: (team) => {
      let held = boards.get(team);
      if (!held) {
        held = buildBoardColumns(deps, team);
        boards.set(team, held);
      }
      return held;
    },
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
  for (const gate of gatesGuarding(deps.config, at.stage)) {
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

/**
 * For the walk of the board: the slices sitting at a stage a gate guards, breaking it, with no
 * comment for that gate in their gate log. A move made in Jira itself is not seen when it is
 * made; this is where it is pointed out. A tracker that fails part way costs the rest of this
 * reading, never the board.
 *
 * What it cannot tell: a comment recorded for an earlier visit to the same stage counts, and a
 * column over its limit names every slice in it that has no comment, not the one that came last.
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
  let read = 0;
  try {
    for (let i = 0; i < looked.length; i += AT_ONCE) {
      const batch = looked.slice(i, i + AT_ONCE);
      const found = await Promise.all(
        batch.map(async (slice) => {
          const broken = await brokenGates(deps, { slice, stage: slice.stage, team, sitting: true }, reading);
          if (broken.length === 0) return [];
          const answered = new Set(
            (await readGateLog(deps, slice.key)).flatMap((entry) => readGateComment(entry.what)?.gate ?? []),
          );
          return broken
            .filter((gate) => !answered.has(gate.id))
            .map(
              (gate): SittingGate => ({
                key: slice.key,
                title: slice.title.slice(0, 500),
                stage: slice.stage,
                gate,
              }),
            );
        }),
      );
      read += batch.length;
      sitting.push(...found.flat());
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
  }
  return {
    sitting: sitting.slice(0, MAX_SITTING_LISTED),
    more: Math.max(0, sitting.length - MAX_SITTING_LISTED),
    notLookedAt: candidates.length - read,
  };
}

/** How many slices' gate logs are read for one count of gate comments, the most lately changed first. */
export const MAX_GATE_LOGS_READ = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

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
    notes.push('Moving work from the boards is not switched on here, so no gate comment is made.');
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
  let read = 0;
  try {
    for (let i = 0; i < looked.length; i += AT_ONCE) {
      const batch = looked.slice(i, i + AT_ONCE);
      const logs = await Promise.all(batch.map((slice) => readGateLog(deps, slice.key)));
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
    gates: GATES.map((gate) => ({ id: gate.id, name: gate.name })),
    // Only when and what: the name on each entry is left behind here.
    weeks: gateCommentsByWeek(
      entries.map((entry) => ({ at: entry.at, what: entry.what })),
      { since, until: new Date(now.getTime() + 1) },
    ),
    slicesRead: read,
    notes,
  };
}
