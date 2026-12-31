import { type Deps, isReleaseOwner, releaseSettings } from '@rangefinder-dev/compose';
import {
  answersDecision,
  brief,
  commentCounts,
  type DocumentsBySubject,
  type Feature,
  type FlagServiceView,
  flagState,
  type GateAnswer,
  GateIdSchema,
  isReleased,
  isTeamDone,
  MAX_BROKEN_GATES,
  MAX_DECISION_REASON,
  MAX_DECISIONS_KEPT,
  MAX_DEFECT_RELEASE_NAME,
  MAX_GATE_ANSWERS,
  MAX_GATE_COMMENT,
  MAX_RELEASE_PACK_SLICES,
  MAX_RELEASE_ROW_KEYS,
  type MergeState,
  type Proved,
  placeInRelease,
  proofGrid,
  provedIn,
  provedOnlyAgainstStandIn,
  RELEASE_DRAWN_FROM,
  RELEASE_ROWS,
  type ReleaseBoardRow,
  type ReleaseDecision,
  type ReleaseDecisionShown,
  type ReleaseDefectLine,
  type ReleaseDocuments,
  type ReleaseItem,
  type ReleaseOpenDefects,
  type ReleasePackResponse,
  type ReleaseTicket,
  type ReleaseVersion,
  type ReleaseVersionsResponse,
  type Rung,
  releaseDecisionGateCommentLine,
  releaseIsOut,
  type Slice,
  type SliceEvidence,
  type SliceFlagName,
  stoodAgainst,
  type Task,
  type User,
  VERSION_ID,
} from '@rangefinder-dev/core';
import {
  isRef,
  isRepo,
  NoteNotKeptError,
  NoteOfAnotherError,
  NoteUnreadableError,
  notesOnce,
  PortUnavailableError,
  type ReleaseTicketList,
  SliceStoriesRefusedError,
} from '@rangefinder-dev/ports';
import {
  buildDocuments,
  DecisionNoteFullError,
  documentHash,
  keepDecision,
  keepGateAnswer,
  type PackChanges,
  type PackInput,
  type PackPullRequest,
  type PackSlice,
  packHash,
  readDecisions,
  readEvidence,
  readGateAnswers,
  releaseNotesFor,
} from '@rangefinder-dev/release';
import { readSpecification, SPEC_MARKER } from '@rangefinder-dev/specify';
import { z } from 'zod';
import { defectsUnreadable, openReleaseDefects, readBoardDefects } from './defects.js';
import { readFlagName } from './flag-name.js';
import { flagServiceView } from './flag-service-view.js';
import { gateAnswersGone, gateAnswersLetGo, recordGate, sayBeside } from './gate-log.js';
import {
  type HealthSaid,
  type HealthSignalsList,
  healthSignalsList,
  healthSignalsState,
  releaseHealthGate,
} from './health-signals.js';
import { evidenceNotes, ReleaseRequestError, releaseMarkers, releaseNotesOnce } from './proof.js';
import { type FlagView, readFlagView, rungHeldAgainst, stageAgainstFlag } from './release-flags.js';
import { forgetReleaseList, releaseNeededByOf } from './release-records.js';
import { compareSliceKeys, inBatches } from './slices.js';

/**
 * A release as whoever assembles it needs to see it: the tickets carrying its name in three
 * groups, its defects, and the three documents, made from the tracker and source control. And the
 * owner's decision, which is theirs: this records it, bound to exactly what they were shown, and
 * does nothing else. It does not mark the release released, switch a flag, or move or close a
 * ticket.
 *
 * What it costs. One search for the release's tickets; for each slice read in full (at most 30),
 * one read of the slice and ONE reading of its comments for every note; one search for their
 * tasks; one read per feature; one search for open defects; one search of pull requests per repo
 * and one request per `compare:` line. A pack is held for a few seconds, so that a page, its
 * reload and a decision made from it do not each pay that again, and is dropped the moment
 * anything is recorded through Rangefinder.
 */

const READS_AT_ONCE = 4;
const MAX_FEATURES = 20;
const MAX_REPOS = 20;
const REPOS_AT_ONCE = 3;
const MAX_KEYS = 200;
const MAX_DEFERRED = 50;
const MAX_COMPARISONS = 5;
const MAX_OTHER_NAMED = 10;
const MAX_DECISIONS_SHOWN = 10;
/** How long a pack is held, unless a caller says otherwise. */
export const PACK_KEPT_MS = 5_000;

