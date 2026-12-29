import { z } from 'zod';
import { limitColumn, STAGES, type Stage, StageSchema, stageIndex } from './stage.js';

/**
 * Flow measures (the book's chapters 14 and 21): throughput and cycle time in place of points and
 * velocity, work in progress, ageing and rework beside them, and a forecast as a range.
 *
 * Everything here is pure and is worked out from the tracker's own record of when work entered
 * each stage. Three rules hold throughout:
 *
 * - A figure that rests on too little says "n/a" and why. It is never nought and never a guess.
 * - Nothing is measured per person. A history carries a key, a kind, a team and times; there is no
 *   field for a person, and the schemas are strict so that none can be carried along.
 * - Weeks are Monday to Sunday in UTC. There is no setting for another zone: one clock that never
 *   changes is what keeps a week seven days long and two readings of the same history the same.
 *
 * These are measures of the team's system. They are not targets: a measure that becomes a target
 * stops being a good measure.
 */

export const FLOW_ZONE = 'UTC';
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/** How many whole weeks of history are read when nothing says otherwise, and the most that may be. */
export const DEFAULT_HISTORY_WEEKS = 12;
export const MAX_HISTORY_WEEKS = 26;
/** Fewer finished items than this, and a cycle time or a typical stay in a stage is n/a. */
export const MIN_CYCLE_ITEMS = 5;
/** A trend compares the latest four whole weeks with the four before them. */
export const TREND_HALF_WEEKS = 4;
export const MIN_TREND_WEEKS = TREND_HALF_WEEKS * 2;
/** Fewer finished items than this in either half, and the trend of cycle time is n/a. */
export const MIN_TREND_ITEMS = 3;
/** Fewer whole weeks of history than this, and there is no forecast. */
export const MIN_FORECAST_WEEKS = 6;
/** An item in one stage for longer than this many days counts as sitting, for the trend of ageing. */
export const SITTING_DAYS = 14;
/** Fewer slices in delivery than this, and the share that went backwards is n/a. */
export const MIN_SHARE_ITEMS = 5;
/** Fewer failed deployments than this, and a typical recovery time is n/a. */
export const MIN_RECOVERIES = 3;
/** The most items in flight listed by age; the rest are counted. */
export const MAX_AGEING_ITEMS = 50;
/**
 * Fewer slices than this in the weeks a rate is made from, and the rate is a small sample: the
 * book's few slices a month. A forecast then says so beside its dates.
 */
export const SMALL_SAMPLE_SLICES = 10;
export const FORECAST_SEED = 0x52414e47;
export const FORECAST_TRIALS = 2000;
export const FORECAST_HORIZON_WEEKS = 104;
export const MAX_FORECAST_ITEMS = 20;

/**
 * The columns a team works in: what is counted and aged in them. Shaping and Specifying are two, with
 * no limit of their own: the shaping limit covers both. `ready` is the Planning column.
 */
export const FLOW_COLUMNS = [
  'shaping',
  'specifying',
  'ready',
  'in-build',
  'in-review',
  'handover',
  'in-testing',
] as const;
export type FlowColumn = (typeof FLOW_COLUMNS)[number];
const FlowColumnSchema = z.enum(FLOW_COLUMNS);
const isFlowColumn = (stage: Stage): stage is FlowColumn =>
  (FLOW_COLUMNS as readonly Stage[]).includes(stage);

export const MAX_HISTORY_TRANSITIONS = 200;
export const MAX_HISTORY_ITEMS = 2000;

const When = z.iso.datetime();

/**
 * When one slice or defect entered each stage, as the tracker's own record of changes has it.
 * There is no field for who moved it, and the object is strict: a history cannot name a person.
 */
export const StageHistorySchema = z.strictObject({
  key: z.string().min(1).max(100),
  /**
   * A task is carried only for the team's throughput (tasks reaching proved), and only
   * by a tracker whose history has them: it is in no other measure.
   */
  /**
   * A spike or enabling work is carried as its own kind, so that it is counted apart from slices:
   * it is in the team's work in progress and ageing like any work, and in no measure of slices.
   */
  kind: z.enum(['slice', 'defect', 'task', 'spike', 'enabling']),
  owningTeam: z.string().min(1).max(200).nullable(),
  /**
   * Oldest first. The first says where the item stood when it was created (or, when `partial`,
   * where it stood at the earliest moment the tracker still has); each one after is a move.
   */
  transitions: z
    .array(
      z.strictObject({
        stage: StageSchema,
        at: When,
        /**
         * Only for a slice shown from several stories: this step is the slice as shown stepping
         * back because another story joined it, not because any work went backwards. It is left
         * out of rework.
         */
        joined: z.literal(true).optional(),
      }),
    )
    .max(MAX_HISTORY_TRANSITIONS),
  /**
   * When the ticket was blocked, where the tracker's history can say: each spell, oldest first,
   * with no end while it is still blocked. Being blocked is not a stage: the ticket stays in the
   * stage it had. Left out, whether it was blocked is not known, which is not "never".
   */
  blocked: z
    .array(z.strictObject({ from: When, to: When.nullable() }))
    .max(MAX_HISTORY_TRANSITIONS)
    .optional(),
  /**
   * Only for a slice shown from several stories: when the first of those stories entered each
   * stage. The transitions are then the slice as it was shown, which stands where its least
   * advanced story stands. A span starts at the first story and ends with the slice as shown.
   */
  firstEntered: z.partialRecord(StageSchema, When).optional(),
  /** True when the record does not reach back to the item's creation: its beginning is not known. */
  partial: z.boolean().optional(),
});
export type StageHistory = z.infer<typeof StageHistorySchema>;

/** One deployment, as a source of deployments gives it (see the `Deployments` port: GitHub and GitLab are read, and released fix versions stand in where a fix version means a deployment). */
export const DeploymentSchema = z.strictObject({
  id: z.string().min(1).max(200),
  at: When,
  /** Whether it failed in production. Null when the source does not say. */
  failed: z.boolean().nullable(),
  /** When service was restored after a failure. Null when it did not fail, or the source does not say. */
  restoredAt: When.nullable(),
  /** Whether it was an unplanned deployment made to put right an earlier one. Null when not known. */
  rework: z.boolean().nullable(),
  /** When work began on each change it carried (its first commit). Empty when the source does not say. */
  changeStartedAt: z.array(When).max(500),
});
export type Deployment = z.infer<typeof DeploymentSchema>;

