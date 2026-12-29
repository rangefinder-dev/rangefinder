import type {
  Defect,
  DefectTally,
  Feature,
  Incident,
  Slice,
  StageHistory,
  Task,
  ToilItem,
  TrackerProblem,
} from '@rangefinder-dev/core';
import { z } from 'zod';
import type { NoteVerificationReport } from './note-signing.js';
import type { NotesApart } from './slice-notes.js';
import type { StoryPlatforms } from './task-placement.js';
import { MAX_NOTE_CHARS } from './tracker-writer.js';

export interface SliceQuery {
  /** Exact match on the single routing field. Omitted means every team. */
  owningTeam?: string;
  /**
   * With `owningTeam`, also list the slices that have no owning team at all, so that work nobody
   * owns is shown and never hidden by a team's view. Slices of another team are still left out.
   */
  includeUnowned?: boolean;
  /**
   * Which slices to keep when there are more than the tracker will return. `newest` (the default)
   * keeps the most recently updated, as a board wants; `oldest` keeps the least recently updated, for
   * a caller looking for forgotten work. A tracker that never cuts its list ignores this.
   */
  keep?: 'newest' | 'oldest';
  /**
   * Also list slices released within this many days, for the views that show what went out lately.
   * Omitted, only work in flight is listed and the tracker is asked for nothing more. A tracker
   * that cannot tell when a slice was released goes by when it was last updated, and leaves out a
   * released slice with no such time. A window that is not a number of days of 1 or more lists none.
   * Released slices have a cap of their own and never use up the room of work in flight; when they
   * are cut, the list says so with a `too_many_released` problem. A tracker that reads them apart
   * from the work in flight, and fails at it, still lists the work in flight, with a
   * `released_unavailable` problem that says why the released slices are missing.
   */
  released?: { withinDays: number };
}

/** The window as whole days, or null when it is not a number of days of 1 or more. */
export function releasedWindowDays(released: SliceQuery['released']): number | null {
  const days = released?.withinDays;
  if (typeof days !== 'number' || !Number.isFinite(days) || days < 1) return null;
  return Math.floor(days);
}

export interface SliceList {
  /** In key order, numbers compared as numbers. */
  slices: Slice[];
  /** Anything that hid a slice or cut the list short. Never guessed around. */
  problems: TrackerProblem[];
}

/**
 * The features that are not finished, whether or not any slice of theirs is in flight, for the
 * roadmap: it is how a feature with no slice at all is known of.
 */
export interface FeatureList {
  /**
   * In key order. `slices` is how many slices the feature has in all, at any stage and for any
   * team: nought is a feature nobody has sliced, which is not the same as one whose slices are
   * all out or all another team's.
   */
  features: Array<{
    feature: Feature;
    slices: number;
    /** How many of those slices are out (released or closed), where the tracker can say. */
    released?: number;
  }>;
  problems: TrackerProblem[];
}

export interface TaskList {
  tasks: Task[];
  problems: TrackerProblem[];
}

export interface DefectQuery {
  /**
   * That team's defects and, with them, the defects no team owns: those need routing, and every
   * team is shown them until someone does. Omitted means every defect.
   */
  owningTeam?: string;
}

export interface DefectList {
  /**
   * In key order, numbers compared as numbers. Those past proved are listed too: the
   * Release board shows them. A tracker that has to cut its list gives the Release board's defects
   * (proved, and past it) room of their own: those past proved never take
   * the room of a defect the Team board shows, and those at Proved, which are on both
   * boards, are kept ahead of the Team board's cut. Of each it keeps the urgent ones, and after
   * them the most recently updated, and says each cut as a `too_many_defects` problem whose `cut`
   * names the board: `listed` for the Team board's, `release-listed` for the Release board's.
   */
  defects: Defect[];
  /** Anything that hid a defect or cut the list short. Never guessed around. */
  problems: TrackerProblem[];
  /**
   * How many defects there were in all, from a tracker whose list may not name every one: a count
   * must be of every defect, listed or not. Left out, the list is every defect and is its own tally.
   */
  tally?: DefectTally;
  /**
   * False when the tracker has no way to say which team owns a defect, so that `owningTeam: null`
   * means "cannot be known" and not "needs routing". Left out, teams are known.
   */
  teamsKnown?: boolean;
}

