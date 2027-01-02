import { AzureReposSourceControl } from '@rangefinder-dev/adapter-azure-repos';
import { BitbucketSourceControl } from '@rangefinder-dev/adapter-bitbucket';
import { GitHubSourceControl } from '@rangefinder-dev/adapter-github';
import { GitLabSourceControl } from '@rangefinder-dev/adapter-gitlab';
import {
  cloudflareAccess,
  type DiscoveryDeps,
  DiscoveryRefused,
  discoverIssuer,
  type ProxyDiscovery,
} from '@rangefinder-dev/adapter-identity-proxy';
import {
  type ChoosableField,
  choosableFields,
  type FieldSuggestion,
  JiraTracker,
  type JiraTrackerConfig,
  suggestFields,
  suggestStatusMap,
} from '@rangefinder-dev/adapter-jira';
import { stageWritten } from '@rangefinder-dev/core';
import {
  GitHubRepoSchema,
  type OwnerGroup,
  PortUnavailableError,
  type RepoStanding,
  type RepoSuggestionList,
  type SourceControl,
} from '@rangefinder-dev/ports';
import type { RangefinderConfig } from './config.js';

/** What Jira's workflow suggests for `tracker.statusMap`: every status with its stage or none, and the map. */
/**
 * The adapter's own short cause for an outage, in brackets, for a message that would otherwise only
 * say "did not say". Adapters write these themselves and hold no secret; anything else gives nothing.
 */
function why(error: unknown): string {
  if (!(error instanceof PortUnavailableError) || !(error.cause instanceof Error)) return '';
  const said = error.cause.message.replace(/\s+/g, ' ').trim().slice(0, 300);
  return said ? ` (${said})` : '';
}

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

/** The site and the account to read a workflow with, before any of it is saved. Names of secrets, never their values. */
export interface JiraCandidate {
  baseUrl: string;
  projectKey: string;
  auth: { emailEnv: string; tokenEnv: string };
}

/**
 * Reads the statuses of a Jira project that is not connected yet, for a tenant that is setting it up:
 * the account comes from the secrets the candidate names (read through `env`) and every call goes
 * through `fetch`, which is the tenant's guarded one. `config` is the candidate after the settings
 * schema has read it. Changes nothing, and keeps nothing.
 */
export async function suggestStatusMapOfCandidate(
  config: JiraTrackerConfig,
  env: Record<string, string | undefined>,
  fetchWith?: typeof fetch,
): Promise<StatusMapSuggestion> {
  const email = env[config.auth.emailEnv];
  const token = env[config.auth.tokenEnv];
  if (!email || !token) {
    throw new MissingCandidateSecret(!email ? config.auth.emailEnv : config.auth.tokenEnv);
  }
  const reader = new JiraTracker(config, { email, token }, fetchWith ? { fetch: fetchWith } : {});
  const got = await suggestStatusMapFrom(reader);
  if (got === null) throw new Error('Not a Jira tracker.');
  return got;
}

/** What a tenant may choose from a list read with the secrets it has saved, before anything else is. */
export type JiraListing =
  | { what: 'projects'; projects: Array<{ key: string; name: string }> }
  | { what: 'fields'; fields: ChoosableField[] }
  | { what: 'teams'; teams: Array<{ name: string; id: string | null }> };

/**
 * Reads one list of a Jira site that is not connected yet: its projects, the fields a team could be
 * kept in, or the teams on a project's recent tickets. Like the status read, with the tenant's own
 * secrets and guarded fetch, and it changes nothing and keeps nothing.
 */
