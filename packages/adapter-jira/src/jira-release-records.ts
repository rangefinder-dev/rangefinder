import {
  isLinkUrl,
  MAX_RELEASE_NAME,
  MAX_RELEASE_OUTCOME,
  MAX_RELEASE_RECORD_SLICES,
  MAX_RELEASE_RECORDS,
  type ReleaseRecord,
  ReleaseRecordSchema,
} from '@rangefinder-dev/core';
import { PortUnavailableError, type ReleaseRecordList, type ReleaseRecords } from '@rangefinder-dev/ports';
import { z } from 'zod';
import { adfToText } from './adf.js';
import type { JiraCredentials, JiraTrackerConfig } from './config.js';
import { describeFailure, failureWords, parseAnswer, readJson } from './http.js';

const KEY = /^([A-Za-z][A-Za-z0-9_]{0,49})-(\d{1,12})$/;
const SEARCH_PAGE = 100;
const MAX_SEARCH_PAGES = 5;
const IssueSchema = z.object({
  key: z.string().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
});
const SearchPageSchema = z.object({
  issues: z.array(IssueSchema).max(5000),
  nextPageToken: z.string().min(1).optional(),
  isLast: z.boolean().optional(),
});

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const lower = (value: string): string => value.toLowerCase();
const same = (a: string, b: string) => lower(a) === lower(b);
const oneLine = (value: string, max: number): string =>
  Array.from(
    value
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, max)
    .join('');
const jqlString = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const unavailable = (why: string) => new PortUnavailableError('tracker', new Error(why));

export interface JiraReleaseRecordsOptions {
  fetch?: typeof fetch;
}

/**
 * Releases over Jira Cloud: the issues of the configured release type in the configured
 * project, each with the slices linked to it. It only reads, to the configured site and nowhere
 * else, never following a redirect:
 *
 *   POST /rest/api/3/search/jql          every release, with its links, in one search
 *   GET  /rest/api/3/issue/{key}         one release
 *
 * These shapes are from memory of Jira Cloud's REST API and are not verified against a live site.
 * With no `tracker.releases.issueType` it asks nothing at all and says so.
 */
export class JiraReleaseRecords implements ReleaseRecords {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #authorization: string;

  constructor(
    config: JiraTrackerConfig,
    credentials: JiraCredentials,
    options: JiraReleaseRecordsOptions = {},
  ) {
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#authorization = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
  }

