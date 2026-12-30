import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  checkWorktreeDir,
  createWorktree,
  defaultWorktreeDir,
  gitVersion,
  inspectWorktree,
  removeWorktree,
  WorktreeError,
  worktreePath,
} from '@rangefinder-dev/checkouts';
import type { Deps } from '@rangefinder-dev/compose';
import { canEdit, editRunsCommands, resolveEditCommand } from '@rangefinder-dev/compose';
import {
  type BrokenGate,
  brief,
  HANDOFF_MARKER,
  type HandoffLine,
  type HandoffMode,
  type HandoffRecord,
  type HandoffResult,
  type HandoffStart,
  type HandoffView,
  handoffBranch,
  handoffGateCommentLine,
  handoffPrompt,
  hasVisibleCharacter,
  lastLineFor,
  MAX_HANDOFF_COMMENT,
  MAX_HANDOFF_PACK_CHARS,
  MAX_HANDOFF_REASON,
  MAX_HANDOFF_SAID_CHARS,
  planHash,
  type Slice,
  startIsFresh,
  type Task,
  type User,
  withoutCloudLines,
} from '@rangefinder-dev/core';
import { buildContextPack, newMarker } from '@rangefinder-dev/plan';
import {
  agentFailureOf,
  agentFailurePhrase,
  everyNote,
  NoteNotKeptError,
  NoteOfAnotherError,
  NoteUnreadableError,
  PortUnavailableError,
  taskTitle,
  withoutValues,
} from '@rangefinder-dev/ports';
import { recordGate } from './gate-log.js';
import { brokenHandoffGate, HANDOFF_GATE } from './gates.js';
import { appendHandoff, readHandoff } from './handoff-notes.js';
import { withLearnNotesOnce } from './learn.js';
import { agentLabel, type DraftGate, resolveCheckout, whysOf } from './plan-draft.js';
import { PLAN_APPROVAL_MARKER, PLAN_MARKER, storedPlan } from './plan-page.js';

/** Why a hand-off could not be carried out. `code` is what the API answers with. */
export class HandoffRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status: 400 | 404 | 409 | 429 | 502,
    readonly reason?: string,
  ) {
    super(reason ? `${code}: ${reason}` : code);
    this.name = 'HandoffRequestError';
  }
}

export interface HandoffOptions {
  /** One place per ticket and a few at once: the same gate that holds drafts. */
  gate: DraftGate;
  logError?: ((error: unknown) => void) | undefined;
  now?: () => number;
  signal?: AbortSignal | undefined;
  /** For tests: the git program, and a shorter time limit than the config allows. */
  git?: string | undefined;
  timeoutMs?: number | undefined;
  /** The environment the agent's values are read from. Defaults to this process's. */
  env?: Record<string, string | undefined> | undefined;
}

/** Takes the values of the agent's environment variables out of text: git output carries them as well as the agent's. */
function scrubberFor(deps: Deps, options: HandoffOptions): (text: string) => string {
  const agent = deps.config.agent;
  const names = agent.kind === 'command' ? agent.env : agent.kind === 'api' ? [agent.apiKeyEnv] : [];
  const env = options.env ?? process.env;
  const values = names.map((name) => env[name]);
  return (text) => withoutValues(text, values, 4);
}

/** How long past the time limit a start is taken to be still running. */
const FRESH_GRACE_MS = 5 * 60_000;
const MAX_TASK_LINES = 40;

export const line = (text: string, max = 300): string => brief(text, max);

