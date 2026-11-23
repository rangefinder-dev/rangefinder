import {
  type Blocker,
  type Feature,
  isLinkUrl,
  MAX_BLOCKER_TITLE,
  MAX_BLOCKERS,
  MAX_GROUPED_FROM,
  type PlatformPrefixes,
  type PlatformTitle,
  platformTitle,
  type Slice,
  type Stage,
  stageIndex,
  type Task,
  type TrackerProblem,
} from '@rangefinder-dev/core';
import {
  NoteMarkerSchema,
  PortUnavailableError,
  type SliceList,
  type SliceQuery,
  type TaskList,
  type Tracker,
  type TrackerNote,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { adfToText } from './adf.js';
import type { JiraCredentials, JiraTrackerConfig } from './config.js';
import { splitDescription } from './examples.js';
import { describeFailure, parseAnswer as parse, readJson } from './http.js';
import { intentBlocksOf } from './intent-blocks.js';
import { accountOf, findOwnNote, readNote } from './notes.js';
import { listed, searchWords, sharedFeature } from './platform-stories.js';

/** An issue key such as CLAIM-12. Anything else never reaches Jira. */
const KEY = /^([A-Za-z][A-Za-z0-9_]*)-\d+$/;
const PAGE_SIZE = 100;
/** Jira's page limit is far below this; anything larger is not a response we should try to hold. */
const MAX_PAGE = 5000;
const MAX_PAGES = 200;
/** How many issues one list may look through when filtering by team. */
const MAX_SCAN = 10_000;
const MAX_TASKS = 5000;
const PARENTS_PER_QUERY = 100;
/** A whole search may take this many times the single-request timeout. */
const SEARCH_BUDGET = 4;
const MAX_EXPLANATION = 500;
/** How many of an issue's links are looked through for blockers. An issue with more is not read further. */
const MAX_LINKS = 200;
/** A key from another project is shown but never fetched, so it only has to look like a key. */
const ANY_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/;
const FLAGGED = 'Flagged in Jira';
/** Up to this many slices are looked up one by one for their platform stories; more are read in one listing. */
const GROUP_LOOKUPS = 5;
/** How many answers to the search for a story's siblings are looked through. */
const SIBLING_SCAN = 500;
const MAX_TEAM_NAME = 100;

const IssueSchema = z.object({
  key: z.string().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
});
type Issue = z.infer<typeof IssueSchema>;

/** A story that is one platform's share of a slice, in a status that has a stage. */
interface Member extends PlatformTitle {
  issue: Issue;
  stage: Stage;
}
/** The stories shown as one slice, lowest issue number first: the first is the lead. */
interface Group {
  members: [Member, ...Member[]];
  problems: TrackerProblem[];
}
interface SortedStories {
  groups: Group[];
  /** Stories whose titles name no platform: slices as they always were. */
  plain: Issue[];
  /** Platform stories in a status with no stage: hidden, and counted. */
  hidden: Array<{ issue: Issue; groupKey: string }>;
}
/** What one story asked for by its key turned out to be. */
interface Resolved {
  /** Set when the story names no platform. */
  plain: Issue | null;
  /** Set when it does, and at least one of the group has a stage. */
  group: Group | null;
  hidden: Issue[];
  problems: TrackerProblem[];
}
/** Where the sub-tasks of one story go: the slice they are shown under, and the repo they fall back to. */
interface Route {
  sliceKey: string;
  repo: string | null;
}
const SearchPageSchema = z.object({
  issues: z.array(IssueSchema).max(MAX_PAGE),
  nextPageToken: z.string().min(1).optional(),
  isLast: z.boolean().optional(),
});

export interface JiraTrackerOptions {
  fetch?: typeof fetch;
}

/**
 * Reads one Jira Cloud project as features, slices and tasks, and Rangefinder's own notes on a slice.
 * It never writes, and never looks outside that project.
 */
export class JiraTracker implements Tracker {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #authorization: string;
  readonly #stages: Map<string, Stage>;
  /** In lower case: Jira compares status names without regard to letter case. */
  readonly #ignored: Set<string>;
  readonly #blocked: Set<string>;
  /** Null when stories are not regrouped: every story is then a slice, exactly as before. */
  readonly #platforms: PlatformPrefixes[] | null;
  readonly #platformRepos: Map<string, string | null>;

  constructor(config: JiraTrackerConfig, credentials: JiraCredentials, options: JiraTrackerOptions = {}) {
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#authorization = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
    this.#stages = new Map(
      Object.entries(config.statusMap).map(([name, stage]) => [name.toLowerCase(), stage]),
    );
    this.#ignored = new Set(config.ignoreStatuses.map((name) => name.toLowerCase()));
    this.#blocked = new Set(config.blockedStatuses.map((name) => name.toLowerCase()));
    const platforms = config.platformStories ? Object.entries(config.platformStories.platforms) : null;
    this.#platforms = platforms?.map(([platform, { prefixes }]) => ({ platform, prefixes })) ?? null;
    this.#platformRepos = new Map(platforms?.map(([platform, { repo }]) => [platform, repo]));
  }

  async listSlices(query: SliceQuery): Promise<SliceList> {
    if (this.#platforms) return this.#listGroupedSlices(query);
    const { projectKey, issueTypes, maxSlices } = this.#config;
    // Released work and ignored statuses are left out by Jira itself, so neither costs a page.
    const excluded = [
      ...Object.entries(this.#config.statusMap)
        .filter(([, stage]) => stage === 'released')
        .map(([name]) => name),
      ...this.#config.ignoreStatuses,
    ].map(jqlString);
    const clauses = [`project = ${jqlString(projectKey)}`, `issuetype = ${jqlString(issueTypes.slice)}`];
    if (excluded.length > 0) clauses.push(`status NOT IN (${excluded.join(', ')})`);
    const scope = this.#config.scope;
    clauses.push(...this.#scopeClauses());
    // Paged in key order, which no edit can disturb: ordered by last update, a slice edited between
    // two pages would jump ahead of the page already read and be missed altogether.
    const jql = `${clauses.join(' AND ')} ORDER BY key ASC`;

    const found: Issue[] = [];
    const seen = new Set<string>();
    let looked = 0;

    // The team is checked as issues arrive, so one team's view is never cut short by other teams' slices.
    const visit = (issue: Issue): boolean => {
      looked += 1;
      if (seen.has(issue.key)) return true;
      seen.add(issue.key);
      // The query already leaves these out. Checked again here, so that an answer looser than the
      // question cannot bring an ignored ticket back, or have it counted as unmapped.
      if (this.#isIgnored(issue)) return true;
      if (query.owningTeam !== undefined && this.#team(issue) !== query.owningTeam) return true;
      found.push(issue);
      return true;
    };
    try {
      await this.#search(jql, this.#sliceFields(), MAX_SCAN, visit);
    } catch (error) {
      throw scope?.jql !== undefined ? blamingScope(error) : blamingStatus(error);
    }

    // If the list must be cut, what is left out is the work longest untouched, never the newest slices.
    const more = found.length > maxSlices || looked >= MAX_SCAN;
    const kept =
      found.length > maxSlices
        ? [...found]
            .sort((a, b) => updatedMs(b) - updatedMs(a) || compareKeys(a.key, b.key))
            .slice(0, maxSlices)
        : found;

    const slices: Slice[] = [];
    const hidden = new Counter();
    for (const issue of kept) {
      const slice = this.#toSlice(issue);
      if (slice) slices.push(slice);
      else hidden.add(statusName(issue));
    }

    const problems: TrackerProblem[] = [...hidden].map(([status, count]) => unmapped(count, 'slice', status));
    if (more) {
      problems.push({
        code: 'too_many_slices',
        message: `Only the ${maxSlices} most recently updated slices are shown: Jira has more in flight than the configured limit.`,
      });
    }
    slices.sort((a, b) => compareKeys(a.key, b.key));
    return { slices, problems };
  }

  async getSlice(key: string): Promise<Slice | null> {
    if (this.#platforms) {
      const found = await this.#resolve(key, this.#sliceFields());
      if (found?.group) return this.#groupSlice(found.group);
      return found?.plain ? this.#toSlice(found.plain) : null;
    }
    const issue = await this.#issue(key, this.#sliceFields());
    if (!issue || !same(typeName(issue), this.#config.issueTypes.slice)) return null;
    // In an unmapped status it has no stage we can stand behind, so it is not shown as if it had one.
    // An ignored status is the same: the config says it is no stage, so there is none to give it.
    if (this.#isIgnored(issue)) return null;
    return this.#toSlice(issue);
  }

  async getFeature(key: string): Promise<Feature | null> {
    const issue = await this.#issue(key, ['summary', 'issuetype']);
    if (!issue || !same(typeName(issue), this.#config.issueTypes.feature)) return null;
    return { key: issue.key, title: text(issue.fields.summary), url: this.#browseUrl(issue.key) };
  }

  listTasks(sliceKey: string): Promise<TaskList> {
    return this.listTasksFor([sliceKey]);
  }

  async listTasksFor(sliceKeys: readonly string[]): Promise<TaskList> {
    const asked = [...new Set(sliceKeys.flatMap((key) => this.#ownKey(key) ?? []))];
    const { projectKey, issueTypes } = this.#config;
    const ignored = this.#config.ignoreStatuses.map(jqlString);
    const notIgnored = ignored.length > 0 ? `AND status NOT IN (${ignored.join(', ')}) ` : '';
    const tasks: Task[] = [];
    const hidden = new Counter();
    const seen = new Set<string>();
    const grouping: TrackerProblem[] = [];
    // Whose sub-tasks are read, and the slice each is shown under: itself, unless stories are regrouped.
    const routes = new Map<string, Route>();
    if (this.#platforms) await this.#routeGrouped(asked, routes, tasks, hidden, grouping);
    else for (const key of asked) routes.set(key, { sliceKey: key, repo: null });
    const parents = [...routes.keys()];
    let cut = tasks.length > MAX_TASKS;
    if (cut) tasks.length = MAX_TASKS;

    for (let i = 0; i < parents.length && !cut; i += PARENTS_PER_QUERY) {
      const group = parents.slice(i, i + PARENTS_PER_QUERY);
      const wanted = new Set(group);
      const jql =
        `project = ${jqlString(projectKey)} AND issuetype = ${jqlString(issueTypes.task)} ` +
        notIgnored +
        `AND parent IN (${group.map(jqlString).join(', ')}) ORDER BY key ASC`;
      await this.#search(jql, this.#taskFields(), MAX_SCAN, (issue) => {
        if (seen.has(issue.key)) return true;
        seen.add(issue.key);
        const parent = text((issue.fields.parent as { key?: unknown } | undefined)?.key).toUpperCase();
        // Only tasks of the slices asked about: anything else is not ours to show here.
        const route = wanted.has(parent) ? routes.get(parent) : undefined;
        if (!route) return true;
        if (this.#isIgnored(issue)) return true;
        if (tasks.length + hidden.total >= MAX_TASKS) {
          cut = true;
          return false;
        }
        const stage = this.#stage(issue);
        if (!stage) hidden.add(statusName(issue));
        else
          tasks.push({
            key: issue.key,
            sliceKey: route.sliceKey,
            title: text(issue.fields.summary),
            stage,
            repo: this.#repo(issue) ?? route.repo,
            blockers: this.#blockers(issue),
            url: this.#browseUrl(issue.key),
          });
        return true;
      });
    }

    const problems: TrackerProblem[] = [...hidden].map(([status, count]) => unmapped(count, 'task', status));
    problems.push(...grouping);
    if (cut) {
      problems.push({
        code: 'too_many_tasks',
        message: `Only the first ${MAX_TASKS} tasks of these slices are counted: Jira has more.`,
      });
    }
    return { tasks, problems };
  }

  /**
   * The list of slices when platform stories are shown as one. Released stories are read too: a
   * group cannot be seen whole without them, so Jira is asked for more than when the setting is off,
   * and `tracker.scope` is what bounds it. Everything is still decided here, after the read: which
   * stories are one slice, which slices are done, which team's they are, and where the list is cut.
   */
  async #listGroupedSlices(query: SliceQuery): Promise<SliceList> {
    const { maxSlices } = this.#config;
    const { issues, looked } = await this.#stories(this.#sliceFields());
    const sorted = this.#sortStories(issues);
    const wanted = (issue: Issue): boolean =>
      query.owningTeam === undefined || this.#team(issue) === query.owningTeam;

    interface Entry {
      key: string;
      updated: number;
      status: string;
      slice: () => Slice | null;
      problems: TrackerProblem[];
    }
    const entries: Entry[] = [];
    for (const issue of sorted.plain) {
      // The query no longer leaves released work out, so it is left out here.
      if (!wanted(issue) || this.#stage(issue) === 'released') continue;
      entries.push({
        key: issue.key,
        updated: updatedMs(issue),
        status: statusName(issue),
        slice: () => this.#toSlice(issue),
        problems: [],
      });
    }
    for (const group of sorted.groups) {
      // A group is its lead's team's. It is in flight until every platform's story is released.
      if (!wanted(group.members[0].issue) || group.members.every((m) => m.stage === 'released')) continue;
      entries.push({
        key: group.members[0].issue.key,
        updated: Math.max(...group.members.map((m) => updatedMs(m.issue))),
        status: '',
        slice: () => this.#groupSlice(group),
        problems: group.problems,
      });
    }

    // If the list must be cut, what is left out is the work longest untouched, never the newest slices.
    const kept =
      entries.length > maxSlices
        ? [...entries].sort((a, b) => b.updated - a.updated || compareKeys(a.key, b.key)).slice(0, maxSlices)
        : entries;
    const slices: Slice[] = [];
    const hiddenSlices = new Counter();
    const grouping: TrackerProblem[] = [];
    for (const entry of kept) {
      const slice = entry.slice();
      if (slice) slices.push(slice);
      else hiddenSlices.add(entry.status);
      grouping.push(...entry.problems);
    }
    const hiddenTasks = new Counter();
    for (const { issue } of sorted.hidden) if (wanted(issue)) hiddenTasks.add(statusName(issue));

    const problems: TrackerProblem[] = [
      ...[...hiddenSlices].map(([status, count]) => unmapped(count, 'slice', status)),
      // A platform story is a task here, so that is what its unmapped status hides.
      ...[...hiddenTasks].map(([status, count]) => unmapped(count, 'task', status)),
      ...grouping,
    ];
    if (looked >= MAX_SCAN) {
      problems.push({
        code: 'too_many_slices',
        message: `Only the first ${MAX_SCAN} stories were read, released ones among them, so slices are missing and a slice may lack some of its stories. Narrow what is read with tracker.scope.jql.`,
      });
    } else if (entries.length > maxSlices) {
      problems.push({
        code: 'too_many_slices',
        message: `Only the ${maxSlices} most recently updated slices are shown: Jira has more in flight than the configured limit.`,
      });
    }
    slices.sort((a, b) => compareKeys(a.key, b.key));
    return { slices, problems };
  }

  /**
   * Every story the scope lets through that is not in an ignored status, released ones included,
   * each once. One bounded search, in key order as the list of slices is.
   */
  async #stories(fields: string[]): Promise<{ issues: Issue[]; looked: number }> {
    const { projectKey, issueTypes } = this.#config;
    const clauses = [`project = ${jqlString(projectKey)}`, `issuetype = ${jqlString(issueTypes.slice)}`];
    const ignored = this.#config.ignoreStatuses.map(jqlString);
    if (ignored.length > 0) clauses.push(`status NOT IN (${ignored.join(', ')})`);
    clauses.push(...this.#scopeClauses());
    const issues: Issue[] = [];
    const seen = new Set<string>();
    let looked = 0;
    try {
      await this.#search(`${clauses.join(' AND ')} ORDER BY key ASC`, fields, MAX_SCAN, (issue) => {
        looked += 1;
        if (seen.has(issue.key)) return true;
        seen.add(issue.key);
        // Checked again here, so that an answer looser than the question cannot bring one back.
        if (!this.#isIgnored(issue)) issues.push(issue);
        return true;
      });
    } catch (error) {
      throw this.#config.scope?.jql !== undefined ? blamingScope(error) : blamingStatus(error);
    }
    return { issues, looked };
  }

  /** The conditions `tracker.scope` adds to a query that lists stories. */
  #scopeClauses(): string[] {
    const scope = this.#config.scope;
    const clauses: string[] = [];
    if (scope?.label !== undefined) clauses.push(`labels = ${jqlString(scope.label)}`);
    if (scope?.features !== undefined)
      clauses.push(`parent IN (${scope.features.map(jqlString).join(', ')})`);
    // The operator's own condition goes last and inside parentheses, so an OR in it cannot widen
    // the conditions before it. The config has already refused anything that could close them early.
    if (scope?.jql !== undefined) clauses.push(`(${scope.jql})`);
    return clauses;
  }

  /** Sorts stories into the groups their titles put them in, and the stories that are in none. */
  #sortStories(issues: readonly Issue[]): SortedStories {
    const byKey = new Map<string, Member[]>();
    const sorted: SortedStories = { groups: [], plain: [], hidden: [] };
    for (const issue of issues) {
      const found = platformTitle(text(issue.fields.summary), this.#platforms ?? []);
      if (!found) {
        sorted.plain.push(issue);
        continue;
      }
      const stage = this.#stage(issue);
      if (!stage) {
        sorted.hidden.push({ issue, groupKey: found.groupKey });
        continue;
      }
      const held = byKey.get(found.groupKey);
      if (held) held.push({ ...found, issue, stage });
      else byKey.set(found.groupKey, [{ ...found, issue, stage }]);
    }
    for (const members of byKey.values()) sorted.groups.push(this.#toGroup(members));
    return sorted;
  }

  /**
   * One group, lead first, and what about it people should see: stories that do not agree on their
   * feature or team, two stories for one platform, and more stories than a slice is shown from.
   * Problems name tickets by key only; the one piece of ticket text in them, a team's name, is cut short.
   */
  #toGroup(found: Member[]): Group {
    const all = [...found].sort((a, b) => compareKeys(a.issue.key, b.issue.key));
    const members = all.slice(0, MAX_GROUPED_FROM) as [Member, ...Member[]];
    const lead = members[0].issue.key;
    const keys = members.map((m) => m.issue.key);
    const problem = (message: string): TrackerProblem => ({ code: 'platform_stories', message });
    const problems: TrackerProblem[] = [];
    if (all.length > members.length) {
      const extra = all.length - members.length;
      problems.push(
        problem(
          `${extra} more ${extra === 1 ? 'story has' : 'stories have'} the same title as ${lead} and ${extra === 1 ? 'is' : 'are'} not shown: a slice is shown from at most ${MAX_GROUPED_FROM} stories.`,
        ),
      );
    }
    const features = members.map((m) => this.#featureKey(m.issue));
    if (new Set(features).size > 1) {
      const named = [...new Set(features)].map((key) => key ?? 'no feature');
      const shown = sharedFeature(features);
      problems.push(
        problem(
          `${listed(keys)} are one slice here but sit under different features (${named.join(', ')}). It is shown under ${shown ?? 'no feature'}.`,
        ),
      );
    }
    const teams = members.map((m) => this.#team(m.issue));
    if (new Set(teams).size > 1) {
      const name = (team: string | null) => (team === null ? 'no team' : oneLine(team, MAX_TEAM_NAME));
      problems.push(
        problem(
          `${listed(keys)} are one slice here but have different owning teams (${[...new Set(teams)].map(name).join(', ')}). It is shown as owned by ${name(teams[0] ?? null)}.`,
        ),
      );
    }
    const byPlatform = new Map<string, string[]>();
    for (const member of members) {
      const held = byPlatform.get(member.platform);
      if (held) held.push(member.issue.key);
      else byPlatform.set(member.platform, [member.issue.key]);
    }
    for (const [platform, same] of byPlatform) {
      if (same.length < 2) continue;
      const both = same.length === 2 ? 'both' : 'all';
      problems.push(
        problem(
          `${listed(same)} are ${both} the ${platform} story of the slice shown as ${lead}. ${both === 'both' ? 'Both' : 'All'} are shown as its tasks.`,
        ),
      );
    }
    return { members, problems };
  }

  /**
   * The slice a group is shown as. What it is for (title, intent, examples) is the lead's; where it
   * stands is the least advanced of its stories, since the work is not done until every platform is.
   */
  #groupSlice(group: Group): Slice | null {
    const { members } = group;
    const lead = members[0];
    const base = this.#toSlice(lead.issue);
    if (!base) return null;
    let stage = lead.stage;
    let updated = 0;
    const blockers: Blocker[] = [];
    const seen = new Set<string>();
    for (const member of members) {
      if (stageIndex(member.stage) < stageIndex(stage)) stage = member.stage;
      updated = Math.max(updated, updatedMs(member.issue));
      for (const blocker of this.#blockers(member.issue)) {
        const id = `${blocker.key ?? ''}\u0001${blocker.title}`;
        if (seen.has(id) || blockers.length === MAX_BLOCKERS) continue;
        seen.add(id);
        blockers.push(blocker);
      }
    }
    return {
      ...base,
      title: lead.rest,
      featureKey: sharedFeature(members.map((m) => this.#featureKey(m.issue))),
      stage,
      updatedAt: updated === 0 ? null : new Date(updated).toISOString(),
      blockers,
      grouped: { from: members.map((m) => m.issue.key) },
    };
  }

  /** A platform's story as a task of its slice. Its own repo label wins over the platform's repo. */
  #memberTask(member: Member, sliceKey: string): Task {
    return {
      key: member.issue.key,
      sliceKey,
      title: text(member.issue.fields.summary),
      stage: member.stage,
      repo: this.#repo(member.issue) ?? this.#platformRepos.get(member.platform) ?? null,
      blockers: this.#blockers(member.issue),
      url: this.#browseUrl(member.issue.key),
    };
  }

  /**
   * One story by its key, with the group it belongs to when its title names a platform. Null when
   * the key is not a story to be seen. Finding the siblings costs a text search, which Jira answers
   * loosely, so only stories whose whole title matches are kept. The search keeps to `tracker.scope`
   * so that a slice opened by its key is made of the same stories as in the list; the story asked
   * for is always part of it. A search that fails never fails the read: the story is then shown on
   * its own, with a problem that says so.
   */
  async #resolve(key: string, fields: string[]): Promise<Resolved | null> {
    const { projectKey, issueTypes } = this.#config;
    const issue = await this.#issue(key, fields);
    if (!issue || !same(typeName(issue), issueTypes.slice) || this.#isIgnored(issue)) return null;
    const platforms = this.#platforms ?? [];
    const found = platformTitle(text(issue.fields.summary), platforms);
    if (!found) return { plain: issue, group: null, hidden: [], problems: [] };

    const problem = (message: string): TrackerProblem => ({ code: 'platform_stories', message });
    const problems: TrackerProblem[] = [];
    const issues = [issue];
    const words = searchWords(found.groupKey);
    if (words === null) {
      problems.push(
        problem(`The title of ${issue.key} has no words to search by, so it is shown on its own.`),
      );
    } else {
      const clauses = [
        `project = ${jqlString(projectKey)}`,
        `issuetype = ${jqlString(issueTypes.slice)}`,
        `summary ~ ${jqlString(words)}`,
      ];
      const ignored = this.#config.ignoreStatuses.map(jqlString);
      if (ignored.length > 0) clauses.push(`status NOT IN (${ignored.join(', ')})`);
      clauses.push(...this.#scopeClauses());
      const seen = new Set([issue.key]);
      let looked = 0;
      try {
        await this.#search(`${clauses.join(' AND ')} ORDER BY key ASC`, fields, SIBLING_SCAN, (other) => {
          looked += 1;
          if (seen.has(other.key) || this.#ownKey(other.key) === null) return true;
          seen.add(other.key);
          if (!same(typeName(other), issueTypes.slice) || this.#isIgnored(other)) return true;
          // The search only narrows. A sibling is a story whose whole title, less its prefix, is the same.
          const title = platformTitle(text(other.fields.summary), platforms);
          if (title?.groupKey === found.groupKey) issues.push(other);
          return true;
        });
        if (looked >= SIBLING_SCAN) {
          problems.push(
            problem(
              `More than ${SIBLING_SCAN} stories share words with the title of ${issue.key}, and only that many were looked through: some of its stories may be missing here.`,
            ),
          );
        }
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        // Half an answer is not shown as if it were whole.
        issues.length = 1;
        problems.push(
          problem(
            `Jira could not be searched for the other stories of ${issue.key}, so it is shown on its own for now.`,
          ),
        );
      }
    }
    const sorted = this.#sortStories(issues);
    const group = sorted.groups.find((g) => g.members[0].groupKey === found.groupKey) ?? null;
    return {
      plain: null,
      group,
      hidden: sorted.hidden.map((entry) => entry.issue),
      problems: group ? [...problems, ...group.problems] : problems,
    };
  }

  /**
   * Works out, for a list of slices asked for, whose sub-tasks to read and where they go, and adds
   * each platform story as a task. A few slices are looked up one by one; for a board's worth, one
   * listing is read instead, the same one the list of slices came from, so the cost does not grow
   * with the number of slices.
   */
  async #routeGrouped(
    asked: readonly string[],
    routes: Map<string, Route>,
    tasks: Task[],
    hidden: Counter,
    problems: TrackerProblem[],
  ): Promise<void> {
    const fields = this.#sliceFields().filter((field) => field !== 'description');
    const add = (group: Group): void => {
      const sliceKey = group.members[0].issue.key;
      for (const member of group.members) {
        routes.set(member.issue.key, { sliceKey, repo: this.#platformRepos.get(member.platform) ?? null });
        tasks.push(this.#memberTask(member, sliceKey));
      }
    };
    if (asked.length <= GROUP_LOOKUPS) {
      for (const key of asked) {
        // Already placed, as a member of a group asked for by another of its keys.
        if (routes.has(key)) continue;
        const found = await this.#resolve(key, fields);
        if (found?.group) add(found.group);
        for (const issue of found?.hidden ?? []) hidden.add(statusName(issue));
        problems.push(...(found?.problems ?? []));
        // A group's sub-tasks are read under its members. Anything else is asked about as it always was.
        if (!found?.group) routes.set(key, { sliceKey: key, repo: null });
      }
      return;
    }
    const sorted = this.#sortStories((await this.#stories(fields)).issues);
    const wanted = new Set(asked);
    const groupKeys = new Set<string>();
    for (const group of sorted.groups) {
      if (!group.members.some((member) => wanted.has(member.issue.key))) continue;
      add(group);
      groupKeys.add(group.members[0].groupKey);
      problems.push(...group.problems);
    }
    for (const entry of sorted.hidden) {
      if (groupKeys.has(entry.groupKey)) hidden.add(statusName(entry.issue));
    }
    for (const key of asked) if (!routes.has(key)) routes.set(key, { sliceKey: key, repo: null });
  }

  /**
   * Rangefinder's own note on the slice: the oldest comment written by the account these credentials
   * act as whose last line is the marker line. Two GET requests and no other: which account we are
   * (asked once), and the issue's comments. These shapes are from memory of Jira Cloud's REST API v3
   * and have not been checked against a real site.
   */
  async getNote(sliceKey: string, marker: string): Promise<TrackerNote | null> {
    const wanted = NoteMarkerSchema.parse(marker);
    const key = this.#ownKey(sliceKey);
    if (!key) return null;
    const account = await this.#account();
    const found = await findOwnNote(
      (path) => this.#request('GET', path, undefined, true),
      key,
      wanted,
      account,
    );
    // No issue type is asked for: only the writer puts our notes anywhere, and it writes them on slices alone.
    return found === null || found === 'gone' ? null : readNote(found.body, wanted);
  }

  #accountId: string | undefined;

  /** The account these credentials act as. Asked once: it is how our own notes are told from anyone else's. */
  async #account(): Promise<string> {
    this.#accountId ??= accountOf(await this.#request('GET', '/rest/api/3/myself', undefined));
    return this.#accountId;
  }

  /** The key in Jira's own letter case, or null when it is not an issue of the configured project. */
  #ownKey(key: string): string | null {
    const match = key.match(KEY);
    if (!match || !same(match[1] ?? '', this.#config.projectKey)) return null;
    return key.toUpperCase();
  }

  #sliceFields(): string[] {
    const fields = [
      'summary',
      'status',
      'issuetype',
      'parent',
      'labels',
      'description',
      'updated',
      'issuelinks',
    ];
    if (this.#config.owningTeamField) fields.push(this.#config.owningTeamField);
    if (this.#config.flaggedField) fields.push(this.#config.flaggedField);
    return fields;
  }

  #taskFields(): string[] {
    const fields = ['summary', 'status', 'issuetype', 'parent', 'labels', 'issuelinks'];
    if (this.#config.flaggedField) fields.push(this.#config.flaggedField);
    return fields;
  }

  /**
   * What is in the way of an issue, read from the issue itself: the open issues it "is blocked by",
   * then the flag. A linked issue is never fetched, so one in another project costs nothing and
   * shows only what Jira put in the link (its key and summary).
   *
   * These shapes are from memory of Jira Cloud and unverified. Anything not in the expected shape
   * is passed over: a link we cannot read is not reported as a blocker, and never fails the read.
   */
  #blockers(issue: Issue): Blocker[] {
    const blockers: Blocker[] = [];
    const status = statusName(issue);
    if (this.#blocked.has(status.toLowerCase())) {
      // First, so that it is never the one cut: it is why the issue stands where it does. Like a
      // flag, it is on the issue itself and there is no other ticket to open.
      blockers.push({ key: null, title: bounded(`In the "${status}" status`, MAX_BLOCKER_TITLE), url: null });
    }
    const seen = new Set<string>();
    const wanted = this.#config.blockedByLinkName.toLowerCase();
    const links = Array.isArray(issue.fields.issuelinks) ? issue.fields.issuelinks : [];
    for (let i = 0; i < links.length && i < MAX_LINKS && blockers.length < MAX_BLOCKERS; i += 1) {
      const link = record(links[i]);
      if (text(record(link?.type)?.inward).trim().toLowerCase() !== wanted) continue;
      const other = record(link?.inwardIssue);
      const key = text(other?.key).toUpperCase();
      if (!ANY_KEY.test(key) || seen.has(key)) continue;
      const fields = record(other?.fields);
      // Done is the only category that says the blocker is out of the way. A status we cannot read
      // is not evidence of that, so the blocker stays.
      if (record(record(fields?.status)?.statusCategory)?.key === 'done') continue;
      seen.add(key);
      blockers.push({
        key,
        title: bounded(text(fields?.summary), MAX_BLOCKER_TITLE),
        url: this.#browseUrl(key),
      });
    }
    const flag = this.#config.flaggedField;
    if (flag && blockers.length < MAX_BLOCKERS && !isEmpty(issue.fields[flag])) {
      // A flag is on the issue itself: there is no other ticket to open.
      blockers.push({ key: null, title: FLAGGED, url: null });
    }
    return blockers;
  }

  #isIgnored(issue: Issue): boolean {
    return this.#ignored.has(statusName(issue).toLowerCase());
  }

  /**
   * The stage a status stands for. A blocked status is not a place in the flow, and Jira does not
   * say where the issue was when it was blocked, so it gets the one stage the config names.
   */
  #stage(issue: Issue): Stage | undefined {
    const status = statusName(issue).toLowerCase();
    return this.#stages.get(status) ?? (this.#blocked.has(status) ? this.#config.blockedStage : undefined);
  }

  #toSlice(issue: Issue): Slice | null {
    const stage = this.#stage(issue);
    if (!stage) return null;
    const { intent, examples } = splitDescription(issue.key, adfToText(issue.fields.description));
    return {
      key: issue.key,
      title: text(issue.fields.summary),
      featureKey: this.#featureKey(issue),
      stage,
      intent,
      intentBlocks: intentBlocksOf(issue.key, issue.fields.description),
      examples,
      owningTeam: this.#team(issue),
      updatedAt: utc(issue.fields.updated),
      blockers: this.#blockers(issue),
      url: this.#browseUrl(issue.key),
      grouped: null,
    };
  }

  /** A story's feature: its parent, when the parent is of the feature issue type. */
  #featureKey(issue: Issue): string | null {
    const parent = issue.fields.parent as
      | { key?: unknown; fields?: { issuetype?: { name?: unknown } } }
      | undefined;
    const parentIsFeature = same(text(parent?.fields?.issuetype?.name), this.#config.issueTypes.feature);
    return parentIsFeature && text(parent?.key) ? text(parent?.key) : null;
  }

  /**
   * Where an issue is read in Jira: the configured site, `/browse/`, and the key. Nothing the issue
   * says about itself is used, so a description or a field cannot send anyone anywhere else. A key
   * that is not shaped like one gets no address: better no link than a link to a path we did not mean.
   */
  #browseUrl(key: string): string | null {
    if (!ANY_KEY.test(key)) return null;
    let url: string;
    try {
      url = new URL(`/browse/${encodeURIComponent(key)}`, this.#config.baseUrl).toString();
    } catch {
      return null;
    }
    return isLinkUrl(url) ? url : null;
  }

  /** The team field comes in several shapes depending on its type in Jira. */
  #team(issue: Issue): string | null {
    const field = this.#config.owningTeamField;
    if (!field) return null;
    const raw = issue.fields[field];
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (typeof first === 'string') return first || null;
    if (first && typeof first === 'object') {
      const named = first as { name?: unknown; value?: unknown; title?: unknown };
      return text(named.name) || text(named.value) || text(named.title) || null;
    }
    return null;
  }

  #repo(issue: Issue): string | null {
    const prefix = this.#config.repoLabelPrefix;
    const labels = Array.isArray(issue.fields.labels) ? issue.fields.labels : [];
    for (const label of labels) {
      if (typeof label === 'string' && label.startsWith(prefix) && label.length > prefix.length) {
        return label.slice(prefix.length);
      }
    }
    return null;
  }

  async #issue(key: string, fields: string[]): Promise<Issue | null> {
    const own = this.#ownKey(key);
    if (!own) return null;
    const path = `/rest/api/3/issue/${encodeURIComponent(own)}?fields=${encodeURIComponent(fields.join(','))}`;
    const body = await this.#request('GET', path, undefined, true);
    if (body === null) return null;
    return parse(IssueSchema, body);
  }

  /**
   * Feeds matching issues to `visit`, in order, following Jira's page tokens, until `visit` returns false,
   * Jira says the page is the last, or `limit` issues have been looked at.
   */
  async #search(
    jql: string,
    fields: string[],
    limit: number,
    visit: (issue: Issue) => boolean,
  ): Promise<void> {
    const deadline = Date.now() + this.#config.timeoutMs * SEARCH_BUDGET;
    let looked = 0;
    let nextPageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const body = await this.#request('POST', '/rest/api/3/search/jql', {
        jql,
        fields,
        maxResults: Math.min(PAGE_SIZE, limit - looked),
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      const result = parse(SearchPageSchema, body);
      for (const issue of result.issues) {
        looked += 1;
        if (!visit(issue) || looked >= limit) return;
      }
      if (result.isLast === true || !result.nextPageToken) return;
      if (Date.now() > deadline) {
        throw new PortUnavailableError('tracker', new Error('Jira took too long to list the issues'));
      }
      nextPageToken = result.nextPageToken;
    }
    throw new PortUnavailableError('tracker', new Error('Jira kept returning more pages than could be real'));
  }

  async #request(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    notFoundIsNull = false,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: this.#authorization,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // Credentials go to the configured site and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw new PortUnavailableError(
        'tracker',
        new Error(`Jira could not be reached: ${describeFailure(error)}`),
      );
    }
    if (response.status === 404 && notFoundIsNull) return null;
    if (!response.ok) {
      // Only a rejected query explains itself: that text is about our own JQL and is needed to fix the config.
      const why = response.status === 400 ? await explain(response) : '';
      throw new PortUnavailableError(
        'tracker',
        new JiraAnswer(response.status, `Jira answered ${response.status}${why}`),
      );
    }
    return await readJson(response);
  }
}

/** Jira answered, with a failure. The status is kept so that a refused query can be told from an outage. */
class JiraAnswer extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * The same failure, saying where to look when Jira refused the query that lists slices (a 400) and
 * a scope clause is set: that clause is the one part of the query the adapter did not write.
 */
const STATUS_REFUSED = /field ['"]?status['"]?/i;

/** The same failure, saying where to look when Jira refused a status name: the query names only ours. */
function blamingStatus(error: unknown): unknown {
  if (!(error instanceof PortUnavailableError)) return error;
  const cause = error.cause;
  if (!(cause instanceof JiraAnswer) || cause.status !== 400 || !STATUS_REFUSED.test(cause.message))
    return error;
  return new PortUnavailableError(
    'tracker',
    new Error(
      `A status name in tracker.ignoreStatuses or tracker.statusMap that the site does not have is the likely cause: ${cause.message}`,
    ),
  );
}

function blamingScope(error: unknown): unknown {
  if (!(error instanceof PortUnavailableError)) return error;
  const cause = error.cause;
  if (!(cause instanceof JiraAnswer) || cause.status !== 400) return error;
  // Jira names the field it choked on. A status it does not have is one of ours, not the scope's.
  if (STATUS_REFUSED.test(cause.message)) return blamingStatus(error);
  return new PortUnavailableError(
    'tracker',
    // First, so that no later cut of a long answer can lose it.
    new Error(`The clause in tracker.scope.jql is the likely cause: ${cause.message}`),
  );
}

const compareKeys = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/** When Jira says the issue last changed, as a number to sort by. Unknown sorts as oldest. */
function updatedMs(issue: Issue): number {
  const at = utc(issue.fields.updated);
  return at === null ? 0 : Date.parse(at);
}

async function explain(response: Response): Promise<string> {
  try {
    const body = (await readJson(response, 200_000)) as { errorMessages?: unknown };
    const messages = Array.isArray(body.errorMessages)
      ? body.errorMessages.filter((m) => typeof m === 'string')
      : [];
    return messages.length ? `: ${messages.join(' ').slice(0, MAX_EXPLANATION)}` : '';
  } catch {
    return '';
  }
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
/** Jira clears a field to null or to an empty list, depending on the field's type. */
const isEmpty = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  value === false ||
  (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0);
/** Cut by code point, so a cut never leaves half of a character behind. */
function bounded(value: string, max: number): string {
  if (value.length <= max) return value;
  let out = '';
  for (const point of value.slice(0, max * 2)) {
    if (out.length + point.length > max) break;
    out += point;
  }
  return out;
}
/** Text from a ticket on one line and cut short, for a message people read. */
const oneLine = (value: string, max: number): string =>
  bounded(value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim(), max);
/** Jira compares names without regard to letter case, so we do too. */
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const statusName = (issue: Issue): string =>
  text((issue.fields.status as { name?: unknown } | undefined)?.name);
const typeName = (issue: Issue): string =>
  text((issue.fields.issuetype as { name?: unknown } | undefined)?.name);

/** A JQL string literal: quotes and backslashes escaped. */
function jqlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Jira writes times as 2026-11-21T09:45:00.000+1100; we keep UTC. */
function utc(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const time = new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')).getTime();
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function unmapped(count: number, what: 'slice' | 'task', status: string): TrackerProblem {
  const subject = count === 1 ? `1 ${what} is` : `${count} ${what}s are`;
  const named = status ? `the Jira status "${status}" is` : 'its Jira status is missing and so';
  return {
    code: 'unmapped_status',
    message: `${subject} hidden: ${named} not mapped to a stage.`,
    ...(status ? { status: status.slice(0, 300) } : {}),
    count,
    of: what,
  };
}

/** Counts by name, remembering first-seen order. */
class Counter implements Iterable<[string, number]> {
  readonly #counts = new Map<string, number>();
  total = 0;
  add(name: string): void {
    this.#counts.set(name, (this.#counts.get(name) ?? 0) + 1);
    this.total += 1;
  }
  [Symbol.iterator](): Iterator<[string, number]> {
    return this.#counts.entries();
  }
}
