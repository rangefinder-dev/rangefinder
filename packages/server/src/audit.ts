import type { Deps } from '@rangefinder-dev/compose';
import {
  AUDIT_KINDS,
  AUDIT_MAX_SLICES_SEARCHED,
  type AuditConfig,
  type AuditFinding,
  type AuditKind,
  type AuditReport,
  AuditReportSchema,
  type AuditSearched,
  type Feature,
  isLinkUrl,
  MAX_AUDIT_SENTENCE,
  MAX_AUDIT_TITLE,
  type Slice,
  stageIndex,
  type Task,
  type TrackerProblem,
} from '@rangefinder-dev/core';
import {
  isRepo,
  isTicketKey,
  MAX_MENTION_KEYS,
  PortUnavailableError,
  type SourceControl,
} from '@rangefinder-dev/ports';
import { compareSliceKeys, listTeams, readFlight } from './slices.js';

/**
 * The audit: which tickets may not need to be open. Reads the tracker and, where it can, source
 * control; writes nothing, and has no way to. Every finding is a fact and a "worth a look".
 *
 * People close real tickets on the strength of this, so the rule throughout is that a sentence says
 * no more than was seen: where the tracker hid or cut something, or source control did not answer
 * in full, the findings that would rest on it are held back and the report says which and why.
 */

/** Slices spread over more repos than this are searched in part, and the report says so. */
const MAX_REPOS = 20;
/** Every search is one walk through a repo's pull requests, under the adapter's own limits. */
const MAX_SEARCHES = 60;
/** Repos asked at once. One repo's searches go one after another, so that a bad answer stops them. */
const AT_A_TIME = 3;
/** Once this long has gone on asking source control, what is left is not asked. */
const DEFAULT_BUDGET_MS = 5 * 60_000;
/** Pull requests, tickets, repos or teams named in one sentence; the rest are counted. */
const MAX_NAMED = 5;
const MAX_TEAMS_NAMED = 20;
/** A failure's cause, as shown to whoever ran the audit: one line, this long at most. */
const MAX_CAUSE = 200;
/** Text longer than this is cut before any work is done on it: no ticket field is meant to be. */
const MAX_PLAIN_INPUT = 100_000;
/** The tracker's own words about its cut, inside the warning: short enough that the advice after them always fits. */
const MAX_CUT_MESSAGE = 300;
const DAY_MS = 86_400_000;

/**
 * What a reader cannot see or that moves the text about: controls, soft hyphens, zero-width and
 * direction marks (U+061C among them), blank fillers that are not white space (U+3164 and its kin),
 * and tag characters, which can carry words no terminal shows.
 */
const UNSEEN =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\u{e0000}-\u{e007f}]+/gu;

/**
 * Text from the tracker as one plain line: nothing that moves the cursor, hides text or turns it
 * round, and no longer than `max`. It is still untrusted, and each output escapes it for itself.
 */
export function plainLine(text: string, max: number): string {
  // What cannot be seen goes first and the cut comes after, so that a run of it cannot push the
  // words out of the line.
  const flat = text.slice(0, MAX_PLAIN_INPUT).replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const points = Array.from(flat.slice(0, max * 2 + 2));
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : flat;
}

/** A day, said to be the UTC day it is: a reader elsewhere may be a day either side of it. */
const day = (iso: string): string => `${iso.slice(0, 10)} UTC`;
const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

function named(names: readonly string[], max = MAX_NAMED): string {
  const extra = names.length - max;
  return names.slice(0, max).join(', ') + (extra > 0 ? ` and ${extra} more` : '');
}

interface FoundPull {
  /** As the task names it: the repo that was asked. */
  repo: string;
  number: number;
  state: 'open' | 'closed' | 'merged';
  /** Null when source control gave no time it could stand behind. */
  updatedAt: string | null;
}

interface PullSearch {
  outcome: AuditSearched['sourceControl'];
  /** The pull requests that mention each key. */
  byKey: Map<string, FoundPull[]>;
  /** The slices whose every repo answered in full. */
  searched: Set<string>;
  /** The repos each slice's tasks name. */
  reposBySlice: Map<string, string[]>;
  /** Repos that answered in full. */
  repos: string[];
  /** Repos that were not asked, or did not answer in full. */
  reposNotSearched: string[];
  notes: string[];
}