export const ReleaseDecisionRequestSchema = z.strictObject({
  decision: z.enum(['release', 'do-not-release']),
  reason: z.string().trim().min(1).max(MAX_DECISION_REASON),
  /** The pack the person was shown. It must still be the pack. */
  packHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The person's words for the gates the decision breaks, when it was asked for them. */
  comment: z.string().max(MAX_GATE_COMMENT).optional(),
  /** The gates the comment answers, by id. */
  gates: z.array(GateIdSchema).max(MAX_BROKEN_GATES).optional(),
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
  audience: string | null;
  /** Null when the proof for the environment that matters could not be read. */
  proved: Proved | null;
  /** With an environment map: the examples proved only against a stand-in. */
  standInOnly?: string[];
  /** The flag's one name, where it could be read. */
  flagName?: SliceFlagName;
  /** What the flag service says of the flag, beside the record. Only with a flag service. */
  flagService?: FlagServiceView;
  decisions: ReleaseDecision[];
  /** The gate answers kept beside them: the comment given with a decision that broke a gate. */
  answers: GateAnswer[];
}

/** `compare: owner/name base...head`, one to a line of the release's description. */
const COMPARE_LINE = /^\s*compare:\s*(.*)$/i;
const COMPARE_ARGS = /^(\S+)\s+(\S+?)\.\.\.(\S+)$/;

interface Changes {
  changes: PackChanges;
  /** For each ticket of the release a pull request mentions: its pull requests, and which are open. */
  pulls: Map<string, { merged: string[]; open: string[] }>;
  /** Why merge state is not known for a ticket nothing was found for. */
  unknownWhy: string;
}

async function changesOf(
  deps: Pick<Deps, 'sourceControl'>,
  list: ReleaseTicketList,
  tasks: readonly Task[],
  /** The slices carrying the release, by the key each is shown under: not always a ticket of it. */
  releaseSlices: ReadonlySet<string>,
): Promise<Changes> {
  const pulls: Changes['pulls'] = new Map();
  const sourceControl = deps.sourceControl;
  if (!sourceControl) {
    return { changes: { state: 'not-configured' }, pulls, unknownWhy: 'source control is not configured' };
  }
  const notes: string[] = [];
  const inRelease = new Set(list.tickets.map((ticket) => ticket.key));
  const sliceKeys = new Set([
    ...list.tickets.filter((ticket) => ticket.kind === 'slice').map((ticket) => ticket.key),
    ...releaseSlices,
  ]);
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
          // One closed without merging is evidence of nothing: it is left out.
          if (pullRequest.state === 'closed') continue;
          const name = `${pullRequest.repo} #${pullRequest.number}`;
          for (const key of mentions) {
            const held = pulls.get(key) ?? { merged: [], open: [] };
            held[pullRequest.state === 'merged' ? 'merged' : 'open'].push(name);
            pulls.set(key, held);
          }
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
  } catch (error) {
    // Source control being down costs the change log, and the change log says so.
    if (error instanceof PortUnavailableError && error.port === 'source-control') {
      return {
        changes: { state: 'unavailable' },
        pulls: new Map(),
        unknownWhy: 'source control could not be reached',
      };
    }
    throw error;
  }

  const comparisons: Extract<PackChanges, { state: 'read' }>['comparisons'] = [];
  let unreadable = 0;
  let dropped = 0;
  for (const line of list.version.description.split('\n')) {
    const said = COMPARE_LINE.exec(line);
    if (!said) continue;
    const match = COMPARE_ARGS.exec((said[1] ?? '').trim());
    const [, repo = '', base = '', head = ''] = match ?? [];
    // What a release names is untrusted text: only a repo and refs that could be ones are asked
    // about. A line that cannot be read uses up no place: it is counted, and said.
    if (!match || !isRepo(repo) || !isRef(base) || !isRef(head)) {
      unreadable += 1;
      continue;
    }
    if (comparisons.length >= MAX_COMPARISONS) {
      dropped += 1;
      continue;
    }
    if (!sourceControl.compareRefs) {
      comparisons.push({ repo, base, head, result: 'cannot-compare' });
      continue;
    }
    try {
      comparisons.push({
        repo,
        base,
        head,
        result: (await sourceControl.compareRefs(repo, base, head)) ?? 'not-found',
      });
    } catch (error) {
      // One comparison that is slow or fails costs that comparison, never the rest of the log.
      if (!(error instanceof PortUnavailableError)) throw error;
      comparisons.push({ repo, base, head, result: 'unavailable' });
    }
  }
  if (unreadable > 0) {
    notes.push(
      `${unreadable} compare line${unreadable === 1 ? '' : 's'} in the release's description could not be read as "compare: owner/name base...head" and ${unreadable === 1 ? 'was' : 'were'} passed over.`,
    );
  }
  if (dropped > 0) {
    notes.push(
      `${dropped} more compare line${dropped === 1 ? ' was' : 's were'} not read: at most ${MAX_COMPARISONS} are.`,
    );
  }
  return {
    changes: { state: 'read', pullRequests, comparisons, notes },
    pulls,
    unknownWhy: 'no pull request mentions it in the repos its tasks name',
  };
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

/** Why a decision is not written on a story ticket of the release that no slice can be read for. */
const LEFT_OUT_WHY =
  'It is not among the stories that are read (outside tracker.scope, or in a status that is left out) and no note says which slice it is a story of, so there is no story a decision for it can be kept on.';

const listOf = (keys: readonly string[]): string =>
  keys.length <= 1 ? (keys[0] ?? '') : `${keys.slice(0, -1).join(', ')} and ${keys.at(-1)}`;

/**
 * What a slice shown from several stories is to a release, in a sentence or two: which of its
 * stories carry the release and which do not, and where the dark label is on some of them only.
 */
function storiesSaid(
  all: ReadonlyArray<{ key: string; inRelease: boolean; dark: boolean | null; left?: boolean }>,
): string {
  const gone = all.filter((story) => story.left === true).map((story) => story.key);
  const stories = all.filter((story) => story.left !== true);
  const inIt = stories.filter((story) => story.inRelease);
  const notIn = stories.filter((story) => !story.inRelease).map((story) => story.key);
  const said: string[] = [];
  said.push(
    notIn.length === 0
      ? `All ${stories.length} of its stories carry this release (${listOf(inIt.map((story) => story.key))}).`
      : `Of its ${stories.length} stories, ${listOf(inIt.map((story) => story.key))} ${inIt.length === 1 ? 'carries' : 'carry'} this release; ${listOf(notIn)} ${notIn.length === 1 ? 'does' : 'do'} not.`,
  );
  const dark = inIt.filter((story) => story.dark === true).map((story) => story.key);
  const notDark = inIt.filter((story) => story.dark !== true).map((story) => story.key);
  if (dark.length > 0 && notDark.length > 0) {
    said.push(
      `${listOf(dark)} ${dark.length === 1 ? 'carries' : 'carry'} the dark label and ${listOf(notDark)} ${notDark.length === 1 ? 'does' : 'do'} not: the slice is counted as dark only when every one of its stories in the release is.`,
    );
  }
  if (gone.length > 0) {
    said.push(
      `${listOf(gone)} ${gone.length === 1 ? 'carries' : 'carry'} this release and ${gone.length === 1 ? 'is' : 'are'} no longer shown as part of this slice (out of scope, or in a status that is left out): ${gone.length === 1 ? 'it is' : 'they are'} counted here, with ${gone.length === 1 ? 'its' : 'their'} slice.`,
    );
  }
  return said.join(' ');
}

/** A pack as it is for everyone: what the person asking may do is added per person. */
interface Pack {
  response: Omit<ReleasePackResponse, 'canDecide' | 'whyNot'>;
  /** The slices carrying the release, by key: where a decision is written. */
  sliceKeys: string[];
  /** Story tickets of the release that no slice can be read for: a decision cannot be kept on them. */
  apart: string[];
  cut: boolean;
  /**
   * Whether each slice of the release has health signals, for those read in full, with Specify
   * on. Beside the response and no part of it: it is in no hash and changes no decision.
   */
  health: HealthSaid[];
  /** How many slices of the release were not read in full, so not looked at for health signals. */
  healthNotLookedAt: number;
}

/** The decisions held for this release across its slices: each with how many slices hold it. */
function decisionsShown(
  held: ReadonlyArray<readonly ReleaseDecision[]>,
  versionId: string,
  hash: string,
  of: number,
  /** Every gate answer read on the release's slices: a decision is shown with the one given with it. */
  answers: readonly GateAnswer[] = [],
): ReleaseDecisionShown[] {
  const found = new Map<string, { decision: ReleaseDecision; slices: number }>();
  for (const decisions of held) {
    // Whether one has been replaced is worked out below, across every slice of the release.
    for (const { replaced: _mark, ...decision } of decisions) {
      if (decision.versionId !== versionId) continue;
      const identity = JSON.stringify([
        decision.at,
        decision.email,
        decision.decision,
        decision.packHash,
        decision.reason,
      ]);
      const seen = found.get(identity);
      if (seen) seen.slices += 1;
      else found.set(identity, { decision, slices: 1 });
    }
  }
  // Newest first; of two made at the same instant, the one read later is the newer.
  const newestFirst = [...found.values()]
    .reverse()
    .sort((a, b) => (a.decision.at < b.decision.at ? 1 : a.decision.at > b.decision.at ? -1 : 0));
  return newestFirst.slice(0, MAX_DECISIONS_SHOWN).map(({ decision, slices }, place) => {
    const samePack = decision.packHash === hash;
    // A decision is never removed to make way for another: one the same person has since
    // replaced is still shown, as it was made, and says so.
    const replaced = newestFirst
      .slice(0, place)
      .some((later) => later.decision.email.toLowerCase() === decision.email.toLowerCase());
    // Only the newest can be current, and never while some slice of the release does not hold
    // it (it is then partly recorded) or while it is of another pack.
    const answer = answers.find((one) => answersDecision(one, decision));
    return {
      ...decision,
      ...(replaced ? { replaced: true as const } : {}),
      ...(answer
        ? { gateComment: { comment: answer.comment, gates: answer.gates, slices: answer.slices } }
        : {}),
      samePack,
      slices,
      of,
      current: place === 0 && samePack && slices === of,
    };
  });
}

async function buildPack(deps: Deps, versionId: string): Promise<Pack> {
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
  // The tickets of the slice type carrying the release. Where the tracker shows several stories
  // as one slice, more than one of them may be one slice: they are folded together below, once
  // each has been read and says which slice it is.
  const storyKeys = sliceTickets.map((ticket) => ticket.key);
  const inRelease = new Set(storyKeys);
  // Tasks whose own parent does not carry the release. Whether their slice does is known once
  // the parent has been read: it may be a story of a slice another of whose stories is here.
  const strayTasks = list.tickets.filter(
    (ticket) => ticket.kind === 'task' && (ticket.parentKey === null || !inRelease.has(ticket.parentKey)),
  );
  const others = list.tickets.filter((ticket) => ticket.kind === 'other');
  if (others.length > 0) {
    const names = others.slice(0, MAX_OTHER_NAMED).map((ticket) => ticket.key);
    notes.push(
      `${others.length} ticket${others.length === 1 ? ' is' : 's are'} of a type Rangefinder reads as neither a slice, a task nor a defect, and ${others.length === 1 ? 'is' : 'are'} in no group: ${names.join(', ')}${others.length > names.length ? ' and more' : ''}.`,
    );
  }

  // Folded first, in one reading of the stories: which slice each story ticket is, and each
  // stray task's parent. A tracker that shows every ticket as it is has no such reading, and
  // then every ticket is its own slice, as it always was.
  const parents = [...new Set(strayTasks.flatMap((task) => (task.parentKey ? [task.parentKey] : [])))];
  const asked = [
    ...sliceTickets.map((ticket) => ({ key: ticket.key, title: ticket.title })),
    ...parents.filter((parent) => !inRelease.has(parent)).map((parent) => ({ key: parent, title: '' })),
  ];
  const answered = tracker.slicesOf ? await tracker.slicesOf(asked) : asked.map((ticket) => ticket.key);
  const sliceOf = new Map(asked.map((ticket, at) => [ticket.key, answered[at] ?? null]));
  /** The story tickets of the release that no slice can be read for: nothing is read from them or kept on them. */
  const apart = sliceTickets.filter((ticket) => sliceOf.get(ticket.key) === null).map((ticket) => ticket.key);
  /** The key of the slice a ticket of the slice type is, or is a story of. Itself when that is not known. */
  const sliceKeyOf = (ticketKey: string): string => sliceOf.get(ticketKey) ?? ticketKey;
  // The slices carrying the release, each once, in the order of their first ticket: where a
  // decision is written, and what the pack's documents are made from. A story no slice can be
  // read for is none of them.
  const sliceKeys = [...new Set(storyKeys.filter((key) => sliceOf.get(key) !== null).map(sliceKeyOf))];
  const releaseSlices = new Set(sliceKeys);
  if (apart.length > 0) {
    const named = `${apart.slice(0, 10).join(', ')}${apart.length > 10 ? ' and more' : ''}`;
    notes.push(
      sliceKeys.length > 0
        ? `A decision is written on ${sliceKeys.length} slice${sliceKeys.length === 1 ? '' : 's'} of this release and not on ${named}: ${LEFT_OUT_WHY} Nothing kept there can be read either.`
        : `${named} ${apart.length === 1 ? 'carries' : 'carry'} this release and cannot hold a note. ${LEFT_OUT_WHY}`,
    );
  }
  // A task is on its own only when no story of its slice carries the release.
  const loneTasks = strayTasks.filter(
    (ticket) => ticket.parentKey === null || !releaseSlices.has(sliceKeyOf(ticket.parentKey)),
  );
  // The slices to read in full: those of the release first, then the slices of its lone tasks.
  // Each is read once, under the key it is shown under, however many of its stories are here.
  const wanted = [
    ...new Set([
      ...sliceKeys,
      ...loneTasks.flatMap((task) => (task.parentKey ? [sliceKeyOf(task.parentKey)] : [])),
    ]),
  ];
  const toRead = wanted.slice(0, MAX_RELEASE_PACK_SLICES);
  if (wanted.length > toRead.length) {
    notes.push(
      `Only ${MAX_RELEASE_PACK_SLICES} slices of a release are read in full: ${wanted.length - toRead.length} more were not read, and what is said of them is that their proof could not be read.`,
    );
  }
  // Each slice's tickets are read once for all of its notes: its proof, its flag and its decisions.
  // With Specify on its specification too, for the health signals: the same one listing.
  const specify = config.modules.specify === true;
  const notesReader = specify
    ? notesOnce(deps.tracker, [...releaseMarkers(settings.environments), SPEC_MARKER])
    : releaseNotesOnce(deps);
  const health: HealthSaid[] = [];
  const now = deps.clock.now();
  const slicesToRead = new Map<string, Slice>();
  await inBatches(toRead, READS_AT_ONCE, async (key) => {
    const slice = await tracker.getSlice(key);
    if (slice && !slicesToRead.has(slice.key)) slicesToRead.set(slice.key, slice);
  });
  const read = new Map<string, ReadSlice>();
  // Whether the flag service could not be asked for some slice: said once, below.
  let serviceDown = false;
  // Stand-in or real, by the environment map: advice beside each slice, and no part of the pack.
  const map = deps.config.systems?.environmentMap;
  // The notes of a slice are read once, however many of its stories carry the release.
  await inBatches([...slicesToRead], READS_AT_ONCE, async ([key, slice]) => {
    const [evidence, reading, decisions, specification, answers, named] = await Promise.all([
      readEvidence(notesReader, key, settings.environments, now),
      flags ? flags.read(key, notesReader) : null,
      releaseSlices.has(key) ? readDecisions(notesReader, key) : { decisions: [], unreadable: false },
      // Without the decision log, which is another note: only the specification's own.
      specify && releaseSlices.has(key) ? readSpecification(notesReader, key, { history: false }) : null,
      // The gate answers beside the decisions, from the same listing. One that cannot be read
      // shows no comment; the decision is shown all the same.
      releaseSlices.has(key) ? readGateAnswers(notesReader, key) : null,
      // The flag's one name, from the same reading of the ticket's notes. Detail: never the pack's cost.
      readFlagName(notesReader, slice).catch((error: unknown) => {
        if (!(error instanceof PortUnavailableError)) throw error;
        return null;
      }),
    ]);
    if (answers?.unreadable === true) {
      notes.push(
        `${key}: there is a note of gate answers that could not be read, so a comment given with a decision may not be shown.`,
      );
    }
    if ((answers?.dropped ?? 0) > 0) {
      notes.push(`${key}: ${gateAnswersGone(answers?.dropped ?? 0, MAX_GATE_ANSWERS)}`);
    }
    if (specification !== null) health.push(healthSignalsState(key, specification, slice));
    for (const note of evidenceNotes(evidence)) notes.push(`${key}: ${note}`);
    if (reading?.unreadable === true) {
      notes.push(
        `${key}: there is a record of its flag that could not be read, so where the flag stands is not known.`,
      );
    }
    if (decisions.unreadable) {
      notes.push(`${key}: there is a decision note that could not be read; any decision in it is not shown.`);
    }
    for (const on of (reading?.damagedOn ?? []).slice(0, 3)) {
      notes.push(
        `${key}: a record of its flag on ${brief(on, 60)} could not be read; the steps on its other stories are used.`,
      );
    }
    const spoiled = 'damaged' in decisions ? (decisions.damaged ?? []) : [];
    for (const one of spoiled.slice(0, 3)) {
      notes.push(
        `${key}: a decision note on ${brief(one.on, 60)} could not be read; the decisions on its other stories are shown.`,
      );
    }
    const dropped = 'dropped' in decisions ? (decisions.dropped ?? 0) : 0;
    if (dropped > 0) {
      notes.push(
        `${key}: ${dropped} older release decision${dropped === 1 ? ' is' : 's are'} no longer kept on this slice. Its note holds the newest ${MAX_DECISIONS_KEPT}, and every decision on the pack in hand.`,
      );
    }
    const state = reading ? flagState(reading.steps) : null;
    // What the flag service says, beside the record and never in place of it. Detail: never the pack's cost.
    const service = await flagServiceView(deps, named?.said.name ?? null, state);
    if (service?.status === 'unavailable') serviceDown = true;
    read.set(key, {
      slice,
      evidence: evidence.evidence,
      rung: state?.rung ?? null,
      audience: state?.audience ?? null,
      // Proof that is there and cannot be read is not "no proof": it is not known.
      proved: evidence.unreadable.includes(settings.proveIn)
        ? null
        : provedIn(slice.examples, evidence.evidence, settings.proveIn, settings.flagLevel),
      ...(map
        ? {
            standInOnly: provedOnlyAgainstStandIn(
              proofGrid(
                slice.examples.slice(0, 200),
                evidence.evidence,
                settings.environments,
                settings.flagLevel,
              ),
              map,
              evidence.unreadable,
            ),
          }
        : {}),
      ...(named ? { flagName: named.said } : {}),
      ...(service ? { flagService: service } : {}),
      decisions: decisions.decisions,
      answers: answers?.answers ?? [],
    });
  });
  if (serviceDown) {
    notes.push(
      `${deps.flagService?.name ?? 'The flag service'} could not be asked for some slices, so what it says of their flags is not shown. The records on the slices are unchanged.`,
    );
  }
  const taskList = await tracker.listTasksFor([...read.keys()]);
  // A slice held by a release is checked against that release's flag, not its own.
  const flagView = await readFlagView(deps, [...read.keys()]);
  for (const problem of flagView.problems.slice(0, 3)) notes.push(problem);
  const featureKeys = [
    ...new Set([...read.values()].flatMap(({ slice }) => (slice.featureKey ? [slice.featureKey] : []))),
  ];
  // A feature's title only groups the release notes: one that cannot be read costs the grouping.
  const features = await inBatches(featureKeys.slice(0, MAX_FEATURES), READS_AT_ONCE, (key) =>
    tracker.getFeature(key).catch(() => null),
  );
  const featureOf = new Map(features.filter((f): f is Feature => f !== null).map((f) => [f.key, f.title]));

  const { changes, pulls, unknownWhy } = await changesOf(deps, list, taskList.tasks, releaseSlices);
  /** Whether the work of these tickets is merged: their own pull requests and their tasks' in this release. */
  const mergedOf = (own: readonly string[]): MergeState => {
    const keys = [
      ...own,
      ...list.tickets
        .filter((one) => one.kind === 'task' && one.parentKey !== null && own.includes(one.parentKey))
        .map((one) => one.key),
    ];
    const open = keys.flatMap((key) => pulls.get(key)?.open ?? []);
    if (open.length > 0) {
      const named = [...new Set(open)];
      return {
        state: 'open',
        why: brief(
          `${named.slice(0, 3).join(', ')}${named.length > 3 ? ` and ${named.length - 3} more` : ''} ${named.length === 1 ? 'is' : 'are'} open`,
          300,
        ),
      };
    }
    return keys.some((key) => (pulls.get(key)?.merged.length ?? 0) > 0)
      ? { state: 'merged', why: '' }
      : { state: 'unknown', why: unknownWhy };
  };

  // One item for each slice carrying the release, and one for each task that is in it alone.
  const ticketsOfSlice = new Map<string, ReleaseTicket[]>();
  for (const ticket of sliceTickets) {
    const key = sliceKeyOf(ticket.key);
    ticketsOfSlice.set(key, [...(ticketsOfSlice.get(key) ?? []), ticket]);
  }
  const entries: Array<{ key: string; slice: ReleaseTicket[] | null; task: ReleaseTicket | null }> = [
    ...[...ticketsOfSlice].map(([key, tickets]) => ({ key, slice: tickets, task: null })),
    ...loneTasks.map((task) => ({ key: task.key, slice: null, task })),
  ].sort((a, b) => compareSliceKeys(a.key, b.key));
  const items: ReleaseItem[] = [];
  /** For a slice shown from stories: its reason without the sentence that lists its stories. */
  const plainReason = new Map<string, string>();
  for (const entry of entries) {
    const isSlice = entry.slice !== null;
    const tickets = entry.slice ?? (entry.task ? [entry.task] : []);
    const ticket = tickets[0] as ReleaseTicket;
    const parentSlice = !isSlice && ticket.parentKey ? sliceKeyOf(ticket.parentKey) : null;
    const held = read.get(isSlice ? entry.key : (parentSlice ?? ''));
    // Shown from several stories: the item is the slice, and says what each of its stories is to the release.
    const from = isSlice ? (held?.slice.grouped?.from ?? []) : [];
    // Its tickets here that are not among the stories it is shown from now: stories that have
    // left view, which the slice's own notes say are its.
    const left = held
      ? tickets.filter((one) => isSlice && !from.includes(one.key) && one.key !== held.slice.key)
      : [];
    const several = held !== undefined && (from.length > 1 || left.length > 0);
    const stories = several
      ? [
          ...(from.length > 0 ? from : [held.slice.key]).slice(0, 50).map((key) => {
            const own = tickets.find((one) => one.key === key);
            const task = taskList.tasks.find((one) => one.key === key);
            return {
              key,
              title: (own?.title ?? task?.title ?? '').slice(0, 300),
              url: own?.url ?? task?.url ?? null,
              inRelease: own !== undefined,
              dark: own ? own.dark : null,
            };
          }),
          ...left.slice(0, 20).map((own) => ({
            key: own.key,
            title: own.title.slice(0, 300),
            url: own.url,
            inRelease: true,
            dark: own.dark,
            left: true,
          })),
        ]
      : null;
    // The safest reading: a slice is dark only when every one of its stories in the release is.
    const dark = tickets.every((one) => one.dark);
    const stage = several ? held.slice.stage : ticket.stage;
    // Its stories that carry the release, and no others: what a story outside the release has
    // open or merged says nothing of what the release holds.
    const ownKeys = tickets.map((one) => one.key);
    const merged = mergedOf(ownKeys);
    const unread = isSlice && apart.includes(ticket.key);
    const placed = placeInRelease({
      kind: isSlice ? 'slice' : 'task',
      level: settings.flagLevel,
      dark,
      rung: held?.rung ?? null,
      proved: held?.proved ?? null,
      sliceKey: isSlice ? null : parentSlice,
      merged,
    });
    if (stories) plainReason.set(several ? held.slice.key : ticket.key, placed.reason);
    const reason = unread
      ? `${ticket.key} is not among the stories that are read (outside tracker.scope, or in a status that is left out), so which slice it belongs to is not known: nothing kept on it can be read, and nothing can be kept on it. ${placed.reason}`
      : stories
        ? `${placed.reason} ${storiesSaid(stories)}`
        : placed.reason;
    items.push({
      key: several ? held.slice.key : ticket.key,
      kind: isSlice ? 'slice' : 'task',
      title: (several ? held.slice.title : ticket.title).slice(0, 300),
      url: several ? held.slice.url : ticket.url,
      stage,
      sliceKey: isSlice ? null : parentSlice,
      feature: held?.slice.featureKey ? (featureOf.get(held.slice.featureKey)?.slice(0, 300) ?? null) : null,
      dark,
      darkTasks: isSlice
        ? list.tickets
            .filter(
              (one) =>
                one.kind === 'task' && one.parentKey !== null && ownKeys.includes(one.parentKey) && one.dark,
            )
            .map((one) => one.key)
            .slice(0, 100)
        : [],
      // What cannot be read is never placed as ready or safe.
      group: unread ? 'attention' : placed.group,
      reason: reason.slice(0, 1200),
      proved: isSlice ? (held?.proved ?? null) : null,
      rung: held?.rung ?? null,
      audience: held?.audience?.slice(0, 100) ?? null,
      mismatch:
        isSlice && held && stage
          ? stageAgainstFlag(flagView, held.slice.key, stage, held.rung ? { rung: held.rung } : null).mismatch
          : null,
      merged,
      ...(isSlice && held?.flagName ? { flagName: held.flagName } : {}),
      ...(isSlice && held?.flagService ? { flagService: held.flagService } : {}),
      ...(isSlice &&
      held &&
      stage &&
      stageAgainstFlag(flagView, held.slice.key, stage, held.rung ? { rung: held.rung } : null).offerReleased
        ? { offerReleased: true as const }
        : {}),
      ...(map && isSlice && held
        ? { provedAgainst: stoodAgainst(map, settings.proveIn), standInOnly: held.standInOnly ?? [] }
        : {}),
      ...(stories ? { stories } : {}),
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
        grid: proofGrid(
          held.slice.examples.slice(0, 200),
          held.evidence,
          settings.environments,
          settings.flagLevel,
        ),
        proved:
          held.proved ?? provedIn(held.slice.examples, held.evidence, settings.proveIn, settings.flagLevel),
      },
    ];
  });
  const changedAfterProof = sliceKeys.flatMap((key) => {
    const held = read.get(key);
    if (!held) return [];
    const current = new Map(held.slice.examples.map((example) => [example.id, example.hash]));
    const examples = [
      ...new Set(
        (held.evidence?.entries ?? [])
          .filter(
            (entry) => current.has(entry.exampleId) && current.get(entry.exampleId) !== entry.exampleHash,
          )
          .map((entry) => entry.exampleId),
      ),
    ];
    return examples.length > 0
      ? [{ key, title: held.slice.title.slice(0, 300), examples: examples.slice(0, 200) }]
      : [];
  });

  const packInput = {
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
  };
  const documents = buildDocuments(packInput);
  const tickets = list.tickets.map((ticket) => ticket.key);
  // What identifies the pack knows a slice shown from stories by its title, not by the story it
  // happens to be shown under: when that story leaves scope the slice is the same slice, and a
  // decision recorded on the pack is still a decision on this pack. So the hash is made from
  // the documents as they read with each such slice's key put as its title, and without the
  // sentence that lists which of its stories are in view (the tickets are in the hash already).
  const titles = tracker.titlesOf ? await tracker.titlesOf(sliceKeys) : sliceKeys.map(() => null);
  const titled = sliceKeys.flatMap((key, at) => {
    const title = titles[at];
    return typeof title === 'string' && !title.startsWith('=') ? [[key, `[${title}]`] as const] : [];
  });
  const byTitle = (words: string): string =>
    titled.reduce(
      (said, [key, title]) =>
        said.replace(new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), () => title),
      words,
    );
  const identity = new Map(titled);
  const canonical =
    titled.length === 0
      ? documents
      : (() => {
          const plain = buildDocuments({
            version: list.version,
            flagLevel: settings.flagLevel,
            proveIn: settings.proveIn,
            environments: settings.environments,
            darkLabel: settings.darkLabel,
            items: items.map((item) => ({ ...item, reason: plainReason.get(item.key) ?? item.reason })),
            slices: packSlices,
            defects,
            changes,
            notes,
          });
          return {
            changeLog: byTitle(plain.changeLog),
            releaseNotes: byTitle(plain.releaseNotes),
            testSummary: byTitle(plain.testSummary),
          };
        })();
  const hash = packHash(
    list.version,
    tickets,
    sliceKeys.map((key) => [identity.get(key) ?? key, read.get(key)?.rung ?? null] as const),
    canonical,
  );

  // The documents by their own subjects: the deployment's change log and test summary, and the
  // release notes of each release that holds slices of it. Only where a fix version means a
  // deployment; a site that still reads one as a release has the combined pack alone.
  const bySubject =
    settings.deploymentMeaning === 'deployment'
      ? await documentsBySubject(deps, packInput, documents, list.version, tickets, sliceKeys, flagView)
      : null;

  return {
    sliceKeys,
    apart,
    cut: list.cut,
    // In the order of the release's slices, whatever order the readings came back in.
    health: sliceKeys.flatMap((key) => health.filter((one) => one.key === key)),
    healthNotLookedAt: specify ? sliceKeys.filter((key) => !health.some((one) => one.key === key)).length : 0,
    response: {
      drawn: { at: now.toISOString(), from: RELEASE_DRAWN_FROM, heldSeconds: 0 },
      ...(apart.length > 0
        ? { leftOut: apart.slice(0, 100).map((key) => ({ key, why: LEFT_OUT_WHY })) }
        : {}),
      version: list.version,
      flagLevel: settings.flagLevel,
      proveIn: settings.proveIn,
      darkLabel: settings.darkLabel,
      items,
      defects,
      changedAfterProof,
      documents,
      ...(bySubject ? { bySubject } : {}),
      hash,
      tickets,
      decisions: decisionsShown(
        sliceKeys.map((key) => read.get(key)?.decisions ?? []),
        list.version.id,
        hash,
        sliceKeys.length,
        sliceKeys.flatMap((key) => read.get(key)?.answers ?? []),
      ),
      notes: notes.slice(0, 40),
    },
  };
}

