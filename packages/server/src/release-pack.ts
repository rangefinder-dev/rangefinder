import { type Deps, isReleaseOwner, releaseSettings } from '@rangefinder-dev/compose';
import {
  brief,
  type Feature,
  flagStageMismatch,
  flagState,
  isTeamDone,
  MAX_DECISION_REASON,
  MAX_RELEASE_PACK_SLICES,
  type Proved,
  placeInRelease,
  proofGrid,
  provedIn,
  type ReleaseDecision,
  type ReleaseDefectLine,
  type ReleaseItem,
  type ReleasePackResponse,
  type ReleaseTicket,
  type ReleaseVersionsResponse,
  type Rung,
  type Slice,
  type SliceEvidence,
  type Task,
  type User,
  VERSION_ID,
} from '@rangefinder-dev/core';
import { isRef, isRepo, PortUnavailableError, type ReleaseTicketList } from '@rangefinder-dev/ports';
import {
  buildDocuments,
  keepDecision,
  type PackChanges,
  type PackPullRequest,
  type PackSlice,
  packHash,
  readDecisions,
  readEvidence,
} from '@rangefinder-dev/release';
import { z } from 'zod';
import { recordGate } from './gate-log.js';
import { ReleaseRequestError } from './proof.js';
import { compareSliceKeys, inBatches } from './slices.js';

/**
 * A release as whoever assembles it needs to see it: the tickets carrying its name in three
 * groups, its defects, and the three documents, made afresh on every read from the tracker and
 * source control. And the owner's decision, which is theirs: this records it, bound to exactly
 * what they were shown, and does nothing else. It does not mark the release released, switch a
 * flag, or move or close a ticket.
 */

const READS_AT_ONCE = 4;
const MAX_FEATURES = 20;
const MAX_REPOS = 20;
const REPOS_AT_ONCE = 3;
const MAX_KEYS = 200;
const MAX_DEFERRED = 50;
const MAX_COMPARISONS = 5;
const MAX_OTHER_NAMED = 10;

export const ReleaseDecisionRequestSchema = z.strictObject({
  decision: z.enum(['release', 'do-not-release']),
  reason: z.string().trim().min(1).max(MAX_DECISION_REASON),
  /** The pack the person was shown. It must still be the pack. */
  packHash: z.string().regex(/^[0-9a-f]{64}$/),
});

/** The releases to choose between. With no tracker that names any, the list is empty and says so. */
export async function listReleaseVersions(deps: Pick<Deps, 'releases'>): Promise<ReleaseVersionsResponse> {
  if (!deps.releases) return { versions: [], notes: ['There is no tracker here that names releases.'] };
  const { versions, notes } = await deps.releases.listVersions();
  return { versions, notes: notes.slice(0, 20).map((note) => brief(note, 600)) };
}

/** What was read of one slice: of the release itself, or the slice of a task that is in it alone. */
interface ReadSlice {
  slice: Slice;
  evidence: SliceEvidence | null;
  rung: Rung | null;
  proved: Proved;
  decisions: ReleaseDecision[];
}

/** `compare: owner/name base...head`, one to a line of the release's description. */
const COMPARE_LINE = /^\s*compare:\s*(\S+)\s+(\S+?)\.\.\.(\S+)\s*$/i;

