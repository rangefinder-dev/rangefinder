import { z } from 'zod';
import {
  type Distribution,
  DoraMeasureSchema,
  FLOW_COLUMNS,
  FlowMeasuresSchema,
  ForecastSchema,
  historySince,
  MAX_FORECAST_ITEMS,
  MAX_HISTORY_WEEKS,
  type WeekSeries,
  weekStart,
} from './flow.js';
import { GateIdSchema, GateWeekSchema } from './gates.js';
import { UndecidedWeekSchema } from './learn.js';
import { ToilWeekSchema } from './operate-items.js';
import { isLinkUrl, LinkUrlSchema } from './slice.js';
import { StageSchema } from './stage.js';

/**
 * The five-part report (the book's chapter 21): delivered, in progress, forecast, decisions needed,
 * what has changed, and a short block of trends. It is the channel for reporting upward, so that
 * the board stays the team's own.
 *
 * Every sentence in it is made by a rule from something read, and says which: no model writes any
 * of it. A line keeps the words Rangefinder made (`says`) apart from the words it was given
 * (`quoted`, and a title), so that the second kind can be shown as text and nothing else.
 *
 * Schemas, and the Markdown, which a browser makes too: a person may change parts 4 and 5 before
 * copying the report, and those changes never leave their page.
 */

/** Said once, on the page, in the report and in the docs. */
export const REPORT_BANNER =
  "These are measures of the team's system. They are not targets, and they are never per person.";

/** What the report is drawn from, said under the time it was read: a generated document names its source. */
export const REPORT_DRAWN_FROM =
  'Drawn from the tracker: its tickets, the history of their status changes, and the notes Rangefinder keeps on them. Nobody writes this by hand, and no copy is kept: an older copy is as old as the time above.';

export const MAX_REPORT_LINES = 60;
export const MAX_REPORT_NOTES = 20;
const MAX_QUOTED = 600;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const ReportRefSchema = z.strictObject({
  /** What the line came from. A slice has a page here; a release has one with the release module on. */
  kind: z.enum(['slice', 'defect', 'release']),
  /** The ticket's key, or the release's id. */
  key: z.string().min(1).max(100),
  /** As the tracker gave it: untrusted text. */
  title: z.string().max(300),
  /** The ticket in the tracker. Only an address that passed the link check. */
  url: LinkUrlSchema.nullable(),
});
export type ReportRef = z.infer<typeof ReportRefSchema>;

export const ReportLineSchema = z.strictObject({
  /** Which rule made the line, so that every sentence can be traced. */
  rule: z.string().min(1).max(60),
  /** The slice, defect or release it came from. Null for a line about a whole column. */
  ref: ReportRefSchema.nullable(),
  /** Rangefinder's own words: fixed phrases, numbers, dates and stage names. */
  says: z.string().max(600),
  /** Words as they were recorded in the tracker: untrusted, shown as text and in quotation marks. */
  quoted: z.array(z.string().max(MAX_QUOTED)).max(6),
  /**
   * Only in part 4: the day by which the decision matters, or null when none is known. Left out
   * everywhere else.
   */
  by: z.string().regex(DAY).nullable().optional(),
});
export type ReportLine = z.infer<typeof ReportLineSchema>;

const Lines = z.array(ReportLineSchema).max(MAX_REPORT_LINES);
/** What a part left out or could not read, as plain sentences. They may quote the tracker: untrusted. */
const Notes = z.array(z.string().max(600)).max(MAX_REPORT_NOTES);
const When = z.iso.datetime();

