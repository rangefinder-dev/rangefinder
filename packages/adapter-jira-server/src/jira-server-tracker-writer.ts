import { type User, UserSchema } from '@rangefinder-dev/core';
import {
  type CreateTasksResult,
  MAX_TASK_DESCRIPTION_CHARS,
  type NewTask,
  NewTasksSchema,
  type NoteInput,
  NoteInputSchema,
  type NoteResult,
  type NoteSigner,
  noteAttribution,
  PortUnavailableError,
  plainText,
  RISK_LABELS,
  type TaskRefKey,
  type TrackerWriter,
  taskAttribution,
  taskTitle,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { type ClientOptions, JiraServerClient } from './client.js';
import type { JiraServerConfig } from './config.js';
import {
  encodeRepoLabel,
  type Issue,
  IssueSchema,
  jqlString,
  labelsOf,
  SearchSchema,
  same,
  taskLabel,
  typeOf,
} from './issues.js';
import { findOwnNote, noteMarkerLine } from './notes.js';
import { inert, noformat } from './text.js';

const MyselfSchema = z.object({ name: z.string().min(1).max(300) });
const CreatedSchema = z.object({
  id: z.string().min(1).max(30),
  key: z.string().regex(/^[A-Z][A-Z0-9_]{1,19}-\d{1,12}$/),
});
const WrittenSchema = z.object({ id: z.string().regex(/^\d{1,20}$/) });

/**
 * The two things Rangefinder may write to Jira Server, each only when a person asks for it: a note on a
 * slice (a comment of this account, in a {noformat} block, last line a marker) and the tasks of an approved
 * plan (sub-tasks). There is no way here to change a status, assign anyone, edit a description or delete
 * anything. Written from memory of REST API version 2; unverified: see docs/jira-server.md.
 */
export class JiraServerTrackerWriter implements TrackerWriter {
  readonly #config: JiraServerConfig;
  readonly #client: JiraServerClient;
  readonly #signer: NoteSigner | null;
  #account: Promise<string> | null = null;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(config: JiraServerConfig, credentials: { token: string }, options: ClientOptions = {}) {
    this.#config = config;
    this.#client = new JiraServerClient(config, credentials, options);
    this.#signer = options.signer ?? null;
  }

  async upsertNote(sliceKey: string, input: NoteInput): Promise<NoteResult | null> {
    const note = NoteInputSchema.parse(input);
    const key = this.#ownKey(sliceKey);
    if (key === null) return null;
    return this.#oneAtATime(async () => {
      const slice = await this.#slice(key);
      if (!slice) return null;
      const found = await findOwnNote(
        (path) => this.#client.send('GET', path, undefined, 'null'),
        key,
        note.marker,
        await this.#me(),
      ).catch((error: unknown) => {
        if (error instanceof PortUnavailableError) throw error;
        throw new PortUnavailableError('tracker', error);
      });
      if (found === 'gone') return null;
      const words = `${plainText(note.text)}\n\n${noteAttribution(note.actor)}`;
      // The signature, where signing is on, is over the words as they will be stored, and goes above the marker.
      const signature = this.#signer
        ? `${this.#signer.signatureLine(key, note.marker, inert(words).split('\n'))}\n`
        : '';
      const body = noformat(`${words}\n${signature}${noteMarkerLine(note.marker)}`);
      const path = `/rest/api/2/issue/${encodeURIComponent(key)}/comment`;
      if (found === null) {
        this.#client.parse(WrittenSchema, await this.#client.send('POST', path, { body }));
      } else {
        await this.#client.send('PUT', `${path}/${encodeURIComponent(found.id)}`, { body });
      }
      return { created: found === null, url: this.#client.browseUrl(key) };
    });
  }

  async createTasks(
    sliceKey: string,
    tasks: readonly NewTask[],
    actor: User,
  ): Promise<CreateTasksResult | null> {
    const wanted = NewTasksSchema.parse(tasks);
    const person = UserSchema.parse(actor);
    const key = this.#ownKey(sliceKey);
    if (key === null) return null;
    return this.#oneAtATime(async () => {
      const slice = await this.#slice(key);
      if (!slice) return null;
      if (wanted.length === 0) return { created: [], existing: [] };
      const children = await this.#children(key);
      const created: TaskRefKey[] = [];
      const existing: TaskRefKey[] = [];
      for (const task of wanted) {
        const known = children.find((child) => labelsOf(child).includes(taskLabel(task.ref)));
        if (known) {
          existing.push({ ref: task.ref, key: known.key });
          continue;
        }
        created.push({ ref: task.ref, key: await this.#createTask(key, task, person) });
      }
      return { created, existing };
    });
  }

  async #createTask(sliceKey: string, task: NewTask, actor: User): Promise<string> {
    const described = plainText(task.description).trim().slice(0, MAX_TASK_DESCRIPTION_CHARS);
    const description = `${described === '' ? '' : `${described}\n\n`}${taskAttribution(actor)}`;
    const labels = [
      taskLabel(task.ref),
      ...(task.repo === null ? [] : [`${this.#config.repoLabelPrefix}${encodeRepoLabel(task.repo)}`]),
      ...(task.risk === undefined ? [] : [RISK_LABELS[task.risk]]),
    ];
    // Exactly these fields. No status, so the sub-task starts where Jira starts a new one; no assignee.
    const made = this.#client.parse(
      CreatedSchema,
      await this.#client.send('POST', '/rest/api/2/issue', {
        fields: {
          project: { key: this.#config.projectKey },
          issuetype: { name: this.#config.issueTypes.task },
          parent: { key: sliceKey },
          summary: taskTitle(task.title, task.ref),
          description: noformat(description),
          labels,
        },
      }),
    );
    if (!made.key.startsWith(`${this.#config.projectKey}-`)) {
      throw new PortUnavailableError(
        'tracker',
        new Error('Jira created an issue outside the configured project'),
      );
    }
    return made.key;
  }

  #ownKey(key: string): string | null {
    const match = /^([A-Z][A-Z0-9_]{1,19})-(\d{1,12})$/.exec(key);
    return match && match[1] === this.#config.projectKey && Number(match[2]) >= 1 ? key : null;
  }

  async #slice(key: string): Promise<Issue | null> {
    const answer = await this.#client.send(
      'GET',
      `/rest/api/2/issue/${encodeURIComponent(key)}?fields=issuetype,project`,
      undefined,
      'null',
    );
    if (answer === null) return null;
    const issue = this.#client.parse(IssueSchema, answer);
    return issue.key === key && same(typeOf(issue), this.#config.issueTypes.slice) ? issue : null;
  }

  async #children(sliceKey: string): Promise<Issue[]> {
    const out: Issue[] = [];
    let startAt = 0;
    for (let page = 0; page < 50; page += 1) {
      const answer = this.#client.parse(
        SearchSchema,
        await this.#client.send('POST', '/rest/api/2/search', {
          jql: `project = ${jqlString(this.#config.projectKey)} AND issuetype = ${jqlString(this.#config.issueTypes.task)} AND parent = ${jqlString(sliceKey)} ORDER BY key ASC`,
          startAt,
          maxResults: 100,
          fields: ['labels', 'issuetype'],
        }),
      );
      out.push(...answer.issues);
      startAt += answer.issues.length;
      if (answer.issues.length === 0 || (answer.total !== undefined && startAt >= answer.total)) break;
    }
    return out;
  }

  #me(): Promise<string> {
    this.#account ??= this.#client
      .send('GET', '/rest/api/2/myself')
      .then((answer) => this.#client.parse(MyselfSchema, answer).name)
      .catch((error: unknown) => {
        this.#account = null;
        throw error;
      });
    return this.#account;
  }

  /** One write at a time: two at once would each find nothing there, and both create. */
  #oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(work, work);
    this.#chain = run.catch(() => undefined);
    return run;
  }
}