const notSearched = (outcome: PullSearch['outcome'], notes: string[] = []): PullSearch => ({
  outcome,
  byKey: new Map(),
  searched: new Set(),
  reposBySlice: new Map(),
  repos: [],
  reposNotSearched: [],
  notes,
});

/** Why a repo's answer cannot be relied on. A repo with none of these answered in full. */
type Shortfall = 'over-cap' | 'unasked' | 'unread' | 'cut' | 'late' | 'failed';

/**
 * Looks for the pull requests that mention each slice or one of its tasks, in the repos its tasks
 * name. The matching is source control's own (`findPullRequests`), the same the board and a slice's
 * page use; here each repo is asked once for many slices, not once per slice.
 *
 * One repo failing costs that repo's slices and no others.
 */
async function searchPulls(
  sourceControl: SourceControl,
  slices: readonly Slice[],
  tasksBySlice: ReadonlyMap<string, Task[]>,
  budgetMs: number,
  onFailure: (repo: string, cause: string) => void,
): Promise<PullSearch> {
  const notes: string[] = [];
  // The least recently updated first: that is where "should this still be open?" is sharpest.
  // A slice with no time is asked about last, since nothing says it is old.
  const oldestFirst = [...slices].sort(
    (a, b) =>
      (a.updatedAt === null ? 1 : 0) - (b.updatedAt === null ? 1 : 0) ||
      (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '') ||
      compareSliceKeys(a.key, b.key),
  );
  const chosen = oldestFirst.slice(0, AUDIT_MAX_SLICES_SEARCHED);
  const over = oldestFirst.length - chosen.length;
  if (over > 0) {
    notes.push(
      `${many(over, 'slice was', 'slices were')} not searched for pull requests: source control is asked about the ${AUDIT_MAX_SLICES_SEARCHED} least recently updated only.`,
    );
  }

  const reposBySlice = new Map<string, string[]>();
  const keysIn = new Map<string, Set<string>>();
  let noRepo = 0;
  for (const slice of chosen) {
    const tasks = tasksBySlice.get(slice.key) ?? [];
    const repos = [
      ...new Set(tasks.flatMap((t) => (t.repo !== null && isRepo(t.repo) ? [t.repo] : []))),
    ].sort();
    if (repos.length === 0) {
      noRepo += 1;
      continue;
    }
    reposBySlice.set(slice.key, repos);
    for (const repo of repos) {
      const keys = keysIn.get(repo) ?? new Set<string>();
      for (const key of [slice.key, ...tasks.map((t) => t.key)]) if (isTicketKey(key)) keys.add(key);
      keysIn.set(repo, keys);
    }
  }
  if (noRepo > 0) {
    notes.push(
      `${many(noRepo, 'slice has', 'slices have')} no task naming a repo, so no pull requests were looked for.`,
    );
  }

  const all = [...keysIn.keys()].sort();
  const short = new Map<string, Shortfall>();
  if (all.length > MAX_REPOS) {
    for (const repo of all.slice(MAX_REPOS)) short.set(repo, 'over-cap');
    notes.push(
      `Tasks name ${all.length} repos; only the first ${MAX_REPOS} were searched for pull requests.`,
    );
  }
  const plans: Array<{ repo: string; searches: string[][] }> = [];
  let planned = 0;
  for (const repo of all.slice(0, MAX_REPOS)) {
    const keys = [...(keysIn.get(repo) ?? [])];
    const needed = Math.ceil(keys.length / MAX_MENTION_KEYS);
    if (planned + needed > MAX_SEARCHES) {
      short.set(repo, 'unasked');
      continue;
    }
    planned += needed;
    const searches: string[][] = [];
    for (let i = 0; i < keys.length; i += MAX_MENTION_KEYS)
      searches.push(keys.slice(i, i + MAX_MENTION_KEYS));
    plans.push({ repo, searches });
  }

  const byKey = new Map<string, FoundPull[]>();
  const started = Date.now();
  let next = 0;
  // Bounded: each turn takes one of at most MAX_REPOS plans, and each plan holds a share of at most
  // MAX_SEARCHES searches.
  const work = async (): Promise<void> => {
    for (let plan = plans[next++]; plan !== undefined; plan = plans[next++]) {
      const { repo } = plan;
      for (const keys of plan.searches) {
        if (Date.now() - started > budgetMs) {
          short.set(repo, 'late');
          break;
        }
        let list: Awaited<ReturnType<SourceControl['findPullRequests']>>;
        try {
          list = await sourceControl.findPullRequests(repo, { mentions: keys });
        } catch (error) {
          if (!(error instanceof PortUnavailableError)) throw error;
          short.set(repo, 'failed');
          // The cause is the adapter's own short one. It goes to whoever ran the audit and never
          // into the report, which is made to be passed around.
          const cause = error.cause instanceof Error ? error.cause.message : '';
          onFailure(repo, plainLine(cause, MAX_CAUSE) || 'no reason was given');
          break;
        }
        if (list === null) {
          short.set(repo, 'unread');
          break;
        }
        for (const { pullRequest, mentions } of list.matches) {
          const at = Date.parse(pullRequest.updatedAt);
          const found: FoundPull = {
            repo,
            number: pullRequest.number,
            state: pullRequest.state,
            // Adapters write the epoch where source control gave no time: that is not a date.
            updatedAt: Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : null,
          };
          for (const key of mentions) byKey.set(key, [...(byKey.get(key) ?? []), found]);
        }
        // An older pull request could be out of sight: "all merged" and "none found" would both be
        // guesses, and a further search of the same repo would be cut at the same place.
        if (list.truncated) {
          short.set(repo, 'cut');
          break;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: AT_A_TIME }, work));

  const those = (why: Shortfall) => all.filter((repo) => short.get(repo) === why);
  const was = (repos: readonly string[]) => (repos.length === 1 ? 'was' : 'were');
  const unasked = those('unasked');
  if (unasked.length > 0) {
    notes.push(
      `${named(unasked)} ${was(unasked)} not searched: the audit makes at most ${MAX_SEARCHES} searches of source control.`,
    );
  }
  const unread = those('unread');
  if (unread.length > 0) {
    notes.push(
      `${named(unread)}: not ${unread.length === 1 ? 'a repo' : 'repos'} Rangefinder is set up to read, so the slices with tasks there were not checked against pull requests.`,
    );
  }
  const cut = those('cut');
  if (cut.length > 0) {
    notes.push(
      `${named(cut)}: more pull requests than were searched, so the slices with tasks there were not checked against them. With GitHub, sourceControl.maxPullRequestsScanned sets how far back is searched.`,
    );
  }
  const late = those('late');
  if (late.length > 0) {
    notes.push(`${named(late)}: not searched in full, because the time allowed for source control ran out.`);
  }
  const failed = those('failed');
  // Nothing that was asked answered: source control is as good as down, and one sentence says so.
  if (plans.length > 0 && failed.length === plans.length) {
    return {
      ...notSearched('unavailable', [
        ...notes,
        'Source control could not be reached, so no ticket was checked against pull requests: these are the findings from the tracker alone.',
      ]),
      reposNotSearched: all,
    };
  }
  if (failed.length > 0) {
    notes.push(
      `${named(failed)}: could not be reached, so the slices with tasks there were not checked against pull requests.`,
    );
  }

  const repos = all.filter((repo) => !short.has(repo));
  const searched = new Set<string>();
  for (const [key, its] of reposBySlice) if (its.every((repo) => !short.has(repo))) searched.add(key);
  return {
    outcome: 'searched',
    byKey,
    searched,
    reposBySlice,
    repos,
    reposNotSearched: all.filter((repo) => short.has(repo)),
    notes,
  };
}

/** The pull requests in `repos` that mention any of the keys, each once, by repo then number. */
function pullsFor(
  byKey: ReadonlyMap<string, FoundPull[]>,
  keys: readonly string[],
  repos: readonly string[],
): FoundPull[] {
  const seen = new Map<string, FoundPull>();
  for (const key of keys)
    for (const pull of byKey.get(key) ?? [])
      if (repos.includes(pull.repo)) seen.set(`${pull.repo}#${pull.number}`, pull);
  return [...seen.values()].sort((a, b) => a.repo.localeCompare(b.repo, 'en') || a.number - b.number);
}

const pullName = (pull: FoundPull): string => `${pull.repo} #${pull.number}`;

/**
 * When every pull request found is merged, and has been for long enough: the day the newest last
 * changed. One still open, or closed without merging, means "every one is merged" is not true, and
 * nothing is said. The port carries no merge time, only when a pull request last changed; a merge
 * cannot be later than that, so it is the date used, and the sentence says which date it is. A pull
 * request with no time cannot be shown to be old enough.
 */
function mergedSince(pulls: readonly FoundPull[], now: number, days: number): string | null {
  if (pulls.length === 0 || pulls.some((pull) => pull.state !== 'merged')) return null;
  const times = pulls.flatMap((pull) => (pull.updatedAt === null ? [] : [pull.updatedAt]));
  if (times.length !== pulls.length) return null;
  const newest = times.sort().at(-1) as string;
  return now - Date.parse(newest) < days * DAY_MS ? null : newest;
}

/** What was found, state by state, with those not merged named: they are the ones to go and read. */
function tally(pulls: readonly FoundPull[]): string {
  const of = (state: FoundPull['state']) => pulls.filter((pull) => pull.state === state);
  const parts: string[] = [];
  const merged = of('merged');
  if (merged.length > 0) parts.push(`${merged.length} merged`);
  const open = of('open');
  if (open.length > 0) parts.push(`${open.length} open (${named(open.map(pullName))})`);
  const closed = of('closed');
  if (closed.length > 0)
    parts.push(`${closed.length} closed without merging (${named(closed.map(pullName))})`);
  return parts.join(', ');
}

const SUGGESTIONS: Record<AuditKind, string> = {
  merged_but_open: 'Worth a look: it may be finished, with only the ticket left to move.',
  no_activity: 'Worth a look: it may be abandoned.',
  started_no_code: 'Worth a look: it may not have been started, or the code is not linked to the ticket.',
  tasks_done_slice_open: 'Worth a look: the slice may be done, with only its own ticket left behind.',
  no_feature: 'Worth a look: it may belong to a feature, or may not be a slice at all.',
  same_title: 'Worth a look: these may be the same piece of work raised more than once.',
  feature_all_idle: 'Worth a look: the feature may have been dropped.',
};

/**
 * A title as it is compared with others: letter case, runs of white space, and punctuation or
 * space at either end make no difference. Nothing inside it is dropped, so "C++ upgrade" is not
 * "C# upgrade" and "v1.2" is not "v12". Composed, so that one accented letter spelt two ways is one.
 */
function comparableTitle(title: string): string {
  return title
    .slice(0, 2000)
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '');
}

