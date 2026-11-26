import { z } from 'zod';
import {
  DoraMeasureSchema,
  FLOW_COLUMNS,
  FlowMeasuresSchema,
  ForecastSchema,
  historySince,
  MAX_FORECAST_ITEMS,
  MAX_HISTORY_WEEKS,
  weekStart,
} from './flow.js';
import { isLinkUrl, LinkUrlSchema } from './slice.js';
import { StageSchema } from './stage.js';

/**
 * The five-part report (the book's chapter 17): delivered, in progress, forecast, decisions needed,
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
  period: z.strictObject({ since: When, until: When }),
  /** The team it is for, or null for every team. */
  team: z.string().max(200).nullable(),
  generatedAt: When,
  delivered: z.strictObject({
    /** Slices released in the period, under their feature's title (null: no feature). */
    groups: z
      .array(z.strictObject({ feature: z.string().max(300).nullable(), lines: Lines }))
      .max(MAX_REPORT_LINES),
    /** With the release module on: released, with a flag not recorded as on for users. Null with it off. */
    notSwitchedOn: Lines.nullable(),
    notes: Notes,
  }),
  inProgress: z.strictObject({ lines: Lines, notes: Notes }),
  forecast: z.strictObject({
    /** What the forecast rests on, in one sentence. */
    basis: z.string().max(600),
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
});
export type Report = z.infer<typeof ReportSchema>;

/** A line the person preparing the report typed themselves. Kept in their page only. */
export interface OwnLine {
  text: string;
}
export type ReportItem = ReportLine | OwnLine;
export const isOwnLine = (item: ReportItem): item is OwnLine => 'text' in item;

/**
 * The period a report covers. Unless a day is chosen: from the start of the last whole week (a
 * Monday, in UTC) to now. Null for a day that is none, is after now, or is further back than the
 * history is ever read.
 */
export function reportPeriod(now: Date, since: string | undefined): { since: Date; until: Date } | null {
  if (since === undefined)
    return { since: new Date(weekStart(now.getTime()) - 7 * 24 * 60 * 60 * 1000), until: now };
  if (!DAY.test(since)) return null;
  const from = new Date(`${since}T00:00:00.000Z`);
  // A day that does not exist is read by the parser as another day, or as none: neither is taken.
  if (Number.isNaN(from.getTime()) || from.toISOString().slice(0, 10) !== since) return null;
  if (from.getTime() > now.getTime()) return null;
  if (from.getTime() < historySince(now, MAX_HISTORY_WEEKS).getTime()) return null;
  return { since: from, until: now };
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

const day = (at: string): string => at.slice(0, 10);

function lineMarkdown(item: ReportItem, withDate: boolean): string {
  // What a person typed is text as well: it is put in as they wrote it, and nothing in it is markup.
  if (isOwnLine(item)) return `- ${mdText(item.text, 1000)}`;
  const { ref } = item;
  let lead = '';
  if (ref) {
    const key = mdText(ref.key, 100);
    // Checked again here, so that a link is never made from anything but a plain https address.
    const linked = ref.url !== null && isLinkUrl(ref.url) && !/[()\s<>]/.test(ref.url);
    // A release is known by its name: its id is the tracker's own and means nothing to a reader.
    lead =
      ref.kind === 'release'
        ? `**Release ${mdText(ref.title, 200)}**: `
        : `**${linked ? `[${key}](${ref.url})` : key}** ${mdText(ref.title, 200)}: `;
  }
  const quoted = item.quoted.map((words) => ` "${mdText(words, MAX_QUOTED)}"`).join('');
  const by = !withDate ? '' : item.by ? ` By ${item.by}.` : ' No date known.';
  return `- ${lead}${item.says}${quoted}${by}`;
}

/** A line as plain words, for a person to change in their page: nothing is escaped, nothing is markup. */
export function linePlain(line: ReportLine, withDate: boolean): string {
  const lead = line.ref
    ? `${line.ref.kind === 'release' ? 'Release ' : `${line.ref.key} `}${line.ref.title}: `
    : '';
  const quoted = line.quoted.map((words) => ` "${words}"`).join('');
  const by = !withDate ? '' : line.by ? ` By ${line.by}.` : ' No date known.';
  return `${lead}${line.says}${quoted}${by}`.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ');
}

const STAGE_NAMES: Record<(typeof FLOW_COLUMNS)[number], string> = {
  ready: 'Ready',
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
  if (report.delivered.groups.length > 0 || report.delivered.notes.length > 0) return null;
  return (report.delivered.notSwitchedOn?.length ?? 0) > 0
    ? 'Nothing released in the period is recorded as switched on for users.'
    : REPORT_EMPTY.delivered;
}

/**
 * The report as Markdown. `own`, when given, holds parts 4 and 5 as the person preparing it left
 * them (lines removed, changed or added in their page): those take the place of the lines made.
 */
export function reportMarkdown(
  report: Report,
  own: { decisionsNeeded?: readonly ReportItem[]; changed?: readonly ReportItem[] } = {},
): string {
  const out: string[] = [];
  const who = report.team === null ? 'every team' : mdText(report.team, 100);
  out.push(`# Report for ${who}: ${day(report.period.since)} to ${day(report.period.until)}`, '');
  out.push(`_${REPORT_BANNER}_`, '');
  const part = (id: keyof typeof REPORT_PARTS): void => {
    out.push(`## ${REPORT_PARTS[id][0]}`, '', REPORT_PARTS[id][1], '');
  };
  const notes = (list: readonly string[]): void => {
    if (list.length === 0) return;
    for (const note of list) out.push(`_${mdText(note, 600)}_`);
    out.push('');
  };
  const lines = (list: readonly ReportItem[], empty: string, withDate = false): void => {
    if (list.length === 0) out.push(empty);
    else for (const item of list) out.push(lineMarkdown(item, withDate));
    out.push('');
  };

  part('delivered');
  const empty = deliveredEmpty(report);
  if (empty !== null) out.push(empty, '');
  for (const group of report.delivered.groups) {
    out.push(`### ${group.feature === null ? 'No feature' : mdText(group.feature, 200)}`, '');
    lines(group.lines, REPORT_EMPTY.delivered);
  }
  if (report.delivered.notSwitchedOn !== null) {
    out.push('### Deployed, not yet switched on', '');
    lines(report.delivered.notSwitchedOn, REPORT_EMPTY.notSwitchedOn);
  }
  notes(report.delivered.notes);

  part('inProgress');
  lines(report.inProgress.lines, REPORT_EMPTY.inProgress);
  notes(report.inProgress.notes);

  part('forecast');
  out.push(report.forecast.why ?? report.forecast.basis, '');
  if (report.forecast.lines.length > 0) lines(report.forecast.lines, '');
  notes(report.forecast.notes);

  part('decisionsNeeded');
  lines(own.decisionsNeeded ?? report.decisionsNeeded.lines, REPORT_EMPTY.decisionsNeeded, true);
  notes(report.decisionsNeeded.notes);

  part('changed');
  lines(own.changed ?? report.changed.lines, REPORT_EMPTY.changed);
  notes(report.changed.notes);

  out.push('## Trends', '');
  if (report.trends.length === 0) out.push('n/a: there is no history to read a trend from.');
  for (const trend of report.trends) out.push(`- ${trend.label}: ${trend.word}. ${trend.says}`);
  out.push('');

  if (report.missing.length > 0) {
    out.push('## What this report could not read', '');
    for (const note of report.missing) out.push(`- ${mdText(note, 600)}`);
    out.push('');
  }
  return `${out.join('\n').trimEnd()}\n`;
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
