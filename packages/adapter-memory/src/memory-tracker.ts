import {
  type Feature,
  historySince,
  INCIDENT_CLOSED_DAYS,
  type Incident,
  isReleased,
  MAX_HISTORY_WEEKS,
  MAX_INCIDENTS,
  MAX_TOIL_ITEMS,
  type Slice,
  type StageHistory,
  type ToilItem,
} from '@rangefinder-dev/core';
import {
  type AutomationFinding,
  type AutomationReading,
  answerFor,
  BOOK_AUTOMATIONS,
  type DefectList,
  type DefectQuery,
  type FeatureList,
  type IncidentList,
  MAX_NOTE_CHARS,
  MAX_NOTE_NAME_CHARS,
  NoteMarkerSchema,
  type NoteStories,
  type NotesApart,
  notesApart,
  type PersonGateNote,
  PortUnavailableError,
  type RankSource,
  releasedWindowDays,
  type SliceList,
  type SliceQuery,
  type StageHistoryList,
  type StageHistoryOptions,
  type StageHistoryQuery,
  type StoryPlatforms,
  type TaskList,
  type ToilList,
  type Tracker,
  type TrackerNote,
} from '@rangefinder-dev/ports';
import {
  gatherMemoryNotes,
  type MemoryNote,
  type MemoryStore,
  shareStore,
  sliceOfStory,
  storiesOf,
  storyPlatformsOf,
} from './memory-store.js';
import type { TrackerSeed } from './sample-data.js';

/** The line `noteAttribution` writes, with the name it carries. */
const ATTRIBUTION = /^Recorded by Rangefinder on behalf of (.+)\.$/;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface InMemoryTrackerOptions {
  /** The time in milliseconds, for tests of what counts as recently released. Default: the clock. */
  now?: () => number;
}

/** A Tracker held in memory, for tests and for the demo. */
export class InMemoryTracker implements Tracker {
  readonly #seed: TrackerSeed;
  readonly #store: MemoryStore;
  readonly #now: () => number;
  #failNext = false;

  constructor(seed: TrackerSeed, options: InMemoryTrackerOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#seed = onlyOneKind(structuredClone(seed));
    // So that a writer built from this tracker writes to what this tracker reads.
    this.#store = shareStore(this, this.#seed);
    this.#store.now = this.#now;
    // Only a seed that names incidents, or toil items, has a reading of them.
    if (this.#seed.incidents) {
      this.listIncidents = (query) => this.#listIncidents(query);
      this.getIncident = async (key) => {
        this.#maybeFail();
        const found = (this.#seed.incidents ?? []).find((one) => one.key === key);
        // When it was opened is the seed's to say, and is never made up: null where it says none.
        return found ? { ...structuredClone(found), openedAt: found.openedAt ?? null } : null;
      };
    }
    if (this.#seed.toil) {
      this.listToil = (query) => this.#listToil(query);
      this.getToilItem = async (key) => {
        this.#maybeFail();
        const found = (this.#seed.toil ?? []).find((one) => one.key === key);
        return found ? structuredClone(found) : null;
      };
    }
    if (this.#seed.incidents || this.#seed.toil || this.#seed.releaseRecords) {
      this.getItemNote = async (key, marker) => {
        const wanted = NoteMarkerSchema.parse(marker);
        this.#maybeFail();
        if (!this.#isItem(key)) return null;
        const note = this.#store.notes.find((n) => n.sliceKey === key && n.marker === wanted);
        if (!note) return null;
        const by = note.attribution.match(ATTRIBUTION)?.[1] ?? null;
        return {
          text: note.text.slice(0, MAX_NOTE_CHARS),
          by: by !== null && by.length <= MAX_NOTE_NAME_CHARS ? by : null,
        };
      };
    }
  }

  listIncidents?: (query: { owningTeam?: string }) => Promise<IncidentList>;
  listToil?: (query: { owningTeam?: string }) => Promise<ToilList>;
  getIncident?: (key: string) => Promise<Incident | null>;
  getToilItem?: (key: string) => Promise<ToilItem | null>;
  getItemNote?: (key: string, marker: string) => Promise<TrackerNote | null>;

  /** Whether the key is an incident's or a toil item's. */
  #isItem(key: string): boolean {
    return (
      (this.#seed.incidents ?? []).some((one) => one.key === key) ||
      (this.#seed.toil ?? []).some((one) => one.key === key) ||
      // A release is an issue of its own: notes about it (its flag, its decision) are kept on it.
      (this.#seed.releaseRecords ?? []).some((one) => one.key === key)
    );
  }

  /** The seed's incidents: those open, and those closed in the last INCIDENT_CLOSED_DAYS days. */
  async #listIncidents(query: { owningTeam?: string }): Promise<IncidentList> {
    this.#maybeFail();
    const since = this.#now() - INCIDENT_CLOSED_DAYS * 24 * 3600_000;
    const mine = (this.#seed.incidents ?? []).filter(
      (one) =>
        query.owningTeam === undefined || one.owningTeam === null || one.owningTeam === query.owningTeam,
    );
    const shown = mine.filter(
      (one) => one.open || one.closedAt === null || Date.parse(one.closedAt) >= since,
    );
    const incidents = structuredClone(shown).sort((x, y) =>
      x.key.localeCompare(y.key, 'en', { numeric: true }),
    );
    return {
      incidents: incidents.slice(0, MAX_INCIDENTS),
      problems: [],
      notRead: mine.length - shown.length,
    };
  }

  async #listToil(query: { owningTeam?: string }): Promise<ToilList> {
    this.#maybeFail();
    const items = structuredClone(
      (this.#seed.toil ?? []).filter(
        (one) =>
          query.owningTeam === undefined || one.owningTeam === null || one.owningTeam === query.owningTeam,
      ),
    ).sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }));
    return { items: items.slice(0, MAX_TOIL_ITEMS), problems: [] };
  }

