import type { Stage } from '@rangefinder-dev/core';
import { z } from 'zod';
import type { JiraServerConfig } from './config.js';

/** One issue as Jira Server shows it, as far as is read: its fields are untrusted text. */
export const IssueSchema = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9_]{1,19}-\d{1,12}$/),
  fields: z.record(z.string(), z.unknown()).default({}),
});
export type Issue = z.infer<typeof IssueSchema>;

export const SearchSchema = z.object({
  startAt: z.number().int().min(0).optional(),
  total: z.number().int().min(0).optional(),
  issues: z.array(IssueSchema).max(1000),
});

export const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export function text(value: unknown, max = 2000): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** The name inside a field that is an object, or the text itself. */
export function named(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const one = value as { name?: unknown; value?: unknown };
    return text(one.value) || text(one.name);
  }
  return '';
}

export function title(issue: Issue): string {
  return text(issue.fields.summary, 1000)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const statusOf = (issue: Issue): string => named(issue.fields.status);
export const typeOf = (issue: Issue): string => named(issue.fields.issuetype);
export const labelsOf = (issue: Issue): string[] =>
  Array.isArray(issue.fields.labels)
    ? issue.fields.labels.filter((l): l is string => typeof l === 'string')
    : [];

export function stageOfStatus(
  config: Pick<JiraServerConfig, 'statusMap'>,
  status: string,
): Stage | undefined {
  for (const [name, stage] of Object.entries(config.statusMap)) if (same(name, status)) return stage;
  return undefined;
}

/** Jira's time ("2026-11-20T10:00:00.000+1100") as an ISO time, or null when it is no time. */
export function isoOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** A string in a query: control characters removed, backslash and quote escaped. */
export const jqlString = (value: string): string =>
  `"${value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')}"`;

/** A repo name in a label: no spaces, and `%` leads the one written out. */
export const encodeRepoLabel = (repo: string): string => repo.replace(/%/g, '%25');
export const decodeRepoLabel = (label: string): string => label.replace(/%25/g, '%');

/**
 * The label that carries a plan's task id. Jira labels may ignore letter case in a query, and the ids here
 * do not, so a capital is written as "~" and the small letter: T1 and t1 stay two tasks.
 */
export const taskLabel = (ref: string): string =>
  `rf-task-${ref.replace(/[A-Z]/g, (c) => `~${c.toLowerCase()}`)}`;

/** A rank as Jira's rank field holds it ("0|hzzzzz:"), or null when it is not that shape. */
export function rankOf(value: unknown): string | null {
  return typeof value === 'string' && /^[0-2]\|[0-9a-z]+:[0-9a-z]*$/.test(value) ? value : null;
}