export interface AuditInput {
  slices: readonly Slice[];
  tasksBySlice: ReadonlyMap<string, Task[]>;
  featureByKey: ReadonlyMap<string, Feature>;
  /** The pull requests that mention each key. */
  pullsByKey: ReadonlyMap<string, FoundPull[]>;
  /** The slices source control answered about in full. Only these get a finding about pull requests. */
  searched: ReadonlySet<string>;
  /** The repos each searched slice was looked for in. */
  reposBySlice: ReadonlyMap<string, readonly string[]>;
  /**
   * The slices the tracker hid or cut tasks of: `all` when it cannot say which. Nothing that rests
   * on having seen every task is said of them. Null when every task was seen.
   */
  tasksUnseen: ReadonlySet<string> | 'all' | null;
  /** True when the tracker hid or cut slices: "all of a feature's slices" cannot then be said. */
  slicesUnseen: boolean;
  /** The team the slices were read for, so that "the slices read" can say whose. */
  team: string | null;
  now: Date;
  thresholds: AuditConfig;
}

/** The findings, in report order. Pure: the same input always gives the same findings. */
export function findAuditFindings(input: AuditInput): AuditFinding[] {
  const { slices, tasksBySlice, featureByKey, pullsByKey, searched, thresholds, tasksUnseen } = input;
  const now = input.now.getTime();
  const done = stageIndex('ready-for-release');
  const findings: AuditFinding[] = [];

  const featureOf = (slice: Slice): AuditFinding['feature'] =>
    slice.featureKey === null
      ? null
      : {
          key: plainLine(slice.featureKey, 100) || '?',
          title: plainLine(featureByKey.get(slice.featureKey)?.title ?? '', MAX_AUDIT_TITLE),
        };
  const add = (
    kind: AuditKind,
    about: { key: string; title: string; url: string | null },
    rest: Pick<AuditFinding, 'stage' | 'updatedAt' | 'feature'> & { status?: unknown },
    evidence: string,
  ) => {
    findings.push({
      kind,
      key: plainLine(about.key, 100) || '?',
      title: plainLine(about.title, MAX_AUDIT_TITLE),
      url: about.url !== null && isLinkUrl(about.url) ? about.url : null,
      stage: rest.stage,
      // Today's model carries no status name. A tracker that adds one is passed through, never guessed.
      ...(typeof rest.status === 'string' && rest.status.trim() !== ''
        ? { status: plainLine(rest.status, 100) }
        : {}),
      updatedAt: rest.updatedAt,
      feature: rest.feature,
      evidence: plainLine(evidence, MAX_AUDIT_SENTENCE),
      suggestion: SUGGESTIONS[kind],
    });
  };
  const onSlice = (kind: AuditKind, slice: Slice, evidence: string) =>
    add(
      kind,
      slice,
      {
        stage: slice.stage,
        updatedAt: timeOf(slice),
        feature: featureOf(slice),
        status: (slice as { status?: unknown }).status,
      },
      evidence,
    );
  /** The slice's last update as a time the report can carry, or null when it is not one. */
  const timeOf = (slice: Slice): string | null => {
    const at = slice.updatedAt === null ? Number.NaN : Date.parse(slice.updatedAt);
    return Number.isFinite(at) ? new Date(at).toISOString() : null;
  };
  const idleFor = (slice: Slice, days: number): boolean => {
    const at = timeOf(slice);
    return at !== null && now - Date.parse(at) >= days * DAY_MS;
  };
  const name = (key: string) => plainLine(key, 60);
  const unseenTasks = (slice: Slice): boolean =>
    tasksUnseen === 'all' || (tasksUnseen?.has(slice.key) ?? false);

  const idle = new Set<string>();
  const byTitle = new Map<string, Slice[]>();
  for (const slice of slices) {
    const tasks = tasksBySlice.get(slice.key) ?? [];
    const repos = input.reposBySlice.get(slice.key) ?? [];
    // A hidden task's key was never searched for and its stage is not known: with one hidden,
    // "every pull request", "no pull request" and "every task" would each be a guess.
    const tasksKnown = !unseenTasks(slice);
    const wasSearched = tasksKnown && searched.has(slice.key) && repos.length > 0;
    const updated = timeOf(slice);
    const pulls = wasSearched ? pullsFor(pullsByKey, [slice.key, ...tasks.map((t) => t.key)], repos) : [];
    const where = `in ${named(repos)}`;
    const itsKeys = `its key or ${tasks.length === 1 ? "its task's key" : "its tasks' keys"}`;
    // Said on the other findings about a slice, so that a pull request left open or closed
    // unmerged is in front of whoever is deciding.
    const found =
      pulls.length > 0 ? ` Pull requests found ${where} that mention ${itsKeys}: ${tally(pulls)}.` : '';

    let sliceMerged = false;
    if (wasSearched && stageIndex(slice.stage) < done) {
      const newest = mergedSince(pulls, now, thresholds.mergedButOpenDays);
      const without = tasks.filter((t) => pullsFor(pullsByKey, [t.key], repos).length === 0);
      // Some tasks with merged pull requests and others, not yet done, with none: the slice has
      // work that no pull request found accounts for, and is not said to be all merged.
      const unaccounted = without.length < tasks.length && without.some((t) => stageIndex(t.stage) < done);
      if (newest !== null && !unaccounted) {
        sliceMerged = true;
        const all =
          pulls.length === 1
            ? `the only pull request found ${where} that mentions ${itsKeys} is merged (${pullName(pulls[0] as FoundPull)}) and last changed on ${day(newest)}, so it was merged by then`
            : `all ${pulls.length} pull requests found ${where} that mention ${itsKeys} are merged (${named(pulls.map(pullName))}) and the newest last changed on ${day(newest)}, so all were merged by then`;
        const gaps =
          without.length > 0
            ? ` ${without.length} of ${tasks.length} tasks ${without.length === 1 ? 'has' : 'have'} no pull request found.`
            : '';
        onSlice('merged_but_open', slice, `The slice is at ${slice.stage} and ${all}.${gaps}`);
      }
    }
    // A task is pointed out on its own only when its slice was not: one piece of work, one finding.
    if (wasSearched && !sliceMerged) {
      for (const task of tasks) {
        if (stageIndex(task.stage) >= done) continue;
        const its = pullsFor(pullsByKey, [task.key], repos);
        const newest = mergedSince(its, now, thresholds.mergedButOpenDays);
        if (newest === null) continue;
        const all =
          its.length === 1
            ? `the only pull request found ${where} that mentions its key is merged (${pullName(its[0] as FoundPull)}) and last changed on ${day(newest)}, so it was merged by then`
            : `all ${its.length} pull requests found ${where} that mention its key are merged (${named(its.map(pullName))}) and the newest last changed on ${day(newest)}, so all were merged by then`;
        add(
          'merged_but_open',
          task,
          {
            stage: task.stage,
            updatedAt: null,
            feature: featureOf(slice),
            status: (task as { status?: unknown }).status,
          },
          `The task (of slice ${name(slice.key)}) is at ${task.stage} and ${all}.`,
        );
      }
    }

    if (updated !== null && idleFor(slice, thresholds.noActivityDays)) {
      idle.add(slice.key);
      onSlice(
        'no_activity',
        slice,
        `Not updated since ${day(updated)}, ${Math.floor((now - Date.parse(updated)) / DAY_MS)} days ago, and still at ${slice.stage}.${found}`,
      );
    }

    if (
      wasSearched &&
      (slice.stage === 'in-build' || slice.stage === 'in-review') &&
      updated !== null &&
      idleFor(slice, thresholds.startedNoCodeDays) &&
      pulls.length === 0
    ) {
      // The model has no "entered this stage" time, so the sentence claims only what is known.
      onSlice(
        'started_no_code',
        slice,
        `At ${slice.stage} and not updated since ${day(updated)}, and no pull request that mentions ${itsKeys} was found ${where}.`,
      );
    }

    if (
      tasksKnown &&
      tasks.length > 0 &&
      stageIndex(slice.stage) < done &&
      tasks.every((t) => stageIndex(t.stage) >= done)
    ) {
      onSlice(
        'tasks_done_slice_open',
        slice,
        `${tasks.length === 1 ? 'Its 1 task is' : `All ${tasks.length} tasks are`} at ready-for-release or beyond, and the slice is at ${slice.stage}.${found}`,
      );
    }

    if (slice.featureKey === null)
      onSlice('no_feature', slice, `The slice, at ${slice.stage}, names no feature.`);

    // A title of nothing but punctuation says nothing, and two such are not "the same".
    const same = comparableTitle(slice.title);
    if (same !== '') byTitle.set(same, [...(byTitle.get(same) ?? []), slice]);
  }

  for (const group of byTitle.values()) {
    if (group.length < 2) continue;
    for (const slice of group) {
      const others = group.filter((other) => other !== slice).map((other) => name(other.key));
      // "Read", because that is all that is known: a slice not read may share the title too.
      onSlice(
        'same_title',
        slice,
        `${many(others.length, 'other slice read has', 'other slices read have')} the same title, ignoring letter case, spacing and punctuation at either end: ${named(others)}.`,
      );
    }
  }

  // With slices hidden or cut, a feature's other slices may be among them and may be moving.
  if (!input.slicesUnseen) {
    const byFeature = new Map<string, Slice[]>();
    for (const slice of slices) {
      if (slice.featureKey !== null)
        byFeature.set(slice.featureKey, [...(byFeature.get(slice.featureKey) ?? []), slice]);
    }
    const read = input.team === null ? 'slices read' : `slices read for team ${plainLine(input.team, 60)}`;
    for (const [key, its] of byFeature) {
      if (!its.every((slice) => idle.has(slice.key))) continue;
      const feature = featureByKey.get(key);
      const newest = its
        .map((slice) => timeOf(slice) as string)
        .sort()
        .at(-1) as string;
      add(
        'feature_all_idle',
        { key, title: feature?.title ?? '', url: feature?.url ?? null },
        // A feature has no stage or time of its own: it is as fresh as its freshest slice.
        { stage: null, updatedAt: newest, feature: null },
        `${its.length === 1 ? `The only one of its ${read} has` : `All ${its.length} of its ${read} have`} not been updated for ${thresholds.noActivityDays} days or more (${named(its.map((slice) => name(slice.key)))}); the newest update was on ${day(newest)}.`,
      );
    }
  }

  const order = (kind: AuditKind) => AUDIT_KINDS.indexOf(kind);
  // Oldest update first within a kind; a ticket with no time comes after those that have one.
  return findings.sort(
    (a, b) =>
      order(a.kind) - order(b.kind) ||
      (a.updatedAt === null ? 1 : 0) - (b.updatedAt === null ? 1 : 0) ||
      (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '') ||
      compareSliceKeys(a.key, b.key),
  );
}