/** Monday 00:00 UTC at or before the instant. */
export function weekStart(ms: number): number {
  const day = Math.floor(ms / DAY_MS);
  // Day 0 of the epoch was a Thursday: three days on from a Monday.
  return (day - ((((day + 3) % 7) + 7) % 7)) * DAY_MS;
}

const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The start of the window: so many whole weeks before the week now under way. Held to 1..MAX_HISTORY_WEEKS. */
export function historySince(now: Date, weeks: number = DEFAULT_HISTORY_WEEKS): Date {
  const whole = Number.isFinite(weeks) ? Math.floor(weeks) : DEFAULT_HISTORY_WEEKS;
  const held = Math.min(MAX_HISTORY_WEEKS, Math.max(1, whole));
  return new Date(weekStart(now.getTime()) - held * WEEK_MS);
}

/**
 * The window the history is read for, with a day a person may set after a team changed
 * (`reporting.historyFrom`): nothing before that day is counted. The window then begins on the
 * first whole week that starts on or after the day, never earlier than `weeks` allows. `from` is
 * the day itself, for the few things that are not counted by whole weeks (a span's start); null
 * when no day is set. `wholeWeeks` is how many whole weeks the window holds: nought when the day
 * is in the week now under way, and there is then no week to measure yet.
 */
export function historyWindow(
  now: Date,
  weeks: number,
  historyFrom: string | null | undefined,
): { since: Date; from: Date | null; wholeWeeks: number } {
  const usual = historySince(now, weeks).getTime();
  const until = weekStart(now.getTime());
  const day = historyFrom ? Date.parse(`${historyFrom}T00:00:00.000Z`) : Number.NaN;
  if (!Number.isFinite(day))
    return { since: new Date(usual), from: null, wholeWeeks: Math.round((until - usual) / WEEK_MS) };
  const monday = weekStart(day);
  const firstWhole = monday === day ? monday : monday + WEEK_MS;
  const since = Math.max(usual, firstWhole);
  return {
    since: new Date(since),
    from: new Date(day),
    wholeWeeks: Math.max(0, Math.round((until - since) / WEEK_MS)),
  };
}

const finite = (values: readonly number[]): number[] =>
  values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);

/**
 * The nearest-rank percentile: the smallest of the values that at least `p` in a hundred of them
 * are at or below. Always one of the values themselves. Null for an empty list.
 */
export function percentile(values: readonly number[], p: number): number | null {
  const sorted = finite(values);
  if (sorted.length === 0) return null;
  const rank = Math.ceil((Math.min(100, Math.max(0, p)) / 100) * sorted.length);
  return sorted[Math.max(1, rank) - 1] ?? null;
}

/** The middle value, or the mean of the two middle values of an even count. Null for an empty list. */
export function median(values: readonly number[]): number | null {
  const sorted = finite(values);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid] as number;
  return sorted.length % 2 === 1 ? upper : ((sorted[mid - 1] as number) + upper) / 2;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

export const DistributionSchema = z.strictObject({
  /** How many items it rests on. */
  n: z.number().int().min(0),
  median: z.number().nullable(),
  p85: z.number().nullable(),
  /** Null when there is a figure; otherwise "n/a: ..." and the reason. */
  why: z.string().max(600).nullable(),
  /** How many were left out and why, to be shown beside the figure. Null when none were. */
  leftOut: z.string().max(400).nullable(),
});
export type Distribution = z.infer<typeof DistributionSchema>;

/**
 * The median and the 85th percentile of the values, or n/a with the reason under `minimum` of
 * them. `nouns` is what one of them, and several, are called. `leftOut` says how many were left
 * out and why: it goes with the figure wherever the figure goes.
 */
export function distribution(
  values: readonly number[],
  minimum: number,
  nouns: readonly [string, string],
  leftOut: string | null = null,
): Distribution {
  const sorted = finite(values);
  if (sorted.length < minimum) {
    return {
      n: sorted.length,
      median: null,
      p85: null,
      why: `n/a: ${sorted.length} ${sorted.length === 1 ? nouns[0] : nouns[1]} in the window, and at least ${minimum} are needed.${leftOut === null ? '' : ` ${leftOut}`}`,
      leftOut,
    };
  }
  return {
    n: sorted.length,
    median: round1(median(sorted) as number),
    p85: round1(percentile(sorted, 85) as number),
    why: null,
    leftOut,
  };
}

export type TrendWord = 'rising' | 'falling' | 'steady';

/**
 * The rule every trend word comes from. Rising: the later figure is above the earlier by at least a
 * quarter of the earlier, and by at least `least`. Falling: below it by the same. Otherwise steady.
 */
export function trendWord(earlier: number, later: number, least: number): TrendWord {
  const change = later - earlier;
  const needed = Math.max(least, Math.abs(earlier) * 0.25);
  if (change >= needed) return 'rising';
  if (-change >= needed) return 'falling';
  return 'steady';
}

/** The rule in words, for a page and a document to say once. */
export const TREND_RULE = `Each trend compares the latest ${TREND_HALF_WEEKS} whole weeks with the ${TREND_HALF_WEEKS} before them. Rising: up by at least a quarter, and by at least the least change that counts (2 for a count, 1 for an average or a number of days). Falling: down by the same. Otherwise steady. With fewer than ${MIN_TREND_WEEKS} whole weeks of history it is n/a.`;

const WeekCountSchema = z.number().int().min(0).nullable();

export const WeekSeriesSchema = z.strictObject({
  /** One figure for each week of `weeks`; null where the history does not reach. */
  weeks: z.array(WeekCountSchema).max(MAX_HISTORY_WEEKS),
  /** Over the weeks the history reaches. Null when it reaches none. */
  total: z.number().int().min(0).nullable(),
  why: z.string().max(400).nullable(),
  /**
   * How many tickets stand at or past the stage counted with no entry into it in their history
   * (created already there): they are not counted, and the figure says so beside it.
   */
  leftOut: z.number().int().min(0),
});
export type WeekSeries = z.infer<typeof WeekSeriesSchema>;

export const TREND_IDS = [
  'team-done',
  'released',
  'work-in-progress',
  'ageing',
  'cycle-time',
  'defects-raised',
  'went-backwards',
] as const;

export const TrendSchema = z.strictObject({
  id: z.enum(TREND_IDS),
  label: z.string().max(120),
  word: z.enum(['rising', 'falling', 'steady', 'n/a']),
  /** The two figures the word comes from. Null when it is n/a. */
  earlier: z.number().nullable(),
  later: z.number().nullable(),
  unit: z.string().max(160),
  why: z.string().max(400).nullable(),
});
export type Trend = z.infer<typeof TrendSchema>;