async function changesOf(
  deps: Pick<Deps, 'sourceControl'>,
  list: ReleaseTicketList,
  tasks: readonly Task[],
): Promise<PackChanges> {
  const sourceControl = deps.sourceControl;
  if (!sourceControl) return { state: 'not-configured' };
  const notes: string[] = [];
  const inRelease = new Set(list.tickets.map((ticket) => ticket.key));
  const sliceKeys = new Set(
    list.tickets.filter((ticket) => ticket.kind === 'slice').map((ticket) => ticket.key),
  );
  // The repos the release's work is in: those of its tasks, and of the tasks of its slices.
  const named = [
    ...new Set(
      tasks
        .filter((task) => inRelease.has(task.key) || sliceKeys.has(task.sliceKey))
        .map((task) => task.repo)
        .filter((repo): repo is string => repo !== null),
    ),
  ];
  const repos = named.filter(isRepo).sort();
  if (repos.length < named.length) {
    notes.push(
      `${named.length - repos.length} repo name(s) on tasks are not of the form owner/name and were not searched.`,
    );
  }
  if (repos.length > MAX_REPOS) {
    notes.push(`The release's tasks name ${repos.length} repos; only the first ${MAX_REPOS} were searched.`);
    repos.length = MAX_REPOS;
  }
  const keys = [...inRelease].slice(0, MAX_KEYS);
  if (inRelease.size > keys.length) notes.push(`Only the first ${MAX_KEYS} tickets were searched for.`);
  const pullRequests: PackPullRequest[] = [];
  try {
    for (let i = 0; i < repos.length; i += REPOS_AT_ONCE) {
      const batch = repos.slice(i, i + REPOS_AT_ONCE);
      const found = await Promise.all(
        batch.map((repo) => sourceControl.findPullRequests(repo, { mentions: keys })),
      );
      found.forEach((matches, index) => {
        const repo = batch[index] as string;
        if (matches === null) {
          notes.push(
            `${repo} is not a repo Rangefinder is set up to read, so its pull requests are not listed.`,
          );
          return;
        }
        if (matches.truncated)
          notes.push(`${repo} has more pull requests than were searched; older ones may be missing.`);
        for (const { pullRequest, mentions } of matches.matches) {
          if (pullRequest.state !== 'merged') continue;
          pullRequests.push({
            repo: pullRequest.repo,
            number: pullRequest.number,
            title: pullRequest.title.slice(0, 300),
            mergeCommitSha: pullRequest.mergeCommitSha,
            tickets: mentions,
            url: null,
          });
        }
      });
    }
    const comparisons: Extract<PackChanges, { state: 'read' }>['comparisons'] = [];
    for (const line of list.version.description.split('\n')) {
      const match = COMPARE_LINE.exec(line);
      if (!match || comparisons.length >= MAX_COMPARISONS) continue;
      const [, repo = '', base = '', head = ''] = match;
      // What a release names is untrusted text: only a repo and refs that could be ones are asked about.
      if (!isRepo(repo) || !isRef(base) || !isRef(head)) continue;
      const result = sourceControl.compareRefs
        ? await sourceControl.compareRefs(repo, base, head)
        : undefined;
      comparisons.push({
        repo,
        base,
        head,
        result: result === undefined ? 'cannot-compare' : (result ?? 'not-found'),
      });
    }
    return { state: 'read', pullRequests, comparisons, notes };
  } catch (error) {
    // Source control being down costs the change log, and the change log says so.
    if (error instanceof PortUnavailableError && error.port === 'source-control')
      return { state: 'unavailable' };
    throw error;
  }
}

const defectLine = (
  ticket: Pick<ReleaseTicket, 'key' | 'title' | 'url' | 'stage' | 'priority' | 'urgent'>,
): ReleaseDefectLine => ({
  key: ticket.key,
  title: ticket.title.slice(0, 300),
  url: ticket.url,
  stage: ticket.stage,
  priority: ticket.priority,
  urgent: ticket.urgent,
});

interface Pack {
  response: ReleasePackResponse;
  /** The slices carrying the release, by key: where a decision is written. */
  sliceKeys: string[];
  cut: boolean;
}