/**
 * Each document under its own subject. The change log and test summary are the deployment's (the
 * fix version); the release notes are made again for each release that holds slices of it, from
 * those slices alone, and are out only when that release's flag is on for customers. A slice
 * that no release holds is named. A reading of releases that fails leaves the combined pack as
 * it is, with nothing by subject.
 */
async function documentsBySubject(
  deps: Deps,
  input: PackInput,
  documents: ReleaseDocuments,
  version: ReleaseVersion,
  tickets: readonly string[],
  sliceKeys: readonly string[],
  view: FlagView,
): Promise<DocumentsBySubject | null> {
  const releases = await releaseNeededByOf(deps);
  if (releases.problem !== null || releases.records.length === 0) return null;
  const inPack = new Set(sliceKeys);
  const held = new Set<string>();
  const shown = releases.records
    .flatMap((record) => {
      const slices = record.sliceKeys
        .filter((key) => inPack.has(key))
        .sort()
        .slice(0, MAX_RELEASE_PACK_SLICES);
      return slices.length === 0 ? [] : [{ record, slices }];
    })
    .slice(0, 50)
    .map(({ record, slices }) => {
      for (const key of slices) held.add(key);
      const state = view.releaseState(record.key);
      const out = state === undefined || state === null ? null : releaseIsOut(state);
      const releaseNotes = releaseNotesFor(input, { name: record.name, out: out === true }, slices);
      return {
        key: record.key,
        name: record.name.slice(0, 255),
        out,
        slices,
        releaseNotes,
        hash: documentHash(
          { kind: 'release', id: record.key, name: record.name },
          'release-notes',
          slices,
          releaseNotes,
        ),
      };
    });
  return {
    deployment: {
      id: version.id,
      name: version.name.slice(0, 255),
      changeLogHash: documentHash(
        { kind: 'deployment', id: version.id, name: version.name },
        'change-log',
        tickets,
        documents.changeLog,
      ),
      testSummaryHash: documentHash(
        { kind: 'deployment', id: version.id, name: version.name },
        'test-summary',
        tickets,
        documents.testSummary,
      ),
    },
    releases: shown,
    inNoRelease: sliceKeys.filter((key) => !held.has(key)).slice(0, MAX_RELEASE_PACK_SLICES),
  };
}