export interface IncidentList {
  incidents: Incident[];
  /** Anything that cut the list short. Never guessed around. */
  problems: TrackerProblem[];
  /** How many recognised incidents were looked at and are not in the list for being closed too long ago. */
  notRead: number;
}

export interface ToilList {
  items: ToilItem[];
  problems: TrackerProblem[];
}

export interface StageHistoryQuery {
  /**
   * That team's slices and that team's defects. A defect no team owns is nobody's yet, so it is in
   * no team's history; it is in the history of every team together. Omitted means every team.
   */
  owningTeam?: string;
}

export interface StageHistoryOptions {
  /**
   * How far back the reading goes. A tracker holds it to its own bounds (never more than
   * MAX_HISTORY_WEEKS whole weeks) and says in `since` what it used.
   */
  since: Date;
}

export interface StageHistoryList {
  /**
   * The slices and defects that changed in the window or are still in flight, each with the times
   * it entered each stage, in key order. A time before the window is kept where the tracker has
   * it: a span that began earlier is measured from where it began.
   */
  items: StageHistory[];
  /** The start of the window actually read. */
  since: string;
  /**
   * Whatever makes the history less than whole, as plain sentences: a cap that was reached, a
   * status that is not mapped to a stage (named, never guessed), changes the tracker no longer has.
   */
  notes: string[];
  /**
   * Whether defects were read at all. False where the tracker is not set up to read them: no
   * defect in `items` then means "not read", never "none raised".
   */
  defectsRead: boolean;
  /**
   * When this reading was made, where the tracker holds a reading for a while and this is one it
   * held. Left out when it was made for this asking.
   */
  readAt?: string;
  /** How long the tracker may hold a reading of the history, in milliseconds. Left out when it holds none. */
  heldForMs?: number;
}

/** The longest name a note is read as recorded for: the writer never writes a longer one. */
export const MAX_NOTE_NAME_CHARS = 80;

/** One of Rangefinder's own notes on a slice, as `TrackerWriter.upsertNote` left it. */
export const TrackerNoteSchema = z.strictObject({
  /**
   * The note's words as they were given to the writer (after its plain-text tidying), without the
   * line that says who it was recorded for and without the marker line. Cut to MAX_NOTE_CHARS if what
   * is stored has since grown longer: stored content is never a reason to fail.
   */
  text: z.string().max(MAX_NOTE_CHARS),
  /** The name the note says it was recorded on behalf of, or null when it does not say. */
  by: z.string().min(1).max(MAX_NOTE_NAME_CHARS).nullable(),
  /**
   * Only for a slice the tracker shows from several stories: which of them the note is on, every
   * story of the slice, and which others hold a note of the same kind. See `NoteStories`.
   */
  stories: z
    .strictObject({
      on: z.string().min(1).max(100),
      id: z.string().max(100).optional(),
      title: z.string().max(300).optional(),
      members: z.array(z.string().min(1).max(100)).min(1).max(100),
      also: z.array(z.string().min(1).max(100)).max(100),
      at: z.string().max(40).nullable().optional(),
      recorded: z
        .strictObject({
          title: z.string().min(1).max(300),
          under: z.string().min(1).max(100),
          members: z.array(z.string().min(1).max(100)).min(1).max(100),
          part: z.string().max(80).optional(),
          at: z.number().int().min(0).optional(),
          taken: z.strictObject({ by: z.string().max(100), on: z.string().max(10) }).optional(),
          of: z.array(z.string().max(210)).max(100).optional(),
        })
        .nullable()
        .optional(),
      others: z
        .array(
          z.strictObject({
            on: z.string().min(1).max(100),
            id: z.string().max(100).optional(),
            text: z.string().max(MAX_NOTE_CHARS),
            by: z.string().min(1).max(MAX_NOTE_NAME_CHARS).nullable(),
            at: z.string().max(40).nullable(),
            part: z.string().max(80).optional(),
          }),
        )
        .max(200)
        .optional(),
      left: z.array(z.string().min(1).max(100)).max(100).optional(),
      over: z.boolean().optional(),
      incomplete: z.boolean().optional(),
    })
    .optional(),
});
export type TrackerNote = z.infer<typeof TrackerNoteSchema>;

