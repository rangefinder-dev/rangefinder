import type { Deps } from '@rangefinder-dev/compose';
import {
  AUDIT_KINDS,
  AUDIT_MAX_SLICES_SEARCHED,
  type AuditConfig,
  type AuditFinding,
  type AuditKind,
  type AuditReport,
  type AuditSearched,
  type Feature,
  isLinkUrl,
  MAX_AUDIT_SENTENCE,
  MAX_AUDIT_TITLE,
  type Slice,
  stageIndex,
  type Task,
} from '@rangefinder-dev/core';
import {
  isRepo,
  isTicketKey,
  MAX_MENTION_KEYS,
  PortUnavailableError,
  type SourceControl,
} from '@rangefinder-dev/ports';
import { compareSliceKeys, readFlight } from './slices.js';

/**
 * The audit: which tickets may not need to be open. Reads the tracker and, where it can, source
 * control; writes nothing, and has no way to. Every finding is a fact and a "worth a look".
 */

/** Slices spread over more repos than this are searched in part, and the report says so. */
const MAX_REPOS = 20;
/** Every search is one walk through a repo's pull requests, under the adapter's own limits. */
const MAX_SEARCHES = 60;
const AT_A_TIME = 3;
/** Once this long has gone on asking source control, what is left is not asked. */
const DEFAULT_BUDGET_MS = 5 * 60_000;
/** Pull requests or tickets named in one sentence; the rest are counted. */
const MAX_NAMED = 5;
const DAY_MS = 86_400_000;

const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\s]+/g;

/**
 * Text from the tracker as one plain line: nothing that moves the cursor, hides text or turns it
 * round, and no longer than `max`. It is still untrusted, and each output escapes it for itself.
 */
export function plainLine(text: string, max: number): string {
  // Cut hostile lengths before doing any work on them.
  const flat = text
    .slice(0, max * 4 + 64)
    .replace(UNSEEN, ' ')
    .trim();
  const points = Array.from(flat);
  return points.length > max ? `${points.slice(0, max - 1).join('')}…` : flat;
}

const day = (iso: string): string => iso.slice(0, 10);
const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

function named(names: readonly string[]): string {
  const extra = names.length - MAX_NAMED;
  return names.slice(0, MAX_NAMED).join(', ') + (extra > 0 ? ` and ${extra} more` : '');
}

interface FoundPull {
  repo: string;
  number: number;
  state: 'open' | 'closed' | 'merged';
  updatedAt: string;
}

interface PullSearch {
  outcome: AuditSearched['sourceControl'];
  /** The pull requests that mention each key, in repos that answered in full. */
  byKey: Map<string, FoundPull[]>;
  /** The slices whose every repo answered in full. */
  searched: Set<string>;
  repos: string[];
  notes: string[];
}

const notSearched = (outcome: PullSearch['outcome'], notes: string[] = []): PullSearch => ({
  outcome,
  byKey: new Map(),
  searched: new Set(),
  repos: [],
  notes,
});

/**
 * Looks for the pull requests that mention each slice or one of its tasks, in the repos its tasks
 * name. The matching is source control's own (`findPullRequests`), the same the board and a slice's
 * page use; here each repo is asked once for many slices, not once per slice.
 */