export const DORA_MEASURES = [
  {
    id: 'change-lead-time',
    name: 'Change lead time',
    group: 'throughput',
    needs: 'when work on each deployed change began (its first commit) and when it was deployed',
    beside: 'Beside it, for slices and not for deployments: the time from committed to released.',
  },
  {
    id: 'deployment-frequency',
    name: 'Deployment frequency',
    group: 'throughput',
    needs: 'a record of each deployment to production',
    beside: 'Beside it, for slices and not for deployments: slices released each week.',
  },
  {
    id: 'failed-deployment-recovery-time',
    name: 'Failed deployment recovery time',
    group: 'throughput',
    needs: 'which deployments failed and when service was restored',
    beside: 'Nothing here stands beside it.',
  },
  {
    id: 'change-fail-rate',
    name: 'Change fail rate',
    group: 'instability',
    needs: 'whether each deployment failed in production',
    beside:
      'Beside it, for slices and not for deployments: defects raised each week, and slices reopened after release.',
  },
  {
    id: 'deployment-rework-rate',
    name: 'Deployment rework rate',
    group: 'instability',
    needs: 'which deployments were unplanned, made to put right an earlier one',
    beside: 'Beside it, for slices and not for deployments: the share of slices that went backwards.',
  },
] as const;

export const DoraMeasureSchema = z.strictObject({
  id: z.enum(DORA_MEASURES.map((one) => one.id) as [string, ...string[]]),
  name: z.string().max(80),
  group: z.enum(['throughput', 'instability']),
  value: z.number().nullable(),
  unit: z.string().max(40),
  /** What it rests on: changes, or deployments. */
  n: z.number().int().min(0),
  why: z.string().max(400).nullable(),
  /** The slice-level measure that stands beside it, named as what it is. */
  beside: z.string().max(300),
});
export type DoraMeasure = z.infer<typeof DoraMeasureSchema>;

export const FlowMeasuresSchema = z.strictObject({
  zone: z.literal(FLOW_ZONE),
  /** The window: from the start of its first week to the start of the week now under way. */
  since: When,
  until: When,
  /** The Monday each whole week of the window starts on, oldest first. */
  weeks: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(MAX_HISTORY_WEEKS),
  /** How many of those weeks the history reaches: from the week of the first thing it knows. */
  historyWeeks: z.number().int().min(0).max(MAX_HISTORY_WEEKS),
  throughput: z.strictObject({
    /** The team's throughput: slices reaching proved each week. */
    teamDone: WeekSeriesSchema,
    /** The same for tasks, where the history has them; otherwise n/a and why. */
    tasksTeamDone: WeekSeriesSchema,
    /** The slice's own measure, beside it: slices released each week. */
    released: WeekSeriesSchema,
    /**
     * Spikes and enabling work reaching proved each week, counted apart: they are in
     * no count of slices. Present only when the history holds such work, so that without any the
     * measures are exactly what they were.
     */
    otherWorkTeamDone: WeekSeriesSchema.optional(),
  }),
  cycleTime: z.preprocess(
    // A report saved before the stage change says buildToTeamDone: the same measure, read under its new name.
    (value) => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
      const { buildToTeamDone, ...rest } = value as Record<string, unknown>;
      return buildToTeamDone !== undefined && !('planningToTeamDone' in rest)
        ? { ...rest, planningToTeamDone: buildToTeamDone }
        : value;
    },
    z.strictObject({
      /** Days from the first time at committed (or beyond) to the first time released. */
      committedToReleased: DistributionSchema,
      /**
       * The team's cycle time: days from entering planning (the first time at it, or at Ready, the
       * name it had) to entering proved (the first time at it or beyond). Where a history has no
       * entry into planning, from entering in build, and the figure says how many were read so. The
       * wait for a deployment after proved is outside it: the team is done at proved.
       */
      planningToTeamDone: DistributionSchema,
    }),
  ),
  /**
   * The slice's own measures, per team and never per person: days from committed to proved, days
   * from proved to released, and how many slices stand between (proved or deployed, not released).
   * Left out of a report kept before them.
   */
  sliceMeasures: z
    .strictObject({
      committedToProved: DistributionSchema,
      provedToReleased: DistributionSchema,
      stockBetween: z.strictObject({
        /** At the end of each week; null for a week before the history reaches. */
        weeks: z.array(z.number().int().min(0).nullable()).max(MAX_HISTORY_WEEKS),
        /** Now: slices proved, or deployed, and not yet released. */
        now: z.number().int().min(0),
      }),
    })
    .optional(),
  wip: z.strictObject({
    columns: z
      .array(
        z.strictObject({
          stage: FlowColumnSchema,
          limit: z.number().int().min(1).nullable(),
          /** Whether the weekly counts may be held against the limit. */
          comparable: z.boolean(),
          why: z.string().max(400).nullable(),
          /** Slices and defects at the stage at the end of each week. */
          weeks: z.array(WeekCountSchema).max(MAX_HISTORY_WEEKS),
        }),
      )
      .max(FLOW_COLUMNS.length),
  }),
  ageing: z.strictObject({
    /** In flight now, the longest in its stage first. */
    items: z
      .array(
        z.strictObject({
          key: z.string().min(1).max(100),
          kind: z.enum(['slice', 'defect', 'spike', 'enabling']),
          stage: FlowColumnSchema,
          /** Days in its present stage. */
          days: z.number().min(0),
          /** The 85th percentile of finished stays in that stage, or null when too few have finished. */
          p85: z.number().nullable(),
          over: z.boolean().nullable(),
          /** Days of that stay it was blocked. Null when the history does not say: not known. */
          blockedDays: z.number().min(0).nullable(),
        }),
      )
      .max(MAX_AGEING_ITEMS),
    notListed: z.number().int().min(0),
    /** How many in flight are past the 85th percentile for their stage. */
    over: z.number().int().min(0),
    stages: z
      .array(z.strictObject({ stage: FlowColumnSchema, stay: DistributionSchema }))
      .max(FLOW_COLUMNS.length),
  }),
  rework: z.strictObject({
    defectsRaised: WeekSeriesSchema,
    /** Always n/a today: the tracker does not say where a defect was found. */
    defectsAfterRelease: z.strictObject({ why: z.string().max(400) }),
    wentBackwards: z.strictObject({
      count: z.number().int().min(0),
      /** Slices that were in build or beyond at some time in the window. */
      of: z.number().int().min(0),
      share: z.number().min(0).max(1).nullable(),
      why: z.string().max(400).nullable(),
      /** Moves backwards in each week. */
      weeks: z.array(WeekCountSchema).max(MAX_HISTORY_WEEKS),
    }),
    reopened: z.strictObject({
      count: z.number().int().min(0),
      /** Slices the history knows to have been released. */
      of: z.number().int().min(0),
    }),
    /**
     * Steps back, in the window, that were another story joining a slice shown from several:
     * counted here, and in neither of the two above.
     */
    storiesJoined: z.number().int().min(0),
  }),
  trends: z.array(TrendSchema).max(TREND_IDS.length),
});
export type FlowMeasures = z.infer<typeof FlowMeasuresSchema>;

