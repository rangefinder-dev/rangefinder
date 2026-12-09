import { z } from 'zod';
import {
  DistributionSchema,
  type FlowColumn,
  flowMeasures,
  historyEnteredAt,
  MIN_SHARE_ITEMS,
  type StageHistory,
  weekStart,
} from './flow.js';
import { mdText } from './report.js';

/**
 * The six-week checkpoint (the book's chapter 25): the flow figures for the six whole weeks from
 * the day a team began to use the book's way, beside the six before. Report only: it gives no
 * score, no verdict and no target, and it never goes by person. A figure that is not known says
 * n/a and why; it is never nought.
 *
 * It is worked out from the history alone, by the same measures the Reporting page gives.
 */

export const CHECKPOINT_WEEKS = 6;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const When = z.iso.datetime();
const noun = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The checkpoint's four questions, for people to talk through. Nothing records an answer or scores one. */
export const CHECKPOINT_QUESTIONS = [
  'Are tickets clearer than they were?',
  'Is assembling a deployment quicker?',
  'Has the time to finish a slice changed?',
  'Is anything worse?',
] as const;

const NullableCount = z.number().int().min(0).nullable();

export const CheckpointFiguresSchema = z.strictObject({
  /** Slices that entered proved: the team's throughput. */
  throughput: z.strictObject({ total: NullableCount, why: z.string().max(400).nullable() }),
  /** Days from planning to proved: the team's cycle time. */
  cycleTime: DistributionSchema,
  /** Weeks in which a column ended the week over its limit, of the weeks known. */
  wipOverLimit: z.strictObject({
    weeks: NullableCount,
    of: NullableCount,
    why: z.string().max(400).nullable(),
  }),
  rework: z.strictObject({
    /** Slices that went back to an earlier stage after build began, of those in build or beyond. */
    wentBack: z.strictObject({
      count: z.number().int().min(0),
      of: z.number().int().min(0),
      why: z.string().max(400).nullable(),
    }),
    reopened: z.strictObject({ count: z.number().int().min(0), of: z.number().int().min(0) }),
  }),
  defectsRaised: z.strictObject({ total: NullableCount, why: z.string().max(400).nullable() }),
  /** Always n/a today: the tracker does not say where a defect was found. */
  defectsAfterRelease: z.strictObject({ why: z.string().max(400) }),
  /** Defects among what reached proved, where there are enough to give a share. */
  unplanned: z.strictObject({
    defects: NullableCount,
    of: NullableCount,
    share: z.number().min(0).max(1).nullable(),
    why: z.string().max(400).nullable(),
  }),
});
export type CheckpointFigures = z.infer<typeof CheckpointFiguresSchema>;

const PeriodSchema = z.strictObject({
  /** The six whole weeks: from `since` up to, and not including, `until`. */
  since: When,
  until: When,
  /** Null when there are figures; otherwise "n/a: ..." and the reason none can be given. */
  why: z.string().max(600).nullable(),
  figures: CheckpointFiguresSchema.nullable(),
});