async function packOf(deps: Deps, versionId: string, user: User): Promise<Pack> {
  const { tracker, releases, flags, config } = deps;
  if (!releases || !VERSION_ID.test(versionId)) throw new ReleaseRequestError('release_not_found', 404);
  const list = await releases.listTickets(versionId);
  if (!list) throw new ReleaseRequestError('release_not_found', 404);
  const settings = releaseSettings(config);
  const notes: string[] = [];
  if (list.cut)
    notes.push(
      `The release holds more tickets than are read: only the first ${list.tickets.length} are here.`,
    );

  const sliceTickets = list.tickets.filter((ticket) => ticket.kind === 'slice');
  const sliceKeys = sliceTickets.map((ticket) => ticket.key);
  const inRelease = new Set(sliceKeys);
  const loneTasks = list.tickets.filter(
    (ticket) => ticket.kind === 'task' && (ticket.parentKey === null || !inRelease.has(ticket.parentKey)),
  );
  const others = list.tickets.filter((ticket) => ticket.kind === 'other');
  if (others.length > 0) {
    const names = others.slice(0, MAX_OTHER_NAMED).map((ticket) => ticket.key);
    notes.push(
      `${others.length} ticket${others.length === 1 ? ' is' : 's are'} of a type Rangefinder reads as neither a slice, a task nor a defect, and ${others.length === 1 ? 'is' : 'are'} in no group: ${names.join(', ')}${others.length > names.length ? ' and more' : ''}.`,
    );
  }

  // The slices to read in full: those of the release first, then the slices of its lone tasks.
  const wanted = [
    ...new Set([...sliceKeys, ...loneTasks.flatMap((task) => (task.parentKey ? [task.parentKey] : []))]),
  ];
  const toRead = wanted.slice(0, MAX_RELEASE_PACK_SLICES);
  if (wanted.length > toRead.length) {
    notes.push(
      `Only ${MAX_RELEASE_PACK_SLICES} slices of a release are read in full: ${wanted.length - toRead.length} more were not read, and what is said of them is that their proof could not be read.`,
    );
  }
  const read = new Map<string, ReadSlice>();
  await inBatches(toRead, READS_AT_ONCE, async (key) => {
    const slice = await tracker.getSlice(key);
    if (!slice) return;
    const [evidence, reading, decisions] = await Promise.all([
      readEvidence(tracker, key),
      flags ? flags.read(key) : null,
      inRelease.has(key) ? readDecisions(tracker, key) : [],
    ]);
    read.set(key, {
      slice,
      evidence,
      rung: reading ? (flagState(reading.steps)?.rung ?? null) : null,
      proved: provedIn(slice.examples, evidence, settings.proveIn, settings.flagLevel),
      decisions,
    });
  });
  const taskList = await tracker.listTasksFor([...read.keys()]);
  const featureKeys = [
    ...new Set([...read.values()].flatMap(({ slice }) => (slice.featureKey ? [slice.featureKey] : []))),
  ];
  // A feature's title only groups the release notes: one that cannot be read costs the grouping.
  const features = await inBatches(featureKeys.slice(0, MAX_FEATURES), READS_AT_ONCE, (key) =>
    tracker.getFeature(key).catch(() => null),
  );
  const featureOf = new Map(features.filter((f): f is Feature => f !== null).map((f) => [f.key, f.title]));

  const items: ReleaseItem[] = [];
  for (const ticket of [...sliceTickets, ...loneTasks].sort((a, b) => compareSliceKeys(a.key, b.key))) {
    const isSlice = ticket.kind === 'slice';
    const held = read.get(isSlice ? ticket.key : (ticket.parentKey ?? ''));
    const placed = placeInRelease({
      kind: isSlice ? 'slice' : 'task',
      level: settings.flagLevel,
      dark: ticket.dark,
      rung: held?.rung ?? null,
      proved: held?.proved ?? null,
      sliceKey: isSlice ? null : ticket.parentKey,
    });
    items.push({
      key: ticket.key,
      kind: isSlice ? 'slice' : 'task',
      title: ticket.title.slice(0, 300),
      url: ticket.url,
      stage: ticket.stage,
      sliceKey: isSlice ? null : ticket.parentKey,
      feature: held?.slice.featureKey ? (featureOf.get(held.slice.featureKey)?.slice(0, 300) ?? null) : null,
      dark: ticket.dark,
      darkTasks: isSlice
        ? list.tickets
            .filter((one) => one.kind === 'task' && one.parentKey === ticket.key && one.dark)
            .map((one) => one.key)
            .slice(0, 100)
        : [],
      group: placed.group,
      reason: placed.reason.slice(0, 1200),
      proved: isSlice ? (held?.proved ?? null) : null,
      rung: held?.rung ?? null,
      mismatch:
        isSlice && held && ticket.stage
          ? flagStageMismatch(ticket.stage, held.rung ? { rung: held.rung } : null)
          : null,
    });
  }

  const inVersion = new Set(list.tickets.map((ticket) => ticket.key));
  const defectTickets = list.tickets.filter((ticket) => ticket.kind === 'defect');
  const done = (ticket: ReleaseTicket) => ticket.stage !== null && isTeamDone(ticket.stage);
  const known = tracker.listDefects !== undefined;
  const everyOpen = known
    ? ((await tracker.listDefects?.({}))?.defects ?? []).filter(
        (defect) => !inVersion.has(defect.key) && !isTeamDone(defect.stage),
      )
    : [];
  everyOpen.sort((a, b) => Number(b.urgent) - Number(a.urgent) || compareSliceKeys(a.key, b.key));
  const defects = {
    fixed: defectTickets.filter(done).map(defectLine),
    open: defectTickets.filter((ticket) => !done(ticket)).map(defectLine),
    deferred: everyOpen.slice(0, MAX_DEFERRED).map(defectLine),
    deferredNotListed: Math.max(0, everyOpen.length - MAX_DEFERRED),
    known,
  };

  const packSlices: PackSlice[] = sliceKeys.flatMap((key) => {
    const held = read.get(key);
    if (!held) return [];
    return [
      {
        key,
        title: held.slice.title,
        intent: held.slice.intent,
        examples: held.slice.examples.length,
        hashes: Object.fromEntries(held.slice.examples.map((example) => [example.id, example.hash])),
        evidence: held.evidence,
        grid: proofGrid(held.slice.examples.slice(0, 200), held.evidence, settings.environments),
      },
    ];
  });
  const changedAfterProof = sliceKeys.flatMap((key) => {
    const held = read.get(key);
    if (!held) return [];
    const now = new Map(held.slice.examples.map((example) => [example.id, example.hash]));
    const examples = [
      ...new Set(
        (held.evidence?.entries ?? [])
          .filter((entry) => now.has(entry.exampleId) && now.get(entry.exampleId) !== entry.exampleHash)
          .map((entry) => entry.exampleId),
      ),
    ];
    return examples.length > 0
      ? [{ key, title: held.slice.title.slice(0, 300), examples: examples.slice(0, 200) }]
      : [];
  });

  const changes = await changesOf(deps, list, taskList.tasks);
  const documents = buildDocuments({
    version: list.version,
    flagLevel: settings.flagLevel,
    proveIn: settings.proveIn,
    environments: settings.environments,
    darkLabel: settings.darkLabel,
    items,
    slices: packSlices,
    defects,
    changes,
    notes,
  });
  const tickets = list.tickets.map((ticket) => ticket.key);
  const hash = packHash(list.version, tickets, documents);

  // The newest decision any slice of the release holds for it. One recorded before a ticket joined
  // is still on the tickets that were there.
  const newest = [...read.values()]
    .flatMap((held) => held.decisions)
    .filter((decision) => decision.versionId === list.version.id)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))[0];

  const whyNot = !isReleaseOwner(config, user)
    ? 'Only a release owner records the decision: the addresses in release.owners in the config file.'
    : deps.trackerWriter === null
      ? 'Writing to the tracker is switched off, so a decision cannot be kept.'
      : sliceKeys.length === 0
        ? 'No slice carries this release, so there is nowhere to keep a decision.'
        : sliceKeys.length > MAX_RELEASE_PACK_SLICES
          ? `The release has more than ${MAX_RELEASE_PACK_SLICES} slices, which is more than a decision is written on: it would rest on slices that were not read.`
          : list.cut
            ? 'The release holds more tickets than were read, so a decision would rest on a pack that is not whole.'
            : null;

  return {
    sliceKeys,
    cut: list.cut,
    response: {
      version: list.version,
      flagLevel: settings.flagLevel,
      proveIn: settings.proveIn,
      darkLabel: settings.darkLabel,
      items,
      defects,
      changedAfterProof,
      documents,
      hash,
      tickets,
      decision: newest ? { ...newest, current: newest.packHash === hash } : null,
      canDecide: whyNot === null,
      whyNot,
      notes: notes.slice(0, 40),
    },
  };
}