export interface FlowInput {
  history: readonly StageHistory[];
  /** The start of the window. Moved back to the start of its week. */
  since: Date;
  now: Date;
  limits: Readonly<Partial<Record<FlowColumn, number | null>>>;
  /** What the board's limits count. The history is of slices and defects, never of tasks. */
  countBy: 'task' | 'slice';
  /** Whether the tracker reads defects at all. Where it does not, nothing about defects is nought: it is n/a. */
  defectsRead: boolean;
  /**
   * The day a person set for the history to begin (`reporting.historyFrom`): a span whose clock
   * began before it is left out, and so is a stay that began before it. Left out, nothing is.
   */
  notBefore?: Date | undefined;
}

interface Step {
  stage: Stage;
  at: number;
  joined: boolean;
}
interface Read {
  key: string;
  kind: StageHistory['kind'];
  steps: Step[];
  first: Partial<Record<Stage, number>> | null;
  partial: boolean;
  /** Null when the history does not say whether it was blocked. */
  blocked: Array<{ from: number; to: number | null }> | null;
}

/** A history with its times as numbers and in order. Times that cannot be read are passed over. */
function read(item: StageHistory): Read {
  const steps = item.transitions
    .map((one, index) => ({ stage: one.stage, at: Date.parse(one.at), index, joined: one.joined === true }))
    .filter((one) => Number.isFinite(one.at))
    // By time, and where two share a time, in the order they were given.
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map(({ stage, at, joined }) => ({ stage, at, joined }));
  let first: Read['first'] = null;
  if (item.firstEntered) {
    first = {};
    for (const stage of STAGES) {
      const at = item.firstEntered[stage];
      const ms = at === undefined ? Number.NaN : Date.parse(at);
      if (Number.isFinite(ms)) first[stage] = ms;
    }
  }
  const blocked =
    item.blocked === undefined
      ? null
      : item.blocked.flatMap((spell) => {
          const from = Date.parse(spell.from);
          const to = spell.to === null ? null : Date.parse(spell.to);
          return Number.isFinite(from) && (to === null || Number.isFinite(to)) ? [{ from, to }] : [];
        });
  return { key: item.key, kind: item.kind, steps, first, partial: item.partial === true, blocked };
}

/**
 * When the item entered the stage or one past it: the first move that took it there. Where it was
 * created (or first seen) is not an entry, so a ticket created already there has none.
 */
function enteredAt(item: Read, stage: Stage): number | null {
  const wanted = stageIndex(stage);
  return item.steps.find((step, index) => index > 0 && stageIndex(step.stage) >= wanted)?.at ?? null;
}

/**
 * A history's moves as numbers and in order of time, as the measures read it: for another measure
 * (the fortnight, the checkpoint) that must read a history the same way.
 */
export function historySteps(item: StageHistory): Array<{ stage: Stage; at: number; joined: boolean }> {
  return read(item).steps;
}

/** When the item first moved into the stage, or past it. Null where it was created there: that is no entry. */
export function historyEnteredAt(item: StageHistory, stage: Stage): number | null {
  return enteredAt(read(item), stage);
}

/** Whether the item was created (or first seen) at the stage or past it, with no entry to show. */
function beganAtOrPast(item: Read, stage: Stage): boolean {
  const first = item.steps[0];
  return first !== undefined && stageIndex(first.stage) >= stageIndex(stage);
}

/**
 * When the clock that starts at a stage starts: the first time the item was at exactly that stage
 * (being created there counts: that moment is known). For a slice shown from several stories,
 * when its first story got there. Null when it was never there: it skipped the stage, or was
 * created past it, and there is nowhere to start a clock.
 */
function startedAt(item: Read, stage: Stage): number | null {
  const shown = item.steps.find((step) => step.stage === stage)?.at ?? null;
  const first = item.first?.[stage];
  if (first === undefined) return shown;
  return shown === null ? first : Math.min(shown, first);
}

/** The earliest of the moments there are, or null when there is none. */
function earliestOf(moments: ReadonlyArray<number | null>): number | null {
  let found: number | null = null;
  for (const moment of moments) if (moment !== null && (found === null || moment < found)) found = moment;
  return found;
}

/** Where the item stood at an instant, or null before the history knows of it. */
function stageAt(item: Read, at: number): Step | null {
  let found: Step | null = null;
  for (const step of item.steps) {
    if (step.at > at) break;
    found = step;
  }
  return found;
}

const days = (ms: number): number => ms / DAY_MS;
const NOT_REACHED = 'n/a: the history read holds nothing in the window, so no week of it is known.';
const noun = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * Every measure, from the history alone. The same history always gives the same answer, whatever
 * order it arrives in.
 */