export interface AuditOptions {
  /** The team whose slices to read; null is every team. */
  team: string | null;
  /** False to read the tracker only. */
  sourceControl: boolean;
  /** How long source control may be asked for, in all. */
  budgetMs?: number;
  /**
   * Told of each repo that could not be reached, with the adapter's own reason as one bounded line.
   * For whoever is running the audit: the reason is never put in the report.
   */
  onSourceControlFailure?: (repo: string, cause: string) => void;
}

/** What the tracker's problems mean for what can be said. */
function unseen(problems: readonly TrackerProblem[]): {
  tasks: Set<string> | 'all' | null;
  slices: boolean;
  cut: TrackerProblem | null;
  hiddenTasks: string[];
} {
  let tasks: Set<string> | 'all' | null = null;
  let slices = false;
  let cut: TrackerProblem | null = null;
  const hiddenTasks: string[] = [];
  for (const problem of problems) {
    if (problem.code === 'too_many_slices') {
      slices = true;
      cut ??= problem;
    } else if (problem.code === 'too_many_tasks') {
      tasks = 'all';
      hiddenTasks.push('the list of tasks was cut short');
    } else if (problem.code === 'unmapped_status') {
      // A problem that does not say of what is taken to be of either.
      if (problem.of !== 'task') slices = true;
      if (problem.of !== 'slice') {
        const status = problem.status ? `"${plainLine(problem.status, 60)}"` : 'a missing status';
        hiddenTasks.push(
          `${problem.count === undefined ? 'tasks' : many(problem.count, 'task')} in the status ${status}, which is not mapped to a stage, ${problem.count === 1 ? 'was' : 'were'} hidden`,
        );
        if (problem.sliceKeys === undefined) tasks = 'all';
        else if (tasks !== 'all') {
          tasks ??= new Set();
          for (const key of problem.sliceKeys) tasks.add(key);
        }
      }
    }
  }
  return { tasks, slices, cut, hiddenTasks };
}