async function searchPulls(
  sourceControl: SourceControl,
  slices: readonly Slice[],
  tasksBySlice: ReadonlyMap<string, Task[]>,
  budgetMs: number,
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

  const reposOf = new Map<string, string[]>();
  const keysIn = new Map<string, Set<string>>();
  let noRepo = 0;
  for (const slice of chosen) {
    const tasks = tasksBySlice.get(slice.key) ?? [];
    const repos = [...new Set(tasks.flatMap((t) => (t.repo !== null && isRepo(t.repo) ? [t.repo] : [])))];
    if (repos.length === 0) {
      noRepo += 1;
      continue;
    }
    reposOf.set(slice.key, repos);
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

  const repos = [...keysIn.keys()].sort();
  /** Repos that did not answer in full: nothing is concluded about a slice that touches one. */
  const partial = new Set<string>();
  if (repos.length > MAX_REPOS) {
    for (const repo of repos.slice(MAX_REPOS)) partial.add(repo);
    notes.push(
      `Tasks name ${repos.length} repos; only the first ${MAX_REPOS} were searched for pull requests.`,
    );
    repos.length = MAX_REPOS;
  }
  const searches: Array<{ repo: string; keys: string[] }> = [];
  const unasked: string[] = [];
  for (const repo of repos) {
    const keys = [...(keysIn.get(repo) ?? [])];
    const needed = Math.ceil(keys.length / MAX_MENTION_KEYS);
    if (searches.length + needed > MAX_SEARCHES) {
      partial.add(repo);
      unasked.push(repo);
      continue;
    }
    for (let i = 0; i < keys.length; i += MAX_MENTION_KEYS) {
      searches.push({ repo, keys: keys.slice(i, i + MAX_MENTION_KEYS) });
    }
  }
  if (unasked.length > 0) {
    notes.push(
      `${named(unasked)} ${unasked.length === 1 ? 'was' : 'were'} not searched: the audit makes at most ${MAX_SEARCHES} searches of source control.`,
    );
  }

  const byKey = new Map<string, FoundPull[]>();
  const started = Date.now();
  const unread = new Set<string>();
  const cut = new Set<string>();
  const late = new Set<string>();
  try {
    for (let i = 0; i < searches.length; i += AT_A_TIME) {
      const batch = searches.slice(i, i + AT_A_TIME);
      if (Date.now() - started > budgetMs) {
        for (const { repo } of searches.slice(i)) late.add(repo);
        break;
      }
      const found = await Promise.all(
        batch.map(({ repo, keys }) => sourceControl.findPullRequests(repo, { mentions: keys })),
      );
      found.forEach((list, index) => {
        const repo = (batch[index] as { repo: string }).repo;
        if (list === null) {
          unread.add(repo);
          return;
        }
        // An older pull request could be out of sight: "all merged" and "none found" would both be guesses.
        if (list.truncated) cut.add(repo);
        for (const { pullRequest, mentions } of list.matches) {
          for (const key of mentions) {
            const held = byKey.get(key) ?? [];
            held.push({
              repo: pullRequest.repo,
              number: pullRequest.number,
              state: pullRequest.state,
              updatedAt: pullRequest.updatedAt,
            });
            byKey.set(key, held);
          }
        }
      });
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    // The cause is not repeated: it is the adapter's, and this report is made to be passed around.
    return notSearched('unavailable', [
      'Source control could not be reached, so no ticket was checked against pull requests: these are the findings from the tracker alone.',
    ]);
  }
  if (unread.size > 0) {
    notes.push(
      `${named([...unread])}: not ${unread.size === 1 ? 'a repo' : 'repos'} Rangefinder is set up to read, so the slices with tasks there were not checked against pull requests.`,
    );
  }
  if (cut.size > 0) {
    notes.push(
      `${named([...cut])}: more pull requests than were searched, so the slices with tasks there were not checked against them.`,
    );
  }
  if (late.size > 0) {
    notes.push(
      `${named([...late])}: not searched in full, because the time allowed for source control ran out.`,
    );
  }
  for (const repo of [...unread, ...cut, ...late]) partial.add(repo);

  const searched = new Set<string>();
  for (const [key, its] of reposOf) if (its.every((repo) => !partial.has(repo))) searched.add(key);
  return { outcome: 'searched', byKey, searched, repos, notes };
}

/** The pull requests that mention any of the keys, each once, by repo then number. */
function pullsFor(byKey: ReadonlyMap<string, FoundPull[]>, keys: readonly string[]): FoundPull[] {
  const seen = new Map<string, FoundPull>();
  for (const key of keys)
    for (const pull of byKey.get(key) ?? []) seen.set(`${pull.repo}#${pull.number}`, pull);
  return [...seen.values()].sort((a, b) => a.repo.localeCompare(b.repo, 'en') || a.number - b.number);
}

/**
 * When every pull request found is merged, and has been for long enough: what to say about them.
 * One closed without merging is not evidence either way, as on the board. The port carries no merge
 * time, only when a pull request last changed; a merge cannot be later than that, so it is the date
 * used, and the sentence says which date it is.
 */
function allMerged(pulls: readonly FoundPull[], now: number, days: number): string | null {
  const live = pulls.filter((pull) => pull.state !== 'closed');
  if (live.length === 0 || live.some((pull) => pull.state !== 'merged')) return null;
  const newest = live
    .map((pull) => pull.updatedAt)
    .sort()
    .at(-1) as string;
  if (now - Date.parse(newest) < days * DAY_MS) return null;
  const names = named(live.map((pull) => `${pull.repo} #${pull.number}`));
  return live.length === 1
    ? `the only pull request found (${names}) is merged and last changed on ${day(newest)}, so it was merged by then`
    : `all ${live.length} pull requests found are merged (${names}) and the newest last changed on ${day(newest)}, so all were merged by then`;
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

export interface AuditInput {
  slices: readonly Slice[];
  tasksBySlice: ReadonlyMap<string, Task[]>;
  featureByKey: ReadonlyMap<string, Feature>;
  /** The pull requests that mention each key. */
  pullsByKey: ReadonlyMap<string, FoundPull[]>;
  /** The slices source control answered about in full. Only these get a finding about pull requests. */
  searched: ReadonlySet<string>;
  /** False when the tracker cut the list of tasks short: "every task" cannot then be said. */
  tasksComplete: boolean;
  now: Date;
  thresholds: AuditConfig;
}

/** The findings, in report order. Pure: the same input always gives the same findings. */
export function findAuditFindings(input: AuditInput): AuditFinding[] {
  const { slices, tasksBySlice, featureByKey, pullsByKey, searched, thresholds } = input;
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
        updatedAt: slice.updatedAt,
        feature: featureOf(slice),
        status: (slice as { status?: unknown }).status,
      },
      evidence,
    );
  const idleFor = (slice: Slice, days: number): boolean =>
    slice.updatedAt !== null && now - Date.parse(slice.updatedAt) >= days * DAY_MS;
  const name = (key: string) => plainLine(key, 60);

  const idle = new Set<string>();
  const byTitle = new Map<string, Slice[]>();
  for (const slice of slices) {
    const tasks = tasksBySlice.get(slice.key) ?? [];
    const wasSearched = searched.has(slice.key);

    if (wasSearched && stageIndex(slice.stage) < done) {
      const merged = allMerged(
        pullsFor(pullsByKey, [slice.key, ...tasks.map((t) => t.key)]),
        now,
        thresholds.mergedButOpenDays,
      );
      if (merged) onSlice('merged_but_open', slice, `The slice is at ${slice.stage} and ${merged}.`);
    }
    if (wasSearched) {
      for (const task of tasks) {
        if (stageIndex(task.stage) >= done) continue;
        const merged = allMerged(pullsFor(pullsByKey, [task.key]), now, thresholds.mergedButOpenDays);
        if (!merged) continue;
        add(
          'merged_but_open',
          task,
          {
            stage: task.stage,
            updatedAt: null,
            feature: featureOf(slice),
            status: (task as { status?: unknown }).status,
          },
          `The task (of slice ${name(slice.key)}) is at ${task.stage} and ${merged}.`,
        );
      }
    }

    if (slice.updatedAt !== null && idleFor(slice, thresholds.noActivityDays)) {
      idle.add(slice.key);
      onSlice(
        'no_activity',
        slice,
        `Not updated since ${day(slice.updatedAt)}, ${Math.floor((now - Date.parse(slice.updatedAt)) / DAY_MS)} days ago, and still at ${slice.stage}.`,
      );
    }

    if (
      wasSearched &&
      (slice.stage === 'in-build' || slice.stage === 'in-review') &&
      slice.updatedAt !== null &&
      idleFor(slice, thresholds.startedNoCodeDays) &&
      pullsFor(pullsByKey, [slice.key, ...tasks.map((t) => t.key)]).length === 0
    ) {
      // The model has no "entered this stage" time, so the sentence claims only what is known.
      onSlice(
        'started_no_code',
        slice,
        `At ${slice.stage} and not updated since ${day(slice.updatedAt)}, and no pull request mentions it or ${tasks.length === 1 ? 'its task' : `any of its ${tasks.length} tasks`}.`,
      );
    }

    if (
      input.tasksComplete &&
      tasks.length > 0 &&
      stageIndex(slice.stage) < done &&
      tasks.every((t) => stageIndex(t.stage) >= done)
    ) {
      onSlice(
        'tasks_done_slice_open',
        slice,
        `${tasks.length === 1 ? 'Its 1 task is' : `All ${tasks.length} tasks are`} at ready-for-release or beyond, and the slice is at ${slice.stage}.`,
      );
    }

    if (slice.featureKey === null)
      onSlice('no_feature', slice, `The slice, at ${slice.stage}, names no feature.`);

    // Letters and digits only, so case, punctuation and spacing make no difference. A title with
    // neither says nothing, and two such are not "the same".
    const same = slice.title
      .slice(0, 2000)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '');
    if (same !== '') byTitle.set(same, [...(byTitle.get(same) ?? []), slice]);
  }

  for (const group of byTitle.values()) {
    if (group.length < 2) continue;
    for (const slice of group) {
      const others = group.filter((other) => other !== slice).map((other) => name(other.key));
      onSlice(
        'same_title',
        slice,
        `${many(others.length, 'other slice has', 'other slices have')} the same title, ignoring case, punctuation and spacing: ${named(others)}.`,
      );
    }
  }

  const byFeature = new Map<string, Slice[]>();
  for (const slice of slices) {
    if (slice.featureKey !== null)
      byFeature.set(slice.featureKey, [...(byFeature.get(slice.featureKey) ?? []), slice]);
  }
  for (const [key, its] of byFeature) {
    if (!its.every((slice) => idle.has(slice.key))) continue;
    const feature = featureByKey.get(key);
    const newest = its
      .map((slice) => slice.updatedAt as string)
      .sort()
      .at(-1) as string;
    add(
      'feature_all_idle',
      { key, title: feature?.title ?? '', url: feature?.url ?? null },
      // A feature has no stage or time of its own: it is as fresh as its freshest slice.
      { stage: null, updatedAt: newest, feature: null },
      `${its.length === 1 ? 'Its only slice in flight has' : `All ${its.length} of its slices in flight have`} not been updated for ${thresholds.noActivityDays} days or more (${named(its.map((slice) => name(slice.key)))}); the newest update was on ${day(newest)}.`,
    );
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
  const flight = await readFlight(deps, options.team);

  let search: PullSearch;
  if (!options.sourceControl) search = notSearched('off');
  else if (!deps.sourceControl) search = notSearched('not-configured');
  else {
    search = await searchPulls(
      deps.sourceControl,
      flight.slices,
      flight.tasksBySlice,
      options.budgetMs ?? DEFAULT_BUDGET_MS,
    );
  }

  const tasksComplete = !flight.problems.some((problem) => problem.code === 'too_many_tasks');
  const findings = findAuditFindings({
    slices: flight.slices,
    tasksBySlice: flight.tasksBySlice,
    featureByKey: flight.featureByKey,
    pullsByKey: search.byKey,
    searched: search.searched,
    tasksComplete,
    now,
    thresholds,
  });

  const notes = [...search.notes];
  const undated = flight.slices.filter((slice) => slice.updatedAt === null).length;
  if (undated > 0) {
    notes.push(
      `${many(undated, 'slice carries', 'slices carry')} no time of last update, so nothing is said about how long ${undated === 1 ? 'it has' : 'they have'} been quiet.`,
    );
  }
  if (!tasksComplete) {
    notes.push('The tracker cut the list of tasks short, so no slice is said to have all its tasks done.');
  }
  // What the tracker hid is part of what was not looked at.
  for (const problem of flight.problems) notes.push(problem.message);

  const counts = Object.fromEntries(AUDIT_KINDS.map((kind) => [kind, 0])) as AuditReport['counts'];
  for (const finding of findings) counts[finding.kind] += 1;
  return {
    asOf: now.toISOString(),
    searched: {
      team: options.team,
      slices: flight.slices.length,
      tasks: flight.tasks.length,
      features: flight.featureByKey.size,
      sourceControl: search.outcome,
      slicesSearched: search.searched.size,
      slicesNotSearched: flight.slices.length - search.searched.size,
      repos: search.repos,
      notes: notes.map((note) => plainLine(note, MAX_AUDIT_SENTENCE)).filter((note) => note !== ''),
      thresholds,
    },
    counts,
    findings,
  };
}
