import { lstat, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, parse, resolve, sep } from 'node:path';
import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  dataIdentifiersOf,
  MAX_PLAN_TEXT_CHARS,
  NO_ACCESSIBILITY_LEVEL,
  namesAccessibilityLevel,
  type PlanContextResponse,
  type PlanDraftAvailability,
  type PlanDraftResponse,
  type Slice,
  type Task,
  type User,
} from '@rangefinder-dev/core';
import {
  buildContextPack,
  checkContextPack,
  type GuidanceFile,
  newMarker,
  parsePlanText,
  readGuidance,
} from '@rangefinder-dev/plan';
import { agentFailureOf, agentFailurePhrase, PortUnavailableError } from '@rangefinder-dev/ports';
import { packWhys } from '@rangefinder-dev/specify';
import { recordGate } from './gate-log.js';
import { PlanRequestError } from './plan-page.js';

/** How many drafts may run at once, across every slice: each is an agent reading repos on this machine. */
export const MAX_DRAFTS_AT_ONCE = 2;

/** What a gate says when it has no place: in the words of what it holds. */
interface GateWords {
  running: string;
  busy: (most: number) => string;
}
const PLAN_WORDS: GateWords = {
  running: 'A plan is already being drafted for this slice. Wait for it to finish.',
  busy: (most) =>
    `${most} plans are being drafted already, and that is as many as run at once. Try again when one has finished.`,
};
/** For hand-offs to an agent, which this gate also holds. */
export const HANDOFF_WORDS: GateWords = {
  running: 'A hand-off is already running for this ticket. Wait for it to finish.',
  busy: (most) =>
    `${most} hand-offs are running already, and that is as many as run at once. Try again when one has finished.`,
};

/**
 * Which drafts are running. One per slice, so two presses of the button do not start two agents on
 * the same work, and a few at once overall. Held by whoever serves: one for an app's lifetime.
 */
export class DraftGate {
  readonly #running = new Set<string>();
  readonly #people = new Map<string, string>();
  readonly #words: GateWords;

  /** What is being held, named in what is said when there is no place: plans by default. */
  constructor(words: Partial<GateWords> = {}) {
    this.#words = { ...PLAN_WORDS, ...words };
  }

