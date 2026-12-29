import {
  type Blocker,
  type Feature,
  FeatureSchema,
  isReleased,
  MAX_BLOCKER_TITLE,
  MAX_BLOCKERS,
  type Slice,
  SliceSchema,
  type Stage,
  type Task,
  type TrackerProblem,
} from '@rangefinder-dev/core';
import {
  NoteMarkerSchema,
  type NoteVerificationReport,
  PortUnavailableError,
  releasedWindowDays,
  riskOfLabels,
  type SliceList,
  type SliceQuery,
  type TaskList,
  type Tracker,
  type TrackerNote,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { AzureClient, type ClientOptions } from './client.js';
import type { AzureBoardsConfig } from './config.js';
import { splitDescription } from './examples.js';
import { htmlToText } from './html.js';
import {
  BatchSchema,
  decodeRepoTag,
  FIELD,
  field,
  idOfKey,
  keyOf,
  REL,
  rankOfStack,
  related,
  same,
  stageOfState,
  tagsOf,
  teamOfArea,
  title,
  WiqlSchema,
  type WorkItem,
  wiqlString,
} from './items.js';
import { findOwnNote, readNote, verifyOwnNotes } from './notes.js';

/** Azure's batch read takes at most this many numbers. */
const BATCH = 200;
const ConnectionSchema = z.object({ authenticatedUser: z.object({ id: z.string().min(1).max(200) }) });
const DAY = 86_400_000;
const REPO_TAG = 'repo:';

const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

export interface AzureBoardsOptions extends ClientOptions {
  now?: () => number;
}

/**
 * Azure Boards as the tracker. Read-only: the one account's token reads work items, their links and
 * comments, and nothing is changed. A slice is a work item of the configured slice type, a feature its
 * parent of the feature type, a task its child of the task type. Area path stands for the owning team.
 * Every shape asked for was written from memory of the Azure DevOps REST API and is unverified.
 */
export class AzureBoardsTracker implements Tracker {
  readonly #config: AzureBoardsConfig;
  readonly #client: AzureClient;
  readonly #now: () => number;
  #account: Promise<string> | null = null;

  constructor(config: AzureBoardsConfig, credentials: { token: string }, options: AzureBoardsOptions = {}) {
    this.#config = config;
    this.#client = new AzureClient(config, credentials, options);
    this.#now = options.now ?? Date.now;
    const signer = options.signer;
    if (signer) {
      this.verifyNotes = async (sliceKey) => {
        const id = idOfKey(this.#config.keyPrefix, sliceKey);
        if (id === null) return null;
        const item = (await this.#items([id])).get(id);
        if (!item || !this.#isType(item, this.#config.types.slice)) return null;
        const report = await verifyOwnNotes(
          (path) => this.#client.send('GET', path, {}, 'null'),
          this.#commentsPath(id),
          keyOf(this.#config.keyPrefix, id),
          await this.#me(),
          signer,
        ).catch((error: unknown) => {
          if (error instanceof PortUnavailableError) throw error;
          throw new PortUnavailableError('tracker', error);
        });
        return report === 'gone' ? null : report;
      };
    }
  }

  verifyNotes?: (sliceKey: string) => Promise<NoteVerificationReport | null>;

  // ---- slices ----------------------------------------------------------------------------------

  async listSlices(query: SliceQuery): Promise<SliceList> {
    const problems: TrackerProblem[] = [];
    const releasedStates = this.#statesWhere((stage) => isReleased(stage));
    const clauses = [`[${FIELD.type}] = ${wiqlString(this.#config.types.slice)}`];
    if (releasedStates.length > 0) {
      clauses.push(`[${FIELD.state}] NOT IN (${releasedStates.map(wiqlString).join(', ')})`);
    }
    const flight = await this.#ids(clauses, this.#config.maxSlices);
    const { rows, hidden } = await this.#sliceRows(flight.ids);
    if (flight.cut) {
      problems.push({
        code: 'too_many_slices',
        message: `Only the first ${this.#config.maxSlices} slices were read: Azure Boards has more. Narrow what is read with tracker.areaPath or tracker.iterationPath.`,
      });
    }
    const slices = rows;

    const days = releasedWindowDays(query.released);
    if (days !== null && releasedStates.length > 0) {
      try {
        const got = await this.#ids(
          [
            `[${FIELD.type}] = ${wiqlString(this.#config.types.slice)}`,
            `[${FIELD.state}] IN (${releasedStates.map(wiqlString).join(', ')})`,
            `[${FIELD.changed}] >= @Today - ${days}`,
          ],
          this.#config.maxReleased,
        );
        const after = this.#now() - days * DAY;
        const read = await this.#sliceRows(got.ids);
        const recent = read.rows
          .filter((slice) => slice.updatedAt !== null && Date.parse(slice.updatedAt) >= after)
          .sort(
            (a, b) => Date.parse(b.updatedAt ?? '') - Date.parse(a.updatedAt ?? '') || byKey(a.key, b.key),
          );
        slices.push(...recent.slice(0, this.#config.maxReleased));
        if (got.cut || recent.length > this.#config.maxReleased) {
          problems.push({
            code: 'too_many_released',
            message: `Only the ${this.#config.maxReleased} most recently updated released slices are shown: Azure Boards has more that were updated in the last ${days === 1 ? 'day' : `${days} days`}.`,
          });
        }
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        const said = error.cause instanceof Error ? error.cause.message : '';
        problems.push({
          code: 'released_unavailable',
          message: `Recently released slices are not shown: the query for released slices failed${said ? ` (${said})` : ''}. Work in flight was read and is shown.`,
        });
      }
    }
    for (const [state, count] of hidden) problems.push(unmapped(count, 'slice', state));

    const team = query.owningTeam;
    const kept =
      team === undefined
        ? slices
        : slices.filter(
            (slice) =>
              slice.owningTeam === team || (query.includeUnowned === true && slice.owningTeam === null),
          );
    return { slices: kept.sort((a, b) => byKey(a.key, b.key)), problems };
  }

  async getSlice(key: string): Promise<Slice | null> {
    const id = idOfKey(this.#config.keyPrefix, key);
    if (id === null) return null;
    const item = (await this.#items([id])).get(id);
    if (!item || !this.#isType(item, this.#config.types.slice)) return null;
    const rows = await this.#sliceRows([id]);
    return rows.rows[0] ?? null;
  }

  async getFeature(key: string): Promise<Feature | null> {
    const id = idOfKey(this.#config.keyPrefix, key);
    if (id === null) return null;
    const item = (await this.#items([id])).get(id);
    if (!item || !this.#isType(item, this.#config.types.feature)) return null;
    return this.#feature(item);
  }

  // ---- tasks -----------------------------------------------------------------------------------

  async listTasks(sliceKey: string): Promise<TaskList> {
    return this.listTasksFor([sliceKey]);
  }

  async listTasksFor(sliceKeys: readonly string[]): Promise<TaskList> {
    const ids = [
      ...new Set(
        sliceKeys.flatMap((key) => {
          const id = idOfKey(this.#config.keyPrefix, key);
          return id === null ? [] : [id];
        }),
      ),
    ];
    if (ids.length === 0) return { tasks: [], problems: [] };
    const parents = await this.#items(ids);
    const route = new Map<number, number>();
    for (const [id, parent] of parents) {
      if (!this.#isType(parent, this.#config.types.slice)) continue;
      for (const child of related(parent, REL.child)) if (!route.has(child)) route.set(child, id);
    }
    const children = await this.#items([...route.keys()]);
    const tasks: Task[] = [];
    const problems: TrackerProblem[] = [];
    const hidden = new Map<string, number>();
    const hiddenIn = new Map<string, Set<string>>();
    const blockers = await this.#blockersOf([...children.values()]);
    let cut = false;
    for (const [id, item] of [...children].sort((a, b) => a[0] - b[0])) {
      if (!this.#isType(item, this.#config.types.task)) continue;
      const parent = route.get(id);
      if (parent === undefined) continue;
      if (tasks.length + [...hidden.values()].reduce((a, b) => a + b, 0) >= this.#config.maxTasks) {
        cut = true;
        break;
      }
      const state = field(item, FIELD.state);
      const stage = stageOfState(this.#config, state);
      const sliceKey = keyOf(this.#config.keyPrefix, parent);
      if (!stage) {
        hidden.set(state, (hidden.get(state) ?? 0) + 1);
        hiddenIn.set(state, (hiddenIn.get(state) ?? new Set()).add(sliceKey));
        continue;
      }
      const tags = tagsOf(item);
      const tagged = tags.find((tag) => tag.startsWith(REPO_TAG))?.slice(REPO_TAG.length);
      const repo = tagged === undefined ? null : decodeRepoTag(tagged);
      const risk = riskOfLabels(tags);
      tasks.push({
        key: keyOf(this.#config.keyPrefix, id),
        sliceKey,
        title: title(item),
        stage,
        repo: repo && /^[^\s\p{Cc}]{1,200}$/u.test(repo) ? repo : null,
        blockers: blockers.get(id) ?? [],
        url: this.#client.webUrl(id),
        ...(risk ? { risk } : {}),
      });
    }
    for (const [state, count] of hidden) {
      problems.push({
        ...unmapped(count, 'task', state),
        sliceKeys: [...(hiddenIn.get(state) ?? [])].sort(byKey),
      });
    }
    if (cut) {
      problems.push({
        code: 'too_many_tasks',
        message: `Only the first ${this.#config.maxTasks} tasks of these slices are counted: Azure Boards has more.`,
      });
    }
    return { tasks: tasks.sort((a, b) => byKey(a.key, b.key)), problems };
  }

  // ---- notes -----------------------------------------------------------------------------------

  async getNote(sliceKey: string, marker: string): Promise<TrackerNote | null> {
    const wanted = NoteMarkerSchema.parse(marker);
    const id = idOfKey(this.#config.keyPrefix, sliceKey);
    if (id === null) return null;
    const item = (await this.#items([id])).get(id);
    if (!item || !this.#isType(item, this.#config.types.slice)) return null;
    const found = await findOwnNote(
      (path) => this.#client.send('GET', path, {}, 'null'),
      this.#commentsPath(id),
      wanted,
      await this.#me(),
    ).catch((error: unknown) => {
      if (error instanceof PortUnavailableError) throw error;
      throw new PortUnavailableError('tracker', error);
    });
    return found === null || found === 'gone' ? null : readNote(found.lines, wanted);
  }

  /** The comments' address for a work item; the query already has its version. */
  #commentsPath(id: number): string {
    return `${this.#client.projectBase}/_apis/wit/workItems/${id}/comments?${this.#client.version('4')}`;
  }

  /** Who the token is: the id Azure DevOps gives, which comments of our own carry. */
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

  // ---- reading work items ----------------------------------------------------------------------

  #statesWhere(pick: (stage: Stage) => boolean): string[] {
    return Object.entries(this.#config.statusMap)
      .filter(([, stage]) => pick(stage))
      .map(([state]) => state);
  }

  #isType(item: WorkItem, type: string): boolean {
    return (
      same(field(item, FIELD.type), type) &&
      (field(item, FIELD.project) === '' || same(field(item, FIELD.project), this.#config.project))
    );
  }

  /** The numbers of work items matching a query, at most `cap` of them; `cut` when there are more. */
  async #ids(clauses: string[], cap: number): Promise<{ ids: number[]; cut: boolean }> {
    const where = [
      `[${FIELD.project}] = ${wiqlString(this.#config.project)}`,
      `[${FIELD.state}] <> 'Removed'`,
      ...clauses,
      ...(this.#config.areaPath ? [`[${FIELD.area}] UNDER ${wiqlString(this.#config.areaPath)}`] : []),
      ...(this.#config.iterationPath
        ? [`[${FIELD.iteration}] UNDER ${wiqlString(this.#config.iterationPath)}`]
        : []),
    ];
    const answer = await this.#client.send(
      'POST',
      `${this.#client.projectBase}/_apis/wit/wiql?${this.#client.version()}&$top=${cap + 1}`,
      {
        body: {
          query: `SELECT [System.Id] FROM WorkItems WHERE ${where.join(' AND ')} ORDER BY [System.Id]`,
        },
      },
    );
    const ids = this.#client.parse(WiqlSchema, answer).workItems.map((one) => one.id);
    return { ids: ids.slice(0, cap), cut: ids.length > cap };
  }

  /** Work items by number, with their links, in as few requests as Azure DevOps allows. A number it does not show is left out. */
  async #items(ids: readonly number[]): Promise<Map<number, WorkItem>> {
    const found = new Map<number, WorkItem>();
    const wanted = [...new Set(ids)];
    for (let i = 0; i < wanted.length; i += BATCH) {
      const answer = await this.#client.send(
        'POST',
        `${this.#client.base}/_apis/wit/workitemsbatch?${this.#client.version()}`,
        {
          body: { ids: wanted.slice(i, i + BATCH), $expand: 'relations', errorPolicy: 'Omit' },
        },
      );
      for (const item of this.#client.parse(BatchSchema, answer).value) found.set(item.id, item);
    }
    return found;
  }

  async #sliceRows(ids: readonly number[]): Promise<{ rows: Slice[]; hidden: Map<string, number> }> {
    const items = await this.#items(ids);
    const hidden = new Map<string, number>();
    const mine = [...items.values()].filter((item) => this.#isType(item, this.#config.types.slice));
    const parents = await this.#items(mine.flatMap((item) => related(item, REL.parent)));
    const blockers = await this.#blockersOf(mine);
    const rows: Slice[] = [];
    for (const item of mine.sort((a, b) => a.id - b.id)) {
      const state = field(item, FIELD.state);
      const stage = stageOfState(this.#config, state);
      if (!stage) {
        hidden.set(state, (hidden.get(state) ?? 0) + 1);
        continue;
      }
      const feature = related(item, REL.parent)
        .map((id) => parents.get(id))
        .find((parent) => parent && this.#isType(parent, this.#config.types.feature));
      const split = splitDescription(
        keyOf(this.#config.keyPrefix, item.id),
        htmlToText(field(item, FIELD.description)),
      );
      rows.push(
        SliceSchema.parse({
          key: keyOf(this.#config.keyPrefix, item.id),
          title: title(item),
          featureKey: feature ? keyOf(this.#config.keyPrefix, feature.id) : null,
          stage,
          intent: split.intent,
          intentBlocks: [],
          examples: split.examples,
          owningTeam: teamOfArea(field(item, FIELD.area), this.#config.project),
          updatedAt: isoOf(field(item, FIELD.changed)),
          blockers: blockers.get(item.id) ?? [],
          url: this.#client.webUrl(item.id),
          rank: rankOfStack(item.fields[FIELD.rank]),
          grouped: null,
        }),
      );
    }
    return { rows, hidden };
  }

  #feature(item: WorkItem): Feature {
    const stage = stageOfState(this.#config, field(item, FIELD.state));
    const team = teamOfArea(field(item, FIELD.area), this.#config.project);
    return FeatureSchema.parse({
      key: keyOf(this.#config.keyPrefix, item.id),
      title: title(item),
      url: this.#client.webUrl(item.id),
      ...(stage ? { stage } : {}),
      ...(team ? { owningTeam: team } : {}),
    });
  }

  /**
   * What is in the way of each work item: its predecessors that are not done. A predecessor in a state
   * that is not mapped is taken to be open, since nothing says it is finished.
   */
  async #blockersOf(items: readonly WorkItem[]): Promise<Map<number, Blocker[]>> {
    const wanted = items.flatMap((item) => related(item, REL.predecessor));
    const found = wanted.length > 0 ? await this.#items(wanted) : new Map<number, WorkItem>();
    const out = new Map<number, Blocker[]>();
    for (const item of items) {
      const list: Blocker[] = [];
      for (const id of related(item, REL.predecessor)) {
        const before = found.get(id);
        if (!before) continue;
        const state = field(before, FIELD.state);
        if (same(state, 'Removed')) continue;
        const stage = stageOfState(this.#config, state);
        if (stage && isReleased(stage)) continue;
        list.push({
          key: keyOf(this.#config.keyPrefix, id),
          title: title(before).slice(0, MAX_BLOCKER_TITLE),
          url: this.#client.webUrl(id),
        });
      }
      out.set(item.id, list.slice(0, MAX_BLOCKERS));
    }
    return out;
  }
}

function isoOf(value: string): string | null {
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

function unmapped(count: number, what: 'slice' | 'task', state: string): TrackerProblem {
  const subject = count === 1 ? `1 ${what} is` : `${count} ${what}s are`;
  const named = state ? `the Azure Boards state "${state}" is` : 'its Azure Boards state is missing and so';
  return {
    code: 'unmapped_status',
    message: `${subject} hidden: ${named} not mapped to a stage.`,
    ...(state ? { status: state.slice(0, 300) } : {}),
    count,
    of: what,
  };
}
