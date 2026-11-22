import { type User, UserSchema } from '@rangefinder-dev/core';
import {
  type CreateTasksResult,
  type NewTask,
  NewTasksSchema,
  type NoteInput,
  NoteInputSchema,
  type NoteResult,
  noteAttribution,
  PortUnavailableError,
  plainText,
  type TaskRefKey,
  type TrackerWriter,
  taskAttribution,
  taskRefLabel,
  taskTitle,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { adfToText, textToAdf } from './adf.js';
import { JiraConfigError, type JiraCredentials, type JiraTrackerConfig } from './config.js';
import { describeFailure, readJson } from './http.js';

/*
 * The request and response shapes in this file are written from memory of Jira Cloud's REST API v3.
 * They have NOT been checked against a real Jira site. See "Not yet proved" in docs/jira.md.
 */

/** An issue key such as CLAIM-12. Anything else never reaches Jira. */
const KEY = /^([A-Za-z][A-Za-z0-9_]*)-\d+$/;
/** A comment id is a number. It is checked before it is placed in an address. */
const COMMENT_ID = /^\d{1,20}$/;
const COMMENT_PAGE_SIZE = 100;
/** Jira's page limit is far below this; anything larger is not a response we should try to hold. */
const MAX_PAGE = 5000;
/** 5,000 comments on one ticket. Past that we stop looking and say so, so a second note is never added by mistake. */
const MAX_COMMENT_PAGES = 50;
const SEARCH_PAGE_SIZE = 100;
const MAX_SEARCH_PAGES = 20;
const MAX_EXPLANATION = 500;

/** The last line of a note. Plain words, so it is harmless to a reader and can be found again. */
export const noteMarkerLine = (marker: string): string => `rangefinder:${marker}`;

const IssueSchema = z.object({
  key: z.string().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
});
const SearchPageSchema = z.object({
  issues: z.array(IssueSchema).max(MAX_PAGE),
  nextPageToken: z.string().min(1).optional(),
  isLast: z.boolean().optional(),
});
const CommentPageSchema = z.object({
  comments: z
    .array(
      z.object({
        id: z.string().regex(COMMENT_ID),
        body: z.unknown(),
        author: z.object({ accountId: z.string().optional() }).optional(),
      }),
    )
    .max(MAX_PAGE),
  total: z.number().int().min(0).optional(),
});
/** How many of a slice's sub-tasks are read one by one when search has not shown them. */
const MAX_SUBTASKS_READ = 200;
const SUBTASKS_AT_A_TIME = 5;
const MyselfSchema = z.object({ accountId: z.string().min(1).max(200) });
const WrittenCommentSchema = z.object({ id: z.string().regex(COMMENT_ID) });
const CreatedIssueSchema = z.object({ key: z.string().regex(KEY) });

/** The only requests this file can make. There is no DELETE, and no address but these. */
type Method = 'GET' | 'POST' | 'PUT';

export interface JiraTrackerWriterOptions {
  fetch?: typeof fetch;
}

/**
 * Writes to one Jira Cloud project: a comment on a slice, and sub-tasks under a slice. Nothing else.
 *
 * It asks Jira for exactly these, and holds no code for any other:
 *   GET  /rest/api/3/myself                           which account are we? (asked once)
 *   GET  /rest/api/3/issue/{key}?fields=issuetype[,subtasks]   is the key a slice, and its sub-tasks
 *   GET  /rest/api/3/issue/{key}?fields=labels        a sub-task search has not shown yet
 *   GET  /rest/api/3/issue/{key}/comment              find our note
 *   POST /rest/api/3/issue/{key}/comment              add our note
 *   PUT  /rest/api/3/issue/{key}/comment/{id}         replace the body of our note
 *   POST /rest/api/3/search/jql                       which tasks are already there
 *   POST /rest/api/3/issue                            create a task
 * So it cannot move a ticket, set a status, assign anyone, edit a description or delete anything.
 */
export class JiraTrackerWriter implements TrackerWriter {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #authorization: string;

  /** Refuses to be built unless the config switches writing on. */
  constructor(
    config: JiraTrackerConfig,
    credentials: JiraCredentials,
    options: JiraTrackerWriterOptions = {},
  ) {
    if (config.writes.enabled !== true) {
      throw new JiraConfigError(
        'Writing to Jira is switched off: set tracker.writes.enabled to true to allow notes and tasks to be written.',
      );
    }
    if (/\s/.test(config.repoLabelPrefix)) {
      throw new JiraConfigError(
        'tracker.repoLabelPrefix must not contain spaces when tracker.writes.enabled is true: a Jira label cannot hold one.',
      );
    }
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#authorization = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
  }

  #accountId: string | undefined;

  async upsertNote(sliceKey: string, input: NoteInput): Promise<NoteResult | null> {
    const { marker, text, actor } = NoteInputSchema.parse(input);
    const key = this.#ownKey(sliceKey);
    if (!key || !(await this.#isSlice(key))) return null;

    const comments = `/rest/api/3/issue/${encodeURIComponent(key)}/comment`;
    const found = await this.#findNote(comments, marker);
    if (found === 'gone') return null;
    // A blank line, then the marker: the note reads as written, and the marker is its last line.
    // Then who it was recorded for, and the marker last of all.
    const body = {
      body: textToAdf(`${plainText(text)}\n\n${noteAttribution(actor)}\n${noteMarkerLine(marker)}`),
    };
    const written = parse(
      WrittenCommentSchema,
      found === null
        ? await this.#request('POST', comments, body)
        : await this.#request('PUT', `${comments}/${found}`, body),
    );
    return {
      created: found === null,
      url: `${this.#config.baseUrl}/browse/${key}?focusedCommentId=${written.id}`,
    };
  }

  async createTasks(
    sliceKey: string,
    tasks: readonly NewTask[],
    actor: User,
  ): Promise<CreateTasksResult | null> {
    const wanted = NewTasksSchema.parse(tasks);
    const person = UserSchema.parse(actor);
    const key = this.#ownKey(sliceKey);
    if (!key) return null;
    // One at a time per slice: two calls at once would each find nothing there and both create.
    const before = this.#inFlight.get(key) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(() => this.#createTasks(key, wanted, person));
    const settled = mine.catch(() => undefined);
    this.#inFlight.set(key, settled);
    try {
      return await mine;
    } finally {
      if (this.#inFlight.get(key) === settled) this.#inFlight.delete(key);
    }
  }

  #inFlight = new Map<string, Promise<unknown>>();

  async #createTasks(
    key: string,
    wanted: readonly NewTask[],
    actor: User,
  ): Promise<CreateTasksResult | null> {
    const subtasks = await this.#subtasksOfSlice(key);
    if (subtasks === null) return null;
    if (wanted.length === 0) return { created: [], existing: [] };

    const refs = wanted.map((task) => task.ref);
    const already = await this.#existingTasks(key, refs);
    await this.#addUnindexed(already, subtasks, refs);
    const created: TaskRefKey[] = [];
    const existing: TaskRefKey[] = [];
    const { projectKey, issueTypes, repoLabelPrefix } = this.#config;
    for (const task of wanted) {
      const known = already.get(task.ref);
      if (known !== undefined) {
        existing.push({ ref: task.ref, key: known });
        continue;
      }
      const described = plainText(task.description).trim();
      const description = `${described === '' ? '' : `${described}\n\n`}${taskAttribution(actor)}`;
      // Exactly these fields. No status, so the task starts wherever Jira starts a new issue; no assignee.
      const fields = {
        project: { key: projectKey },
        parent: { key },
        issuetype: { name: issueTypes.task },
        summary: taskTitle(task.title, task.ref),
        description: textToAdf(description),
        labels: [taskRefLabel(task.ref), ...(task.repo === null ? [] : [`${repoLabelPrefix}${task.repo}`])],
      };
      // If this fails part of the way through, what was made stays, and the next run finds it by its label.
      const made = parse(CreatedIssueSchema, await this.#request('POST', '/rest/api/3/issue', { fields }));
      const madeKey = this.#ownKey(made.key);
      if (!madeKey) {
        throw new PortUnavailableError(
          'tracker',
          new Error('Jira created an issue outside the configured project'),
        );
      }
      created.push({ ref: task.ref, key: madeKey });
    }
    return { created, existing };
  }

  /** The key in Jira's own letter case, or null when it is not an issue of the configured project. */
  #ownKey(key: string): string | null {
    const match = key.match(KEY);
    if (!match || !same(match[1] ?? '', this.#config.projectKey)) return null;
    return key.toUpperCase();
  }

  /** Whether the issue exists and is of the slice issue type. Its status is not asked for: we have no use for it. */
  async #isSlice(key: string): Promise<boolean> {
    const body = await this.#request(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=issuetype`,
      undefined,
      true,
    );
    if (body === null) return false;
    const type = (parse(IssueSchema, body).fields.issuetype as { name?: unknown } | undefined)?.name;
    return typeof type === 'string' && same(type, this.#config.issueTypes.slice);
  }

  /**
   * The keys of the slice's sub-tasks, from the slice itself, or null when it is not a slice. Jira works
   * this list out from its data, so it is right the moment a task is created; search can trail by seconds.
   */
  async #subtasksOfSlice(key: string): Promise<string[] | null> {
    const body = await this.#request(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=issuetype,subtasks`,
      undefined,
      true,
    );
    if (body === null) return null;
    const fields = parse(IssueSchema, body).fields;
    const type = (fields.issuetype as { name?: unknown } | undefined)?.name;
    if (typeof type !== 'string' || !same(type, this.#config.issueTypes.slice)) return null;
    const listed = Array.isArray(fields.subtasks) ? fields.subtasks : [];
    return listed
      .map((entry) => {
        const subtask = (entry as { key?: unknown } | null)?.key;
        return typeof subtask === 'string' ? this.#ownKey(subtask) : null;
      })
      .filter((k): k is string => k !== null);
  }

  /**
   * Adds to `found` any task search did not show yet: each sub-task search missed is read directly for
   * its labels. Without this, running twice within the index's delay would create every task twice.
   */
  async #addUnindexed(found: Map<string, string>, subtasks: readonly string[], refs: readonly string[]) {
    const known = new Set(found.values());
    const byLabel = new Map(refs.map((ref) => [taskRefLabel(ref), ref]));
    // Newest first: what search has not caught up with is whatever was created last.
    const unseen = subtasks
      .filter((k) => !known.has(k))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .slice(0, MAX_SUBTASKS_READ);
    for (let i = 0; i < unseen.length; i += SUBTASKS_AT_A_TIME) {
      const batch = unseen.slice(i, i + SUBTASKS_AT_A_TIME);
      const bodies = await Promise.all(
        batch.map((k) =>
          this.#request('GET', `/rest/api/3/issue/${encodeURIComponent(k)}?fields=labels`, undefined, true),
        ),
      );
      bodies.forEach((body, index) => {
        if (body === null) return;
        const labels = parse(IssueSchema, body).fields.labels;
        for (const label of Array.isArray(labels) ? labels : []) {
          const ref = typeof label === 'string' ? byLabel.get(label) : undefined;
          const key = batch[index] as string;
          const held = ref === undefined ? undefined : found.get(ref);
          // The lowest key wins, as it does among search results.
          if (
            ref !== undefined &&
            (held === undefined || key.localeCompare(held, 'en', { numeric: true }) < 0)
          ) {
            found.set(ref, key);
          }
        }
      });
    }
  }

  /** The account these credentials act as. Asked once: it is how our own notes are told from anyone else's. */
  async #account(): Promise<string> {
    this.#accountId ??= parse(
      MyselfSchema,
      await this.#request('GET', '/rest/api/3/myself', undefined),
    ).accountId;
    return this.#accountId;
  }

  /**
   * The id of the oldest comment of our own whose last line is our marker, null when there is none, or 'gone'
   * when the issue went away while we looked.
   */
  async #findNote(comments: string, marker: string): Promise<string | null | 'gone'> {
    const wanted = noteMarkerLine(marker);
    const account = await this.#account();
    let startAt = 0;
    for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
      const body = await this.#request(
        'GET',
        `${comments}?startAt=${startAt}&maxResults=${COMMENT_PAGE_SIZE}&orderBy=created`,
        undefined,
        true,
      );
      if (body === null) return 'gone';
      const result = parse(CommentPageSchema, body);
      for (const comment of result.comments) {
        // Other people's comments are untrusted: read as words only, and a strange one is simply not ours.
        // Both conditions, always: the marker alone is text anybody can type, and their comment is not ours to replace.
        if (comment.author?.accountId !== account) continue;
        if (adfToText(comment.body).split('\n').at(-1) === wanted) return comment.id;
      }
      startAt += result.comments.length;
      if (result.comments.length === 0 || (result.total !== undefined && startAt >= result.total))
        return null;
    }
    // Adding a note now could leave two with one marker. Better to say we could not look.
    throw new PortUnavailableError(
      'tracker',
      new Error('the Jira issue has more comments than can be looked through'),
    );
  }

  /** The tasks already under the slice for these refs: ref to key, the lowest key when Jira holds more than one. */
  async #existingTasks(sliceKey: string, refs: readonly string[]): Promise<Map<string, string>> {
    const byLabel = new Map(refs.map((ref) => [taskRefLabel(ref), ref]));
    const jql =
      `project = ${jqlString(this.#config.projectKey)} AND parent = ${jqlString(sliceKey)} ` +
      `AND labels IN (${[...byLabel.keys()].map(jqlString).join(', ')}) ORDER BY key ASC`;
    const found = new Map<string, string>();
    let nextPageToken: string | undefined;
    for (let page = 0; page < MAX_SEARCH_PAGES; page += 1) {
      const body = await this.#request('POST', '/rest/api/3/search/jql', {
        jql,
        fields: ['labels', 'parent'],
        maxResults: SEARCH_PAGE_SIZE,
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      const result = parse(SearchPageSchema, body);
      for (const issue of result.issues) {
        const issueKey = this.#ownKey(issue.key);
        const parent = (issue.fields.parent as { key?: unknown } | undefined)?.key;
        // Jira matches labels without regard to letter case and we do not, so each answer is checked.
        if (!issueKey || typeof parent !== 'string' || parent.toUpperCase() !== sliceKey) continue;
        const labels = Array.isArray(issue.fields.labels) ? issue.fields.labels : [];
        for (const label of labels) {
          const ref = typeof label === 'string' ? byLabel.get(label) : undefined;
          if (ref !== undefined && !found.has(ref)) found.set(ref, issueKey);
        }
      }
      if (result.isLast === true || !result.nextPageToken) return found;
      nextPageToken = result.nextPageToken;
    }
    // Creating now could make a task twice.
    throw new PortUnavailableError('tracker', new Error('Jira kept returning more pages than could be real'));
  }

  async #request(method: Method, path: string, body: unknown, notFoundIsNull = false): Promise<unknown> {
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
      // Only a rejected request explains itself: that text is about what we sent and is needed to fix the config.
      const why = response.status === 400 ? await explain(response) : '';
      throw new PortUnavailableError('tracker', new Error(`Jira answered ${response.status}${why}`));
    }
    return await readJson(response);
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

/** Jira's own words for a refused request: its general messages, and what it said about each field. */
async function explain(response: Response): Promise<string> {
  try {
    const body = (await readJson(response, 200_000)) as { errorMessages?: unknown; errors?: unknown };
    const general = Array.isArray(body.errorMessages) ? body.errorMessages : [];
    const byField =
      body.errors && typeof body.errors === 'object' && !Array.isArray(body.errors)
        ? Object.entries(body.errors).map(([field, why]) =>
            typeof why === 'string' ? `${field}: ${why}` : null,
          )
        : [];
    const messages = [...general, ...byField].filter((m): m is string => typeof m === 'string');
    // One line, bounded: it ends up in a log.
    return messages.length
      ? `: ${plainText(messages.join(' ')).replace(/\s+/g, ' ').slice(0, MAX_EXPLANATION)}`
      : '';
  } catch {
    return '';
  }
}

/** Jira compares names without regard to letter case, so we do too. */
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A JQL string literal: quotes and backslashes escaped. */
function jqlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}
