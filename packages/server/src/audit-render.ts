import { AUDIT_KINDS, type AuditFinding, type AuditKind, type AuditReport } from '@rangefinder-dev/core';
import { plainLine } from './audit.js';

/** No line of the text report is longer than this, whatever a ticket holds. */
const MAX_LINE = 200;
const MAX_TITLE_SHOWN = 80;

const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

function meanings(t: AuditReport['searched']['thresholds']): Record<AuditKind, string> {
  return {
    merged_but_open: `every pull request found was merged ${t.mergedButOpenDays} days ago or more, and the ticket is not yet ready for release`,
    no_activity: `not updated for ${t.noActivityDays} days or more`,
    started_no_code: `in build or in review, not updated for ${t.startedNoCodeDays} days or more, and no pull request found`,
    tasks_done_slice_open: 'every task is ready for release or beyond, and the slice is behind them',
    no_feature: 'a slice with no feature',
    same_title: 'slices with the same title',
    feature_all_idle: 'a feature all of whose slices in flight have had no activity',
  };
}

const NOTHING_CHANGED =
  'Nothing was changed: these are things worth a look, each with the facts behind it, and people decide.';

/** What was and was not read, as sentences both the text and the Markdown use. */
function readLines({ searched }: AuditReport): string[] {
  const { slicesSearched: yes, slicesNotSearched: no } = searched;
  const sourceControl = {
    searched: `Source control: pull requests were looked for in ${many(searched.repos.length, 'repo')}; ${many(yes, 'slice was', 'slices were')} checked against them and ${no} ${no === 1 ? 'was' : 'were'} not.`,
    off: 'Source control: switched off for this run, so no ticket was checked against pull requests.',
    'not-configured': 'Source control: none is configured, so no ticket was checked against pull requests.',
    unavailable: 'Source control: could not be reached, so no ticket was checked against pull requests.',
  }[searched.sourceControl];
  const t = searched.thresholds;
  return [
    `Tracker: ${many(searched.slices, 'slice')}, ${many(searched.tasks, 'task')} and ${many(searched.features, 'feature')} read for ${searched.team === null ? 'every team' : `team ${plainLine(searched.team, 60)}`}, backlog included.`,
    sourceControl,
    `Thresholds: merged for ${t.mergedButOpenDays} days, no activity for ${t.noActivityDays} days, started for ${t.startedNoCodeDays} days.`,
  ];
}

const total = (report: AuditReport): number => report.findings.length;

/** The report as lines for a terminal. Every line is plain, single and bounded. */
export function formatAuditText(report: AuditReport): string[] {
  const line = (text: string) => plainLine(text, MAX_LINE);
  const width = Math.max(...AUDIT_KINDS.map((kind) => kind.length));
  const out = [
    line(`Audit as of ${report.asOf.slice(0, 10)}. ${NOTHING_CHANGED}`),
    '',
    'Findings by kind',
    ...AUDIT_KINDS.map((kind) => `  ${kind.padEnd(width)}  ${report.counts[kind]}`),
    `  ${'total'.padEnd(width)}  ${total(report)}`,
    '',
    'What was read',
    ...readLines(report).map((text) => `  ${line(text)}`),
    ...report.searched.notes.map((note) => `  ${plainLine(`Note: ${note}`, MAX_LINE - 2)}`),
  ];
  if (total(report) === 0) return [...out, '', 'No findings.'];
  const what = meanings(report.searched.thresholds);
  for (const kind of AUDIT_KINDS) {
    const findings = report.findings.filter((finding) => finding.kind === kind);
    if (findings.length === 0) continue;
    out.push('', line(`${kind} (${findings.length}): ${what[kind]}`));
    for (const f of findings) {
      const head = [f.key, f.stage ?? 'feature', ...(f.status ? [f.status] : [])].join('  ');
      // Already plain; only cut, so the columns keep their spacing.
      out.push(
        Array.from(`  ${head}  ${plainLine(f.title, MAX_TITLE_SHOWN)}`)
          .slice(0, MAX_LINE)
          .join(''),
      );
      out.push(`    ${plainLine(`${f.evidence} ${f.suggestion}`, MAX_LINE - 4)}`);
    }
  }
  return out;
}

/**
 * One cell, by RFC 4180. A cell a spreadsheet would read as a formula (one starting with `=`, `+`,
 * `-`, `@`, a tab or a carriage return) is given a leading single quote first, so opening the file
 * never runs anything a ticket's author wrote.
 */
export function csvCell(value: string): string {
  const guarded = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

const CSV_HEADER = [
  'kind',
  'key',
  'title',
  'url',
  'stage',
  'status',
  'updated_at',
  'feature_key',
  'feature_title',
  'evidence',
  'suggestion',
];

/** One row per finding under a header row, lines ended as RFC 4180 has them. */
export function auditCsv(report: AuditReport): string {
  const row = (f: AuditFinding): string[] => [
    f.kind,
    f.key,
    f.title,
    f.url ?? '',
    f.stage ?? '',
    f.status ?? '',
    f.updatedAt ?? '',
    f.feature?.key ?? '',
    f.feature?.title ?? '',
    f.evidence,
    f.suggestion,
  ];
  return [CSV_HEADER, ...report.findings.map(row)]
    .map((cells) => `${cells.map(csvCell).join(',')}\r\n`)
    .join('');
}

/**
 * Text from a ticket as plain Markdown text: nothing in it becomes a link, an image, markup or a
 * table cell. An address is broken at its colon so that a viewer does not link it either.
 */
function md(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/[\\`*_[\](){}<>|~#!]/g, '\\$&')
    .replace(/:\/\//g, '\\://')
    .replace(/www\./gi, 'www\\.');
}

/** A link only to an address already checked as safe to link, and that cannot end the link early. */
function mdKey(f: AuditFinding): string {
  return f.url !== null && !/[<>\s\\]/.test(f.url) ? `[${md(f.key)}](<${f.url}>)` : md(f.key);
}

/** The same summary and findings as readable Markdown. */
export function auditMarkdown(report: AuditReport): string {
  const what = meanings(report.searched.thresholds);
  const out = [
    `# Rangefinder audit, ${report.asOf.slice(0, 10)}`,
    '',
    NOTHING_CHANGED,
    '',
    "This file names real tickets. Treat it as the team's own data.",
    '',
    '## Findings by kind',
    '',
    '| Kind | Findings | Meaning |',
    '| --- | --- | --- |',
    ...AUDIT_KINDS.map((kind) => `| \`${kind}\` | ${report.counts[kind]} | ${md(what[kind])} |`),
    `| total | ${total(report)} | |`,
    '',
    '## What was read',
    '',
    ...readLines(report).map((text) => `- ${md(text)}`),
    ...report.searched.notes.map((note) => `- Note: ${md(note)}`),
  ];
  if (total(report) === 0) out.push('', 'No findings.');
  for (const kind of AUDIT_KINDS) {
    const findings = report.findings.filter((finding) => finding.kind === kind);
    if (findings.length === 0) continue;
    out.push('', `## \`${kind}\` (${findings.length})`, '', `Each of these: ${md(what[kind])}.`, '');
    for (const f of findings) {
      const about = [f.stage ?? 'feature', ...(f.status ? [md(f.status)] : [])].join(', ');
      out.push(`- ${mdKey(f)} (${about}): ${md(f.title)}  `, `  ${md(f.evidence)} ${md(f.suggestion)}`);
    }
  }
  return `${out.join('\n')}\n`;
}
