import { GitHubSourceControl } from '@rangefinder-dev/adapter-github';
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

/** The teams on recent tickets, and the ids Jira gave them: what `tracker.teamIds` could hold. */
export interface TeamIdSuggestion {
  /** Each team with its id, or null where its tickets carried none (a text field has no ids). */
  teams: Array<{ name: string; id: string | null }>;
  /** The suggested map, name to id, for the teams that have an id. */
  map: Record<string, string>;
}

/** Null where the tracker is not Jira. Reads recent tickets; changes nothing. */
export async function suggestTeamIdsFrom(tracker: unknown): Promise<TeamIdSuggestion | null> {
  if (!(tracker instanceof JiraTracker)) return null;
  const teams = await tracker.teamValues();
  const map: Record<string, string> = {};
  for (const team of teams) if (team.id !== null) map[team.name] = team.id;
  return { teams, map };
}

/** What an admin may choose the GitHub repos from: those the credential can see, of the listed owners. */
export interface RepoSuggestion {
  repos: string[];
  /** True where more were found than were read or kept. */
  cut: boolean;
}

/** Null where source control is not GitHub. Reads only. */
export async function suggestReposFrom(sourceControl: unknown): Promise<RepoSuggestion | null> {
  if (!(sourceControl instanceof GitHubSourceControl)) return null;
  return sourceControl.suggestRepos();
}

/** The default branch of each repo, and the branch names that would be the main line from them. */
export interface MainLineSuggestion {
  repos: Array<{ repo: string; branch: string }>;
  branches: string[];
}

/** Null where source control is not GitHub. Reads only. */
export async function suggestMainLineFrom(sourceControl: unknown): Promise<MainLineSuggestion | null> {
  if (!(sourceControl instanceof GitHubSourceControl)) return null;
  const repos = await sourceControl.defaultBranches();
  const branches = [...new Set(repos.map((one) => one.branch))].sort((a, b) => a.localeCompare(b, 'en'));
  return { repos, branches: branches.slice(0, 10) };
}
