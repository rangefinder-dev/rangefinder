import type { Feature, Slice, Task, TrackerProblem } from '@rangefinder-dev/core';
import { z } from 'zod';
import { MAX_NOTE_CHARS } from './tracker-writer.js';

export interface SliceQuery {
  /** Exact match on the single routing field. Omitted means every team. */
  owningTeam?: string;
  /**
   * Which slices to keep when there are more than the tracker will return. `newest` (the default)
   * keeps the most recently updated, as a board wants; `oldest` keeps the least recently updated, for
   * a caller looking for forgotten work. A tracker that never cuts its list ignores this.
   */
  keep?: 'newest' | 'oldest';
}

export interface SliceList {
  /** In key order, numbers compared as numbers. */
  slices: Slice[];
  /** Anything that hid a slice or cut the list short. Never guessed around. */
  problems: TrackerProblem[];
}

export interface TaskList {
  tasks: Task[];
  problems: TrackerProblem[];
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
});
export type TrackerNote = z.infer<typeof TrackerNoteSchema>;

/**
 * The system of record for features, slices and tasks (Jira, Trello, ...).
 * Rangefinder reads it and, in later plans, writes gate results back to it. It never moves a ticket.
 *
 * Every method rejects with PortUnavailableError when the system cannot be reached.
 */
export interface Tracker {
  /** Slices in flight: every slice that is not yet released. */
  listSlices(query: SliceQuery): Promise<SliceList>;
  getSlice(key: string): Promise<Slice | null>;
  getFeature(key: string): Promise<Feature | null>;
  listTasks(sliceKey: string): Promise<TaskList>;
  /** The tasks of several slices in one go; each task says which slice it belongs to. */
  listTasksFor(sliceKeys: readonly string[]): Promise<TaskList>;
  /**
   * Rangefinder's own note for this marker on the slice, as `TrackerWriter.upsertNote` wrote it, or
   * null when the slice is not there to be seen (as `getSlice`) or holds no such note. Only a note the
   * writer wrote counts: words anyone else left on the ticket are never returned, whatever they look
   * like. Where there are several, the oldest, which is the one the writer would replace.
   *
   * Rejects with a ZodError, before anything is requested, for a marker that could never be one.
   */
  getNote(sliceKey: string, marker: string): Promise<TrackerNote | null>;
  /**
   * The owning teams of the slices in flight, for a tracker that knows more of them than the slices
   * show: one that shows several tickets as one slice lists it for each of those tickets' teams, and
   * a slice names only one. Without this, the teams are the owners of `listSlices({})`.
   */
  listTeams?(): Promise<string[]>;
}