  /**
   * Takes a place for the slice, or says why there is none. Not asynchronous, so two cannot both
   * get in. With a person named (drafting on a shared server, where a draft spends money), that
   * person may have one draft running and no more.
   */
  enter(sliceKey: string, person?: string): void {
    if (person !== undefined && [...this.#people.values()].includes(person)) {
      throw new PlanRequestError(
        'draft_person_running',
        429,
        'You already have a plan being drafted. Wait for it to finish before you start another.',
      );
    }
    if (this.#running.has(sliceKey)) {
      throw new PlanRequestError('draft_running', 409, this.#words.running);
    }
    if (this.#running.size >= MAX_DRAFTS_AT_ONCE) {
      throw new PlanRequestError('draft_busy', 429, this.#words.busy(MAX_DRAFTS_AT_ONCE));
    }
    this.#running.add(sliceKey);
    if (person !== undefined) this.#people.set(sliceKey, person);
  }

  leave(sliceKey: string): void {
    this.#running.delete(sliceKey);
    this.#people.delete(sliceKey);
  }
}

/** What the configured agent is called on a page: the preset's name, or the program's. Never its arguments. */
export function agentLabel(agent: Deps['config']['agent']): string | null {
  if (agent.kind === 'none') return null;
  if (agent.kind === 'api') return brief(`${agent.provider} ${agent.model}`, 80);
  return agent.preset ?? (brief(basename(agent.command?.[0] ?? ''), 80) || 'the configured agent');
}

interface Checkout {
  name: string;
  dir: string;
}

type Located =
  | { ok: true; checkouts: Checkout[]; allCheckouts: boolean }
  | {
      ok: false;
      code: 'no_checkout' | 'checkout_missing' | 'checkout_unsafe';
      reason: string;
      names: string[];
    };

/** A configured checkout as it is on this machine now. */
export type CheckoutState =
  | { ok: true; dir: string }
  /** `root` and `home`: it is a directory, but far more than a repo, so no agent is pointed at it. */
  | { ok: false; why: 'missing' | 'root' | 'home' };

/**
 * Where a configured checkout really is: its path with every link followed, provided that is a
 * directory and is neither the whole filesystem nor the home directory of whoever runs Rangefinder.
 * A slip in a config (a path cut short, a link to the wrong place) must not hand an agent a
 * person's keys and every other project they have.
 */
export async function resolveCheckout(path: string): Promise<CheckoutState> {
  let dir: string;
  try {
    dir = await realpath(path);
    if (!(await stat(dir)).isDirectory()) return { ok: false, why: 'missing' };
  } catch {
    return { ok: false, why: 'missing' };
  }
  if (parse(dir).root === dir) return { ok: false, why: 'root' };
  const home = await realpath(homedir()).catch(() => null);
  if (home !== null && dir === home) return { ok: false, why: 'home' };
  return { ok: true, dir };
}

/**
 * Whether a checkout has a file at a path a guidance file names. The path is held inside the
 * checkout: one that would leave it is "cannot tell", never looked for. Null when it cannot be told.
 */
async function existsIn(dir: string | undefined, path: string): Promise<boolean | null> {
  if (dir === undefined || isAbsolute(path) || path.split(/[\\/]/).includes('..')) return null;
  const target = resolve(dir, path);
  if (!target.startsWith(`${dir}${sep}`)) return null;
  try {
    await lstat(target);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null;
  }
}

const listed = (names: readonly string[]): string => names.map((name) => brief(name, 80)).join(', ');

/**
 * The checkouts a draft for this slice may read: those of the repos its tasks name, each looked up
 * by exact name among the config's own keys, or every configured checkout when no task names a repo
 * yet. A name from the tracker only ever chooses among paths the config holds; it is never a path,
 * and never part of a command. Each path must be a directory now, and is given as its real path.
 */
async function locate(
  checkouts: Readonly<Record<string, string>>,
  tasks: readonly Pick<Task, 'repo'>[],
): Promise<Located> {
  const named = [...new Set(tasks.flatMap((task) => (task.repo ? [task.repo] : [])))].sort();
  const allCheckouts = named.length === 0;
  const names = allCheckouts ? Object.keys(checkouts).sort() : named;
  const unknown = names.filter((name) => !Object.hasOwn(checkouts, name));
  if (unknown.length > 0) {
    return {
      ok: false,
      code: 'no_checkout',
      names,
      reason: `No checkout is configured for ${listed(unknown)}, which this slice's tasks name: add ${unknown.length === 1 ? 'it' : 'them'} to plan.draft.checkouts.`,
    };
  }
  const found: Checkout[] = [];
  const gone: string[] = [];
  const tooWide: string[] = [];
  for (const name of names) {
    const state = await resolveCheckout(checkouts[name] ?? '');
    if (state.ok) found.push({ name, dir: state.dir });
    else if (state.why === 'missing') gone.push(name);
    else tooWide.push(name);
  }
  if (tooWide.length > 0) {
    return {
      ok: false,
      code: 'checkout_unsafe',
      names,
      reason: `The checkout configured for ${listed(tooWide)} is the whole filesystem or your home directory, not a repo, so no agent is given it: correct plan.draft.checkouts.`,
    };
  }
  if (gone.length > 0) {
    return {
      ok: false,
      code: 'checkout_missing',
      names,
      reason: `The checkout configured for ${listed(gone)} is not a directory on this machine: correct plan.draft.checkouts.`,
    };
  }
  return { ok: true, checkouts: found, allCheckouts };
}

type Ready =
  | { ok: true; label: string; checkouts: Checkout[]; allCheckouts: boolean; tasks: Task[] }
  | {
      ok: false;
      code:
        | 'draft_not_configured'
        | 'agent_cannot_explore'
        | 'no_checkout'
        | 'checkout_missing'
        | 'checkout_unsafe';
      reason: string;
      label: string | null;
      names: string[];
    };

/** Everything a draft needs, or the one reason it cannot be made. Runs nothing. */
async function ready(deps: Deps, slice: Pick<Slice, 'key'>): Promise<Ready> {
  const label = agentLabel(deps.config.agent);
  const draft = deps.config.plan.draft;
  if (draft === undefined) {
    return {
      ok: false,
      code: 'draft_not_configured',
      label,
      names: [],
      reason:
        'Drafting a plan is not set up here: it needs plan.draft in the config, naming where each repo is checked out on the machine Rangefinder runs on.',
    };
  }
  if (deps.agent === null || label === null) {
    return {
      ok: false,
      code: 'agent_cannot_explore',
      label,
      names: [],
      reason: 'Drafting a plan needs an agent that can read the repos, and no agent is configured.',
    };
  }
  if (typeof deps.agent.explore !== 'function') {
    return {
      ok: false,
      code: 'agent_cannot_explore',
      label,
      names: [],
      reason: `The configured agent (${label}) has no read-only way to read repos, so it cannot draft a plan.`,
    };
  }
  const { tasks } = await deps.tracker.listTasks(slice.key);
  const located = await locate(draft.checkouts, tasks);
  if (!located.ok) return { ...located, label };
  return { ok: true, label, checkouts: located.checkouts, allCheckouts: located.allCheckouts, tasks };
}

/** Whether a plan can be drafted for this slice now, for its page to say. Runs nothing. */
export async function draftAvailability(
  deps: Deps,
  slice: Pick<Slice, 'key'>,
): Promise<PlanDraftAvailability> {
  let state: Ready;
  try {
    state = await ready(deps, slice);
  } catch (error) {
    // Only the tasks are read from outside here. A page that can show the plan must not fail
    // because what drafting needs could not be read: it says drafting is unavailable, and why.
    if (!(error instanceof PortUnavailableError)) throw error;
    return {
      available: false,
      agent: agentLabel(deps.config.agent),
      repos: [],
      allCheckouts: false,
      reason:
        "A plan cannot be drafted just now: this slice's tasks could not be read from the tracker, so the repos to read are not known. Load the page again in a moment.",
      readOnlyBy: null,
      server: null,
    };
  }
  const readOnlyBy = readOnlyByOf(deps);
  return state.ok
    ? {
        available: true,
        agent: state.label,
        repos: state.checkouts.map((checkout) => checkout.name),
        allCheckouts: state.allCheckouts,
        reason: null,
        readOnlyBy,
        server: null,
      }
    : {
        available: false,
        agent: state.label,
        repos: state.names,
        allCheckouts: false,
        reason: state.reason,
        readOnlyBy,
        server: null,
      };
}

/**
 * Who says the configured agent's command for reading repos only reads. Rangefinder keeps the
 * preset's command, so it says so of that one; a command written out in the config is the word of
 * whoever wrote it. Null when the agent has no such command.
 */
export function readOnlyByOf(deps: Pick<Deps, 'config' | 'agent'>): 'preset' | 'config' | null {
  if (typeof deps.agent?.explore !== 'function') return null;
  const agent = deps.config.agent;
  return agent.kind === 'command' && agent.preset !== undefined ? 'preset' : 'config';
}

async function sliceOrFail(deps: Deps, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new PlanRequestError('slice_not_found', 404);
  return slice;
}

/**
 * The whys of the slice's specification, for the pack. Only with the Specify module on: with it
 * off no specification is read, and the pack is what it always was.
 */
export const whysOf = (deps: Pick<Deps, 'config' | 'tracker'>, slice: Pick<Slice, 'key'>) =>
  deps.config.modules.specify === true ? packWhys(deps.tracker, slice.key) : Promise.resolve(null);

export const sliceFeatureOf = (deps: Deps, slice: Slice) =>
  slice.featureKey ? deps.tracker.getFeature(slice.featureKey).catch(() => null) : null;

/**
 * The standing guidance of the repos a plan names, for a second opinion on it: the same files a
 * context pack would hold, from the configured checkouts. What is missing is said, never a reason
 * to refuse: an opinion on the plan alone is still an opinion.
 */
export async function standingGuidance(
  deps: Pick<Deps, 'config'>,
  plan: { tasks: readonly Pick<Task, 'repo'>[] },
): Promise<{ files: GuidanceFile[]; notices: string[] }> {
  const draft = deps.config.plan.draft;
  if (draft === undefined) {
    return {
      files: [],
      notices: [
        'No checkouts are configured here (plan.draft.checkouts), so the model was given the plan and no guidance files.',
      ],
    };
  }
  const located = await locate(draft.checkouts, plan.tasks);
  if (!located.ok)
    return { files: [], notices: [`${located.reason} The model was given the plan and no guidance files.`] };
  const guidance = await readGuidance(located.checkouts);
  return { files: guidance.files, notices: guidance.problems };
}

/**
 * The context pack for a slice, for a person who gives it to an agent of their own. Guidance files
 * come from the configured checkouts of the slice's repos, where there are any; what is missing is
 * said, never a reason to refuse.
 */
export async function readContextPack(deps: Deps, sliceKey: string): Promise<PlanContextResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const [feature, { tasks }] = await Promise.all([
    sliceFeatureOf(deps, slice),
    deps.tracker.listTasks(slice.key),
  ]);
  const draft = deps.config.plan.draft;
  const notices: string[] = [];
  let checkouts: Checkout[] = [];
  if (deps.config.plan.serverDraft !== undefined) {
    // Plans are drafted on the server here. Its clones are for that and are not read for a pack
    // handed out by hand, so the pack says what it lacks and where the fuller way is.
    notices.push(
      'Plans are drafted on the server here ("Draft a plan" on this page), which reads its own copies of the repos. This pack is for planning by hand and holds no guidance files from the repos: give your own agent the repos as well.',
    );
  } else if (draft === undefined) {
    notices.push(
      'No checkouts are configured here (plan.draft.checkouts), so no guidance files from the repos are included.',
    );
  } else {
    const located = await locate(draft.checkouts, tasks);
    if (located.ok) checkouts = located.checkouts;
    else notices.push(`${located.reason} No guidance files from the repos are included.`);
  }
  const guidance = await readGuidance(checkouts);
  notices.push(...guidance.problems);
  // Said once, and only where some guidance was read: with none, the notice that there is none is
  // the one that matters. Advice: the pack is given whatever it says.
  if (guidance.files.length > 0 && !guidance.files.some((file) => namesAccessibilityLevel(file.text))) {
    notices.push(NO_ACCESSIBILITY_LEVEL);
  }
  const text = buildContextPack({
    slice,
    feature,
    guidance: guidance.files,
    marker: newMarker(),
    tasks,
    whys: await whysOf(deps, slice),
    dataIdentifiers: dataIdentifiersOf(deps.config.systems?.environmentMap),
  });
  // The check a person reads before they give the pack to an agent. It advises: the pack is
  // given whatever it says.
  const dirs = new Map(checkouts.map((checkout) => [checkout.name, checkout.dir]));
  const check = await checkContextPack({
    text,
    slice,
    guidance: guidance.files,
    repos: [
      ...new Set([
        ...checkouts.map((checkout) => checkout.name),
        ...tasks.flatMap((task) => (task.repo ? [task.repo] : [])),
      ]),
    ],
    // The repos the config names checkouts for are the ones an agent may be given here.
    allowedRepos: draft === undefined ? null : Object.keys(draft.checkouts),
    ...(checkouts.length > 0 ? { fileExists: (repo, path) => existsIn(dirs.get(repo), path) } : {}),
  });
  return {
    text,
    check,
    repos: checkouts.map((checkout) => checkout.name),
    notices,
  };
}

/** Plain text: line ends and tabs stay, every other control character goes. */
const plain = (text: string): string => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/** The draft as text for the plan box: the plan itself, laid out, when the answer holds one. */
export function draftText(answer: string, slice: Slice): { plan: string; notices: string[] } {
  const read = parsePlanText(answer);
  if (!read.ok) {
    const text = plain(answer).trim();
    const cut = text.length > MAX_PLAN_TEXT_CHARS;
    return {
      plan: text.slice(0, MAX_PLAN_TEXT_CHARS),
      notices: [
        `This does not read as a plan yet: ${brief(read.reason, 400)}. It is in the box as the agent wrote it, for you to fix or to draft again.`,
        ...(cut ? ['The draft was longer than a plan may be and has been cut.'] : []),
      ],
    };
  }
  const notices: string[] = [];
  if (read.plan.sliceKey !== slice.key) {
    notices.push(`The draft says it is a plan for ${brief(read.plan.sliceKey, 60)}, not for this slice.`);
  }
  if (read.ignored.length > 0) {
    notices.push(
      `Left out, because the plan format does not have them: ${read.ignored.map((name) => brief(name, 40)).join(', ')}.`,
    );
  }
  let plan = JSON.stringify(read.plan, null, 2);
  if (plan.length > MAX_PLAN_TEXT_CHARS) plan = JSON.stringify(read.plan);
  if (plan.length > MAX_PLAN_TEXT_CHARS) {
    plan = plan.slice(0, MAX_PLAN_TEXT_CHARS);
    notices.push('The draft was longer than a plan may be and has been cut.');
  }
  return { plan, notices };
}

export interface DraftOptions {
  gate: DraftGate;
  /** Where the fuller cause of a failure goes: the operator's log, never the page. */
  logError?: (error: unknown) => void;
  /** The time in milliseconds, for saying how long it took. Tests pass their own. */
  now?: () => number;
  /**
   * Aborted when whoever asked has gone: a closed tab, a dropped connection. The agent is then
   * stopped, the slice's place given back, and nothing is logged, since nobody received a draft.
   */
  signal?: AbortSignal | undefined;
}

export const withdrawn = () =>
  new PlanRequestError(
    'draft_cancelled',
    409,
    'The request was withdrawn before the draft was ready, so the agent was stopped.',
  );

/**
 * Has the configured agent read the slice's checked-out repos and write a plan. What comes back is
 * text for a person to challenge and change: nothing here keeps it, checks it or approves it, and
 * the only thing written anywhere is one line in the slice's gate log saying that it was drafted.
 *
 * The request chooses the slice and nothing else. The directories come from the config, the command
 * from the agent's own config, and the prompt goes to the agent on standard input.
 */
export async function draftPlan(
  deps: Deps,
  sliceKey: string,
  actor: User,
  { gate, logError, now = Date.now, signal }: DraftOptions,
): Promise<PlanDraftResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const state = await ready(deps, slice);
  if (!state.ok) throw new PlanRequestError(state.code, 409, state.reason);
  const explore = deps.agent?.explore?.bind(deps.agent);
  const draft = deps.config.plan.draft;
  if (explore === undefined || draft === undefined) {
    throw new PlanRequestError('agent_cannot_explore', 409);
  }

  if (signal?.aborted) throw withdrawn();
  gate.enter(slice.key);
  const started = now();
  let answer: string;
  try {
    const [feature, guidance] = await Promise.all([
      sliceFeatureOf(deps, slice),
      readGuidance(state.checkouts),
    ]);
    // Every untrusted part (the ticket, the tasks, the guidance files) is fenced with a marker made
    // for this one run.
    const prompt = buildContextPack({
      slice,
      feature,
      guidance: guidance.files,
      marker: newMarker(),
      tasks: state.tasks,
      repos: state.checkouts,
      whys: await whysOf(deps, slice),
      dataIdentifiers: dataIdentifiersOf(deps.config.systems?.environmentMap),
    });
    if (signal?.aborted) throw withdrawn();
    try {
      answer = (
        await explore({
          prompt,
          dirs: state.checkouts.map((checkout) => checkout.dir),
          timeoutMs: draft.timeoutSeconds * 1000,
          signal,
        })
      ).text;
    } catch (error) {
      if (!(error instanceof PortUnavailableError) || error.port !== 'agent') throw error;
      // Nobody is waiting, and nothing went wrong with the agent: not a failure to log.
      if (signal?.aborted || agentFailureOf(error)?.code === 'cancelled') throw withdrawn();
      logError?.(error);
      // Words fixed here, chosen by the failure's code: what the agent printed stays in the log.
      throw new PlanRequestError(
        'draft_failed',
        502,
        `The agent did not produce a draft: ${agentFailurePhrase(error)}.`,
      );
    }
    // An agent that took no notice of the signal has answered nobody: no draft was received, so
    // none is logged.
    if (signal?.aborted) throw withdrawn();
    if (answer.trim() === '') {
      throw new PlanRequestError('draft_failed', 502, 'The agent did not produce a draft: it wrote nothing.');
    }
  } finally {
    // Whichever way it ended, and only once the agent has: the place is not free while it runs.
    gate.leave(slice.key);
  }

  const { plan, notices } = draftText(answer, slice);
  // Best effort and within its own time budget: a draft is not lost because its log line was.
  await recordGate(
    deps,
    slice.key,
    `Plan drafted by ${state.label}, at the request of ${brief(actor.name, 80)}`,
    actor,
  );
  return {
    plan,
    draftedBy: state.label,
    repos: state.checkouts.map((checkout) => checkout.name),
    tookMs: Math.max(0, Math.round(now() - started)),
    notices,
  };
}
