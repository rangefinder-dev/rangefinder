import {
  checkPlanRules,
  type Plan,
  type PlanFinding,
  planHash,
  type ReviewRoute,
  type Slice,
} from '@rangefinder-dev/core';
import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';
import { sliceText } from './context.js';
import { fence, fenceRule, newMarker } from './fence.js';
import type { GuidanceFile } from './guidance.js';

export type ReportFinding = PlanFinding & { source: 'rule' | 'model' };

export type ModelPass = { status: 'ran' } | { status: 'skipped' | 'failed'; reason: string };

export interface PlanCheckReport {
  sliceKey: string;
  /** Identifies exactly the plan that was checked. */
  planHash: string;
  findings: ReportFinding[];
  routes: ReviewRoute[];
  modelPass: ModelPass;
}

export interface PlanCheckInput {
  slice: Slice;
  plan: Plan;
  guidance: readonly GuidanceFile[];
  /** Null when no agent is configured: the rules still run. */
  agent: AgentRuntime | null;
}

/** What the model may say. Anything else it says is dropped. */
const MODEL_CODES = [
  'not_simplest',
  'reuse_available',
  'unrequested',
  'risk_missed',
  'changes_acceptance_test',
  'task_too_large',
  'flag_not_in_one_place',
  'flag_unsafe_off',
  'other',
] as const;
const MAX_MODEL_FINDINGS = 20;
const MAX_MESSAGE = 500;

/**
 * Checks a plan against its slice. The rules always run. The model pass adds advice when an agent is
 * available; if it is not, or it answers badly, the report says so and the rules stand on their own.
 * The check advises. It never approves, blocks or changes anything.
 */
export async function checkPlan({ slice, plan, guidance, agent }: PlanCheckInput): Promise<PlanCheckReport> {
  const rules = checkPlanRules(slice, plan);
  const findings: ReportFinding[] = rules.findings.map((f) => ({ ...f, source: 'rule' }));
  const base = { sliceKey: slice.key, planHash: planHash(plan), routes: rules.routes };
  const failed = (reason: string): PlanCheckReport => ({
    ...base,
    findings,
    modelPass: { status: 'failed', reason },
  });

  if (plan.sliceKey !== slice.key) {
    return { ...base, findings, modelPass: { status: 'skipped', reason: 'The plan is not for this slice.' } };
  }
  if (!agent)
    return { ...base, findings, modelPass: { status: 'skipped', reason: 'No agent is configured.' } };

  const marker = newMarker();
  let text: string;
  try {
    text = (await agent.run({ prompt: buildPrompt(slice, plan, guidance, marker) })).text;
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    const why = error.cause instanceof Error ? error.cause.message : 'no reason given';
    return failed(`The agent could not be run: ${why}`);
  }

  // Only an object carrying this run's marker is the agent's answer. The marker is stripped from every
  // untrusted text in the prompt, so nothing planted in a plan or a ticket can pose as the answer, and
  // an agent that merely repeats its prompt has not answered.
  const isAnswer = (value: unknown): value is { findings: unknown[] } =>
    typeof value === 'object' &&
    value !== null &&
    (value as { marker?: unknown }).marker === marker &&
    Array.isArray((value as { findings?: unknown }).findings);
  const answer = extractJson(text, isAnswer);
  if (!answer) return failed('The agent answered with nothing that could be read as findings.');

  const kept = modelFindings(answer.findings, plan);
  if (answer.findings.length > 0 && kept.length === 0)
    return failed('Nothing the agent said was something it may say here.');
  return { ...base, findings: [...findings, ...kept], modelPass: { status: 'ran' } };
}

/** Keeps only what the model is allowed to say, in the shape and size we allow. */
function modelFindings(raw: unknown[], plan: Plan): ReportFinding[] {
  const taskIds = new Set(plan.tasks.map((t) => t.id));
  const kept: ReportFinding[] = [];
  for (const item of raw) {
    if (kept.length === MAX_MODEL_FINDINGS) break;
    if (typeof item !== 'object' || item === null) continue;
    const { code, message, taskId } = item as { code?: unknown; message?: unknown; taskId?: unknown };
    if (typeof code !== 'string' || !(MODEL_CODES as readonly string[]).includes(code)) continue;
    if (typeof message !== 'string') continue;
    const clean = message
      .replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ')
      .trim()
      .slice(0, MAX_MESSAGE);
    if (clean === '') continue;
    kept.push({
      code,
      // Advice, always: the model cannot raise or lower how much weight its own words carry.
      severity: 'medium',
      source: 'model',
      message: clean,
      ...(typeof taskId === 'string' && taskIds.has(taskId) ? { taskId } : {}),
    });
  }
  return kept;
}

