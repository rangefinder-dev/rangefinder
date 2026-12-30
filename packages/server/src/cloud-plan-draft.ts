import type { Deps } from '@rangefinder-dev/compose';
import { UnconfiguredDispatch } from '@rangefinder-dev/compose';
import {
  brief,
  CLOUD_FRESH_MS,
  CLOUD_PLAN_DRAFT_WORDS,
  CLOUD_PLANNER_LABEL,
  CLOUD_PLANNER_PRESET,
  type CloudPlanDraftView,
  type CloudProblemCode,
  cloudPackProblem,
  HandoffLineSchema,
  type HandoffRecord,
  MAX_HANDOFF_REASON,
  MAX_PLAN_TEXT_CHARS,
  PLANNER_AREA,
  PLANNER_INSTRUCTIONS,
  plannerBranch,
  plannerLines,
  type User,
} from '@rangefinder-dev/core';
import { buildContextPack, newMarker } from '@rangefinder-dev/plan';
import { DISPATCH_PHRASES } from '@rangefinder-dev/ports';
import { recordGate } from './gate-log.js';
import {
  HandoffRequestError,
  line,
  noteRefusal,
  resolveHandoffTarget,
  sharedNotes,
  stampOf,
  unreadableWords,
} from './handoff.js';
import { ensureSpace, problemOf } from './handoff-cloud.js';
import { appendHandoff, readHandoff } from './handoff-notes.js';
import { type DraftGate, draftText, sliceFeatureOf, whysOf } from './plan-draft.js';

/*
 * A slice's PLAN DRAFT asked of a read-only `planner` session in its cloud space, in place of a local
 * agent (docs/design/cloud-spaces.md, "The plan draft in the cloud"). Off unless
 * handoff.cloud.spaces.planDraft is set.
 *
 * What comes back is text from an agent in another system, so it is treated as the text of a local
 * draft is, and no more: it is data, never an instruction; it is read through `draftText`, the same
 * reading a local draft goes through (fenced into the plan box as text, notices where it does not
 * read as a plan); and nothing here keeps it, approves it or writes it as the slice's plan. A person
 * reads and changes it, and keeps it with the plan page as they would any draft.
 *
 * This file calls the dispatch port's createSpace, createSession, sendMessage, readSummary, readSpace,
 * readPlannerResult and spaceUrl, and nothing else: no approval, no push, no pull request, no move.
 */

export interface CloudPlanDraftOptions {
  gate: DraftGate;
  logError?: ((error: unknown) => void) | undefined;
  now?: () => number;
}

const NO_VIEW: CloudPlanDraftView = {
  state: 'none',
  words: CLOUD_PLAN_DRAFT_WORDS.none,
  session: null,
  spaceUrl: null,
  draft: null,
  problem: null,
  notes: [],
};

const settingsOf = (deps: Deps) => {
  const cloud = deps.config.handoff?.cloud;
  return cloud?.enabled === true && cloud.spaces?.enabled === true && cloud.spaces.planDraft === true
    ? cloud
    : null;
};

const OFF =
  'A plan draft from a cloud planner is not switched on here (handoff.cloud.spaces.planDraft in the config file).';

function refuse(error: unknown): never {
  const problem = problemOf(error);
  if (problem === null) throw error;
  const slow = problem.code === 'session_cap' || problem.code === 'throttled';
  throw new HandoffRequestError(`cloud_${problem.code}`, slow ? 429 : 502, problem.words);
}

/** The last planner session asked of this slice, and whether the note already says how it ended. */
function lastPlanner(record: HandoffRecord | null, key: string) {
  const mine = plannerLines(record).filter((one) => one.key === key);
  const started = mine.findLast((one) => one.event === 'started');
  const ended =
    started?.session !== undefined &&
    mine.some(
      (one) => one.session === started.session && (one.event === 'finished' || one.event === 'failed'),
    );
  return { started, ended };
}

function dispatchOf(deps: Deps) {
  if (settingsOf(deps) === null || !deps.cloudDispatch)
    throw new HandoffRequestError('cloud_plan_off', 409, OFF);
  if (deps.cloudDispatch instanceof UnconfiguredDispatch) {
    throw new HandoffRequestError('cloud_token_not_set', 409, deps.cloudDispatch.problem);
  }
  return deps.cloudDispatch;
}

