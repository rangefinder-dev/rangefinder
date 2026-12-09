import { z } from 'zod';
import {
  FLOW_COLUMNS,
  type FlowColumn,
  historyEnteredAt,
  historySteps,
  MAX_HISTORY_ITEMS,
  MAX_HISTORY_TRANSITIONS,
  median,
  type StageHistory,
  weekStart,
} from './flow.js';
import { LinkUrlSchema } from './slice.js';
import { limitColumn, type Stage, stageIndex } from './stage.js';

/**
 * The fortnight view (the book's chapter 17: the retrospective and the demonstration): what was
 * proved in the last two whole weeks, the longest of it from planning to proved with the time it
 * spent in each stage, the stages where work waited longest, and what came back as rework.
 *
 * It is worked out from the history already read, so it costs the tracker nothing. It reads and
 * writes nothing else, keeps no note, and has no field for a person: the schemas are strict, so
 * none can be carried along. Nothing here is a target.
 */

export const FORTNIGHT_WEEKS = 2;
/** The longest slices listed, by time from planning to proved. */
export const LONGEST_SHOWN = 5;
/** The most proved slices and defects listed for the demonstration; the rest are counted. */
export const MAX_DEMO_LINES = 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const When = z.iso.datetime();
const FlowColumnSchema = z.enum(FLOW_COLUMNS);
const days1 = (ms: number): number => Math.round((ms / DAY_MS) * 10) / 10;
const noun = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const ProvedLineSchema = z.strictObject({
  key: z.string().min(1).max(100),
  kind: z.enum(['slice', 'defect']),
  /** As the tracker gave it: untrusted. Null where the tracker's lists no longer name the ticket. */
  title: z.string().max(300).nullable(),
  url: LinkUrlSchema.nullable(),
  /** When it entered proved. */
  at: When,
});
export type ProvedLine = z.infer<typeof ProvedLineSchema>;

export const LongestLineSchema = z.strictObject({
  key: z.string().min(1).max(100),
  title: z.string().max(300).nullable(),
  url: LinkUrlSchema.nullable(),
  /** Days from planning (or from in build, where the slice has no entry into planning) to proved. */
  days: z.number().min(0),
  /** True when the clock started at in build because the history shows no entry into planning. */
  fromBuild: z.boolean(),
  /** The days it stood in each stage between, in board order. */
  stages: z.array(z.strictObject({ stage: FlowColumnSchema, days: z.number().min(0) })).max(6),
});
export type LongestLine = z.infer<typeof LongestLineSchema>;

export const WaitedStageSchema = z.strictObject({
  stage: FlowColumnSchema,
  /** Stays in the stage that ended in the fortnight. */
  stays: z.number().int().min(1),
  totalDays: z.number().min(0),
  medianDays: z.number().min(0),
  longestDays: z.number().min(0),
});

export const FortnightSchema = z.strictObject({
  /** The two whole weeks: from `since` up to, and not including, `until`. */
  since: When,
  until: When,
  proved: z.strictObject({
    /** The demonstration list, oldest first. */
    lines: z.array(ProvedLineSchema).max(MAX_DEMO_LINES),
    /** Slices that entered proved in the fortnight, all of them: the list may be shorter. */
    slices: z.number().int().min(0),
    /** Defects that did. Null where the tracker reads no defects: not known, never nought. */
    defects: z.number().int().min(0).nullable(),
    /** Listed work not shown past the most the list holds. */
    notShown: z.number().int().min(0),
    /** Of those shown, how many the tracker's lists no longer name: shown by key alone. */
    untitled: z.number().int().min(0),
  }),
  longest: z.strictObject({
    lines: z.array(LongestLineSchema).max(LONGEST_SHOWN),
    /** Slices proved in the fortnight that have a clock: what the five are the longest of. */
    considered: z.number().int().min(0),
    notShown: z.number().int().min(0),
    /** Slices proved in the fortnight left out for want of a start (the tracker has no beginning, or none to start from). */
    leftOut: z.number().int().min(0),
  }),
  waited: z.strictObject({
    /** The most days first. Only stages with a stay that ended in the fortnight. */
    stages: z.array(WaitedStageSchema).max(FLOW_COLUMNS.length),
  }),
  rework: z.strictObject({
    /** Moves to an earlier stage, from in build or beyond. */
    moves: z.number().int().min(0),
    /** Slices that made at least one such move. */
    slices: z.number().int().min(0),
    /** Slices that went from released (or closed) back to an earlier stage. Also in the two above. */
    reopened: z.number().int().min(0),
    /** Defects created in the fortnight. Null where the tracker reads no defects. */
    defectsRaised: z.number().int().min(0).nullable(),
  }),
  /** What was read, what it leaves out, and what weakens a figure: said on the page and beside it. */
  notes: z.array(z.string().max(600)).max(12),
});
export type Fortnight = z.infer<typeof FortnightSchema>;