export function flowMeasures(input: FlowInput): FlowMeasures {
  const until = weekStart(input.now.getTime());
  const since = Math.min(weekStart(input.since.getTime()), until - WEEK_MS);
  const starts: number[] = [];
  for (let at = Math.max(since, until - MAX_HISTORY_WEEKS * WEEK_MS); at < until; at += WEEK_MS)
    starts.push(at);
  const from = starts[0] ?? until;
  const everything = [...input.history]
    .map(read)
    .filter((item) => item.steps.length > 0)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  // Tasks are counted for the team's throughput and nowhere else.
  const tasks = everything.filter((item) => item.kind === 'task');
  const items = everything.filter((item) => item.kind !== 'task');
  const slices = items.filter((item) => item.kind === 'slice');
  const defects = items.filter((item) => item.kind === 'defect');
  const notBefore = input.notBefore === undefined ? null : input.notBefore.getTime();
  // Spikes and enabling work: work like any other in a column, and counted apart from slices.
  const otherWork = items.filter((item) => item.kind === 'spike' || item.kind === 'enabling');

  // The history reaches from the week of the first thing it knows, and no further back than the window.
  let earliest = Number.POSITIVE_INFINITY;
  for (const item of items) earliest = Math.min(earliest, item.steps[0]?.at ?? earliest);
  const reachedFrom = Number.isFinite(earliest) ? Math.max(from, weekStart(earliest)) : until;
  const reached = starts.map((start) => start >= reachedFrom);
  const historyWeeks = reached.filter(Boolean).length;
  const inWindow = (at: number | null): at is number => at !== null && at >= from && at < until;
  const weekOf = (at: number): number => Math.floor((at - from) / WEEK_MS);

  const series = (moments: readonly number[], leftOut = 0): WeekSeries => {
    if (historyWeeks === 0) return { weeks: starts.map(() => null), total: null, why: NOT_REACHED, leftOut };
    const weeks: Array<number | null> = reached.map((known) => (known ? 0 : null));
    let total = 0;
    for (const at of moments) {
      if (!inWindow(at)) continue;
      const index = weekOf(at);
      if (weeks[index] === null || weeks[index] === undefined) continue;
      weeks[index] = (weeks[index] as number) + 1;
      total += 1;
    }
    return { weeks, total, why: null, leftOut };
  };
  /** Entries into the stage (or past it), and how many began there with no entry to count. */
  const entries = (list: readonly Read[], stage: Stage): WeekSeries =>
    series(
      list.flatMap((item) => enteredAt(item, stage) ?? []),
      list.filter((item) => enteredAt(item, stage) === null && beganAtOrPast(item, stage)).length,
    );

  const released = entries(slices, 'released');
  const teamDone = entries(slices, 'proved');
  const tasksTeamDone: WeekSeries =
    tasks.length === 0
      ? {
          weeks: starts.map(() => null),
          total: null,
          why: 'n/a: the history read holds no tasks, so tasks reaching proved cannot be counted.',
          leftOut: 0,
        }
      : entries(tasks, 'proved');

  // --- cycle time ---
  const span = (
    /** The stages the clock starts at: the first time the item was at any of them. */
    startStages: readonly Stage[],
    startWords: string,
    endStage: Stage,
    nouns: readonly [string, string],
    /** Where the clock starts for a history with no entry into any of those: with the words that say so. */
    fallback?: { stage: Stage; words: string; says: (one: boolean) => string },
  ): { all: Distribution; ends: Array<[number, number]> } => {
    const ends: Array<[number, number]> = [];
    let unknownStart = 0;
    let noEntry = 0;
    let fellBack = 0;
    let beforeDay = 0;
    for (const item of slices) {
      const end = enteredAt(item, endStage);
      if (!inWindow(end)) continue;
      // Its beginning is before anything the tracker still has: the span would be too short.
      if (item.partial) {
        unknownStart += 1;
        continue;
      }
      let start = earliestOf(startStages.map((stage) => startedAt(item, stage)));
      let usedFallback = false;
      if (start === null && fallback) {
        start = startedAt(item, fallback.stage);
        usedFallback = start !== null;
      }
      // It skipped the stage the clock starts at, or was created past it: nowhere to start from.
      if (start === null || start > end) {
        noEntry += 1;
        continue;
      }
      // Its clock began before the day the history is set to begin: it belongs to the team as it was.
      if (notBefore !== null && start < notBefore) {
        beforeDay += 1;
        continue;
      }
      if (usedFallback) fellBack += 1;
      ends.push([end, days(end - start)]);
    }
    const said = [
      noEntry > 0
        ? `${noun(noEntry, 'slice')} left out: ${noEntry === 1 ? 'its history shows' : 'their histories show'} no entry into ${startWords}, so there is nowhere to start ${noEntry === 1 ? 'its clock' : 'their clocks'}.`
        : '',
      fellBack > 0 && fallback
        ? `${noun(fellBack, 'slice')} ${fellBack === 1 ? 'has' : 'have'} no entry into ${fallback.words}: ${fallback.says(fellBack === 1)}`
        : '',
      unknownStart > 0
        ? `${noun(unknownStart, 'slice')} left out: the tracker no longer has ${unknownStart === 1 ? 'its' : 'their'} beginning.`
        : '',
      beforeDay > 0
        ? `${noun(beforeDay, 'slice')} left out: ${beforeDay === 1 ? 'its clock' : 'their clocks'} began before the day the history is set to begin (reporting.historyFrom).`
        : '',
    ].filter(Boolean);
    return {
      all: distribution(
        ends.map(([, length]) => length),
        MIN_CYCLE_ITEMS,
        nouns,
        said.length > 0 ? said.join(' ') : null,
      ),
      ends,
    };
  };
  const committed = span(['committed'], 'committed', 'released', ['slice released', 'slices released']);
  // The team's clock starts at planning (an entry into ready is one into planning, as stored histories
  // of a board that had no Planning say it). A history with neither starts it when the slice entered in build.
  const team = span(
    ['planning', 'ready'],
    'planning or in build',
    'proved',
    ['slice reaching proved', 'slices reaching proved'],
    {
      stage: 'in-build',
      words: 'planning',
      says: (one) =>
        one
          ? 'its clock starts when it entered in build, so it is not counted from planning.'
          : 'their clocks start when they entered in build, so they are not counted from planning.',
    },
  );

  const committedToProved = span(['committed'], 'committed', 'proved', [
    'slice reaching proved',
    'slices reaching proved',
  ]);
  const provedToReleased = span(['proved'], 'proved', 'released', ['slice released', 'slices released']);
  /** Slices proved, or deployed, and not yet released, as they stood at a moment. */
  const stockAt = (at: number): number =>
    slices.filter((item) => {
      const step = stageAt(item, at);
      return step !== null && step !== undefined && (step.stage === 'proved' || step.stage === 'deployed');
    }).length;

  // --- work in progress at the end of each week ---
  const atStage = (at: number): Map<Stage, Read[]> => {
    const held = new Map<Stage, Read[]>();
    for (const item of items) {
      const step = stageAt(item, at);
      if (!step) continue;
      // Planning is counted in the column that Ready was: see `limitColumn`.
      const column = limitColumn(step.stage);
      held.set(column, [...(held.get(column) ?? []), item]);
    }
    return held;
  };
  const weekEnds = starts.map((start, index) => (reached[index] ? atStage(start + WEEK_MS - 1) : null));
  const columns = FLOW_COLUMNS.map((stage) => {
    const limit = input.limits[stage] ?? null;
    const comparable = limit !== null && input.countBy === 'slice';
    return {
      stage,
      limit,
      comparable,
      why:
        limit === null
          ? 'This column has no limit.'
          : comparable
            ? null
            : 'board.countBy is task: the limit counts tasks, and the history is of slices and defects, so these weekly counts are not held against it.',
      weeks: weekEnds.map((held) => (held ? (held.get(stage)?.length ?? 0) : null)),
    };
  });

  // --- stays in each stage, and the age of what is in flight ---
  const stays = new Map<Stage, number[]>();
  for (const item of items) {
    item.steps.forEach((step, index) => {
      const next = item.steps[index + 1];
      // A stay counts once it has ended, in the window; one whose start is not known is too short to use.
      if (!next || !inWindow(next.at) || (index === 0 && item.partial)) return;
      // A stay that began before the day the history is set to begin belongs to the team as it was.
      if (notBefore !== null && step.at < notBefore) return;
      const column = limitColumn(step.stage);
      stays.set(column, [...(stays.get(column) ?? []), days(next.at - step.at)]);
    });
  }
  const stageStays = FLOW_COLUMNS.map((stage) => ({
    stage,
    stay: distribution(stays.get(stage) ?? [], MIN_CYCLE_ITEMS, ['finished stay', 'finished stays']),
  }));
  const now = input.now.getTime();
  const aged = items
    .flatMap((item) => {
      const here = item.steps.at(-1);
      const column = here ? limitColumn(here.stage) : null;
      if (!here || column === null || item.kind === 'task' || !isFlowColumn(column) || here.at > now)
        return [];
      const p85 = stageStays.find((one) => one.stage === column)?.stay.p85 ?? null;
      const age = round1(days(now - here.at));
      return [
        {
          key: item.key,
          kind: item.kind,
          stage: column,
          days: age,
          p85,
          over: p85 === null ? null : age > p85,
          // The clock is not stopped by a block: the days are shown beside the age, not taken from it.
          blockedDays:
            item.blocked === null
              ? null
              : round1(
                  item.blocked.reduce(
                    (sum, spell) =>
                      sum + Math.max(0, days(Math.min(spell.to ?? now, now) - Math.max(spell.from, here.at))),
                    0,
                  ),
                ),
        },
      ];
    })
    .sort((a, b) => b.days - a.days || (a.key < b.key ? -1 : 1));

  // --- rework ---
  const build = stageIndex('in-build');
  const releasedIndex = stageIndex('released');
  const backwardMoves: number[] = [];
  let wentBack = 0;
  let inDelivery = 0;
  let reopened = 0;
  let everReleased = 0;
  let storiesJoined = 0;
  for (const item of slices) {
    let back = false;
    let delivered = false;
    let reopen = false;
    item.steps.forEach((step, index) => {
      const next = item.steps[index + 1];
      const until_ = next?.at ?? Number.POSITIVE_INFINITY;
      // In build or beyond at some moment of the window.
      if (stageIndex(step.stage) >= build && step.at < until && until_ > from) delivered = true;
      if (!next || !inWindow(next.at)) return;
      // Another story joining the slice moved where it is shown: no work went backwards.
      if (next.joined) {
        storiesJoined += 1;
        return;
      }
      const fromStage = stageIndex(step.stage);
      const to = stageIndex(next.stage);
      if (fromStage >= releasedIndex && to < releasedIndex) reopen = true;
      if (fromStage >= build && to < fromStage) {
        back = true;
        backwardMoves.push(next.at);
      }
    });
    if (delivered) inDelivery += 1;
    if (back) wentBack += 1;
    if (reopen) reopened += 1;
    if (item.steps.some((step) => stageIndex(step.stage) >= releasedIndex && step.at < until))
      everReleased += 1;
  }
  const backSeries = series(backwardMoves);
  const NO_DEFECTS = 'n/a: this tracker reads no defects.';
  const defectsRaised: WeekSeries = input.defectsRead
    ? series(defects.flatMap((item) => (item.partial ? [] : (item.steps[0]?.at ?? []))))
    : { weeks: starts.map(() => null), total: null, why: NO_DEFECTS, leftOut: 0 };
  const share = inDelivery >= MIN_SHARE_ITEMS ? Math.round((wentBack / inDelivery) * 100) / 100 : null;

  // --- trends ---
  const halves = (weeks: ReadonlyArray<number | null>): [number[], number[]] | null => {
    if (historyWeeks < MIN_TREND_WEEKS) return null;
    const last = weeks.slice(-MIN_TREND_WEEKS);
    if (last.some((n) => n === null)) return null;
    return [last.slice(0, TREND_HALF_WEEKS) as number[], last.slice(TREND_HALF_WEEKS) as number[]];
  };
  const tooFew = `n/a: ${noun(historyWeeks, 'whole week')} of history, and at least ${MIN_TREND_WEEKS} are needed.`;
  const sum = (values: readonly number[]): number => values.reduce((total, n) => total + n, 0);
  const mean = (values: readonly number[]): number => round1(sum(values) / values.length);
  const counted = (
    id: Trend['id'],
    label: string,
    unit: string,
    weeks: ReadonlyArray<number | null>,
    by: 'sum' | 'mean',
    /** Why the figure itself is n/a, when it is: said in place of "too few weeks". */
    unknown: string | null = null,
  ): Trend => {
    if (unknown !== null) return { id, label, word: 'n/a', earlier: null, later: null, unit, why: unknown };
    const split = halves(weeks);
    if (!split) return { id, label, word: 'n/a', earlier: null, later: null, unit, why: tooFew };
    const [earlier, later] = split.map(by === 'sum' ? sum : mean) as [number, number];
    return {
      id,
      label,
      word: trendWord(earlier, later, by === 'sum' ? 2 : 1),
      earlier,
      later,
      unit,
      why: null,
    };
  };
  const inFlightAt = weekEnds.map((held) =>
    held ? sum(FLOW_COLUMNS.map((stage) => held.get(stage)?.length ?? 0)) : null,
  );
  const sittingAt = weekEnds.map((held, index) => {
    if (!held) return null;
    const end = (starts[index] as number) + WEEK_MS - 1;
    let sitting = 0;
    for (const stage of FLOW_COLUMNS) {
      for (const item of held.get(stage) ?? []) {
        const step = stageAt(item, end);
        if (step && days(end - step.at) > SITTING_DAYS) sitting += 1;
      }
    }
    return sitting;
  });
  const cycleTrend = (): Trend => {
    const base = {
      id: 'cycle-time' as const,
      label: 'Time from committed to released',
      unit: `days (median), ${TREND_HALF_WEEKS} weeks against the ${TREND_HALF_WEEKS} before`,
    };
    if (historyWeeks < MIN_TREND_WEEKS)
      return { ...base, word: 'n/a', earlier: null, later: null, why: tooFew };
    const middle = until - TREND_HALF_WEEKS * WEEK_MS;
    const start = until - MIN_TREND_WEEKS * WEEK_MS;
    const earlier = committed.ends
      .filter(([end]) => end >= start && end < middle)
      .map(([, length]) => length);
    const later = committed.ends.filter(([end]) => end >= middle).map(([, length]) => length);
    if (earlier.length < MIN_TREND_ITEMS || later.length < MIN_TREND_ITEMS) {
      return {
        ...base,
        word: 'n/a',
        earlier: null,
        later: null,
        why: `n/a: ${earlier.length} and ${later.length} slices released in the two halves, and at least ${MIN_TREND_ITEMS} are needed in each.`,
      };
    }
    const [a, b] = [round1(median(earlier) as number), round1(median(later) as number)];
    return { ...base, word: trendWord(a, b, 1), earlier: a, later: b, why: null };
  };
  const each = `${TREND_HALF_WEEKS} weeks against the ${TREND_HALF_WEEKS} before`;
  const trends: Trend[] = [
    counted('team-done', 'Slices reaching proved', `slices, ${each}`, teamDone.weeks, 'sum'),
    counted('released', 'Slices released', `slices, ${each}`, released.weeks, 'sum'),
    counted(
      'work-in-progress',
      'Work in progress',
      `slices and defects at the end of a week, on average, ${each}`,
      inFlightAt,
      'mean',
    ),
    counted(
      'ageing',
      `Items in one stage for more than ${SITTING_DAYS} days`,
      `items at the end of a week, on average, ${each}`,
      sittingAt,
      'mean',
    ),
    cycleTrend(),
    counted(
      'defects-raised',
      'Defects raised',
      `defects, ${each}`,
      defectsRaised.weeks,
      'sum',
      defectsRaised.why,
    ),
    counted(
      'went-backwards',
      'Moves backwards',
      `moves to an earlier stage, ${each}`,
      backSeries.weeks,
      'sum',
    ),
  ];

  return {
    zone: FLOW_ZONE,
    since: new Date(from).toISOString(),
    until: new Date(until).toISOString(),
    weeks: starts.map(dateOf),
    historyWeeks,
    throughput: {
      teamDone,
      tasksTeamDone,
      released,
      ...(otherWork.length > 0 ? { otherWorkTeamDone: entries(otherWork, 'proved') } : {}),
    },
    cycleTime: { committedToReleased: committed.all, planningToTeamDone: team.all },
    sliceMeasures: {
      committedToProved: committedToProved.all,
      provedToReleased: provedToReleased.all,
      stockBetween: {
        weeks: starts.map((start, index) => (reached[index] ? stockAt(start + WEEK_MS - 1) : null)),
        now: stockAt(until),
      },
    },
    wip: { columns },
    ageing: {
      items: aged.slice(0, MAX_AGEING_ITEMS),
      notListed: Math.max(0, aged.length - MAX_AGEING_ITEMS),
      over: aged.filter((one) => one.over === true).length,
      stages: stageStays,
    },
    rework: {
      defectsRaised,
      defectsAfterRelease: {
        why: 'n/a: the tracker does not say where a defect was found, so those found after release cannot be told from those found before. Every defect raised is counted instead. It would need a field or a link on the defect that says which release it was found in.',
      },
      wentBackwards: {
        count: wentBack,
        of: inDelivery,
        share,
        why:
          share === null
            ? `n/a: ${noun(inDelivery, 'slice')} in build or beyond in the window, and at least ${MIN_SHARE_ITEMS} are needed for a share.`
            : null,
        weeks: backSeries.weeks,
      },
      reopened: { count: reopened, of: everReleased },
      storiesJoined,
    },
    trends,
  };
}

