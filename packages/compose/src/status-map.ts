import { GitHubSourceControl } from '@rangefinder-dev/adapter-github';
import {
  cloudflareAccess,
  type DiscoveryDeps,
  DiscoveryRefused,
  discoverIssuer,
  type ProxyDiscovery,
} from '@rangefinder-dev/adapter-identity-proxy';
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

/** What a Jira board's column maximums suggest for `board.limits`. */
export interface BoardLimitSuggestion {
  board: { id: number; name: string } | null;
  columns: Array<{ name: string; max: number | null; stage: string | null }>;
  /** The suggested limit for each Team board column that exactly one board column comes to. */
  limits: Record<string, number>;
  /** Plain-words reasons a column gave no limit. */
  notes: string[];
}

const TEAM_BOARD_COLUMNS = ['ready', 'in-build', 'in-review', 'handover', 'in-testing'];

/** Null where the tracker is not Jira. Reads the board; changes nothing. */
export async function suggestBoardLimitsFrom(
  tracker: unknown,
  boardId?: number,
): Promise<BoardLimitSuggestion | null> {
  if (!(tracker instanceof JiraTracker)) return null;
  const { board, columns } = await tracker.boardColumns(boardId);
  const notes: string[] = [];
  if (board === null) notes.push('No board was found for this project.');
  const limits: Record<string, number> = {};
  const byStage = new Map<string, Array<{ name: string; max: number | null }>>();
  for (const column of columns) {
    if (column.stage === null) continue;
    byStage.set(column.stage, [...(byStage.get(column.stage) ?? []), column]);
  }
  for (const [stage, held] of byStage) {
    if (!TEAM_BOARD_COLUMNS.includes(stage)) continue;
    if (held.length > 1) {
      notes.push(
        `${held.map((one) => one.name).join(' and ')} both come to ${stage}, so no limit was suggested for it.`,
      );
    } else if (held[0]?.max !== null && held[0]?.max !== undefined) {
      limits[stage] = held[0].max;
    }
  }
  const unplaced = columns.filter((column) => column.stage === null && column.max !== null);
  if (unplaced.length > 0) {
    notes.push(
      `${unplaced.map((one) => `${one.name} (${one.max})`).join(', ')} have a maximum but come to no stage by the status map.`,
    );
  }
  return {
    board,
    columns: columns.map((column) => ({ name: column.name, max: column.max, stage: column.stage })),
    limits,
    notes,
  };
}

/** Who the tracker and the code host say run the place: a suggestion for the file's `admins`, never applied. */
export interface AdminSuggestion {
  /** Jira site admins whose email address Jira shows. */
  emails: string[];
  /** Jira site admins whose address is hidden, by name, for a person to look up. */
  hidden: string[];
  /** GitHub organisation owners, by login. */
  owners: Array<{ org: string; logins: string[] }>;
  notes: string[];
}

/** Reads only. A part whose tracker or code host is of another kind, or cannot be read, says so in the notes. */
export async function suggestAdminsFrom(tracker: unknown, sourceControl: unknown): Promise<AdminSuggestion> {
  const notes: string[] = [];
  const emails: string[] = [];
  const hidden: string[] = [];
  const owners: AdminSuggestion['owners'] = [];
  if (tracker instanceof JiraTracker) {
    try {
      for (const person of await tracker.siteAdmins()) {
        if (person.email) emails.push(person.email.toLowerCase());
        else hidden.push(person.name || 'Unnamed');
      }
    } catch {
      notes.push('Jira did not say who its site admins are.');
    }
  } else notes.push('The tracker is not Jira, so there are no site admins to read.');
  if (sourceControl instanceof GitHubSourceControl) {
    try {
      owners.push(...(await sourceControl.orgOwners()));
    } catch {
      notes.push('GitHub did not say who its organisation owners are.');
    }
  } else notes.push('Source control is not GitHub, so there are no organisation owners to read.');
  notes.push(
    'GitHub gives logins, not email addresses; match them to the address each person signs in with.',
  );
  return { emails: [...new Set(emails)].sort(), hidden, owners, notes };
}

/** Stories that look like one piece of work done once per platform, told apart by a "[Prefix]" in the title. */
export interface PlatformStoriesSuggestion {
  /** Each title shared by stories of two or more prefixes, with the prefixes it was seen under. */
  groups: Array<{ title: string; prefixes: string[] }>;
  /** The prefixes found, most used first, each with how many groups it is in. */
  prefixes: Array<{ prefix: string; groups: number }>;
  notes: string[];
}

/** Pure: the grouping a list of story titles would make under bracketed prefixes. */
export function platformStoriesFromTitles(titles: readonly string[]): PlatformStoriesSuggestion {
  const byStem = new Map<string, { title: string; prefixes: Set<string> }>();
  for (const raw of titles) {
    const match = /^\s*(\[[^\]\n]{1,28}\])\s*[-:]?\s*(\S.*)$/.exec(raw);
    if (!match) continue;
    const prefix = match[1] as string;
    const stem = (match[2] as string).trim();
    const entry = byStem.get(stem.toLowerCase()) ?? { title: stem, prefixes: new Set<string>() };
    entry.prefixes.add(prefix);
    byStem.set(stem.toLowerCase(), entry);
  }
  const groups = [...byStem.values()]
    .filter((entry) => entry.prefixes.size >= 2)
    .map((entry) => ({ title: entry.title, prefixes: [...entry.prefixes].sort() }))
    .sort((a, b) => b.prefixes.length - a.prefixes.length || a.title.localeCompare(b.title, 'en'))
    .slice(0, 20);
  const counts = new Map<string, number>();
  for (const entry of byStem.values()) {
    if (entry.prefixes.size < 2) continue;
    for (const prefix of entry.prefixes) counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  const prefixes = [...counts]
    .map(([prefix, groups]) => ({ prefix, groups }))
    .sort((a, b) => b.groups - a.groups || a.prefix.localeCompare(b.prefix, 'en'))
    .slice(0, 10);
  const notes: string[] = [];
  if (groups.length === 0)
    notes.push('No titles were found that repeat under two or more prefixes, so there is nothing to group.');
  else
    notes.push(
      'Check each group before turning this on: a prefix that means something else would join stories that are not one piece of work. Give each platform a name, and list the prefixes that mean the same platform together.',
    );
  return { groups, prefixes, notes };
}

/** Null where the tracker is not Jira. Reads recent story titles; changes nothing. */
export async function suggestPlatformStoriesFrom(
  tracker: unknown,
): Promise<PlatformStoriesSuggestion | null> {
  if (!(tracker instanceof JiraTracker)) return null;
  return platformStoriesFromTitles(await tracker.sliceTitles());
}

/** What the provider says to put in the file for sign-in by a proxy, or why it could not be asked. */
export type IdentityDiscovery = { found: ProxyDiscovery } | { refused: string };

/** Reads only (one request to the provider's public description, or none for Cloudflare); changes nothing. */
export async function suggestIdentityFrom(
  input: { team?: string; issuer?: string },
  deps?: DiscoveryDeps,
): Promise<IdentityDiscovery> {
  try {
    if (input.team) return { found: cloudflareAccess(input.team) };
    if (input.issuer) return { found: await discoverIssuer(input.issuer, deps) };
    return { refused: 'Give a Cloudflare team name or an issuer address.' };
  } catch (error) {
    if (error instanceof DiscoveryRefused) return { refused: error.message };
    throw error;
  }
}
