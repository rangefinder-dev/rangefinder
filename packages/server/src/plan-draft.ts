import { realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  MAX_PLAN_TEXT_CHARS,
  type PlanContextResponse,
  type PlanDraftAvailability,
  type PlanDraftResponse,
  type Slice,
  type Task,
  type User,
} from '@rangefinder-dev/core';
import { buildContextPack, newMarker, parsePlanText, readGuidance } from '@rangefinder-dev/plan';
import { agentFailurePhrase, PortUnavailableError } from '@rangefinder-dev/ports';
import { recordGate } from './gate-log.js';
import { PlanRequestError } from './plan-page.js';

/** How many drafts may run at once, across every slice: each is an agent reading repos on this machine. */
export const MAX_DRAFTS_AT_ONCE = 2;

/**
 * Which drafts are running. One per slice, so two presses of the button do not start two agents on
 * the same work, and a few at once overall. Held by whoever serves: one for an app's lifetime.
 */
export class DraftGate {
  readonly #running = new Set<string>();

  /** Takes a place for the slice, or says why there is none. Not asynchronous, so two cannot both get in. */
  enter(sliceKey: string): void {
    if (this.#running.has(sliceKey)) {
      throw new PlanRequestError(
        'draft_running',
        409,
        'A plan is already being drafted for this slice. Wait for it to finish.',
      );
    }
    if (this.#running.size >= MAX_DRAFTS_AT_ONCE) {
      throw new PlanRequestError(
        'draft_busy',
        429,
        `${MAX_DRAFTS_AT_ONCE} plans are being drafted already, and that is as many as run at once. Try again when one has finished.`,
      );
    }
    this.#running.add(sliceKey);
  }

  leave(sliceKey: string): void {
    this.#running.delete(sliceKey);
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
  | { ok: false; code: 'no_checkout' | 'checkout_missing'; reason: string; names: string[] };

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
  for (const name of names) {
    try {
      const dir = await realpath(checkouts[name] ?? '');
      if (!(await stat(dir)).isDirectory()) throw new Error('not a directory');
      found.push({ name, dir });
    } catch {
      gone.push(name);
    }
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
      code: 'draft_not_configured' | 'agent_cannot_explore' | 'no_checkout' | 'checkout_missing';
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
  const state = await ready(deps, slice);
  return state.ok
    ? {
        available: true,
        agent: state.label,
        repos: state.checkouts.map((checkout) => checkout.name),
        allCheckouts: state.allCheckouts,
        reason: null,
      }
    : { available: false, agent: state.label, repos: state.names, allCheckouts: false, reason: state.reason };
}

async function sliceOrFail(deps: Deps, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new PlanRequestError('slice_not_found', 404);
  return slice;
}

const featureOf = (deps: Deps, slice: Slice) =>
  slice.featureKey ? deps.tracker.getFeature(slice.featureKey).catch(() => null) : null;

/**
 * The context pack for a slice, for a person who gives it to an agent of their own. Guidance files
 * come from the configured checkouts of the slice's repos, where there are any; what is missing is
 * said, never a reason to refuse.
 */
export async function readContextPack(deps: Deps, sliceKey: string): Promise<PlanContextResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const [feature, { tasks }] = await Promise.all([featureOf(deps, slice), deps.tracker.listTasks(slice.key)]);
  const draft = deps.config.plan.draft;
  const notices: string[] = [];
  let checkouts: Checkout[] = [];
  if (draft === undefined) {
    notices.push(
      'No checkouts are configured here (plan.draft.checkouts), so no guidance files from the repos are included.',
    );
  } else {
    const located = await locate(draft.checkouts, tasks);
    if (located.ok) checkouts = located.checkouts;
    else notices.push(`${located.reason} No guidance files from the repos are included.`);
  }
  const guidance = await readGuidance(checkouts.map((checkout) => checkout.dir));
  notices.push(...guidance.problems);
  return {
    text: buildContextPack({ slice, feature, guidance: guidance.files, marker: newMarker(), tasks }),
    repos: checkouts.map((checkout) => checkout.name),
    notices,
  };
}

/** Plain text: line ends and tabs stay, every other control character goes. */
const plain = (text: string): string => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/** The draft as text for the plan box: the plan itself, laid out, when the answer holds one. */
function draftText(answer: string, slice: Slice): { plan: string; notices: string[] } {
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
}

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
  { gate, logError, now = Date.now }: DraftOptions,
): Promise<PlanDraftResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const state = await ready(deps, slice);
  if (!state.ok) throw new PlanRequestError(state.code, 409, state.reason);
  const explore = deps.agent?.explore?.bind(deps.agent);
  const draft = deps.config.plan.draft;
  if (explore === undefined || draft === undefined) {
    throw new PlanRequestError('agent_cannot_explore', 409);
  }

  gate.enter(slice.key);
  const started = now();
  let answer: string;
  try {
    const [feature, guidance] = await Promise.all([
      featureOf(deps, slice),
      readGuidance(state.checkouts.map((checkout) => checkout.dir)),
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
    });
    try {
      answer = (
        await explore({
          prompt,
          dirs: state.checkouts.map((checkout) => checkout.dir),
          timeoutMs: draft.timeoutSeconds * 1000,
        })
      ).text;
    } catch (error) {
      if (!(error instanceof PortUnavailableError) || error.port !== 'agent') throw error;
      logError?.(error);
      // Words fixed here, chosen by the failure's code: what the agent printed stays in the log.
      throw new PlanRequestError(
        'draft_failed',
        502,
        `The agent did not produce a draft: ${agentFailurePhrase(error)}.`,
      );
    }
    if (answer.trim() === '') {
      throw new PlanRequestError('draft_failed', 502, 'The agent did not produce a draft: it wrote nothing.');
    }
  } finally {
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
