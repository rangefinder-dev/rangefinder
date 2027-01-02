import {
  type Blocker,
  type Defect,
  defectOnTeamBoard,
  type Feature,
  INCIDENT_CLOSED_DAYS,
  type Incident,
  isLinkUrl,
  isReleased,
  MAX_BLOCKER_TITLE,
  MAX_BLOCKERS,
  MAX_DEFECT_RELEASE_NAME,
  MAX_DEFECT_RELEASES,
  MAX_GROUPED_FROM,
  MAX_INCIDENTS,
  MAX_PRIORITY_NAME,
  MAX_PROBLEM_SLICE_KEYS,
  MAX_TOIL_ITEMS,
  nearMissKey,
  type PlatformPrefixes,
  type PlatformTitle,
  platformTitle,
  type Slice,
  type Stage,
  stageIndex,
  type Task,
  type ToilItem,
  type TrackerProblem,
  tallyDefects,
} from '@rangefinder-dev/core';
import {
  type AutomationFinding,
  type AutomationReading,
  answerFor,
  type DefectList,
  type DefectQuery,
  type FeatureList,
  freshReadingsPerMinute,
  gatherSliceNotes,
  type IncidentList,
  NoteMarkerSchema,
  type NoteSigner,
  type NotesApart,
  type NoteVerificationReport,
  notesApart,
  PERSON_GATE_MARKER,
  type PersonGateNote,
  POINTER_MARKER,
  PortUnavailableError,
  type ProbeFinding,
  type RankSource,
  releasedWindowDays,
  riskOfLabels,
  type SliceList,
  type SliceNotes,
  type SliceQuery,
  type StageHistoryList,
  type StageHistoryOptions,
  type StageHistoryQuery,
  type StoryPlatforms,
  shapeCause,
  type TaskList,
  type ToilList,
  type Tracker,
  type TrackerNote,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { adfToText } from './adf.js';
import { type BoardColumn, readBoardColumns } from './board-columns.js';
import {
  isFeatureIssueType,
  isImprovement,
  isSliceIssueType,
  issueTypesOf,
  type JiraCredentials,
  type JiraTrackerConfig,
  platformRepos,
  recognisedAs,
  recognisedByLabel,
  sliceIssueTypeJql,
  taskLinkOf,
  tasksByLink,
  workKindOf,
} from './config.js';
import { splitDescription } from './examples.js';
import { describeFailure, failureWords, parseAnswer as parse, readJson } from './http.js';
import { intentBlocksOf } from './intent-blocks.js';
import { type ProjectIssueType, readLinkTypeNames, readProjectIssueTypes } from './issue-type-check.js';
import { JiraHistory } from './jira-history.js';
import { type JiraNames, readNames } from './names.js';
import {
  accountOf,
  findMarkedTexts,
  findOwnNote,
  findOwnNotes,
  ownNotesOn,
  readNote,
  verifyOwnNotes,
} from './notes.js';
import {
  listed,
  type StoryGrouping,
  type StoryGroupingAnswer,
  sharedFeature,
  titleKeyOf,
} from './platform-stories.js';
import { PERMISSIONS_ASKED, permissionFindings } from './probe.js';
import { listFields, RankFinder, type RankReading } from './rank-field.js';
import { type SprintCall, SprintScope } from './sprint-scope.js';
import { refineSliceStage } from './stage-labels.js';

/** An issue key such as CLAIM-12. Anything else never reaches Jira. */
const KEY = /^([A-Za-z][A-Za-z0-9_]*)-\d+$/;
const PAGE_SIZE = 100;
/** Jira's page limit is far below this; anything larger is not a response we should try to hold. */
const MAX_PAGE = 5000;
const MAX_PAGES = 200;
/** How many issues one list may look through when filtering by team. */
const MAX_SCAN = 10_000;
const MAX_TASKS = 5000;
/** The most recently released slices one list holds. They have this room of their own, apart from `maxSlices`. */
const MAX_RELEASED = 100;
/** How many released tickets one list looks through for them: a team's may be few among many. */
const MAX_RELEASED_SCAN = 1000;
/** The longest window asked of Jira, in days: a century is already "ever". */
const MAX_RELEASED_DAYS = 36_500;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How far this host's clock and Jira's may differ before a released ticket Jira sent is doubted. */
const RELEASED_CLOCK_MARGIN_MS = DAY_MS;
/**
 * The most defects one list holds for the Team board: those at proved that the Release
 * board lists, then the urgent ones, then the most recently updated.
 */
const MAX_DEFECTS = 200;
/**
 * The most defects one list holds at each of the Release board's two stages, proved and
 * deployed: each has room of its own, which no other cut can take. Never more than
 * MAX_DEFECTS, since those at proved are on the Team board too and are listed there first.
 */
const MAX_DEFECTS_RELEASE_STAGE = 200;
/** How many defects one list looks through for them: a team's may be few among many. */
const MAX_DEFECT_SCAN = 2000;
const PARENTS_PER_QUERY = 100;

const linkTypeName = (config: JiraTrackerConfig): string => taskLinkOf(config).toLowerCase();

/** The keys of the issues linked to this one by the link type of this (lower-cased) name, either direction. */
function linkedKeys(issue: Issue, typeName: string): string[] {
  const links = issue.fields.issuelinks;
  if (!Array.isArray(links)) return [];
  const out: string[] = [];
  for (const raw of links) {
    const link = raw as {
      type?: { name?: unknown };
      inwardIssue?: { key?: unknown };
      outwardIssue?: { key?: unknown };
    };
    if (typeof link.type?.name !== 'string' || link.type.name.toLowerCase() !== typeName) continue;
    for (const end of [link.inwardIssue, link.outwardIssue]) {
      if (typeof end?.key === 'string' && end.key !== '') out.push(end.key);
    }
  }
  return out;
}
/** The most open features listed for the roadmap. Past it the list is cut, in key order, and says so. */
export const MAX_FEATURES = 200;
/**
 * The most stories looked through to count the slices under those features. Past it, a feature
 * with no story seen cannot be told from one whose stories were not reached, so none is listed.
 */
export const MAX_FEATURE_STORIES = 2000;
/** A whole search may take this many times the single-request timeout. */
const SEARCH_BUDGET = 4;
const MAX_EXPLANATION = 500;
/** How many of an issue's links are looked through for blockers. An issue with more is not read further. */
const MAX_LINKS = 200;
/** A key from another project is shown but never fetched, so it only has to look like a key. */
const ANY_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/;
const FLAGGED = 'Flagged in Jira';
/**
 * How long one reading of the stories is kept. Long enough that a page made of several calls (the
 * slices, their tasks, the teams) is made from one reading; short enough that nobody waits for a change.
 */
const SCAN_KEPT_MS = 10_000;
/** How long the site's own names and ids are kept: they change rarely, and a move needs them every time. */
const NAMES_KEPT_MS = 5 * 60_000;
const KEYS_PER_QUERY = 100;
/** How many pairs of slices with nearly the same title are named in one answer; the rest are counted. */
const MAX_NEAR_MISSES = 10;
/** The most stories out of view that one asking reads to learn which slice each is a story of. */
const MAX_STORIES_FOLLOWED = 20;
const MAX_TEAM_NAME = 100;
const MAX_STATUS_NAME = 100;

const IssueSchema = z.object({
  /** Jira's own number for the issue. Only the history reads it: its changes are answered by it. */
  id: z.string().max(40).optional(),
  key: z.string().min(1),
  fields: z.record(z.string(), z.unknown()).default({}),
});
type Issue = z.infer<typeof IssueSchema>;

/** A story that is one platform's share of a slice. */
interface Member extends PlatformTitle {
  issue: Issue;
  /** Null in a status that is not mapped: still one of the group, but not shown as a task. */
  stage: Stage | null;
}
/** The stories shown as one slice. */
interface Group {
  /** Every story of the group that was read, lowest issue number first: the first is the lead. */
  all: [Member, ...Member[]];
  /** The stories the slice is shown from: the first of `all`, up to the most a slice may hold. */
  members: Member[];
  /** The least advanced stage among the stories that have one. Null when none has: there is then no slice. */
  stage: Stage | null;
  /** The stories in a status that is not mapped. While there is one, the group is not done. */
  hidden: Member[];
  problems: TrackerProblem[];
}
/** One reading of the stories: what every answer about platform stories is made from. */
interface Scan {
  /** Jira took too long, so nothing is known about groups: every story is then shown as it is with the setting off. */
  degraded: boolean;
  /** The reading stopped at its limit: the stories with the lowest numbers were not read. */
  cut: boolean;
  groups: Group[];
  /** Stories whose titles name no platform: slices as they always were. */
  plain: Issue[];
  /** The group of every story that is in one, by the story's key. */
  groupOf: Map<string, Group>;
  /** Pairs of groups whose titles differ only in punctuation, spacing or the form of a character. */
  nearMisses: Array<[Group, Group]>;
  /** The sprints the reading was scoped by, so that a list made from it reports their problems and no others. */
  sprints?: SprintCall['answer'];
  /** How many search requests the reading took. */
  requests?: number;
}
/** One line of the list of slices before it is cut and filled in: a group, or a story on its own. */
interface Entry {
  key: string;
  updated: number;
  group: Group | null;
  issue: Issue;
}
/** Where the sub-tasks of one story go: the slice they are shown under, and the repo they fall back to. */
interface Route {
  sliceKey: string;
  repo: string | null;
  /** For the sub-tasks of one platform's story of a slice of several: that platform, and the story's key. */
  of?: { platform: string; under: string };
}
const SearchPageSchema = z.object({
  issues: z.array(IssueSchema).max(MAX_PAGE),
  nextPageToken: z.string().min(1).optional(),
  isLast: z.boolean().optional(),
});

export interface JiraTrackerOptions {
  fetch?: typeof fetch;
  /** With it, `verifyNotes` says what is found of each note's signature. Left out, signing is not on. */
  signer?: NoteSigner;
  /** The time in milliseconds, for tests that must not wait. Default: the clock. */
  now?: () => number;
}

/**
 * Reads one Jira Cloud project as features, slices and tasks, and Rangefinder's own notes on a slice.
 * It never writes, and never looks outside that project.
 */
export class JiraTracker implements Tracker {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #authorization: string;
  /** Every way the credential could be written, so that nothing quoted from an answer can repeat it. */
  readonly #credentialTexts: readonly string[];
  readonly #stages: Map<string, Stage>;
  /** In lower case: Jira compares status names without regard to letter case. */
  readonly #ignored: Set<string>;
  readonly #blocked: Set<string>;
  /** Null when stories are not regrouped: every story is then a slice, exactly as before. */
  readonly #platforms: PlatformPrefixes[] | null;
  readonly #platformRepos: Map<string, string | null>;
  /** Which field holds the rank: named in the config, or found once in the site's list of fields. */
  readonly #rank: RankFinder;
  /** Null without `tracker.scope.sprints`: the board is then never asked for anything. */
  readonly #sprints: SprintScope | null;
  /** The priority names that mean "fix first", in lower case. */
  readonly #urgent: Set<string>;
  /** When work entered each stage, for the flow measures: see ./jira-history.ts. */
  readonly #history: JiraHistory;

  constructor(config: JiraTrackerConfig, credentials: JiraCredentials, options: JiraTrackerOptions = {}) {
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#authorization = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
    this.#credentialTexts = [
      credentials.token,
      `${credentials.email}:${credentials.token}`,
      this.#authorization.slice('Basic '.length),
    ].filter((one) => one.length >= 4);
    this.#stages = new Map(
      Object.entries(config.statusMap).map(([name, stage]) => [name.toLowerCase(), stage]),
    );
    this.#ignored = new Set(config.ignoreStatuses.map((name) => name.toLowerCase()));
    this.#blocked = new Set(config.blockedStatuses.map((name) => name.toLowerCase()));
    this.#urgent = new Set((config.defects?.urgentPriorities ?? []).map((name) => name.toLowerCase()));
    const signer = options.signer;
    if (signer) {
      this.verifyNotes = async (sliceKey) => {
        const key = this.#ownKey(sliceKey);
        if (!key) return null;
        const account = await this.#account();
        const report = await verifyOwnNotes(
          (path) => this.#request('GET', path, undefined, true),
          key,
          account,
          signer,
        );
        return report === 'gone' ? null : report;
      };
    }
    // Only where the file names how to recognise them: without it the tracker has no such reading.
    if (config.incidents) {
      const how = config.incidents;
      this.listIncidents = (query) => this.#listIncidents(how, query);
      this.getIncident = async (key) => {
        const issue = await this.#issue(key, this.#recognisedFields());
        if (!issue || recognisedAs(this.#config, typeName(issue), issue.fields.labels) !== 'incident') {
          return null;
        }
        return this.#incidentOf(issue);
      };
    }
    if (config.toil) {
      const how = config.toil;
      this.listToil = (query) => this.#listToil(how, query);
      this.getToilItem = async (key) => {
        const issue = await this.#issue(key, this.#recognisedFields());
        if (!issue || recognisedAs(this.#config, typeName(issue), issue.fields.labels) !== 'toil') {
          return null;
        }
        return this.#toilOf(issue);
      };
    }
    if (config.incidents || config.toil || config.releases?.issueType !== undefined) {
      // One listing of the ticket's comments: only a comment by our own account is ever ours.
      this.getItemNote = async (key, marker) => {
        const wanted = NoteMarkerSchema.parse(marker);
        const own = this.#ownKey(key);
        if (!own) return null;
        const account = await this.#account();
        const found = await findOwnNote(
          (path) => this.#request('GET', path, undefined, true),
          own,
          wanted,
          account,
        );
        return found === null || found === 'gone' ? null : readNote(found.body, wanted);
      };
    }
    const platforms = config.platformStories ? Object.entries(config.platformStories.platforms) : null;
    this.#platforms = platforms?.map(([platform, { prefixes }]) => ({ platform, prefixes })) ?? null;
    this.#platformRepos = new Map(platforms?.map(([platform, { repo }]) => [platform, repo]));
    const site = { fetch: this.#fetch, baseUrl: config.baseUrl, authorization: this.#authorization };
    this.#rank = new RankFinder(
      config.rankField,
      () => listFields({ ...site, timeoutMs: config.timeoutMs }),
      this.#now,
    );
    this.#sprints = config.scope?.sprints
      ? new SprintScope(config.scope.sprints, {
          baseUrl: config.baseUrl,
          authorization: this.#authorization,
          fetch: this.#fetch,
          timeoutMs: config.timeoutMs,
          now: this.#now,
        })
      : null;
    // An epic is in no sprint: a scope by sprints cannot say which features with no slices are meant.
    if (!config.scope?.sprints) this.listFeatures = () => this.#listFeatures();
    this.#history = new JiraHistory({
      config,
      now: this.#now,
      request: (method, path, body) => this.#request(method, path, body),
      search: (jql, fields, limit, visit) => this.#search(jql, fields, limit, visit),
      leftOut: (type, labels) => recognisedAs(config, type, labels) !== null,
      stageOf: (status, labels, kind) => {
        const name = status.toLowerCase();
        const stage = this.#stages.get(name);
        // A label refines a story's stage and nothing else's, as on the boards.
        return stage && kind === 'slice' ? refineSliceStage(stage, labels, config.stageLabels) : stage;
      },
      isIgnored: (status) => this.#ignored.has(status.toLowerCase()),
      isBlocked: (status) => this.#blocked.has(status.toLowerCase()),
      statusNames: async () => (await this.names()).statuses,
      teamOf: (fields) => this.#team({ key: '-', fields }),
      // A window of weeks spans many sprints, so the sprints in scope today say nothing of it.
      scopeClauses: () => this.#scopeClauses({ answer: null, retried: false }) ?? [],
      groupings: (keys) => this.storyGroupings(keys, { fresh: false }),
    });
  }

  /**
   * The open features (epics) in scope, each with how many stories it has: how the roadmap knows of
   * a feature nobody has sliced. Absent where the scope is by sprints: an epic is in no sprint, so
   * that scope cannot say which features with no slices are meant.
   *
   * The scope is asked of the epic itself: `scope.features` names the epics, and `scope.label` and
   * `scope.jql` must hold of the epic, since a feature with no slices has no story to carry them.
   * Open means Jira's status category is not Done. Two searches where there are few: one for the
   * epics (at most MAX_FEATURES, in pages of 100) and one for each hundred epics' stories (at most
   * MAX_FEATURE_STORIES in all, in pages of 100), asking only for parent, type, status and labels.
   * Nothing is held: each call reads again. Not checked against a real site.
   */
  readonly listFeatures?: () => Promise<FeatureList>;

  async #listFeatures(): Promise<FeatureList> {
    const { projectKey, scope } = this.#config;
    const featureType = issueTypesOf(this.#config).feature;
    // A project with no type above a slice has no features to read.
    if (featureType === null) return { features: [], problems: [] };
    const named = scope?.features;
    const clauses = [
      // A feature may live in another project than its slices: where the scope names them, the keys say which.
      named !== undefined
        ? `key IN (${named.map(jqlString).join(', ')})`
        : `project = ${jqlString(projectKey)}`,
      `issuetype = ${jqlString(featureType)}`,
      'statusCategory != Done',
      ...(scope?.label !== undefined ? [`labels = ${jqlString(scope.label)}`] : []),
      ...(scope?.jql !== undefined ? [`(${scope.jql})`] : []),
    ];
    const wanted = named === undefined ? null : new Set(named);
    const found = new Map<string, Feature>();
    let more = false;
    await this.#search(
      `${clauses.join(' AND ')} ORDER BY key ASC`,
      // Labels only where a label may say a stage: nothing else of an epic is read.
      ['summary', 'issuetype', 'status', ...(this.#config.stageLabels ? ['labels'] : [])],
      // One past the cap, and that one only counted: it is how "exactly the cap" is told from "more".
      MAX_FEATURES + 1,
      (issue) => {
        const key = issue.key.toUpperCase();
        // Checked again here, so that an answer looser than the question lists nothing it should not.
        if (!same(typeName(issue), featureType) || isDone(issue)) return true;
        if (wanted ? !wanted.has(key) : this.#ownKey(key) !== key) return true;
        if (found.has(key)) return true;
        if (found.size >= MAX_FEATURES) {
          more = true;
          return false;
        }
        const stage = this.#epicStage(issue);
        found.set(key, {
          key,
          title: text(issue.fields.summary),
          url: this.#browseUrl(key),
          ...(stage ? { stage } : {}),
        });
        return true;
      },
    );
    const problems: TrackerProblem[] = more
      ? [
          {
            code: 'too_many_features',
            message: `Only the first ${MAX_FEATURES} open features were read, in key order: any after them that have no slices are not shown.`,
          },
        ]
      : [];
    const keys = [...found.keys()].sort(compareKeys);
    if (keys.length === 0) return { features: [], problems };

    // The stories under them, whatever their status and whatever the scope: a feature whose stories
    // are all released, or all out of scope, is still a feature that has been sliced.
    const stories = new Map<string, { slices: number; released: number }>();
    const seen = new Set<string>();
    let looked = 0;
    let cut = false;
    for (let i = 0; i < keys.length && !cut; i += PARENTS_PER_QUERY) {
      const group = keys.slice(i, i + PARENTS_PER_QUERY);
      await this.#search(
        `project = ${jqlString(projectKey)} AND ${sliceIssueTypeJql(this.#config)} AND parent IN (${group.map(jqlString).join(', ')}) ORDER BY key ASC`,
        ['parent', 'issuetype', 'status', 'labels'],
        MAX_FEATURE_STORIES - looked + 1,
        (issue) => {
          if (looked >= MAX_FEATURE_STORIES) {
            cut = true;
            return false;
          }
          looked += 1;
          if (seen.has(issue.key) || !isSliceIssueType(this.#config, typeName(issue))) return true;
          seen.add(issue.key);
          const parent = text((issue.fields.parent as { key?: unknown } | undefined)?.key).toUpperCase();
          if (!found.has(parent)) return true;
          const count = stories.get(parent) ?? { slices: 0, released: 0 };
          count.slices += 1;
          if (this.#isReleased(issue)) count.released += 1;
          stories.set(parent, count);
          return true;
        },
      );
    }
    if (cut) {
      problems.push({
        code: 'too_many_features',
        message: `Only ${MAX_FEATURE_STORIES} stories under the open features were looked through, and there are more: features with no slices are not shown, because the rest could not be told from them.`,
      });
    }
    // Where several stories are shown as one slice, a story that is out is not a slice that is out.
    const sayReleased = !cut && this.#platforms === null;
    const features = keys.flatMap((key) => {
      const feature = found.get(key);
      const count = stories.get(key);
      // With the stories cut short, none seen is not none: such a feature is left out, never called unsliced.
      if (!feature || (cut && !count)) return [];
      return [
        { feature, slices: count?.slices ?? 0, ...(sayReleased ? { released: count?.released ?? 0 } : {}) },
      ];
    });
    return { features, problems };
  }

  /**
   * Where an epic stands, from its own status as `tracker.statusMap` maps it, refined by a label
   * where `tracker.stageLabels` is set, as a story's is. Undefined where the status is mapped to
   * nothing: it is never guessed. Nothing more is asked of Jira for it.
   */
  #epicStage(issue: Issue): Stage | undefined {
    const status = text((issue.fields.status as { name?: unknown } | undefined)?.name).toLowerCase();
    const stage = this.#stages.get(status);
    return stage && refineSliceStage(stage, issue.fields.labels, this.#config.stageLabels);
  }

  /**
   * When stories and defects entered each stage, from Jira's record of changes: bounded, and held
   * for minutes. See ./jira-history.ts for what it reads and what it costs.
   */
  stageHistory(query: StageHistoryQuery, options: StageHistoryOptions): Promise<StageHistoryList> {
    return this.#history.read(query, options);
  }

  /** Defects are read only where `tracker.defects` says what one is. */
  readsDefects(): boolean {
    return this.#config.defects !== undefined;
  }

  /**
   * The book's three automations. Jira Cloud's automation rules are not part of the REST API at
   * the site's own address, which is the only address this adapter calls: they are read through
   * api.atlassian.com, with a token and a permission of their own. So nothing is asked, and each
   * is said to be unreadable, with that as the reason. Never "present" or "missing" on a guess.
   */
  async automations(): Promise<AutomationReading> {
    const unreadable: AutomationFinding = {
      state: 'unreadable',
      reason:
        "Jira's automation rules are not readable at the site's own address with an API token: they are behind api.atlassian.com, which Rangefinder does not call",
    };
    return {
      'close-on-release': unreadable,
      'flag-defect-without-team': unreadable,
      'record-resolved': unreadable,
    };
  }

  /**
   * The list, each slice with its rank where Jira gave one. The rank field is taken once, here, and
   * handed down, so that every search of one list asks for the same fields and reads the same one;
   * when the ranks cannot be had or cannot be trusted, the list is the same without them, and says
   * so in one line.
   */
  async listSlices(query: SliceQuery): Promise<SliceList> {
    const rank = await this.#rank.take();
    return rank.settle(await this.#list(query, rank));
  }

  /** Where rank is read from, or why it is not: for a check to say. Costs nothing once a list has been read. */
  rankSource(): Promise<RankSource> {
    return this.#rank.source();
  }

  async #list(query: SliceQuery, rank: RankReading): Promise<SliceList> {
    // Null when the stories could not be read in time: the list is then read as with the setting off.
    const grouped = this.#platforms ? await this.#listGroupedSlices(query, rank) : null;
    if (grouped) return grouped;
    // The sprints are asked for once, and that answer serves every query of this list and its
    // problems: a held answer running out between two queries cannot make the list contradict itself.
    const call = await this.#scopeCall();
    const list = await this.#listScoped(query, call, rank);
    // What the sprints in scope left out or could not say goes with every list they narrowed.
    return { slices: list.slices, problems: [...list.problems, ...(call.answer?.problems ?? [])] };
  }

  /** What the tracker's scope lets through just now, for `rangefinder check`. Nothing is asked without sprints. */
  async scopeNotes(): Promise<string[]> {
    return this.#sprints ? await this.#sprints.notes() : [];
  }

  async #listScoped(query: SliceQuery, call: SprintCall, rank: RankReading): Promise<SliceList> {
    const list = await this.#listInFlight(query, call, rank);
    const days = releasedDays(query);
    if (days === null) return list;
    // Read after the work in flight, with a query and a cap of their own, so that neither list can
    // crowd out the other. A ticket released between the two readings is listed once, as first read.
    // That second reading failing must not lose the first: the board still has its work in flight,
    // and is told the released work is missing and why.
    let recent: SliceList;
    try {
      recent = await this.#listReleased(query, days, call, rank);
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      return { slices: list.slices, problems: [...list.problems, releasedUnavailable(error)] };
    }
    const listed = new Set(list.slices.map((slice) => slice.key));
    const slices = [...list.slices, ...recent.slices.filter((slice) => !listed.has(slice.key))];
    slices.sort((a, b) => compareKeys(a.key, b.key));
    return { slices, problems: [...list.problems, ...recent.problems] };
  }

  /**
   * Slices released lately: stories in a status mapped to released or to closed that Jira says were updated
   * within the days. Jira does not say when a ticket was released in any way that can be read
   * reliably, so "updated" stands in for it: an edit to an old released ticket brings it back for
   * a while. One bounded search in key order, highest first; the team is checked as issues arrive.
   *
   * A failure is thrown as it is, with no guess at a setting to blame: the work in flight has just
   * been read with the same scope and the same status names, so neither is the likely cause.
   */
  async #listReleased(
    query: SliceQuery,
    days: number,
    call: SprintCall,
    rank: RankReading,
  ): Promise<SliceList> {
    const { projectKey } = this.#config;
    const statuses = Object.entries(this.#config.statusMap)
      .filter(([, stage]) => isReleased(stage))
      .map(([name]) => jqlString(name));
    // Nothing says "released" on this site, so there is nothing to ask for.
    if (statuses.length === 0) return { slices: [], problems: [] };
    const clauses = [
      `project = ${jqlString(projectKey)}`,
      sliceIssueTypeJql(this.#config),
      `status IN (${statuses.join(', ')})`,
      // Days back from now. Believed to be how Jira reads it; not checked against a real site.
      `updated >= "-${days}d"`,
    ];
    // Jira decides the window by its own clock. Checking it again by this host's, a day is allowed
    // for the two clocks differing, so that a ticket Jira rightly sent is not dropped at the edge.
    const since = this.#now() - days * DAY_MS - RELEASED_CLOCK_MARGIN_MS;
    const found: Issue[] = [];
    const seen = new Set<string>();
    let looked = 0;
    let beyond = false;
    const scoped = await this.#searchScoped(
      call,
      clauses,
      'ORDER BY key DESC',
      this.#sliceFields(rank.field),
      // One past the limit, and that one only counted: it is how "exactly the limit" is told from "more".
      MAX_RELEASED_SCAN + 1,
      (issue) => {
        if (looked >= MAX_RELEASED_SCAN) {
          beyond = true;
          return false;
        }
        looked += 1;
        if (seen.has(issue.key)) return true;
        seen.add(issue.key);
        // Checked again here, so that an answer looser than the question cannot list a ticket that
        // is not released, is not a story of this project, or was last touched long ago. A time
        // that is missing or cannot be read is not evidence that the release was recent.
        if (this.#ownKey(issue.key) !== issue.key || !isSliceIssueType(this.#config, typeName(issue)))
          return true;
        if (!this.#isReleased(issue) || updatedMs(issue) < since) return true;
        if (this.#outOfTeam(issue, query)) return true;
        found.push(issue);
        return true;
      },
    );
    if (!scoped) return { slices: [], problems: [] };
    const kept = mostRecent(found, updatedMs, (issue) => issue.key);
    const slices = kept.flatMap((issue) => this.#toSlice(issue, rank) ?? []);
    // Two different cuts, and each is said when it was made: one does not stand for the other.
    const problems: TrackerProblem[] = [];
    if (found.length > MAX_RELEASED) problems.push(tooManyReleased(days));
    if (beyond) {
      problems.push({
        code: 'too_many_released',
        message: `Only the ${MAX_RELEASED_SCAN} released tickets with the highest issue numbers were looked through: Jira has more that were updated in the last ${inDays(days)}, and any released slices among the rest are not shown.`,
      });
    }
    return { slices, problems };
  }

  /** The slices in flight when every story is a slice: what the list was before released work could be asked for. */
  async #listInFlight(query: SliceQuery, call: SprintCall, rank: RankReading): Promise<SliceList> {
    const { projectKey, maxSlices } = this.#config;
    // Released work and ignored statuses are left out by Jira itself, so neither costs a page.
    const excluded = [
      ...Object.entries(this.#config.statusMap)
        .filter(([, stage]) => isReleased(stage))
        .map(([name]) => name),
      ...this.#config.ignoreStatuses,
    ].map(jqlString);
    const clauses = [`project = ${jqlString(projectKey)}`, sliceIssueTypeJql(this.#config)];
    if (excluded.length > 0) clauses.push(`status NOT IN (${excluded.join(', ')})`);
    // Paged in key order, which no edit can disturb: ordered by last update, a slice edited between
    // two pages would jump ahead of the page already read and be missed altogether.
    const order = 'ORDER BY key ASC';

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
      if (this.#outOfTeam(issue, query)) return true;
      found.push(issue);
      return true;
    };
    try {
      const scoped = await this.#searchScoped(
        call,
        clauses,
        order,
        this.#sliceFields(rank.field),
        MAX_SCAN,
        visit,
      );
      if (!scoped) return { slices: [], problems: [] };
    } catch (error) {
      throw this.#blaming(error, call);
    }

    // If the list must be cut, what is left out is the work longest untouched, never the newest slices:
    // that is what a board wants. A caller looking for forgotten work asks for the cut the other way.
    const oldest = query.keep === 'oldest';
    const more = found.length > maxSlices || looked >= MAX_SCAN;
    const kept =
      found.length > maxSlices
        ? [...found]
            .sort(
              (a, b) =>
                (oldest ? updatedMs(a) - updatedMs(b) : updatedMs(b) - updatedMs(a)) ||
                compareKeys(a.key, b.key),
            )
            .slice(0, maxSlices)
        : found;

    const slices: Slice[] = [];
    const hidden = new Counter();
    for (const issue of kept) {
      const slice = this.#toSlice(issue, rank);
      if (slice) slices.push(slice);
      else hidden.add(statusName(issue));
    }

    const problems: TrackerProblem[] = [...hidden].map(([status, count]) => unmapped(count, 'slice', status));
    if (more) {
      problems.push({
        code: 'too_many_slices',
        message: !oldest
          ? `Only the ${maxSlices} most recently updated slices are shown: Jira has more in flight than the configured limit.`
          : found.length > maxSlices
            ? `Only the ${maxSlices} least recently updated slices are shown: Jira has more in flight than the configured limit, and the more recently updated were left out.`
            : `Only the first ${MAX_SCAN} tickets by key were looked through: Jira has more, and any slices among the rest are not shown.`,
      });
    }
    if (this.#platforms) problems.push(TOO_SLOW);
    slices.sort((a, b) => compareKeys(a.key, b.key));
    return { slices, problems };
  }

  /**
   * The defects that are not released: issues of the defect type, in one bounded search. Without
   * `tracker.defects` there are none, and Jira is asked nothing.
   *
   * Nothing in `tracker.scope` is applied, sprints included, and the board is never asked for its
   * sprints: a defect raised deployed with no sprint, label, epic or team is the one a
   * scope would hide, and it is the one that must not vanish. A team is shown its own defects and
   * those with no team, which need routing.
   *
   * Looked through from the highest issue number down, which no edit can disturb. The Release
   * board's defects have room of their own at each of its two stages. One deployed is on
   * that board alone: it takes no room from a defect the Team board shows, and is counted apart.
   * One at proved is on both boards, so those kept for the Release board are kept ahead of
   * the Team board's cut: a defect listed on neither board would have vanished. Where there are
   * more than a list holds, the urgent ones are kept first and then the most recently updated, the
   * tally still counts every one, and each cut is said as a problem of the board it is a cut of. A
   * search that the scan limit or the time allowed ends keeps what it had read, and says the list
   * is partial.
   *
   * A defect raised as a sub-task of a story is not of this type's standing: it stays a task of
   * that story, where it is today.
   */
  async listDefects(query: DefectQuery): Promise<DefectList> {
    const setting = this.#config.defects;
    if (!setting) return { defects: [], problems: [] };
    const { projectKey } = this.#config;
    // Released defects and ignored statuses are left out by Jira itself, as for slices.
    const excluded = [
      ...Object.entries(this.#config.statusMap)
        .filter(([, stage]) => isReleased(stage))
        .map(([name]) => name),
      ...this.#config.ignoreStatuses,
    ].map(jqlString);
    const clauses = [`project = ${jqlString(projectKey)}`, `issuetype = ${jqlString(setting.issueType)}`];
    if (excluded.length > 0) clauses.push(`status NOT IN (${excluded.join(', ')})`);
    // With the releases a defect was raised against: its affected versions and its fix versions.
    const fields = [
      'summary',
      'status',
      'issuetype',
      'priority',
      'updated',
      'parent',
      'issuelinks',
      'versions',
      'fixVersions',
    ];
    if (this.#config.owningTeamField) fields.push(this.#config.owningTeamField);
    if (this.#config.flaggedField) fields.push(this.#config.flaggedField);
    // A deployment set makes a defect urgent: its field, or its label, is read with the defect.
    const deployment = setting.deployment;
    if (deployment?.field !== undefined) fields.push(deployment.field);
    // Where a label can make a ticket an incident or a toil item, it is read: such a ticket is no defect.
    if (recognisedByLabel(this.#config) || deployment?.label !== undefined) fields.push('labels');

    /** Every defect read that the Team board shows, those at proved among them. */
    const found: Defect[] = [];
    /** Those past proved: the Release board's alone. */
    const past: Defect[] = [];
    const updated = new Map<string, number>();
    const seen = new Set<string>();
    const hidden = new Counter();
    let looked = 0;
    let beyond = false;
    let slow = false;
    let pastBoard = 0;
    /** Tickets of the type that stand on their own, and those that are sub-tasks of something. */
    const ofType = { standing: 0, subtasks: 0 };
    try {
      await this.#search(
        `${clauses.join(' AND ')} ORDER BY key DESC`,
        fields,
        // One past the limit, and that one only counted: it is how "exactly the limit" is told from "more".
        MAX_DEFECT_SCAN + 1,
        (issue) => {
          if (looked >= MAX_DEFECT_SCAN) {
            beyond = true;
            return false;
          }
          looked += 1;
          if (seen.has(issue.key)) return true;
          seen.add(issue.key);
          // Checked again here, so that an answer looser than the question cannot list a ticket
          // that is not a defect of this project, is ignored, or has been released.
          if (this.#ownKey(issue.key) !== issue.key || !same(typeName(issue), setting.issueType)) return true;
          if (record(issue.fields.issuetype)?.subtask === true) {
            ofType.subtasks += 1;
            return true;
          }
          ofType.standing += 1;
          if (this.#isIgnored(issue)) return true;
          const team = this.#team(issue);
          if (query.owningTeam !== undefined && team !== null && team !== query.owningTeam) return true;
          const stage = this.#stage(issue);
          if (stage && isReleased(stage)) return true;
          // In a status that is not mapped it has no stage to stand at: hidden, and counted.
          if (!stage) {
            hidden.add(statusName(issue));
            return true;
          }
          const defect = this.#toDefect(issue);
          // Kept apart before any cut: what only the Release board shows must not use up the room
          // of what the Team board does.
          if (!defectOnTeamBoard(stage)) pastBoard += 1;
          if (defect) {
            (defectOnTeamBoard(stage) ? found : past).push(defect);
            updated.set(defect.key, updatedMs(issue));
          }
          return true;
        },
      );
    } catch (error) {
      // Out of time between two pages: what the pages before it held was read, and is kept. With
      // nothing read there is nothing to keep, and it is the failure it always was.
      const outOfTime = error instanceof PortUnavailableError && error.cause instanceof TookTooLong;
      if (!outOfTime || looked === 0) throw blamingDefects(error);
      slow = true;
    }

    const tally = {
      byStage: tallyDefects(found).byStage,
      pastBoard,
      pastBoardUrgent: past.filter((defect) => defect.urgent).length,
    };
    const at = (defect: Defect): number => updated.get(defect.key) ?? 0;
    const kept = (all: Defect[], max: number): Defect[] =>
      all.length <= max
        ? all
        : [...all]
            .sort((a, b) => Number(b.urgent) - Number(a.urgent) || at(b) - at(a) || compareKeys(a.key, b.key))
            .slice(0, max);
    // The Release board's two stages first, each in its own room. Those at proved are then
    // the first of the Team board's list too, and only what room is left goes to the rest.
    const ready = found.filter((defect) => defect.stage === 'proved');
    const readyKept = kept(ready, MAX_DEFECTS_RELEASE_STAGE);
    const teamKept = [
      ...readyKept,
      ...kept(
        found.filter((defect) => defect.stage !== 'proved'),
        MAX_DEFECTS - readyKept.length,
      ),
    ];
    const pastKept = kept(past, MAX_DEFECTS_RELEASE_STAGE);
    const defects = [...teamKept, ...pastKept];
    defects.sort((a, b) => compareKeys(a.key, b.key));
    const problems: TrackerProblem[] = [...hidden].map(([status, count]) =>
      unmapped(count, 'defect', status),
    );
    if (ofType.subtasks > 0 && ofType.standing === 0) {
      problems.push({
        code: 'defects_unavailable',
        count: ofType.subtasks,
        message: `No defects are shown: the issue type "${setting.issueType}" (tracker.defects.issueType) is a sub-task type on this Jira site, so its ${ofType.subtasks === 1 ? '1 ticket is a task of its story' : `${ofType.subtasks} tickets are tasks of their stories`}. Set tracker.defects.issueType to the type defects are raised as on their own.`,
      });
    }
    const urgentIn = (all: Defect[]): number => all.filter((defect) => defect.urgent).length;
    if (found.length > teamKept.length) {
      problems.push({
        code: 'too_many_defects',
        cut: 'listed',
        count: found.length - teamKept.length,
        message: teamCutMessage({
          all: found.length,
          listed: teamKept.length,
          urgentCut: urgentIn(found) - urgentIn(teamKept),
          readyFirst: readyKept.length > 0,
        }),
      });
    }
    for (const [stage, all, listed] of [
      ['at Proved', ready, readyKept],
      ['at Deployed', past, pastKept],
    ] as const) {
      if (all.length === listed.length) continue;
      problems.push({
        code: 'too_many_defects',
        cut: 'release-listed',
        count: all.length - listed.length,
        message: releaseCutMessage(stage, all.length, listed.length, urgentIn(all) - urgentIn(listed)),
      });
    }
    if (beyond) {
      problems.push({
        code: 'too_many_defects',
        cut: 'scanned',
        message: `The list of defects is partial: only the ${MAX_DEFECT_SCAN} with the highest issue numbers were looked through. Jira has more that are not released, and those are neither shown nor counted.`,
      });
    }
    if (slow) {
      problems.push({
        code: 'too_many_defects',
        cut: 'partial',
        message: `The list of defects is partial: Jira took too long, and only the ${looked} looked through before the time ran out are shown and counted.`,
      });
    }
    return { defects, problems, tally, teamsKnown: this.#config.owningTeamField !== null };
  }

  verifyNotes?: (sliceKey: string) => Promise<NoteVerificationReport | null>;
  listIncidents?: (query: { owningTeam?: string }) => Promise<IncidentList>;
  listToil?: (query: { owningTeam?: string }) => Promise<ToilList>;
  getIncident?: (key: string) => Promise<Incident | null>;
  getToilItem?: (key: string) => Promise<ToilItem | null>;
  getItemNote?: (key: string, marker: string) => Promise<TrackerNote | null>;

  /** What is asked of Jira about an incident or a toil item, listed or by its key. */
  #recognisedFields(): string[] {
    const fields = [
      'summary',
      'status',
      'issuetype',
      'created',
      'updated',
      'resolutiondate',
      'statuscategorychangedate',
      'labels',
    ];
    if (this.#config.owningTeamField) fields.push(this.#config.owningTeamField);
    return fields;
  }

  /** An issue already known to be an incident, as one: open or closed, with when. */
  #incidentOf(issue: Issue): Incident {
    const stage = this.#stage(issue) ?? null;
    const done =
      (stage !== null && isReleased(stage)) ||
      record(record(issue.fields.status)?.statusCategory)?.key === 'done';
    // When it closed: the day Jira resolved it, or its status came to be done, or failing those its last change.
    const closedAt = done
      ? (utc(issue.fields.resolutiondate) ??
        utc(issue.fields.statuscategorychangedate) ??
        utc(issue.fields.updated))
      : null;
    return {
      key: issue.key,
      title: text(issue.fields.summary).slice(0, 1000),
      url: this.#browseUrl(issue.key),
      stage,
      open: !done,
      openedAt: utc(issue.fields.created),
      closedAt,
      owningTeam: this.#team(issue),
      updatedAt: utc(issue.fields.updated),
    };
  }

  #toilOf(issue: Issue): ToilItem {
    return {
      key: issue.key,
      title: text(issue.fields.summary).slice(0, 1000),
      url: this.#browseUrl(issue.key),
      owningTeam: this.#team(issue),
      updatedAt: utc(issue.fields.updated),
    };
  }

  /**
   * The tickets recognised by an issue type or a label, in the configured scope (its label, its
   * features and its clause; never its sprints: an incident is in no sprint's plan). One search
   * for each way of recognising one, the most recently updated first, MAX in all and no more.
   */
  async #recognised(
    how: { issueType?: string | undefined; label?: string | undefined },
    /** A condition every search carries, such as "still open". */
    clause: string,
    max: number,
    visit: (issue: Issue) => void,
  ): Promise<{ beyond: boolean }> {
    const scope = this.#scopeClauses({ answer: null, retried: false }) ?? [];
    const fields = this.#recognisedFields();
    const seen = new Set<string>();
    let beyond = false;
    const ways = [
      ...(how.issueType !== undefined ? [`issuetype = ${jqlString(how.issueType)}`] : []),
      ...(how.label !== undefined ? [`labels = ${jqlString(how.label)}`] : []),
    ];
    const projectKey = this.#config.projectKey;
    for (const way of ways) {
      const jql = `${[`project = ${jqlString(projectKey)}`, way, clause, ...scope].join(' AND ')} ORDER BY updated DESC, key ASC`;
      await this.#search(jql, fields, max + 1, (issue) => {
        if (seen.has(issue.key)) return true;
        if (seen.size >= max) {
          beyond = true;
          return false;
        }
        seen.add(issue.key);
        // Its status alone: what it is recognised as is the caller's to say.
        if (!this.#ignored.has(statusName(issue).toLowerCase())) visit(issue);
        return true;
      });
    }
    return { beyond };
  }

  /**
   * Open incidents and those closed lately are searched apart, so that neither can crowd the
   * other out: open ones are those Jira does not count as done; closed ones are those it counts
   * as done whose status came to be so within INCIDENT_CLOSED_DAYS days, said in the search
   * itself. Each is bounded on its own (MAX_INCIDENTS) and says its own cut.
   */
  async #listIncidents(
    how: { issueType?: string | undefined; label?: string | undefined },
    query: { owningTeam?: string },
  ): Promise<IncidentList> {
    const since = this.#now() - INCIDENT_CLOSED_DAYS * 24 * 3600_000;
    const incidents: Incident[] = [];
    const seen = new Set<string>();
    let notRead = 0;
    const take = (issue: Issue): void => {
      if (seen.has(issue.key)) return;
      seen.add(issue.key);
      // An incident first: whatever else its type or labels might say, it is this.
      if (recognisedAs(this.#config, typeName(issue), issue.fields.labels) !== 'incident') return;
      const team = this.#team(issue);
      if (query.owningTeam !== undefined && team !== null && team !== query.owningTeam) return;
      const one = this.#incidentOf(issue);
      // Only a status this site maps as done and Jira does not: closed too long ago is counted, not listed.
      if (!one.open && one.closedAt !== null && Date.parse(one.closedAt) < since) {
        notRead += 1;
        return;
      }
      incidents.push(one);
    };
    const open = await this.#recognised(how, 'statusCategory != Done', MAX_INCIDENTS, take);
    const closed = await this.#recognised(
      how,
      `statusCategory = Done AND statusCategoryChangedDate >= "-${INCIDENT_CLOSED_DAYS}d"`,
      MAX_INCIDENTS,
      take,
    );
    incidents.sort((a, b) => compareKeys(a.key, b.key));
    const cut = (which: string): TrackerProblem => ({
      code: 'too_many_incidents',
      message: `Only the ${MAX_INCIDENTS} most recently updated ${which} were read: there are more, and they are not shown or counted.`,
    });
    return {
      incidents,
      notRead,
      problems: [
        ...this.#notBySprint(),
        ...(open.beyond ? [cut('open incidents')] : []),
        ...(closed.beyond ? [cut(`incidents closed in the last ${INCIDENT_CLOSED_DAYS} days`)] : []),
      ],
    };
  }

  /** The open toil items: those Jira does not count as done, by the search itself. */
  async #listToil(
    how: { issueType?: string | undefined; label?: string | undefined },
    query: { owningTeam?: string },
  ): Promise<ToilList> {
    const items: ToilItem[] = [];
    const { beyond } = await this.#recognised(how, 'statusCategory != Done', MAX_TOIL_ITEMS, (issue) => {
      // A toil item only where it is not an incident: the order is fixed.
      if (recognisedAs(this.#config, typeName(issue), issue.fields.labels) !== 'toil') return;
      const team = this.#team(issue);
      if (query.owningTeam !== undefined && team !== null && team !== query.owningTeam) return;
      const stage = this.#stage(issue) ?? null;
      if (stage !== null && isReleased(stage)) return;
      items.push(this.#toilOf(issue));
    });
    items.sort((a, b) => compareKeys(a.key, b.key));
    return {
      items,
      problems: [
        ...this.#notBySprint(),
        ...(beyond
          ? [
              {
                code: 'too_many_toil_items' as const,
                message: `Only the ${MAX_TOIL_ITEMS} most recently updated open toil items were read: there are more, and they are not shown or counted.`,
              },
            ]
          : []),
      ],
    };
  }

  /** Said with every reading of incidents and toil items where the scope is by sprints: they are not narrowed by it. */
  #notBySprint(): TrackerProblem[] {
    return this.#config.scope?.sprints
      ? [
          {
            code: 'sprint_scope',
            message:
              'Incidents and toil items are not limited to the sprints of the scope (tracker.scope.sprints): an incident is in no sprint’s plan, so every one in the project is read.',
          },
        ]
      : [];
  }

  /** Whether the defect has a deployment set: its field filled, or its label there. Nothing is set where the file names neither. */
  #deploymentSet(issue: Issue): boolean {
    const how = this.#config.defects?.deployment;
    if (!how) return false;
    if (how.field !== undefined) {
      const value = issue.fields[how.field];
      const filled =
        typeof value === 'string'
          ? value.trim() !== ''
          : Array.isArray(value)
            ? value.length > 0
            : typeof value === 'object' && value !== null
              ? Object.keys(value).length > 0
              : value === true || typeof value === 'number';
      if (filled) return true;
    }
    if (how.label !== undefined) {
      const wanted = how.label.toLowerCase();
      const labels = Array.isArray(issue.fields.labels) ? issue.fields.labels : [];
      if (labels.some((label) => typeof label === 'string' && label.toLowerCase() === wanted)) return true;
    }
    return false;
  }

  #toDefect(issue: Issue): Defect | null {
    const stage = this.#stage(issue);
    if (!stage) return null;
    // The name as Jira shows it, on one line. A priority that cannot be read is no priority.
    const priority = oneLine(text(record(issue.fields.priority)?.name), MAX_PRIORITY_NAME) || null;
    return {
      key: issue.key,
      title: text(issue.fields.summary),
      stage,
      url: this.#browseUrl(issue.key),
      priority,
      urgent: (priority !== null && this.#urgent.has(priority.toLowerCase())) || this.#deploymentSet(issue),
      owningTeam: this.#team(issue),
      updatedAt: utc(issue.fields.updated),
      blockers: this.#blockers(issue),
      featureKey: this.#featureKey(issue),
      // Left out when it names none, as a tracker that reads none leaves it out.
      ...releasesOf(issue.fields.versions, issue.fields.fixVersions),
    };
  }

  async getSlice(key: string): Promise<Slice | null> {
    const rank = await this.#rank.take();
    return rank.settleOne(await this.#slice(key, rank));
  }

  async #slice(key: string, rank: RankReading): Promise<Slice | null> {
    const issue = await this.#issue(key, this.#sliceFields(rank.field));
    if (!issue || !isSliceIssueType(this.#config, typeName(issue))) return null;
    // In an unmapped status it has no stage we can stand behind, so it is not shown as if it had one.
    // An ignored status is the same: the config says it is no stage, so there is none to give it.
    if (this.#isIgnored(issue)) return null;
    if (this.#platforms && platformTitle(text(issue.fields.summary), this.#platforms)) {
      // Which stories are one slice is only ever taken from the reading the list is made from, so
      // the page and the list cannot disagree. A story that reading does not hold (outside the
      // scope, or the reading failed) is shown as it is with the setting off.
      const group = (await this.#scanOrNull())?.groupOf.get(issue.key);
      if (group) {
        const keys = group.members.map((member) => member.issue.key);
        return this.#groupSlice(group, await this.#details(keys, true), rank);
      }
    }
    return this.#toSlice(issue, rank);
  }

  /**
   * The owning teams of the slices in flight. With platform stories shown as one slice, a slice is
   * every one of its stories' teams', so each of them is offered.
   */
  async listTeams(): Promise<string[]> {
    const teams = new Set<string>();
    const scan = this.#platforms ? await this.#scan() : null;
    if (scan && !scan.degraded) {
      for (const entry of this.#kept(this.#entries(scan, {}))) {
        if (entry.group) for (const team of this.#teams(entry.group)) teams.add(team);
        else if (this.#sliceStage(entry.issue)) teams.add(this.#team(entry.issue) ?? '');
      }
    } else {
      for (const slice of (await this.listSlices({})).slices) teams.add(slice.owningTeam ?? '');
    }
    teams.delete('');
    return [...teams].sort((a, b) => a.localeCompare(b, 'en'));
  }

  async getFeature(key: string): Promise<Feature | null> {
    const teamField = this.#config.owningTeamField;
    const issue = await this.#issue(key, ['summary', 'issuetype', ...(teamField ? [teamField] : [])]);
    if (!issue || !isFeatureIssueType(this.#config, typeName(issue))) return null;
    const team = this.#team(issue);
    return {
      key: issue.key,
      title: text(issue.fields.summary),
      url: this.#browseUrl(issue.key),
      ...(team !== null && team.length <= 200 ? { owningTeam: team } : {}),
    };
  }

  listTasks(sliceKey: string): Promise<TaskList> {
    return this.listTasksFor([sliceKey]);
  }

  async listTasksFor(sliceKeys: readonly string[]): Promise<TaskList> {
    const asked = [...new Set(sliceKeys.flatMap((key) => this.#ownKey(key) ?? []))];
    const { projectKey } = this.#config;
    const issueTypes = issueTypesOf(this.#config);
    const ignored = this.#config.ignoreStatuses.map(jqlString);
    const notIgnored = ignored.length > 0 ? `AND status NOT IN (${ignored.join(', ')}) ` : '';
    const tasks: Task[] = [];
    const hidden = new Counter();
    /** The slices each unmapped status hid a task of, so that a caller can doubt those and no others. */
    const hiddenIn = new Map<string, Set<string>>();
    const seen = new Set<string>();
    const grouping: TrackerProblem[] = [];
    // Whose sub-tasks are read, and the slice each is shown under: itself, unless stories are regrouped.
    const routes = new Map<string, Route>();
    for (const key of asked) routes.set(key, { sliceKey: key, repo: null });
    if (this.#platforms) await this.#routeGrouped(asked, routes, tasks, hidden, hiddenIn, grouping);
    const parents = [...routes.keys()];
    let cut = tasks.length > MAX_TASKS;
    if (cut) tasks.length = MAX_TASKS;

    for (let i = 0; i < parents.length && !cut; i += PARENTS_PER_QUERY) {
      const group = parents.slice(i, i + PARENTS_PER_QUERY);
      const wanted = new Set(group);
      // Under feature-link a task's slice is the one it is linked to, read from the slices; else its parent.
      const linked = tasksByLink(this.#config) ? await this.#linkedTasks(group) : null;
      if (linked !== null && linked.size === 0) continue;
      const jql =
        `project = ${jqlString(projectKey)} AND issuetype = ${jqlString(issueTypes.task)} ` +
        notIgnored +
        (linked === null
          ? `AND parent IN (${group.map(jqlString).join(', ')}) ORDER BY key ASC`
          : `AND key IN (${[...linked.keys()].map(jqlString).join(', ')}) ORDER BY key ASC`);
      await this.#search(jql, this.#taskFields(), MAX_SCAN, (issue) => {
        if (seen.has(issue.key)) return true;
        seen.add(issue.key);
        const parent =
          linked === null
            ? text((issue.fields.parent as { key?: unknown } | undefined)?.key).toUpperCase()
            : (linked.get(issue.key.toUpperCase()) ?? '');
        // Only tasks of the slices asked about: anything else is not ours to show here.
        const route = wanted.has(parent) ? routes.get(parent) : undefined;
        if (!route) return true;
        if (this.#isIgnored(issue)) return true;
        if (tasks.length + hidden.total >= MAX_TASKS) {
          cut = true;
          return false;
        }
        const stage = this.#stage(issue);
        if (!stage) {
          const status = statusName(issue);
          hidden.add(status);
          hiddenIn.set(status, (hiddenIn.get(status) ?? new Set()).add(route.sliceKey));
        } else
          tasks.push({
            key: issue.key,
            sliceKey: route.sliceKey,
            title: text(issue.fields.summary),
            stage,
            repo: this.#repo(issue) ?? route.repo,
            blockers: this.#blockers(issue),
            url: this.#browseUrl(issue.key),
            ...riskOf(issue),
            ...(route.of ?? {}),
          });
        return true;
      });
    }

    const problems: TrackerProblem[] = unmappedTasks(hidden, hiddenIn);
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
   * Under `feature-link`: the tasks linked to these slices, as task key to the slice it is linked to.
   * The slices' own links are read (`issuelinks`, 100 at a time), and the link type is matched by name
   * in either direction, so a task is found whichever end the link was made from. A key linked to
   * more than one of the slices is shown under the first; the Setup check is where that is reported.
   */
  async #linkedTasks(sliceKeys: readonly string[]): Promise<Map<string, string>> {
    const wanted = linkTypeName(this.#config);
    const found = new Map<string, string>();
    await this.#search(
      `key IN (${sliceKeys.map(jqlString).join(', ')}) ORDER BY key ASC`,
      ['issuelinks'],
      MAX_SCAN,
      (issue) => {
        for (const other of linkedKeys(issue, wanted)) {
          const key = other.toUpperCase();
          if (!found.has(key)) found.set(key, issue.key.toUpperCase());
        }
        return true;
      },
    );
    return found;
  }

  /**
   * The list of slices when platform stories are shown as one, or null when the stories could not
   * be read in time. Released stories are read too: a group cannot be seen whole without them, so
   * Jira is asked for more than when the setting is off, and `tracker.scope` is what bounds it.
   * Everything is decided here, after the read: which stories are one slice, which slices are done,
   * which team's they are, and where the list is cut. Only then are the words and links of the
   * stories that are shown read, a bounded number of keys at a time.
   */
  async #listGroupedSlices(query: SliceQuery, rank: RankReading): Promise<SliceList | null> {
    const { maxSlices } = this.#config;
    const scan = await this.#scan();
    if (scan.degraded) return null;
    const entries = this.#entries(scan, query);
    const oldest = query.keep === 'oldest';
    // Released work costs no further search here: the reading already holds it. It is cut on its
    // own, after the work in flight, so neither takes the other's room.
    const days = releasedDays(query);
    const released = days === null ? [] : this.#releasedEntries(scan, query, days);
    let keptReleased = mostRecent(
      released,
      (entry) => entry.updated,
      (entry) => entry.key,
    );
    const inFlight = this.#kept(entries, oldest);
    const details = await this.#entryDetails(inFlight);
    // The released slices' words are read on their own, after the work in flight's, so that a
    // failure there loses only them: the list is then the work in flight, and says what is missing.
    let unavailable: TrackerProblem | null = null;
    if (keptReleased.length > 0) {
      try {
        for (const [key, issue] of await this.#entryDetails(keptReleased)) details.set(key, issue);
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        keptReleased = [];
        unavailable = releasedUnavailable(error);
      }
    }
    const kept = [...inFlight, ...keptReleased];

    const slices: Slice[] = [];
    const hiddenSlices = new Counter();
    const grouping: TrackerProblem[] = [];
    const shown = new Set<Group>();
    for (const entry of kept) {
      const slice = entry.group
        ? this.#groupSlice(entry.group, details, rank)
        : this.#toSlice(detailed(entry.issue, details), rank);
      if (slice) slices.push(slice);
      else hiddenSlices.add(statusName(entry.issue));
      if (!entry.group) continue;
      shown.add(entry.group);
      grouping.push(...entry.group.problems);
    }
    // A platform story is a task here, so that is what its unmapped status hides. One whose whole
    // group is unmapped has no slice to be shown under, and is counted all the same.
    const hiddenTasks = new Counter();
    const hiddenTasksIn = new Map<string, Set<string>>();
    for (const group of scan.groups) {
      if (!shown.has(group) && !(group.stage === null && this.#wanted(group, query))) continue;
      const lead = group.all[0];
      for (const member of group.hidden) {
        const status = statusName(member.issue);
        hiddenTasks.add(status);
        if (lead) hiddenTasksIn.set(status, (hiddenTasksIn.get(status) ?? new Set()).add(lead.issue.key));
      }
    }

    const problems: TrackerProblem[] = [
      ...[...hiddenSlices].map(([status, count]) => unmapped(count, 'slice', status)),
      ...unmappedTasks(hiddenTasks, hiddenTasksIn),
      ...grouping,
      ...nearMissProblems(scan, shown),
    ];
    if (scan.cut) problems.push(SCAN_CUT);
    else if (entries.length > maxSlices) {
      problems.push({
        code: 'too_many_slices',
        message: oldest
          ? `Only the ${maxSlices} least recently updated slices are shown: Jira has more in flight than the configured limit, and the more recently updated were left out.`
          : `Only the ${maxSlices} most recently updated slices are shown: Jira has more in flight than the configured limit.`,
      });
    }
    if (unavailable) problems.push(unavailable);
    else if (days !== null && released.length > MAX_RELEASED) problems.push(tooManyReleased(days));
    // Those of the sprints the reading was scoped by, whatever a later look at the board would say.
    problems.push(...(scan.sprints?.problems ?? []));
    slices.sort((a, b) => compareKeys(a.key, b.key));
    return { slices, problems };
  }

  /** The words and links of the stories these lines of the list are shown from, read by key. */
  async #entryDetails(entries: readonly Entry[]): Promise<Map<string, Issue>> {
    const withWords: string[] = [];
    const withLinks: string[] = [];
    for (const entry of entries) {
      withWords.push(entry.key);
      if (entry.group) for (const member of entry.group.members.slice(1)) withLinks.push(member.issue.key);
    }
    const details = await this.#details(withWords, true);
    for (const [key, issue] of await this.#details(withLinks, false)) details.set(key, issue);
    return details;
  }

  /**
   * What one reading of the stories holds that was released lately, for a team, before it is cut:
   * each released story with no platform, and each group all of whose stories are released (a
   * group with a story hidden by its status is never that). A group's time is its latest story's:
   * the work went out when its last platform did.
   */
  #releasedEntries(scan: Scan, query: SliceQuery, days: number): Entry[] {
    const since = this.#now() - days * DAY_MS;
    const entries: Entry[] = [];
    for (const issue of scan.plain) {
      if (this.#outOfTeam(issue, query)) continue;
      const updated = updatedMs(issue);
      if (!this.#isReleased(issue) || updated < since) continue;
      entries.push({ key: issue.key, updated, group: null, issue });
    }
    for (const group of scan.groups) {
      if (group.stage === null || !isReleased(group.stage) || !this.#wanted(group, query)) continue;
      const lead = group.all[0].issue;
      const updated = group.all.reduce((latest, member) => Math.max(latest, updatedMs(member.issue)), 0);
      if (updated < since) continue;
      entries.push({ key: lead.key, updated, group, issue: lead });
    }
    return entries;
  }

  /**
   * What one reading of the stories would list for a team, before the list is cut: each story with
   * no platform that is not released, and each group that is not done. A group is listed for every
   * team that owns one of its stories. It is done only when every story read is released: one in a
   * status that is not mapped might not be, so its group stays.
   */
  #entries(scan: Scan, query: SliceQuery): Entry[] {
    const entries: Entry[] = [];
    for (const issue of scan.plain) {
      if (this.#outOfTeam(issue, query)) continue;
      // The query no longer leaves released work out, so it is left out here.
      if (this.#isReleased(issue)) continue;
      entries.push({ key: issue.key, updated: updatedMs(issue), group: null, issue });
    }
    for (const group of scan.groups) {
      if (group.stage === null || !this.#wanted(group, query)) continue;
      if (
        group.hidden.length === 0 &&
        group.all.every((member) => member.stage !== null && isReleased(member.stage))
      )
        continue;
      const lead = group.all[0].issue;
      const updated = group.all.reduce((latest, member) => Math.max(latest, updatedMs(member.issue)), 0);
      entries.push({ key: lead.key, updated, group, issue: lead });
    }
    return entries;
  }

  /** If the list must be cut, what is left out is the work longest untouched, never the newest slices. */
  #kept(entries: Entry[], oldest = false): Entry[] {
    const { maxSlices } = this.#config;
    if (entries.length <= maxSlices) return entries;
    return [...entries]
      .sort((a, b) => (oldest ? a.updated - b.updated : b.updated - a.updated) || compareKeys(a.key, b.key))
      .slice(0, maxSlices);
  }

  /** Another team's, for a view of one team; with `includeUnowned`, a ticket with no team at all is not. */
  #outOfTeam(issue: Issue, query: SliceQuery): boolean {
    if (query.owningTeam === undefined) return false;
    const team = this.#team(issue);
    return team !== query.owningTeam && !(query.includeUnowned === true && team === null);
  }

  #wanted(group: Group, query: SliceQuery): boolean {
    return (
      query.owningTeam === undefined || group.all.some((member) => !this.#outOfTeam(member.issue, query))
    );
  }

  #teams(group: Group): string[] {
    return group.all.flatMap((member) => this.#team(member.issue) ?? []);
  }

  #scanned: { reading: Promise<Scan>; until: number | null } | null = null;

  #names: { reading: Promise<JiraNames>; until: number | null } | null = null;

  /**
   * The site's own names for its statuses, issue types and priorities, by id, read with the
   * configured account: what a person's move matches ids against, so that nothing is ever matched
   * by a name read in that person's language. Two requests, shared by whoever asks together and
   * kept for a few minutes; a reading that failed is not kept. A site's statuses change rarely,
   * and one that is new is simply not yet a status anything can be moved to.
   */
  /**
   * Which category Jira puts each of the project's statuses in (`new`, `indeterminate` or `done`),
   * by the status's name as the site shows it. A status the site gives no category is left out.
   * Read-only, and one reading of the statuses shared with `names()`.
   */
  async statusCategories(): Promise<ReadonlyMap<string, string>> {
    const names = await this.names();
    const out = new Map<string, string>();
    for (const [id, name] of names.statuses) {
      const category = names.categories.get(id);
      if (category !== undefined) out.set(name, category);
    }
    return out;
  }

  /**
   * The teams the owning team field holds on the project's most recently updated tickets, each with
   * the id Jira gives it where its value has one (Jira's own Team field does). Read for a suggestion
   * and never kept; at most 200 tickets are looked at.
   */
  async teamValues(): Promise<Array<{ name: string; id: string | null }>> {
    const field = this.#config.owningTeamField;
    const number = field?.match(/^customfield_(\d{1,12})$/)?.[1];
    if (!field || !number) return [];
    const found = new Map<string, string | null>();
    await this.#search(
      `project = ${jqlString(this.#config.projectKey)} AND cf[${number}] is not EMPTY ORDER BY updated DESC, key ASC`,
      [field],
      200,
      (issue) => {
        const raw = issue.fields[field];
        const first = Array.isArray(raw) ? raw[0] : raw;
        const name = this.#team(issue);
        // A name that means something to JavaScript could not be saved as a key of the map (the
        // settings refuse it), so it is not offered.
        if (name === null || name.length > 200 || RESERVED_NAMES.has(name)) return true;
        const id = first && typeof first === 'object' ? text((first as { id?: unknown }).id) : '';
        // An id seen on one ticket is kept over none seen on another.
        found.set(name, id !== '' && id.length <= 200 ? id : (found.get(name) ?? null));
        return true;
      },
    );
    return [...found].map(([name, id]) => ({ name, id })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  }

  /**
   * The titles of the project's most recently updated slices (stories), at most 300, for a suggestion
   * of which title prefixes name a platform. Read and never kept.
   */
  async sliceTitles(): Promise<string[]> {
    const { projectKey } = this.#config;
    const issueTypes = issueTypesOf(this.#config);
    const titles: string[] = [];
    await this.#search(
      `project = ${jqlString(projectKey)} AND issuetype = ${jqlString(issueTypes.slice)} ORDER BY updated DESC, key ASC`,
      ['summary'],
      300,
      (issue) => {
        const title = text(issue.fields.summary);
        if (title !== '' && title.length <= 300) titles.push(title);
        return true;
      },
    );
    return titles;
  }

  /**
   * The GitHub repos Jira's development panel shows for these tickets, from the pull requests and the
   * repositories (branches and commits) it links to each. At most 30 tickets are asked about, each
   * for both kinds; a ticket that cannot be read is left out. The endpoint is Jira's own
   * (/rest/dev-status/latest/issue/detail) and the shapes are from memory, unverified against a site.
   */
  async developmentRepos(keys: readonly string[]): Promise<string[]> {
    const found = new Set<string>();
    for (const key of keys.slice(0, 30)) {
      let id: string | undefined;
      try {
        id = (await this.#issue(key, ['summary']))?.id;
      } catch {
        continue;
      }
      if (!id || !/^\d{1,20}$/.test(id)) continue;
      for (const kind of ['pullrequest', 'repository']) {
        let body: unknown;
        try {
          body = await this.#request(
            'GET',
            `/rest/dev-status/latest/issue/detail?issueId=${id}&applicationType=GitHub&dataType=${kind}`,
            undefined,
            true,
          );
        } catch {
          continue;
        }
        for (const repo of reposInDevelopment(body)) found.add(repo);
      }
    }
    return [...found].sort((a, b) => a.localeCompare(b, 'en'));
  }

  /**
   * The columns of a board, with their maximums and the stage each comes to by the status map, for a
   * suggestion of the work-in-progress limits. Which board: the one asked for, else the one the sprint
   * scope names, else the first board of the project. Reads only; shapes from memory, unverified.
   */
  async boardColumns(
    asked?: number,
  ): Promise<{ board: { id: number; name: string } | null; columns: BoardColumn[] }> {
    let id = asked ?? this.#config.scope?.sprints?.board;
    let name = '';
    if (id === undefined) {
      const found = (await this.#request(
        'GET',
        `/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(this.#config.projectKey)}&maxResults=5`,
        undefined,
      )) as { values?: Array<{ id?: unknown; name?: unknown }> } | null;
      const first = found?.values?.[0];
      if (typeof first?.id !== 'number') return { board: null, columns: [] };
      id = first.id;
      name = typeof first.name === 'string' ? first.name.slice(0, 100) : '';
    }
    // Only a plain board number is put in an address, whoever it came from.
    if (!Number.isInteger(id) || id < 1 || id > MAX_BOARD_ID) return { board: null, columns: [] };
    const body = await this.#request('GET', `/rest/agile/1.0/board/${id}/configuration`, undefined);
    const names = await this.names();
    const named =
      name ||
      (typeof (body as { name?: unknown } | null)?.name === 'string'
        ? String((body as { name: string }).name).slice(0, 100)
        : '');
    return {
      board: { id, name: named },
      columns: readBoardColumns(body, names, this.#config.statusMap).columns,
    };
  }

  /**
   * The people in Jira's site-admins group, as far as the site shows them: the email address where
   * Jira shows it (it can be hidden by a person's privacy setting) and the display name. At most 100,
   * active accounts only. Reads only; from memory of Jira Cloud's REST API, unverified.
   */
  async siteAdmins(): Promise<Array<{ name: string; email: string | null }>> {
    const body = (await this.#request(
      'GET',
      '/rest/api/3/group/member?groupname=site-admins&includeInactiveUsers=false&maxResults=100',
      undefined,
      true,
    )) as { values?: unknown } | null;
    const values = Array.isArray(body?.values) ? body.values : [];
    return values.slice(0, 100).flatMap((one) => {
      // Whatever Jira sends in the list, only an object can be a person.
      const person = record(one) as
        | { displayName?: unknown; emailAddress?: unknown; accountType?: unknown; active?: unknown }
        | undefined;
      if (!person) return [];
      if (person.accountType !== undefined && person.accountType !== 'atlassian') return [];
      if (person.active === false) return [];
      const email =
        typeof person.emailAddress === 'string' && person.emailAddress.includes('@')
          ? person.emailAddress.slice(0, 254)
          : null;
      return [{ name: text(person.displayName).slice(0, 100), email }];
    });
  }

  /** The projects the account can see, at most 100, by name. Read for a choice and never kept. */
  async projectList(): Promise<Array<{ key: string; name: string }>> {
    const body = (await this.#request(
      'GET',
      '/rest/api/3/project/search?maxResults=100&orderBy=name',
      undefined,
    )) as { values?: Array<{ key?: unknown; name?: unknown }> } | null;
    const found: Array<{ key: string; name: string }> = [];
    for (const one of body?.values ?? []) {
      const key = typeof one.key === 'string' ? one.key : '';
      if (!/^[A-Z][A-Z0-9_]{1,99}$/.test(key)) continue;
      found.push({ key, name: (typeof one.name === 'string' ? one.name : key).slice(0, 100) });
    }
    return found;
  }

  /** The site's list of fields, as Jira sent it: read for a suggestion, never kept. */
  fieldList(): Promise<unknown> {
    return listFields({
      fetch: this.#fetch,
      baseUrl: this.#config.baseUrl,
      authorization: this.#authorization,
      timeoutMs: this.#config.timeoutMs,
    });
  }

  /**
   * What the configured account may do in the project, one finding per feature. Read-only: it asks
   * Jira's "my permissions" and changes nothing. A failure to ask is thrown like any other.
   */
  async probe(): Promise<ProbeFinding[]> {
    const asked = PERMISSIONS_ASKED.join(',');
    const body = await this.#request(
      'GET',
      `/rest/api/3/mypermissions?projectKey=${encodeURIComponent(this.#config.projectKey)}&permissions=${asked}`,
      undefined,
    );
    return permissionFindings(body, {
      tokenEnv: this.#config.auth.tokenEnv,
      projectKey: this.#config.projectKey,
      writesEnabled: this.#config.writes.enabled,
    });
  }

  /**
   * The issue types the project can use, for checking them against the mapping, or null when Jira
   * did not say. Read-only. A failure to ask is thrown like any other.
   */
  async projectIssueTypes(): Promise<ProjectIssueType[] | null> {
    const body = await this.#request(
      'GET',
      `/rest/api/3/project/${encodeURIComponent(this.#config.projectKey)}?expand=issueTypes`,
      undefined,
    );
    return readProjectIssueTypes(body);
  }

  /** The names of the site's issue link types, or null when Jira did not say. Read-only. */
  async linkTypeNames(): Promise<string[] | null> {
    return readLinkTypeNames(await this.#request('GET', '/rest/api/3/issueLinkType', undefined));
  }

  /**
   * Under feature-link: the tasks Rangefinder made (they carry a task-ref label) that are tied to no slice
   * by the task link, and those tied to more than one. Read-only. Empty when the mapping is another.
   */
  async taskLinkProblems(): Promise<{ unlinked: string[]; several: string[] }> {
    const out = { unlinked: [] as string[], several: [] as string[] };
    if (!tasksByLink(this.#config)) return out;
    const { projectKey } = this.#config;
    const types = issueTypesOf(this.#config);
    const slices = new Set<string>();
    await this.#search(
      `project = ${jqlString(projectKey)} AND issuetype = ${jqlString(types.slice)} ORDER BY key ASC`,
      [],
      MAX_SCAN,
      (issue) => {
        slices.add(issue.key.toUpperCase());
        return true;
      },
    );
    const wanted = linkTypeName(this.#config);
    await this.#search(
      `project = ${jqlString(projectKey)} AND issuetype = ${jqlString(types.task)} ORDER BY key ASC`,
      ['labels', 'issuelinks'],
      MAX_SCAN,
      (issue) => {
        const labels = Array.isArray(issue.fields.labels) ? issue.fields.labels : [];
        if (!labels.some((l) => typeof l === 'string' && l.startsWith('rf-task-'))) return true;
        const ties = new Set(
          linkedKeys(issue, wanted)
            .map((k) => k.toUpperCase())
            .filter((k) => slices.has(k)),
        );
        if (ties.size === 0) out.unlinked.push(issue.key);
        else if (ties.size > 1) out.several.push(issue.key);
        return true;
      },
    );
    return out;
  }

  names(): Promise<JiraNames> {
    const held = this.#names;
    if (held && (held.until === null || this.#now() < held.until)) return held.reading;
    const entry: { reading: Promise<JiraNames>; until: number | null } = {
      until: null,
      reading: Promise.all([
        this.#request(
          'GET',
          `/rest/api/3/project/${encodeURIComponent(this.#config.projectKey)}/statuses`,
          undefined,
        ),
        this.#request('GET', '/rest/api/3/priority', undefined),
      ]).then(([statuses, priorities]) => readNames(statuses, priorities)),
    };
    entry.reading = entry.reading.then(
      (names) => {
        entry.until = this.#now() + NAMES_KEPT_MS;
        return names;
      },
      (error: unknown) => {
        if (this.#names === entry) this.#names = null;
        throw error;
      },
    );
    this.#names = entry;
    return entry.reading;
  }

  /**
   * Drops the reading of the stories that is kept for a few seconds, so the next answer is read
   * from Jira again: for after something was changed there. The rank field and the sprints of a
   * scope are not dropped: a move changes neither.
   */
  forget(): void {
    this.#scanned = null;
    this.#notesHeld.clear();
    this.#personGateHeld.clear();
    this.#history.forget();
  }

  /** A reading of the stories made for a move: the one being made now, and the one that follows it. */
  #fresh: { running: Promise<Scan | 'busy'> | null; next: Promise<Scan | 'busy'> | null } = {
    running: null,
    next: null,
  };
  /** When each fresh reading of the last minute began. */
  #freshAt: number[] = [];

  /**
   * What the grouping says of each of these keys.
   *
   * `fresh` (the default): from a reading of the stories that began after this was asked, so a
   * move goes by the stories as Jira has them at that moment. Askings that arrive while a
   * reading is being made cannot use it (it began before they came), so they share the single
   * reading that follows it: there is never one reading for each asking. Such readings are
   * bounded for the deployment as a whole (`freshReadingsPerMinute`); past the bound nothing is
   * read and every key is answered `busy`. What the boards share is not dropped first: a fresh
   * reading that worked takes its place, and one that failed leaves the boards what they had.
   *
   * Not `fresh`: from the reading the boards already share, made only if there is none, exactly
   * as a board would make it.
   *
   * `fresh` and `recent`: for the writing of a note. From the reading the boards share when one
   * is held that was finished within the few seconds a board keeps it, and otherwise from a
   * fresh one, bounded as above. So the several notes of one act (a specification, its log, a
   * line of the gate log) go by one reading, and a note is never written by a grouping older
   * than a board would show.
   *
   * It never rejects: a reading that cannot be had, or that was cut short so that a group might
   * lack stories, is said as `unavailable`. `requests` is what the reading this answer came from
   * took of Jira, and nothing when it was already held. With the setting off every key is a
   * slice of one and nothing is read.
   */
  async storyGroupings(
    keys: readonly string[],
    options: { fresh?: boolean; recent?: boolean; titles?: boolean } = {},
  ): Promise<StoryGroupingAnswer> {
    const all = (grouping: StoryGrouping, requests = 0): StoryGroupingAnswer => ({
      groupings: keys.map(() => grouping),
      requests,
    });
    if (!this.#platforms) return all({ kind: 'single' });
    let scan: Scan | 'busy';
    let requests: number;
    try {
      const held = this.#scanned;
      if (options.fresh !== false && options.recent === true && held && this.#isKept(held)) {
        scan = await held.reading;
        requests = 0;
      } else if (options.fresh !== false) {
        scan = await this.#freshScan();
        requests = scan === 'busy' ? 0 : (scan.requests ?? 0);
      } else {
        const held = this.#scanned;
        const kept = held !== null && (held.until === null || this.#now() < held.until);
        scan = await this.#scan();
        requests = kept ? 0 : (scan.requests ?? 0);
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      return all({ kind: 'unavailable', why: 'Jira could not be read' });
    }
    if (scan === 'busy') return all({ kind: 'busy' });
    if (scan.degraded) return all({ kind: 'unavailable', why: 'Jira took too long' }, requests);
    const read = scan;
    const plain = new Set(read.plain.map((issue) => issue.key));
    const cut: StoryGrouping = {
      kind: 'unavailable',
      why: 'not every story could be read',
      ...(options.titles === true ? { cut: true } : {}),
    };
    return {
      requests,
      groupings: keys.map((key): StoryGrouping => {
        const group = read.groupOf.get(key);
        if (!group) {
          if (plain.has(key)) return { kind: 'single' };
          // The oldest stories were not read: this may be one of them, and not one out of scope.
          return read.cut ? cut : { kind: 'unknown' };
        }
        // The oldest stories were not read: a group may lack some, and another story may lead it.
        if (read.cut) return cut;
        const slice = group.all[0].issue.key;
        // Only for whoever asks: the title the stories share, as titles are compared here.
        const title = options.titles === true ? { title: group.all[0].groupKey } : {};
        if (slice !== key) return { kind: 'member', slice, ...title };
        if (group.all.length === 1) return { kind: 'single', ...title };
        return {
          kind: 'group',
          slice,
          ...title,
          members: group.all.map((member) => ({ key: member.issue.key, platform: member.platform })),
        };
      }),
    };
  }

  /**
   * The stories of a slice shown from several, each with its platform, and the repos each
   * platform has: what says which story a task of an approved plan goes under. Null with the
   * setting off and for a story on its own. Asked by any of the slice's stories, it answers for
   * the slice. It rejects when the stories cannot be read: where a task goes is never guessed.
   */
  async storyPlatforms(sliceKey: string, options: { fresh?: boolean } = {}): Promise<StoryPlatforms | null> {
    const setting = this.#config.platformStories;
    const key = this.#ownKey(sliceKey);
    if (!setting || !key) return null;
    const ask = async (one: string): Promise<StoryGrouping | undefined> =>
      (await this.storyGroupings([one], { fresh: options.fresh === true, recent: true })).groupings[0];
    let grouping = await ask(key);
    if (grouping?.kind === 'member') grouping = await ask(grouping.slice);
    if (grouping?.kind === 'group') {
      return {
        stories: grouping.members.map((member) => ({ key: member.key, platform: member.platform })),
        repos: platformRepos(setting),
      };
    }
    if (grouping?.kind === 'single' || grouping?.kind === 'unknown') return null;
    throw new PortUnavailableError(
      'tracker',
      new Error('the stories of the slice could not be read, so where its tasks go is not known'),
    );
  }

  /**
   * A reading of the stories that begins after it is asked for. With none being made, one is
   * begun. With one being made, the asking waits for the single reading that follows it, which
   * every asking that arrives in the meantime shares.
   */
  #freshScan(): Promise<Scan | 'busy'> {
    if (!this.#fresh.running) return this.#beginFresh();
    if (!this.#fresh.next) {
      const after = this.#fresh.running.then(
        () => undefined,
        () => undefined,
      );
      this.#fresh.next = after.then(() => {
        this.#fresh.next = null;
        return this.#beginFresh();
      });
    }
    return this.#fresh.next;
  }

  #beginFresh(): Promise<Scan | 'busy'> {
    const now = this.#now();
    this.#freshAt = this.#freshAt.filter((at) => now - at < 60_000);
    // Past the bound nothing is read: the boards' own readings are never crowded out by moves.
    if (this.#freshAt.length >= freshReadingsPerMinute(this.#config.moves)) return Promise.resolve('busy');
    this.#freshAt.push(now);
    const running: Promise<Scan | 'busy'> = this.#readStories()
      .then((scan) => {
        // Only a reading that worked takes the place of what the boards share.
        if (!scan.degraded) {
          this.#scanned = { reading: Promise.resolve(scan), until: this.#now() + SCAN_KEPT_MS };
        }
        return scan;
      })
      .finally(() => {
        if (this.#fresh.running === running) this.#fresh.running = null;
      });
    this.#fresh.running = running;
    return running;
  }

  /**
   * The one reading of the stories that every answer about platform stories is made from: the list,
   * one slice, its tasks, the teams. Callers that ask while it is being read share it, and it is
   * kept for a few seconds after, so the parts of one page cannot be made from different readings
   * and a board costs one. A reading that failed is not kept.
   */
  #scan(): Promise<Scan> {
    const held = this.#scanned;
    if (held && (held.until === null || this.#now() < held.until)) return held.reading;
    const entry: { reading: Promise<Scan>; until: number | null } = {
      reading: this.#readStories(),
      until: null,
    };
    entry.reading = entry.reading.then(
      (scan) => {
        entry.until = this.#now() + SCAN_KEPT_MS;
        return scan;
      },
      (error: unknown) => {
        if (this.#scanned === entry) this.#scanned = null;
        throw error;
      },
    );
    this.#scanned = entry;
    return entry.reading;
  }

  /** Whether a reading that is held was finished, and so lately that a board would still be shown it. */
  #isKept(held: { until: number | null }): boolean {
    return held.until !== null && this.#now() < held.until;
  }

  /** The reading, or null when there is none to go by: Jira could not be read, or took too long. */
  async #scanOrNull(): Promise<Scan | null> {
    try {
      const scan = await this.#scan();
      return scan.degraded ? null : scan;
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      return null;
    }
  }

  /**
   * Every story the scope lets through that is not in an ignored status, released ones included,
   * each once, sorted into groups. One bounded search for the few fields that say what a story is
   * and where it stands; descriptions and links are left for the stories that end up shown. Highest
   * number first, so that when the limit cuts the read, the oldest stories are what is lost.
   */
  async #readStories(): Promise<Scan> {
    const { projectKey } = this.#config;
    const clauses = [`project = ${jqlString(projectKey)}`, sliceIssueTypeJql(this.#config)];
    const ignored = this.#config.ignoreStatuses.map(jqlString);
    if (ignored.length > 0) clauses.push(`status NOT IN (${ignored.join(', ')})`);
    // Asked for before the search and outside its handling: a board that cannot be read is not a refused query.
    const call = await this.#scopeCall();
    // Settled before the reading, whoever asked for it: a slice's rank is taken from these stories.
    const rankField = (await this.#rank.find()).field;
    // `created`: when each story was made, to notice a title used again for new work.
    const fields = ['summary', 'status', 'issuetype', 'parent', 'updated', 'created'];
    if (this.#config.owningTeamField) fields.push(this.#config.owningTeamField);
    if (rankField) fields.push(rankField);
    // Only when a label can say a stage: where a story stands is decided from this reading alone.
    if (this.#config.stageLabels || recognisedByLabel(this.#config)) fields.push('labels');
    const issues: Issue[] = [];
    const seen = new Set<string>();
    let looked = 0;
    const took = { requests: 0 };
    try {
      const scoped = await this.#searchScoped(
        call,
        clauses,
        'ORDER BY key DESC',
        fields,
        MAX_SCAN,
        (issue) => {
          looked += 1;
          if (seen.has(issue.key)) return true;
          seen.add(issue.key);
          // Checked again here, so that an answer looser than the question cannot bring in an ignored
          // ticket, one of another project or one that is no story.
          if (this.#isIgnored(issue) || this.#ownKey(issue.key) !== issue.key) return true;
          if (isSliceIssueType(this.#config, typeName(issue))) issues.push(issue);
          return true;
        },
        took,
      );
      // No sprint to go by: there is no story to read, and so no group.
      if (!scoped) return { ...this.#sortStories([], false), sprints: call.answer, requests: 0 };
    } catch (error) {
      // Too slow is not the same as down: the stories can still be shown, only not put together.
      if (error instanceof PortUnavailableError && error.cause instanceof TookTooLong) {
        return {
          degraded: true,
          cut: false,
          groups: [],
          plain: [],
          groupOf: new Map(),
          nearMisses: [],
          requests: took.requests,
        };
      }
      throw this.#blaming(error, call);
    }
    return {
      ...this.#sortStories(issues, looked >= MAX_SCAN),
      sprints: call.answer,
      requests: took.requests,
    };
  }

  /** The sprints in scope as one list call sees them: asked for once, and null without the setting. */
  async #scopeCall(): Promise<SprintCall> {
    return { answer: this.#sprints ? await this.#sprints.resolve() : null, retried: false };
  }

  /**
   * One search for stories with the scope's conditions added. False when the scope is by sprints
   * and there is none to go by: nothing was asked for.
   *
   * Jira refuses a query that names a sprint it no longer has, and a sprint deleted since the board
   * was read is named until the held answer runs out. So when a query that named sprints is refused
   * before any issue came back, the board is read again and the query sent once more, once in a
   * list call; the fresh answer then serves the rest of that call.
   */
  async #searchScoped(
    call: SprintCall,
    clauses: readonly string[],
    order: string,
    fields: string[],
    limit: number,
    visit: (issue: Issue) => boolean,
    /** Counts the search requests made, for a caller that has to say what a reading took. */
    took?: { requests: number },
  ): Promise<boolean> {
    const scoped = this.#scopeClauses(call);
    if (scoped === null) return false;
    let visited = 0;
    try {
      await this.#search(
        `${[...clauses, ...scoped].join(' AND ')} ${order}`,
        fields,
        limit,
        (issue) => {
          visited += 1;
          return visit(issue);
        },
        took,
      );
      return true;
    } catch (error) {
      const stale = call.answer;
      const refused =
        error instanceof PortUnavailableError &&
        error.cause instanceof JiraAnswer &&
        error.cause.status === 400 &&
        // A status Jira does not have is ours to answer for, and no fresh look at the board cures it.
        !STATUS_REFUSED.test(error.cause.message);
      if (!this.#sprints || !stale || stale.sprints.length === 0 || call.retried || visited > 0 || !refused)
        throw error;
      call.retried = true;
      call.answer = await this.#sprints.again(stale);
      return await this.#searchScoped(call, clauses, order, fields, limit, visit, took);
    }
  }

  /**
   * The conditions `tracker.scope` adds to a query that lists stories, or null when the scope is by
   * sprints and there is none to go by: nothing can then be in scope, and nothing is asked for.
   */
  #scopeClauses(call: SprintCall): string[] | null {
    const scope = this.#config.scope;
    const clauses: string[] = [];
    if (scope?.label !== undefined) clauses.push(`labels = ${jqlString(scope.label)}`);
    if (scope?.features !== undefined)
      clauses.push(`parent IN (${scope.features.map(jqlString).join(', ')})`);
    if (call.answer) {
      if (call.answer.clause === null) return null;
      clauses.push(call.answer.clause);
    }
    // The operator's own condition goes last and inside parentheses, so an OR in it cannot widen
    // the conditions before it. The config has already refused anything that could close them early.
    if (scope?.jql !== undefined) clauses.push(`(${scope.jql})`);
    return clauses;
  }

  /** A failed listing of stories, saying where to look when Jira refused the query. */
  #blaming(error: unknown, call: SprintCall): unknown {
    const scope = this.#config.scope;
    // The parts of the query the adapter did not write.
    const clauses = [
      ...(scope?.jql !== undefined ? ['tracker.scope.jql'] : []),
      ...(scope?.sprints?.orJql !== undefined ? ['tracker.scope.sprints.orJql'] : []),
    ];
    // The sprints it named are Jira's too: one deleted since the board was read is refused.
    const sprints = (call.answer?.sprints.length ?? 0) > 0;
    if (clauses.length === 0 && !sprints) return blamingStatus(error);
    return blamingScope(error, clauses.join(' or '), sprints);
  }

  /**
   * Sorts stories into the groups their titles put them in, and the stories that are in none. A
   * story in a status that is not mapped is still one of its group: which story leads, and whether
   * the group is done, must not change because a status is missing from the config.
   */
  #sortStories(issues: readonly Issue[], cut: boolean): Scan {
    const byTitle = new Map<string, Member[]>();
    const scan: Scan = { degraded: false, cut, groups: [], plain: [], groupOf: new Map(), nearMisses: [] };
    for (const issue of issues) {
      const found = platformTitle(text(issue.fields.summary), this.#platforms ?? []);
      if (!found) {
        scan.plain.push(issue);
        continue;
      }
      const member: Member = { ...found, issue, stage: this.#sliceStage(issue) ?? null };
      const held = byTitle.get(found.groupKey);
      if (held) held.push(member);
      else byTitle.set(found.groupKey, [member]);
    }
    // Groups whose titles are the same but for punctuation, spacing or the form of a character.
    const alike = new Map<string, Group[]>();
    for (const members of byTitle.values()) {
      const group = this.#toGroup(members);
      scan.groups.push(group);
      for (const member of group.all) scan.groupOf.set(member.issue.key, group);
      const loose = nearMissKey(group.all[0].rest);
      if (loose === '') continue;
      const held = alike.get(loose);
      if (held) held.push(group);
      else alike.set(loose, [group]);
    }
    const leadKey = (group: Group): string => group.all[0].issue.key;
    for (const groups of alike.values()) {
      if (groups.length < 2) continue;
      groups.sort((a, b) => compareKeys(leadKey(a), leadKey(b)));
      // Each with the first, so that the pairs of one title grow with its groups and not their square.
      for (const other of groups.slice(1)) scan.nearMisses.push([groups[0] as Group, other]);
    }
    scan.nearMisses.sort(
      (a, b) => compareKeys(leadKey(a[0]), leadKey(b[0])) || compareKeys(leadKey(a[1]), leadKey(b[1])),
    );
    return scan;
  }

  /**
   * One group, lead first, and what about it people should see: stories that do not agree on their
   * feature or team, two stories for one platform, a story hidden by its status, and more stories
   * than a slice is shown from. Problems name tickets by key; the pieces of ticket text in them (a
   * team's name, a status) are cut short.
   */
  #toGroup(found: Member[]): Group {
    const all = [...found].sort((a, b) => compareKeys(a.issue.key, b.issue.key)) as [Member, ...Member[]];
    const members = all.slice(0, MAX_GROUPED_FROM);
    const lead = all[0].issue.key;
    const keys = members.map((m) => m.issue.key);
    const problem = (message: string): TrackerProblem => ({ code: 'platform_stories', message });
    const problems: TrackerProblem[] = [];
    // Where the slice stands and whether it is done are decided over every story read, shown or not.
    let stage: Stage | null = null;
    const hidden: Member[] = [];
    for (const member of all) {
      if (member.stage === null) hidden.push(member);
      else if (stage === null || stageIndex(member.stage) < stageIndex(stage)) stage = member.stage;
    }
    // Every story that can be placed is released, and one cannot be placed. Whether the work is done
    // is then not known, and "released" would say it is: it is shown one stage short, with the reason.
    if (stage !== null && isReleased(stage) && hidden.length > 0) stage = 'proved';
    if (all.length > members.length) {
      const extra = all.length - members.length;
      problems.push(
        problem(
          `${extra} more ${extra === 1 ? 'story has' : 'stories have'} the same title as ${lead} and ${extra === 1 ? 'is' : 'are'} not shown: a slice is shown from at most ${MAX_GROUPED_FROM} stories.`,
        ),
      );
    }
    const byStatus = new Map<string, string[]>();
    for (const member of hidden) {
      const status = statusName(member.issue);
      const held = byStatus.get(status);
      if (held) held.push(member.issue.key);
      else byStatus.set(status, [member.issue.key]);
    }
    // Only where there is a slice to say it about: a group with no mapped story is hidden whole.
    for (const [status, same] of stage === null ? [] : byStatus) {
      const one = same.length === 1;
      const named = status
        ? `Jira status "${oneLine(status, MAX_STATUS_NAME)}" is not mapped to a stage`
        : 'Jira status is missing';
      problems.push(
        problem(
          `${listed(same)} ${one ? 'is one of' : 'are among'} the stories of the slice shown as ${lead}, but ${one ? 'its' : 'their'} ${named}: ${one ? 'it is not shown as a task' : 'they are not shown as tasks'}, and the slice is not treated as released while ${one ? 'it is' : 'they are'} hidden.`,
        ),
      );
    }
    const features = members.map((m) => this.#featureKey(m.issue));
    if (new Set(features).size > 1) {
      const named = [...new Set(features)].map((key) => key ?? 'no feature');
      const shown = sharedFeature(features);
      problems.push(
        problem(
          `${listed(keys)} are one slice here but sit under different features (${listed(named)}). It is shown under ${shown ?? 'no feature'}.`,
        ),
      );
    }
    const teams = members.map((m) => this.#team(m.issue));
    if (new Set(teams).size > 1) {
      const name = (team: string | null) => (team === null ? 'no team' : oneLine(team, MAX_TEAM_NAME));
      problems.push(
        problem(
          `${listed(keys)} are one slice here but have different owning teams (${listed([...new Set(teams)].map(name))}). It is shown as owned by ${name(teams[0] ?? null)}, and listed for each of them.`,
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
    return { all, members, stage, hidden, problems };
  }

  /**
   * The slice a group is shown as, or null when none of its stories has a stage. What it is for
   * (title, intent, examples) is the lead's; where it stands is the least advanced of its stories,
   * since the work is not done until every platform is.
   */
  #groupSlice(group: Group, details: ReadonlyMap<string, Issue>, rank: RankReading): Slice | null {
    const { members } = group;
    const lead = group.all[0];
    if (group.stage === null) return null;
    const base = this.#toSlice(detailed(lead.issue, details), rank, group.stage);
    if (!base) return null;
    const blockers: Blocker[] = [];
    const seen = new Set<string>();
    for (const member of members) {
      for (const blocker of this.#blockers(detailed(member.issue, details))) {
        const id = `${blocker.key ?? ''}\u0001${blocker.title}`;
        if (seen.has(id) || blockers.length === MAX_BLOCKERS) continue;
        seen.add(id);
        blockers.push(blocker);
      }
    }
    const updated = group.all.reduce((latest, member) => Math.max(latest, updatedMs(member.issue)), 0);
    return {
      ...base,
      title: lead.rest,
      featureKey: sharedFeature(members.map((m) => this.#featureKey(m.issue))),
      updatedAt: updated === 0 ? null : new Date(updated).toISOString(),
      blockers,
      // The work is as urgent as the most urgent of its stories still to go out, over every story read.
      rank: rank.best(
        group.all.map((m) => ({ fields: m.issue.fields, released: m.stage !== null && isReleased(m.stage) })),
      ),
      grouped: { from: members.map((m) => m.issue.key) },
    };
  }

  /** A platform's story as a task of its slice. Its own repo label wins over the platform's repo. */
  #memberTask(member: Member, stage: Stage, sliceKey: string, details: ReadonlyMap<string, Issue>): Task {
    const issue = detailed(member.issue, details);
    return {
      key: issue.key,
      sliceKey,
      title: text(issue.fields.summary),
      stage,
      repo: this.#repo(issue) ?? this.#platformRepos.get(member.platform) ?? null,
      blockers: this.#blockers(issue),
      url: this.#browseUrl(issue.key),
      platform: member.platform,
      ...riskOf(issue),
    };
  }

  /**
   * What the reading of the stories left out, for the stories that are shown: links, labels, the
   * flag and, when asked, the description. By key, a bounded number at a time, and within one
   * search's worth of time in all. A key Jira no longer answers for is simply absent. If this
   * fails, the reading the keys came from is not kept either: it may be why.
   */
  async #details(keys: readonly string[], description: boolean): Promise<Map<string, Issue>> {
    const found = new Map<string, Issue>();
    if (keys.length === 0) return found;
    const fields = ['issuelinks', 'labels'];
    if (description) fields.push('description');
    if (this.#config.flaggedField) fields.push(this.#config.flaggedField);
    const deadline = this.#now() + this.#config.timeoutMs * SEARCH_BUDGET;
    try {
      for (let i = 0; i < keys.length; i += KEYS_PER_QUERY) {
        if (i > 0 && this.#now() > deadline) {
          throw new PortUnavailableError('tracker', new TookTooLong('Jira took too long to list the issues'));
        }
        const batch = keys.slice(i, i + KEYS_PER_QUERY);
        const wanted = new Set(batch);
        const jql = `project = ${jqlString(this.#config.projectKey)} AND key IN (${batch.map(jqlString).join(', ')}) ORDER BY key ASC`;
        await this.#search(jql, fields, batch.length, (issue) => {
          if (wanted.has(issue.key)) found.set(issue.key, issue);
          return true;
        });
      }
    } catch (error) {
      this.#scanned = null;
      throw error;
    }
    return found;
  }

  /**
   * Works out, for the slices asked for, whose sub-tasks to read and where they go, and adds each
   * platform story as a task. The groups are those of the same reading the list of slices is made
   * from, so the tasks of a slice are the same wherever they are asked for, and it is said here too
   * when that reading was cut short. When the reading cannot be had, every key is left as it is
   * with the setting off, with a problem that says so: the read never fails for that.
   */
  async #routeGrouped(
    asked: readonly string[],
    routes: Map<string, Route>,
    tasks: Task[],
    hidden: Counter,
    hiddenIn: Map<string, Set<string>>,
    problems: TrackerProblem[],
  ): Promise<void> {
    let scan: Scan;
    try {
      scan = await this.#scan();
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      problems.push(UNREAD);
      return;
    }
    if (scan.degraded) {
      problems.push(TOO_SLOW);
      return;
    }
    const shown = new Set<Group>();
    const counted = new Set<Group>();
    for (const key of asked) {
      const group = scan.groupOf.get(key);
      if (!group) continue;
      if (!counted.has(group))
        for (const member of group.hidden) {
          const status = statusName(member.issue);
          hidden.add(status);
          // Whose task it would have been: the slice the group is shown as.
          const lead = group.all[0];
          if (lead) hiddenIn.set(status, (hiddenIn.get(status) ?? new Set()).add(lead.issue.key));
        }
      counted.add(group);
      // With no story in a mapped status there is no slice: the key is asked about as it always was.
      if (group.stage === null) continue;
      // Its sub-tasks are read under the group's stories, and shown under the lead.
      routes.delete(key);
      shown.add(group);
    }
    const members = [...shown].flatMap((group) => group.members.filter((member) => member.stage !== null));
    const details = await this.#details(
      members.map((member) => member.issue.key),
      false,
    );
    for (const group of shown) {
      const sliceKey = group.all[0].issue.key;
      for (const member of group.members) {
        // One hidden by its status is no task, and neither are its sub-tasks.
        if (member.stage === null) continue;
        routes.set(member.issue.key, {
          sliceKey,
          repo: this.#platformRepos.get(member.platform) ?? null,
          of: { platform: member.platform, under: member.issue.key },
        });
        tasks.push(this.#memberTask(member, member.stage, sliceKey, details));
      }
      problems.push(...group.problems);
    }
    problems.push(...nearMissProblems(scan, shown));
    if (scan.cut) problems.push(SCAN_CUT);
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
    const stories = await this.#noteStories(key);
    if (stories) return this.#answer(await this.#heldNotes(stories), wanted, stories.incomplete);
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

  /**
   * Our own note with this marker on a feature's ticket: one listing of that ticket's comments.
   * Only for an issue of the feature type; a comment by anybody else is never read as ours.
   */
  async getFeatureNote(featureKey: string, marker: string): Promise<TrackerNote | null> {
    const wanted = NoteMarkerSchema.parse(marker);
    const key = this.#ownKey(featureKey);
    if (!key) return null;
    const issue = await this.#issue(key, ['issuetype']);
    if (!issue || !isFeatureIssueType(this.#config, typeName(issue))) return null;
    const account = await this.#account();
    const found = await findOwnNote(
      (path) => this.#request('GET', path, undefined, true),
      key,
      wanted,
      account,
    );
    return found === null || found === 'gone' ? null : readNote(found.body, wanted);
  }

  /** Several notes on a feature's own ticket in one listing of its comments: see `Tracker.getFeatureNotes`. */
  async getFeatureNotes(
    featureKey: string,
    markers: readonly string[],
  ): Promise<Record<string, TrackerNote | null>> {
    const wanted = markers.map((marker) => NoteMarkerSchema.parse(marker));
    const none = Object.fromEntries(wanted.map((marker) => [marker, null]));
    const key = this.#ownKey(featureKey);
    if (!key || wanted.length === 0) return none;
    const issue = await this.#issue(key, ['issuetype']);
    if (!issue || !isFeatureIssueType(this.#config, typeName(issue))) return none;
    const account = await this.#account();
    const found = await findOwnNotes(
      (path) => this.#request('GET', path, undefined, true),
      key,
      wanted,
      account,
    );
    if (found === 'gone') return none;
    return Object.fromEntries(
      wanted.map((marker) => {
        const note = found.get(marker);
        return [marker, note ? readNote(note.body, marker) : null];
      }),
    );
  }

  /** The gate notes people wrote themselves, by ticket, as last listed: kept as briefly as the notes are. */
  readonly #personGateHeld = new Map<string, { at: number; texts: Promise<PersonGateNote[]> }>();

  /**
   * The gate notes people wrote themselves on the slice's own ticket. Where a slice's notes are
   * kept on its stories, the one listing of each story's comments that everything on the slice's
   * page shares serves this too; otherwise it is one listing of the ticket's comments.
   */
  async personGateNotes(sliceKey: string): Promise<PersonGateNote[]> {
    const key = this.#ownKey(sliceKey);
    if (!key) return [];
    const stories = await this.#noteStories(key);
    if (stories) await this.#heldNotes(stories);
    const held = this.#personGateHeld.get(key);
    if (held && this.#now() - held.at < JiraTracker.#NOTES_KEPT_MS) return held.texts;
    const texts = findMarkedTexts(
      (path) => this.#request('GET', path, undefined, true),
      key,
      PERSON_GATE_MARKER,
    );
    this.#personGateHeld.set(key, { at: this.#now(), texts });
    texts.catch(() => {
      if (this.#personGateHeld.get(key)?.texts === texts) this.#personGateHeld.delete(key);
    });
    while (this.#personGateHeld.size > 200) {
      const oldest = this.#personGateHeld.keys().next().value;
      if (oldest === undefined) break;
      this.#personGateHeld.delete(oldest);
    }
    return texts;
  }

  async getNotes(sliceKey: string, markers: readonly string[]): Promise<Record<string, TrackerNote | null>> {
    const wanted = markers.map((marker) => NoteMarkerSchema.parse(marker));
    const none = Object.fromEntries(wanted.map((marker) => [marker, null]));
    const key = this.#ownKey(sliceKey);
    if (!key || wanted.length === 0) return none;
    const stories = await this.#noteStories(key);
    if (stories) {
      const gathered = await this.#heldNotes(stories);
      return Object.fromEntries(
        wanted.map((marker) => [marker, this.#answer(gathered, marker, stories.incomplete)]),
      );
    }
    const account = await this.#account();
    const found = await findOwnNotes(
      (path) => this.#request('GET', path, undefined, true),
      key,
      wanted,
      account,
    );
    if (found === 'gone') return none;
    return Object.fromEntries(
      wanted.map((marker) => {
        const note = found.get(marker);
        return [marker, note ? readNote(note.body, marker) : null];
      }),
    );
  }

  /**
   * The slice a key's notes are read for: its title key, and its stories, the one it is shown
   * under first. Null with the setting off, and for a key that is no story at all: those are
   * read exactly as they always were. Taken from the reading every answer about platform stories
   * is made from, so the notes and the page cannot disagree about which stories a slice is; a
   * story that reading does not hold (out of scope) is read for its own title and is the one
   * story it always was. When the reading cannot be had it rejects: which tickets hold the
   * slice's notes is then not known, and a note is never answered for from a guess.
   */
  async #noteStories(key: string): Promise<{ title: string; current: string[]; incomplete: boolean } | null> {
    if (!this.#platforms) return null;
    const platforms = this.#platforms;
    const scan = await this.#scan();
    if (scan.degraded) {
      throw new PortUnavailableError(
        'tracker',
        new Error(
          'Jira took too long to list the stories, so which of them hold the notes of a slice is not known',
        ),
      );
    }
    const group = scan.groupOf.get(key);
    if (group) {
      // The stories the slice is shown from, and no more: past those a slice's stories are not tasks either.
      return {
        title: titleKeyOf(text(group.all[0].issue.fields.summary), platforms, key),
        current: group.members.map((member) => member.issue.key),
        incomplete: scan.cut,
      };
    }
    const plain = scan.plain.find((issue) => issue.key === key);
    const summary = plain
      ? text(plain.fields.summary)
      : text((await this.#issue(key, ['summary', 'issuetype']))?.fields.summary);
    if (summary === '') return null;
    return { title: titleKeyOf(summary, platforms, key), current: [key], incomplete: false };
  }

  /** What one kind of note is answered as, saying when the stories read may not be all of them. */
  #answer(gathered: SliceNotes, marker: string, incomplete: boolean): TrackerNote | null {
    const answer = answerFor(gathered, marker);
    if (!answer?.stories) return null;
    return { ...answer, stories: { ...answer.stories, ...(incomplete ? { incomplete: true } : {}) } };
  }

  /** How long a reading of a slice's notes serves the other readers of the same page. */
  static readonly #NOTES_KEPT_MS = 2_000;
  /** Readings of slices' notes, by the key each slice is shown under: being made, or made a moment ago. */
  readonly #notesHeld = new Map<string, { at: number; reading: Promise<SliceNotes> }>();

  /**
   * The notes of a slice, from a reading made within the last two seconds when there is one: a
   * slice's page asks for its plan, its proof, its specification, its gate log and more, each in
   * a request of its own, and they share one listing of each story's comments. Dropped by
   * `forgetNotes`, which every write calls, so a note is read back as the ticket holds it.
   */
  #heldNotes(stories: { title: string; current: string[] }): Promise<SliceNotes> {
    const name = `${stories.title}\u0001${stories.current.join(' ')}`;
    const held = this.#notesHeld.get(name);
    if (held && this.#now() - held.at < JiraTracker.#NOTES_KEPT_MS) return held.reading;
    const reading = this.#gather(stories.title, stories.current);
    this.#notesHeld.delete(name);
    this.#notesHeld.set(name, { at: this.#now(), reading });
    reading.catch(() => {
      if (this.#notesHeld.get(name)?.reading === reading) this.#notesHeld.delete(name);
    });
    while (this.#notesHeld.size > 200) {
      const oldest = this.#notesHeld.keys().next().value;
      if (oldest === undefined) break;
      this.#notesHeld.delete(oldest);
    }
    return reading;
  }

  /** One listing of comments for each story of the slice, and for each story its notes name that has left. */
  async #gather(title: string, current: readonly string[]): Promise<SliceNotes> {
    const account = await this.#account();
    return gatherSliceNotes(title, current, (story) => {
      // A story named by a note is only ever one of this project's: anything else holds nothing.
      const own = this.#ownKey(story);
      if (!own) return Promise.resolve('gone' as const);
      // The same pass finds the gate notes people wrote themselves on that story.
      const into: PersonGateNote[] = [];
      const listed = ownNotesOn((path) => this.#request('GET', path, undefined, true), own, account, {
        marker: PERSON_GATE_MARKER,
        into,
      });
      const texts = listed.then(() => into);
      this.#personGateHeld.set(own, { at: this.#now(), texts });
      texts.catch(() => {
        if (this.#personGateHeld.get(own)?.texts === texts) this.#personGateHeld.delete(own);
      });
      return listed;
    });
  }

  /**
   * Every note found for the slice this key is a story of, read now and not from a moment ago:
   * what the writer goes by to know which note it may replace. For a key that is no platform's
   * story, the notes on that one story.
   */
  async sliceNotes(key: string): Promise<SliceNotes> {
    const own = this.#ownKey(key);
    const stories = own ? await this.#noteStories(own) : null;
    if (!own || !stories)
      return { title: '', current: [key], extra: [], over: false, gone: [], unreadable: [], notes: [] };
    const gathered = await this.#gather(stories.title, stories.current);
    const scan = await this.#scan();
    return { ...gathered, carrying: (title) => this.#carrying(scan, title, gathered.current) };
  }

  /** The stories in scope, apart from `own`, that carry this title key by the reading given. */
  #carrying(scan: Scan, title: string, own: readonly string[]): string[] {
    const platforms = this.#platforms;
    const carrying = title.startsWith('=')
      ? scan.plain.filter((issue) => `=${issue.key}` === title).map((issue) => issue.key)
      : scan.groups
          .filter(
            (group) =>
              platforms && titleKeyOf(text(group.all[0].issue.fields.summary), platforms, '') === title,
          )
          .flatMap((group) => group.all.map((member) => member.issue.key));
    return carrying.filter((story) => !own.includes(story)).slice(0, 20);
  }

  async slicesOf(tickets: ReadonlyArray<{ key: string; title: string }>): Promise<Array<string | null>> {
    if (!this.#platforms) return tickets.map((ticket) => ticket.key);
    const platforms = this.#platforms;
    const scan = await this.#scan();
    if (scan.degraded) {
      throw new PortUnavailableError(
        'tracker',
        new Error('Jira took too long to list the stories, so which of them are one slice is not known'),
      );
    }
    const answers: Array<string | null> = [];
    let followed = 0;
    for (const ticket of tickets) {
      const key = this.#ownKey(ticket.key) ?? ticket.key;
      const group = scan.groupOf.get(key);
      if (group) {
        answers.push(group.all[0].issue.key);
        continue;
      }
      // Not among the stories read. One whose title names no platform is the one story it always was.
      if (!platformTitle(ticket.title, platforms)) {
        answers.push(key);
        continue;
      }
      // A platform's story out of view: a note or a pointer on it says which slice it is a story
      // of, when that slice has been written to. It belongs to that slice only if a slice of that
      // title is in view and its own notes name this story back.
      let slice: string | null = null;
      if (followed < MAX_STORIES_FOLLOWED) {
        followed += 1;
        const account = await this.#account();
        const own = await ownNotesOn((path) => this.#request('GET', path, undefined, true), key, account);
        const titles =
          own === 'gone' ? [] : own.flatMap((note) => (note.recorded ? [note.recorded.title] : []));
        const there = scan.groups.find((one) => titles.includes(one.all[0].groupKey));
        if (there) {
          const lead = there.all[0].issue.key;
          const stories = await this.#noteStories(lead);
          const gathered = stories ? await this.#heldNotes(stories) : null;
          if (gathered?.extra.includes(key)) slice = lead;
        }
      }
      answers.push(slice);
    }
    return answers;
  }

  async titlesOf(sliceKeys: readonly string[]): Promise<Array<string | null>> {
    const platforms = this.#platforms;
    if (!platforms) return sliceKeys.map(() => null);
    const scan = await this.#scan();
    return sliceKeys.map((given) => {
      const group = scan.groupOf.get(this.#ownKey(given) ?? given);
      return group ? titleKeyOf(text(group.all[0].issue.fields.summary), platforms, given) : null;
    });
  }

  /** Whether notes are kept by a slice's title here: only where stories are shown as one slice. */
  get notesByTitle(): boolean {
    return Boolean(this.#platforms);
  }

  async notesApart(sliceKey: string): Promise<NotesApart | null> {
    const key = this.#ownKey(sliceKey);
    if (!key) return null;
    const stories = await this.#noteStories(key);
    if (!stories) return null;
    const apart = notesApart(await this.#heldNotes(stories), stories.incomplete);
    // Which of the other titles some story in scope still carries: read from the stories as
    // they were just read, with nothing more asked of Jira.
    const scan = await this.#scan();
    const alive: NotesApart['alive'] = [];
    for (const title of new Set(
      apart.notCounted.flatMap((note) => (note.title === null ? [] : [note.title])),
    )) {
      const others = this.#carrying(scan, title, apart.members);
      if (others.length > 0) alive.push({ title, stories: others });
    }
    return { ...apart, alive, reused: this.#reused(scan, key, await this.#heldNotes(stories)) };
  }

  /**
   * Stories of the slice whose records look like an earlier piece of work under the same title.
   * Two signs, both from what was read already: a story that is released while another has not
   * been started; and notes for the slice on a story that are older than the creation of the
   * slice's newest story by more than `reusedTitleDays`. It only says: nothing is split.
   */
  #reused(scan: Scan, key: string, gathered: SliceNotes): NotesApart['reused'] {
    const group = scan.groupOf.get(key);
    if (!group) return [];
    const day = (at: number): string => new Date(at).toISOString().slice(0, 10);
    const time = (said: unknown): number => {
      const at = typeof said === 'string' ? Date.parse(said) : Number.NaN;
      return Number.isFinite(at) ? at : 0;
    };
    const found = new Map<string, NotesApart['reused'][number]>();
    const waiting = group.all.some(
      (member) => member.stage !== null && stageIndex(member.stage) < stageIndex('in-build'),
    );
    for (const member of group.all) {
      if (!waiting || member.stage === null || !isReleased(member.stage)) continue;
      const finished = time(member.issue.fields.updated);
      found.set(member.issue.key, {
        story: member.issue.key,
        finished: finished > 0 ? day(finished) : null,
        notes: null,
        days: null,
      });
    }
    const days = this.#config.platformStories?.reusedTitleDays ?? 60;
    const newest = Math.max(0, ...group.all.map((member) => time(member.issue.fields.created)));
    if (newest > 0) {
      const latest = new Map<string, number>();
      for (const note of gathered.notes) {
        if (!note.counted || note.marker === POINTER_MARKER || note.at <= 0) continue;
        latest.set(note.on, Math.max(latest.get(note.on) ?? 0, note.at));
      }
      for (const [story, at] of latest) {
        if (found.has(story) || newest - at <= days * 86_400_000) continue;
        // The newest story itself made no such notes: they were there before it was.
        found.set(story, { story, finished: null, notes: day(at), days });
      }
    }
    return [...found.values()].slice(0, 5);
  }

  /** Drops what is held of slices' notes: something was written, and it must be read back as it now is. */
  forgetNotes(): void {
    this.#notesHeld.clear();
    this.#personGateHeld.clear();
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

  #sliceFields(rankField: string | null): string[] {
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
    if (rankField) fields.push(rankField);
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

  /**
   * Whether an issue is left out of the slices and the defects: in an ignored status, or
   * recognised as an incident or a toil item, which is then that and nothing else. Every listing
   * and every reading by key asks here, so it is decided in one place.
   */
  #isIgnored(issue: Issue): boolean {
    return (
      this.#ignored.has(statusName(issue).toLowerCase()) ||
      recognisedAs(this.#config, typeName(issue), issue.fields.labels) !== null
    );
  }

  /**
   * The stage a status stands for. A blocked status is not a place in the flow, and Jira does not
   * say where the issue was when it was blocked, so it gets the one stage the config names.
   */
  #stage(issue: Issue): Stage | undefined {
    const status = statusName(issue).toLowerCase();
    return this.#stages.get(status) ?? (this.#blocked.has(status) ? this.#config.blockedStage : undefined);
  }

  /**
   * The stage of a story: what its status stands for, refined by a label where `tracker.stageLabels`
   * names one. For stories only: a task's stage is its status and nothing else.
   */
  #sliceStage(issue: Issue): Stage | undefined {
    const stage = this.#stage(issue);
    return stage && refineSliceStage(stage, issue.fields.labels, this.#config.stageLabels);
  }

  /** Whether a story is out to users: released, or closed. */
  #isReleased(issue: Issue): boolean {
    const stage = this.#sliceStage(issue);
    return stage !== undefined && isReleased(stage);
  }

  #toSlice(
    issue: Issue,
    rank: RankReading,
    stage: Stage | undefined = this.#sliceStage(issue),
  ): Slice | null {
    if (!stage) return null;
    const kind = workKindOf(this.#config, typeName(issue), issue.fields.labels);
    const improvement = isImprovement(this.#config, typeName(issue), issue.fields.labels);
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
      rank: rank.of(issue.fields),
      grouped: null,
      // A spike or enabling work, where the config says how one is recognised; a slice says nothing.
      ...(kind ? { kind } : {}),
      // Improvement work is still a slice: it says so beside its kind, never in place of it.
      ...(improvement ? { improvement: true as const } : {}),
    };
  }

  /** A story's feature: its parent, when the parent is of the feature issue type. */
  #featureKey(issue: Issue): string | null {
    const parent = issue.fields.parent as
      | { key?: unknown; fields?: { issuetype?: { name?: unknown } } }
      | undefined;
    const parentIsFeature = isFeatureIssueType(this.#config, text(parent?.fields?.issuetype?.name));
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

  /** One request, for the item's type and parent only: see `Tracker.isSlice`. */
  async isSlice(key: string): Promise<boolean> {
    // The labels are asked for only where a label can make an item an incident or a toil item,
    // which is then that and no slice: the same decision every list goes by (`recognisedAs`).
    const fields = ['issuetype', 'parent', ...(recognisedByLabel(this.#config) ? ['labels'] : [])];
    const issue = await this.#issue(key, fields);
    return (
      issue !== null &&
      isSliceIssueType(this.#config, typeName(issue)) &&
      recognisedAs(this.#config, typeName(issue), issue.fields.labels) === null
    );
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
    took?: { requests: number },
  ): Promise<void> {
    const deadline = this.#now() + this.#config.timeoutMs * SEARCH_BUDGET;
    let looked = 0;
    let nextPageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      if (took) took.requests += 1;
      const body = await this.#request('POST', '/rest/api/3/search/jql', {
        jql,
        fields,
        maxResults: Math.min(PAGE_SIZE, limit - looked),
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      // Issues that come with no "fields" at all, though fields were asked for, are a different Jira
      // (or an API that changed), not issues with nothing in them: say so, rather than show blanks.
      const listed = (body as { issues?: unknown } | null)?.issues;
      if (
        fields.length > 0 &&
        Array.isArray(listed) &&
        listed.length > 0 &&
        listed.every((one) => typeof one === 'object' && one !== null && !('fields' in one))
      ) {
        throw new PortUnavailableError(
          'tracker',
          new Error(
            shapeCause('Jira', [{ path: ['issues', 0, 'fields'], code: 'invalid_type', expected: 'object' }]),
          ),
        );
      }
      const result = parse(SearchPageSchema, body);
      for (const issue of result.issues) {
        looked += 1;
        if (!visit(issue) || looked >= limit) return;
      }
      if (result.isLast === true || !result.nextPageToken) return;
      if (this.#now() > deadline) {
        throw new PortUnavailableError('tracker', new TookTooLong('Jira took too long to list the issues'));
      }
      nextPageToken = result.nextPageToken;
    }
    throw new PortUnavailableError('tracker', new Error('Jira kept returning more pages than could be real'));
  }

  #withoutCredential(said: string): string {
    return this.#credentialTexts.reduce((text, secret) => text.split(secret).join('[removed]'), said);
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
        new JiraAnswer(response.status, this.#withoutCredential(`${failureWords(response)}${why}`)),
      );
    }
    return await readJson(response);
  }
}

/** The window a query asks released work for, in whole days Jira can be asked for, or null when it asks for none. */
function releasedDays(query: SliceQuery): number | null {
  const days = releasedWindowDays(query.released);
  return days === null ? null : Math.min(days, MAX_RELEASED_DAYS);
}

/** The most recently updated of them, up to the cap on released slices; the lowest keys among equals. */
function mostRecent<T>(items: readonly T[], updated: (item: T) => number, key: (item: T) => string): T[] {
  if (items.length <= MAX_RELEASED) return [...items];
  return [...items]
    .sort((a, b) => updated(b) - updated(a) || compareKeys(key(a), key(b)))
    .slice(0, MAX_RELEASED);
}

const inDays = (days: number): string => (days === 1 ? 'day' : `${days} days`);

function tooManyReleased(days: number): TrackerProblem {
  return {
    code: 'too_many_released',
    message: `Only the ${MAX_RELEASED} most recently updated released slices are shown: Jira has more that were updated in the last ${inDays(days)}.`,
  };
}

/**
 * Released work was asked for and could not be read, though the work in flight was. It names the
 * query that failed and gives the adapter's own short cause, so nobody goes looking in a setting
 * that the list of work in flight has just shown to be sound.
 */
function releasedUnavailable(error: PortUnavailableError): TrackerProblem {
  const cause = error.cause;
  const said = cause instanceof Error ? cause.message.replace(/\s+/g, ' ').trim() : '';
  const what =
    cause instanceof JiraAnswer && cause.status === 400
      ? 'Jira refused the query for released slices'
      : 'the query for released slices failed';
  return {
    code: 'released_unavailable',
    message: `Recently released slices are not shown: ${what}${said ? ` (${said})` : ''}. Work in flight was read and is shown.`,
  };
}

/** A search was given up because it ran past its time, not because Jira refused or could not be reached. */
class TookTooLong extends Error {}

const TOO_SLOW: TrackerProblem = {
  code: 'platform_stories',
  message:
    'Jira took too long to list the stories, so stories for the same piece of work are shown separately for now, not as one slice. Narrow what is read with tracker.scope.jql.',
};
const UNREAD: TrackerProblem = {
  code: 'platform_stories',
  message:
    'The stories could not be listed to see which are one slice, so each story is shown on its own for now.',
};
/** Tasks hidden by their status, and the slices they were hidden from, so a caller can doubt those and no others. */
function unmappedTasks(
  hidden: Counter,
  hiddenIn: ReadonlyMap<string, ReadonlySet<string>>,
): TrackerProblem[] {
  return [...hidden].map(([status, count]) => {
    const sliceKeys = [...(hiddenIn.get(status) ?? [])].sort(compareKeys);
    // Too many to name is left unnamed, which a reader must take to mean "any of them".
    return {
      ...unmapped(count, 'task', status),
      ...(sliceKeys.length <= MAX_PROBLEM_SLICE_KEYS ? { sliceKeys } : {}),
    };
  });
}

const SCAN_CUT: TrackerProblem = {
  code: 'too_many_slices',
  message: `Only the ${MAX_SCAN} stories with the highest issue numbers were read, released ones among them, so older slices are missing and a slice may lack its oldest stories. Narrow what is read with tracker.scope.jql.`,
};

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

/** How a cut ends: how many are not listed, how many of those are urgent, and that all are counted. */
function notListed(cut: number, urgentCut: number): string {
  if (cut === 1) return `The 1 not listed${urgentCut > 0 ? ', which is urgent,' : ''} is still counted.`;
  return `The ${cut} not listed${urgentCut > 0 ? `, ${urgentCut} of them urgent,` : ''} are still counted.`;
}

/**
 * What the Team board's list left out, in the numbers of this cut, and what it kept first. It names
 * its board: the Release board has room of its own, and a cut here is none of its business.
 */
function teamCutMessage(cut: {
  all: number;
  listed: number;
  urgentCut: number;
  readyFirst: boolean;
}): string {
  const order = cut.readyFirst
    ? 'those at Proved, which the Release board lists too, then the urgent ones, then the most recently updated'
    : 'the urgent ones first, then the most recently updated';
  return `Only ${cut.listed} of the ${cut.all} defects on the Team board are listed: ${order}. ${notListed(cut.all - cut.listed, cut.urgentCut)}`;
}

/** What the Release board's list left out at one of its two stages. It names its board, as the Team board's does. */
function releaseCutMessage(
  stage: 'at Proved' | 'at Deployed',
  all: number,
  listed: number,
  urgentCut: number,
): string {
  return `Only ${listed} of the ${all} defects ${stage} are listed on the Release board, the urgent ones first and then the most recently updated. ${notListed(all - listed, urgentCut)}`;
}

/**
 * The same failure, saying where to look when Jira refused the query that lists defects (a 400):
 * apart from the status names, the issue type is the one part of it the config names for defects.
 */
function blamingDefects(error: unknown): unknown {
  if (!(error instanceof PortUnavailableError)) return error;
  const cause = error.cause;
  if (!(cause instanceof JiraAnswer) || cause.status !== 400) return error;
  if (STATUS_REFUSED.test(cause.message)) return blamingStatus(error);
  return new PortUnavailableError(
    'tracker',
    new Error(
      `The issue type in tracker.defects.issueType, if the site has no type of that name, is the likely cause: ${cause.message}`,
    ),
  );
}

function blamingScope(error: unknown, setting: string, sprints: boolean): unknown {
  if (!(error instanceof PortUnavailableError)) return error;
  const cause = error.cause;
  if (!(cause instanceof JiraAnswer) || cause.status !== 400) return error;
  // Jira names the field it choked on. A status it does not have is one of ours, not the scope's.
  if (STATUS_REFUSED.test(cause.message)) return blamingStatus(error);
  const clause = setting ? `the clause in ${setting}` : '';
  // The board was read again before this refusal, so a deleted sprint is the less likely of the two.
  const likely = !sprints
    ? `The clause in ${setting} is the likely cause`
    : `The likely cause is ${clause ? `${clause}, or ` : ''}a sprint named from tracker.scope.sprints that Jira no longer has`;
  return new PortUnavailableError(
    'tracker',
    // First, so that no later cut of a long answer can lose it.
    new Error(`${likely}: ${cause.message}`),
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

/** Names a setting's map cannot hold, because they mean something to JavaScript itself. */
const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_BOARD_ID = 999_999_999;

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
/** Whether Jira counts the issue's status as done: its status category, where the answer carries one. */
const isDone = (issue: Issue): boolean =>
  text(
    (issue.fields.status as { statusCategory?: { key?: unknown } } | undefined)?.statusCategory?.key,
  ).toLowerCase() === 'done';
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

function unmapped(count: number, what: 'slice' | 'task' | 'defect', status: string): TrackerProblem {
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

/**
 * A story with the fields read for it afterwards (its words, links and labels) beside the ones the
 * list was made from. Those win, so that what a story is and where it stands are never taken from
 * two readings.
 */
function detailed(issue: Issue, details: ReadonlyMap<string, Issue>): Issue {
  const more = details.get(issue.key);
  return more ? { key: issue.key, fields: { ...more.fields, ...issue.fields } } : issue;
}

/**
 * The slices among `shown` that have a near twin: a title that differs only in punctuation, spacing
 * or the form of a character, so the two are probably one piece of work and are shown as two. They
 * are never put together on that evidence, only pointed out. A few are named and the rest counted.
 */
function nearMissProblems(scan: Scan, shown: ReadonlySet<Group>): TrackerProblem[] {
  const pairs = scan.nearMisses.filter(([a, b]) => shown.has(a) || shown.has(b));
  const problems: TrackerProblem[] = pairs.slice(0, MAX_NEAR_MISSES).map(([a, b]) => ({
    code: 'platform_stories',
    message: `${a.all[0].issue.key} and ${b.all[0].issue.key} have nearly the same title and are shown separately. If they are one piece of work, make their titles the same after the prefix.`,
  }));
  const more = pairs.length - MAX_NEAR_MISSES;
  if (more > 0) {
    problems.push({
      code: 'platform_stories',
      message: `${more} more ${more === 1 ? 'pair of slices has' : 'pairs of slices have'} nearly the same title and ${more === 1 ? 'is' : 'are'} shown separately.`,
    });
  }
  return problems;
}

/** The risk tier a task's labels say, where they say one: `risk-low`, `risk-medium` or `risk-high`. */
function riskOf(issue: Issue): { risk?: 'low' | 'medium' | 'high' } {
  const risk = riskOfLabels(issue.fields.labels);
  return risk === undefined ? {} : { risk };
}

/** The names of the versions a defect names, affected first and then fix, each once and bounded. Anything else is passed over. */
function releasesOf(...lists: unknown[]): { releases?: string[] } {
  const names: string[] = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const one of list) {
      const name = oneLine(text(record(one)?.name), MAX_DEFECT_RELEASE_NAME);
      if (name !== '' && !names.includes(name) && names.length < MAX_DEFECT_RELEASES) names.push(name);
    }
  }
  return names.length > 0 ? { releases: names } : {};
}

const GITHUB_URL =
  /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})(?:[/?#]|$)/;

/** The repos named by the urls in a dev-status reply, wherever they sit, as owner/name. Nothing else is read. */
export function reposInDevelopment(body: unknown): string[] {
  const found = new Set<string>();
  const walk = (value: unknown, depth: number): void => {
    if (depth > 6 || found.size >= 50) return;
    if (Array.isArray(value)) {
      for (const one of value.slice(0, 200)) walk(one, depth + 1);
    } else if (value && typeof value === 'object') {
      for (const [name, one] of Object.entries(value as Record<string, unknown>)) {
        if (name === 'url' && typeof one === 'string') {
          const match = GITHUB_URL.exec(one);
          if (match?.[1] && match[2]) found.add(`${match[1]}/${match[2].replace(/\.git$/, '')}`);
        } else walk(one, depth + 1);
      }
    }
  };
  walk(body, 0);
  return [...found];
}
