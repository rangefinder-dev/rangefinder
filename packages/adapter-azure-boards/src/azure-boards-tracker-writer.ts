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
import { AzureClient, type ClientOptions } from './client.js';
import type { AzureBoardsConfig } from './config.js';
import { linesToHtml } from './html.js';
import {
  BatchSchema,
  encodeRepoTag,
  FIELD,
  field,
  idOfKey,
  keyOf,
  REL,
  related,
  same,
  tagsOf,
  taskTag,
  type WorkItem,
} from './items.js';
import { findOwnNote, noteMarkerLine } from './notes.js';

const ConnectionSchema = z.object({ authenticatedUser: z.object({ id: z.string().min(1).max(200) }) });
const WrittenSchema = z.object({ id: z.number().int().min(1) });
const ItemSchema = z.object({
  id: z.number().int().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
  relations: z.array(z.object({ rel: z.string(), url: z.string() }).passthrough()).optional(),
});

/**
 * The two things Rangefinder may write to Azure Boards, each only when a person asks for it: a note on a
 * slice (a comment of this account, last line a marker) and the tasks of an approved plan (child work
 * items). There is no way here to change a state, assign anyone, edit a description or delete anything.
 * Shapes written from memory of the Azure DevOps REST API; unverified: see docs/azure-boards.md.
 */