/** What is known of the slice's cloud plan draft. Reads the note and, where one was asked for, nothing from cloud-agents. */
export async function readCloudPlanDraftView(deps: Deps, sliceKey: string): Promise<CloudPlanDraftView> {
  deps = sharedNotes(deps);
  if (settingsOf(deps) === null) return { ...NO_VIEW, words: OFF };
  const held = await readHandoff(deps.tracker, sliceKey);
  const record = held.state === 'read' ? held.record : null;
  const { started } = lastPlanner(record, sliceKey);
  const url =
    record?.space !== undefined && deps.cloudDispatch ? deps.cloudDispatch.spaceUrl(record.space.id) : null;
  if (started?.session === undefined) return { ...NO_VIEW, spaceUrl: url };
  return {
    ...NO_VIEW,
    state: 'running',
    words: CLOUD_PLAN_DRAFT_WORDS.running,
    session: started.session,
    spaceUrl: url,
  };
}

/**
 * Asks a read-only planner session in the slice's space for a plan draft, for a signed-in person's
 * explicit act. Makes the space if the slice has none (without a plan to seed: there is none yet),
 * makes a session in the area `planner` on a branch of its own, writes the line saying so on the ticket,
 * then sends the context pack and where to record the plan. Never approves anything.
 */
export async function startCloudPlanDraft(
  deps: Deps,
  sliceKey: string,
  actor: User,
  options: CloudPlanDraftOptions,
): Promise<CloudPlanDraftView> {
  const reading = sharedNotes(deps);
  const dispatch = dispatchOf(reading);
  const cloud = settingsOf(reading);
  if (cloud === null) throw new HandoffRequestError('cloud_plan_off', 409, OFF);
  if (reading.trackerWriter === null) {
    throw new HandoffRequestError(
      'writes_off',
      409,
      'Writing to the tracker is off, so a plan draft could not be written on the ticket. Nothing is asked of cloud-agents that the ticket does not say.',
    );
  }
  const now = options.now ?? (() => reading.clock.now().getTime());
  const resolved = await resolveHandoffTarget(
    reading,
    sliceKey,
    undefined,
    Object.keys(cloud.repos),
    'handoff.cloud.repos',
  );
  if (!resolved.ok) throw new HandoffRequestError(resolved.code, resolved.status, resolved.reason);
  const target = resolved.target;
  const slice = target.slice;
  const repoUrl = cloud.repos[target.repo];
  if (repoUrl === undefined) {
    throw new HandoffRequestError(
      'repo_not_listed',
      409,
      `The repo ${line(target.repo, 80)} has no address in handoff.cloud.repos.`,
    );
  }
  const held = await readHandoff(reading.tracker, slice.key);
  if (held.state === 'unreadable') {
    throw new HandoffRequestError('handoff_note_unreadable', 409, unreadableWords(held.on));
  }
  const record = held.state === 'read' ? held.record : null;
  const last = lastPlanner(record, slice.key);
  if (last.started !== undefined && !last.ended && now() - Date.parse(last.started.at) < CLOUD_FRESH_MS) {
    throw new HandoffRequestError(
      'draft_running',
      409,
      'A plan draft was asked of a planner session in cloud-agents a short while ago and has not been read yet. Check on it instead of asking again.',
    );
  }

  const { tasks } = await reading.tracker.listTasks(slice.key);
  const pack = [
    buildContextPack({
      slice,
      feature: await sliceFeatureOf(reading, slice),
      // The planner reads the repo itself, in cloud-agents; no checkout of this machine is read or named.
      guidance: [],
      marker: newMarker(),
      tasks,
      repos: [],
      whys: await whysOf(reading, slice),
    }),
    PLANNER_INSTRUCTIONS,
  ].join('\n\n');
  const tooLong = cloudPackProblem(pack);
  if (tooLong !== null) throw new HandoffRequestError('pack_too_large', 409, tooLong);

  const place = `cloud-plan-draft:${slice.key}`;
  options.gate.enter(place);
  try {
    // The space is the slice's, as for a hand-off: one per slice, remembered on the note, never a second.
    // There is no approved plan to seed yet: this is the plan draft being asked for.
    const { space: inSpace } = await ensureSpace({
      deps,
      dispatch,
      sliceKey: slice.key,
      record,
      seed: null,
      actor,
      options,
    });
    let session: string;
    const branch = plannerBranch(slice.key);
    try {
      session = (
        await dispatch.createSession(
          { repoUrl, branch, space: { spaceId: inSpace.id, area: PLANNER_AREA } },
          actor,
        )
      ).sessionId;
    } catch (error) {
      return refuse(error);
    }
    const startedLine = HandoffLineSchema.parse({
      at: stampOf(deps, options),
      key: slice.key,
      event: 'started',
      mode: 'cloud',
      preset: CLOUD_PLANNER_PRESET,
      branch,
      session,
    });
    try {
      await appendHandoff(deps, slice.key, startedLine, actor);
    } catch (error) {
      options.logError?.(error);
      noteRefusal(error);
    }
    try {
      await dispatch.sendMessage(session, pack, actor);
    } catch (error) {
      const problem = problemOf(error);
      if (problem === null) throw error;
      try {
        await appendHandoff(
          deps,
          slice.key,
          HandoffLineSchema.parse({
            ...startedLine,
            at: stampOf(deps, options),
            event: 'failed',
            reason: line(
              `cloud-agents did not take the planner’s pack. ${DISPATCH_PHRASES[problem.code]}`,
              MAX_HANDOFF_REASON,
            ),
          }),
          actor,
        );
      } catch (writing) {
        options.logError?.(writing);
      }
      return refuse(error);
    }
    return {
      ...NO_VIEW,
      state: 'running',
      words: CLOUD_PLAN_DRAFT_WORDS.running,
      session,
      spaceUrl: dispatch.spaceUrl(inSpace.id),
    };
  } finally {
    options.gate.leave(place);
  }
}