/**
 * Where the rank on slices is read from (a field's id, or a few words), or why the slices last
 * listed carry none. `settable: false` says that no setting would change it (the tracker is
 * reordering its own ranks, say), so a check names none.
 */
export type RankSource = { from: string } | { from: null; why: string; settable?: false };

/**
 * The system of record for features, slices and tasks (Jira, Trello, ...).
 * Rangefinder reads it and, in later plans, writes gate results back to it. It never moves a ticket.
 *
 * Every method rejects with PortUnavailableError when the system cannot be reached.
 */
/**
 * The three automations the book asks a tracker to have. Rangefinder performs none of them: it
 * can only say whether the tracker appears to have them, where the tracker can be asked.
 */
export const BOOK_AUTOMATIONS = ['close-on-release', 'flag-defect-without-team', 'record-resolved'] as const;
export type BookAutomation = (typeof BOOK_AUTOMATIONS)[number];

/**
 * What a tracker says of one of them. `unreadable` whenever it cannot tell, with why in a few
 * words of the adapter's own: an adapter never answers "present" or "missing" on a guess.
 */
export type AutomationFinding =
  | { state: 'present' }
  | { state: 'missing' }
  | { state: 'unreadable'; reason: string };

export type AutomationReading = Record<BookAutomation, AutomationFinding>;

/** One gate note a person wrote themselves, as the tracker holds it. */
export interface PersonGateNote {
  /** Its text, without the marker line: untrusted. */
  text: string;
  /** The tracker's own name for the account that wrote the comment. Null when it does not say. */
  author: string | null;
  /** When the tracker says the comment was made. Null when it does not say. */
  at: string | null;
}