export const ReportSchema = z.strictObject({
  period: z.strictObject({
    /** The period really covered: from `since` up to, and not including, `until`. */
    since: When,
    until: When,
    /** Set when that is not the period asked for (it began before the history is read): says so. */
    note: z.string().max(400).nullable(),
  }),
  /** The team it is for, or null for every team. */
  team: z.string().max(200).nullable(),
  /**
   * The day a person set for the history to begin (`reporting.historyFrom`), when one is set:
   * nothing before it is counted, and the report says so. Left out where none is.
   */
  historyFrom: z.string().regex(DAY).nullable().optional(),
  /**
   * Set when nothing is known for that team (no ticket carries its name, or the history holds none
   * of its tickets): why. No part then says "nothing" or "none": each says it is not known.
   */
  unknown: z.string().max(600).nullable(),
  generatedAt: When,
  delivered: z.strictObject({
    /** Slices released in the period, under their feature's title (null: no feature). */
    groups: z
      .array(z.strictObject({ feature: z.string().max(300).nullable(), lines: Lines }))
      .max(MAX_REPORT_LINES),
    /** With the release module on: released, with a flag not recorded as on for users. Null with it off. */
    notSwitchedOn: Lines.nullable(),
    /**
     * Released in the period by the history, and no longer in the tracker's list: named by key
     * and date, since that is all that is known of them.
     */
    unlisted: Lines,
    /** Rework in the same period, in one sentence: the book says to show rework beside output. */
    rework: z.string().max(600),
    /** Where rework is known: where to look next if it rises with output. A pointer, not a finding. */
    reworkLook: z.string().max(400).optional(),
    notes: Notes,
  }),
  inProgress: z.strictObject({ lines: Lines, notes: Notes }),
  forecast: z.strictObject({
    /** What the forecast rests on, in one sentence. */
    basis: z.string().max(1200),
    /** Null when there is a forecast; otherwise "n/a: ..." and the reason. */
    why: z.string().max(400).nullable(),
    lines: Lines,
    notes: Notes,
  }),
  decisionsNeeded: z.strictObject({ lines: Lines, notes: Notes }),
  changed: z.strictObject({ lines: Lines, notes: Notes }),
  trends: z
    .array(
      z.strictObject({
        label: z.string().max(120),
        word: z.enum(['rising', 'falling', 'steady', 'n/a']),
        says: z.string().max(600),
      }),
    )
    .max(10),
  /** Whatever could not be read at all: the report says so in its place. */
  missing: Notes,
  /**
   * Only where moves are on: how many moves broke a gate and went ahead with a comment, in each
   * week of the period, by gate. A count for the team: the shape has no place for a person.
   */
  gateComments: z
    .strictObject({
      gates: z.array(z.strictObject({ id: GateIdSchema, name: z.string().min(1).max(100) })).max(20),
      weeks: z.array(GateWeekSchema).max(60),
      notes: Notes,
    })
    .optional(),
  /**
   * Only with the release module on: how many slices were released and not yet decided (no Learn
   * decision) at the end of each week of the period. A count for the team: no place for a person.
   */
  releasedNotDecided: z
    .strictObject({ weeks: z.array(UndecidedWeekSchema).max(60), notes: Notes })
    .optional(),
  /**
   * Only with Operate on where the tracker recognises toil items: how many times toil happened
   * again in each week of the period, as people recorded it. A count: no person and no item.
   */
  toil: z.strictObject({ weeks: z.array(ToilWeekSchema).max(60), notes: Notes }).optional(),
});
export type Report = z.infer<typeof ReportSchema>;

/**
 * A line the person preparing the report typed themselves, or one of the report's whose words they
 * changed: that one keeps the link to the ticket it came from. Kept in their page only.
 */
export interface OwnLine {
  text: string;
  ref?: ReportRef | null;
}
export type ReportItem = ReportLine | OwnLine;
export const isOwnLine = (item: ReportItem): item is OwnLine => 'text' in item;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The period a report covers. Unless a day is chosen it is the last whole week, Monday to Sunday
 * in UTC: a report made on the same weekday each week then never lists a delivery twice, and never
 * misses one. With a day chosen it runs from that day to now. Null for a day that is none, is
 * after now, or is further back than the history is ever read.
 */
export function reportPeriod(now: Date, since: string | undefined): { since: Date; until: Date } | null {
  if (since === undefined) {
    const thisWeek = weekStart(now.getTime());
    return { since: new Date(thisWeek - WEEK_MS), until: new Date(thisWeek) };
  }
  if (!DAY.test(since)) return null;
  const from = new Date(`${since}T00:00:00.000Z`);
  // A day that does not exist is read by the parser as another day, or as none: neither is taken.
  if (Number.isNaN(from.getTime()) || from.toISOString().slice(0, 10) !== since) return null;
  if (from.getTime() > now.getTime()) return null;
  if (from.getTime() < historySince(now, MAX_HISTORY_WEEKS).getTime()) return null;
  return { since: from, until: now };
}