/** Packs lately made, by the tracker they were read from. Dropped on any write through Rangefinder. */
const kept = new WeakMap<object, Map<string, { at: number; pack: Promise<Pack> }>>();

/** Drops every pack held: something was recorded, and what is held may now be out of date. */
export function forgetReleasePacks(
  deps: Pick<Deps, 'tracker'> & Partial<Pick<Deps, 'releaseRecords'>>,
): void {
  forgetReleaseList(deps);
  kept.delete(deps.tracker);
}

export interface PackOptions {
  /** How long a pack is held. 0 holds none. Default PACK_KEPT_MS. */
  keptMs?: number | undefined;
  /** The time in milliseconds. Tests pass their own. */
  now?: (() => number) | undefined;
}

/** The pack, made now or held from a moment ago. A failed making is never held. */
function packOf(deps: Deps, versionId: string, options: PackOptions = {}): Promise<Pack> {
  const keptMs = options.keptMs ?? PACK_KEPT_MS;
  if (keptMs <= 0) return buildPack(deps, versionId);
  // A pack that is held says for how long: what is served may be that much older than its source.
  const heldFor = (pack: Promise<Pack>): Promise<Pack> =>
    pack.then((made) => ({
      ...made,
      response: {
        ...made.response,
        ...(made.response.drawn ? { drawn: { ...made.response.drawn, heldSeconds: keptMs / 1000 } } : {}),
      },
    }));
  const now = (options.now ?? Date.now)();
  let held = kept.get(deps.tracker);
  if (!held) {
    held = new Map();
    kept.set(deps.tracker, held);
  }
  const found = held.get(versionId);
  if (found && now - found.at < keptMs) return found.pack;
  const pack = heldFor(buildPack(deps, versionId));
  held.set(versionId, { at: now, pack });
  pack.catch(() => {
    if (held.get(versionId)?.pack === pack) held.delete(versionId);
  });
  return pack;
}

