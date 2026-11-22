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

const IssueSchema = z.object({
  key: z.string().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
});
type Issue = z.infer<typeof IssueSchema>;
const SearchPageSchema = z.object({
  issues: z.array(IssueSchema),
  nextPageToken: z.string().min(1).optional(),
});

/** Issue keys (CLAIM-12) and project keys. Anything else never reaches Jira. */
const KEY = /^[A-Za-z][A-Za-z0-9_]*(?:-\d+)?$/;
const PAGE_SIZE = 100;
const MAX_PAGES = 100;
const MAX_TASKS = 5000;
const PARENTS_PER_QUERY = 100;
const UNKNOWN_TIME = '1970-01-01T00:00:00.000Z';

export interface JiraTrackerOptions {
  fetch?: typeof fetch;
}

/** Reads one Jira Cloud project as features, slices and tasks. It never writes. */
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

    const found = await this.#search(
      `${clauses.join(' AND ')} ORDER BY key ASC`,
      this.#sliceFields(),
      maxSlices + 1,
    );
    const problems: TrackerProblem[] = [];
    const slices: Slice[] = [];
    const hidden = new Counter();

    for (const issue of found.slice(0, maxSlices)) {
      if (query.owningTeam !== undefined && this.#team(issue) !== query.owningTeam) continue;
      const slice = this.#toSlice(issue);
      if (slice) slices.push(slice);
      else hidden.add(statusName(issue));
    }
    for (const [status, count] of hidden) problems.push(unmapped(count, 'slice', status));
    if (found.length > maxSlices) {
      problems.push({
        code: 'too_many_slices',
        message: `Only the first ${maxSlices} slices are shown: Jira has more in flight than the configured limit.`,
      });
    }
    return { slices, problems };
  }

  async getSlice(key: string): Promise<Slice | null> {
    const issue = await this.#issue(key, this.#sliceFields());
    if (!issue || typeName(issue) !== this.#config.issueTypes.slice) return null;
    // In an unmapped status it has no stage we can stand behind, so it is not shown as if it had one.
    return this.#toSlice(issue);
  }

  async getFeature(key: string): Promise<Feature | null> {
    const issue = await this.#issue(key, ['summary', 'issuetype']);
    if (!issue || typeName(issue) !== this.#config.issueTypes.feature) return null;
    return { key: issue.key, title: text(issue.fields.summary) };
  }

  listTasks(sliceKey: string): Promise<TaskList> {
    return this.listTasksFor([sliceKey]);
  }

  async listTasksFor(sliceKeys: readonly string[]): Promise<TaskList> {
    const parents = [...new Set(sliceKeys.filter((key) => KEY.test(key)))];
    const { projectKey, issueTypes } = this.#config;
    const tasks: Task[] = [];
    const hidden = new Counter();

    for (let i = 0; i < parents.length; i += PARENTS_PER_QUERY) {
      const group = parents
        .slice(i, i + PARENTS_PER_QUERY)
        .map(jqlString)
        .join(', ');
      const jql = `project = ${jqlString(projectKey)} AND issuetype = ${jqlString(issueTypes.task)} AND parent IN (${group}) ORDER BY key ASC`;
      for (const issue of await this.#search(
        jql,
        ['summary', 'status', 'issuetype', 'parent', 'labels'],
        MAX_TASKS,
      )) {
        const stage = this.#stages.get(statusName(issue).toLowerCase());
        const sliceKey = text((issue.fields.parent as { key?: unknown } | undefined)?.key);
        if (!sliceKey) continue;
        if (!stage) {
          hidden.add(statusName(issue));
          continue;
        }
        tasks.push({
          key: issue.key,
          sliceKey,
          title: text(issue.fields.summary),
          stage,
          repo: this.#repo(issue),
        });
      }
    }
    return { tasks, problems: [...hidden].map(([status, count]) => unmapped(count, 'task', status)) };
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
    const parentIsFeature = text(parent?.fields?.issuetype?.name) === this.#config.issueTypes.feature;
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
    if (!KEY.test(key)) return null;
    const path = `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${encodeURIComponent(fields.join(','))}`;
    const body = await this.#request('GET', path, undefined, true);
    if (body === null) return null;
    return parse(IssueSchema, body);
  }

  /** Every matching issue, up to `limit`, following Jira's page tokens. */
  async #search(jql: string, fields: string[], limit: number): Promise<Issue[]> {
    const issues: Issue[] = [];
    let nextPageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const maxResults = Math.min(PAGE_SIZE, limit - issues.length);
      const body = await this.#request('POST', '/rest/api/3/search/jql', {
        jql,
        fields,
        maxResults,
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      const result = parse(SearchPageSchema, body);
      issues.push(...result.issues);
      if (!result.nextPageToken || issues.length >= limit) return issues.slice(0, limit);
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
        redirect: 'error',
      });
    } catch (error) {
      throw new PortUnavailableError('tracker', new Error(`Jira could not be reached: ${describe(error)}`));
    }
    if (response.status === 404 && notFoundIsNull) return null;
    if (!response.ok) {
      // Only a rejected query explains itself: that text is about our own JQL and is needed to fix the config.
      const why = response.status === 400 ? await explain(response) : '';
      throw new PortUnavailableError('tracker', new Error(`Jira answered ${response.status}${why}`));
    }
    try {
      return await response.json();
    } catch {
      throw new PortUnavailableError('tracker', new Error('Jira answered with something that is not JSON'));
    }
  }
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
    const body = (await response.json()) as { errorMessages?: unknown };
    const messages = Array.isArray(body.errorMessages)
      ? body.errorMessages.filter((m) => typeof m === 'string')
      : [];
    return messages.length ? `: ${messages.join(' ')}` : '';
  } catch {
    return '';
  }
}

/** A short reason with no request detail in it: a timeout, or the network's own error code. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'the request timed out';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : error.name;
}
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const statusName = (issue: Issue): string =>
  text((issue.fields.status as { name?: unknown } | undefined)?.name);
const typeName = (issue: Issue): string =>
  text((issue.fields.issuetype as { name?: unknown } | undefined)?.name);

/** A JQL string literal: quotes and backslashes escaped. */
function jqlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Jira writes times as 2026-11-21T09:45:00.000+1100; we keep UTC. */
function utc(value: unknown): string {
  if (typeof value !== 'string') return UNKNOWN_TIME;
  const time = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')).getTime();
  return Number.isNaN(time) ? UNKNOWN_TIME : new Date(time).toISOString();
}

function unmapped(count: number, what: 'slice' | 'task', status: string): TrackerProblem {
  const subject = count === 1 ? `1 ${what} is` : `${count} ${what}s are`;
  const named = status ? `the Jira status "${status}" is` : 'its Jira status is missing and so';
  return { code: 'unmapped_status', message: `${subject} hidden: ${named} not mapped to a stage.` };
}

/** Counts by name, remembering first-seen order. */
class Counter implements Iterable<[string, number]> {
  readonly #counts = new Map<string, number>();
  add(name: string): void {
    this.#counts.set(name, (this.#counts.get(name) ?? 0) + 1);
  }
  [Symbol.iterator](): Iterator<[string, number]> {
    return this.#counts.entries();
  }
}