/** A small seeded generator (mulberry32): the same seed always gives the same numbers. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ForecastSchema = z.strictObject({
  /** Null when there is a forecast; otherwise "n/a: ..." and the reason. */
  why: z.string().max(400).nullable(),
  weeksOfHistory: z.number().int().min(0),
  /** How many slices were released in those weeks: what the rate is made of. */
  released: z.number().int().min(0),
  /**
   * True when fewer than SMALL_SAMPLE_SLICES were released in those weeks: the rate rests on little.
   * Left out where there is no forecast, and in one made before the word existed.
   */
  smallSample: z.boolean().optional(),
  trials: z.number().int().min(0),
  seed: z.number().int(),
  items: z
    .array(
      z.strictObject({
        /** 1 for the next slice, 2 for the one after. */
        position: z.number().int().min(1),
        /** The Sunday by which half of the trials had released this many. */
        p50: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable(),
        /** The Sunday by which 85 in a hundred had. */
        p85: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .nullable(),
        why: z.string().max(200).nullable(),
      }),
    )
    .max(MAX_FORECAST_ITEMS),
});
export type Forecast = z.infer<typeof ForecastSchema>;

export interface ForecastInput {
  /** Slices released in each whole week the history reaches, oldest first. */
  weekly: readonly number[];
  /** How many slices to forecast: the next one, the one after, and so on. */
  count: number;
  /** Now. The first week simulated is the one after the week this falls in. */
  from: Date;
  seed?: number;
  trials?: number;
  horizonWeeks?: number;
}