/** A decision that cannot be recorded on this pack now: a word that says what it is, and the sentence. */
type WhyNot = { code: ReleaseRequestError['code']; why: string };

/**
 * Why this person may not record a decision on this pack now, or null when they may. A story
 * ticket that no slice can be read for does not stop it: the decision is written on every slice
 * that can hold one, and the pack says which tickets were left out and why. Only when no slice
 * at all can hold it is there nothing to do.
 */
function whyNotOf(deps: Deps, pack: Pack, user: User): WhyNot | null {
  const { sliceKeys, apart } = pack;
  if (!isReleaseOwner(deps.config, user)) {
    return {
      code: 'not_release_owner',
      why: 'Only a release owner records the decision: the addresses in release.owners in the config file.',
    };
  }
  if (deps.trackerWriter === null) {
    return {
      code: 'writes_off',
      why: 'Writing to the tracker is switched off, so a decision cannot be kept.',
    };
  }
  if (sliceKeys.length === 0) {
    return {
      code: 'decision_has_no_slice',
      why:
        apart.length > 0
          ? `No slice of this release can hold a decision: ${apart.slice(0, 10).join(', ')}${apart.length > 10 ? ' and more' : ''} ${apart.length === 1 ? 'is' : 'are'} not among the stories that are read (outside tracker.scope, or in a status that is left out), and no note says which slice ${apart.length === 1 ? 'it is a story' : 'they are stories'} of. Bring ${apart.length === 1 ? 'it' : 'them'} into scope and decide then.`
          : 'No slice carries this release, so there is nowhere to keep a decision.',
    };
  }
  if (sliceKeys.length > MAX_RELEASE_PACK_SLICES) {
    return {
      code: 'release_too_big',
      why: `The release has more than ${MAX_RELEASE_PACK_SLICES} slices, which is more than a decision is written on: it would rest on slices that were not read.`,
    };
  }
  if (pack.cut) {
    return {
      code: 'release_not_whole',
      why: 'The release holds more tickets than were read, so a decision would rest on a pack that is not whole.',
    };
  }
  return null;
}

