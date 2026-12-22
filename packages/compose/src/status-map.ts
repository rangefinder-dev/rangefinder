import {
  type FieldSuggestion,
  JiraTracker,
  suggestFields,
  suggestStatusMap,
} from '@rangefinder-dev/adapter-jira';
import { stageWritten } from '@rangefinder-dev/core';

/** What Jira's workflow suggests for `tracker.statusMap`: every status with its stage or none, and the map. */
export interface StatusMapSuggestion {
  statuses: Array<{ status: string; stage: string | null; category: string | null }>;
  /** The suggested map, as the file writes it. */
  map: Record<string, string>;
  /** Statuses whose names say no stage: left for a person. */
  unplaced: string[];
}

/** Read from the site, and changes nothing. Null where the tracker is not Jira. */
export async function suggestStatusMapFrom(tracker: unknown): Promise<StatusMapSuggestion | null> {
  if (!(tracker instanceof JiraTracker)) return null;
  const got = suggestStatusMap(await tracker.names());
  return {
    statuses: got.statuses.map((one) => ({
      status: one.status,
      stage: one.stage === null ? null : stageWritten(one.stage),
      category: one.category,
    })),
    map: { ...got.map },
    unplaced: [...got.unplaced],
  };
}

/** The fields of the site that could be the owning team, the flag and the slice owner. Null where the tracker is not Jira. */
export async function suggestFieldsFrom(tracker: unknown): Promise<FieldSuggestion | null> {
  if (!(tracker instanceof JiraTracker)) return null;
  return suggestFields(await tracker.fieldList());
}