/**
 * When the next slices are likely to be released, as a range, from the team's own weekly rate.
 *
 * Each trial plays the coming weeks one at a time, each releasing as many slices as one week of the
 * history did, picked at random with every week equally likely. The answer for the nth slice is the
 * end of the week by which half of the trials had released n (the 50% date) and the end of the week
 * by which 85 in a hundred had (the 85% date). The generator is seeded, so the same history gives
 * the same dates. It assumes the coming weeks will be like the ones in the history, and that the
 * slices are much of a size: it knows nothing else about them.
 */
export function forecast(input: ForecastInput): Forecast {
  const seed = input.seed ?? FORECAST_SEED;
  const trials = Math.min(20_000, Math.max(1, Math.floor(input.trials ?? FORECAST_TRIALS)));
  const horizon = Math.min(520, Math.max(1, Math.floor(input.horizonWeeks ?? FORECAST_HORIZON_WEEKS)));
  const weekly = [...input.weekly];
  const released = weekly.reduce((sum, n) => sum + (Number.isInteger(n) && n > 0 ? n : 0), 0);
  const none = (why: string): Forecast => ({
    why,
    weeksOfHistory: weekly.length,
    released,
    trials: 0,
    seed,
    items: [],
  });
  if (weekly.some((n) => !Number.isInteger(n) || n < 0)) {
    return none('n/a: the weekly figures are not whole counts, so nothing can be worked out from them.');
  }
  if (weekly.length < MIN_FORECAST_WEEKS) {
    return none(
      `n/a: ${noun(weekly.length, 'whole week')} of history, and at least ${MIN_FORECAST_WEEKS} are needed for a forecast.`,
    );
  }
  if (weekly.every((n) => n === 0)) {
    return none(
      `n/a: nothing was released in the ${weekly.length} whole weeks of history, so there is no rate to forecast from.`,
    );
  }
  const count = Math.min(
    MAX_FORECAST_ITEMS,
    Math.max(0, Math.floor(Number.isFinite(input.count) ? input.count : 0)),
  );
  const random = mulberry32(seed);
  /** For each position, the week (1 is the first) in which each trial reached it, or past the horizon. */
  const reachedIn: number[][] = Array.from({ length: count }, () => []);
  for (let trial = 0; trial < trials && count > 0; trial += 1) {
    let done = 0;
    let week = 0;
    while (done < count && week < horizon) {
      week += 1;
      const before = done;
      done += weekly[Math.floor(random() * weekly.length)] as number;
      for (let position = before; position < Math.min(done, count); position += 1) {
        reachedIn[position]?.push(week);
      }
    }
    for (let position = done; position < count; position += 1)
      reachedIn[position]?.push(Number.POSITIVE_INFINITY);
  }
  const firstWeek = weekStart(input.from.getTime()) + WEEK_MS;
  const sunday = (week: number): string | null =>
    Number.isFinite(week) ? dateOf(firstWeek + (week - 1) * WEEK_MS + 6 * DAY_MS) : null;
  const at = (weeks: number[], share: number): number =>
    [...weeks].sort((a, b) => a - b)[Math.ceil(share * weeks.length) - 1] ?? Number.POSITIVE_INFINITY;
  return {
    why: null,
    weeksOfHistory: weekly.length,
    released,
    smallSample: released < SMALL_SAMPLE_SLICES,
    trials,
    seed,
    items: reachedIn.map((weeks, index) => {
      const p50 = sunday(at(weeks, 0.5));
      const p85 = sunday(at(weeks, 0.85));
      return {
        position: index + 1,
        p50,
        p85,
        why: p85 === null ? `Not within the horizon: more than ${horizon} weeks away at this rate.` : null,
      };
    }),
  };
}

