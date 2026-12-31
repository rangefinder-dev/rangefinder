import {
  isLinkUrl,
  MAX_PRIORITY_NAME,
  MAX_RELEASE_TICKETS,
  MAX_RELEASE_TITLE,
  MAX_RELEASE_VERSIONS,
  MAX_VERSION_DESCRIPTION,
  MAX_VERSION_NAME,
  type ReleaseTicket,
  type ReleaseVersion,
  type Stage,
} from '@rangefinder-dev/core';
import {
  MAX_DARK_KEYS,
  PortUnavailableError,
  RELEASED_VERSION_DAYS,
  type Releases,
  type ReleaseTicketList,
  type ReleaseVersionList,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { isSliceIssueType, issueTypesOf, type JiraCredentials, type JiraTrackerConfig } from './config.js';
import { describeFailure, failureWords, parseAnswer, readJson } from './http.js';
import { refineSliceStage } from './stage-labels.js';

/** Jira's own id for a version: a number. Anything else is never put in an address or a query. */
const JIRA_VERSION_ID = /^[0-9]{1,15}$/;
const KEY = /^([A-Za-z][A-Za-z0-9_]{0,49})-(\d{1,12})$/;
const VERSIONS_PER_PAGE = 50;
/** A project with more versions than this many pages hold is said to have more than were read. */
const MAX_VERSION_PAGES = 10;
const SEARCH_PAGE = 100;
const MAX_SEARCH_PAGES = 10;
const KEYS_PER_QUERY = 100;
const DAY_MS = 86_400_000;

const VersionPageSchema = z.object({
  values: z.array(z.unknown()).max(1000),
  isLast: z.boolean().optional(),
});
const RawVersionSchema = z.object({
  id: z.string().regex(JIRA_VERSION_ID),
  name: z.string().min(1),
  description: z.string().nullish(),
  released: z.boolean().nullish(),
  archived: z.boolean().nullish(),
  releaseDate: z.string().nullish(),
});
const IssueSchema = z.object({
  key: z.string().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
});
const SearchPageSchema = z.object({
  issues: z.array(IssueSchema).max(5000),
  nextPageToken: z.string().min(1).optional(),
  isLast: z.boolean().optional(),
});

export interface JiraReleasesOptions {
  /** The label that says "merged, and inactive". */
  darkLabel: string;
  fetch?: typeof fetch;
  /** The time in milliseconds, for tests. Default: the clock. */
  now?: () => number;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
/** One bounded line with no control or invisible characters, cut between characters. */
const line = (value: string, max: number): string =>
  Array.from(
    value
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, max)
    .join('')
    .slice(0, max);
/** A description keeps its lines (a release may name refs to compare on a line of its own). */
const lines = (value: string, max: number): string =>
  value
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n]+|[\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .slice(0, max);
const jqlString = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const unavailable = (why: string) => new PortUnavailableError('tracker', new Error(why));

/**
 * Releases over Jira Cloud: the fix versions of the configured project, the issues carrying one,
 * and which issues carry the dark label. It only reads: two GETs and a search, to the configured
 * site and nowhere else, never following a redirect.
 *
 *   GET  /rest/api/3/project/{key}/version?orderBy=-sequence&startAt=&maxResults=   the versions
 *   POST /rest/api/3/search/jql                                                      the issues
 *
 * These shapes are from memory of Jira Cloud's REST API and are not verified against a live site.
 * A version in a shape that cannot be read is passed over; it never fails the list.
 */
export class JiraReleases implements Releases {
  readonly darkLabel: string;
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #authorization: string;
  readonly #stages: Map<string, Stage>;
  readonly #blocked: Set<string>;
  readonly #urgent: Set<string>;

  constructor(config: JiraTrackerConfig, credentials: JiraCredentials, options: JiraReleasesOptions) {
    this.#config = config;
    this.darkLabel = options.darkLabel;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#authorization = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
    this.#stages = new Map(
      Object.entries(config.statusMap).map(([name, stage]) => [name.toLowerCase(), stage]),
    );
    this.#blocked = new Set(config.blockedStatuses.map((name) => name.toLowerCase()));
    this.#urgent = new Set((config.defects?.urgentPriorities ?? []).map((name) => name.toLowerCase()));
  }

  async listVersions(): Promise<ReleaseVersionList> {
    const { versions: all, more } = await this.#versions(() => false);
    const since = new Date(this.#now() - RELEASED_VERSION_DAYS * DAY_MS).toISOString().slice(0, 10);
    const wanted = all
      .filter((v) => !v.released || (v.releaseDate !== null && v.releaseDate >= since))
      .sort((a, b) => Number(a.released) - Number(b.released) || byKey(a.name, b.name));
    const versions = wanted.slice(0, MAX_RELEASE_VERSIONS);
    const notes: string[] = [];
    if (wanted.length > versions.length) {
      notes.push(
        `Only ${MAX_RELEASE_VERSIONS} releases are listed: ${wanted.length - versions.length} more are not.`,
      );
    }
    if (more) notes.push('The project has more versions than were read: some releases may be missing.');
    return { versions, notes };
  }

  async listTickets(versionId: string): Promise<ReleaseTicketList | null> {
    if (!JIRA_VERSION_ID.test(versionId)) return null;
    // Found among this project's own versions first: an id from anywhere else is simply not there,
    // and is never put in a query.
    const { versions } = await this.#versions((found) => found.id === versionId);
    const version = versions.find((found) => found.id === versionId);
    if (!version) return null;
    const jql = `project = ${jqlString(this.#config.projectKey)} AND fixVersion = ${versionId} ORDER BY key ASC`;
    const issues = await this.#search(
      jql,
      [
        'summary',
        'status',
        'issuetype',
        'parent',
        'labels',
        'priority',
        // Where a deployment is recorded beside the fix version, where the file says so.
        ...(this.#config.deployment?.field ? [this.#config.deployment.field] : []),
      ],
      MAX_RELEASE_TICKETS + 1,
    );
    const tickets = issues
      .slice(0, MAX_RELEASE_TICKETS)
      .map((issue) => this.#ticket(issue))
      .sort((a, b) => byKey(a.key, b.key));
    return { version, tickets, cut: issues.length > MAX_RELEASE_TICKETS };
  }

  async darkAmong(keys: readonly string[]): Promise<string[]> {
    const asked = new Map<string, string>();
    for (const key of keys) {
      const match = KEY.exec(key);
      if (!match || !same(match[1] ?? '', this.#config.projectKey)) continue;
      if (!asked.has(key.toUpperCase())) asked.set(key.toUpperCase(), key);
      if (asked.size >= MAX_DARK_KEYS) break;
    }
    const own = [...asked.keys()];
    const dark: string[] = [];
    for (let i = 0; i < own.length; i += KEYS_PER_QUERY) {
      const group = own.slice(i, i + KEYS_PER_QUERY);
      const jql = `project = ${jqlString(this.#config.projectKey)} AND key IN (${group.join(', ')}) AND labels = ${jqlString(this.darkLabel)}`;
      // Jira matches labels without regard to letter case, and so does this: each answer is checked.
      for (const issue of await this.#search(jql, ['labels'], KEYS_PER_QUERY)) {
        const spelling = asked.get(issue.key.toUpperCase());
        if (spelling !== undefined && this.#isDark(issue.fields.labels)) dark.push(spelling);
      }
    }
    return dark;
  }

  #isDark(labels: unknown): boolean {
    return (
      Array.isArray(labels) &&
      labels.some((label) => typeof label === 'string' && same(label, this.darkLabel))
    );
  }

  /** The project's versions that are not archived, newest first, read until `enough` or the end. */
  async #versions(
    enough: (version: ReleaseVersion) => boolean,
  ): Promise<{ versions: ReleaseVersion[]; more: boolean }> {
    const versions: ReleaseVersion[] = [];
    // Counted here, by what came back: Jira may send fewer on a page than were asked for.
    let read = 0;
    for (let page = 0; page < MAX_VERSION_PAGES; page += 1) {
      const body = await this.#request(
        'GET',
        `/rest/api/3/project/${encodeURIComponent(this.#config.projectKey)}/version?orderBy=-sequence&startAt=${read}&maxResults=${VERSIONS_PER_PAGE}`,
      );
      const answer = parseAnswer(VersionPageSchema, body);
      read += answer.values.length;
      for (const raw of answer.values) {
        const parsed = RawVersionSchema.safeParse(raw);
        if (!parsed.success || parsed.data.archived === true) continue;
        const date = text(parsed.data.releaseDate);
        const name = line(parsed.data.name, MAX_VERSION_NAME);
        if (name === '') continue;
        const version: ReleaseVersion = {
          id: parsed.data.id,
          name,
          released: parsed.data.released === true,
          // Jira gives the day alone. Anything else is not a day anyone can go by.
          releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
          description: lines(text(parsed.data.description), MAX_VERSION_DESCRIPTION),
        };
        versions.push(version);
        if (enough(version)) return { versions, more: false };
      }
      // An empty page is the last, whatever it says of itself.
      if (answer.isLast === true || answer.values.length === 0) return { versions, more: false };
    }
    return { versions, more: true };
  }

  /** The deployment a ticket names beside its fix version: a text field's value, or a label with the configured prefix. Null where neither is there. */
  #deploymentOf(fields: z.infer<typeof IssueSchema>['fields']): string | null {
    const how = this.#config.deployment;
    if (!how) return null;
    if (how.field !== undefined) {
      const value = (fields as Record<string, unknown>)[how.field];
      const named = typeof value === 'string' ? value : text(record(value)?.value ?? record(value)?.name);
      if (named.trim() !== '') return line(named, 255);
    }
    if (how.labelPrefix !== undefined && Array.isArray(fields.labels)) {
      const prefix = how.labelPrefix.toLowerCase();
      for (const label of fields.labels) {
        if (
          typeof label === 'string' &&
          label.toLowerCase().startsWith(prefix) &&
          label.length > prefix.length
        ) {
          return line(label.slice(prefix.length), 255);
        }
      }
    }
    return null;
  }

  #ticket(issue: z.infer<typeof IssueSchema>): ReleaseTicket {
    const { defects } = this.#config;
    const issueTypes = issueTypesOf(this.#config);
    const type = text(record(issue.fields.issuetype)?.name);
    const kind: ReleaseTicket['kind'] = isSliceIssueType(this.#config, type)
      ? 'slice'
      : same(type, issueTypes.task)
        ? 'task'
        : defects && same(type, defects.issueType)
          ? 'defect'
          : 'other';
    const status = text(record(issue.fields.status)?.name).toLowerCase();
    const mapped =
      this.#stages.get(status) ?? (this.#blocked.has(status) ? this.#config.blockedStage : undefined);
    // A story's stage is refined by a label where the config says so; nothing else's is.
    const stage =
      mapped && kind === 'slice'
        ? refineSliceStage(mapped, issue.fields.labels, this.#config.stageLabels)
        : mapped;
    const priority = line(text(record(issue.fields.priority)?.name), MAX_PRIORITY_NAME);
    const parent = text(record(issue.fields.parent)?.key).toUpperCase();
    const deployment = this.#deploymentOf(issue.fields);
    return {
      key: issue.key,
      kind,
      ...(deployment === null ? {} : { deployment }),
      title: line(text(issue.fields.summary), MAX_RELEASE_TITLE),
      stage: stage ?? null,
      url: this.#browseUrl(issue.key),
      parentKey: kind === 'task' && KEY.test(parent) ? parent : null,
      dark: this.#isDark(issue.fields.labels),
      priority: kind === 'defect' && priority !== '' ? priority : null,
      urgent: kind === 'defect' && this.#urgent.has(priority.toLowerCase()),
    };
  }

  /** The configured site, `/browse/`, and the key: nothing an issue says of itself is used. */
  #browseUrl(key: string): string | null {
    if (!KEY.test(key)) return null;
    const url = `${this.#config.baseUrl}/browse/${encodeURIComponent(key)}`;
    return isLinkUrl(url) ? url : null;
  }

  /** Up to `limit` matching issues, of the configured project only (the JQL says so; each key is checked). */
  async #search(jql: string, fields: string[], limit: number): Promise<Array<z.infer<typeof IssueSchema>>> {
    const found: Array<z.infer<typeof IssueSchema>> = [];
    let nextPageToken: string | undefined;
    for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
      const body = await this.#request('POST', '/rest/api/3/search/jql', {
        jql,
        fields,
        maxResults: Math.min(SEARCH_PAGE, limit - found.length),
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      const result = parseAnswer(SearchPageSchema, body);
      for (const issue of result.issues) {
        const match = KEY.exec(issue.key);
        if (!match || !same(match[1] ?? '', this.#config.projectKey)) continue;
        found.push(issue);
        if (found.length >= limit) return found;
      }
      if (result.isLast === true || !result.nextPageToken) return found;
      nextPageToken = result.nextPageToken;
    }
    throw unavailable('Jira kept returning more pages than could be real');
  }

  async #request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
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
      throw unavailable(`Jira could not be reached: ${describeFailure(error)}`);
    }
    // Nothing Jira says is quoted: only the status.
    if (!response.ok) throw unavailable(failureWords(response));
    return await readJson(response);
  }
}