/** The release as it stands now. Reads only. */
export async function buildReleasePack(
  deps: Deps,
  versionId: string,
  user: User,
): Promise<ReleasePackResponse> {
  return (await packOf(deps, versionId, user)).response;
}

/**
 * The owner's decision on a release: "release" or "do not release", with a reason. Only a listed
 * owner may record one, and only for the pack they were shown: the pack is made again here, and
 * when its hash is not the one sent, nothing is recorded. It is written on each slice of the
 * release and in each slice's gate log, and that is all that happens.
 */
export async function recordReleaseDecision(
  deps: Deps,
  versionId: string,
  request: z.infer<typeof ReleaseDecisionRequestSchema>,
  actor: User,
): Promise<ReleasePackResponse> {
  if (!isReleaseOwner(deps.config, actor)) throw new ReleaseRequestError('not_release_owner', 403);
  const writer = deps.trackerWriter;
  if (!writer) throw new ReleaseRequestError('writes_off', 409);
  const pack = await packOf(deps, versionId, actor);
  if (pack.response.whyNot !== null)
    throw new ReleaseRequestError('release_too_big', 409, pack.response.whyNot);
  if (pack.response.hash !== request.packHash) throw new ReleaseRequestError('pack_changed', 409);
  const decision: ReleaseDecision = {
    release: pack.response.version.name,
    versionId: pack.response.version.id,
    decision: request.decision,
    reason: request.reason,
    by: brief(actor.name, 80) || 'a signed-in person',
    email: actor.email,
    at: deps.clock.now().toISOString(),
    packHash: pack.response.hash,
    tickets: pack.response.tickets,
  };
  const words = `Release ${brief(decision.release, 80)}: decided ${request.decision === 'release' ? 'to release' : 'not to release'}, on pack ${decision.packHash.slice(0, 12)}`;
  const written = await inBatches(pack.sliceKeys, READS_AT_ONCE, async (key) => {
    const kept = await keepDecision({ tracker: deps.tracker, writer }, key, decision, actor).catch(
      (error: unknown) => {
        if (error instanceof PortUnavailableError) return false;
        throw error;
      },
    );
    if (kept) await recordGate(deps, key, words, actor);
    return kept;
  });
  const count = written.filter(Boolean).length;
  if (count < pack.sliceKeys.length) {
    throw new ReleaseRequestError(
      'decision_partly_recorded',
      502,
      `The decision was recorded on ${count} of the ${pack.sliceKeys.length} slices of the release. Record it again.`,
    );
  }
  return (await packOf(deps, versionId, actor)).response;
}