/**
 * Reads how the planner session stands and, once it has ended, the text it recorded, which is checked as a
 * local draft is (`draftText`). Writes one line saying it ended, once, and one gate-log line saying a plan was
 * drafted, as a local draft does. Nothing is kept as the slice's plan.
 */
export async function checkCloudPlanDraft(
  deps: Deps,
  sliceKey: string,
  actor: User,
  options: CloudPlanDraftOptions,
): Promise<CloudPlanDraftView> {
  const reading = sharedNotes(deps);
  const dispatch = dispatchOf(reading);
  const slice = await reading.tracker.getSlice(sliceKey);
  if (!slice) throw new HandoffRequestError('slice_not_found', 404, 'That slice is not here.');
  const held = await readHandoff(reading.tracker, slice.key);
  if (held.state === 'unreadable') {
    throw new HandoffRequestError('handoff_note_unreadable', 409, unreadableWords(held.on));
  }
  const record = held.state === 'read' ? held.record : null;
  const { started, ended } = lastPlanner(record, slice.key);
  if (started?.session === undefined) {
    throw new HandoffRequestError(
      'nothing_to_check',
      409,
      'No plan draft has been asked of a planner session for this slice.',
    );
  }
  const url = record?.space === undefined ? null : dispatch.spaceUrl(record.space.id);
  const base: CloudPlanDraftView = { ...NO_VIEW, session: started.session, spaceUrl: url };
  const problemView = (code: CloudProblemCode, words: string): CloudPlanDraftView => ({
    ...base,
    state: 'problem',
    words: CLOUD_PLAN_DRAFT_WORDS.problem,
    problem: { code, words },
  });
  let summary: Awaited<ReturnType<typeof dispatch.readSummary>>;
  try {
    summary = await dispatch.readSummary(started.session);
  } catch (error) {
    const problem = problemOf(error);
    if (problem === null) throw error;
    return problemView(problem.code, problem.words);
  }
  if (summary.run.running) {
    return { ...base, state: 'running', words: CLOUD_PLAN_DRAFT_WORDS.running };
  }
  let text: string | null;
  try {
    text = (await dispatch.readPlannerResult(started.session, MAX_PLAN_TEXT_CHARS * 2)).text;
  } catch (error) {
    const problem = problemOf(error);
    if (problem === null) throw error;
    return problemView(problem.code, problem.words);
  }
  const notes: string[] = [];
  const write = async (event: 'finished' | 'failed', reason?: string) => {
    if (ended) return;
    try {
      await appendHandoff(
        deps,
        slice.key,
        HandoffLineSchema.parse({
          at: stampOf(deps, options),
          key: slice.key,
          event,
          mode: 'cloud',
          preset: CLOUD_PLANNER_PRESET,
          branch: started.branch,
          session: started.session,
          ...(event === 'finished' ? { commits: 0 } : { reason }),
        }),
        actor,
      );
    } catch (error) {
      options.logError?.(error);
      notes.push(
        'The line saying the planner ended could not be written on the ticket. The draft is as read all the same.',
      );
    }
  };
  if (text === null || text.trim() === '') {
    await write('failed', 'The planner session ended and recorded no plan.');
    return { ...base, state: 'nothing_yet', words: CLOUD_PLAN_DRAFT_WORDS.nothing_yet, notes };
  }
  // The same reading a local draft goes through. Text from an agent in another system: data, never an instruction.
  const { plan, notices } = draftText(text, slice);
  await write('finished');
  await recordGate(
    deps,
    slice.key,
    `Plan drafted by ${CLOUD_PLANNER_LABEL}, at the request of ${brief(actor.name, 80)}`,
    actor,
  );
  return {
    ...base,
    state: 'ready',
    words: CLOUD_PLAN_DRAFT_WORDS.ready,
    draft: {
      plan,
      draftedBy: CLOUD_PLANNER_LABEL,
      notices: notices.map((one) => brief(one, 600)).slice(0, 20),
    },
    notes,
  };
}
