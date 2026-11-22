import type { Feature, Slice, Stage, Task, TrackerProblem } from '@rangefinder-dev/core';
import {
  PortUnavailableError,
  type SliceList,
  type SliceQuery,
  type TaskList,
  type Tracker,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { adfToText } from './adf.js';
import type { JiraCredentials, JiraTrackerConfig } from './config.js';
import { splitDescription } from './examples.js';
import { describeFailure, readJson } from './http.js';

/** An issue key such as CLAIM-12. Anything else never reaches Jira. */
const KEY = /^([A-Za-z][A-Za-z0-9_]*)-\d+$/;
const PAGE_SIZE = 100;
/** Jira's page limit is far below this; anything larger is not a response we should try to hold. */
const MAX_PAGE = 5000;
const MAX_PAGES = 200;
/** How many issues one list may look through when filtering by team. */
const MAX_SCAN = 10_000;
const MAX_TASKS = 5000;
const PARENTS_PER_QUERY = 100;
/** A whole search may take this many times the single-request timeout. */
const SEARCH_BUDGET = 4;
const MAX_EXPLANATION = 500;

const IssueSchema = z.object({
  key: z.string().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
});
type Issue = z.infer<typeof IssueSchema>;
const SearchPageSchema = z.object({
  issues: z.array(IssueSchema).max(MAX_PAGE),
  nextPageToken: z.string().min(1).optional(),
  isLast: z.boolean().optional(),
});

export interface JiraTrackerOptions {
  fetch?: typeof fetch;
}

/** Reads one Jira Cloud project as features, slices and tasks. It never writes, and never looks outside that project. */
export class JiraTracker implements Tracker {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #authorization: string;
  readonly #stages: Map<string, Stage>;

  constructor(config: JiraTrackerConfig, credentials: JiraCredentials, options: JiraTrackerOptions = {}) {
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#authorization = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
    this.#stages = new Map(
      Object.entries(config.statusMap).map(([name, stage]) => [name.toLowerCase(), stage]),
    );
  }

  async listSlices(query: SliceQuery): Promise<SliceList> {
    const { projectKey, issueTypes, maxSlices } = this.#config;
    const released = Object.entries(this.#config.statusMap)
      .filter(([, stage]) => stage === 'released')
      .map(([name]) => jqlString(name));
    const clauses = [`project = ${jqlString(projectKey)}`, `issuetype = ${jqlString(issueTypes.slice)}`];
    if (released.length > 0) clauses.push(`status NOT IN (${released.join(', ')})`);
    // Paged in key order, which no edit can disturb: ordered by last update, a slice edited between
    // two pages would jump ahead of the page already read and be missed altogether.
    const jql = `${clauses.join(' AND ')} ORDER BY key ASC`;

    const found: Issue[] = [];
    const seen = new Set<string>();
    let looked = 0;

    // The team is checked as issues arrive, so one team's view is never cut short by other teams' slices.
    await this.#search(jql, this.#sliceFields(), MAX_SCAN, (issue) => {
      looked += 1;
      if (seen.has(issue.key)) return true;
      seen.add(issue.key);
      if (query.owningTeam !== undefined && this.#team(issue) !== query.owningTeam) return true;
      found.push(issue);
      return true;
    });

    // If the list must be cut, what is left out is the work longest untouched, never the newest slices.
    const more = found.length > maxSlices || looked >= MAX_SCAN;
    const kept =
      found.length > maxSlices
        ? [...found]
            .sort((a, b) => updatedMs(b) - updatedMs(a) || compareKeys(a.key, b.key))
            .slice(0, maxSlices)
        : found;

    const slices: Slice[] = [];
    const hidden = new Counter();
    for (const issue of kept) {
      const slice = this.#toSlice(issue);
      if (slice) slices.push(slice);
      else hidden.add(statusName(issue));
    }

    const problems: TrackerProblem[] = [...hidden].map(([status, count]) => unmapped(count, 'slice', status));
    if (more) {
      problems.push({
        code: 'too_many_slices',
        message: `Only the ${maxSlices} most recently updated slices are shown: Jira has more in flight than the configured limit.`,
      });
    }
    slices.sort((a, b) => compareKeys(a.key, b.key));
    return { slices, problems };
  }

  async getSlice(key: string): Promise<Slice | null> {
    const issue = await this.#issue(key, this.#sliceFields());
    if (!issue || !same(typeName(issue), this.#config.issueTypes.slice)) return null;
    // In an unmapped status it has no stage we can stand behind, so it is not shown as if it had one.
    return this.#toSlice(issue);
  }

  async getFeature(key: string): Promise<Feature | null> {
    const issue = await this.#issue(key, ['summary', 'issuetype']);
    if (!issue || !same(typeName(issue), this.#config.issueTypes.feature)) return null;
    return { key: issue.key, title: text(issue.fields.summary) };
  }

  listTasks(sliceKey: string): Promise<TaskList> {
    return this.listTasksFor([sliceKey]);
  }

  async listTasksFor(sliceKeys: readonly string[]): Promise<TaskList> {
    const parents = [...new Set(sliceKeys.flatMap((key) => this.#ownKey(key) ?? []))];
    const { projectKey, issueTypes } = this.#config;
    const tasks: Task[] = [];
    const hidden = new Counter();
    const seen = new Set<string>();
    let cut = false;

    for (let i = 0; i < parents.length && !cut; i += PARENTS_PER_QUERY) {
      const group = parents.slice(i, i + PARENTS_PER_QUERY);
      const asked = new Set(group);
      const jql =
        `project = ${jqlString(projectKey)} AND issuetype = ${jqlString(issueTypes.task)} ` +
        `AND parent IN (${group.map(jqlString).join(', ')}) ORDER BY key ASC`;
      await this.#search(jql, ['summary', 'status', 'issuetype', 'parent', 'labels'], MAX_SCAN, (issue) => {
        if (seen.has(issue.key)) return true;
        seen.add(issue.key);
        const sliceKey = text((issue.fields.parent as { key?: unknown } | undefined)?.key).toUpperCase();
        // Only tasks of the slices asked about: anything else is not ours to show here.
        if (!asked.has(sliceKey)) return true;
        if (tasks.length + hidden.total === MAX_TASKS) {
          cut = true;
          return false;
        }
        const stage = this.#stages.get(statusName(issue).toLowerCase());
        if (!stage) hidden.add(statusName(issue));
        else
          tasks.push({
            key: issue.key,
            sliceKey,
            title: text(issue.fields.summary),
            stage,
            repo: this.#repo(issue),
          });
        return true;
      });
    }

    const problems: TrackerProblem[] = [...hidden].map(([status, count]) => unmapped(count, 'task', status));
    if (cut) {
      problems.push({
        code: 'too_many_tasks',
        message: `Only the first ${MAX_TASKS} tasks of these slices are counted: Jira has more.`,
      });
    }
    return { tasks, problems };
  }

  /** The key in Jira's own letter case, or null when it is not an issue of the configured project. */
  #ownKey(key: string): string | null {
    const match = key.match(KEY);
    if (!match || !same(match[1] ?? '', this.#config.projectKey)) return null;
    return key.toUpperCase();
  }

  #sliceFields(): string[] {
    const fields = ['summary', 'status', 'issuetype', 'parent', 'labels', 'description', 'updated'];
    if (this.#config.owningTeamField) fields.push(this.#config.owningTeamField);
    return fields;
  }

  #toSlice(issue: Issue): Slice | null {
    const stage = this.#stages.get(statusName(issue).toLowerCase());
    if (!stage) return null;
    const parent = issue.fields.parent as
      | { key?: unknown; fields?: { issuetype?: { name?: unknown } } }
      | undefined;
    const parentIsFeature = same(text(parent?.fields?.issuetype?.name), this.#config.issueTypes.feature);
    const { intent, examples } = splitDescription(issue.key, adfToText(issue.fields.description));
    return {
      key: issue.key,
      title: text(issue.fields.summary),
      featureKey: parentIsFeature && text(parent?.key) ? text(parent?.key) : null,
      stage,
      intent,
      examples,
      owningTeam: this.#team(issue),
      updatedAt: utc(issue.fields.updated),
    };
  }

  /** The team field comes in several shapes depending on its type in Jira. */
  #team(issue: Issue): string | null {
    const field = this.#config.owningTeamField;
    if (!field) return null;
    const raw = issue.fields[field];
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (typeof first === 'string') return first || null;
    if (first && typeof first === 'object') {
      const named = first as { name?: unknown; value?: unknown; title?: unknown };
      return text(named.name) || text(named.value) || text(named.title) || null;
    }
    return null;
  }

  #repo(issue: Issue): string | null {
    const prefix = this.#config.repoLabelPrefix;
    const labels = Array.isArray(issue.fields.labels) ? issue.fields.labels : [];
    for (const label of labels) {
      if (typeof label === 'string' && label.startsWith(prefix) && label.length > prefix.length) {
        return label.slice(prefix.length);
      }
    }
    return null;
  }

  async #issue(key: string, fields: string[]): Promise<Issue | null> {
    const own = this.#ownKey(key);
    if (!own) return null;
    const path = `/rest/api/3/issue/${encodeURIComponent(own)}?fields=${encodeURIComponent(fields.join(','))}`;
    const body = await this.#request('GET', path, undefined, true);
    if (body === null) return null;
    return parse(IssueSchema, body);
  }

  /**
   * Feeds matching issues to `visit`, in order, following Jira's page tokens, until `visit` returns false,
   * Jira says the page is the last, or `limit` issues have been looked at.
   */
  async #search(
    jql: string,
    fields: string[],
    limit: number,
    visit: (issue: Issue) => boolean,
  ): Promise<void> {
    const deadline = Date.now() + this.#config.timeoutMs * SEARCH_BUDGET;
    let looked = 0;
    let nextPageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const body = await this.#request('POST', '/rest/api/3/search/jql', {
        jql,
        fields,
        maxResults: Math.min(PAGE_SIZE, limit - looked),
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      const result = parse(SearchPageSchema, body);
      for (const issue of result.issues) {
        looked += 1;
        if (!visit(issue) || looked >= limit) return;
      }
      if (result.isLast === true || !result.nextPageToken) return;
      if (Date.now() > deadline) {
        throw new PortUnavailableError('tracker', new Error('Jira took too long to list the issues'));
      }
      nextPageToken = result.nextPageToken;
    }
    throw new PortUnavailableError('tracker', new Error('Jira kept returning more pages than could be real'));
  }

  async #request(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    notFoundIsNull = false,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: this.#authorization,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // Credentials go to the configured site and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw new PortUnavailableError(
        'tracker',
        new Error(`Jira could not be reached: ${describeFailure(error)}`),
      );
    }
    if (response.status === 404 && notFoundIsNull) return null;
    if (!response.ok) {
      // Only a rejected query explains itself: that text is about our own JQL and is needed to fix the config.
      const why = response.status === 400 ? await explain(response) : '';
      throw new PortUnavailableError('tracker', new Error(`Jira answered ${response.status}${why}`));
    }
    return await readJson(response);
  }
}