export class AzureBoardsTrackerWriter implements TrackerWriter {
  readonly #config: AzureBoardsConfig;
  readonly #client: AzureClient;
  readonly #signer: NoteSigner | null;
  #account: Promise<string> | null = null;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(config: AzureBoardsConfig, credentials: { token: string }, options: ClientOptions = {}) {
    this.#config = config;
    this.#client = new AzureClient(config, credentials, options);
    this.#signer = options.signer ?? null;
  }

  async upsertNote(sliceKey: string, input: NoteInput): Promise<NoteResult | null> {
    const note = NoteInputSchema.parse(input);
    const id = idOfKey(this.#config.keyPrefix, sliceKey);
    if (id === null) return null;
    return this.#oneAtATime(async () => {
      const item = await this.#item(id);
      if (!item || !this.#isSlice(item)) return null;
      const path = `${this.#client.projectBase}/_apis/wit/workItems/${id}/comments`;
      const found = await findOwnNote(
        (address) => this.#client.send('GET', address, {}, 'null'),
        `${path}?${this.#client.version('4')}`,
        note.marker,
        await this.#me(),
      ).catch((error: unknown) => {
        if (error instanceof PortUnavailableError) throw error;
        throw new PortUnavailableError('tracker', error);
      });
      if (found === 'gone') return null;
      const words = `${plainText(note.text)}\n\n${noteAttribution(note.actor)}`;
      // The signature, where signing is on, goes between the words and the marker line.
      const signature = this.#signer
        ? `${this.#signer.signatureLine(keyOf(this.#config.keyPrefix, id), note.marker, words.split('\n'))}\n`
        : '';
      const text = linesToHtml(`${words}\n${signature}${noteMarkerLine(note.marker)}`);
      const written =
        found === null
          ? await this.#client.send('POST', `${path}?${this.#client.version('4')}`, { body: { text } })
          : await this.#client.send('PATCH', `${path}/${found.id}?${this.#client.version('4')}`, {
              body: { text },
            });
      this.#client.parse(WrittenSchema, written);
      return { created: found === null, url: this.#client.webUrl(id) };
    });
  }

  async createTasks(
    sliceKey: string,
    tasks: readonly NewTask[],
    actor: User,
  ): Promise<CreateTasksResult | null> {
    const wanted = NewTasksSchema.parse(tasks);
    const person = UserSchema.parse(actor);
    const id = idOfKey(this.#config.keyPrefix, sliceKey);
    if (id === null) return null;
    return this.#oneAtATime(async () => {
      const slice = await this.#item(id);
      if (!slice || !this.#isSlice(slice)) return null;
      if (wanted.length === 0) return { created: [], existing: [] };
      const children = await this.#children(slice);
      const created: TaskRefKey[] = [];
      const existing: TaskRefKey[] = [];
      for (const task of wanted) {
        const known = children.find((child) => tagsOf(child).includes(taskTag(task.ref)));
        if (known) {
          existing.push({ ref: task.ref, key: keyOf(this.#config.keyPrefix, known.id) });
          continue;
        }
        created.push({ ref: task.ref, key: await this.#createTask(slice, task, person) });
      }
      return { created, existing };
    });
  }

  async #createTask(slice: WorkItem, task: NewTask, actor: User): Promise<string> {
    const described = plainText(task.description).trim().slice(0, MAX_TASK_DESCRIPTION_CHARS);
    const description = `${described === '' ? '' : `${described}\n\n`}${taskAttribution(actor)}`;
    const tags = [
      taskTag(task.ref),
      ...(task.repo === null ? [] : [`repo:${encodeRepoTag(task.repo)}`]),
      ...(task.risk === undefined ? [] : [RISK_LABELS[task.risk]]),
    ];
    // Exactly these fields. No state, so the task starts where Azure Boards starts a new one; no assignee.
    const patch: Array<Record<string, unknown>> = [
      { op: 'add', path: `/fields/${FIELD.title}`, value: taskTitle(task.title, task.ref) },
      { op: 'add', path: `/fields/${FIELD.description}`, value: linesToHtml(description) },
      { op: 'add', path: `/fields/${FIELD.tags}`, value: tags.join('; ') },
      ...(field(slice, FIELD.area)
        ? [{ op: 'add', path: `/fields/${FIELD.area}`, value: field(slice, FIELD.area) }]
        : []),
      ...(field(slice, FIELD.iteration)
        ? [{ op: 'add', path: `/fields/${FIELD.iteration}`, value: field(slice, FIELD.iteration) }]
        : []),
      {
        op: 'add',
        path: '/relations/-',
        value: { rel: REL.parent, url: `${this.#client.base}/_apis/wit/workItems/${slice.id}` },
      },
    ];
    const made = this.#client.parse(
      ItemSchema,
      await this.#client.send(
        'POST',
        `${this.#client.projectBase}/_apis/wit/workitems/$${encodeURIComponent(this.#config.types.task)}?${this.#client.version()}`,
        { body: patch, contentType: 'application/json-patch+json' },
      ),
    );
    const project = made.fields[FIELD.project];
    if (typeof project === 'string' && !same(project, this.#config.project)) {
      throw new PortUnavailableError(
        'tracker',
        new Error('Azure DevOps created a work item outside the configured project'),
      );
    }
    return keyOf(this.#config.keyPrefix, made.id);
  }

  #isSlice(item: WorkItem): boolean {
    const project = field(item, FIELD.project);
    return (
      same(field(item, FIELD.type), this.#config.types.slice) &&
      (project === '' || same(project, this.#config.project))
    );
  }

  async #item(id: number): Promise<WorkItem | null> {
    const answer = await this.#client.send(
      'POST',
      `${this.#client.base}/_apis/wit/workitemsbatch?${this.#client.version()}`,
      { body: { ids: [id], $expand: 'relations', errorPolicy: 'Omit' } },
    );
    return this.#client.parse(BatchSchema, answer).value[0] ?? null;
  }

  async #children(slice: WorkItem): Promise<WorkItem[]> {
    const ids = related(slice, REL.child);
    const found: WorkItem[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const answer = await this.#client.send(
        'POST',
        `${this.#client.base}/_apis/wit/workitemsbatch?${this.#client.version()}`,
        { body: { ids: ids.slice(i, i + 200), fields: [FIELD.tags, FIELD.type], errorPolicy: 'Omit' } },
      );
      found.push(...this.#client.parse(BatchSchema, answer).value);
    }
    return found.filter((item) => same(field(item, FIELD.type), this.#config.types.task));
  }

  #me(): Promise<string> {
    this.#account ??= this.#client
      .get(`${this.#client.base}/_apis/connectionData?${this.#client.version('1')}`, ConnectionSchema)
      .then((answer) => (answer as z.infer<typeof ConnectionSchema>).authenticatedUser.id)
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
