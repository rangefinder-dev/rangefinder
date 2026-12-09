import { z } from 'zod';
import { parseAnswer as parse } from './http.js';

/*
 * The shapes read here are written from memory of Jira Cloud's REST API v3 and have NOT been
 * checked against a real site: a project's statuses by issue type, and the site's priorities.
 */

/**
 * The site's own names for its statuses, issue types and priorities, by id, as the configured
 * account is shown them: the names the config file is written in. Anything a person's own Jira
 * says is matched by id against these and never by name, because a name read as a person comes in
 * that person's language.
 */
export interface JiraNames {
  statuses: ReadonlyMap<string, string>;
  /** Jira's own category of each status (new, indeterminate, done), by id, where the site says it. */
  categories: ReadonlyMap<string, string>;
  types: ReadonlyMap<string, string>;
  priorities: ReadonlyMap<string, string>;
}

/** An id as Jira gives one: digits, as far as is known. Anything else is passed over. */
export const JIRA_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** No site has this many of any of them; a longer list is not looked through further. */
const MAX_LISTED = 2000;
const MAX_NAME = 255;

const ListSchema = z.array(z.unknown());
const NamedSchema = z.object({ id: z.string().regex(JIRA_ID), name: z.string().min(1).max(MAX_NAME) });
const CategorySchema = z.object({ statusCategory: z.object({ key: z.string().min(1).max(40) }) });
const TypeSchema = NamedSchema.extend({ statuses: z.array(z.unknown()).default([]) });

/** What `GET /rest/api/3/project/{key}/statuses` and `GET /rest/api/3/priority` said, as maps by id. */
export function readNames(projectStatuses: unknown, priorities: unknown): JiraNames {
  const statuses = new Map<string, string>();
  const types = new Map<string, string>();
  const categories = new Map<string, string>();
  for (const entry of parse(ListSchema, projectStatuses).slice(0, MAX_LISTED)) {
    const type = TypeSchema.safeParse(entry);
    if (!type.success) continue;
    types.set(type.data.id, type.data.name.trim());
    for (const held of type.data.statuses.slice(0, MAX_LISTED)) {
      const status = NamedSchema.safeParse(held);
      if (!status.success) continue;
      statuses.set(status.data.id, status.data.name.trim());
      const category = CategorySchema.safeParse(held);
      if (category.success) categories.set(status.data.id, category.data.statusCategory.key.toLowerCase());
    }
  }
  const named = new Map<string, string>();
  for (const entry of parse(ListSchema, priorities).slice(0, MAX_LISTED)) {
    const priority = NamedSchema.safeParse(entry);
    if (priority.success) named.set(priority.data.id, priority.data.name.trim());
  }
  return { statuses, categories, types, priorities: named };
}
