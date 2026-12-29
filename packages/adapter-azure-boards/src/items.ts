import type { Stage } from '@rangefinder-dev/core';
import { z } from 'zod';
import type { AzureBoardsConfig } from './config.js';

/** One work item as Azure DevOps shows it, as far as is read: the fields are untrusted text and are never trusted. */
export const WorkItemSchema = z.object({
  id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  fields: z.record(z.string(), z.unknown()).default({}),
  relations: z
    .array(z.object({ rel: z.string().max(200), url: z.string().max(2000) }).passthrough())
    .max(5000)
    .optional(),
});
export type WorkItem = z.infer<typeof WorkItemSchema>;

export const BatchSchema = z.object({ value: z.array(WorkItemSchema).max(200) });
export const WiqlSchema = z.object({
  workItems: z.array(z.object({ id: z.number().int().min(1) })).max(20_000),
});

export const FIELD = {
  title: 'System.Title',
  state: 'System.State',
  type: 'System.WorkItemType',
  project: 'System.TeamProject',
  area: 'System.AreaPath',
  iteration: 'System.IterationPath',
  changed: 'System.ChangedDate',
  description: 'System.Description',
  tags: 'System.Tags',
  rank: 'Microsoft.VSTS.Common.StackRank',
} as const;

export const REL = {
  parent: 'System.LinkTypes.Hierarchy-Reverse',
  child: 'System.LinkTypes.Hierarchy-Forward',
  predecessor: 'System.LinkTypes.Dependency-Reverse',
} as const;

/** The text of a field, one bounded line unless `lines`. Anything that is not text is empty. */
export function text(value: unknown, max = 2000): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

export function field(item: WorkItem, name: string): string {
  return text(item.fields[name], 200_000);
}

/** The line of a title: control and invisible characters become spaces, and it is cut. */
export function title(item: WorkItem): string {
  return text(item.fields[FIELD.title], 1000)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The numbers of the work items a relation names, from its address: digits only, whatever the host. */
export function idOfRelation(url: string): number | null {
  const match = /\/workitems\/(\d{1,15})$/i.exec(url);
  return match?.[1] ? Number(match[1]) : null;
}

export function related(item: WorkItem, rel: string): number[] {
  const ids: number[] = [];
  for (const one of item.relations ?? []) {
    if (one.rel !== rel) continue;
    const id = idOfRelation(one.url);
    if (id !== null && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function tagsOf(item: WorkItem): string[] {
  return field(item, FIELD.tags)
    .split(';')
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '');
}

/** The stage a state is mapped to, or undefined when it is not mapped (it is never guessed). */
export function stageOfState(config: Pick<AzureBoardsConfig, 'statusMap'>, state: string): Stage | undefined {
  for (const [name, stage] of Object.entries(config.statusMap)) if (same(name, state)) return stage;
  return undefined;
}

/** `Project\Team\Sub` as `Team/Sub`; null for the project's own root, or a path of another project. */
export function teamOfArea(area: string, project: string): string | null {
  const parts = area.split('\\').filter((part) => part !== '');
  if (parts.length < 2 || !same(parts[0] ?? '', project)) return null;
  const team = parts.slice(1).join('/').trim().slice(0, 200);
  return team === '' ? null : team;
}

export const keyOf = (prefix: string, id: number): string => `${prefix}-${id}`;

export function idOfKey(prefix: string, key: string): number | null {
  if (typeof key !== 'string') return null;
  const match = new RegExp(`^${prefix}-(\\d{1,12})$`).exec(key);
  const id = match?.[1] ? Number(match[1]) : null;
  return id !== null && id >= 1 ? id : null;
}

/** A rank token from Azure's stack rank, which is a number that grows as priority falls; null when there is none. */
export function rankOfStack(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e15) return null;
  return String(Math.round(value * 1000)).padStart(20, '0');
}

/** A WIQL string literal. Control characters are dropped and a quote is doubled. */
export const wiqlString = (value: string): string =>
  `'${value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/'/g, "''")}'`;

/** A repo name as it sits in a tag: tags are separated by semicolons, and `%` leads the two that are written out. */
export const encodeRepoTag = (repo: string): string => repo.replace(/%/g, '%25').replace(/;/g, '%3B');
export const decodeRepoTag = (tag: string): string => tag.replace(/%3B/gi, ';').replace(/%25/g, '%');

/**
 * The tag that carries a plan's task id. Azure DevOps tags ignore letter case and the ids here do not,
 * so a capital is written as "~" and the small letter: T1 and t1 stay two tasks.
 */
export const taskTag = (ref: string): string =>
  `rf-task-${ref.replace(/[A-Z]/g, (c) => `~${c.toLowerCase()}`)}`;
