import { STAGES, type Stage, stageWritten } from '@rangefinder-dev/core';
import type { JiraNames } from './names.js';

/** One status of the project's workflow, and the stage its name says, if its name says one. */
export interface StatusSuggestion {
  readonly status: string;
  readonly stage: Stage | null;
  /** Jira's own category for it (new, indeterminate, done), where the site says. */
  readonly category: string | null;
}

export interface StatusMapSuggestion {
  /** Every status of the workflow, in name order, each with a stage or none. */
  readonly statuses: readonly StatusSuggestion[];
  /** The ones that name a stage, as the file writes them: status name to stage. */
  readonly map: Readonly<Record<string, string>>;
  /** The names of those that name no stage: left for a person to place, never guessed. */
  readonly unplaced: readonly string[];
}

/** A name with letter case, hyphens, underscores and spacing ignored: "In Build", "in-build" and "IN_BUILD" are one. */
function plain(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

/** The names a person may give a stage in Jira, beyond its own: only ones that cannot be read as another stage. */
const ALSO: Readonly<Record<string, Stage>> = {
  'to do': 'ready',
  todo: 'ready',
  'in progress': 'in-build',
  done: 'closed',
  'in review': 'in-review',
  'code review': 'in-review',
};

/**
 * A suggested status map, read from the names of the project's workflow. A status is placed only
 * where its name is a stage's name (or one of a few that mean the same, such as "In Progress").
 * Jira's category alone does not place a status: "In Progress" covers six of the book's stages. A
 * status that names no stage is listed as unplaced and left for a person.
 */
export function suggestStatusMap(names: JiraNames): StatusMapSuggestion {
  const byName = new Map<string, Stage>();
  for (const stage of STAGES) {
    byName.set(plain(stage), stage);
    byName.set(plain(stageWritten(stage)), stage);
  }
  for (const [name, stage] of Object.entries(ALSO)) byName.set(name, stage);

  const statuses = [...names.statuses.entries()]
    .map(
      ([id, status]): StatusSuggestion => ({
        status,
        stage: byName.get(plain(status)) ?? null,
        category: names.categories.get(id) ?? null,
      }),
    )
    .sort((a, b) => a.status.localeCompare(b.status));
  const map: Record<string, string> = {};
  for (const one of statuses) if (one.stage !== null) map[one.status] = stageWritten(one.stage);
  return {
    statuses,
    map,
    unplaced: statuses.filter((one) => one.stage === null).map((one) => one.status),
  };
}
