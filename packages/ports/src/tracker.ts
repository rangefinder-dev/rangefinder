import type { Feature, Slice, Task, TrackerProblem } from '@rangefinder-dev/core';

export interface SliceQuery {
  /** Exact match on the single routing field. Omitted means every team. */
  owningTeam?: string;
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
}
