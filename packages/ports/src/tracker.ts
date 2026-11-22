import type { Feature, Slice, Task } from '@rangefinder-dev/core';

export interface SliceQuery {
  /** Exact match on the single routing field. Omitted means every team. */
  owningTeam?: string;
}

/**
 * The system of record for features, slices and tasks (Jira, Trello, ...).
 * Rangefinder reads it and, in later plans, writes gate results back to it. It never moves a ticket.
 *
 * Every method rejects with PortUnavailableError when the system cannot be reached.
 */
export interface Tracker {
  /** Slices in flight: every slice that is not yet released. */
  listSlices(query: SliceQuery): Promise<Slice[]>;
  getSlice(key: string): Promise<Slice | null>;
  getFeature(key: string): Promise<Feature | null>;
  listTasks(sliceKey: string): Promise<Task[]>;
}