const compareKeys = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/** When Jira says the issue last changed, as a number to sort by. Unknown sorts as oldest. */
function updatedMs(issue: Issue): number {
  const at = utc(issue.fields.updated);
  return at === null ? 0 : Date.parse(at);
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new PortUnavailableError(
      'tracker',
      new Error('Jira answered in a shape this adapter does not understand'),
    );
  }
  return result.data;
}

async function explain(response: Response): Promise<string> {
  try {
    const body = (await readJson(response, 200_000)) as { errorMessages?: unknown };
    const messages = Array.isArray(body.errorMessages)
      ? body.errorMessages.filter((m) => typeof m === 'string')
      : [];
    return messages.length ? `: ${messages.join(' ').slice(0, MAX_EXPLANATION)}` : '';
  } catch {
    return '';
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
/** Jira compares names without regard to letter case, so we do too. */
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const statusName = (issue: Issue): string =>
  text((issue.fields.status as { name?: unknown } | undefined)?.name);
const typeName = (issue: Issue): string =>
  text((issue.fields.issuetype as { name?: unknown } | undefined)?.name);

/** A JQL string literal: quotes and backslashes escaped. */
function jqlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Jira writes times as 2026-11-21T09:45:00.000+1100; we keep UTC. */
function utc(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const time = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')).getTime();
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function unmapped(count: number, what: 'slice' | 'task', status: string): TrackerProblem {
  const subject = count === 1 ? `1 ${what} is` : `${count} ${what}s are`;
  const named = status ? `the Jira status "${status}" is` : 'its Jira status is missing and so';
  return { code: 'unmapped_status', message: `${subject} hidden: ${named} not mapped to a stage.` };
}

/** Counts by name, remembering first-seen order. */
class Counter implements Iterable<[string, number]> {
  readonly #counts = new Map<string, number>();
  total = 0;
  add(name: string): void {
    this.#counts.set(name, (this.#counts.get(name) ?? 0) + 1);
    this.total += 1;
  }
  [Symbol.iterator](): Iterator<[string, number]> {
    return this.#counts.entries();
  }
}
