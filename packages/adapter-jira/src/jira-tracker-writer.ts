import { type PlatformPrefixes, platformTitle, type User, UserSchema } from '@rangefinder-dev/core';
import {
  alreadyCopied,
  type CreateTasksResult,
  copyBy,
  lineOfWrite,
  type NewTask,
  NewTasksSchema,
  type NoteInput,
  NoteInputSchema,
  type NoteResult,
  type NoteSigner,
  noteAttribution,
  type PlacedRefKey,
  type PlacedTask,
  type PlacedTasksResult,
  PlacedTasksSchema,
  POINTER_MARKER,
  PortUnavailableError,
  plainText,
  pointersWanted,
  pointerText,
  RISK_LABELS,
  type SliceNotes,
  SliceStoriesRefusedError,
  storiesLine,
  type TaskRefKey,
  type TrackerWriter,
  taskAttribution,
  taskRefLabel,
  taskTitle,
  writeTarget,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { textToAdf } from './adf.js';
import {
  isFeatureIssueType,
  isSliceIssueType,
  issueTypesOf,
  JiraConfigError,
  type JiraCredentials,
  type JiraTrackerConfig,
  recognisedAs,
  taskLinkOf,
  tasksByLink,
} from './config.js';
import { describeFailure, failureWords, parseAnswer as parse, readJson } from './http.js';
import { accountOf, COMMENT_ID, findOwnNote, noteMarkerLine } from './notes.js';
import { type StoryGrouping, type StoryGroupingAnswer, titleKeyOf } from './platform-stories.js';
import { StoryLocks } from './story-locks.js';

export { noteMarkerLine } from './notes.js';

/*
 * The request and response shapes in this file are written from memory of Jira Cloud's REST API v3.
 * They have NOT been checked against a real Jira site. See "Not yet proved" in docs/jira.md.
 */

/** An issue key such as CLAIM-12. Anything else never reaches Jira. */
const KEY = /^([A-Za-z][A-Za-z0-9_]*)-\d+$/;
/** Jira's page limit is far below this; anything larger is not a response we should try to hold. */
const MAX_PAGE = 5000;
const SEARCH_PAGE_SIZE = 100;
const MAX_SEARCH_PAGES = 20;
const MAX_EXPLANATION = 500;

const IssueSchema = z.object({
  key: z.string().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
});
const SearchPageSchema = z.object({
  issues: z.array(IssueSchema).max(MAX_PAGE),
  nextPageToken: z.string().min(1).optional(),
  isLast: z.boolean().optional(),
});
/** How many of a slice's sub-tasks are read one by one when search has not shown them. */
const MAX_SUBTASKS_READ = 200;
const SUBTASKS_AT_A_TIME = 5;
const WrittenCommentSchema = z.object({ id: z.string().regex(COMMENT_ID) });
const CreatedIssueSchema = z.object({ key: z.string().regex(KEY) });

/** The only requests this file can make. There is no DELETE, and no address but these. */
type Method = 'GET' | 'POST' | 'PUT';

export interface JiraTrackerWriterOptions {
  fetch?: typeof fetch;
  /**
   * With it, each note written carries a signature over its ticket, its kind and its words (see
   * `NoteSigner`). Left out, notes are written as they always were.
   */
  signer?: NoteSigner;
  /**
   * With `tracker.platformStories`, and required then: how the writer learns which stories a
   * slice is shown from. Nothing a caller says names them.
   */
  stories?: {
    /**
     * What the tracker's grouping says of each key (`JiraTracker.storyGroupings`), asked as
     * `fresh` and `recent`: from a reading of the stories no older than a board would show.
     */
    groupings: (
      keys: readonly string[],
      options: { fresh: boolean; recent: boolean; titles: boolean },
    ) => Promise<StoryGroupingAnswer>;
    /**
     * Every note found for the slice a key is a story of, read now (`JiraTracker.sliceNotes`):
     * what says which note a write may replace. Nothing is written over that this does not show
     * to be the slice's.
     */
    notes: (key: string) => Promise<SliceNotes>;
    /** Called after each write, so that the reader holds nothing of the notes from before it. */
    wrote?: () => void;
    /**
     * The stories being changed at this moment: the one moves hold too, so that a note is never
     * written on a slice while it is being moved. Left out, the writer keeps its own.
     */
    locks?: StoryLocks;
  };
}

/**
 * Writes to one Jira Cloud project: a comment on a slice, and sub-tasks under a slice. Nothing else.
 *
 * It asks Jira for exactly these, and holds no code for any other:
 *   GET  /rest/api/3/myself                           which account are we? (asked once)
 *   GET  /rest/api/3/issue/{key}?fields=issuetype[,subtasks|,summary]   is the key a slice, its sub-tasks, its title
 *   GET  /rest/api/3/issue/{key}?fields=labels        a sub-task search has not shown yet
 *   GET  /rest/api/3/issue/{key}/comment              find our note
 *   POST /rest/api/3/issue/{key}/comment              add our note
 *   PUT  /rest/api/3/issue/{key}/comment/{id}         replace the body of our note
 *   POST /rest/api/3/search/jql                       which tasks are already there
 *   POST /rest/api/3/issue                            create a task
 * So it cannot move a ticket, set a status, assign anyone, edit a description or delete anything.
 *
 * With `tracker.platformStories`, a slice may be shown from several stories. A note of such a
 * slice is written on the one story it is shown under, as the tracker's grouping has it at that
 * moment, and nowhere else; when that cannot be known, or is no longer the key asked for, nothing
 * is written. Tasks are not created for such a slice at all.
 */
/** The keys of the issues an `issuelinks` value links by the link type of this name, in either direction. */
function linkedIssueKeys(links: unknown, typeName: string): string[] {
  if (!Array.isArray(links)) return [];
  const out: string[] = [];
  for (const raw of links) {
    const link = raw as {
      type?: { name?: unknown };
      inwardIssue?: { key?: unknown };
      outwardIssue?: { key?: unknown };
    };
    if (typeof link.type?.name !== 'string' || link.type.name.toLowerCase() !== typeName.toLowerCase())
      continue;
    for (const end of [link.inwardIssue, link.outwardIssue]) {
      if (typeof end?.key === 'string') out.push(end.key);
    }
  }
  return out;
}

export class JiraTrackerWriter implements TrackerWriter {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #signer: NoteSigner | null;
  readonly #authorization: string;
  /** Every form the credential can take, so none of them reaches an error: the token, email:token, and the base64 of that. */
  readonly #credentialTexts: string[];
  /** The prefixes that make a title one platform's story, as the tracker groups by them. Null with the setting off. */
  readonly #platforms: PlatformPrefixes[] | null;
  readonly #groupings: NonNullable<JiraTrackerWriterOptions['stories']>['groupings'] | null;
  readonly #notes: NonNullable<JiraTrackerWriterOptions['stories']>['notes'] | null;
  readonly #wrote: () => void;
  readonly #locks: StoryLocks;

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
    if (config.platformStories && !options.stories) {
      throw new JiraConfigError(
        'With tracker.platformStories, the writer has to be given the grouping of the stories: without it nothing may be written, since which story a note belongs on would not be known.',
      );
    }
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#signer = options.signer ?? null;
    this.#platforms = config.platformStories
      ? Object.entries(config.platformStories.platforms).map(([platform, { prefixes }]) => ({
          platform,
          prefixes,
        }))
      : null;
    this.#groupings = options.stories?.groupings ?? null;
    this.#notes = options.stories?.notes ?? null;
    this.#wrote = options.stories?.wrote ?? (() => undefined);
    this.#locks = options.stories?.locks ?? new StoryLocks();
    this.#authorization = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
    this.#credentialTexts = [
      credentials.token,
      `${credentials.email}:${credentials.token}`,
      this.#authorization.slice('Basic '.length),
    ].filter((one) => one.length >= 4);
  }

  #withoutCredential(said: string): string {
    return this.#credentialTexts.reduce((text, secret) => text.split(secret).join('[removed]'), said);
  }

  #accountId: string | undefined;

  async upsertNote(sliceKey: string, input: NoteInput): Promise<NoteResult | null> {
    const note = NoteInputSchema.parse(input);
    const key = this.#ownKey(sliceKey);
    if (!key) return null;
    if (!this.#platforms) return (await this.#isSlice(key)) ? this.#writeNote(key, note, null) : null;
    const title = await this.#sliceTitle(key);
    if (title === null) return null;
    const stories = await this.#storiesFor(key, title, false);
    // What the slice is: the title key of the story as it was read just now.
    const titleKey = titleKeyOf(title, this.#platforms, key);
    return this.#oneAtATime(stories[0] ?? key, () =>
      this.#holding(stories, async () => {
        try {
          // Everything found for the slice, read now: it says which note this may replace.
          const found = await this.#found(key, titleKey, stories);
          // Taken up already, by an earlier attempt or by someone else a moment ago: once is all.
          if (note.copy && note.replace === undefined && alreadyCopied(found, note.copy.of)) {
            return { created: false, url: `${this.#config.baseUrl}/browse/${key}` };
          }
          const target = writeTarget(found, note.marker, note);
          const written = await this.#writeNote(
            target.on,
            note,
            {
              line: storiesLine(
                lineOfWrite(
                  found,
                  target.replace,
                  { ...note, under: key },
                  {
                    name: note.actor.name,
                    today: new Date().toISOString().slice(0, 10),
                  },
                ),
              ),
              replace: target.replace,
            },
            copyBy(note),
          );
          // Every other story of a slice of several holds a pointer to where its notes are, so
          // that a story that later leaves is still found. Written once, and again only when
          // the stories it names have grown.
          for (const pointer of pointersWanted(found, target.on)) {
            await this.#writeNote(
              pointer.on,
              { marker: POINTER_MARKER, text: pointerText(pointer.members), actor: note.actor },
              {
                line: storiesLine({ title: titleKey, under: key, members: pointer.members }),
                replace: pointer.replace,
              },
            );
          }
          return written;
        } finally {
          this.#wrote();
        }
      }),
    );
  }

  /**
   * A note on a feature's own ticket: one comment per marker, replaced in place, by the same
   * writing as a slice's note. Only on an issue of the feature type in this project.
   */
  async upsertFeatureNote(
    featureKey: string,
    input: Pick<NoteInput, 'marker' | 'text' | 'actor'>,
  ): Promise<NoteResult | null> {
    const note = NoteInputSchema.parse(input);
    const key = this.#ownKey(featureKey);
    if (!key) return null;
    const body = await this.#request(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=issuetype`,
      undefined,
      true,
    );
    if (body === null) return null;
    const type = (parse(IssueSchema, body).fields.issuetype as { name?: unknown } | undefined)?.name;
    if (typeof type !== 'string' || !isFeatureIssueType(this.#config, type)) return null;
    return this.#writeNote(key, note, null);
  }

  /**
   * A note on the ticket of an incident or a toil item: one comment per marker, replaced in
   * place. Only on an issue the config recognises as one (`recognisedAs`), read for that alone.
   */
  async upsertItemNote(
    itemKey: string,
    input: Pick<NoteInput, 'marker' | 'text' | 'actor'>,
  ): Promise<NoteResult | null> {
    const note = NoteInputSchema.parse(input);
    const key = this.#ownKey(itemKey);
    if (!key) return null;
    const body = await this.#request(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=issuetype,labels`,
      undefined,
      true,
    );
    if (body === null) return null;
    const fields = parse(IssueSchema, body).fields;
    const type = (fields.issuetype as { name?: unknown } | undefined)?.name;
    if (typeof type !== 'string') return null;
    // An incident, a toil item, or a release (an issue of its own: its flag and decision are kept on it).
    const release = this.#config.releases?.issueType;
    const isRelease = release !== undefined && same(type, release);
    if (!isRelease && recognisedAs(this.#config, type, fields.labels) === null) return null;
    return this.#writeNote(key, note, null);
  }

  /** The notes found for the slice, with its title and its stories as they were just read. */
  async #found(key: string, title: string, stories: readonly string[]): Promise<SliceNotes> {
    const found = await this.#notes?.(key);
    // The two readings must agree on what the slice is and which stories it has: otherwise it
    // changed between them, and nothing is written by either.
    if (!found || found.title !== title || found.current.join(' ') !== stories.join(' ')) {
      throw new SliceStoriesRefusedError('grouping_changed');
    }
    return found;
  }

  /**
   * The note on exactly this issue. `as` null: as it always was, the oldest of our own with the
   * marker replaced, or one added. Otherwise the comment named is replaced, or one added, and
   * the note carries the line that says which stories its slice was shown from.
   */
  async #writeNote(
    key: string,
    { marker, text, actor }: Pick<NoteInput, 'marker' | 'text' | 'actor'>,
    as: { line: string; replace: string | null } | null,
    /** For a copy of one thing: who made the original, which is who the note is recorded for. */
    by?: string | null,
  ): Promise<NoteResult | null> {
    const comments = `/rest/api/3/issue/${encodeURIComponent(key)}/comment`;
    let found: string | null;
    if (as === null) {
      const own = await this.#findNote(key, marker);
      if (own === 'gone') return null;
      found = own;
    } else {
      found = as.replace !== null && COMMENT_ID.test(as.replace) ? as.replace : null;
    }
    // A blank line, then (for a slice of stories) the line of its stories, then who it was
    // recorded for, and the marker last of all: the note reads as written.
    const words = `${plainText(text)}\n\n${as === null ? '' : `${as.line}\n`}${noteAttribution(by == null ? actor : { ...actor, name: by })}`;
    // The signature, where signing is on, goes between the words and the marker line.
    const signature = this.#signer ? `${this.#signer.signatureLine(key, marker, words.split('\n'))}\n` : '';
    const body = { body: textToAdf(`${words}\n${signature}${noteMarkerLine(marker)}`) };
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

  /**
   * The stories of the slice a write is for, the one it is shown under first, as the tracker's
   * grouping has them now; for a story on its own, that story alone. Nothing is held yet when
   * this refuses. It refuses, before anything is written:
   * - the stories could not be read, or were read too often lately: `grouping_unread`;
   * - there are more stories in scope than are read: `stories_cut`, which no waiting changes;
   * - one platform's story the reading does not hold (out of scope, a status left out): `story_not_read`;
   * - the key is a story of a slice shown under another key: `grouping_changed`, naming it;
   * - the title just read does not put the story where the reading has it (it was retitled, or
   *   gained or lost its platform, since the stories were read): `grouping_changed`;
   * - `tasks`, and the slice is shown from more than one story: `grouped_tasks`. With `placed`
   *   (each task names the story it goes under) the stories are read afresh in the same way
   *   and the slice is answered for.
   */
  async #storiesFor(
    key: string,
    title: string,
    tasks: boolean | 'placed',
    /** Filled with each story's platform as this reading has it. */
    platforms?: Map<string, string>,
  ): Promise<string[]> {
    const now = platformTitle(title, this.#platforms ?? [])?.groupKey;
    let grouping: StoryGrouping | undefined;
    try {
      // For tasks the stories are read now, whatever is held: a sibling made a moment ago must be seen.
      [grouping] =
        (await this.#groupings?.([key], { fresh: true, recent: tasks === false, titles: true }))?.groupings ??
        [];
    } catch {
      // Whatever went wrong in finding out, the answer is the same: it is not known.
      grouping = undefined;
    }
    switch (grouping?.kind) {
      case 'single':
        if (grouping.title !== now) throw new SliceStoriesRefusedError('grouping_changed');
        return [key];
      case 'group': {
        if (tasks === true) throw new SliceStoriesRefusedError('grouped_tasks');
        if (grouping.slice !== key) throw new SliceStoriesRefusedError('grouping_changed', grouping.slice);
        if (grouping.title !== now) throw new SliceStoriesRefusedError('grouping_changed');
        for (const member of grouping.members) platforms?.set(member.key, member.platform);
        return [key, ...grouping.members.map((member) => member.key).filter((member) => member !== key)];
      }
      case 'member':
        if (tasks === true) throw new SliceStoriesRefusedError('grouped_tasks');
        throw new SliceStoriesRefusedError('grouping_changed', grouping.slice);
      case 'unknown':
        // A story whose title names no platform, outside what is read, is the one story it always was.
        if (now === undefined) return [key];
        throw new SliceStoriesRefusedError('story_not_read');
      case 'unavailable':
        throw new SliceStoriesRefusedError(grouping.cut === true ? 'stories_cut' : 'grouping_unread');
      default:
        throw new SliceStoriesRefusedError('grouping_unread');
    }
  }

  /**
   * Does `work` holding every one of these stories, with the lock a move holds, so that no move
   * of the slice goes on meanwhile; refused at once when any of them is held.
   */
  async #holding<T>(stories: readonly string[], work: () => Promise<T>): Promise<T> {
    const mine: string[] = [];
    try {
      if (!this.#locks.take(stories, mine)) throw new SliceStoriesRefusedError('slice_busy');
      return await work();
    } finally {
      this.#locks.free(mine);
    }
  }

  /** One act on a story at a time in this process: the next begins when the one before has ended. */
  async #oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.#inFlight.get(key) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    const settled = mine.catch(() => undefined);
    this.#inFlight.set(key, settled);
    try {
      return await mine;
    } finally {
      if (this.#inFlight.get(key) === settled) this.#inFlight.delete(key);
    }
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
    return this.#oneAtATime(key, async () => {
      if (!this.#platforms) return this.#createTasks(key, wanted, person);
      const title = await this.#sliceTitle(key);
      if (title === null) return null;
      // Tasks are created under a story only while it is a slice of one story, as the stories
      // are now: one that has gained a sibling since they were read gets none.
      const stories = await this.#storiesFor(key, title, true);
      return this.#holding(stories, () => this.#createTasks(key, wanted, person));
    });
  }

  async createTasksUnder(
    sliceKey: string,
    tasks: readonly PlacedTask[],
    actor: User,
  ): Promise<PlacedTasksResult | null> {
    const wanted = PlacedTasksSchema.parse(tasks);
    const person = UserSchema.parse(actor);
    const key = this.#ownKey(sliceKey);
    if (!key) return null;
    // Only ever for a slice shown from several stories: any other gets its tasks the plain way.
    if (!this.#platforms) throw new SliceStoriesRefusedError('grouping_changed');
    return this.#oneAtATime(key, async () => {
      const title = await this.#sliceTitle(key);
      if (title === null) return null;
      // The stories as they are now, read afresh: a story named for a task must be one of them,
      // and of the platform the task was placed for. This reading is the writer's own, made now:
      // nothing a caller read a moment ago decides where a task lands.
      const platforms = new Map<string, string>();
      const stories = await this.#storiesFor(key, title, 'placed', platforms);
      if (stories.length < 2) throw new SliceStoriesRefusedError('grouping_changed');
      const among = new Map(stories.map((story) => [story.toUpperCase(), story]));
      const placed = wanted.map((task) => {
        const under = among.get(task.under.toUpperCase());
        if (under === undefined) throw new SliceStoriesRefusedError('not_a_story', { story: task.under });
        if (platforms.get(under) !== task.platform) {
          throw new SliceStoriesRefusedError('story_platform_changed', { story: under });
        }
        return { ...task, under };
      });
      return this.#holding(stories, () => this.#createTasksUnder(stories, placed, person, platforms));
    });
  }

  /**
   * Creates each task under its story, unless one is already there for its ref under any of the
   * slice's stories: that one is left where it is. A failure before anything was created
   * rejects; one after says what was created and what was not.
   */
  async #createTasksUnder(
    stories: readonly string[],
    wanted: readonly PlacedTask[],
    actor: User,
    /** Each story's platform, as read for this write. */
    platforms: ReadonlyMap<string, string>,
  ): Promise<PlacedTasksResult | null> {
    const of = (story: string) => {
      const platform = platforms.get(story);
      return platform === undefined ? {} : { platform };
    };
    const created: PlacedRefKey[] = [];
    const existing: PlacedRefKey[] = [];
    if (wanted.length === 0) return { created, existing, failed: [] };
    const refs = wanted.map((task) => task.ref);
    // Under every story of the slice, not only the one named: a task made under another story
    // by an earlier asking is the same task, and is never made again.
    const already = new Map<string, { key: string; under: string }>();
    for (const story of stories) {
      const subtasks = await this.#subtasksOfSlice(story);
      if (subtasks === null) throw new SliceStoriesRefusedError('grouping_changed');
      const found = await this.#existingTasks(story, refs);
      await this.#addUnindexed(found, subtasks, refs);
      for (const [ref, key] of found) if (!already.has(ref)) already.set(ref, { key, under: story });
    }
    for (const [at, task] of wanted.entries()) {
      const known = already.get(task.ref);
      if (known !== undefined) {
        existing.push({ ref: task.ref, ...known, ...of(known.under) });
        continue;
      }
      try {
        created.push({
          ref: task.ref,
          key: await this.#createTask(task.under, task, actor),
          under: task.under,
          ...of(task.under),
        });
      } catch (error) {
        if (!(error instanceof PortUnavailableError) || created.length === 0) throw error;
        // What was made stays, and the next asking finds it by its label.
        const failed = wanted
          .slice(at)
          .filter((later) => !already.has(later.ref))
          .map((later) => later.ref);
        return { created, existing, failed };
      }
    }
    return { created, existing, failed: [] };
  }

  #inFlight = new Map<string, Promise<unknown>>();
  /** Under feature-link, each slice's parent (its feature), as last read; a task made under it is parented there. */
  #featureOfSlice = new Map<string, string | null>();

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
    for (const task of wanted) {
      const known = already.get(task.ref);
      if (known !== undefined) {
        existing.push({ ref: task.ref, key: known });
        continue;
      }
      created.push({ ref: task.ref, key: await this.#createTask(key, task, actor) });
    }
    return { created, existing };
  }

  /** Creates one task under one story, and answers with its key. */
  async #createTask(parent: string, task: NewTask, actor: User): Promise<string> {
    const { projectKey, repoLabelPrefix } = this.#config;
    const issueTypes = issueTypesOf(this.#config);
    const described = plainText(task.description).trim();
    const description = `${described === '' ? '' : `${described}\n\n`}${taskAttribution(actor)}`;
    // Exactly these fields. No status, so the task starts wherever Jira starts a new issue; no assignee.
    const fields = {
      project: { key: projectKey },
      ...(tasksByLink(this.#config)
        ? this.#featureOfSlice.get(parent)
          ? { parent: { key: this.#featureOfSlice.get(parent) } }
          : {}
        : { parent: { key: parent } }),
      issuetype: { name: issueTypes.task },
      summary: taskTitle(task.title, task.ref),
      description: textToAdf(description),
      labels: [
        taskRefLabel(task.ref),
        ...(task.repo === null ? [] : [`${repoLabelPrefix}${task.repo}`]),
        ...(task.risk === undefined ? [] : [RISK_LABELS[task.risk]]),
      ],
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
    // Under feature-link the task is tied to its slice by a link, made as the task is: the task is the
    // outward end. If this fails the task stays, unlinked, and the Setup check lists it.
    if (tasksByLink(this.#config)) {
      await this.#request(
        'POST',
        '/rest/api/3/issueLink',
        {
          type: { name: taskLinkOf(this.#config) },
          outwardIssue: { key: madeKey },
          inwardIssue: { key: parent },
        },
        false,
        true,
      );
    }
    return madeKey;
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
    return typeof type === 'string' && isSliceIssueType(this.#config, type);
  }

  /** The title of the issue when it exists and is of the slice issue type, and null when it is not. */
  async #sliceTitle(key: string): Promise<string | null> {
    const body = await this.#request(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=issuetype,summary`,
      undefined,
      true,
    );
    if (body === null) return null;
    const fields = parse(IssueSchema, body).fields;
    const type = (fields.issuetype as { name?: unknown } | undefined)?.name;
    if (typeof type !== 'string' || !isSliceIssueType(this.#config, type)) return null;
    return typeof fields.summary === 'string' ? fields.summary : '';
  }

  /**
   * The keys of the slice's sub-tasks, from the slice itself, or null when it is not a slice. Jira works
   * this list out from its data, so it is right the moment a task is created; search can trail by seconds.
   */
  async #subtasksOfSlice(key: string): Promise<string[] | null> {
    const body = await this.#request(
      'GET',
      `/rest/api/3/issue/${encodeURIComponent(key)}?fields=issuetype,subtasks${tasksByLink(this.#config) ? ',issuelinks,parent' : ''}`,
      undefined,
      true,
    );
    if (body === null) return null;
    const fields = parse(IssueSchema, body).fields;
    const type = (fields.issuetype as { name?: unknown } | undefined)?.name;
    if (typeof type !== 'string' || !isSliceIssueType(this.#config, type)) return null;
    // Under feature-link the slice's tasks are the issues linked to it, not its sub-tasks.
    if (tasksByLink(this.#config)) {
      const feature = (fields.parent as { key?: unknown } | undefined)?.key;
      this.#featureOfSlice.set(key, typeof feature === 'string' ? this.#ownKey(feature) : null);
      return linkedIssueKeys(fields.issuelinks, taskLinkOf(this.#config))
        .map((linked) => this.#ownKey(linked))
        .filter((k): k is string => k !== null);
    }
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
    this.#accountId ??= accountOf(await this.#request('GET', '/rest/api/3/myself', undefined));
    return this.#accountId;
  }

  /**
   * The id of the oldest comment of our own whose last line is our marker, null when there is none, or 'gone'
   * when the issue went away while we looked.
   */
  async #findNote(key: string, marker: string): Promise<string | null | 'gone'> {
    const account = await this.#account();
    // Past the bound this throws: adding a note now could leave two with one marker.
    const found = await findOwnNote(
      (path) => this.#request('GET', path, undefined, true),
      key,
      marker,
      account,
    );
    return found === null || found === 'gone' ? found : found.id;
  }

  /** The tasks already under the slice for these refs: ref to key, the lowest key when Jira holds more than one. */
  async #existingTasks(sliceKey: string, refs: readonly string[]): Promise<Map<string, string>> {
    const byLabel = new Map(refs.map((ref) => [taskRefLabel(ref), ref]));
    const found = new Map<string, string>();
    const byLink = tasksByLink(this.#config);
    // Under feature-link the candidates are the tasks linked to the slice; with none there is nothing to find.
    const linked = byLink ? ((await this.#subtasksOfSlice(sliceKey)) ?? []) : [];
    if (byLink && linked.length === 0) return found;
    const jql =
      `project = ${jqlString(this.#config.projectKey)} AND ` +
      (byLink ? `key IN (${linked.map(jqlString).join(', ')}) ` : `parent = ${jqlString(sliceKey)} `) +
      `AND labels IN (${[...byLabel.keys()].map(jqlString).join(', ')}) ORDER BY key ASC`;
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
        if (!issueKey) continue;
        if (!byLink && (typeof parent !== 'string' || parent.toUpperCase() !== sliceKey)) continue;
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

  async #request(
    method: Method,
    path: string,
    body: unknown,
    notFoundIsNull = false,
    answersEmpty = false,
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
      // Only a rejected request explains itself: that text is about what we sent and is needed to fix the config.
      const why = response.status === 400 ? await explain(response) : '';
      throw new PortUnavailableError(
        'tracker',
        new Error(this.#withoutCredential(`${failureWords(response)}${why}`)),
      );
    }
    // Jira answers a new issue link with 201 and no body.
    if (answersEmpty) return null;
    return await readJson(response);
  }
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