const shown = (deps: Deps, pack: Pack, user: User): ReleasePackResponse => {
  const whyNot = whyNotOf(deps, pack, user);
  return { ...pack.response, canDecide: whyNot === null, whyNot: whyNot?.why ?? null };
};

/**
 * Whether each slice of a release has health signals: from the pack, made now or held from a
 * moment ago, so a page that has just read the release asks the tracker nothing more. Reads only.
 */
export async function releaseHealthSignals(
  deps: Deps,
  versionId: string,
  options: PackOptions = {},
): Promise<HealthSignalsList> {
  const pack = await packOf(deps, versionId, options);
  return healthSignalsList(pack.health, pack.healthNotLookedAt);
}

/** The release as it stands now. Reads only. */
export async function buildReleasePack(
  deps: Deps,
  versionId: string,
  user: User,
  options: PackOptions = {},
): Promise<ReleasePackResponse> {
  return shown(deps, await packOf(deps, versionId, options), user);
}

/**
 * The owner's decision on a release: "release" or "do not release", with a reason. Only a listed
 * owner may record one, and only for the pack they were shown: the pack is made here, once, and
 * when its hash is not the one sent, nothing is recorded. It is written on each slice of the
 * release and in each slice's gate log, and that is all that happens. When it could not be
 * written on every slice, that is said, with how many: such a decision is shown as partly
 * recorded, never as current.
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
  // Made afresh, and once: the decision is bound to what the tracker says now, not a moment ago.
  forgetReleasePacks(deps);
  const pack = await buildPack(deps, versionId);
  const whyNot = whyNotOf(deps, pack, actor);
  if (whyNot !== null) throw new ReleaseRequestError(whyNot.code, 409, whyNot.why);
  if (pack.response.hash !== request.packHash) throw new ReleaseRequestError('pack_changed', 409);
  // Released without health signals: a gate, asked of a decision to release as it is of a move
  // to Released. It asks for a comment and then the decision is recorded; it never prevents.
  // From the pack just made: nothing is read again. (A release with slices not read in full is
  // refused a decision above, so every slice was looked at.)
  const health =
    request.decision === 'release'
      ? releaseHealthGate(deps.config, pack.health, pack.sliceKeys.length)
      : null;
  if (health && !(commentCounts(request.comment) && (request.gates ?? []).includes(health.gate.id))) {
    throw new ReleaseRequestError('comment_needed', 409, undefined, undefined, [health.gate]);
  }
  const lacking = new Map((health?.lacking ?? []).map((slice) => [slice.key, slice.reason]));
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
  // A note with no room for one more standing decision of this pack: said in the refusal.
  let full: string | null = null;
  // The owner's comment where the decision broke a gate: every word of it, in a note of its own
  // kind beside the decision on each slice. The decision note is not changed for it.
  const answer: GateAnswer | null = health
    ? {
        act: {
          kind: 'release-decision',
          release: decision.release,
          versionId: decision.versionId,
          at: decision.at,
        },
        gates: [health.gate.id],
        slices: health.lacking.map((slice) => slice.key).slice(0, MAX_RELEASE_PACK_SLICES),
        comment: (request.comment ?? '').trim(),
        by: decision.by,
        email: decision.email,
        at: decision.at,
      }
    : null;
  const written = await inBatches(pack.sliceKeys, READS_AT_ONCE, async (key) => {
    let gone: ReleaseDecision[] = [];
    if (answer) {
      // Kept first: the gate log's line only points to it, so it is never the decision that is
      // there without the comment. A slice it could not be kept on is one the decision is not on.
      const kept = await keepGateAnswer({ tracker: deps.tracker, writer }, key, answer, actor).catch(
        (error: unknown) => {
          if (
            error instanceof PortUnavailableError ||
            error instanceof NoteUnreadableError ||
            error instanceof NoteNotKeptError ||
            error instanceof NoteOfAnotherError ||
            error instanceof SliceStoriesRefusedError
          ) {
            return null;
          }
          throw error;
        },
      );
      if (!kept) return false;
      if (kept.letGo > 0) {
        await recordGate(
          deps,
          key,
          `Gate answers no longer kept on this slice, to make room: the ${kept.letGo} oldest`,
          actor,
        );
        sayBeside(gateAnswersLetGo(key, kept.letGo, MAX_GATE_ANSWERS));
      }
    }
    const done = await keepDecision({ tracker: deps.tracker, writer }, key, decision, actor, {
      letGo: (those) => {
        gone = those;
      },
    }).catch((error: unknown) => {
      if (error instanceof DecisionNoteFullError) {
        full = `${brief(key, 60)}: ${error.message}`;
        return false;
      }
      // A slice it could not be kept on is one it is not on: counted, and said.
      if (
        error instanceof PortUnavailableError ||
        error instanceof NoteUnreadableError ||
        error instanceof NoteNotKeptError ||
        // Refused for a slice shown from several stories (its stories could not be read, or
        // changed under the decision): it is not on that slice.
        error instanceof SliceStoriesRefusedError
      ) {
        return false;
      }
      throw error;
    });
    if (done) await recordGate(deps, key, words, actor);
    // The gate's line, on each slice that broke the gate: a gate is never skipped for a slice.
    // It points to the decision note just written on the same ticket, which holds the comment.
    const broke = lacking.get(key);
    if (done && health && broke !== undefined) {
      await recordGate(
        deps,
        key,
        releaseDecisionGateCommentLine({
          gate: { ...health.gate, reason: broke },
          release: decision.release,
        }),
        actor,
      );
    }
    // Never silent: which decisions the note let go to make room, to the person and in the log.
    if (done && gone.length > 0) {
      const named = gone
        .slice(0, 5)
        .map(
          (one) =>
            `${one.decision === 'release' ? 'release' : 'do not release'}, by ${brief(one.by, 80)} for ${brief(one.release, 80)} on ${one.at.slice(0, 10)}${one.replaced ? ' (since replaced)' : ''}`,
        )
        .join('; ');
      const more = gone.length > 5 ? `; and ${gone.length - 5} more` : '';
      sayBeside(
        `To make room on ${brief(key, 60)}, ${gone.length} older release decision${gone.length === 1 ? ' is' : 's are'} no longer kept there: ${named}${more}.`,
      );
      await recordGate(
        deps,
        key,
        `Release decisions no longer kept on this slice, to make room: ${named}${more}`,
        actor,
      );
    }
    return done;
  });
  forgetReleasePacks(deps);
  const count = written.filter(Boolean).length;
  if (count < pack.sliceKeys.length) {
    throw new ReleaseRequestError(
      'decision_partly_recorded',
      502,
      `The decision was recorded on ${count} of the ${pack.sliceKeys.length} slices of the release. It is shown as partly recorded until it is on all of them: record it again.${full === null ? '' : ` ${full}`}`,
    );
  }
  // What was just written is known: the pack is not read a second time to say so.
  // This person's earlier decisions for the release stay, marked as replaced; another owner's
  // stays as it is. None of them is the newest any more.
  const others = pack.response.decisions.map((one) =>
    one.email.toLowerCase() === decision.email.toLowerCase() ? { ...one, replaced: true as const } : one,
  );
  return shown(
    deps,
    {
      ...pack,
      response: {
        ...pack.response,
        decisions: [
          {
            ...decision,
            ...(answer
              ? { gateComment: { comment: answer.comment, gates: answer.gates, slices: answer.slices } }
              : {}),
            samePack: true,
            slices: count,
            of: pack.sliceKeys.length,
            current: true,
          },
          ...others.map((one) => ({ ...one, current: false })),
        ].slice(0, MAX_DECISIONS_SHOWN),
      },
    },
    actor,
  );
}

/** How many slices of the Release board have their flag read for its marks. */
const MAX_MARK_READS = 30;