export const CheckpointSchema = z.strictObject({
  /** The day asked for. */
  adoption: z.string().regex(DAY),
  /** The first day of the six weeks: the first Monday on or after it. */
  first: z.string().regex(DAY),
  before: PeriodSchema,
  after: PeriodSchema,
  /** The four questions, for people. */
  questions: z.array(z.string().max(200)).length(4),
  notes: z.array(z.string().max(600)).max(8),
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;

export interface CheckpointInput {
  history: readonly StageHistory[];
  /** The day the team began, YYYY-MM-DD. */
  adoption: string;
  now: Date;
  limits: Readonly<Partial<Record<FlowColumn, number | null>>>;
  countBy: 'task' | 'slice';
  defectsRead: boolean;
  /** From when the history was read: weeks before it cannot be known. */
  readSince: Date;
  /** The day set for the history to begin (`reporting.historyFrom`): nothing earlier is counted. */
  historyFrom?: Date | null | undefined;
}

/** The first Monday on or after a day. */
function firstMonday(ms: number): number {
  const monday = weekStart(ms);
  return monday === ms ? monday : monday + WEEK_MS;
}

/** The figures for one period of six whole weeks, worked out as the Reporting page works them. */
function figuresFor(input: CheckpointInput, from: number, to: number): CheckpointFigures {
  const flow = flowMeasures({
    history: input.history,
    since: new Date(from),
    now: new Date(to),
    limits: input.limits,
    countBy: input.countBy,
    defectsRead: input.defectsRead,
    ...(input.historyFrom ? { notBefore: input.historyFrom } : {}),
  });
  const done = flow.throughput.teamDone;

  // Weeks over a limit, where the limit counts what the history holds.
  const limited = flow.wip.columns.filter((column) => column.limit !== null);
  const comparable = limited.filter((column) => column.comparable);
  let wipOverLimit: CheckpointFigures['wipOverLimit'];
  if (limited.length === 0) {
    wipOverLimit = { weeks: null, of: null, why: 'n/a: no column has a limit, so no week can be over one.' };
  } else if (comparable.length === 0) {
    wipOverLimit = {
      weeks: null,
      of: null,
      why: 'n/a: board.countBy is task, so the limit counts tasks, and the history is of slices and defects: the weekly counts are not held against it.',
    };
  } else {
    const known = flow.weeks
      .map((_, index) => comparable.some((column) => column.weeks[index] !== null))
      .filter(Boolean).length;
    const over = flow.weeks.filter((_, index) =>
      comparable.some((column) => {
        const count = column.weeks[index];
        return count !== null && count !== undefined && column.limit !== null && count > column.limit;
      }),
    ).length;
    wipOverLimit =
      known === 0
        ? { weeks: null, of: null, why: 'n/a: the history does not reach any of these weeks.' }
        : { weeks: over, of: known, why: null };
  }

  // The unplanned share: defects among the slices and defects that entered proved in the period.
  const reached = input.history.filter((item) => {
    if (item.kind !== 'slice' && item.kind !== 'defect') return false;
    const at = historyEnteredAt(item, 'proved');
    return at !== null && at >= from && at < to && (!input.historyFrom || at >= input.historyFrom.getTime());
  });
  const defects = reached.filter((item) => item.kind === 'defect').length;
  let unplanned: CheckpointFigures['unplanned'];
  if (!input.defectsRead) {
    unplanned = {
      defects: null,
      of: null,
      share: null,
      why: 'n/a: this tracker reads no defects, so unplanned work cannot be told from planned.',
    };
  } else if (flow.historyWeeks === 0) {
    unplanned = { defects: null, of: null, share: null, why: 'n/a: the history does not reach these weeks.' };
  } else {
    unplanned = {
      defects,
      of: reached.length,
      share: reached.length >= MIN_SHARE_ITEMS ? Math.round((defects / reached.length) * 100) / 100 : null,
      why:
        reached.length >= MIN_SHARE_ITEMS
          ? null
          : `n/a: ${noun(reached.length, 'slice or defect')} reached proved, and at least ${MIN_SHARE_ITEMS} are needed for a share.`,
    };
  }

  return {
    throughput: { total: done.total, why: done.why },
    cycleTime: flow.cycleTime.planningToTeamDone,
    wipOverLimit,
    rework: {
      wentBack: {
        count: flow.rework.wentBackwards.count,
        of: flow.rework.wentBackwards.of,
        why: flow.rework.wentBackwards.why,
      },
      reopened: { count: flow.rework.reopened.count, of: flow.rework.reopened.of },
    },
    defectsRaised: { total: flow.rework.defectsRaised.total, why: flow.rework.defectsRaised.why },
    defectsAfterRelease: { why: flow.rework.defectsAfterRelease.why },
    unplanned,
  };
}

/**
 * The checkpoint: the six whole weeks from the adoption day (the first Monday on or after it)
 * beside the six whole weeks before. The six after are n/a until they have all passed; the six
 * before are n/a where the history does not reach back so far, or is set to begin later.
 */
export function checkpointView(input: CheckpointInput): Checkpoint {
  const start = firstMonday(Date.parse(`${input.adoption}T00:00:00.000Z`));
  const length = CHECKPOINT_WEEKS * WEEK_MS;
  const until = weekStart(input.now.getTime());
  const period = (from: number, to: number, kind: 'before' | 'after') => {
    const since = new Date(from).toISOString();
    const end = new Date(to).toISOString();
    const na = (why: string) => ({ since, until: end, why, figures: null });
    if (input.historyFrom && input.historyFrom.getTime() > from) {
      return na(
        `n/a: reporting.historyFrom is ${dayOf(input.historyFrom.getTime())}, after the six weeks ${kind === 'before' ? 'before' : 'from the adoption day'} begin on ${dayOf(from)}: the history before it is ignored.`,
      );
    }
    if (to > until) {
      const passed = Math.max(0, Math.min(CHECKPOINT_WEEKS, Math.floor((until - from) / WEEK_MS)));
      return na(
        `n/a: the six weeks from ${dayOf(from)} end on ${dayOf(to - 1)}, and ${passed} of the ${CHECKPOINT_WEEKS} whole weeks have passed. Run it again then.`,
      );
    }
    if (input.readSince.getTime() > from) {
      return na(
        `n/a: the history is read from ${dayOf(input.readSince.getTime())}, and the six weeks ${kind === 'before' ? 'before' : 'from the adoption day'} begin on ${dayOf(from)}: it does not reach back so far.`,
      );
    }
    return { since, until: end, why: null, figures: figuresFor(input, from, to) };
  };
  return {
    adoption: input.adoption,
    first: dayOf(start),
    before: period(start - length, start, 'before'),
    after: period(start, start + length, 'after'),
    questions: [...CHECKPOINT_QUESTIONS],
    notes: [
      'Weeks are Monday to Sunday in UTC; the six weeks begin on the first Monday on or after the day given. Each figure is worked out as the Reporting page works it, from the history of the tracker, and each says n/a where it is not known.',
      'The four questions are for people to talk through. Nothing here grades them, records an answer, or sets a target, and nothing is counted by person.',
    ],
  };
}

const cell = (value: string | null): string => value ?? 'n/a';
const spread = (stat: z.infer<typeof DistributionSchema>): string | null =>
  stat.median === null || stat.p85 === null
    ? null
    : `median ${stat.median} days, 85th percentile ${stat.p85} days (${noun(stat.n, 'slice')})`;

export interface CheckpointRow {
  name: string;
  before: string;
  after: string;
}

/** The table's rows, and every reason a cell says n/a, each once: the page and the Markdown both read this. */
export function checkpointRows(checkpoint: Checkpoint): { rows: CheckpointRow[]; whys: string[] } {
  const whys: string[] = [];
  const say = (why: string | null): void => {
    if (why !== null && !whys.includes(why)) whys.push(why);
  };
  const row = (
    name: string,
    pick: (figures: CheckpointFigures) => { value: string | null; why: string | null },
  ): CheckpointRow => {
    const side = (period: Checkpoint['before']): string => {
      if (period.figures === null) {
        say(period.why);
        return 'n/a';
      }
      const got = pick(period.figures);
      if (got.value === null) say(got.why);
      return cell(got.value);
    };
    return { name, before: side(checkpoint.before), after: side(checkpoint.after) };
  };
  const rows = [
    row('Slices reaching proved', (f) => ({
      value: f.throughput.total === null ? null : String(f.throughput.total),
      why: f.throughput.why,
    })),
    row('Cycle time, planning to proved', (f) => ({ value: spread(f.cycleTime), why: f.cycleTime.why })),
    row('Weeks a column ended over its limit', (f) => ({
      value: f.wipOverLimit.weeks === null ? null : `${f.wipOverLimit.weeks} of ${f.wipOverLimit.of}`,
      why: f.wipOverLimit.why,
    })),
    row('Slices that went back to an earlier stage after build began', (f) => ({
      value: `${f.rework.wentBack.count} of ${f.rework.wentBack.of}`,
      why: null,
    })),
    row('Slices reopened after release', (f) => ({
      value: `${f.rework.reopened.count} of ${f.rework.reopened.of} known to have been released`,
      why: null,
    })),
    row('Defects raised', (f) => ({
      value: f.defectsRaised.total === null ? null : String(f.defectsRaised.total),
      why: f.defectsRaised.why,
    })),
    row('Defects found after release', (f) => ({ value: null, why: f.defectsAfterRelease.why })),
    row('Unplanned share: defects among what reached proved', (f) => ({
      value:
        f.unplanned.share === null || f.unplanned.defects === null
          ? null
          : `${Math.round(f.unplanned.share * 100)}% (${f.unplanned.defects} of ${f.unplanned.of})`,
      why: f.unplanned.why,
    })),
  ];
  return { rows, whys };
}

/** The checkpoint as Markdown to paste: two columns, n/a where unknown with its reasons beneath, and the questions. */
export function checkpointMarkdown(checkpoint: Checkpoint, team: string | null): string {
  const who = team === null ? 'every team' : mdText(team, 100);
  const { rows, whys } = checkpointRows(checkpoint);
  const out = [
    `# Six-week checkpoint for ${who}: from ${checkpoint.first}`,
    '',
    `_The six weeks from ${checkpoint.first}, beside the six before. Report only: no score, no target, and never per person._`,
    '',
    `| Measure | Six weeks before (${checkpoint.before.since.slice(0, 10)} to ${new Date(Date.parse(checkpoint.before.until) - 1).toISOString().slice(0, 10)}) | Six weeks from ${checkpoint.first} |`,
    '| :-- | :-- | :-- |',
    ...rows.map((one) => `| ${one.name} | ${one.before} | ${one.after} |`),
    '',
  ];
  for (const why of whys) out.push(`- ${mdText(why, 600)}`);
  if (whys.length > 0) out.push('');
  out.push('## For the team to talk through', '');
  for (const question of checkpoint.questions) out.push(`- ${question}`);
  out.push('', ...checkpoint.notes.map((note) => `_${mdText(note, 600)}_`), '');
  return `${out.join('\n').trimEnd()}\n`;
}

/** What the checkpoint route gives: the checkpoint, or null with what is missing and why. */
export const CheckpointResponseSchema = z.strictObject({
  team: z.string().max(200).nullable(),
  generatedAt: When,
  /** Echoes the setting that begins the history, where there is one. */
  historyFrom: z.string().regex(DAY).optional(),
  checkpoint: CheckpointSchema.nullable(),
  missing: z.array(z.string().max(600)).max(8),
});
export type CheckpointResponse = z.infer<typeof CheckpointResponseSchema>;