  /** The next call rejects with PortUnavailableError, as a real tracker would during an outage. */
  failNextCall(): void {
    this.#failNext = true;
  }

  /**
   * For tests: one story of a slice shown from several leaves it, as when it is retitled or goes
   * out of scope. Its tasks go with it: the story and the tasks under it are no longer the
   * slice's, and stay where they are. The story the slice is shown under cannot leave this way.
   */
  storyLeaves(story: string): void {
    const slice = this.#seed.slices.find((one) => one.key !== story && one.grouped?.from.includes(story));
    if (!slice?.grouped) return;
    slice.grouped.from = slice.grouped.from.filter((key) => key !== story);
    for (const task of this.#seed.tasks) {
      if (task.sliceKey === slice.key && (task.key === story || task.under === story)) task.sliceKey = story;
    }
  }

  async listSlices(query: SliceQuery): Promise<SliceList> {
    this.#maybeFail();
    const days = releasedWindowDays(query.released);
    // Like a real tracker, the seed says when a slice last changed, not when it was released.
    const since = days === null ? null : this.#now() - days * DAY_MS;
    const recent = (s: Slice): boolean => {
      if (since === null || s.updatedAt === null) return false;
      const updated = Date.parse(s.updatedAt);
      return !Number.isNaN(updated) && updated >= since;
    };
    const slices = structuredClone(
      this.#seed.slices.filter(
        (s) =>
          (!isReleased(s.stage) || recent(s)) &&
          (query.owningTeam === undefined ||
            s.owningTeam === query.owningTeam ||
            (query.includeUnowned === true && s.owningTeam === null)),
      ),
    );
    slices.sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }));
    return { slices, problems: [] };
  }

  /** The ranks are whatever the seed's slices carry: there is no field to find and nothing to fail. */
  async rankSource(): Promise<RankSource> {
    return { from: 'the sample data' };
  }

  async isSlice(key: string): Promise<boolean> {
    this.#maybeFail();
    // `storiesOf` answers null for a key of no slice: a task, a defect, an incident and a toil item are none.
    return this.#seed.slices.some((s) => s.key === key) || storiesOf(this.#seed, key) !== null;
  }

  async getSlice(key: string): Promise<Slice | null> {
    this.#maybeFail();
    // Any story of a slice shown from several opens that slice, under the key it is shown under.
    const lead = storiesOf(this.#seed, key)?.[0];
    const found =
      this.#seed.slices.find((s) => s.key === key) ?? this.#seed.slices.find((s) => s.key === lead);
    if (!found) return null;
    return structuredClone(found);
  }

  async getFeature(key: string): Promise<Feature | null> {
    this.#maybeFail();
    const feature = structuredClone(this.#seed.features.find((f) => f.key === key) ?? null);
    if (feature && feature.owningTeam === undefined) {
      // The sample's features hold no team themselves: it is the team their slices have.
      const team = this.#seed.slices.find((s) => s.featureKey === key && s.owningTeam !== null)?.owningTeam;
      if (team) feature.owningTeam = team;
    }
    return feature;
  }

  /** Every feature of the seed, with how many of the seed's slices are its own, at any stage. */
  async listFeatures(): Promise<FeatureList> {
    this.#maybeFail();
    const features = structuredClone(this.#seed.features)
      .sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }))
      .map((feature) => {
        const own = this.#seed.slices.filter((slice) => slice.featureKey === feature.key);
        return {
          feature,
          slices: own.length,
          released: own.filter((slice) => isReleased(slice.stage)).length,
        };
      });
    return { features, problems: [] };
  }

  async listTasks(sliceKey: string): Promise<TaskList> {
    return this.listTasksFor([sliceKey]);
  }

  async listTasksFor(sliceKeys: readonly string[]): Promise<TaskList> {
    this.#maybeFail();
    const wanted = new Set(sliceKeys);
    return { tasks: structuredClone(this.#seed.tasks.filter((t) => wanted.has(t.sliceKey))), problems: [] };
  }

  /** The seed's defects that are not released: a team's own, and with them those no team owns. */
  async listDefects(query: DefectQuery): Promise<DefectList> {
    this.#maybeFail();
    const defects = structuredClone(
      (this.#seed.defects ?? []).filter(
        (d) =>
          d.stage !== 'released' &&
          (query.owningTeam === undefined || d.owningTeam === null || d.owningTeam === query.owningTeam),
      ),
    );
    defects.sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }));
    return { defects, problems: [] };
  }

  /**
   * The book's three automations, as the seed says they are. The sample data has none to read,
   * so each is unreadable unless a seed (a test's) says otherwise: nothing is ever guessed.
   */
  async automations(): Promise<AutomationReading> {
    const said = this.#seed.automations ?? {};
    const one = (state: 'present' | 'missing' | undefined): AutomationFinding =>
      state === undefined
        ? { state: 'unreadable', reason: 'the sample data has no automation rules to read' }
        : { state };
    return Object.fromEntries(BOOK_AUTOMATIONS.map((name) => [name, one(said[name])])) as AutomationReading;
  }

  /** The gate notes people wrote themselves on the ticket, oldest first. */
  async personGateNotes(sliceKey: string): Promise<PersonGateNote[]> {
    this.#maybeFail();
    return this.#store.personGateNotes
      .filter((held) => held.key === sliceKey)
      .map(({ text, author, at }) => ({ text, author, at }));
  }

  /** By its seed: a seed with no list of defects is a tracker that reads none. */
  readsDefects(): boolean {
    return this.#seed.defects !== undefined;
  }

  /**
   * The seed's history, for the tickets that changed in the window or are still in flight. Where a
   * ticket now stands somewhere its history does not end (it was moved since), that is added as
   * its latest move; a ticket with no history at all is given where it stands now, marked as one
   * whose beginning is not known.
   */
  async stageHistory(query: StageHistoryQuery, options: StageHistoryOptions): Promise<StageHistoryList> {
    this.#maybeFail();
    const now = this.#now();
    const earliest = historySince(new Date(now), MAX_HISTORY_WEEKS).getTime();
    const asked = options.since.getTime();
    const since = Number.isFinite(asked) ? Math.max(asked, earliest) : earliest;
    const told = new Map((this.#seed.history ?? []).map((item) => [item.key, structuredClone(item)]));
    let unrecorded = 0;
    const standing = [
      // A spike or enabling work says what it is, so that a report counts it apart from slices.
      ...this.#seed.slices.map((slice) => ({ ...slice, kind: slice.kind ?? ('slice' as const) })),
      ...(this.#seed.defects ?? []).map((defect) => ({ ...defect, kind: 'defect' as const })),
    ];
    for (const ticket of standing) {
      const at = ticket.updatedAt ?? new Date(now).toISOString();
      const item = told.get(ticket.key);
      if (!item) {
        unrecorded += 1;
        told.set(ticket.key, {
          key: ticket.key,
          kind: ticket.kind,
          owningTeam: ticket.owningTeam,
          transitions: [{ stage: ticket.stage, at }],
          partial: true,
        });
      } else {
        item.kind = ticket.kind;
      }
      if (item && item.transitions.at(-1)?.stage !== ticket.stage) {
        const last = item.transitions.at(-1)?.at;
        // Never before the move it follows: a history is in order of time.
        item.transitions.push({ stage: ticket.stage, at: last !== undefined && last > at ? last : at });
      }
    }
    const items: StageHistory[] = [...told.values()].filter((item) => {
      if (query.owningTeam !== undefined && item.owningTeam !== query.owningTeam) return false;
      const last = item.transitions.at(-1);
      if (!last) return false;
      return !isReleased(last.stage) || item.transitions.some((one) => Date.parse(one.at) >= since);
    });
    items.sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }));
    return {
      items,
      since: new Date(since).toISOString(),
      defectsRead: this.readsDefects(),
      notes:
        unrecorded > 0
          ? [
              `${unrecorded} ticket${unrecorded === 1 ? ' has' : 's have'} no recorded history: only where ${unrecorded === 1 ? 'it stands' : 'they stand'} now is known.`,
            ]
          : [],
    };
  }

  async getNote(sliceKey: string, marker: string): Promise<TrackerNote | null> {
    const wanted = NoteMarkerSchema.parse(marker);
    this.#maybeFail();
    const stories = sliceOfStory(this.#seed, sliceKey);
    if (!stories && !this.#seed.slices.some((slice) => slice.key === sliceKey)) return null;
    // The writer keeps one note per marker on a ticket and replaces it in place, so the first is the only one.
    const on = (key: string) => this.#store.notes.find((n) => n.sliceKey === key && n.marker === wanted);
    const read = (note: MemoryNote): TrackerNote => {
      const by = note.attribution.match(ATTRIBUTION)?.[1] ?? null;
      return {
        text: note.text.slice(0, MAX_NOTE_CHARS),
        by: by !== null && by.length <= MAX_NOTE_NAME_CHARS ? by : null,
      };
    };
    if (!stories) {
      const note = on(sliceKey);
      return note ? read(note) : null;
    }
    // A slice shown from several stories: by the rules every tracker shares for which notes are its own.
    const answer = answerFor(await gatherMemoryNotes(this.#store, stories), wanted);
    if (!answer) return null;
    // The order of writing stood for the time: it is no time to hand on.
    return { text: answer.text, by: answer.by, stories: timeless(answer.stories) };
  }

  /** The slice each ticket is shown as: the one it is a story of, or itself. Every story here can hold a note. */
  async slicesOf(tickets: ReadonlyArray<{ key: string; title: string }>): Promise<Array<string | null>> {
    this.#maybeFail();
    return tickets.map((ticket) => storiesOf(this.#seed, ticket.key)?.[0] ?? ticket.key);
  }

  async titlesOf(sliceKeys: readonly string[]): Promise<Array<string | null>> {
    return sliceKeys.map((key) => sliceOfStory(this.#seed, key)?.title ?? null);
  }

  /** The stories of a slice shown from several, with their platforms, and each platform's repos. */
  async storyPlatforms(sliceKey: string): Promise<StoryPlatforms | null> {
    this.#maybeFail();
    return storyPlatformsOf(this.#seed, sliceKey);
  }

  /** Whether any slice here is shown from several stories, and so keeps its notes by its title. */
  get notesByTitle(): boolean {
    return this.#seed.slices.some((slice) => (slice.grouped?.from.length ?? 0) > 1);
  }

  async notesApart(sliceKey: string): Promise<NotesApart | null> {
    this.#maybeFail();
    const stories = sliceOfStory(this.#seed, sliceKey);
    if (!stories) return null;
    const apart = notesApart(await gatherMemoryNotes(this.#store, stories));
    // Another slice of the sample that is still known by a title notes here were made under.
    const alive = [...new Set(apart.notCounted.flatMap((note) => (note.title === null ? [] : [note.title])))]
      .map((title) => ({
        title,
        stories: this.#seed.slices
          .filter((slice) => sliceOfStory(this.#seed, slice.key)?.title === title)
          .map((slice) => slice.key)
          .filter((key) => !apart.members.includes(key)),
      }))
      .filter((one) => one.stories.length > 0);
    return { ...apart, alive };
  }

  /** The note with this marker on a feature's own ticket. Null for a key that is no feature. */
  async getFeatureNote(featureKey: string, marker: string): Promise<TrackerNote | null> {
    const wanted = NoteMarkerSchema.parse(marker);
    this.#maybeFail();
    if (!this.#seed.features.some((feature) => feature.key === featureKey)) return null;
    const note = this.#store.notes.find((n) => n.sliceKey === featureKey && n.marker === wanted);
    if (!note) return null;
    const by = note.attribution.match(ATTRIBUTION)?.[1] ?? null;
    return {
      text: note.text.slice(0, MAX_NOTE_CHARS),
      by: by !== null && by.length <= MAX_NOTE_NAME_CHARS ? by : null,
    };
  }

  /** Each marker's note as `getNote` gives it: there is no ticket to read, so nothing to read once. */
  async getNotes(sliceKey: string, markers: readonly string[]): Promise<Record<string, TrackerNote | null>> {
    const wanted = markers.map((marker) => NoteMarkerSchema.parse(marker));
    this.#maybeFail();
    const found: Record<string, TrackerNote | null> = {};
    for (const marker of wanted) found[marker] = await this.getNote(sliceKey, marker);
    return found;
  }

  #maybeFail(): void {
    if (this.#failNext) {
      this.#failNext = false;
      throw new PortUnavailableError('tracker');
    }
  }
}

/** What a note says of where it was found, without the times: here they were only an order. */
function timeless(stories: NoteStories | undefined): NoteStories | undefined {
  if (!stories) return undefined;
  const { at: _at, ...rest } = stories;
  return {
    ...rest,
    ...(stories.others ? { others: stories.others.map((other) => ({ ...other, at: null })) } : {}),
  };
}

/**
 * The one place that makes an item one kind of thing. What the seed names as an incident is an
 * incident and nothing else; what it names as a toil item, and not as an incident, is a toil
 * item and nothing else. Such an item is no slice and no defect, its tasks are no slice's, and
 * it is in no history: every reading is made from what is left. The order is fixed: an incident,
 * then a toil item, then everything else.
 */
function onlyOneKind(seed: TrackerSeed): TrackerSeed {
  if (!seed.incidents && !seed.toil) return seed;
  const incidents = new Set((seed.incidents ?? []).map((one) => one.key));
  if (seed.toil) seed.toil = seed.toil.filter((one) => !incidents.has(one.key));
  const other = new Set([...incidents, ...(seed.toil ?? []).map((one) => one.key)]);
  seed.slices = seed.slices.filter((one) => !other.has(one.key));
  seed.tasks = seed.tasks.filter((one) => !other.has(one.key) && !other.has(one.sliceKey));
  if (seed.defects) seed.defects = seed.defects.filter((one) => !other.has(one.key));
  if (seed.history) seed.history = seed.history.filter((one) => !other.has(one.key));
  return seed;
}