/**
 * Runs the audit. Reads only. Rejects with PortUnavailableError when the tracker cannot be read;
 * source control failing costs the findings that need it, and the report says so.
 */
export async function runAudit(
  deps: Pick<Deps, 'tracker' | 'sourceControl' | 'clock' | 'config'>,
  options: AuditOptions,
): Promise<AuditReport> {
  const now = deps.clock.now();
  const thresholds = deps.config.audit;
  // Should the tracker have to cut its list, the audit wants the work longest untouched.
  const flight = await readFlight(deps, options.team, 'oldest');
  const hidden = unseen(flight.problems);
  const done = stageIndex('ready-for-release');
  const tasksUnseen = (slice: Slice): boolean =>
    hidden.tasks === 'all' || (hidden.tasks?.has(slice.key) ?? false);

  // Searches are for the slices that could get a finding from them, and no others.
  const settled = new Set(
    flight.slices.filter(
      (slice) =>
        !tasksUnseen(slice) &&
        stageIndex(slice.stage) >= done &&
        (flight.tasksBySlice.get(slice.key) ?? []).every((t) => stageIndex(t.stage) >= done),
    ),
  );
  const worthAsking = flight.slices.filter((slice) => !tasksUnseen(slice) && !settled.has(slice));

  let search: PullSearch;
  if (!options.sourceControl) search = notSearched('off');
  else if (!deps.sourceControl) search = notSearched('not-configured');
  else {
    search = await searchPulls(
      deps.sourceControl,
      worthAsking,
      flight.tasksBySlice,
      options.budgetMs ?? DEFAULT_BUDGET_MS,
      options.onSourceControlFailure ?? (() => {}),
    );
    if (settled.size > 0) {
      search.notes.push(
        `${many(settled.size, 'slice was', 'slices were')} not searched for pull requests: with the slice and every task at ready-for-release or beyond, nothing about pull requests would be said.`,
      );
    }
  }

  const findings = findAuditFindings({
    slices: flight.slices,
    tasksBySlice: flight.tasksBySlice,
    featureByKey: flight.featureByKey,
    pullsByKey: search.byKey,
    searched: search.searched,
    reposBySlice: search.reposBySlice,
    tasksUnseen: hidden.tasks,
    slicesUnseen: hidden.slices,
    team: options.team,
    now,
    thresholds,
  });

  const notes: string[] = [];
  if (options.team !== null && flight.slices.length === 0) {
    // A mistyped team reads as a clean bill unless the report says there was nothing to read.
    const teams = await listTeams(deps)
      .then((response) => response.teams.map((team) => plainLine(team, 60)).filter((team) => team !== ''))
      .catch(() => null);
    const known =
      teams === null
        ? 'The teams that have slices could not be listed.'
        : teams.length === 0
          ? 'No team has a slice in flight.'
          : `Teams with slices in flight: ${named(teams, MAX_TEAMS_NAMED)}.`;
    notes.push(
      `No slice in flight belongs to team "${plainLine(options.team, 60)}", so nothing was audited: check the spelling, which must match exactly. ${known}`,
    );
  }
  if (hidden.tasks !== null) {
    const which =
      hidden.tasks === 'all'
        ? 'every slice'
        : `${many(hidden.tasks.size, 'slice')} (${named([...hidden.tasks].sort(compareSliceKeys).map((key) => plainLine(key, 60)))})`;
    notes.push(
      `merged_but_open, started_no_code and tasks_done_slice_open were held back for ${which}: ${named(hidden.hiddenTasks, 3)}, and a task that was not read may be unfinished or have pull requests of its own. Map the status in tracker.statusMap, or list it in tracker.ignoreStatuses, and run the audit again.`,
    );
  }
  if (hidden.slices) {
    notes.push(
      "feature_all_idle was held back: the tracker hid or cut slices, so it cannot be said that all of a feature's slices are idle. same_title compares only the slices read.",
    );
  }
  notes.push(...search.notes);
  const undated = flight.slices.filter((slice) => slice.updatedAt === null).length;
  if (undated > 0) {
    notes.push(
      `${many(undated, 'slice carries', 'slices carry')} no time of last update, so nothing is said about how long ${undated === 1 ? 'it has' : 'they have'} been quiet.`,
    );
  }
  // What the tracker hid is part of what was not looked at. The cut is said first, as the warning.
  for (const problem of flight.problems) if (problem !== hidden.cut) notes.push(problem.message);

  const warning =
    hidden.cut === null
      ? null
      : plainLine(
          `Not every slice in flight was read, so tickets are missing from this audit and it must not be read as complete. ${plainLine(hidden.cut.message, MAX_CUT_MESSAGE)} Raise tracker.maxSlices (up to its maximum) or narrow tracker.scope, and run the audit again.`,
          MAX_AUDIT_SENTENCE,
        );

  const counts = Object.fromEntries(AUDIT_KINDS.map((kind) => [kind, 0])) as AuditReport['counts'];
  for (const finding of findings) counts[finding.kind] += 1;
  // Checked on the way out, so that whatever reads the JSON can rely on the schema it is given.
  return AuditReportSchema.parse({
    asOf: now.toISOString(),
    warning,
    searched: {
      team: options.team,
      slices: flight.slices.length,
      tasks: flight.tasks.length,
      features: flight.featureByKey.size,
      sourceControl: search.outcome,
      slicesSearched: search.searched.size,
      slicesNotSearched: flight.slices.length - search.searched.size,
      repos: search.repos,
      reposNotSearched: search.reposNotSearched,
      notes: notes.map((note) => plainLine(note, MAX_AUDIT_SENTENCE)).filter((note) => note !== ''),
      thresholds,
    },
    counts,
    findings,
  } satisfies AuditReport);
}