/** Said wherever the history is held to a day a person set after a change to a team. */
export const historyFromSays = (day: string): string =>
  `History before ${day} is ignored (reporting.historyFrom, set after a change to a team): weeks begin on the first Monday on or after it, a slice whose clock began earlier is left out of cycle time, and a forecast rests only on the weeks since.`;

/** The days a period covers, the last of them included: "2026-11-16 to 2026-11-22". */
export function periodDays(period: { since: string; until: string }): string {
  const last = new Date(Math.max(Date.parse(period.since), Date.parse(period.until) - 1));
  return `${period.since.slice(0, 10)} to ${last.toISOString().slice(0, 10)}`;
}

const MAX_MD = 400;

/**
 * Untrusted text as one line that is only ever text in Markdown: control and invisible characters
 * become spaces, and every character that could start markup, a link, a table cell or an HTML tag
 * is escaped. The same rule as the release documents' (a test holds the two together).
 */
export function mdText(text: string, max = MAX_MD): string {
  const line = Array.from(
    text
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, max)
    .join('');
  return line
    .replace(/&/g, '&amp;')
    .replace(/[\\`*_[\]()<>|#~]/g, (c) => `\\${c}`)
    .replace(/:\/\//g, '\\://')
    .replace(/\bwww\./gi, (c) => `${c.slice(0, 3)}\\.`)
    .replace(/@/g, '\\@');
}

/** Untrusted text as one bounded line of plain text: nothing is escaped, because nothing here is markup. */
function plainText(text: string, max = MAX_MD): string {
  return Array.from(
    text
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, max)
    .join('');
}

/** Whether a day by which something matters has passed, as of the day the report was made. */
export const isOverdue = (by: string, generatedAt: string): boolean => by < generatedAt.slice(0, 10);

/**
 * A line's own words as plain text, without the ticket it leads with, for a person to change in
 * their page: nothing is escaped, nothing is markup.
 */
export function linePlain(line: ReportLine, withDate: boolean, generatedAt?: string): string {
  const quoted = line.quoted.map((words) => ` "${words}"`).join('');
  const overdue = line.by && generatedAt !== undefined && isOverdue(line.by, generatedAt) ? ' (overdue)' : '';
  const by = !withDate ? '' : line.by ? ` By ${line.by}${overdue}.` : ' No date known.';
  return `${line.says}${quoted}${by}`.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ');
}

const STAGE_NAMES: Record<(typeof FLOW_COLUMNS)[number], string> = {
  shaping: 'Shaping',
  specifying: 'Specifying',
  ready: 'Planning',
  'in-build': 'In build',
  'in-review': 'In review',
  handover: 'Handover',
  'in-testing': 'In testing',
};

/**
 * One column of the Team board against its limit, in words: the same sentence in the report and
 * on the page. `countBy` is what the board's limits count.
 */
export function columnSays(
  column: {
    stage: (typeof FLOW_COLUMNS)[number];
    count: number;
    limit: number | null;
    state: string;
    defects?: number | undefined;
  },
  countBy: 'task' | 'slice',
): string {
  const one = countBy === 'task' ? 'task' : 'slice';
  const what = `${one}s${(column.defects ?? 0) > 0 ? ' and defects' : ''}`;
  const name = STAGE_NAMES[column.stage];
  if (column.limit === null) {
    if (column.count === 0) return `${name}: none, and no limit.`;
    // One of something is one task, or one defect: never "1 tasks".
    const counted = column.count === 1 ? ((column.defects ?? 0) > 0 ? 'defect' : one) : what;
    return `${name}: ${column.count} ${counted}, and no limit.`;
  }
  const state = column.state === 'over' ? ', over the limit' : column.state === 'at' ? ', at the limit' : '';
  return `${name}: ${column.count} of ${column.limit} ${what}${state}.`;
}

export const REPORT_PARTS = {
  delivered: ['1. Delivered', 'What users can now do that they could not before.'],
  inProgress: ['2. In progress', 'The slices being worked on, against the limits.'],
  forecast: ['3. Forecast', 'A range for what comes next, from the rate the team has actually had.'],
  decisionsNeeded: [
    '4. Decisions needed from you',
    'Each with what it turns on, and the date by which it matters where one is known.',
  ],
  changed: ['5. What has changed', 'Decisions made or reversed in the period, and why.'],
} as const;

/** What parts 4 and 5 say in place of "none" when nothing is known for the team. */
export const REPORT_UNKNOWN = 'Not known for this team.';

/** What a part says when it has no lines. */
export const REPORT_EMPTY = {
  delivered: 'Nothing was released in the period.',
  notSwitchedOn: 'Nothing.',
  inProgress: 'Nothing is being worked on.',
  decisionsNeeded: 'None found.',
  changed: 'Nothing recorded in the period.',
} as const;

/**
 * What part 1 says when it lists no slice as delivered, or null when it should say nothing: where
 * a note already says why the list is short, "nothing was released" would be a guess.
 */
export function deliveredEmpty(report: Report): string | null {
  const { delivered } = report;
  if (delivered.groups.length > 0 || delivered.notes.length > 0 || delivered.unlisted.length > 0) return null;
  return (delivered.notSwitchedOn?.length ?? 0) > 0
    ? 'Nothing released in the period is recorded as switched on for users.'
    : REPORT_EMPTY.delivered;
}

type Own = { decisionsNeeded?: readonly ReportItem[]; changed?: readonly ReportItem[] };

/**
 * The report as text. As Markdown every piece of text from a ticket is escaped so that it is only
 * ever text; as plain text nothing is escaped, because where it is going nothing is markup, and an
 * ampersand should stay an ampersand.
 */
function render(report: Report, own: Own, markdown: boolean): string {
  const text = markdown ? mdText : plainText;
  const bold = (words: string): string => (markdown ? `**${words}**` : words);
  const aside = (words: string): string => (markdown ? `_${words}_` : words);
  const heading = (level: number, words: string): string =>
    markdown ? `${'#'.repeat(level)} ${words}` : words;
  /** The ticket a line leads with: its key (a link, in Markdown, where there is an address) and title. */
  const lead = (ref: ReportRef): { name: string; title: string } => {
    if (ref.kind === 'release') return { name: bold(`Release ${text(ref.title, 200)}`), title: '' };
    const key = text(ref.key, 100);
    // Checked again here, so that a link is never made from anything but a plain https address.
    const linked = markdown && ref.url !== null && isLinkUrl(ref.url) && !/[()\s<>]/.test(ref.url);
    return { name: bold(linked ? `[${key}](${ref.url})` : key), title: text(ref.title, 200) };
  };
  const one = (item: ReportItem, withDate: boolean): string => {
    if (isOwnLine(item)) {
      // What a person typed is text as well. Where it began as a line of the report, it keeps its ticket.
      const words = text(item.text, 1000);
      return item.ref ? `- ${lead(item.ref).name} ${words}` : `- ${words}`;
    }
    const from = item.ref ? lead(item.ref) : null;
    const start = from === null ? '' : `${from.name}${from.title === '' ? '' : ` ${from.title}`}: `;
    const quoted = item.quoted.map((words) => ` "${text(words, MAX_QUOTED)}"`).join('');
    const overdue = item.by && isOverdue(item.by, report.generatedAt) ? ' (overdue)' : '';
    const by = !withDate ? '' : item.by ? ` By ${item.by}${overdue}.` : ' No date known.';
    return `- ${start}${item.says}${quoted}${by}`;
  };

  const out: string[] = [];
  const who = report.team === null ? 'every team' : text(report.team, 100);
  out.push(heading(1, `Report for ${who}: ${periodDays(report.period)}`), '');
  if (report.period.note !== null) out.push(aside(text(report.period.note, 400)), '');
  out.push(aside(REPORT_BANNER), '');
  out.push(aside(`Read at ${report.generatedAt.slice(0, 16).replace('T', ' ')} UTC.`), '');
  out.push(aside(REPORT_DRAWN_FROM), '');
  if (report.historyFrom) out.push(aside(historyFromSays(report.historyFrom)), '');
  const part = (id: keyof typeof REPORT_PARTS): void => {
    out.push(heading(2, REPORT_PARTS[id][0]), '', REPORT_PARTS[id][1], '');
  };
  const notes = (list: readonly string[]): void => {
    if (list.length === 0) return;
    for (const note of list) out.push(aside(text(note, 600)));
    out.push('');
  };
  const lines = (list: readonly ReportItem[], empty: string | null, withDate = false): void => {
    if (list.length === 0) {
      if (empty === null) return;
      out.push(empty);
    } else for (const item of list) out.push(one(item, withDate));
    out.push('');
  };

  part('delivered');
  const empty = deliveredEmpty(report);
  if (empty !== null) out.push(empty, '');
  for (const group of report.delivered.groups) {
    out.push(heading(3, group.feature === null ? 'No feature' : text(group.feature, 200)), '');
    lines(group.lines, null);
  }
  if (report.delivered.notSwitchedOn !== null) {
    out.push(heading(3, 'Deployed, not yet switched on'), '');
    lines(report.delivered.notSwitchedOn, REPORT_EMPTY.notSwitchedOn);
  }
  if (report.delivered.unlisted.length > 0) {
    out.push(heading(3, 'Released, and no longer listed by the tracker'), '');
    lines(report.delivered.unlisted, null);
  }
  out.push(report.delivered.rework, '');
  if (report.delivered.reworkLook) out.push(report.delivered.reworkLook, '');
  notes(report.delivered.notes);

  part('inProgress');
  lines(report.inProgress.lines, report.inProgress.notes.length > 0 ? null : REPORT_EMPTY.inProgress);
  notes(report.inProgress.notes);

  part('forecast');
  out.push(report.forecast.why ?? report.forecast.basis, '');
  lines(report.forecast.lines, null);
  notes(report.forecast.notes);

  part('decisionsNeeded');
  lines(
    own.decisionsNeeded ?? report.decisionsNeeded.lines,
    report.unknown === null ? REPORT_EMPTY.decisionsNeeded : REPORT_UNKNOWN,
    true,
  );
  notes(report.decisionsNeeded.notes);

  part('changed');
  lines(own.changed ?? report.changed.lines, report.unknown === null ? REPORT_EMPTY.changed : REPORT_UNKNOWN);
  notes(report.changed.notes);

  if (report.gateComments) {
    const { gates, weeks, notes: said } = report.gateComments;
    out.push(heading(2, 'Gate comments'), '');
    out.push(
      'Moves that broke a gate and went ahead with a comment, by week and by gate. A count for the team, never by person.',
      '',
    );
    for (const week of weeks) {
      const counted = gates.flatMap((gate) => {
        const count = week.counts[gate.id] ?? 0;
        return count > 0 ? [`${text(gate.name, 100)} ${count}`] : [];
      });
      out.push(`- Week of ${week.week}: ${counted.length === 0 ? 'none' : counted.join(', ')}.`);
    }
    out.push('');
    // The trend of moves into a full column, said in words: advice only, and by week, never by person.
    if (gates.some((gate) => gate.id === 'column-limit')) {
      const each = weeks.map((week) => `${week.week} ${week.counts['column-limit'] ?? (0 || 'none')}`);
      out.push(
        `Moves past a column limit, by week: ${each.join(', ')}. Repeated overruns are a trend to look at, not a reason to raise a limit.`,
        '',
      );
    }
    notes(said);
  }

  if (report.releasedNotDecided) {
    out.push(heading(2, 'Released and not decided'), '');
    out.push(
      'Slices in Released with no Learn decision (continue, change or stop), at the end of each week. Released is not done. A count for the team, never by person.',
      '',
    );
    for (const week of report.releasedNotDecided.weeks) out.push(`- Week of ${week.week}: ${week.count}.`);
    out.push('');
    notes(report.releasedNotDecided.notes);
  }

  if (report.toil) {
    out.push(heading(2, 'Toil'), '');
    const weeks = report.toil.weeks.map((week) => `week of ${week.week}: ${week.count}`);
    out.push(
      `- Toil occurrences per week: ${weeks.length === 0 ? 'no week of the period was counted' : weeks.join('; ')}.`,
      '',
    );
    notes(report.toil.notes);
  }

  out.push(heading(2, 'Trends'), '');
  if (report.trends.length === 0) out.push('n/a: there is no history to read a trend from.');
  for (const trend of report.trends) out.push(`- ${trend.label}: ${trend.word}. ${trend.says}`);
  out.push('');

  if (report.missing.length > 0) {
    out.push(heading(2, 'What this report could not read'), '');
    for (const note of report.missing) out.push(`- ${text(note, 600)}`);
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

/**
 * The report as Markdown. `own`, when given, holds parts 4 and 5 as the person preparing it left
 * them (lines removed, changed or added in their page): those take the place of the lines made.
 */
export function reportMarkdown(report: Report, own: Own = {}): string {
  return render(report, own, true);
}

/** The same report as plain text, for where Markdown would arrive as stray marks and entities. */
export function reportPlain(report: Report, own: Own = {}): string {
  return render(report, own, false);
}

/** The columns of the Team board, for a report's part 2: the same five the flow measures use. */
export const REPORT_COLUMNS = FLOW_COLUMNS;

// --- the HTTP contract ---

/** One column of the Team board as it stands now, counted by the board's own rule. */
export const FlowColumnNowSchema = z.strictObject({
  stage: z.enum(FLOW_COLUMNS),
  count: z.number().int().min(0),
  limit: z.number().int().min(1).nullable(),
  state: z.enum(['under', 'at', 'over']),
  defects: z.number().int().min(1).optional(),
});
export type FlowColumnNow = z.infer<typeof FlowColumnNowSchema>;

/** The flow measures for one team, or for every team. Nothing in it names a person. */
export const FlowResponseSchema = z.strictObject({
  team: z.string().max(200).nullable(),
  generatedAt: When,
  /** The day set for the history to begin (`reporting.historyFrom`), stated beside the measures. Left out where none is. */
  historyFrom: z.string().regex(DAY).nullable().optional(),
  /** Null when the history could not be read: `missing` then says so. */
  flow: FlowMeasuresSchema.nullable(),
  /** The Team board's counts now. Null when they could not be read. */
  columns: z.array(FlowColumnNowSchema).max(FLOW_COLUMNS.length).nullable(),
  /** What the board's limits count. */
  countBy: z.enum(['task', 'slice']),
  dora: z.array(DoraMeasureSchema).max(5),
  /** Null when there is no history to forecast from. */
  forecast: ForecastSchema.nullable(),
  /** The slices the forecast is for, in the order it takes them. Titles are untrusted. */
  queue: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(100),
        title: z.string().max(300),
        stage: StageSchema,
        url: LinkUrlSchema.nullable(),
      }),
    )
    .max(MAX_FORECAST_ITEMS),
  /** What makes the measures less than whole. They may quote the tracker: untrusted. */
  notes: Notes,
  /** What could not be read at all. */
  missing: Notes,
});
export type FlowResponse = z.infer<typeof FlowResponseSchema>;

export const ReportResponseSchema = z.strictObject({ report: ReportSchema });
export type ReportResponse = z.infer<typeof ReportResponseSchema>;

/** A weekly figure, with what was left out of it said beside it. */
const weekly = (series: WeekSeries, entered = ''): string => {
  if (series.why !== null) return series.why;
  const left =
    series.leftOut > 0 && entered !== ''
      ? ` ${series.leftOut} not counted: created already at or past ${entered}, so ${series.leftOut === 1 ? 'its history shows' : 'their histories show'} no entry.`
      : '';
  return `${series.weeks.map((n) => n ?? '-').join(', ')} (${series.total} in all).${left}`;
};
const spread = (stat: Distribution): string =>
  stat.median === null || stat.p85 === null
    ? (stat.why ?? 'n/a')
    : `median ${stat.median} days, 85th percentile ${stat.p85} days, from ${stat.n} ${stat.n === 1 ? 'slice' : 'slices'}.${stat.leftOut ? ` ${stat.leftOut}` : ''}`;

/** The measures in words. Every figure says what it rests on, or says n/a and why. */
export function formatFlow(data: FlowResponse): string[] {
  const out = [
    REPORT_BANNER,
    `Read at ${data.generatedAt.slice(0, 16).replace('T', ' ')} UTC.`,
    ...(data.historyFrom ? [historyFromSays(data.historyFrom)] : []),
    '',
  ];
  const { flow } = data;
  if (flow === null) out.push('The flow measures are n/a: there is no history to work them out from.', '');
  else {
    out.push(
      `${flow.historyWeeks} of ${flow.weeks.length} whole weeks of history, from the week starting ${flow.weeks[0] ?? '-'}. Weeks are Monday to Sunday in UTC; "-" is a week the history does not reach.`,
      '',
      // What weakens the figures is said with them, before the first of them.
      ...(data.notes.length > 0
        ? ['The figures below are weakened by this:', ...data.notes.map((note) => `  ${note}`), '']
        : []),
      `Slices reaching proved each week (the team's throughput): ${weekly(flow.throughput.teamDone, 'proved')}`,
      `Tasks reaching proved each week: ${weekly(flow.throughput.tasksTeamDone, 'proved')}`,
      `Slices released each week (the slice's own measure): ${weekly(flow.throughput.released, 'released')}`,
      '',
      `The team's cycle time, planning to proved: ${spread(flow.cycleTime.planningToTeamDone)}`,
      `The slice's cycle time, committed to released: ${spread(flow.cycleTime.committedToReleased)}`,
      ...(flow.sliceMeasures
        ? [
            `The slice's cycle time, committed to proved: ${spread(flow.sliceMeasures.committedToProved)}`,
            `The slice's cycle time, proved to released: ${spread(flow.sliceMeasures.provedToReleased)}`,
            `Slices proved or deployed and not yet released: ${flow.sliceMeasures.stockBetween.now}`,
          ]
        : []),
      '',
    );
  }
  out.push('Work in progress now:');
  if (data.columns === null) out.push('  n/a: the Team board could not be read.');
  for (const column of data.columns ?? []) out.push(`  ${columnSays(column, data.countBy)}`);
  out.push('');
  if (flow !== null) {
    out.push(
      `Ageing: ${flow.ageing.items.length + flow.ageing.notListed} in flight, ${flow.ageing.over} longer in their stage than 85 in a hundred finished stays there.`,
    );
    for (const item of flow.ageing.items.filter((one) => one.over === true).slice(0, 10)) {
      out.push(`  ${item.key}: ${item.days} days (85th percentile ${item.p85}).`);
    }
    const back = flow.rework.wentBackwards;
    out.push(
      '',
      `Defects raised each week: ${weekly(flow.rework.defectsRaised)}`,
      `Defects found after release: ${flow.rework.defectsAfterRelease.why}`,
      `Slices that went back to an earlier stage after build began: ${back.count} of ${back.of}${back.share === null ? `. ${back.why ?? ''}` : ` (${Math.round(back.share * 100)}%).`}`,
      `Slices reopened after release: ${flow.rework.reopened.count} of ${flow.rework.reopened.of} the history knows to have been released.`,
      '',
      'Trends:',
    );
    for (const trend of flow.trends) {
      out.push(
        `  ${trend.label}: ${trend.word === 'n/a' ? (trend.why ?? 'n/a') : `${trend.word}. ${trend.earlier} then ${trend.later}: ${trend.unit}.`}`,
      );
    }
    out.push('');
  }
  out.push('The DORA measures (of deployments, which a release is not):');
  for (const measure of data.dora) {
    out.push(
      `  ${measure.name}: ${measure.value === null ? (measure.why ?? 'n/a') : `${measure.value} ${measure.unit}, from ${measure.n}`} ${measure.beside}`,
    );
  }
  out.push('');
  const { forecast } = data;
  if (forecast === null) out.push('Forecast: n/a: there is no history to forecast from.');
  else if (forecast.why !== null) out.push(`Forecast: ${forecast.why}`);
  else {
    out.push(
      `Forecast: from the slices released in each of the last ${forecast.weeksOfHistory} whole weeks (${forecast.released} in all), by ${forecast.trials} seeded trials. Each date is the end of a week.`,
      `Whose rate: ${data.team === null ? "every team's weeks added together" : `the ${data.team} team's own weeks`}.`,
      ...(forecast.smallSample === true
        ? [
            `Small sample: only ${forecast.released} ${forecast.released === 1 ? 'slice was' : 'slices were'} released in these ${forecast.weeksOfHistory} weeks, which is too few to read a narrow range from: read the range as wide, and do not plan to its first date.`,
          ]
        : []),
    );
    data.queue.forEach((slice, index) => {
      const item = forecast.items[index];
      out.push(`  ${slice.key}: 50% by ${item?.p50 ?? 'n/a'}, 85% by ${item?.p85 ?? 'n/a'}.`);
    });
  }
  return out;
}