/** How many slices of the Release board have their flag read for its marks. */
const MAX_MARK_READS = 30;

export interface ReleaseMarks {
  /** The slices and tasks on the Release board that carry the dark label. */
  dark: string[];
  /** Where status and flag disagree. */
  mismatches: Array<{ key: string; message: string }>;
  notes: string[];
}

/**
 * What the Release board adds to its cards when the release module is on: which carry the dark
 * label, and where a slice's stage and its flag disagree. It is detail: whatever cannot be read
 * is left out and said, and the board is never held up for it.
 */
export async function readReleaseMarks(
  deps: Pick<Deps, 'tracker' | 'releases' | 'flags' | 'config'>,
  slices: ReadonlyArray<{ key: string; stage: Slice['stage']; tasks: readonly string[] }>,
): Promise<ReleaseMarks> {
  const notes: string[] = [];
  let dark: string[] = [];
  const mismatches: ReleaseMarks['mismatches'] = [];
  try {
    if (deps.releases)
      dark = await deps.releases.darkAmong(slices.flatMap((slice) => [slice.key, ...slice.tasks]));
    const flags = deps.flags;
    if (flags) {
      const asked = slices.slice(0, MAX_MARK_READS);
      if (slices.length > asked.length)
        notes.push(`The flags of ${slices.length - asked.length} slices were not read.`);
      const readings = await inBatches(asked, READS_AT_ONCE, (slice) => flags.read(slice.key));
      asked.forEach((slice, index) => {
        const message = flagStageMismatch(slice.stage, flagState(readings[index]?.steps ?? []));
        if (message) mismatches.push({ key: slice.key, message });
      });
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push('The tracker could not be asked about dark labels and flags.');
  }
  return { dark, mismatches, notes };
}