export interface ReleaseMarks {
  /** The slices and tasks on the Release board that carry the dark label. */
  dark: string[];
  /** Where status and flag disagree. */
  mismatches: Array<{ key: string; message: string }>;
  notes: string[];
  /**
   * The board's four rows: deployed; proved; released, on for some;
   * released, on for everyone. The two released rows are from where each slice's flag stands.
   */
  rows: ReleaseBoardRow[];
  /** Released slices in neither released row: their flag is off, or nothing is recorded of it. */
  releasedInNeither: number;
}

/**
 * What the Release board adds to its cards when the release module is on: which carry the dark
 * label, and where a slice's stage and its flag disagree. It is detail: whatever cannot be read
 * is left out and said, and the board is never held up for it.
 */
export async function readReleaseMarks(
  deps: Pick<Deps, 'tracker' | 'releases' | 'flags' | 'config'> &
    Pick<Partial<Deps>, 'releaseRecords' | 'releaseFlags'>,
  slices: ReadonlyArray<{ key: string; stage: Slice['stage']; tasks: readonly string[] }>,
): Promise<ReleaseMarks> {
  const notes: string[] = [];
  let dark: string[] = [];
  const mismatches: ReleaseMarks['mismatches'] = [];
  const inRow = new Map<ReleaseBoardRow['id'], string[]>(RELEASE_ROWS.map((row) => [row.id, []]));
  const put = (id: ReleaseBoardRow['id'], key: string): void => {
    inRow.get(id)?.push(key);
  };
  for (const slice of slices) {
    if (slice.stage === 'deployed' || slice.stage === 'proved') put(slice.stage, slice.key);
  }
  const everyReleased = slices.filter((slice) => isReleased(slice.stage));
  // Behind no flag at all, what is released is on for everyone.
  const noFlag = releaseSettings(deps.config).flagLevel === 'none';
  if (noFlag) for (const slice of everyReleased) put('released-on-for-everyone', slice.key);
  let releasedInNeither = 0;
  let split = noFlag;
  try {
    if (deps.releases)
      dark = await deps.releases.darkAmong(slices.flatMap((slice) => [slice.key, ...slice.tasks]));
    const flags = deps.flags;
    if (flags) {
      const asked = slices.slice(0, MAX_MARK_READS);
      if (slices.length > asked.length)
        notes.push(`The flags of ${slices.length - asked.length} slices were not read.`);
      const readings = await inBatches(asked, READS_AT_ONCE, (slice) => flags.read(slice.key));
      // A slice held by a release is held against the release's flag, not its own.
      const view = await readFlagView(
        deps,
        asked.map((slice) => slice.key),
      );
      for (const problem of view.problems) notes.push(problem);
      asked.forEach((slice, index) => {
        const own = flagState(readings[index]?.steps ?? []);
        const { mismatch: message } = stageAgainstFlag(view, slice.key, slice.stage, own);
        if (message) mismatches.push({ key: slice.key, message });
        // The two released rows, from the same reading: nothing more is read for them.
        if (!noFlag && isReleased(slice.stage)) {
          const rung = rungHeldAgainst(view, slice.key, own);
          if (rung === 'everyone') put('released-on-for-everyone', slice.key);
          else if (rung === 'testers' || rung === 'group') put('released-on-for-some', slice.key);
          else releasedInNeither += 1;
        }
      });
      split = true;
      // A released slice whose flag was not read is in neither row, and counted.
      if (!noFlag)
        releasedInNeither += slices.slice(MAX_MARK_READS).filter((slice) => isReleased(slice.stage)).length;
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push('The tracker could not be asked about dark labels and flags.');
  }
  if (!split && everyReleased.length > 0) {
    releasedInNeither = everyReleased.length;
    notes.push(
      'Where each flag stands is not known here, so the released slices are not split into on for some and on for everyone.',
    );
  } else if (releasedInNeither > 0) {
    notes.push(
      `${releasedInNeither} released ${releasedInNeither === 1 ? 'slice is' : 'slices are'} in neither released row: ${releasedInNeither === 1 ? 'its flag is' : 'their flags are'} off, not recorded, or not read.`,
    );
  }
  const rows = RELEASE_ROWS.map((row): ReleaseBoardRow => {
    const keys = inRow.get(row.id) ?? [];
    return {
      id: row.id,
      title: row.title,
      count: keys.length,
      keys: keys.slice(0, MAX_RELEASE_ROW_KEYS),
      notListed: Math.max(0, keys.length - MAX_RELEASE_ROW_KEYS),
    };
  });
  return { dark, mismatches, notes, rows, releasedInNeither };
}

/**
 * Beside a release's page: the defects raised against that release that are still open. Advice:
 * it prevents nothing and is no part of the pack or its hash. One list of the releases and one
 * reading of defects; a tracker that reads no defects says nothing.
 */
export async function releaseOpenDefects(
  deps: Pick<Deps, 'tracker' | 'releases'>,
  versionId: string,
): Promise<ReleaseOpenDefects | null> {
  if (!deps.releases) return null;
  const version = (await deps.releases.listVersions()).versions.find((one) => one.id === versionId);
  if (!version) return null;
  const release = version.name.slice(0, MAX_DEFECT_RELEASE_NAME);
  const read = await readBoardDefects(deps.tracker, null, { logError: () => undefined });
  const found = openReleaseDefects(read.listed, version.name);
  const n = found.count;
  // Could not be read: said, and never the same as none open.
  if (defectsUnreadable(read)) {
    return {
      ...found,
      unreadable: true,
      release,
      words: `The defects could not be read, so it is not known whether any raised against ${brief(release, 100)} is still open.`,
    };
  }
  return {
    ...found,
    release,
    words:
      n === 0
        ? null
        : `${n} ${n === 1 ? 'defect' : 'defects'} raised against ${brief(release, 100)} ${n === 1 ? 'is' : 'are'} still open${
            found.urgent > 0 ? `, ${found.urgent} of them urgent` : ''
          }. This is advice: nothing is prevented.`,
  };
}
