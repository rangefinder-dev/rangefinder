import type { Deps } from '@rangefinder-dev/compose';
import { UnconfiguredDispatch } from '@rangefinder-dev/compose';
import {
  CLOUD_FRESH_MS,
  CLOUD_HANDOFF_PRESET,
  CLOUD_SPACE_WORDS,
  type CloudHandoffStart,
  type CloudHandoffView,
  type CloudProblemCode,
  type CloudSpaceState,
  type CloudSpaceView,
  type CloudSummary,
  cloudAreaProblem,
  cloudBranchProblem,
  cloudEndOf,
  cloudEndRecorded,
  cloudLines,
  cloudPackProblem,
  cloudRunView,
  type HandoffLine,
  HandoffLineSchema,
  type HandoffRecord,
  type HandoffSpace,
  HandoffSpaceSchema,
  handoffBranch,
  handoffGateCommentLine,
  handoffPrompt,
  hasVisibleCharacter,
  lastCloudStart,
  MAX_HANDOFF_COMMENT,
  MAX_HANDOFF_REASON,
  onlyCloudLines,
  planDraftBody,
  planHash,
  startIsFresh,
  type User,
  WAITING_FOR_PLAN_APPROVAL,
} from '@rangefinder-dev/core';
import {
  DISPATCH_PHRASES,
  dispatchFailureOf,
  dispatchFailurePhrase,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { recordGate } from './gate-log.js';
import {
  approvedPlan,
  contextPackOf,
  gateFor,
  HandoffRequestError,
  line,
  noteRefusal,
  readyLines,
  resolveHandoffTarget,
  sharedNotes,
  stampOf,
  type Target,
  unreadableWords,
} from './handoff.js';
import {
  appendHandoff,
  readHandoff,
  rememberHandoffSpace,
  SpaceAlreadyRememberedError,
} from './handoff-notes.js';
import type { DraftGate } from './plan-draft.js';

/*
 * Hand to agent, in the cloud. It builds the same pack as the hand-off on this machine and sends
 * it to a cloud-agents run, then reads back one summary. This file has no way to push, open a pull
 * request, move a ticket, approve or merge (the dispatch port has no method for any of them):
 * cloud-agents pushes the branch and opens a DRAFT pull request, and a person does the rest.
 *
 * What a run left is shown as "captured by the runner" and nothing here reads or writes anything
 * the ready conditions or the evidence of a release are made from: this file imports neither the
 * proof nor the release modules, and a test reads its source to keep it so.
 */

export interface CloudHandoffOptions {
  /** One place per ticket and a few at once: the same gate that holds the other hand-offs. */
  gate: DraftGate;
  logError?: ((error: unknown) => void) | undefined;
  now?: () => number;
}

type CloudSettings = NonNullable<NonNullable<Deps['config']['handoff']>['cloud']>;

type PreparedCloud =
  | {
      ok: true;
      settings: CloudSettings;
      target: Target;
      repoUrl: string;
      dispatch: NonNullable<Deps['cloudDispatch']>;
    }
  | { ok: false; code: string; status: 404 | 409; reason: string };

const no = (code: string, reason: string, status: 404 | 409 = 409) => ({
  ok: false as const,
  code,
  status,
  reason,
});

const cloudOf = (deps: Deps): CloudSettings | null =>
  deps.config.handoff?.cloud?.enabled === true ? deps.config.handoff.cloud : null;

const OFF = 'Hand to agent in the cloud is not switched on here (handoff.cloud.enabled in the config file).';

/** Everything a cloud hand-off needs, or the one reason it cannot be made. Runs nothing. */
async function prepareCloud(
  deps: Deps,
  sliceKey: string,
  taskKey: string | undefined,
): Promise<PreparedCloud> {
  const settings = cloudOf(deps);
  if (settings === null || !deps.cloudDispatch) return no('cloud_off', OFF);
  if (deps.cloudDispatch instanceof UnconfiguredDispatch) {
    return no('cloud_token_not_set', deps.cloudDispatch.problem);
  }
  if (deps.trackerWriter === null) {
    return no(
      'writes_off',
      'Writing to the tracker is off, so a hand-off could not be written on the ticket. Nothing is handed off that the ticket does not say.',
    );
  }
  const resolved = await resolveHandoffTarget(
    deps,
    sliceKey,
    taskKey,
    Object.keys(settings.repos),
    'handoff.cloud.repos',
  );
  if (!resolved.ok) return resolved;
  const repoUrl = settings.repos[resolved.target.repo];
  if (repoUrl === undefined) {
    return no(
      'repo_not_listed',
      `The repo ${line(resolved.target.repo, 80)} has no address in handoff.cloud.repos.`,
    );
  }
  return { ok: true, settings, target: resolved.target, repoUrl, dispatch: deps.cloudDispatch };
}

/** The branch the next cloud hand-off of a ticket is made on: a second one gets its own number, as on this machine. */
function nextBranch(
  record: HandoffRecord | null,
  key: string,
  title: string,
): { branch: string; problem: string | null } {
  const earlier = cloudLines(record).filter((one) => one.key === key && one.event === 'started').length;
  const branch = handoffBranch(key, title, earlier + 1);
  return { branch, problem: cloudBranchProblem(branch) };
}

/** What cloud-agents' failure comes to for a person, in words fixed here, or null for anything that is not one. */
export function problemOf(error: unknown): { code: CloudProblemCode; words: string } | null {
  const failure = dispatchFailureOf(error);
  if (failure === null) return null;
  const wait =
    failure.retryAfterSeconds === undefined ? '' : ` Try again in ${failure.retryAfterSeconds} seconds.`;
  // Only a plain refusal of what was sent carries cloud-agents' own sentence, marked as its words: it says which rule (the branch's, say).
  const said = failure.code === 'refused' && failure.said ? ` cloud-agents said: ${failure.said}` : '';
  return { code: failure.code, words: line(`${dispatchFailurePhrase(error)}${said}${wait}`, 600) };
}

/** The refusal a person is told of when cloud-agents could not do what was asked. */
function cloudRefusal(error: unknown): never {
  const problem = problemOf(error);
  if (problem === null) throw error;
  const slow = problem.code === 'session_cap' || problem.code === 'throttled';
  throw new HandoffRequestError(`cloud_${problem.code}`, slow ? 429 : 502, problem.words);
}

const KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/;

/** The spaces settings when cloud spaces are on, else null: a hand-off is then one plain session per task, as it was. */
const spacesOf = (deps: Deps) => {
  const cloud = cloudOf(deps);
  return cloud?.spaces?.enabled === true ? cloud.spaces : null;
};

const SPACE_GONE =
  'The space this ticket remembers is not in cloud-agents (it may have been removed there, or made by another token). Rangefinder does not make a second one by itself: put it right in cloud-agents, or correct the hand-off note.';

const stateOfSpace = (status: string): CloudSpaceState =>
  status === 'planning'
    ? 'planning'
    : status === 'active'
      ? 'active'
      : status === 'done' || status === 'archived'
        ? 'closed'
        : 'unknown';

/** Writes the space on the note, or says in words why the hand-off stops here. The record is checked first: a note that could not be read back would be left alone for good. */
async function rememberSpace(
  deps: Deps,
  sliceKey: string,
  space: HandoffSpace,
  actor: User,
  options: CloudHandoffOptions,
): Promise<void> {
  const fits = HandoffSpaceSchema.safeParse(space);
  if (!fits.success) {
    throw new HandoffRequestError(
      'space_not_remembered',
      409,
      'The space could not be written on the ticket in a shape that can be read back, so nothing was made in cloud-agents from here.',
    );
  }
  try {
    await rememberHandoffSpace(deps, sliceKey, fits.data, actor);
  } catch (error) {
    options.logError?.(error);
    if (error instanceof SpaceAlreadyRememberedError) {
      throw new HandoffRequestError(
        'space_already_made',
        409,
        'Another hand-off has just made a space for this slice. Reload the page and press again: it will use that one.',
      );
    }
    noteRefusal(error);
    throw new HandoffRequestError(
      'space_not_remembered',
      409,
      `The space ${space.id} exists in cloud-agents but could not be written on the ticket, so a second press would make another. Put it right there, or write the hand-off note by hand.`,
    );
  }
}

interface SeedPlan {
  hash: string;
  body: string;
}

/**
 * The slice's space: the one the note remembers, or a new one named by the ticket key, written on the note
 * the moment it is made. With a plan to seed, the approved plan is saved there as a DRAFT once, and its hash
 * written on the note. Never approves anything: the owner in cloud-agents does.
 */
export async function ensureSpace(args: {
  deps: Deps;
  dispatch: NonNullable<Deps['cloudDispatch']>;
  sliceKey: string;
  record: HandoffRecord | null;
  seed: SeedPlan | null;
  actor: User;
  options: CloudHandoffOptions;
}): Promise<{ space: HandoffSpace; notes: string[] }> {
  const { deps, dispatch, sliceKey, seed, actor, options } = args;
  const notes: string[] = [];
  let space = args.record?.space;
  if (space === undefined) {
    if (!KEY.test(sliceKey)) {
      throw new HandoffRequestError(
        'space_name_not_a_key',
        409,
        'A space is named by the slice’s ticket key, and this slice’s key is not one cloud-agents’ spaces are named by here.',
      );
    }
    let made: { spaceId: string };
    try {
      made = await dispatch.createSpace({ name: sliceKey, sourceRef: sliceKey }, actor);
    } catch (error) {
      return cloudRefusal(error);
    }
    space = { at: stampOf(deps, options), id: made.spaceId, name: sliceKey };
    await rememberSpace(deps, sliceKey, space, actor, options);
  }
  if (seed !== null && space.plan === undefined) {
    let saved: { version: string };
    try {
      saved = await dispatch.saveSpacePlanDraft(space.id, seed.body, actor);
    } catch (error) {
      return cloudRefusal(error);
    }
    space = { ...space, plan: { at: stampOf(deps, options), hash: seed.hash, version: saved.version } };
    await rememberSpace(deps, sliceKey, space, actor, options);
    notes.push(
      `The slice’s approved plan was saved in the space as draft ${saved.version}. It is a draft there: the owner of the space approves it in cloud-agents.`,
    );
  } else if (seed !== null && space.plan !== undefined && space.plan.hash !== seed.hash) {
    notes.push(
      'The slice’s approved plan has changed since it was saved in the space. It is not saved again by itself: the space keeps the draft it has.',
    );
  }
  return { space, notes };
}

/** Where the space stands now, or the words for why that could not be read. */
async function readSpaceNow(
  dispatch: NonNullable<Deps['cloudDispatch']>,
  spaceId: string,
): Promise<
  | { ok: true; state: CloudSpaceState; approvedVersion: string | null }
  | { ok: false; problem: { code: CloudProblemCode; words: string } }
> {
  try {
    const read = await dispatch.readSpace(spaceId);
    return { ok: true, state: stateOfSpace(read.status), approvedVersion: read.plan.approvedVersion };
  } catch (error) {
    const problem = problemOf(error);
    if (problem === null) throw error;
    return { ok: false, problem };
  }
}

const NO_SPACE: CloudSpaceView = {
  state: 'none',
  words: CLOUD_SPACE_WORDS.none,
  id: null,
  name: null,
  url: null,
  planSaved: false,
  planVersion: null,
  planHash: null,
  planChanged: false,
  planApproved: false,
  plannerDraftOn: false,
};

/** What a page shows of the slice's space. Reads cloud-agents once when a space is remembered, and changes nothing. */
async function spaceView(
  deps: Deps,
  prepared: Extract<PreparedCloud, { ok: true }>,
  record: HandoffRecord | null,
): Promise<{ view: CloudSpaceView; problem: { code: CloudProblemCode; words: string } | null }> {
  const settings = spacesOf(deps);
  const plannerDraftOn = settings?.planDraft === true;
  const space = record?.space;
  if (space === undefined) return { view: { ...NO_SPACE, plannerDraftOn }, problem: null };
  const read = await readSpaceNow(prepared.dispatch, space.id);
  let planChanged = false;
  if (space.plan !== undefined) {
    const plan = await approvedPlan(deps, prepared.target.slice);
    planChanged = plan !== null && planHash(plan) !== space.plan.hash;
  }
  const state: CloudSpaceState = read.ok ? read.state : 'unknown';
  return {
    view: {
      state,
      words: CLOUD_SPACE_WORDS[state],
      id: space.id,
      name: space.name,
      url: prepared.dispatch.spaceUrl(space.id),
      planSaved: space.plan !== undefined,
      planVersion: space.plan?.version ?? null,
      planHash: space.plan?.hash ?? null,
      planChanged,
      planApproved: read.ok && read.approvedVersion !== null,
      plannerDraftOn,
    },
    problem: read.ok ? null : read.problem,
  };
}

const EMPTY_VIEW = {
  enabled: false,
  available: false,
  reason: null,
  repo: null,
  branch: null,
  gates: [],
  startAnotherNeeded: false,
  lines: [],
  olderLines: 0,
  unreadable: null,
  run: null,
  problem: null,
  notes: [],
} as const;

/** Reads the latest session's summary: the summary, or what a person can do about its absence. */
async function readRun(
  prepared: Extract<PreparedCloud, { ok: true }>,
  session: string,
  options: CloudHandoffOptions,
): Promise<{ summary: CloudSummary } | { problem: { code: CloudProblemCode; words: string } }> {
  try {
    return { summary: await prepared.dispatch.readSummary(session) };
  } catch (error) {
    const problem = problemOf(error);
    if (problem === null) {
      if (error instanceof PortUnavailableError) options.logError?.(error);
      throw error;
    }
    return { problem };
  }
}

/** The view of one ticket's cloud hand-off: whether it can start, what was done, what cloud-agents last said. Changes nothing. */
export async function readCloudHandoffView(
  deps: Deps,
  sliceKey: string,
  taskKey: string | undefined,
  options: CloudHandoffOptions,
  extra: { notes?: string[]; summary?: CloudSummary } = {},
): Promise<CloudHandoffView> {
  deps = sharedNotes(deps);
  const now = (options.now ?? Date.now)();
  const kind = taskKey === undefined ? 'slice' : 'task';
  const key = taskKey ?? sliceKey;
  if (cloudOf(deps) === null)
    return { ...EMPTY_VIEW, key, kind, gates: [], lines: [], notes: [], reason: OFF };
  const prepared = await prepareCloud(deps, sliceKey, taskKey);
  if (!prepared.ok && prepared.status === 404) {
    throw new HandoffRequestError(prepared.code, 404, prepared.reason);
  }
  const held = await readHandoff(deps.tracker, sliceKey);
  const record = held.state === 'read' ? held.record : null;
  const mine = cloudLines(record).filter((one) => one.key === key);
  const unreadable = held.state === 'unreadable' ? unreadableWords(held.on) : null;
  let reason: string | null = prepared.ok ? null : prepared.reason;
  if (reason === null && unreadable !== null) reason = unreadable;
  const view: CloudHandoffView = {
    ...EMPTY_VIEW,
    key,
    kind,
    enabled: true,
    available: reason === null,
    reason,
    lines: mine.slice(-10),
    olderLines: Math.max(0, mine.length - 10),
    unreadable,
    startAnotherNeeded: startIsFresh(onlyCloudLines(record), key, now, CLOUD_FRESH_MS),
    gates: [],
    notes: extra.notes ?? [],
  };
  if (!prepared.ok) return view;
  const next = nextBranch(record, key, prepared.target.title);
  const gate = await gateFor(deps, prepared.target);
  let out: CloudHandoffView = {
    ...view,
    repo: prepared.target.repo,
    branch: next.branch,
    available: view.available && next.problem === null,
    reason: view.reason ?? next.problem,
    gates: gate ? [{ id: gate.id, name: gate.name, reason: gate.reason.slice(0, 300) }] : [],
  };
  // The slice's space, read once on page open (never in the background), where spaces are on.
  if (spacesOf(deps) !== null) {
    const seen = await spaceView(deps, prepared, record);
    out = { ...out, space: seen.view, ...(seen.problem === null ? {} : { problem: seen.problem }) };
  }
  const started = lastCloudStart(record, key);
  if (started?.session === undefined) return out;
  const read = extra.summary ? { summary: extra.summary } : await readRun(prepared, started.session, options);
  if ('problem' in read) return { ...out, problem: read.problem };
  return { ...out, run: cloudRunView(read.summary, cloudEndRecorded(record, key, started.session)) };
}

/**
 * Starts a hand-off in the cloud, for a signed-in person's explicit act: makes a session on the
 * ticket's branch, writes the line saying so on the ticket, then sends the pack, which starts the
 * run. Never pushes, never opens a pull request, never moves a ticket.
 */
export async function startCloudHandoff(
  deps: Deps,
  sliceKey: string,
  request: CloudHandoffStart,
  actor: User,
  options: CloudHandoffOptions,
): Promise<CloudHandoffView> {
  const reading = sharedNotes(deps);
  const prepared = await prepareCloud(reading, sliceKey, request.task);
  if (!prepared.ok) throw new HandoffRequestError(prepared.code, prepared.status, prepared.reason);
  const { target, repoUrl, dispatch } = prepared;
  const key = target.key;
  const now = options.now ?? Date.now;
  const held = await readHandoff(reading.tracker, target.slice.key);
  if (held.state === 'unreadable') {
    throw new HandoffRequestError('handoff_note_unreadable', 409, unreadableWords(held.on));
  }
  const record = held.state === 'read' ? held.record : null;
  if (startIsFresh(onlyCloudLines(record), key, now(), CLOUD_FRESH_MS) && request.startAnother !== true) {
    throw new HandoffRequestError(
      'start_another_needed',
      409,
      'A cloud hand-off of this ticket was started a short while ago and has not been recorded as ended. Tick "start another anyway" to make a second one, on its own branch.',
    );
  }
  const gate = await gateFor(reading, target);
  const comment = request.comment?.trim() ?? '';
  if (gate !== null && !(comment.length > 0 && hasVisibleCharacter(comment))) {
    throw new HandoffRequestError(
      'comment_needed',
      409,
      `${gate.name}: ${gate.reason} Say in a comment why you are handing it off anyway. It does not stop the hand-off.`,
    );
  }
  const next = nextBranch(record, key, target.title);
  if (next.problem !== null) throw new HandoffRequestError('branch_not_accepted', 409, next.problem);
  const pack = handoffPrompt({
    key,
    title: target.title,
    kind: target.task === null ? 'slice' : 'task',
    repo: target.repo,
    branch: next.branch,
    // The run clones the repo itself, so there is no commit of this machine's to name.
    baseCommit: null,
    ready: await readyLines(deps, target, gate),
    taskText: target.taskText,
    planNote: target.planNote,
    contextPack: (await contextPackOf(deps, target)) ?? null,
    canRunCommands: true,
    place: 'runner',
  });
  const tooLong = cloudPackProblem(pack);
  if (tooLong !== null) throw new HandoffRequestError('pack_too_large', 409, tooLong);

  // Cloud spaces: everything that can be refused is refused before anything is made in cloud-agents.
  const spaces = spacesOf(reading);
  let seed: SeedPlan | null = null;
  if (spaces !== null) {
    const areaProblem = cloudAreaProblem(target.repo);
    if (areaProblem !== null) throw new HandoffRequestError('area_not_accepted', 409, areaProblem);
    const plan = await approvedPlan(reading, target.slice);
    if (plan === null) {
      throw new HandoffRequestError(
        'plan_not_approved',
        409,
        'A cloud space is seeded from the slice’s approved plan, and this slice has none. Approve a plan first, or turn handoff.cloud.spaces.enabled off.',
      );
    }
    const hash = planHash(plan);
    const text = planDraftBody(plan, hash);
    if (text.problem !== null) throw new HandoffRequestError('plan_too_large_for_space', 409, text.problem);
    seed = { hash, body: text.body };
  }

  const place = `cloud-handoff:${target.slice.key}:${key}`;
  options.gate.enter(place);
  try {
    const notes: string[] = [];
    let inSpace: { spaceId: string; area: string } | undefined;
    if (spaces !== null) {
      const made = await ensureSpace({
        deps,
        dispatch,
        sliceKey: target.slice.key,
        record,
        seed,
        actor,
        options,
      });
      notes.push(...made.notes);
      const now = await readSpaceNow(dispatch, made.space.id);
      if (!now.ok) {
        // Not an error of the hand-off: where the space stands could not be read, so no session is made on a guess.
        const gone = now.problem.code === 'space_not_found';
        throw new HandoffRequestError(
          gone ? 'space_gone' : `cloud_${now.problem.code}`,
          gone ? 409 : 502,
          gone ? SPACE_GONE : now.problem.words,
        );
      }
      if (now.state === 'planning') {
        // The plain state, not an error: the plan is a draft until its owner approves it in cloud-agents.
        notes.push(`${WAITING_FOR_PLAN_APPROVAL}. No session was made.`);
        return readCloudHandoffView(deps, sliceKey, request.task, options, { notes });
      }
      if (now.state !== 'active') {
        throw new HandoffRequestError(
          now.state === 'closed' ? 'space_closed' : 'space_state_unknown',
          409,
          CLOUD_SPACE_WORDS[now.state],
        );
      }
      inSpace = { spaceId: made.space.id, area: target.repo };
    }
    let created: { sessionId: string };
    try {
      created = await dispatch.createSession(
        { repoUrl, branch: next.branch, ...(inSpace === undefined ? {} : { space: inSpace }) },
        actor,
      );
    } catch (error) {
      // Read a moment ago as active and refused now: the plan was withdrawn, or the read was stale. Still not an error.
      if (dispatchFailureOf(error)?.code === 'plan_not_approved') {
        notes.push(`${WAITING_FOR_PLAN_APPROVAL}. No session was made.`);
        return readCloudHandoffView(deps, sliceKey, request.task, options, { notes });
      }
      return cloudRefusal(error);
    }
    const session = created.sessionId;
    // The ticket says it before the pack is sent: a run that cannot be found on the ticket is never started.
    const startedLine: HandoffLine = {
      at: stampOf(deps, options),
      key,
      event: 'started',
      mode: 'cloud',
      preset: CLOUD_HANDOFF_PRESET,
      branch: next.branch,
      session,
      ...(request.startAnother === true ? { another: true as const } : {}),
      ...(gate !== null ? { gate: { id: gate.id, comment: comment.slice(0, MAX_HANDOFF_COMMENT) } } : {}),
    };
    try {
      await appendHandoff(deps, target.slice.key, HandoffLineSchema.parse(startedLine), actor);
    } catch (error) {
      // Nothing was sent, so nothing runs. The empty session is cloud-agents' to keep: Rangefinder cannot delete it.
      options.logError?.(error);
      noteRefusal(error);
    }
    if (gate !== null) {
      const wrote = await recordGate(
        deps,
        target.slice.key,
        handoffGateCommentLine({ gate, comment }),
        actor,
      );
      if (!wrote) {
        notes.push(
          'The gate comment is kept on the hand-off note, but its line in the gate log could not be written.',
        );
      }
    }
    let confirmed = true;
    try {
      confirmed = (await dispatch.sendMessage(session, pack, actor)).confirmed;
    } catch (error) {
      const problem = problemOf(error);
      if (problem === null) throw error;
      try {
        await appendHandoff(
          deps,
          target.slice.key,
          HandoffLineSchema.parse({
            at: stampOf(deps, options),
            key,
            event: 'failed',
            mode: 'cloud',
            preset: CLOUD_HANDOFF_PRESET,
            branch: next.branch,
            session,
            reason: line(
              `cloud-agents did not take the pack. ${DISPATCH_PHRASES[problem.code]}`,
              MAX_HANDOFF_REASON,
            ),
          }),
          actor,
        );
      } catch (writing) {
        options.logError?.(writing);
      }
      return cloudRefusal(error);
    }
    if (!confirmed) {
      notes.push(
        'cloud-agents had not said the run began when the time was up. The run is read from cloud-agents below and is not assumed to have started or not.',
      );
    }
    return readCloudHandoffView(deps, sliceKey, request.task, options, { notes });
  } finally {
    options.gate.leave(place);
  }
}

/**
 * Reads how the latest cloud run of a ticket stands and, if it has ended in a way that can be said
 * (a branch pushed, nothing to push, a push that failed), writes one line saying so on the ticket,
 * once. A run still going, and a push that is not known, write nothing.
 */
export async function checkCloudHandoff(
  deps: Deps,
  sliceKey: string,
  taskKey: string | undefined,
  actor: User,
  options: CloudHandoffOptions,
): Promise<CloudHandoffView> {
  const prepared = await prepareCloud(sharedNotes(deps), sliceKey, taskKey);
  if (!prepared.ok) throw new HandoffRequestError(prepared.code, prepared.status, prepared.reason);
  const key = prepared.target.key;
  const held = await readHandoff(deps.tracker, prepared.target.slice.key);
  if (held.state === 'unreadable') {
    throw new HandoffRequestError('handoff_note_unreadable', 409, unreadableWords(held.on));
  }
  const record = held.state === 'read' ? held.record : null;
  const started = lastCloudStart(record, key);
  if (started?.session === undefined) {
    // A space is made and no session yet (it was waiting for the plan): reading it is what a check is for.
    if (spacesOf(sharedNotes(deps)) !== null && record?.space !== undefined) {
      return readCloudHandoffView(deps, sliceKey, taskKey, options);
    }
    throw new HandoffRequestError(
      'nothing_to_check',
      409,
      'There is no cloud hand-off of this ticket to check.',
    );
  }
  let summary: CloudSummary;
  try {
    summary = await prepared.dispatch.readSummary(started.session);
  } catch (error) {
    return cloudRefusal(error);
  }
  const notes: string[] = [];
  const end = cloudEndOf(summary);
  if (end !== null && !cloudEndRecorded(record, key, started.session)) {
    const ended: HandoffLine = {
      at: stampOf(deps, options),
      key,
      event: end.event,
      mode: 'cloud',
      preset: CLOUD_HANDOFF_PRESET,
      branch: started.branch,
      session: started.session,
      ...(end.event === 'finished'
        ? end.commits === undefined
          ? {}
          : { commits: Math.min(end.commits, 100_000) }
        : { reason: end.reason }),
    };
    try {
      await appendHandoff(deps, prepared.target.slice.key, HandoffLineSchema.parse(ended), actor);
    } catch (error) {
      options.logError?.(error);
      notes.push(
        'The line saying how the run ended could not be written on the ticket. The run is as cloud-agents said all the same.',
      );
    }
  }
  return readCloudHandoffView(deps, sliceKey, taskKey, options, { notes, summary });
}