/**
 * The five DORA measures, each worked out only where its inputs exist. With no source of
 * deployments (`null`) every one is n/a and says what it would need. A slice-level measure may
 * stand beside one, under its own name: it is never shown under the DORA name, because DORA
 * measures deployments and a release is not a deployment.
 */
export function doraMeasures(
  deployments: readonly Deployment[] | null,
  window: { since: Date; until: Date },
): DoraMeasure[] {
  const since = window.since.getTime();
  const until = window.until.getTime();
  const weeks = Math.max(1, (until - since) / WEEK_MS);
  const inWindow = (deployments ?? []).filter((one) => {
    const at = Date.parse(one.at);
    return at >= since && at < until;
  });
  return DORA_MEASURES.map(({ id, name, group, needs, beside }) => {
    const na = (why: string, n = 0): DoraMeasure => ({
      id,
      name,
      group,
      value: null,
      unit: '',
      n,
      why,
      beside,
    });
    if (deployments === null) {
      return na(`n/a: needs ${needs}. No source of deployments is set up: Rangefinder has none yet.`);
    }
    const total = inWindow.length;
    const few = (n: number, least: number, what: string): string =>
      `n/a: needs ${needs}; ${n} ${what} in the window, and at least ${least} are needed.`;
    if (id === 'deployment-frequency') {
      if (total === 0) return na(few(0, 1, 'deployments'));
      return { id, name, group, value: round1(total / weeks), unit: 'a week', n: total, why: null, beside };
    }
    if (id === 'change-lead-time') {
      const leads = inWindow.flatMap((one) =>
        one.changeStartedAt
          .map((started) => days(Date.parse(one.at) - Date.parse(started)))
          .filter((length) => Number.isFinite(length) && length >= 0),
      );
      if (leads.length < MIN_CYCLE_ITEMS)
        return na(few(leads.length, MIN_CYCLE_ITEMS, 'changes with a known start'), leads.length);
      return {
        id,
        name,
        group,
        value: round1(median(leads) as number),
        unit: 'days (median)',
        n: leads.length,
        why: null,
        beside,
      };
    }
    if (id === 'failed-deployment-recovery-time') {
      const hours = inWindow.flatMap((one) => {
        if (one.failed !== true || one.restoredAt === null) return [];
        const length = (Date.parse(one.restoredAt) - Date.parse(one.at)) / (60 * 60 * 1000);
        return Number.isFinite(length) && length >= 0 ? [length] : [];
      });
      if (hours.length < MIN_RECOVERIES)
        return na(
          few(hours.length, MIN_RECOVERIES, 'failed deployments with a known recovery'),
          hours.length,
        );
      return {
        id,
        name,
        group,
        value: round1(median(hours) as number),
        unit: 'hours (median)',
        n: hours.length,
        why: null,
        beside,
      };
    }
    const flag = id === 'change-fail-rate' ? 'failed' : 'rework';
    if (total < MIN_CYCLE_ITEMS) return na(few(total, MIN_CYCLE_ITEMS, 'deployments'), total);
    // One that does not say would have to be guessed either way, so the rate is not given at all.
    if (inWindow.some((one) => one[flag] === null)) {
      return na(`n/a: needs ${needs}; some deployments in the window do not say.`, total);
    }
    const yes = inWindow.filter((one) => one[flag] === true).length;
    return {
      id,
      name,
      group,
      value: Math.round((yes / total) * 100),
      unit: '%',
      n: total,
      why: null,
      beside,
    };
  });
}