  /** Why nothing can be read, or null when the release type is set. */
  #unset(): string | null {
    return this.#config.releases?.issueType === undefined
      ? 'No release issue type is set (tracker.releases.issueType), so no release can be read.'
      : null;
  }

  #fields(): string[] {
    const set = this.#config.releases;
    return [
      'summary',
      'status',
      'description',
      'labels',
      'issuelinks',
      'issuetype',
      ...(set?.neededByField ? [set.neededByField] : []),
      ...(set?.ownerField ? [set.ownerField] : []),
    ];
  }

  async list(): Promise<ReleaseRecordList> {
    const type = this.#config.releases?.issueType;
    const unset = this.#unset();
    if (type === undefined || unset !== null) return { releases: [], notes: [unset as string] };
    const jql = `project = ${jqlString(this.#config.projectKey)} AND issuetype = ${jqlString(type)} AND (statusCategory != Done OR updated >= -90d) ORDER BY key ASC`;
    const found: Array<z.infer<typeof IssueSchema>> = [];
    let nextPageToken: string | undefined;
    let more = false;
    for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
      const body = await this.#request('POST', '/rest/api/3/search/jql', {
        jql,
        fields: this.#fields(),
        maxResults: Math.min(SEARCH_PAGE, MAX_RELEASE_RECORDS + 1 - found.length),
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      const result = parseAnswer(SearchPageSchema, body);
      for (const issue of result.issues) {
        if (this.#inProject(issue.key)) found.push(issue);
      }
      if (found.length > MAX_RELEASE_RECORDS) {
        more = true;
        break;
      }
      if (result.isLast === true || !result.nextPageToken) break;
      nextPageToken = result.nextPageToken;
    }
    const releases = found
      .slice(0, MAX_RELEASE_RECORDS)
      .map((issue) => this.#release(issue))
      .filter((one): one is ReleaseRecord => one !== null);
    const notes: string[] = [];
    if (more) notes.push(`Only ${MAX_RELEASE_RECORDS} releases are listed: more were found and are not.`);
    if (this.#config.releases?.linkType === undefined) {
      notes.push(
        'No link type is set (tracker.releases.linkType), so the slices of a release cannot be read: every release shows none.',
      );
    }
    return {
      releases,
      notes,
      omitted:
        'Releases that are done and have not changed for 90 days are not listed here. How many is not asked.',
    };
  }

  async get(key: string): Promise<ReleaseRecord | null> {
    if (!KEY.test(key) || !this.#inProject(key) || this.#unset() !== null) return null;
    const body = await this.#request(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${this.#fields().map(encodeURIComponent).join(',')}`,
      undefined,
      true,
    );
    if (body === null) return null;
    return this.#release(parseAnswer(IssueSchema, body));
  }

  #inProject(key: string): boolean {
    const match = KEY.exec(key);
    return match !== null && same(match[1] ?? '', this.#config.projectKey);
  }

  #release(issue: z.infer<typeof IssueSchema>): ReleaseRecord | null {
    const set = this.#config.releases;
    // Whatever the search said, only an issue of the release type is a release.
    if (set?.issueType === undefined || !same(text(record(issue.fields.issuetype)?.name), set.issueType)) {
      return null;
    }
    const name = oneLine(text(issue.fields.summary), MAX_RELEASE_NAME);
    if (name === '' || !this.#inProject(issue.key)) return null;
    const labels = Array.isArray(issue.fields.labels)
      ? issue.fields.labels.filter((label): label is string => typeof label === 'string')
      : [];
    const status = record(issue.fields.status);
    const url = `${this.#config.baseUrl}/browse/${encodeURIComponent(issue.key)}`;
    const parsed: ReleaseRecord = {
      key: issue.key,
      name,
      url: isLinkUrl(url) ? url : null,
      outcome: oneLine(adfToText(issue.fields.description), MAX_RELEASE_OUTCOME),
      owner: this.#owner(issue.fields, labels),
      neededBy: this.#neededBy(issue.fields, labels),
      sliceKeys: this.#slices(issue.fields.issuelinks),
      status: oneLine(text(status?.name), 100),
      done: lower(text(record(status?.statusCategory)?.key)) === 'done',
    };
    // What cannot be read as a whole record is passed over: it never fails the list.
    const whole = ReleaseRecordSchema.safeParse(parsed);
    return whole.success ? whole.data : null;
  }

  #owner(fields: Record<string, unknown>, labels: readonly string[]): string | null {
    const set = this.#config.releases;
    if (set?.ownerField) {
      const held = fields[set.ownerField];
      const name = typeof held === 'string' ? held : text(record(held)?.displayName);
      const said = oneLine(name, 200);
      if (said !== '') return said;
    }
    if (set?.ownerLabelPrefix) {
      const prefix = set.ownerLabelPrefix;
      const label = labels.find((one) => one.startsWith(prefix) && one.length > prefix.length);
      if (label) return oneLine(label.slice(prefix.length), 200) || null;
    }
    return null;
  }

  #neededBy(fields: Record<string, unknown>, labels: readonly string[]): string | null {
    const set = this.#config.releases;
    const day = (value: string): string | null => {
      const first = value.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(first)) return null;
      const made = new Date(`${first}T00:00:00.000Z`);
      return !Number.isNaN(made.getTime()) && made.toISOString().slice(0, 10) === first ? first : null;
    };
    if (set?.neededByField) {
      const found = day(text(fields[set.neededByField]));
      if (found !== null) return found;
    }
    if (set?.neededByLabelPrefix) {
      const prefix = set.neededByLabelPrefix;
      for (const label of labels) {
        if (!label.startsWith(prefix)) continue;
        const found = day(label.slice(prefix.length));
        if (found !== null) return found;
      }
    }
    return null;
  }

  /** The slices linked by the configured link type: the issue at the other end of each such link, in this project. */
  #slices(links: unknown): string[] {
    const wanted = this.#config.releases?.linkType;
    if (wanted === undefined || !Array.isArray(links)) return [];
    const keys = new Set<string>();
    for (const link of links) {
      const one = record(link);
      const type = record(one?.type);
      if (!one || !type) continue;
      const matches = [text(type.name), text(type.inward), text(type.outward)].some((said) =>
        same(said, wanted),
      );
      if (!matches) continue;
      for (const end of [record(one.inwardIssue), record(one.outwardIssue)]) {
        const key = text(end?.key).toUpperCase();
        if (this.#inProject(key)) keys.add(key);
      }
    }
    return [...keys]
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .slice(0, MAX_RELEASE_RECORD_SLICES);
  }

  async #request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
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
      throw unavailable(`Jira could not be reached: ${describeFailure(error)}`);
    }
    if (notFoundIsNull && response.status === 404) return null;
    // Nothing Jira says is quoted: only the status.
    if (!response.ok) throw unavailable(failureWords(response));
    return await readJson(response);
  }
}