export interface Tracker {
  /**
   * Slices in flight: every slice that is not yet released. With `query.released`, the slices
   * released within that many days as well.
   */
  listSlices(query: SliceQuery): Promise<SliceList>;
  getSlice(key: string): Promise<Slice | null>;
  getFeature(key: string): Promise<Feature | null>;
  /**
   * The features that are not finished, each with how many slices it has in all. Read-only. A
   * tracker without this lists none: a feature with no slice is then not known of, and the
   * roadmap says so.
   */
  listFeatures?(): Promise<FeatureList>;
  /**
   * The category the tracker puts each status in (`new`, `indeterminate` or `done`), by the
   * status's name. Read-only. A tracker without this says nothing of it, and a check that needs
   * it says it could not tell.
   */
  statusCategories?(): Promise<ReadonlyMap<string, string>>;
  listTasks(sliceKey: string): Promise<TaskList>;
  /** The tasks of several slices in one go; each task says which slice it belongs to. */
  listTasksFor(sliceKeys: readonly string[]): Promise<TaskList>;
  /**
   * Rangefinder's own note for this marker on the slice, as `TrackerWriter.upsertNote` wrote it, or
   * null when the slice is not there to be seen (as `getSlice`) or holds no such note. Only a note the
   * writer wrote counts: words anyone else left on the ticket are never returned, whatever they look
   * like. Where there are several, the oldest, which is the one the writer would replace.
   *
   * A tracker that shows several stories as one slice answers for the slice from any of its
   * stories' keys: the note is looked for on every one of them, and where more than one holds it,
   * the one written last is answered, with `stories` saying where it was found and where else.
   *
   * Rejects with a ZodError, before anything is requested, for a marker that could never be one.
   */
  getNote(sliceKey: string, marker: string): Promise<TrackerNote | null>;
  /**
   * Rangefinder's own note with this marker on a feature's ticket, as `upsertFeatureNote` left
   * it. Null when there is none, and for a key that is not a feature. Absent from a tracker that
   * keeps no notes on features.
   */
  getFeatureNote?(featureKey: string, marker: string): Promise<TrackerNote | null>;
  /**
   * Several of Rangefinder's own notes on one feature's ticket, by marker, in ONE reading of the
   * ticket: what `getFeatureNote` would answer for each. A tracker without this is asked with
   * `getFeatureNote`, once per marker.
   */
  getFeatureNotes?(
    featureKey: string,
    markers: readonly string[],
  ): Promise<Record<string, TrackerNote | null>>;
  /**
   * Several of Rangefinder's own notes on one slice, by marker, in ONE reading of the ticket: what
   * `getNote` would answer for each, null for a marker with no note and for every marker when the
   * slice is not there. A tracker without this is asked with `getNote`, once per marker.
   */
  getNotes?(sliceKey: string, markers: readonly string[]): Promise<Record<string, TrackerNote | null>>;
  /**
   * What is found of the signature of each of Rangefinder's own notes on one ticket (see
   * `note-signing.ts`), in ONE reading of the ticket. Null when signing is not on for this tracker,
   * and for a ticket that is not there. Only reads; a state other than "signed" is advice and
   * changes nothing about how the notes are read. Absent from a tracker that cannot sign.
   */
  verifyNotes?(sliceKey: string): Promise<NoteVerificationReport | null>;
  /**
   * Only a tracker that shows several stories as one slice has this. For each of these tickets
   * of the slice type, in ONE reading of its stories: the key of the slice it is shown as (its
   * own key for a ticket that is a slice by itself), or null for a platform's story that the
   * reading does not hold (out of scope, or in a status that is left out): which slice that one
   * belongs to is not known, and nothing can be read from it or kept on it. `title` is the
   * ticket's title as the tracker gave it. Rejects when the stories cannot be read.
   */
  slicesOf?(tickets: ReadonlyArray<{ key: string; title: string }>): Promise<Array<string | null>>;
  /**
   * Only a tracker that shows several stories as one slice has this. For such a slice (asked for
   * by any of its stories' keys): which stories that have left it are still read for their notes,
   * and which notes on its stories were not made for it and so count for nothing. Null for a
   * key that is not such a slice.
   */
  notesApart?(sliceKey: string): Promise<NotesApart | null>;
  /**
   * Only a tracker that shows several stories as one slice has this. For each key: the title key
   * the slice is known by, which stays the same when the story it is shown under changes; null
   * for a slice that is one ticket and is known by its own key. Nothing but the stories is read.
   */
  titlesOf?(sliceKeys: readonly string[]): Promise<Array<string | null>>;
  /**
   * True for a tracker that keeps notes by a slice's title (it shows several stories as one
   * slice). Where it is not, a page's writes are held to nothing more than they always were,
   * and nothing more is read for them.
   */
  readonly notesByTitle?: boolean;
  /**
   * For a slice shown from several stories, one for each platform: its stories with their
   * platforms, and the repos each platform has. What decides which story a task of an approved
   * plan goes under. Null for any other slice. `fresh`: from a reading of the stories made now.
   * Absent from a tracker that never shows a slice from several stories.
   */
  storyPlatforms?(sliceKey: string, options?: { fresh?: boolean }): Promise<StoryPlatforms | null>;
  /**
   * Drops whatever the tracker holds of notes it read a moment ago, and nothing else: called
   * before a note is read in order to be written, and to be read back. A tracker that holds
   * none has no need of it.
   */
  forgetNotes?(): void;
  /**
   * Whether the one item named is a slice, from ONE reading of that item alone (its type and its
   * parent, nothing else, and no list): true for a slice or a story of one, false for anything
   * else, a task, a defect and an item that is not there among them. Nothing is held or dropped
   * for it. Rejects as the tracker does when it cannot be read. A tracker without this cannot say.
   */
  isSlice?(key: string): Promise<boolean>;
  /**
   * The owning teams of the slices in flight, for a tracker that knows more of them than the slices
   * show: one that shows several tickets as one slice lists it for each of those tickets' teams, and
   * a slice names only one. Without this, the teams are the owners of `listSlices({})`.
   */
  listTeams?(): Promise<string[]>;
  /**
   * The repositories (owner/name) the tracker's own development information links to these
   * tickets, through the code host's app: where a branch, commit or pull request names a ticket.
   * Reads only; one list for all the keys, sorted, with nothing for a ticket it does not know or
   * cannot read. A tracker without this has no such information.
   */
  developmentRepos?(keys: readonly string[]): Promise<string[]>;
  /**
   * Where `Slice.rank` comes from, for a check of the setup to say. A tracker without this says
   * nothing either way. It never rejects for want of a rank: that is an answer, with its reason.
   */
  rankSource?(): Promise<RankSource>;
  /**
   * What the tracker's own narrowing of the list currently lets through, as a few short lines of
   * plain text for `rangefinder check`: for a tracker scoped to sprints, which sprints. Empty when
   * there is nothing to say. A tracker without this has nothing to say.
   */
  scopeNotes?(): Promise<string[]>;
  /**
   * The defects that are not yet released, for the Team board's rows of defects and the Release
   * board's two columns before Released. Whatever narrows
   * the list of slices (a sprint, a label, a feature) does not narrow this: a defect raised with no
   * sprint and no team is exactly the one that must not vanish. Read-only. A tracker without this
   * has no defects.
   */
  listDefects?(query: DefectQuery): Promise<DefectList>;
  /**
   * The production incidents: those open, and those closed in the last INCIDENT_CLOSED_DAYS days,
   * recognised as the config file says (an issue type or a label, in the configured scope). In
   * key order, at most MAX_INCIDENTS, the most recently updated kept. A team's own and those no
   * team owns. They are not slices. Read-only. A tracker without this recognises no incident.
   */
  listIncidents?(query: { owningTeam?: string }): Promise<IncidentList>;
  /** The open toil items, recognised the same way. A tracker without this recognises none. */
  listToil?(query: { owningTeam?: string }): Promise<ToilList>;
  /**
   * The one incident named, open or closed however long ago, from ONE reading of that item
   * alone. Null for a key that is not an incident the tracker recognises and may see. A tracker
   * without this recognises no incident.
   */
  getIncident?(key: string): Promise<Incident | null>;
  /** The one toil item named, the same way. A tracker without this recognises none. */
  getToilItem?(key: string): Promise<ToilItem | null>;
  /**
   * Rangefinder's own note with this marker on an incident's or a toil item's ticket, as
   * `TrackerWriter.upsertItemNote` left it: one listing of that ticket's comments. Null when it
   * has none; a comment by anybody else is never read as ours. What the item is, is the caller's
   * to have read (`getIncident`, `getToilItem`): nothing here asks. Absent from a tracker that
   * recognises neither.
   */
  getItemNote?(key: string, marker: string): Promise<TrackerNote | null>;
  /**
   * Whether this tracker reads defects: true only where it is set up to. Where it is not,
   * `listDefects` answers with none, and that must never be read as "there are none". A tracker
   * without this is taken to read defects exactly when it has `listDefects`.
   */
  readsDefects?(): boolean;
  /**
   * When slices and defects entered each stage, from the tracker's own record of changes, for the
   * flow measures. Bounded in every direction (a window, a cap on issues, a cap on pages) and held
   * for minutes, so a page that asks often costs the tracker one reading. Nothing in the answer
   * names a person. A tracker without this has no history, and every measure says so.
   */
  stageHistory?(query: StageHistoryQuery, options: StageHistoryOptions): Promise<StageHistoryList>;
  /**
   * Drops whatever the tracker holds of its own earlier readings, so that the next read asks
   * afresh: called after something was changed in the tracker. A tracker that holds nothing has
   * no need of it.
   */
  forget?(): void;
  /**
   * The gate notes people wrote themselves on the slice's ticket (`TrackerMoves.addGateNote`),
   * oldest first. Anybody who can comment can write one, so nothing in its text is taken for who
   * wrote it or when: those are the comment's own author and time, as the tracker reports them.
   */
  personGateNotes?(sliceKey: string): Promise<PersonGateNote[]>;
  /**
   * Whether the tracker appears to have the book's three automations. Reads only. Left out by a
   * tracker that has no way to be asked; `unreadable` for each one an adapter cannot tell.
   */
  automations?(): Promise<AutomationReading>;
}