export async function listJiraOfCandidate(
  config: JiraTrackerConfig,
  what: JiraListing['what'],
  env: Record<string, string | undefined>,
  fetchWith?: typeof fetch,
): Promise<JiraListing> {
  const email = env[config.auth.emailEnv];
  const token = env[config.auth.tokenEnv];
  if (!email || !token) {
    throw new MissingCandidateSecret(!email ? config.auth.emailEnv : config.auth.tokenEnv);
  }
  const reader = new JiraTracker(config, { email, token }, fetchWith ? { fetch: fetchWith } : {});
  if (what === 'projects') return { what, projects: await reader.projectList() };
  if (what === 'fields') return { what, fields: choosableFields(await reader.fieldList()) };
  return { what, teams: await reader.teamValues() };
}

/** A secret the candidate names is not set. Names the secret, never a value. */
export class MissingCandidateSecret extends Error {
  readonly name_: string;
  constructor(name: string) {
    super(`The secret ${name} is not set.`);
    this.name = 'MissingCandidateSecret';
    this.name_ = name;
  }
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

/** What an admin may choose the repos from: those the credential can see, of the listed owners or groups. */
export type RepoSuggestion = RepoSuggestionList;

/**
 * What a source control can help with on the Settings page, by what it declares: an adapter that
 * leaves a capability out is not asked, and the page says that it is not available.
 */
export function sourceHelpOf(sourceControl: unknown): {
  label: string | null;
  repos: boolean;
  mainLine: boolean;
  admins: boolean;
  drift: boolean;
} {
  const sc = sourceControl as Partial<SourceControl> | null | undefined;
  const has = (name: keyof SourceControl) => typeof sc?.[name] === 'function';
  return {
    label:
      sourceControl instanceof GitHubSourceControl
        ? 'GitHub'
        : sourceControl instanceof GitLabSourceControl
          ? 'GitLab'
          : sourceControl instanceof BitbucketSourceControl
            ? 'Bitbucket'
            : sourceControl instanceof AzureReposSourceControl
              ? 'Azure Repos'
              : null,
    repos: has('suggestRepos'),
    mainLine: has('defaultBranches'),
    admins: has('orgOwners'),
    drift: has('inspectRepos') || has('suggestRepos'),
  };
}

/** Null where the source control cannot say which repos the credential sees. Reads only. */
export async function suggestReposFrom(sourceControl: unknown): Promise<RepoSuggestion | null> {
  if (!sourceHelpOf(sourceControl).repos) return null;
  return (sourceControl as SourceControl).suggestRepos?.() ?? null;
}

/** The default branch of each repo, and the branch names that would be the main line from them. */
export interface MainLineSuggestion {
  repos: Array<{ repo: string; branch: string }>;
  branches: string[];
}

/** Null where the source control cannot say what a repo's default branch is. Reads only. */
export async function suggestMainLineFrom(sourceControl: unknown): Promise<MainLineSuggestion | null> {
  if (!sourceHelpOf(sourceControl).mainLine) return null;
  const repos = (await (sourceControl as SourceControl).defaultBranches?.()) ?? [];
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
  /** The people who run each organisation or group of repos, by login (and name where the host gives one). */
  owners: OwnerGroup[];
  /** The code host, as it is called ("GitHub"), or null where it is not one that can say. */
  sourceLabel: string | null;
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
  const help = sourceHelpOf(sourceControl);
  if (help.admins) {
    const named = help.label ?? 'The code host';
    try {
      owners.push(...((await (sourceControl as SourceControl).orgOwners?.()) ?? []));
    } catch {
      notes.push(
        `${named} did not say who its ${help.label === 'GitLab' ? 'group' : help.label === 'Bitbucket' ? 'workspace' : 'organisation'} ${help.label === 'Bitbucket' ? 'administrators' : 'owners'} are.`,
      );
    }
    notes.push(
      help.label === 'GitLab'
        ? 'GitLab shows usernames and names here, not email addresses: ask each person which address they sign in with, then put that address under admins. An empty list can also mean the token may not read a group, or that the projects are in a personal namespace.'
        : help.label === 'Bitbucket'
          ? 'Bitbucket shows nicknames and names here, not email addresses: ask each person which address they sign in with, then put that address under admins. An empty list can also mean the credential is not allowed to read who administers a workspace (that takes an administrator).'
          : 'GitHub gives logins, not email addresses; match them to the address each person signs in with.',
    );
  } else if (help.label === 'Azure Repos') {
    notes.push(
      'Azure Repos does not say here who administers a project (that is another Azure DevOps service, at another address): ask the organisation, then put each person’s sign-in address under admins.',
    );
  } else {
    notes.push(
      'Source control is not GitHub, GitLab, Bitbucket or Azure Repos, so there are no organisation owners to read.',
    );
    notes.push(
      'GitHub gives logins, not email addresses; match them to the address each person signs in with.',
    );
  }
  return { emails: [...new Set(emails)].sort(), hidden, owners, sourceLabel: help.label, notes };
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

/** One place where the configured value and what Jira or GitHub shows do not agree. */
export interface DriftItem {
  area: string;
  message: string;
}

/** What was compared, and where it differs. An empty list of items with something compared means no drift found. */
export interface DriftReport {
  compared: string[];
  items: DriftItem[];
  notes: string[];
}

interface DriftInput {
  /** The configured values being compared, as the running app has them (the file with the store's changes). */
  statusMap: string[];
  fields: Array<{ setting: string; id: string }>;
  repos: string[];
  mainLine: string[];
}

/** Pure: what a config says set against what the sites say. Names compare without regard to letter case. */
export function driftFrom(
  input: DriftInput,
  seen: {
    statuses?: string[];
    fieldIds?: string[];
    visibleRepos?: string[];
    /** How each listed repo stands, where the code host can say (GitLab, Bitbucket, Azure Repos); used in place of `visibleRepos`. */
    repoStandings?: RepoStanding[];
    defaultBranches?: string[];
    cut?: boolean;
    /** The code host, as it is called; GitHub when not said. */
    label?: string;
  },
): DriftReport {
  const compared: string[] = [];
  const items: DriftItem[] = [];
  const notes: string[] = [];
  const lower = (list: readonly string[]) => new Set(list.map((one) => one.toLowerCase()));
  if (seen.statuses) {
    compared.push('Status map against the workflow statuses');
    const known = lower(seen.statuses);
    for (const name of input.statusMap)
      if (!known.has(name.toLowerCase()))
        items.push({ area: 'tracker.statusMap', message: `Jira has no status called "${name}".` });
    const mapped = lower(input.statusMap);
    const unmapped = seen.statuses.filter((one) => !mapped.has(one.toLowerCase()));
    if (unmapped.length > 0)
      items.push({
        area: 'tracker.statusMap',
        message: `Jira has ${unmapped.length === 1 ? 'a status' : `${unmapped.length} statuses`} with no stage here: ${unmapped.slice(0, 10).join(', ')}${unmapped.length > 10 ? ', and more' : ''}.`,
      });
  }
  if (seen.fieldIds) {
    compared.push('Field ids against the site fields');
    const known = lower(seen.fieldIds);
    for (const field of input.fields)
      if (!known.has(field.id.toLowerCase()))
        items.push({ area: field.setting, message: `The site has no field "${field.id}".` });
  }
  if (seen.visibleRepos) {
    compared.push('GitHub repos against what the credential can see');
    const known = lower(seen.visibleRepos);
    if (seen.cut)
      notes.push(
        'GitHub showed more repos than were read, so a repo may be reported as not seen that exists.',
      );
    for (const repo of input.repos)
      if (!repo.endsWith('/*') && !known.has(repo.toLowerCase()))
        items.push({ area: 'sourceControl.repos', message: `The credential cannot see "${repo}".` });
  }
  if (seen.repoStandings) {
    const named = seen.label ?? 'GitLab';
    compared.push(
      named === 'Bitbucket' || named === 'Azure Repos'
        ? `${named} repositories against what the credential can see`
        : `${named} projects against what the token can see`,
    );
    for (const one of seen.repoStandings) {
      const area = 'sourceControl.repos';
      if (one.state === 'archived')
        items.push({
          area,
          message:
            named === 'Azure Repos'
              ? `"${one.repo}" is disabled: nothing can be read from it until it is enabled again.`
              : `"${one.repo}" is archived: it can be read but takes no new work.`,
        });
      else if (one.state === 'moved')
        items.push({
          area,
          message: one.movedTo
            ? `"${one.repo}" was renamed or moved to "${one.movedTo}": change the listed name.`
            : `"${one.repo}" was renamed or moved (${named} redirected it): find its new name and change the listed one.`,
        });
      else if (one.state === 'missing')
        items.push({
          area,
          message: `"${one.repo}" was not found: it was deleted, or the ${named === 'Bitbucket' || named === 'Azure Repos' ? 'credential' : 'token'} cannot see it (${named} says the same of both).`,
        });
    }
  }
  if (seen.defaultBranches) {
    compared.push('Main-line branches against the default branches');
    const known = lower(seen.defaultBranches);
    for (const branch of input.mainLine)
      if (!known.has(branch.toLowerCase()))
        items.push({
          area: 'operate.mainLine',
          message: `No listed repo has "${branch}" as its default branch.`,
        });
  }
  if (compared.length === 0)
    notes.push(
      'Nothing could be compared: the tracker is not Jira and source control is not GitHub, GitLab, Bitbucket or Azure Repos.',
    );
  return { compared, items, notes };
}

/** Reads only: asks Jira and GitHub what they hold and sets it against the configured values. Changes nothing. */
export async function checkDriftFrom(
  input: DriftInput,
  tracker: unknown,
  sourceControl: unknown,
): Promise<DriftReport> {
  const seen: Parameters<typeof driftFrom>[1] = {};
  const failed: string[] = [];
  if (tracker instanceof JiraTracker) {
    try {
      seen.statuses = suggestStatusMap(await tracker.names()).statuses.map((one) => one.status);
    } catch (error) {
      failed.push(`Jira did not say what its statuses are${why(error)}.`);
    }
    if (input.fields.length > 0) {
      try {
        const list = await tracker.fieldList();
        seen.fieldIds = Array.isArray(list)
          ? list.flatMap((one) => {
              const id = (one as { id?: unknown } | null)?.id;
              return typeof id === 'string' ? [id] : [];
            })
          : [];
      } catch (error) {
        failed.push(`Jira did not say what its fields are${why(error)}.`);
      }
    }
  }
  const help = sourceHelpOf(sourceControl);
  const sc = sourceControl as SourceControl;
  const named = help.label ?? 'The code host';
  if (help.drift && typeof sc.inspectRepos === 'function') {
    try {
      const standings = await sc.inspectRepos();
      seen.repoStandings = standings;
      seen.label = named;
      if (input.mainLine.length > 0) {
        seen.defaultBranches = standings.flatMap((one) =>
          one.state === 'ok' && one.defaultBranch ? [one.defaultBranch] : [],
        );
      }
    } catch (error) {
      failed.push(
        `${named} did not say how the listed ${named === 'Bitbucket' || named === 'Azure Repos' ? 'repositories' : 'projects'} stand${why(error)}.`,
      );
    }
  } else if (help.drift && typeof sc.suggestRepos === 'function') {
    try {
      const got = await sc.suggestRepos();
      seen.visibleRepos = got.repos;
      seen.cut = got.cut;
    } catch (error) {
      failed.push(`${named} did not say which repos it shows${why(error)}.`);
    }
    if (input.mainLine.length > 0 && typeof sc.defaultBranches === 'function') {
      try {
        seen.defaultBranches = (await sc.defaultBranches()).map((one) => one.branch);
      } catch (error) {
        failed.push(`${named} did not say what the default branches are${why(error)}.`);
      }
    }
  }
  const report = driftFrom(input, seen);
  report.notes.push(...failed);
  return report;
}

/** The values the drift check sets against the sites, read from a config. */
export function driftInputOf(config: RangefinderConfig): DriftInput {
  const tracker = config.tracker;
  const jira = tracker.kind === 'jira' ? tracker : null;
  const fields: DriftInput['fields'] = [];
  if (jira) {
    for (const [setting, id] of [
      ['tracker.owningTeamField', jira.owningTeamField],
      ['tracker.sliceOwnerField', jira.sliceOwnerField],
      ['tracker.flaggedField', jira.flaggedField],
    ] as const)
      if (id) fields.push({ setting, id });
  }
  return {
    statusMap: jira ? Object.keys(jira.statusMap) : [],
    fields,
    repos:
      config.sourceControl.kind === 'github' ||
      config.sourceControl.kind === 'gitlab' ||
      config.sourceControl.kind === 'bitbucket' ||
      config.sourceControl.kind === 'azure-repos'
        ? [...config.sourceControl.repos]
        : [],
    mainLine: [...(config.operate?.mainLine ?? [])],
  };
}

/** The address and the name of the secret that holds the token, of a GitHub connection that is not saved yet. */
export interface GithubCandidate {
  apiUrl: string;
  tokenEnv: string;
}

/** GitHub answered a list of repositories with something other than a list. Says the status, never what GitHub said. */
export class GithubListRefused extends Error {
  readonly status: number | null;
  constructor(status: number | null) {
    super(status === null ? 'GitHub could not be reached.' : `GitHub answered ${status}.`);
    this.name = 'GithubListRefused';
    this.status = status;
  }
}

/**
 * Every repository the token can see (its own, its organisations', and those it collaborates on), so that an
 * admin who is setting GitHub up can choose from them. Archived and disabled ones are left out. Reads only,
 * with the token the candidate names (read through `env`) and the tenant's guarded `fetch`; keeps nothing.
 * The shape is from memory of GitHub's REST API (GET /user/repos) and unverified against a live site.
 */
export async function listGithubReposOfCandidate(
  candidate: GithubCandidate,
  env: Record<string, string | undefined>,
  fetchWith: typeof fetch = fetch,
): Promise<{ repos: string[]; cut: boolean }> {
  const token = env[candidate.tokenEnv];
  if (!token) throw new MissingCandidateSecret(candidate.tokenEnv);
  const base = candidate.apiUrl.replace(/\/+$/, '');
  const found = new Map<string, string>();
  const pages = 10;
  let cut = false;
  for (let page = 1; page <= pages; page += 1) {
    let reply: Response;
    try {
      reply = await fetchWith(
        `${base}/user/repos?affiliation=owner,organization_member,collaborator&per_page=100&page=${page}`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'User-Agent': 'rangefinder',
            'X-GitHub-Api-Version': '2022-11-28',
          },
        },
      );
    } catch {
      throw new GithubListRefused(null);
    }
    if (!reply.ok) throw new GithubListRefused(reply.status);
    const list: unknown = await reply.json().catch(() => null);
    if (!Array.isArray(list)) throw new GithubListRefused(null);
    for (const one of list) {
      if (one === null || typeof one !== 'object') continue;
      const raw = one as { full_name?: unknown; archived?: unknown; disabled?: unknown };
      if (typeof raw.full_name !== 'string' || raw.archived === true || raw.disabled === true) continue;
      const parsed = GitHubRepoSchema.safeParse(raw.full_name);
      if (parsed.success) found.set(parsed.data.toLowerCase(), parsed.data);
    }
    if (list.length < 100) break;
    if (page === pages) cut = true;
  }
  const repos = [...found.values()].sort((a, b) => a.localeCompare(b, 'en'));
  return { repos: repos.slice(0, 1000), cut: cut || repos.length > 1000 };
}