/** A word for a shell, in single quotes, so that a title or a path is one word whatever it holds. */
export const shellWord = (text: string): string =>
  `'${text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/'/g, `'\\''`)}'`;

type Settings = NonNullable<Deps['config']['handoff']>;

const settingsOf = (deps: Deps): Settings | null =>
  deps.config.handoff?.enabled === true ? deps.config.handoff : null;

const dirOf = (settings: Settings): string => settings.worktreeDir ?? defaultWorktreeDir();

export interface Target {
  slice: Slice;
  task: Task | null;
  key: string;
  title: string;
  repo: string;
  repoDir: string;
  taskText: string[];
  planNote: string | null;
}

type Prepared =
  | { ok: true; settings: Settings; target: Target; mode: HandoffMode; label: string }
  | { ok: false; code: string; status: 404 | 409; reason: string };

const no = (code: string, reason: string, status: 404 | 409 = 409) => ({
  ok: false as const,
  code,
  status,
  reason,
});

/** The plan kept on the slice, when a person has approved that very plan. */
export async function approvedPlan(deps: Deps, slice: Slice) {
  const stored = await storedPlan(deps, slice);
  if (stored === null) return null;
  const hash = planHash(stored.plan);
  const approvals = everyNote(await deps.tracker.getNote(slice.key, PLAN_APPROVAL_MARKER));
  return approvals.some((one) => one.text.startsWith(`Plan ${hash} approved`)) ? stored.plan : null;
}

function planTaskLines(task: {
  title: string;
  id: string;
  changes: string;
  files?: string[] | undefined;
  verify?: string | undefined;
  touches: string[];
  examples: string[];
}): string[] {
  return [
    `Task ${line(task.id, 40)}: ${line(task.title)}`,
    `Changes: ${line(task.changes, 1500)}`,
    ...(task.files && task.files.length > 0 ? [`Files: ${line(task.files.join(', '), 600)}`] : []),
    ...(task.verify ? [`Verify: ${line(task.verify, 600)}`] : []),
    `Touches: ${line(task.touches.join(', ') || 'nothing named', 200)}`,
    `Serves: ${line(task.examples.join(', ') || 'no example named', 400)}`,
  ];
}

export type ResolvedTarget =
  | { ok: true; target: Target }
  | { ok: false; code: string; status: 404 | 409; reason: string };

/**
 * The slice, the task if one is named, and the repo the work is in, from the tracker and the plan:
 * what both hand-offs (on this machine, and in the cloud) agree on before either does its own work.
 * `listed` is the repos the hand-off may use, by the names a task's repo carries.
 */
export async function resolveHandoffTarget(
  deps: Deps,
  sliceKey: string,
  taskKey: string | undefined,
  listed: readonly string[],
  setting = 'handoff.repos',
): Promise<ResolvedTarget> {
  const slice = await deps.tracker.getSlice(sliceKey);
  if (!slice) return no('slice_not_found', 'That slice is not here.', 404);
  const { tasks } = await deps.tracker.listTasks(slice.key);
  let task: Task | null = null;
  if (taskKey !== undefined) {
    task = tasks.find((one) => one.key === taskKey) ?? null;
    if (task === null) return no('task_not_found', 'That task is not one of this slice.', 404);
  }
  const plan = await approvedPlan(deps, slice);
  let repo: string | null;
  let taskText: string[] = [];
  let planNote: string | null = null;
  if (task !== null) {
    if (plan === null) {
      return no(
        'plan_not_approved',
        'This slice has no approved plan, so there is no task text to hand over. Approve a plan first, or hand the slice off.',
      );
    }
    repo = task.repo;
    const planTask = plan.tasks.find((one) => taskTitle(one.title, one.id) === task?.title);
    if (planTask) taskText = planTaskLines(planTask);
    else planNote = 'No task of the approved plan has this ticket’s title, so no task text is included.';
  } else {
    const named = [...new Set(tasks.flatMap((one) => (one.repo ? [one.repo] : [])))];
    const inReach = named.filter((name) => listed.includes(name));
    if (named.length === 0) repo = listed.length === 1 ? (listed[0] ?? null) : null;
    else repo = inReach.length === 1 ? (inReach[0] ?? null) : null;
    if (repo === null) {
      return no(
        inReach.length > 1 || (named.length === 0 && listed.length > 1) ? 'repo_unclear' : 'repo_not_listed',
        inReach.length > 1 || (named.length === 0 && listed.length > 1)
          ? 'This slice names more than one repo you listed. Hand off one of its tasks instead.'
          : `The repos this slice names (${named.map((name) => line(name, 80)).join(', ') || 'none'}) are not listed in ${setting}, so no work is handed off in them.`,
      );
    }
    taskText = plan
      ? plan.tasks
          .filter((one) => one.repo === repo)
          .flatMap((one) => planTaskLines(one))
          .slice(0, MAX_TASK_LINES)
      : [];
    if (plan === null) planNote = 'This slice has no approved plan.';
  }
  if (repo === null || !listed.includes(repo)) {
    return no(
      'repo_not_listed',
      `The repo ${line(repo ?? 'none', 80)} is not listed in ${setting}, so no work is handed off in it.`,
    );
  }
  return {
    ok: true,
    target: {
      slice,
      task,
      key: task?.key ?? slice.key,
      title: task?.title ?? slice.title,
      repo,
      repoDir: '',
      taskText,
      planNote,
    },
  };
}

/** Everything a hand-off needs, or the one reason it cannot be made. Runs nothing. */
async function prepare(
  deps: Deps,
  sliceKey: string,
  taskKey: string | undefined,
  mode: HandoffMode | undefined,
): Promise<Prepared> {
  const settings = settingsOf(deps);
  if (settings === null)
    return no('handoff_off', 'Hand to agent is not switched on here (handoff.enabled in the config file).');
  if (deps.trackerWriter === null) {
    return no(
      'writes_off',
      'Writing to the tracker is off, so a hand-off could not be written on the ticket. Nothing is handed off that the ticket does not say.',
    );
  }
  const resolved = await resolveHandoffTarget(deps, sliceKey, taskKey, settings.repos);
  if (!resolved.ok) return resolved;
  const { slice, task, repo } = resolved.target;
  const { taskText, planNote } = resolved.target;
  const path = deps.config.plan.draft?.checkouts[repo];
  const checkout = path === undefined ? null : await resolveCheckout(path);
  if (checkout === null || !checkout.ok) {
    return no(
      'checkout_missing',
      `The checkout configured for ${line(repo, 80)} is not a repo directory on this machine: correct plan.draft.checkouts.`,
    );
  }
  const allCheckouts = Object.values(deps.config.plan.draft?.checkouts ?? {});
  const wtDir = await checkWorktreeDir(dirOf(settings), allCheckouts);
  if (!wtDir.ok) return no('worktree_dir_unsafe', wtDir.reason);
  if ((await gitVersion()) === null)
    return no('git_missing', 'git was not found on this machine, so no worktree can be made.');
  if (mode === 'run' && settings.mode === 'paste') {
    return no(
      'mode_not_allowed',
      'handoff.mode is paste in the config file, so no agent is started from here. A request can only narrow the mode, never widen it: change the file if you want runs.',
    );
  }
  const chosen = mode ?? settings.mode;
  const label = agentLabel(deps.config.agent);
  if (chosen === 'run') {
    if (deps.agent === null || label === null || typeof deps.agent.edit !== 'function') {
      return no(
        'run_unavailable',
        `The configured agent${label ? ` (${line(label, 60)})` : ''} cannot run with edits enabled here, so it is not run. Use paste: the pack is written for you to give to your own agent.`,
      );
    }
  }
  return {
    ok: true,
    settings,
    mode: chosen,
    label: label ?? 'paste',
    target: {
      slice,
      task,
      key: task?.key ?? slice.key,
      title: task?.title ?? slice.title,
      repo,
      repoDir: checkout.dir,
      taskText,
      planNote,
    },
  };
}

const presetOf = (deps: Deps, mode: HandoffMode): string => {
  if (mode === 'paste') return 'paste';
  const agent = deps.config.agent;
  return agent.kind === 'command' ? (agent.preset ?? 'command') : agent.kind;
};

const freshMs = (settings: Settings, options: HandoffOptions) =>
  (options.timeoutMs ?? settings.timeoutMs) + FRESH_GRACE_MS;

export async function gateFor(deps: Deps, target: Target): Promise<BrokenGate | null> {
  return brokenHandoffGate(deps, { slice: target.slice, task: target.task });
}

export const unreadableWords = (on?: string): string =>
  `The hand-off note on this ticket${on ? ` (on ${line(on, 60)})` : ''} cannot be read: it was typed over, or written by a newer version. It is left as it is and no hand-off is started until it is put right.`;

function resultCommands(
  path: string,
  branch: string,
  key: string,
  title: string,
  uncommitted: boolean,
): string[] {
  const where = `cd ${shellWord(path)}`;
  return [
    ...(uncommitted
      ? [`${where} && git add -A && git commit -m ${shellWord(`${key}: changes from an agent`)}`]
      : []),
    `${where} && git push -u origin ${shellWord(branch)}`,
    `${where} && gh pr create --head ${shellWord(branch)} --title ${shellWord(`${key}: ${line(title, 100)}`)} --body ${shellWord('Handed to an agent by Rangefinder. Read the diff before you merge.')}`,
  ];
}

/** The latest hand-off of a ticket that was not discarded, read from git now. */
async function resultOf(
  deps: Deps,
  settings: Settings,
  repo: string,
  repoDir: string,
  record: HandoffRecord | null,
  key: string,
  title: string,
  options: HandoffOptions,
  extra: { said?: string | null; pack?: string | null; failed?: string | null } = {},
): Promise<{ result: HandoffResult | null; notes: string[] }> {
  const last = lastLineFor(record, key);
  if (last === null || last.event === 'discarded') return { result: null, notes: [] };
  const started = record?.lines.findLast((one) => one.key === key && one.event === 'started');
  // A cloud line is read by the cloud hand-off alone; none reaches here, and none is taken for a worktree.
  if (!started?.commit || started.mode === 'cloud') return { result: null, notes: [] };
  const dir = dirOf(settings);
  const path = worktreePath(dir, repo, last.branch);
  const notes: string[] = [];
  const there = await stat(path).then(
    () => true,
    () => false,
  );
  let state = {
    commitCount: 0,
    commits: [] as Array<{ sha: string; subject: string }>,
    diffStat: '',
    uncommitted: [] as string[],
    uncommittedCount: 0,
  };
  if (there) {
    try {
      state = await inspectWorktree({
        path,
        baseCommit: started.commit,
        repoDir,
        scrub: scrubberFor(deps, options),
        git: options.git,
      });
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      notes.push(error.message);
    }
  } else {
    notes.push(
      'The worktree is no longer on this machine, so the work in it cannot be shown. The branch is in the repo if it was kept.',
    );
  }
  const packFile = `${path}.pack.md`;
  let pack = extra.pack ?? null;
  if (pack === null && started.mode === 'paste') {
    pack = await readFile(packFile, 'utf8').then(
      (text) => text.slice(0, MAX_HANDOFF_PACK_CHARS),
      () => null,
    );
  }
  const failed = last.event === 'failed' ? (last.reason ?? null) : null;
  return {
    result: {
      state: last.event,
      mode: started.mode,
      preset: started.preset,
      branch: last.branch,
      worktree: there ? path : null,
      baseBranch: null,
      baseCommit: started.commit,
      packFile: started.mode === 'paste' && pack !== null ? packFile : null,
      pack,
      said: extra.said ?? null,
      failed: extra.failed ?? failed,
      ...state,
      commands: there ? resultCommands(path, last.branch, key, title, state.uncommittedCount > 0) : [],
    },
    notes,
  };
}

/** For one read-only look: the notes it asks for of a slice are read in one listing and shared. Never kept past a write. */
export const sharedNotes = (deps: Deps): Deps =>
  withLearnNotesOnce(deps, [HANDOFF_MARKER, PLAN_MARKER, PLAN_APPROVAL_MARKER]);

/** The view of one ticket's hand-off: whether it can start, what has been done, what is there now. */
export async function readHandoffView(
  deps: Deps,
  sliceKey: string,
  taskKey: string | undefined,
  options: HandoffOptions,
  extra: { said?: string | null; pack?: string | null; notes?: string[]; failed?: string | null } = {},
): Promise<HandoffView> {
  // One reading of the slice's comments serves every kind of note this look asks for.
  deps = sharedNotes(deps);
  const now = (options.now ?? Date.now)();
  const kind = taskKey === undefined ? 'slice' : 'task';
  const empty = {
    key: taskKey ?? sliceKey,
    kind,
    enabled: false,
    available: false,
    reason: null,
    mode: null,
    agent: null,
    repo: null,
    branch: null,
    gates: [],
    startAnotherNeeded: false,
    lines: [],
    olderLines: 0,
    unreadable: null,
    result: null,
    notes: [],
  } satisfies HandoffView;
  const settings = settingsOf(deps);
  if (settings === null) {
    return {
      ...empty,
      reason: 'Hand to agent is not switched on here (handoff.enabled in the config file).',
    };
  }
  const prepared = await prepare(deps, sliceKey, taskKey, undefined);
  if (!prepared.ok && prepared.status === 404) {
    throw new HandoffRequestError(prepared.code, 404, prepared.reason);
  }
  const held = await readHandoff(deps.tracker, sliceKey);
  const record = held.state === 'read' ? held.record : null;
  const key = taskKey ?? sliceKey;
  const mine = (record?.lines ?? []).filter((one) => one.key === key);
  const unreadable = held.state === 'unreadable' ? unreadableWords(held.on) : null;
  let reason: string | null = prepared.ok ? null : prepared.reason;
  if (reason === null && unreadable !== null) reason = unreadable;
  const view: HandoffView = {
    ...empty,
    enabled: true,
    available: reason === null,
    reason,
    lines: mine.slice(-10),
    olderLines: Math.max(0, mine.length - 10),
    unreadable,
    // A cloud hand-off is the cloud's to say: it holds no worktree here, and does not hold this one back.
    startAnotherNeeded: startIsFresh(withoutCloudLines(record), key, now, freshMs(settings, options)),
    notes: extra.notes ?? [],
  };
  if (!prepared.ok) return view;
  const branch = handoffBranch(key, prepared.target.title);
  const gate = await gateFor(deps, prepared.target);
  const { result, notes } = await resultOf(
    deps,
    settings,
    prepared.target.repo,
    prepared.target.repoDir,
    withoutCloudLines(record),
    key,
    prepared.target.title,
    options,
    extra,
  );
  return {
    ...view,
    mode: prepared.mode,
    agent: prepared.mode === 'paste' ? 'paste' : prepared.label,
    repo: prepared.target.repo,
    branch,
    gates: gate ? [{ id: gate.id, name: gate.name, reason: gate.reason.slice(0, 300) }] : [],
    result,
    notes: [...view.notes, ...notes],
  };
}

export function noteRefusal(error: unknown): never {
  if (error instanceof NoteUnreadableError) {
    throw new HandoffRequestError('handoff_note_unreadable', 409, unreadableWords());
  }
  if (error instanceof NoteOfAnotherError) {
    throw new HandoffRequestError('handoff_note_unreadable', 409, unreadableWords());
  }
  if (error instanceof NoteNotKeptError || error instanceof PortUnavailableError) {
    throw new HandoffRequestError(
      'handoff_not_recorded',
      502,
      'The tracker did not keep the line saying the hand-off was started, so nothing was started.',
    );
  }
  throw error;
}

export const stampOf = (deps: Deps, options: HandoffOptions): string =>
  new Date(options.now ? options.now() : deps.clock.now().getTime()).toISOString();

/**
 * Starts a hand-off for a signed-in person's explicit act: makes the worktree, writes the line
 * saying so on the ticket, then (in run mode) starts the configured agent in it. Never pushes,
 * never opens a pull request, never moves a ticket.
 */
export async function startHandoff(
  deps: Deps,
  sliceKey: string,
  request: HandoffStart,
  actor: User,
  options: HandoffOptions,
): Promise<HandoffView> {
  const reading = sharedNotes(deps);
  const prepared = await prepare(reading, sliceKey, request.task, request.mode);
  if (!prepared.ok) throw new HandoffRequestError(prepared.code, prepared.status, prepared.reason);
  const { settings, target, mode } = prepared;
  const key = target.key;
  const now = options.now ?? Date.now;
  const held = await readHandoff(reading.tracker, target.slice.key);
  if (held.state === 'unreadable')
    throw new HandoffRequestError('handoff_note_unreadable', 409, unreadableWords(held.on));
  const record = held.state === 'read' ? held.record : null;
  if (
    startIsFresh(withoutCloudLines(record), key, now(), freshMs(settings, options)) &&
    request.startAnother !== true
  ) {
    throw new HandoffRequestError(
      'start_another_needed',
      409,
      'A hand-off of this ticket was started a short while ago and has not been recorded as ended. Tick "start another anyway" to make a second one, on its own branch.',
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
  if (options.signal?.aborted)
    throw new HandoffRequestError(
      'handoff_cancelled',
      409,
      'The request was withdrawn, so nothing was started.',
    );
  const place = `handoff:${target.slice.key}:${key}`;
  options.gate.enter(place);
  try {
    // A branch of the ticket that is there already (a second start, or one kept earlier) gets the next number.
    let made: Awaited<ReturnType<typeof createWorktree>> | null = null;
    let branch = '';
    for (let again = 1; again <= 20 && made === null; again += 1) {
      branch = handoffBranch(key, target.title, again);
      try {
        made = await createWorktree({
          repoDir: target.repoDir,
          repoName: target.repo,
          worktreeDir: dirOf(settings),
          branch,
          git: options.git,
        });
      } catch (error) {
        if (
          error instanceof WorktreeError &&
          (error.code === 'branch_exists' || error.code === 'path_exists')
        )
          continue;
        if (error instanceof WorktreeError)
          throw new HandoffRequestError('worktree_failed', 409, error.message);
        throw error;
      }
    }
    if (made === null)
      throw new HandoffRequestError(
        'worktree_failed',
        409,
        'Too many branches of this ticket are there already. Discard some first.',
      );
    const worktree = made;
    const ready = await readyLines(deps, target, gate);
    const prompt = handoffPrompt({
      key,
      title: target.title,
      kind: target.task === null ? 'slice' : 'task',
      repo: target.repo,
      branch: worktree.branch,
      baseCommit: worktree.commit,
      worktree: worktree.path,
      ready,
      taskText: target.taskText,
      planNote: target.planNote,
      contextPack: (await contextPackOf(deps, target)) ?? null,
      canRunCommands: mode === 'paste' ? true : commandsAllowed(deps),
    });
    const startedLine: HandoffLine = {
      at: stampOf(deps, options),
      key,
      event: 'started',
      mode,
      preset: line(presetOf(deps, mode), 40),
      branch: worktree.branch,
      commit: worktree.commit.slice(0, 40),
      ...(request.startAnother === true ? { another: true as const } : {}),
      ...(gate !== null ? { gate: { id: gate.id, comment: comment.slice(0, MAX_HANDOFF_COMMENT) } } : {}),
    };
    try {
      await appendHandoff(deps, target.slice.key, startedLine, actor);
    } catch (error) {
      // Nothing is left that the ticket does not say.
      await removeWorktree({
        repoDir: target.repoDir,
        worktreeDir: dirOf(settings),
        path: worktree.path,
        branch: worktree.branch,
        git: options.git,
      }).catch(() => undefined);
      noteRefusal(error);
    }
    const notes: string[] = [];
    if (gate !== null) {
      const wrote = await recordGate(
        deps,
        target.slice.key,
        handoffGateCommentLine({ gate, comment }),
        actor,
      );
      if (!wrote)
        notes.push(
          'The gate comment is kept on the hand-off note, but its line in the gate log could not be written.',
        );
    }
    if (mode === 'paste') {
      const file = `${worktree.path}.pack.md`;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, prompt.slice(0, MAX_HANDOFF_PACK_CHARS), { mode: 0o600, flag: 'w' });
      return readHandoffView(deps, sliceKey, request.task, options, {
        pack: prompt.slice(0, MAX_HANDOFF_PACK_CHARS),
        notes,
      });
    }
    // Run: the configured agent, with edits on, given the worktree and not started in it.
    let said: string | null = null;
    let failed: string | null = null;
    try {
      const edit = deps.agent?.edit?.bind(deps.agent);
      if (edit === undefined) throw new HandoffRequestError('run_unavailable', 409);
      said = (
        await edit({
          prompt,
          worktree: worktree.path,
          timeoutMs: options.timeoutMs ?? settings.timeoutMs,
          signal: options.signal,
        })
      ).text
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
        .slice(0, MAX_HANDOFF_SAID_CHARS);
    } catch (error) {
      if (error instanceof HandoffRequestError) throw error;
      if (!(error instanceof PortUnavailableError)) throw error;
      options.logError?.(error);
      failed = line(`The agent did not finish: ${agentFailurePhrase(error)}.`, MAX_HANDOFF_REASON);
      if (agentFailureOf(error)?.code === 'cancelled')
        failed = 'The request was withdrawn, so the agent was stopped.';
    }
    let counted = 0;
    try {
      counted = (
        await inspectWorktree({
          path: worktree.path,
          baseCommit: worktree.commit,
          repoDir: target.repoDir,
          scrub: scrubberFor(deps, options),
          git: options.git,
        })
      ).commitCount;
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error;
      failed ??= line(error.message, MAX_HANDOFF_REASON);
    }
    const ended: HandoffLine = {
      at: stampOf(deps, options),
      key,
      event: failed === null ? 'finished' : 'failed',
      mode,
      preset: startedLine.preset,
      branch: worktree.branch,
      ...(failed === null ? { commits: counted } : { reason: failed }),
    };
    try {
      await appendHandoff(deps, target.slice.key, ended, actor);
    } catch (error) {
      options.logError?.(error);
      notes.push(
        'The line saying how the hand-off ended could not be written on the ticket. The work is in the worktree all the same.',
      );
    }
    return readHandoffView(deps, sliceKey, request.task, options, { said, notes, failed });
  } finally {
    options.gate.leave(place);
  }
}

const commandsAllowed = (deps: Deps): boolean => {
  const agent = deps.config.agent;
  return agent.kind === 'command' ? editRunsCommands(agent) : true;
};

type CommandAgentConfig = Extract<Deps['config']['agent'], { kind: 'command' }>;

/**
 * What the agent, started in run mode, is kept from and what it is not, in words: said by
 * `rangefinder check`, and the same as docs/handoff.md. Only the preset's own command is spoken
 * for, since Rangefinder keeps that; a command written out is the word of whoever wrote it.
 */
export function handoffRestrictions(agent: CommandAgentConfig): {
  canRun: boolean;
  program: string | null;
  lines: string[];
} {
  const canRun = canEdit(agent);
  const program = canRun
    ? (resolveEditCommand(agent, '/worktree')?.[0] ?? null)
    : (agent.command?.[0] ?? null);
  const always = [
    'Rangefinder starts the agent in a private empty directory, never in your checkout or the worktree, with only the environment variables agent.env names (and PATH, HOME and the like), a time limit, and bounded output with those values taken out.',
  ];
  if (agent.preset === 'claude-code') {
    return {
      canRun,
      program,
      lines: [
        'the claude-code preset in run mode gives the agent only these tools: Read, Grep, Glob, Edit and Write. It has no shell, so it can run no test and no git: you commit what it changed. Edits are accepted without asking (permission mode acceptEdits) and nothing else is, with slash commands, MCP servers and saved sessions off. The worktree is given with --add-dir.',
        'It does not keep the file tools inside the worktree: what Claude Code lets Edit and Write reach beyond --add-dir is its own, and this has not been run against a real Claude Code here. It does not cut the network: the harness still reaches its model service with your sign-in. Read the diff before you push.',
        ...always,
      ],
    };
  }
  if (agent.preset === 'antigravity') {
    return {
      canRun,
      program,
      lines: [
        'the antigravity preset cannot be run with edits enabled (its command has no way to hold permissions to the worktree), so run mode is refused for it: use paste, and give the pack to your own agent.',
      ],
    };
  }
  return {
    canRun,
    program,
    lines: canRun
      ? [
          'the editCommand is written out in the config, so whoever wrote the config vouches for what it can do: Rangefinder cannot check it. An agent with a shell and your sign-ins could push; Rangefinder itself never does.',
          ...always,
        ]
      : ['no editCommand is written out, so run mode is refused for this agent: use paste.'],
  };
}

export async function readyLines(deps: Deps, _target: Target, gate: BrokenGate | null): Promise<string[]> {
  if (deps.config.modules.specify !== true)
    return ['The ready conditions are not asked here (the Specify module is off).'];
  return gate === null ? ['No ready condition is open.'] : [line(gate.reason, 300)];
}

export async function contextPackOf(deps: Deps, target: Target): Promise<string | null> {
  try {
    const feature = target.slice.featureKey
      ? await deps.tracker.getFeature(target.slice.featureKey).catch(() => null)
      : null;
    const { tasks } = await deps.tracker.listTasks(target.slice.key);
    return buildContextPack({
      slice: target.slice,
      feature,
      guidance: [],
      marker: newMarker(),
      tasks,
      whys: await whysOf(deps, target.slice),
    });
  } catch (error) {
    if (error instanceof PortUnavailableError) return null;
    throw error;
  }
}

/** Removes the worktree and the branch, as the act of the person who asked, and writes a line saying so. */
export async function discardHandoff(
  deps: Deps,
  sliceKey: string,
  taskKey: string | undefined,
  actor: User,
  options: HandoffOptions,
): Promise<HandoffView> {
  const prepared = await prepare(deps, sliceKey, taskKey, undefined);
  if (!prepared.ok) throw new HandoffRequestError(prepared.code, prepared.status, prepared.reason);
  const { settings, target } = prepared;
  const held = await readHandoff(deps.tracker, target.slice.key);
  if (held.state === 'unreadable')
    throw new HandoffRequestError('handoff_note_unreadable', 409, unreadableWords(held.on));
  const record = held.state === 'read' ? held.record : null;
  // Only a hand-off on this machine has a worktree to discard: a cloud run is cloud-agents' to keep or drop.
  const last = lastLineFor(withoutCloudLines(record), target.key);
  if (last === null || last.event === 'discarded') {
    throw new HandoffRequestError(
      'nothing_to_discard',
      409,
      'There is no hand-off of this ticket to discard.',
    );
  }
  const path = worktreePath(dirOf(settings), target.repo, last.branch);
  try {
    await removeWorktree({
      repoDir: target.repoDir,
      worktreeDir: dirOf(settings),
      path,
      branch: last.branch,
      git: options.git,
    });
    await rm(`${path}.pack.md`, { force: true });
  } catch (error) {
    if (error instanceof WorktreeError) throw new HandoffRequestError('discard_failed', 409, error.message);
    throw error;
  }
  try {
    await appendHandoff(
      deps,
      target.slice.key,
      {
        at: stampOf(deps, options),
        key: target.key,
        event: 'discarded',
        mode: last.mode,
        preset: last.preset,
        branch: last.branch,
      },
      actor,
    );
  } catch (error) {
    noteRefusal(error);
  }
  return readHandoffView(deps, sliceKey, taskKey, options);
}

export { checkWorktreeDir, defaultWorktreeDir, gitVersion } from '@rangefinder-dev/checkouts';
export { HANDOFF_GATE };