export interface FortnightInput {
  history: readonly StageHistory[];
  now: Date;
  /** The tickets the tracker's lists still name: a title only comes from here. */
  titles: ReadonlyMap<string, { title: string; url: string | null }>;
  /** Whether the tracker reads defects at all. */
  defectsRead: boolean;
  /** What the history was read from, so that the bound is said: whole weeks and tickets. */
  reading: { weeks: number; tickets: number };
  /**
   * A day a person set for the history to begin (`reporting.historyFrom`): nothing earlier is
   * counted, and a slice whose clock began before it has no clock here.
   */
  notBefore?: Date | undefined;
}

const bykey = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The column a stage is counted in, spelled as the flow measures spell it; null for one that is no column. */
function columnOf(stage: Stage): FlowColumn | null {
  const column = limitColumn(stage);
  return (FLOW_COLUMNS as readonly string[]).includes(column) ? (column as FlowColumn) : null;
}

/**
 * The fortnight: the two whole weeks before the week now under way. The same history always gives
 * the same view, in whatever order it arrives.
 */
export function fortnightView(input: FortnightInput): Fortnight {
  const until = weekStart(input.now.getTime());
  const since = until - FORTNIGHT_WEEKS * WEEK_MS;
  const floor = input.notBefore === undefined ? Number.NEGATIVE_INFINITY : input.notBefore.getTime();
  const inPeriod = (at: number | null): at is number =>
    at !== null && at >= since && at < until && at >= floor;
  const build = stageIndex('in-build');
  const released = stageIndex('released');

  const items = [...input.history]
    .filter((item) => item.kind === 'slice' || item.kind === 'defect')
    .sort((a, b) => bykey(a.key, b.key));

  // --- proved in the fortnight: the demonstration list ---
  const provedItems = items.flatMap((item) => {
    const at = historyEnteredAt(item, 'proved');
    return inPeriod(at) ? [{ item, at }] : [];
  });
  provedItems.sort((a, b) => a.at - b.at || bykey(a.item.key, b.item.key));
  const slicesProved = provedItems.filter((one) => one.item.kind === 'slice');
  const lines: ProvedLine[] = provedItems.slice(0, MAX_DEMO_LINES).map(({ item, at }) => {
    const known = input.titles.get(item.key);
    return {
      key: item.key,
      kind: item.kind as 'slice' | 'defect',
      title: known ? known.title.slice(0, 300) : null,
      url: known?.url ?? null,
      at: new Date(at).toISOString(),
    };
  });

  // --- the longest from planning to proved, with the time in each stage ---
  const clocks: Array<LongestLine> = [];
  let leftOut = 0;
  for (const { item, at: end } of slicesProved) {
    // The tracker no longer has where it began: any span would be too short.
    if (item.partial === true) {
      leftOut += 1;
      continue;
    }
    const steps = historySteps(item);
    const planning = steps.find((step) => step.stage === 'planning' || step.stage === 'ready');
    const fromBuild = planning === undefined;
    const started = planning ?? steps.find((step) => step.stage === 'in-build');
    if (started === undefined || started.at > end || started.at < floor) {
      leftOut += 1;
      continue;
    }
    const spent = new Map<FlowColumn, number>();
    steps.forEach((step, index) => {
      const next = steps[index + 1];
      const column = columnOf(step.stage);
      if (column === null) return;
      const from = Math.max(step.at, started.at);
      const to = Math.min(next?.at ?? end, end);
      if (to > from) spent.set(column, (spent.get(column) ?? 0) + (to - from));
    });
    const known = input.titles.get(item.key);
    clocks.push({
      key: item.key,
      title: known ? known.title.slice(0, 300) : null,
      url: known?.url ?? null,
      days: days1(end - started.at),
      fromBuild,
      stages: FLOW_COLUMNS.flatMap((stage) => {
        const ms = spent.get(stage);
        return ms === undefined ? [] : [{ stage, days: days1(ms) }];
      }),
    });
  }
  clocks.sort((a, b) => b.days - a.days || bykey(a.key, b.key));

  // --- where work waited: stays that ended in the fortnight ---
  const stays = new Map<FlowColumn, number[]>();
  for (const item of items) {
    const steps = historySteps(item);
    steps.forEach((step, index) => {
      const next = steps[index + 1];
      const column = columnOf(step.stage);
      // A stay whose start the tracker no longer has is too short to use; one that began before the floor is not counted.
      if (!next || column === null || !inPeriod(next.at) || step.at < floor) return;
      if (index === 0 && item.partial === true) return;
      stays.set(column, [...(stays.get(column) ?? []), next.at - step.at]);
    });
  }
  const order = (stage: FlowColumn): number => FLOW_COLUMNS.indexOf(stage);
  const waited = [...stays.entries()]
    .map(([stage, spans]) => ({
      stage,
      stays: spans.length,
      totalDays: days1(spans.reduce((sum, ms) => sum + ms, 0)),
      medianDays: days1(median(spans) as number),
      longestDays: days1(Math.max(...spans)),
    }))
    .sort((a, b) => b.totalDays - a.totalDays || order(a.stage) - order(b.stage));

  // --- rework in the fortnight ---
  let moves = 0;
  let wentBack = 0;
  let reopened = 0;
  for (const item of items) {
    if (item.kind !== 'slice') continue;
    const steps = historySteps(item);
    let back = false;
    let reopen = false;
    steps.forEach((step, index) => {
      const next = steps[index + 1];
      // Another story joining a slice moves where it is shown: no work went backwards.
      if (!next || !inPeriod(next.at) || next.joined) return;
      const from = stageIndex(step.stage);
      const to = stageIndex(next.stage);
      if (from >= released && to < released) reopen = true;
      if (from >= build && to < from) {
        back = true;
        moves += 1;
      }
    });
    if (back) wentBack += 1;
    if (reopen) reopened += 1;
  }
  const defectsRaised = input.defectsRead
    ? items.filter((item) => {
        if (item.kind !== 'defect' || item.partial === true) return false;
        const first = historySteps(item)[0];
        return first !== undefined && inPeriod(first.at);
      }).length
    : null;

  const notes = [
    `Read from the last ${noun(input.reading.weeks, 'whole week')} of the tracker's history: ${noun(input.reading.tickets, 'ticket')} (at most ${MAX_HISTORY_ITEMS.toLocaleString('en')} tickets are read, ${MAX_HISTORY_TRANSITIONS} changes each; a ticket past that is not seen, and so is in none of this). The fortnight is the two whole weeks before the week now under way, Monday to Sunday in UTC. It costs the tracker nothing more: it is made from the history the measures already read.`,
    ...(!input.defectsRead
      ? [
          'This tracker reads no defects, so defects proved and raised in the fortnight are not known. They are not nought.',
        ]
      : []),
    ...(input.notBefore !== undefined && input.notBefore.getTime() > since
      ? [
          `The fortnight begins before ${input.notBefore.toISOString().slice(0, 10)}, the day the history is set to begin (reporting.historyFrom): only what came after is counted.`,
        ]
      : []),
    ...(leftOut > 0
      ? [
          `${noun(leftOut, 'slice')} proved in the fortnight ${leftOut === 1 ? 'has' : 'have'} no clock from planning: the tracker no longer has ${leftOut === 1 ? 'its' : 'their'} beginning, or ${leftOut === 1 ? 'it has' : 'they have'} no entry to start from.`,
        ]
      : []),
    ...(clocks.some((one) => one.fromBuild)
      ? [
          'A slice marked "from in build" has no entry into planning in its history: its clock starts when it entered in build, so it is not counted from planning.',
        ]
      : []),
    ...(waited.length > 0
      ? [
          'Where work waited: the days of every stay that ended in the fortnight, by stage, for slices and defects together. A stay is the time between entering a stage and leaving it; time blocked is not taken out.',
        ]
      : []),
  ];

  return {
    since: new Date(since).toISOString(),
    until: new Date(until).toISOString(),
    proved: {
      lines,
      slices: slicesProved.length,
      defects: input.defectsRead ? provedItems.length - slicesProved.length : null,
      notShown: Math.max(0, provedItems.length - lines.length),
      untitled: lines.filter((line) => line.title === null).length,
    },
    longest: {
      lines: clocks.slice(0, LONGEST_SHOWN),
      considered: clocks.length,
      notShown: Math.max(0, clocks.length - LONGEST_SHOWN),
      leftOut,
    },
    waited: { stages: waited },
    rework: { moves, slices: wentBack, reopened, defectsRaised },
    notes,
  };
}