function buildPrompt(slice: Slice, plan: Plan, guidance: readonly GuidanceFile[], marker: string): string {
  const guidanceText = guidance.length
    ? guidance.map((g) => `--- ${g.repo}/${g.name} ---\n${g.text}`).join('\n\n')
    : '(no guidance files were supplied)';
  return [
    'You are reviewing a plan for a slice of software before anything is built. Do not change any file.',
    fenceRule(marker),
    'Judge only these things, against the slice and the guidance:',
    '- not_simplest: is there a plainly simpler approach that satisfies the same examples?',
    '- reuse_available: does the plan write something the guidance says already exists, or add a dependency where one is already used?',
    '- unrequested: does any task or addition go beyond what the examples ask for?',
    '- risk_missed: does a task touch a public contract, stored data, security or money without saying so in "touches", change stored data without saying so in "storedData", or give a risk tier ("low", "medium", "high") lower than what it changes calls for? The tiers in a plan are suggestions and a person sets the real one, but a change to standing guidance (agent instruction files, the rules a team works to) is always high.',
    '- task_too_large: is any task too large to review in one sitting? A task is a technical piece that can be reviewed and deployed by itself. Name the task and how it could be split.',
    '- flag_not_in_one_place: is the flag checked in one place in each repository, and is there a task to remove it afterwards? Say which is missing. A plan may leave the removal to be raised later, once the slice is established: say so instead of calling it missing if the plan says that.',
    '- flag_unsafe_off: if stored data changes, can the flag be switched off again safely, and what does the old path do with records created while the flag was on?',
    '- changes_acceptance_test: does the plan change, skip or loosen any acceptance test, any test that checks an example of the slice? It should not: the acceptance tests are fixed, and a change to one is made by a person first, with its example.',
    '- other: anything else a careful engineer would challenge before building.',
    'Say nothing about things that are fine. If there is nothing to challenge, return an empty list of findings.',
    // Described in words, not as JSON, so that this description can never be mistaken for an answer.
    'Reply with one JSON object and nothing else. It has two properties:',
    `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
    '  "findings": a list of objects, each with "code" (one of the codes above), "message" (one or two sentences) and, optionally, "taskId".',
    '## The slice',
    fence('slice', `${slice.key}: ${slice.title}\n\n${sliceText(slice)}`, marker),
    '## Standing guidance',
    fence('guidance', guidanceText, marker),
    '## The plan',
    fence('plan', JSON.stringify(plan, null, 2), marker),
  ].join('\n\n');
}

const MAX_TEXT = 2_000_000;
const MAX_STARTS = 200;
const MAX_DEPTH = 5;
/** Characters looked at across the whole search, however the text is nested. */
const WORK_BUDGET = 8_000_000;

/**
 * Finds the first JSON value in an agent's output that `accept` approves of. Agents wrap answers in
 * prose, code fences and their own envelopes; this looks through all three without knowing the harness.
 * The work is bounded: adversarial text makes it give up, not grind.
 */
export function extractJson<T>(text: string, accept: (value: unknown) => value is T): T | null {
  const budget = { left: WORK_BUDGET };
  return search(text, accept, 0, budget);
}

function search<T>(
  text: string,
  accept: (value: unknown) => value is T,
  depth: number,
  budget: { left: number },
): T | null {
  if (depth > MAX_DEPTH || text.length > MAX_TEXT || budget.left <= 0) return null;
  const tryValue = (value: unknown): T | null => {
    if (accept(value)) return value;
    // An envelope: the answer may be inside one of its strings.
    for (const inner of strings(value)) {
      const found = search(inner, accept, depth + 1, budget);
      if (found) return found;
    }
    return null;
  };

  budget.left -= text.length;
  const whole = parse(text.trim());
  // If the whole text is one JSON value, everything in it has now been looked at.
  if (whole !== undefined) return tryValue(whole);

  let starts = 0;
  for (
    let i = text.indexOf('{');
    i !== -1 && starts < MAX_STARTS && budget.left > 0;
    i = text.indexOf('{', i + 1), starts += 1
  ) {
    const end = matchingBrace(text, i);
    budget.left -= (end === -1 ? text.length : end) - i;
    if (end === -1) break; // nothing after an unclosed brace can close either
    const value = parse(text.slice(i, end + 1));
    if (value === undefined) continue;
    const found = tryValue(value);
    if (found) return found;
    i = end;
  }
  return null;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The index of the brace closing the one at `start`, respecting strings, or -1. */
function matchingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Every string inside a parsed value, a few levels deep. */
function* strings(value: unknown, depth = 0): Generator<string> {
  if (depth > MAX_DEPTH) return;
  if (typeof value === 'string') {
    if (value.includes('{')) yield value;
  } else if (Array.isArray(value)) {
    for (const item of value.slice(0, 100)) yield* strings(item, depth + 1);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value).slice(0, 100)) yield* strings(item, depth + 1);
  }
}
